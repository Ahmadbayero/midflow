from typing import Optional, Dict
import os
import uuid
import mimetypes
from datetime import datetime

import requests

# Deprecated: worker no longer uses Supabase Storage
SUPABASE_URL = None
SUPABASE_KEY = None
SUPABASE_BUCKET = None
SUPABASE_PUBLIC = False
SUPABASE_UPLOAD_ENABLED = False
SUPABASE_INCLUDE_URLS = False

# Deprecated: no client used
_CLIENT = None


def supabase_upload(
    file_path: str,
    *,
    bucket: Optional[str] = None,
    key_prefix: Optional[str] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    kind: Optional[str] = None,
) -> Optional[Dict[str, str]]:
    """Deprecated: storage uploads are disabled in worker."""
    return None
