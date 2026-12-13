"""Subjects: each user's folders of documents, and searches that stay inside one subject."""
import json
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import document_store, subject_store
from backend.auth import set_current_subject, set_current_user
from backend.main import app
from tests.test_auth import ALICE, BOB, accounts, headers  # noqa: F401  (accounts is a fixture)


def in_subject(user, subject_id=None):
    h = headers(user)
    if subject_id:
        h["X-Claro-Subject"] = subject_id
    return h


def make_subject(client, user, name):
    response = client.post("/subjects", json={"name": name}, headers=headers(user))
    assert response.status_code == 201, response.text
    return response.json()["subject"]["id"]


def upload(client, user, subject_id, name, text):
    return client.post(
        "/upload", files={"file": (name, text.encode(), "text/plain")}, headers=in_subject(user, subject_id)
    ).json()


def doc_ids(client, user, subject_id=None):
    return [d["document_id"] for d in client.get("/documents", headers=in_subject(user, subject_id)).json()["documents"]]


def subjects(client, user):
    return {s["name"]: s for s in client.get("/subjects", headers=headers(user)).json()["subjects"]}


def test_create_rename_and_name_rules(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "  Machine   Learning ")
    assert list(subjects(client, ALICE)) == ["Machine Learning"]

    duplicate = client.post("/subjects", json={"name": "machine learning"}, headers=headers(ALICE))
    assert duplicate.status_code == 400 and "already" in duplicate.json()["detail"]
    assert client.post("/subjects", json={"name": "   "}, headers=headers(ALICE)).status_code == 400
    assert client.post("/subjects", json={"name": "x" * 61}, headers=headers(ALICE)).status_code == 400

    renamed = client.patch(f"/subjects/{ml}", json={"name": "ML"}, headers=headers(ALICE))
    assert renamed.status_code == 200 and renamed.json()["subject"]["name"] == "ML"
    assert list(subjects(client, ALICE)) == ["ML"]


