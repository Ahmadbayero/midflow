from __future__ import annotations

from typing import Optional, Tuple, List, Dict, Any
import logging
import json
import asyncio

from .config import REDIS_URL, FREE_PLAN_CREDITS

logger = logging.getLogger(__name__)

try:
    import redis as _redis_lib  # type: ignore
except Exception:
    _redis_lib = None

_redis = None

# Fallback in-memory store for dev if Redis is not reachable
_memory_store: dict[str, str] = {}
# In-memory event store for dev fallback
_event_store: dict[str, List[Dict[str, Any]]] = {}


def _clear_redis() -> None:
    global _redis
    _redis = None


def _get_redis_client():
    global _redis
    if _redis is not None:
        return _redis
    if _redis_lib is None or not REDIS_URL:
        return None
    try:
        client = _redis_lib.Redis.from_url(REDIS_URL, decode_responses=True)
        client.ping()
        _redis = client
        return _redis
    except Exception as e:
        logger.warning("Redis connect failed: %s", e)
        _redis = None
        return None


def _get(key: str) -> Optional[str]:
    r = _get_redis_client()
    if r is not None:
        try:
            return r.get(key)
        except Exception as e:
            logger.warning("Redis get failed: %s", e)
            _clear_redis()
    return _memory_store.get(key)


def _setnx(key: str, value: str) -> bool:
    r = _get_redis_client()
    if r is not None:
        try:
            return bool(r.setnx(key, value))
        except Exception as e:
            logger.warning("Redis setnx failed: %s", e)
            _clear_redis()
    if key not in _memory_store:
        _memory_store[key] = value
        return True
    return False


def _set(key: str, value: str) -> None:
    """Unconditional set for a key in Redis or memory fallback."""
    r = _get_redis_client()
    if r is not None:
        try:
            r.set(key, value)
            return
        except Exception as e:
            logger.warning("Redis set failed: %s", e)
            _clear_redis()
    _memory_store[key] = value


def _incrby(key: str, amt: int = 1) -> int:
    r = _get_redis_client()
    if r is not None:
        try:
            return int(r.incrby(key, amt))
        except Exception as e:
            logger.warning("Redis incrby failed: %s", e)
            _clear_redis()
    # memory fallback
    cur = int(_memory_store.get(key, "0")) + amt
    _memory_store[key] = str(cur)
    return cur


def user_keys(sub: str) -> Tuple[str, str]:
    credits_key = f"credits:{sub}"
    uploads_key = f"uploads:{sub}"
    return credits_key, uploads_key


def free_grant_keys(sub: Optional[str], guest_ref: Optional[str], is_anonymous: bool = False) -> Tuple[Optional[str], Optional[str]]:
    user_key = f"free_grant:user:{sub}" if sub else None
    guest_key_prefix = "guest_anon" if is_anonymous else "guest"
    guest_key = f"free_grant:{guest_key_prefix}:{guest_ref}" if guest_ref else None
    return user_key, guest_key


