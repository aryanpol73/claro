"""Saved chats: each conversation, with every question and answer, kept per subject.

With accounts on, chats live in the Supabase "chats" and "chat_messages" tables; in local
mode, in a chats.json file next to the documents registry. A message is stored as the
browser shows it (question, answer, citations, steps), so a reopened chat looks the same.
"""

import json
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend import document_store
from backend.auth import auth_enabled, current_user_id

MAX_TITLE = 120
CHAT_FIELDS = ("id", "subject_id", "title", "created_at", "updated_at")

_lock = threading.Lock()


def _cloud():
    from backend.supabase_client import get_client
    return get_client()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def clean_title(title: str) -> str:
    title = " ".join((title or "").split())
    if len(title) > MAX_TITLE:
        title = title[: MAX_TITLE - 1].rstrip() + "…"
    return title or "New chat"


# ------------------------------------------------------------------ local file

def _local_path():
    return document_store.METADATA_FILE.with_name(document_store.CHATS_FILENAME)


def _read_local() -> Dict[str, Dict[str, Any]]:
    path = _local_path()
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_local(chats: Dict[str, Dict[str, Any]]) -> None:
    path = _local_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(chats, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def _summary(chat: Dict[str, Any]) -> Dict[str, Any]:
    return {k: chat.get(k) for k in CHAT_FIELDS}


# ------------------------------------------------------------------ chats

def list_chats(subject_id: str) -> List[Dict[str, Any]]:
    """The subject's chats, most recently used first."""
    if auth_enabled():
        return _cloud().select_chats(current_user_id(), subject_id=subject_id)
    with _lock:
        chats = [_summary(c) for c in _read_local().values() if c.get("subject_id") == subject_id]
    return sorted(chats, key=lambda c: c["updated_at"] or "", reverse=True)


def get_chat(chat_id: str) -> Optional[Dict[str, Any]]:
    if auth_enabled():
        rows = _cloud().select_chats(current_user_id(), chat_id=chat_id)
        return rows[0] if rows else None
    with _lock:
        chat = _read_local().get(chat_id)
    return _summary(chat) if chat else None


def create_chat(subject_id: str, title: str) -> Dict[str, Any]:
    title = clean_title(title)
    if auth_enabled():
        return _cloud().insert_chat(current_user_id(), subject_id, title)
    now = _now()
    chat = {"id": str(uuid.uuid4()), "subject_id": subject_id, "title": title,
            "created_at": now, "updated_at": now, "messages": []}
    with _lock:
        chats = _read_local()
        chats[chat["id"]] = chat
        _write_local(chats)
    return _summary(chat)


def add_message(chat_id: str, message: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Append a question and answer to a chat and mark the chat as just used."""
    if auth_enabled():
        user = current_user_id()
        _cloud().insert_message(user, chat_id, message)
        return _cloud().update_chat(user, chat_id, {"updated_at": _now()})
    with _lock:
        chats = _read_local()
        chat = chats.get(chat_id)
        if not chat:
            return None
        chat.setdefault("messages", []).append(message)
        chat["updated_at"] = _now()
        _write_local(chats)
        return _summary(chat)


def get_messages(chat_id: str) -> List[Dict[str, Any]]:
    if auth_enabled():
        return [row["message"] for row in _cloud().select_messages(current_user_id(), chat_id)]
    with _lock:
        chat = _read_local().get(chat_id)
    return list(chat.get("messages", [])) if chat else []


def rename_chat(chat_id: str, title: str) -> Optional[Dict[str, Any]]:
    title = clean_title(title)
    if auth_enabled():
        return _cloud().update_chat(current_user_id(), chat_id, {"title": title})
    with _lock:
        chats = _read_local()
        chat = chats.get(chat_id)
        if not chat:
            return None
        chat["title"] = title
        _write_local(chats)
        return _summary(chat)


def delete_chat(chat_id: str) -> bool:
    if auth_enabled():
        return _cloud().delete_chats(current_user_id(), chat_id=chat_id) > 0
    with _lock:
        chats = _read_local()
        gone = chats.pop(chat_id, None)
        if gone:
            _write_local(chats)
        return gone is not None


def delete_subject_chats(subject_id: str) -> int:
    """Every chat in a subject (the database also does this when the subject goes)."""
    if auth_enabled():
        return _cloud().delete_chats(current_user_id(), subject_id=subject_id)
    with _lock:
        chats = _read_local()
        kept = {k: c for k, c in chats.items() if c.get("subject_id") != subject_id}
        if len(kept) != len(chats):
            _write_local(kept)
        return len(chats) - len(kept)


def delete_all_chats() -> int:
    if auth_enabled():
        return _cloud().delete_chats(current_user_id())
    with _lock:
        count = len(_read_local())
        _local_path().unlink(missing_ok=True)
        return count
