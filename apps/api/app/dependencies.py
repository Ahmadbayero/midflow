from typing import Optional
from fastapi import Depends, HTTPException, Header
from .auth import get_bearer_token, verify_supabase_token

def get_user_id(authorization: Optional[str] = Header(None)) -> str:
    """Dependency to get user ID from Supabase JWT in Authorization header."""
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    
    try:
        claims = verify_supabase_token(token)
        user_id = claims.get("sub")
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
        return user_id
    except HTTPException as e:
        # Re-raise exceptions from verify_supabase_token (e.g., expired, invalid)
        raise e
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"An unexpected error occurred: {str(e)}")
