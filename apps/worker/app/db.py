import os
import datetime as dt
from typing import Dict, Any, Optional
from supabase import create_client, Client

# Initialize Supabase client
SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY")

supabase: Optional[Client] = None
if SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY:
    try:
        supabase = create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    except Exception:
        supabase = None

def db_enabled() -> bool:
    return supabase is not None

def now_iso() -> str:
    return dt.datetime.utcnow().isoformat()

def db_insert(table: str, data: Dict[str, Any]) -> Dict[str, Any]:
    """Insert a record into the database"""
    if not supabase:
        return data
    
    try:
        result = supabase.table(table).insert(data).execute()
        return result.data[0] if result.data else data
    except Exception as e:
        print(f"Database insert error: {e}")
        return data
