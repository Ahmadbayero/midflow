from typing import Optional, Any, Dict
from fastapi import HTTPException

from .config import SUPABASE_URL

_jwt_ready = False
_jwks_client = None
try:
    import jwt
    from jwt import PyJWKClient
    _jwt_ready = True
except Exception:
    _jwt_ready = False


def get_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.split()
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1]
    return None


def verify_supabase_token(token: str) -> Dict[str, Any]:
    if not _jwt_ready:
        raise HTTPException(status_code=500, detail="JWT library not available")
    if not SUPABASE_URL:
        raise HTTPException(status_code=500, detail="SUPABASE_URL not configured")
    options = {"verify_aud": False}
    try:
        global _jwks_client
        if _jwks_client is None:
            _jwks_client = PyJWKClient(f"{SUPABASE_URL.rstrip('/')}/auth/v1/jwks")
        signing_key = _jwks_client.get_signing_key_from_jwt(token)
        return jwt.decode(token, signing_key.key, algorithms=["RS256"], options=options)
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except HTTPException:
        raise
    except jwt.InvalidTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {str(e)}")
