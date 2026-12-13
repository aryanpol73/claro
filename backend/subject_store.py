"""Subjects: each user's folders of documents ("Machine Learning", "DBMS").

Every document belongs to one subject. The browser names the subject it is working in
on each request, and document lists and searches stay inside it (see auth.py).

With accounts on, subjects live in the Supabase "subjects" table; in local mode, in a
subjects.json file next to the documents registry.
"""

import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend import document_store
from backend.auth import auth_enabled, current_user_id

DEFAULT_SUBJECT = "General"
MAX_NAME = 60

_lock = threading.Lock()


class SubjectError(ValueError):
    """A request about subjects that cannot be carried out; the message is for the user."""


def _cloud():
    from backend.supabase_client import get_client
    return get_client()


def clean_name(name: str) -> str:
    name = " ".join((name or "").split())
    if not name:
        raise SubjectError("Give the subject a name.")
    if len(name) > MAX_NAME:
        raise SubjectError(f"Keep the name under {MAX_NAME} characters.")
    return name


# ------------------------------------------------------------------ local file

def _local_file() -> Path:
    return document_store.METADATA_FILE.with_name(document_store.SUBJECTS_FILENAME)


def _read_local() -> List[Dict[str, Any]]:
    path = _local_file()
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _write_local(subjects: List[Dict[str, Any]]) -> None:
    path = _local_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(subjects, indent=2, ensure_ascii=False), encoding="utf-8")


# ------------------------------------------------------------------ queries

def _all_subjects() -> List[Dict[str, Any]]:
    if auth_enabled():
        return _cloud().select_subjects(current_user_id())
    with _lock:
        return _read_local()


def get_subject(subject_id: str) -> Optional[Dict[str, Any]]:
    if not subject_id:
        return None
    if auth_enabled():
        rows = _cloud().select_subjects(current_user_id(), subject_id)
        return rows[0] if rows else None
    return next((s for s in _all_subjects() if s["id"] == subject_id), None)


def _same_name(name: str, ignore_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """An existing subject with this name, ignoring case."""
    return next((s for s in _all_subjects() if s["name"].lower() == name.lower() and s["id"] != ignore_id), None)


def create_subject(name: str) -> Dict[str, Any]:
    name = clean_name(name)
    if existing := _same_name(name):
        raise SubjectError(f'You already have a subject called "{existing["name"]}".')
    if auth_enabled():
        return _cloud().insert_subject(current_user_id(), name)
    subject = {"id": str(uuid.uuid4()), "name": name, "created_at": datetime.now(timezone.utc).isoformat()}
    with _lock:
        subjects = _read_local()
        subjects.append(subject)
        _write_local(subjects)
    return subject


def rename_subject(subject_id: str, name: str) -> Dict[str, Any]:
    name = clean_name(name)
    if not get_subject(subject_id):
        raise LookupError("Subject not found.")
    if existing := _same_name(name, ignore_id=subject_id):
        raise SubjectError(f'You already have a subject called "{existing["name"]}".')
    if auth_enabled():
        _cloud().update_subject(current_user_id(), subject_id, name)
    else:
        with _lock:
            subjects = _read_local()
            for s in subjects:
                if s["id"] == subject_id:
                    s["name"] = name
            _write_local(subjects)
    return {**get_subject(subject_id), "name": name}


def delete_subject_record(subject_id: str) -> bool:
    """Remove the subject itself. Its documents must already be gone."""
    if auth_enabled():
        return _cloud().delete_subjects(current_user_id(), subject_id) > 0
    with _lock:
        subjects = _read_local()
        kept = [s for s in subjects if s["id"] != subject_id]
        _write_local(kept)
        return len(kept) < len(subjects)


def delete_all_subject_records() -> int:
    if auth_enabled():
        return _cloud().delete_subjects(current_user_id())
    with _lock:
        count = len(_read_local())
        _local_file().unlink(missing_ok=True)
        return count


def list_subjects() -> List[Dict[str, Any]]:
    """The user's subjects, oldest first, each with its document count.

    Documents uploaded before subjects existed (or by an older copy of the page that
    sends no subject) are filed into a "General" subject here, so nothing is ever lost
    from view.
    """
    subjects = _all_subjects()
    docs = document_store.list_documents(all_subjects=True)
    known = {s["id"] for s in subjects}
    if any(d.get("subject_id") not in known for d in docs):
        target = next((s for s in subjects if s["name"].lower() == DEFAULT_SUBJECT.lower()), None)
        if target is None:
            target = create_subject(DEFAULT_SUBJECT)
            subjects.append(target)
            known.add(target["id"])
        document_store.adopt_unfiled_documents(target["id"], known)
        docs = document_store.list_documents(all_subjects=True)

    counts: Dict[str, int] = {}
    for d in docs:
        counts[d.get("subject_id")] = counts.get(d.get("subject_id"), 0) + 1
    return [
        {"id": s["id"], "name": s["name"], "created_at": s.get("created_at"), "document_count": counts.get(s["id"], 0)}
        for s in subjects
    ]