def ensure_defaults(sub: str, plan: Optional[str] = None, guest_ref: Optional[str] = None) -> Tuple[int, int]:
    """Ensure default counters exist for a user.

    Behavior:
    - Anonymous plan ("anon"/"anonymous"): grant FREE_PLAN_CREDITS once per device via guest_ref gating; uploads start at 0.
    - Signed-in free plan ("free"): grant FREE_PLAN_CREDITS once per user id (per sub) if missing; uploads start at 0.
    - Paid plans: initialize credits to 0 (purchases can add) and uploads to 0.
    Note: We do not stack free grants; max free initial grant is FREE_PLAN_CREDITS.
    Returns a tuple of (credits, uploads_used).
    """
    credits_key, uploads_key = user_keys(sub)
    normalized_plan = str(plan or "").lower()
    is_free_plan = normalized_plan in {"free", "anon", "anonymous"}
    is_anonymous = normalized_plan in {"anon", "anonymous"}
    effective_guest_ref = guest_ref if is_anonymous else None
    # Initialize uploads counter if missing
    if _get(uploads_key) is None:
        _set(uploads_key, "0")
    
    credits_str = _get(credits_key)
    # Check if user needs healing (was blocked by previous shared guest_ref bug)
    needs_healing = False
    if credits_str == "0" and is_free_plan and not is_anonymous:
        user_grant_key, _ = free_grant_keys(sub, guest_ref, is_anonymous=is_anonymous)
        if user_grant_key and _get(user_grant_key) is None:
            needs_healing = True

    # Initialize credits if missing (or if healing)
    if credits_str is None or needs_healing:
        initial_credits = 0
        if is_free_plan:
            user_grant_key, guest_grant_key = free_grant_keys(sub, effective_guest_ref, is_anonymous=is_anonymous)
            grant_already_claimed = False
            if user_grant_key and _get(user_grant_key) is not None:
                grant_already_claimed = True
            if guest_grant_key and _get(guest_grant_key) is not None:
                grant_already_claimed = True
            if not grant_already_claimed:
                user_claimed = True
                guest_claimed = True
                if user_grant_key:
                    user_claimed = _setnx(user_grant_key, guest_ref or sub or "1")
                if guest_grant_key:
                    guest_claimed = _setnx(guest_grant_key, sub or guest_ref or "1")
                if user_claimed and guest_claimed:
                    initial_credits = max(FREE_PLAN_CREDITS, 0)
        _set(credits_key, str(initial_credits))
    else:
        # Credits already exist; do not add any additional free grants.
        # Users retain remaining free credits from anonymous sessions when they link identities
        # (same sub), but they do not receive an extra free top-up on signup.
        pass
    # Read back values
    try:
        credits = int(_get(credits_key) or "0")
    except ValueError:
        credits = 0
    try:
        uploads = int(_get(uploads_key) or "0")
    except ValueError:
        uploads = 0
    return credits, uploads


def get_counters(sub: str) -> Tuple[int, int]:
    """Return (credits, uploads_used) for the user, defaulting to (0, 0)."""
    credits_key, uploads_key = user_keys(sub)
    try:
        credits = int(_get(credits_key) or "0")
    except ValueError:
        credits = 0
    try:
        uploads = int(_get(uploads_key) or "0")
    except ValueError:
        uploads = 0
    return credits, uploads


def get_uploads(sub: str) -> int:
    """Get current uploads_used value for the user."""
    _, uploads_key = user_keys(sub)
    try:
        return int(_get(uploads_key) or "0")
    except ValueError:
        return 0


def incr_uploads(sub: str, amt: int = 1) -> int:
    """Increment and return uploads_used for the user."""
    _, uploads_key = user_keys(sub)
    return _incrby(uploads_key, amt)


def get_credits(sub: str) -> int:
    """Get current credits for the user."""
    credits_key, _ = user_keys(sub)
    try:
        return int(_get(credits_key) or "0")
    except ValueError:
        return 0


def consume_credits(sub: str, amt: int) -> int:
    """Consume credits (decrement by amt, not below 0). Returns remaining credits."""
    credits_key, _ = user_keys(sub)
    cur = get_credits(sub)
    new_val = max(cur - max(amt, 0), 0)
    _set(credits_key, str(new_val))
    return new_val


def reset_counters(sub: str, *, credits: Optional[int] = None, uploads: Optional[int] = None) -> Tuple[int, int]:
    """Reset counters for a user. If a value is None, keep current.

    Returns (credits, uploads_used).
    """
    credits_key, uploads_key = user_keys(sub)
    if credits is not None:
        _set(credits_key, str(max(credits, 0)))
    if uploads is not None:
        _set(uploads_key, str(max(uploads, 0)))
    return get_counters(sub)


