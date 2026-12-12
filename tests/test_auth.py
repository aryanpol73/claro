"""Accounts mode: sign-in checks, per-user documents and files in Supabase, per-user Pinecone namespaces.

Supabase is replaced by an in-memory fake served through httpx.MockTransport, so these
tests exercise the real HTTP calls the backend makes.
"""
import json
import time
from unittest.mock import patch
from urllib.parse import unquote

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from backend import auth, study, supabase_client
from backend.main import app

SECRET = "test-jwt-secret-that-is-long-enough-for-hs256"
ALICE = "11111111-1111-1111-1111-111111111111"
BOB = "22222222-2222-2222-2222-222222222222"


class FakeSupabase:
    """Just enough PostgREST and Storage to back the documents table and bucket."""

    def __init__(self):
        self.rows = {}   # (user_id, document_id) -> row
        self.files = {}  # path -> bytes

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = unquote(request.url.path)
        params = dict(request.url.params)
        if request.headers.get("apikey") != "service-key":
            return httpx.Response(401, json={"message": "bad key"})

        if path == "/rest/v1/documents":
            user = params.get("user_id", "").removeprefix("eq.")
            doc = params.get("document_id", "").removeprefix("eq.")
            if request.method == "GET":
                rows = [r for (u, d), r in self.rows.items() if u == user and (not doc or d == doc)]
                return httpx.Response(200, json=rows)
            if request.method == "POST":
                row = json.loads(request.content)
                key = (row["user_id"], row["document_id"])
                self.rows[key] = {**self.rows.get(key, {}), **row}
                return httpx.Response(201, json=[self.rows[key]])
            if request.method == "DELETE":
                gone = [k for k in self.rows if k[0] == user and (not doc or k[1] == doc)]
                return httpx.Response(200, json=[self.rows.pop(k) for k in gone])

        prefix = "/storage/v1/object/documents/"
        if path.startswith(prefix):
            name = path[len(prefix):]
            if request.method == "POST":
                self.files[name] = request.content
                return httpx.Response(200, json={"Key": name})
            if request.method == "GET":
                return httpx.Response(200, content=self.files[name]) if name in self.files else httpx.Response(404)
        if path == "/storage/v1/object/list/documents":
            pre = json.loads(request.content)["prefix"]
            return httpx.Response(200, json=[{"name": p.split("/", 1)[1]} for p in self.files if p.startswith(pre + "/")])
        if path == "/storage/v1/object/documents" and request.method == "DELETE":
            gone = [p for p in json.loads(request.content)["prefixes"] if self.files.pop(p, None) is not None]
            return httpx.Response(200, json=[{"name": p} for p in gone])
        return httpx.Response(404, json={"message": f"unhandled {request.method} {path}"})


def token(user_id, expires_in=3600, secret=SECRET):
    claims = {"sub": user_id, "aud": "authenticated", "exp": int(time.time()) + expires_in, "role": "authenticated"}
    return jwt.encode(claims, secret, algorithm="HS256")


def headers(user_id):
    return {"Authorization": f"Bearer {token(user_id)}"}


@pytest.fixture
def accounts(tmp_path, monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-key")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", SECRET)
    fake = FakeSupabase()
    supabase_client.set_client(
        supabase_client.SupabaseClient("https://example.supabase.co", "service-key", transport=httpx.MockTransport(fake))
    )
    with patch("backend.file_store.UPLOAD_DIR", tmp_path), \
            patch("backend.api.is_pinecone_configured", return_value=False):
        yield fake
    supabase_client.set_client(None)


def upload(client, user, name, text):
    return client.post("/upload", files={"file": (name, text.encode(), "text/plain")}, headers=headers(user))


def test_data_routes_need_sign_in(accounts):
    client = TestClient(app)
    assert client.get("/documents").status_code == 401
    assert client.get("/documents", headers={"Authorization": "Bearer nonsense"}).status_code == 401
    expired = {"Authorization": f"Bearer {token(ALICE, expires_in=-60)}"}
    response = client.get("/documents", headers=expired)
    assert response.status_code == 401 and "expired" in response.json()["detail"]
    forged = {"Authorization": f"Bearer {token(ALICE, secret='a-different-secret-of-sufficient-length')}"}
    assert client.get("/documents", headers=forged).status_code == 401


def test_status_is_public_and_reports_accounts(accounts):
    body = TestClient(app).get("/status").json()
    assert body["auth_enabled"] is True and body["total_documents"] == 0
    assert body["key_setup_allowed"] is False


