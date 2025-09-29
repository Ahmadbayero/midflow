from typing import Optional, Any, Dict
from fastapi import HTTPException

from .config import SUPABASE_URL, SUPABASE_JWT_SECRET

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
    options = {"verify_aud": False}
    try:
        # Detect algorithm from token header and verify accordingly. Prefer JWKS (RS256) when available.
        try:
            header = jwt.get_unverified_header(token) or {}
        except Exception as e:
            raise HTTPException(status_code=401, detail=f"Invalid token header: {str(e)}")

        alg = (header.get("alg") or "").upper()

        def verify_rs256() -> Dict[str, Any]:
            if not SUPABASE_URL:
                raise HTTPException(status_code=500, detail="SUPABASE_URL not configured")
            global _jwks_client
            if _jwks_client is None:
                _jwks_client = PyJWKClient(f"{SUPABASE_URL.rstrip('/')}/auth/v1/jwks")
            signing_key = _jwks_client.get_signing_key_from_jwt(token)
            return jwt.decode(token, signing_key.key, algorithms=["RS256"], options=options)

        def verify_hs256() -> Dict[str, Any]:
            if not SUPABASE_JWT_SECRET:
                raise HTTPException(status_code=401, detail="Invalid token: HS256 secret not configured")
            return jwt.decode(token, SUPABASE_JWT_SECRET, algorithms=["HS256"], options=options)

        # Decision tree: if alg says RS256, use JWKS; if HS256, use secret; otherwise try RS256 then HS256.
        if alg == "RS256":
            return verify_rs256()
        if alg == "HS256":
            return verify_hs256()

        # Unknown or missing alg: try RS256 first, then HS256 as fallback.
        try:
            return verify_rs256()
        except Exception:
            return verify_hs256()

    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except HTTPException:
        # Already well-formed error
        raise
    except jwt.InvalidTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {str(e)}")
