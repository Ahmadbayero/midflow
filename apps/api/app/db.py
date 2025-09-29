import logging
from typing import Optional, Any, Dict, List
import datetime as dt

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
    if not db_enabled():
        return data
    try:
        resp = supabase.table(table).insert(data).execute()
        return (resp.data or [data])[0]
    except Exception as e:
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
        logger.exception(f"Error inserting into {table}: {e}")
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
    if not db_enabled():
        return
    try:
        supabase.table(table).update(patch).eq("id", id_value).execute()
    except Exception as e:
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
        logger.exception(f"Error updating {table} for id {id_value}: {e}")
        # Surface the error to callers instead of silently ignoring
        raise


def db_select_where(
    table: str,
    where: Dict[str, Any],
    order_by: Optional[str] = None,
    desc: bool = True,
) -> List[Dict[str, Any]]:
    """Select rows from a table matching simple equality filters.

    Falls back to empty list if database is not enabled or an error occurs.
    """
    if not db_enabled():
        return []
    try:
        q = supabase.table(table).select("*")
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
