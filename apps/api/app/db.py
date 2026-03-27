import logging
from typing import Optional, Any, Dict, List
import datetime as dt

import httpx
import httpcore

logger = logging.getLogger(__name__)

from .config import SUPABASE_URL, SUPABASE_KEY

supabase = None
try:
    if SUPABASE_URL and SUPABASE_KEY:
        from supabase import create_client  # type: ignore
        supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
except Exception:
    supabase = None


def db_enabled() -> bool:
    return supabase is not None


def now_iso() -> str:
    return dt.datetime.utcnow().isoformat()
def db_insert(table: str, data: Any) -> Any:
    global supabase
    if not db_enabled():
        return data
    try:
        resp = supabase.table(table).insert(data).execute()
        return (resp.data or [data])[0]
    except Exception as e:
        # Handle low-level connectivity issues (e.g., DNS/host resolution failures) separately so
        # we can degrade gracefully instead of crashing the API. When Supabase becomes
        # unreachable, treat the database as disabled for the remainder of the process and
        # simply return the input data.
        if isinstance(e, (httpx.ConnectError, httpcore.ConnectError)):
            try:
                logger.error(
                    "Supabase connectivity error while inserting into %s: %s; "
                    "treating database as disabled for this process.",
                    table,
                    e,
                )
            except Exception:
                # Logging itself should never break request handling.
                pass
            supabase = None
            return data

        # Soften errors for missing tables/columns or invalid values in optional persistence paths
        err_code = None
        try:
            err_payload = e.args[0] if e.args else None
            if isinstance(err_payload, dict):
                err_code = err_payload.get("code")
        except Exception:
            err_code = None
        if err_code in {"PGRST204", "PGRST205", "22P02", "23503"}:
            # Missing table/column (PGRST*), invalid input (22P02), or FK violation (23503);
            # treat as non-fatal in dev and skip persistence for this record.
            logger.warning("DB insert skipped for table %s due to schema/constraint issue (%s)", table, err_code)
            return data
        logger.exception("Error inserting into %s: %s", table, e)
        # Surface the error to callers so API can return a proper failure
        raise


def db_select_all(table: str, order_by: Optional[str] = None, desc: bool = True) -> List[Dict[str, Any]]:
    if not db_enabled():
        return []
    try:
        q = supabase.table(table).select("*")
        if order_by:
            q = q.order(order_by, desc=desc)
        resp = q.execute()
        return resp.data or []
    except Exception:
        return []


def db_update(table: str, id_value: str, patch: Dict[str, Any]) -> None:
    global supabase
    if not db_enabled():
        return
    try:
        supabase.table(table).update(patch).eq("id", id_value).execute()
    except Exception as e:
        # Treat connectivity failures the same way as in db_insert: mark the database as
        # disabled and skip the update so that API handlers can continue without crashing.
        if isinstance(e, (httpx.ConnectError, httpcore.ConnectError)):
            try:
                logger.error(
                    "Supabase connectivity error while updating %s id %s: %s; "
                    "treating database as disabled for this process.",
                    table,
                    id_value,
                    e,
                )
            except Exception:
                pass
            supabase = None
            return

        # Soften errors for missing tables/columns or invalid values in optional persistence paths
        err_code = None
        try:
            err_payload = e.args[0] if e.args else None
            if isinstance(err_payload, dict):
                err_code = err_payload.get("code")
        except Exception:
            err_code = None
        if err_code in {"PGRST204", "PGRST205", "22P02", "23503"}:
            logger.warning(
                "DB update skipped for table %s id %s due to schema/constraint issue (%s)", table, id_value, err_code
            )
            return
        logger.exception("Error updating %s for id %s: %s", table, id_value, e)
        # Surface the error to callers instead of silently ignoring
        raise


def db_select_where(
    table: str,
    where: Dict[str, Any],
    order_by: Optional[str] = None,
    desc: bool = True,
    columns: str = "*",
) -> List[Dict[str, Any]]:
    """Select rows from a table matching simple equality filters.

    Falls back to empty list if database is not enabled or an error occurs.
    """
    if not db_enabled():
        return []
    try:
        q = supabase.table(table).select(columns)
        for k, v in where.items():
            q = q.eq(k, v)
        if order_by:
            q = q.order(order_by, desc=desc)
        resp = q.execute()
        return resp.data or []
    except Exception:
        return []


def db_delete_where(table: str, where: Dict[str, Any]) -> None:
    """Delete rows from a table matching simple equality filters."""
    if not db_enabled():
        return
    try:
        q = supabase.table(table).delete()
        for k, v in where.items():
            q = q.eq(k, v)
        q.execute()
    except Exception as e:
        logger.exception(f"Error deleting from {table} where {where}: {e}")

 # Storage helper functions removed; storage uploads/URLs are no longer used in API.