def test_each_user_sees_only_their_own_documents(accounts, tmp_path):
    client = TestClient(app)
    alice_doc = upload(client, ALICE, "alice.txt", "Alice notes about cursors.").json()["document_id"]
    bob_doc = upload(client, BOB, "bob.txt", "Bob notes about joins.").json()["document_id"]

    assert [d["document_id"] for d in client.get("/documents", headers=headers(ALICE)).json()["documents"]] == [alice_doc]
    assert [d["document_id"] for d in client.get("/documents", headers=headers(BOB)).json()["documents"]] == [bob_doc]
    assert client.get(f"/documents/{alice_doc}", headers=headers(BOB)).status_code == 404
    assert client.get(f"/documents/{alice_doc}/file", headers=headers(BOB)).status_code == 404
    assert client.get(f"/documents/{alice_doc}/pages/1", headers=headers(BOB)).status_code == 404

    # Files are stored permanently under each user's folder in the bucket.
    assert set(accounts.files) == {f"{ALICE}/{alice_doc}.txt", f"{BOB}/{bob_doc}.txt"}


def test_files_come_back_after_the_server_disk_is_wiped(accounts, tmp_path):
    client = TestClient(app)
    doc = upload(client, ALICE, "notes.txt", "Normalization removes redundancy.").json()["document_id"]
    for cached in (tmp_path / "users" / ALICE).iterdir():
        cached.unlink()

    page = client.get(f"/documents/{doc}/pages/1", headers=headers(ALICE))
    assert page.status_code == 200 and "Normalization" in page.json()["text"]
    assert client.get(f"/documents/{doc}/file", headers=headers(ALICE)).content == b"Normalization removes redundancy."


def test_same_file_for_two_users_stays_separate(accounts):
    client = TestClient(app)
    a = upload(client, ALICE, "shared.txt", "Same content.").json()["document_id"]
    b = upload(client, BOB, "shared.txt", "Same content.").json()["document_id"]
    assert a == b
    assert client.delete(f"/documents/{a}", headers=headers(ALICE)).status_code == 200
    assert client.get("/documents", headers=headers(ALICE)).json()["documents"] == []
    assert len(client.get("/documents", headers=headers(BOB)).json()["documents"]) == 1
    assert f"{BOB}/{b}.txt" in accounts.files and f"{ALICE}/{a}.txt" not in accounts.files


def test_reset_only_clears_the_signed_in_user(accounts):
    client = TestClient(app)
    upload(client, ALICE, "a1.txt", "one")
    upload(client, ALICE, "a2.txt", "two")
    upload(client, BOB, "b.txt", "three")
    response = client.delete("/documents", headers=headers(ALICE))
    assert response.status_code == 200 and response.json()["documents_removed"] == 2
    assert client.get("/documents", headers=headers(ALICE)).json()["documents"] == []
    assert len(client.get("/documents", headers=headers(BOB)).json()["documents"]) == 1
    assert all(p.startswith(BOB) for p in accounts.files)


def test_key_setup_is_blocked_with_accounts(accounts):
    response = TestClient(app).post("/config/keys", json={"groq_api_key": "x"}, headers=headers(ALICE))
    assert response.status_code == 403


def test_pinecone_namespace_per_user(accounts):
    auth.set_current_user(ALICE)
    assert auth.pinecone_namespace() == f"user-{ALICE}"
    auth.set_current_user(None)
    with pytest.raises(RuntimeError):
        auth.pinecone_namespace()


def test_pinecone_calls_use_the_users_namespace(accounts):
    seen = []

    class FakeIndex:
        def query(self, **kwargs):
            seen.append(kwargs["namespace"])
            return {"matches": []}

    client = TestClient(app)
    upload(client, BOB, "b.txt", "Bob's notes")
    with patch("backend.hybrid_search.get_pinecone_index", return_value=FakeIndex()), \
            patch("backend.hybrid_search.get_embeddings") as embeddings:
        embeddings.return_value.embed_query.return_value = [0.0] * 768
        response = client.post("/study/coverage", json={"syllabus_text": "Joins, Hashing"}, headers=headers(BOB))
    assert response.status_code == 200
    # Coverage searches run on worker threads; each must still search Bob's namespace.
    assert seen == [f"user-{BOB}", f"user-{BOB}"]


def test_local_mode_needs_no_sign_in(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    assert not auth.auth_enabled()
    assert TestClient(app).get("/status").json()["auth_enabled"] is False
    auth.set_current_user(None)
    assert auth.pinecone_namespace() == ""
    assert study.parse_syllabus("Joins, Hashing")  # module imports fine without Supabase
