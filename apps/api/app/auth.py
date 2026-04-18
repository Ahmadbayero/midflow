from typing import Optional, Any, Dict
from fastapi import HTTPException

from .config import SUPABASE_URL, SUPABASE_KEY

_jwt_ready = False
_jwks_client = None
_allowed_jwt_algs = {"RS256", "ES256", "EdDSA"}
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
        header = jwt.get_unverified_header(token)
        alg = str(header.get("alg") or "").strip()
        if alg not in _allowed_jwt_algs:
            raise HTTPException(status_code=401, detail="Invalid token: unsupported signing algorithm")
        global _jwks_client
        if _jwks_client is None:
            jwks_base = SUPABASE_URL.rstrip("/")
            jwks_url = (
                f"{jwks_base}/.well-known/jwks.json"
                if jwks_base.endswith("/auth/v1")
                else f"{jwks_base}/auth/v1/.well-known/jwks.json"
            )
            _jwks_client = PyJWKClient(
                jwks_url,
                headers={"apikey": SUPABASE_KEY} if SUPABASE_KEY else {},
            )
        signing_key = _jwks_client.get_signing_key_from_jwt(token)
        return jwt.decode(token, signing_key.key, algorithms=[alg], options=options)
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except HTTPException:
        raise
    except jwt.InvalidTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {str(e)}")
    except Exception:
        raise HTTPException(status_code=401, detail="Unable to verify token signature")