def add_credits(sub: str, amount: int) -> Tuple[int, int]:
    """Add credits to a user's account (increment, not replace).
    
    Returns (new_credits_total, uploads_used).
    """
    credits_key, _ = user_keys(sub)
    current_credits, uploads = get_counters(sub)
    new_credits = max(current_credits + amount, 0)
    _set(credits_key, str(new_credits))
    return get_counters(sub)


def add_credits_once(sub: str, amount: int, source_key: str) -> Tuple[int, int, bool]:
    normalized_source_key = str(source_key or "").strip()
    if not normalized_source_key:
        raise ValueError("source_key is required")
    claim_key = f"credits_grant:{normalized_source_key}"
    if _setnx(claim_key, sub):
        credits, uploads = add_credits(sub, amount)
        return credits, uploads, True
    credits, uploads = get_counters(sub)
    return credits, uploads, False


def publish_event(run_id: str, event: Dict[str, Any]) -> None:
    """Publish an orchestration event to a Redis list so both API and worker
    processes can write events that the SSE endpoint will pick up.
    Falls back to in-memory _event_store when Redis is unavailable.
    """
    list_key = f"events_list:{run_id}"
    payload = json.dumps(event)
    stored_in_redis = False
    r = _get_redis_client()
    if r is not None:
        try:
            r.rpush(list_key, payload)
            r.expire(list_key, 3600)
            stored_in_redis = True
        except Exception as e:
            logger.warning("Redis rpush failed: %s", e)
            _clear_redis()
    if not stored_in_redis:
        _event_store.setdefault(run_id, []).append(event)


def get_events(run_id: str) -> List[Dict[str, Any]]:
    """Return stored events for run_id from Redis list or memory fallback."""
    r = _get_redis_client()
    if r is not None:
        try:
            raw_list = r.lrange(f"events_list:{run_id}", 0, -1)
            if raw_list is not None:
                events: List[Dict[str, Any]] = []
                for raw in raw_list:
                    try:
                        events.append(json.loads(raw))
                    except Exception:
                        pass
                return events
        except Exception as e:
            logger.warning("Redis lrange failed: %s", e)
            _clear_redis()
    return list(_event_store.get(run_id, []))


def set_paused(run_id: str, paused: bool) -> None:
    key = f"pause:{run_id}"
    _set(key, "1" if paused else "0")


def is_paused(run_id: str) -> bool:
    key = f"pause:{run_id}"
    try:
        return (_get(key) or "0") == "1"
    except Exception:
        return False


async def sse_event_stream(run_id: str):
    """Async generator yielding events for SSE.

    Reads from Redis list  events_list:{run_id}  (shared with the worker
    process).  Falls back to in-memory _event_store when Redis is unavailable.

    Format: 'data: <json>\n\n' per SSE spec.
    Terminates when a terminal event is seen.
    """
    _TERMINAL_EVENTS = {"plan_complete", "execution_cancelled", "run_error"}
    cursor = 0
    list_key = f"events_list:{run_id}"

    yield f"data: {json.dumps({'type': 'hello', 'run_id': run_id})}\n\n"
    while True:
        r = _get_redis_client()
        if r is not None:
            try:
                raw_items = r.lrange(list_key, cursor, -1)
                if raw_items:
                    for raw in raw_items:
                        cursor += 1
                        try:
                            ev = json.loads(raw)
                        except Exception:
                            continue
                        yield f"data: {json.dumps(ev)}\n\n"
                        if isinstance(ev, dict) and ev.get("type") in _TERMINAL_EVENTS:
                            return
            except Exception as e:
                logger.warning("SSE Redis lrange failed, falling back: %s", e)
                _clear_redis()
        else:
            events = _event_store.get(run_id, [])
            while cursor < len(events):
                ev = events[cursor]
                cursor += 1
                yield f"data: {json.dumps(ev)}\n\n"
                if isinstance(ev, dict) and ev.get("type") in _TERMINAL_EVENTS:
                    return
        await asyncio.sleep(0.5)
