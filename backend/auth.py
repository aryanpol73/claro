"""Sign-in with Supabase (Google OAuth) and the current user for each request.

When SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set, every data route needs a
Supabase access token ("Authorization: Bearer <token>"). The user id from the token is
kept in a context variable for the rest of the request, so the document store, file
store and Pinecone calls all scope themselves to that user without being passed it.

Without those settings Claro runs in single-user local mode, exactly as before.
"""

import os
import re
from contextvars import ContextVar
from functools import lru_cache
from typing import Optional

import jwt
from fastapi import HTTPException, Request

LOCAL_USER = "local"
PUBLIC_PATHS = {"/", "/health", "/status", "/config", "/docs", "/openapi.json"}

_current_user: ContextVar[Optional[str]] = ContextVar("claro_user", default=None)
# The subject (folder of documents) the user is working in, sent by the browser on
# every request. Document lists and searches only cover this subject.
_current_subject: ContextVar[Optional[str]] = ContextVar("claro_subject", default=None)
SUBJECT_HEADER = "x-claro-subject"
_SUBJECT_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def supabase_url() -> str:
    return os.getenv("SUPABASE_URL", "").strip().rstrip("/")


def supabase_service_key() -> str:
    return os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()


def auth_enabled() -> bool:
    """Accounts are on when the backend can reach Supabase with its service key."""
    return bool(supabase_url() and supabase_service_key())


def current_user_id() -> str:
    """The signed-in user's id, or "local" in single-user mode."""
    user = _current_user.get()
    if user:
        return user
    if auth_enabled():
        # A data function ran outside a signed-in request: refuse rather than guess.
        raise RuntimeError("No signed-in user for this request.")
    return LOCAL_USER


def has_user() -> bool:
    return bool(_current_user.get()) or not auth_enabled()


def set_current_user(user_id: Optional[str]):
    """Set the user for this context; returns a token for ContextVar.reset."""
    return _current_user.set(user_id)


def current_subject_id() -> Optional[str]:
    """The subject this request works in, or None for "every subject"."""
    return _current_subject.get()


def set_current_subject(subject_id: Optional[str]):
    return _current_subject.set(subject_id)


def is_uuid(value: str) -> bool:
    """Subject and chat ids are lowercase UUIDs."""
    return bool(_SUBJECT_ID.match(value or ""))


is_subject_id = is_uuid


def pinecone_namespace() -> str:
    """Each user gets their own Pinecone namespace; local mode keeps the default one."""
    user = current_user_id()
    return "" if user == LOCAL_USER else f"user-{user}"


@lru_cache(maxsize=4)
def _jwks_client(url: str) -> "jwt.PyJWKClient":
    return jwt.PyJWKClient(f"{url}/auth/v1/.well-known/jwks.json", cache_keys=True, lifespan=3600)


def verify_token(token: str) -> str:
    """Check a Supabase access token and return the user id (the "sub" claim).

    Projects with the legacy shared secret set SUPABASE_JWT_SECRET (HS256). Newer
    projects sign with asymmetric keys, checked against the project's public JWKS.
    """
    options = {"require": ["exp", "sub"]}
    secret = os.getenv("SUPABASE_JWT_SECRET", "").strip()
    try:
        if secret:
            claims = jwt.decode(token, secret, algorithms=["HS256"], audience="authenticated", options=options)
        else:
            key = _jwks_client(supabase_url()).get_signing_key_from_jwt(token).key
            claims = jwt.decode(token, key, algorithms=["ES256", "RS256"], audience="authenticated", options=options)
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Your session expired. Sign in again.")
    except Exception:
        raise HTTPException(status_code=401, detail="Sign in to use Claro.")
    user_id = str(claims.get("sub") or "")
    if not user_id:
        raise HTTPException(status_code=401, detail="Sign in to use Claro.")
    return user_id


async def require_user(request: Request) -> None:
    """Router-wide dependency. Async on purpose: a context variable set here is copied
    into the worker thread that runs each sync route, and into streamed responses."""
    subject = request.headers.get(SUBJECT_HEADER, "").strip().lower()
    if subject and not is_subject_id(subject):
        raise HTTPException(status_code=400, detail="Unknown subject.")
    set_current_subject(subject or None)

    if not auth_enabled():
        set_current_user(LOCAL_USER)
        return

    header = request.headers.get("authorization", "")
    token = header[7:].strip() if header.lower().startswith("bearer ") else ""
    public = request.url.path in PUBLIC_PATHS
    if not token:
        if public:
            set_current_user(None)
            return
        raise HTTPException(status_code=401, detail="Sign in to use Claro.")
    try:
        set_current_user(verify_token(token))
    except HTTPException:
        if public:
            set_current_user(None)
            return
        raise