def test_documents_stay_in_their_subject(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    db = make_subject(client, ALICE, "DBMS")
    svm = upload(client, ALICE, ml, "svm.txt", "Support vector machines.")["document_id"]
    joins = upload(client, ALICE, db, "joins.txt", "Nested loop joins.")["document_id"]

    assert doc_ids(client, ALICE, ml) == [svm]
    assert doc_ids(client, ALICE, db) == [joins]
    assert sorted(doc_ids(client, ALICE)) == sorted([svm, joins])  # no subject named: everything
    counts = {name: s["document_count"] for name, s in subjects(client, ALICE).items()}
    assert counts == {"Machine Learning": 1, "DBMS": 1}

    status = client.get("/status", headers=in_subject(ALICE, ml)).json()
    assert status["total_documents"] == 1


def test_same_file_in_another_subject_is_offered_as_a_move(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    db = make_subject(client, ALICE, "DBMS")
    doc = upload(client, ALICE, ml, "common.txt", "Shared syllabus text.")["document_id"]

    again = upload(client, ALICE, db, "common.txt", "Shared syllabus text.")
    assert again["skipped"] is True and again["other_subject"] == {"id": ml, "name": "Machine Learning"}
    assert doc_ids(client, ALICE, db) == [] and doc_ids(client, ALICE, ml) == [doc]

    moved = client.post(f"/documents/{doc}/move", json={"subject_id": db}, headers=headers(ALICE))
    assert moved.status_code == 200 and moved.json()["document"]["subject_id"] == db
    assert doc_ids(client, ALICE, db) == [doc] and doc_ids(client, ALICE, ml) == []


def test_documents_from_before_subjects_go_into_general(accounts):
    client = TestClient(app)
    # Uploaded by a page that sends no subject, as before this feature.
    old = client.post("/upload", files={"file": ("old.txt", b"Older notes.", "text/plain")}, headers=headers(ALICE))
    assert old.json()["document"]["subject_id"] is None

    listed = subjects(client, ALICE)
    assert list(listed) == ["General"] and listed["General"]["document_count"] == 1
    assert doc_ids(client, ALICE, listed["General"]["id"]) == [old.json()["document_id"]]
    # Listing again does not make a second "General".
    assert list(subjects(client, ALICE)) == ["General"]


def test_one_user_cannot_touch_another_users_subject(accounts):
    client = TestClient(app)
    alice_ml = make_subject(client, ALICE, "Machine Learning")
    alice_doc = upload(client, ALICE, alice_ml, "a.txt", "Alice's notes.")["document_id"]

    assert subjects(client, BOB) == {}
    bob_upload = client.post(
        "/upload", files={"file": ("b.txt", b"Bob's notes.", "text/plain")}, headers=in_subject(BOB, alice_ml)
    )
    assert bob_upload.status_code == 404
    assert doc_ids(client, BOB, alice_ml) == []
    assert client.patch(f"/subjects/{alice_ml}", json={"name": "Mine"}, headers=headers(BOB)).status_code == 404
    assert client.delete(f"/subjects/{alice_ml}", headers=headers(BOB)).status_code == 404

    bob_db = make_subject(client, BOB, "DBMS")
    assert client.post(f"/documents/{alice_doc}/move", json={"subject_id": bob_db}, headers=headers(BOB)).status_code == 404
    assert client.post(f"/documents/{alice_doc}/move", json={"subject_id": alice_ml}, headers=headers(BOB)).status_code == 404
    assert doc_ids(client, ALICE, alice_ml) == [alice_doc]


def test_a_malformed_subject_header_is_refused(accounts):
    client = TestClient(app)
    assert client.get("/documents", headers=in_subject(ALICE, "not-a-subject")).status_code == 400


def test_a_database_without_the_subjects_table_says_what_to_run(accounts):
    del accounts.tables["subjects"]  # schema.sql not run again yet
    client = TestClient(app)
    response = client.get("/subjects", headers=headers(ALICE))
    assert response.status_code == 503 and "schema.sql" in response.json()["detail"]
    assert client.post("/subjects", json={"name": "ML"}, headers=headers(ALICE)).status_code == 503


def test_deleting_a_subject_deletes_its_documents_only(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    db = make_subject(client, ALICE, "DBMS")
    upload(client, ALICE, ml, "one.txt", "One.")
    upload(client, ALICE, ml, "two.txt", "Two.")
    kept = upload(client, ALICE, db, "joins.txt", "Joins.")["document_id"]

    response = client.delete(f"/subjects/{ml}", headers=headers(ALICE))
    assert response.status_code == 200 and response.json()["documents_removed"] == 2
    assert list(subjects(client, ALICE)) == ["DBMS"]
    assert doc_ids(client, ALICE) == [kept]
    assert set(accounts.files) == {f"{ALICE}/{kept}.txt"}


def test_reset_removes_subjects_too(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    upload(client, ALICE, ml, "one.txt", "One.")
    body = client.delete("/documents", headers=headers(ALICE)).json()
    assert body["documents_removed"] == 1 and body["subjects_removed"] == 1
    assert subjects(client, ALICE) == {}


def test_search_only_covers_the_current_subject(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    db = make_subject(client, ALICE, "DBMS")
    svm = upload(client, ALICE, ml, "svm.txt", "Support vector machines.")["document_id"]
    upload(client, ALICE, db, "joins.txt", "Nested loop joins.")
    filters = []

    class FakeIndex:
        def query(self, **kwargs):
            filters.append(kwargs["filter"])
            return {"matches": []}

    with patch("backend.hybrid_search.get_pinecone_index", return_value=FakeIndex()), \
            patch("backend.hybrid_search.get_embeddings") as embeddings:
        embeddings.return_value.embed_query.return_value = [0.0] * 768
        response = client.post("/study/coverage", json={"syllabus_text": "Kernels, Margins"}, headers=in_subject(ALICE, ml))
    assert response.status_code == 200
    assert filters and all(f == {"document_id": {"$in": [svm]}} for f in filters)


def test_local_mode_subjects(tmp_path, monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    metadata = tmp_path / "documents_metadata.json"
    metadata.write_text(json.dumps({"a" * 64: {"document_id": "a" * 64, "original_filename": "old.pdf"}}), encoding="utf-8")
    with patch("backend.document_store.UPLOAD_DIR", tmp_path), patch("backend.document_store.METADATA_FILE", metadata):
        set_current_user(None)
        set_current_subject(None)
        listed = subject_store.list_subjects()
        assert [(s["name"], s["document_count"]) for s in listed] == [("General", 1)]

        ml = subject_store.create_subject("Machine Learning")
        assert document_store.set_document_subject("a" * 64, ml["id"])
        set_current_subject(ml["id"])
        assert [d["document_id"] for d in document_store.list_documents()] == ["a" * 64]
        set_current_subject(listed[0]["id"])
        assert document_store.list_documents() == []
        set_current_subject(None)
        assert (tmp_path / "subjects.json").exists()
