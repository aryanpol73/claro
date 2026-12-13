"""Thin Supabase client for the backend: the documents, subjects and chats tables and the file bucket.

The backend uses the service-role key, which bypasses row-level security, so every
call here filters by user id itself. Row-level security stays on with no policies, so
the public anon key used by the browser can never read these tables or files.
"""

from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx

from backend.auth import supabase_service_key, supabase_url

TABLE = "documents"
SUBJECTS = "subjects"
CHATS = "chats"
MESSAGES = "chat_messages"
BUCKET = "documents"
TIMEOUT = httpx.Timeout(30.0, connect=10.0)


class SupabaseError(RuntimeError):
    pass


class SupabaseClient:
    def __init__(self, url: str, key: str, transport: Optional[httpx.BaseTransport] = None):
        self.url = url
        self.headers = {"apikey": key, "Authorization": f"Bearer {key}"}
        self.http = httpx.Client(timeout=TIMEOUT, transport=transport)

    def _check(self, response: httpx.Response, allow_404: bool = False) -> httpx.Response:
        if response.status_code == 404 and allow_404:
            return response
        if response.status_code >= 400:
            raise SupabaseError(f"Supabase {response.request.method} failed ({response.status_code}): {response.text[:300]}")
        return response

    # ------------------------------------------------------------ documents table

    def select_documents(
        self, user_id: str, document_id: Optional[str] = None, subject_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        params = {"select": "*", "user_id": f"eq.{user_id}", "order": "uploaded_at.desc"}
        if document_id:
            params["document_id"] = f"eq.{document_id}"
        if subject_id:
            params["subject_id"] = f"eq.{subject_id}"
        response = self.http.get(f"{self.url}/rest/v1/{TABLE}", params=params, headers=self.headers)
        return self._check(response).json()

    def update_documents(self, user_id: str, values: Dict[str, Any], **filters: str) -> int:
        """Set columns on the user's documents matching PostgREST filters, e.g. subject_id="is.null"."""
        params = {"user_id": f"eq.{user_id}", **filters}
        headers = {**self.headers, "Prefer": "return=representation"}
        response = self.http.patch(f"{self.url}/rest/v1/{TABLE}", params=params, json=values, headers=headers)
        return len(self._check(response).json())

    def upsert_document(self, row: Dict[str, Any]) -> Dict[str, Any]:
        headers = {**self.headers, "Prefer": "resolution=merge-duplicates,return=representation"}
        response = self.http.post(
            f"{self.url}/rest/v1/{TABLE}",
            params={"on_conflict": "user_id,document_id"},
            json=row,
            headers=headers,
        )
        rows = self._check(response).json()
        return rows[0] if rows else row

    def delete_documents(self, user_id: str, document_id: Optional[str] = None) -> int:
        params = {"user_id": f"eq.{user_id}"}
        if document_id:
            params["document_id"] = f"eq.{document_id}"
        headers = {**self.headers, "Prefer": "return=representation"}
        response = self.http.delete(f"{self.url}/rest/v1/{TABLE}", params=params, headers=headers)
        return len(self._check(response).json())

    # ------------------------------------------------------------ subjects table

    def select_subjects(self, user_id: str, subject_id: Optional[str] = None) -> List[Dict[str, Any]]:
        params = {"select": "id,name,created_at", "user_id": f"eq.{user_id}", "order": "created_at.asc"}
        if subject_id:
            params["id"] = f"eq.{subject_id}"
        response = self.http.get(f"{self.url}/rest/v1/{SUBJECTS}", params=params, headers=self.headers)
        return self._check(response).json()

    def insert_subject(self, user_id: str, name: str) -> Dict[str, Any]:
        headers = {**self.headers, "Prefer": "return=representation"}
        response = self.http.post(
            f"{self.url}/rest/v1/{SUBJECTS}", json={"user_id": user_id, "name": name}, headers=headers
        )
        return self._check(response).json()[0]

    def update_subject(self, user_id: str, subject_id: str, name: str) -> bool:
        params = {"user_id": f"eq.{user_id}", "id": f"eq.{subject_id}"}
        headers = {**self.headers, "Prefer": "return=representation"}
        response = self.http.patch(f"{self.url}/rest/v1/{SUBJECTS}", params=params, json={"name": name}, headers=headers)
        return bool(self._check(response).json())

    def delete_subjects(self, user_id: str, subject_id: Optional[str] = None) -> int:
        params = {"user_id": f"eq.{user_id}"}
        if subject_id:
            params["id"] = f"eq.{subject_id}"
        headers = {**self.headers, "Prefer": "return=representation"}
        response = self.http.delete(f"{self.url}/rest/v1/{SUBJECTS}", params=params, headers=headers)
        return len(self._check(response).json())

    # ------------------------------------------------------------ chats

    def _rows(self, method: str, table: str, params: Dict[str, str], body: Any = None) -> List[Dict[str, Any]]:
        headers = {**self.headers, "Prefer": "return=representation"}
        response = self.http.request(method, f"{self.url}/rest/v1/{table}", params=params, json=body, headers=headers)
        return self._check(response).json()

    def select_chats(self, user_id: str, chat_id: Optional[str] = None, subject_id: Optional[str] = None,
                     limit: int = 500) -> List[Dict[str, Any]]:
        params = {
            "select": "id,subject_id,title,created_at,updated_at",
            "user_id": f"eq.{user_id}",
            "order": "updated_at.desc",
            "limit": str(limit),
        }
        if chat_id:
            params["id"] = f"eq.{chat_id}"
        if subject_id:
            params["subject_id"] = f"eq.{subject_id}"
        return self._rows("GET", CHATS, params)

    def insert_chat(self, user_id: str, subject_id: str, title: str) -> Dict[str, Any]:
        rows = self._rows("POST", CHATS, {"select": "id,subject_id,title,created_at,updated_at"},
                          {"user_id": user_id, "subject_id": subject_id, "title": title})
        return rows[0]

    def update_chat(self, user_id: str, chat_id: str, values: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        rows = self._rows("PATCH", CHATS, {"user_id": f"eq.{user_id}", "id": f"eq.{chat_id}",
                                           "select": "id,subject_id,title,created_at,updated_at"}, values)
        return rows[0] if rows else None

    def delete_chats(self, user_id: str, chat_id: Optional[str] = None, subject_id: Optional[str] = None) -> int:
        params = {"user_id": f"eq.{user_id}"}
        if chat_id:
            params["id"] = f"eq.{chat_id}"
        if subject_id:
            params["subject_id"] = f"eq.{subject_id}"
        return len(self._rows("DELETE", CHATS, params))

    def select_messages(self, user_id: str, chat_id: str) -> List[Dict[str, Any]]:
        params = {"select": "id,message,created_at", "user_id": f"eq.{user_id}", "chat_id": f"eq.{chat_id}", "order": "id.asc"}
        return self._rows("GET", MESSAGES, params)

    def insert_message(self, user_id: str, chat_id: str, message: Dict[str, Any]) -> None:
        self._rows("POST", MESSAGES, {"select": "id"}, {"user_id": user_id, "chat_id": chat_id, "message": message})

    # ------------------------------------------------------------ file bucket

    def _object_url(self, path: str) -> str:
        return f"{self.url}/storage/v1/object/{BUCKET}/{quote(path)}"

    def upload_file(self, path: str, data: bytes, content_type: str) -> None:
        headers = {**self.headers, "Content-Type": content_type, "x-upsert": "true"}
        self._check(self.http.post(self._object_url(path), content=data, headers=headers))

    def download_file(self, path: str) -> Optional[bytes]:
        response = self._check(self.http.get(self._object_url(path), headers=self.headers), allow_404=True)
        if response.status_code == 404:
            return None
        return response.content

    def list_files(self, prefix: str) -> List[str]:
        response = self.http.post(
            f"{self.url}/storage/v1/object/list/{BUCKET}",
            json={"prefix": prefix, "limit": 1000, "offset": 0},
            headers=self.headers,
        )
        return [f"{prefix}/{item['name']}" for item in self._check(response).json() if item.get("name")]

    def delete_files(self, paths: List[str]) -> int:
        if not paths:
            return 0
        response = self.http.request(
            "DELETE", f"{self.url}/storage/v1/object/{BUCKET}", json={"prefixes": paths}, headers=self.headers
        )
        return len(self._check(response, allow_404=True).json() or []) if response.status_code != 404 else 0


_client: Optional[SupabaseClient] = None


def get_client() -> SupabaseClient:
    global _client
    if _client is None or _client.url != supabase_url():
        _client = SupabaseClient(supabase_url(), supabase_service_key())
    return _client


def set_client(client: Optional[SupabaseClient]) -> None:
    """For tests: swap in a client backed by a fake transport."""
    global _client
    _client = client
