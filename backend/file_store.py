"""Where uploaded files live.

Local mode: backend/uploads/<document_id><ext>, as before.
Accounts mode: the private Supabase bucket "documents" at <user_id>/<document_id><ext>
is the permanent copy. A local copy under backend/uploads/users/<user_id>/ is kept as
a cache for parsing and previews, and is downloaded again whenever the server's disk
has been wiped (as happens on every Render redeploy).
"""

import mimetypes
from pathlib import Path
from typing import Optional

from backend.auth import LOCAL_USER, auth_enabled, current_user_id
from backend.config import UPLOAD_DIR

MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}


def _cloud():
    from backend.supabase_client import get_client
    return get_client()


def _user_dir() -> Path:
    user = current_user_id()
    if user == LOCAL_USER:
        return Path(UPLOAD_DIR)
    return Path(UPLOAD_DIR) / "users" / user


def _suffix(filename: Optional[str]) -> str:
    return Path(filename).suffix.lower() if filename else ""


def media_type(suffix: str) -> str:
    return MEDIA_TYPES.get(suffix.lower()) or mimetypes.guess_type(f"x{suffix}")[0] or "application/octet-stream"


def _cloud_path(document_id: str, suffix: str) -> str:
    return f"{current_user_id()}/{document_id}{suffix}"


def cache_path(document_id: str, filename: Optional[str] = None) -> Path:
    """Where the local copy of this document's file is (or would be)."""
    folder = _user_dir()
    suffix = _suffix(filename)
    if suffix:
        return folder / f"{document_id}{suffix}"
    matches = sorted(folder.glob(f"{document_id}.*")) if folder.exists() else []
    return matches[0] if matches else folder / f"{document_id}.pdf"


def save_file(document_id: str, filename: str, data: bytes) -> Path:
    """Store an upload permanently and return its local path for parsing."""
    path = cache_path(document_id, filename)
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.is_file():
        path.write_bytes(data)
    if auth_enabled():
        _cloud().upload_file(_cloud_path(document_id, path.suffix), data, media_type(path.suffix))
    return path


def local_file(document_id: str, filename: Optional[str] = None) -> Optional[Path]:
    """The local path of a stored file, downloading it from Supabase if the cache is empty."""
    path = cache_path(document_id, filename)
    if path.is_file():
        return path
    if not auth_enabled() or not filename:
        return None
    data = _cloud().download_file(_cloud_path(document_id, path.suffix))
    if data is None:
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def delete_file(document_id: str, filename: Optional[str] = None) -> bool:
    deleted = False
    path = cache_path(document_id, filename)
    if path.is_file():
        path.unlink()
        deleted = True
    if auth_enabled():
        suffix = path.suffix or _suffix(filename)
        deleted = _cloud().delete_files([_cloud_path(document_id, suffix)]) > 0 or deleted
    return deleted


def delete_all_files() -> int:
    """Remove every file of the current user (accounts mode). Returns how many were removed."""
    user = current_user_id()
    folder = _user_dir()
    if folder.exists():
        for entry in folder.iterdir():
            if entry.is_file():
                entry.unlink(missing_ok=True)
    return _cloud().delete_files(_cloud().list_files(user))
