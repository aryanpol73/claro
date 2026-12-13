"""Saved chats: every question and answer kept per subject, private to each user."""
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import chat_store
from backend.auth import set_current_subject, set_current_user
from backend.main import app
from tests.test_auth import ALICE, BOB, accounts, headers  # noqa: F401  (accounts is a fixture)
from tests.test_subjects import in_subject, make_subject


def qa(question, answer="An answer.", **extra):
    return {"question": question, "answer": answer, "citations": [{"source": "notes.pdf", "page": 3, "snippet": "..."}], **extra}


def new_chat(client, user, subject_id, message):
    response = client.post("/chats", json={"message": message}, headers=in_subject(user, subject_id))
    assert response.status_code == 201, response.text
    return response.json()["chat"]


def chat_titles(client, user, subject_id):
    return [c["title"] for c in client.get("/chats", headers=in_subject(user, subject_id)).json()["chats"]]


def test_a_chat_keeps_every_question_and_answer_in_order(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    chat = new_chat(client, ALICE, ml, qa("What is a support vector?", grounded=True, steps=[{"name": "retrieve"}]))
    assert chat["title"] == "What is a support vector?" and chat["subject_id"] == ml

    follow_up = client.post(f"/chats/{chat['id']}/messages", json={"message": qa("And the kernel trick?")}, headers=headers(ALICE))
    assert follow_up.status_code == 201

    opened = client.get(f"/chats/{chat['id']}", headers=headers(ALICE)).json()
    assert [m["question"] for m in opened["messages"]] == ["What is a support vector?", "And the kernel trick?"]
    first = opened["messages"][0]
    assert first["citations"][0]["page"] == 3 and first["grounded"] is True and first["steps"] == [{"name": "retrieve"}]


def test_most_recently_used_chat_comes_first(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    older = new_chat(client, ALICE, ml, qa("Bias and variance"))
    new_chat(client, ALICE, ml, qa("Decision trees"))
    assert chat_titles(client, ALICE, ml) == ["Decision trees", "Bias and variance"]

    client.post(f"/chats/{older['id']}/messages", json={"message": qa("Examples?")}, headers=headers(ALICE))
    assert chat_titles(client, ALICE, ml) == ["Bias and variance", "Decision trees"]


def test_chats_stay_in_their_subject(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    db = make_subject(client, ALICE, "DBMS")
    new_chat(client, ALICE, ml, qa("Kernels"))
    new_chat(client, ALICE, db, qa("Joins"))
    assert chat_titles(client, ALICE, ml) == ["Kernels"]
    assert chat_titles(client, ALICE, db) == ["Joins"]


def test_rename_and_delete(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    chat = new_chat(client, ALICE, ml, qa("q " * 200))
    assert len(chat["title"]) <= 120 and chat["title"].endswith("…")

    renamed = client.patch(f"/chats/{chat['id']}", json={"title": "  Unit 3   revision "}, headers=headers(ALICE))
    assert renamed.status_code == 200 and renamed.json()["chat"]["title"] == "Unit 3 revision"
    assert client.patch(f"/chats/{chat['id']}", json={"title": "   "}, headers=headers(ALICE)).status_code == 400

    assert client.delete(f"/chats/{chat['id']}", headers=headers(ALICE)).status_code == 200
    assert client.get(f"/chats/{chat['id']}", headers=headers(ALICE)).status_code == 404
    assert chat_titles(client, ALICE, ml) == []
    assert accounts.tables["chat_messages"] == {}


def test_one_user_cannot_read_or_change_another_users_chats(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    chat = new_chat(client, ALICE, ml, qa("Private question"))
    bob_subject = make_subject(client, BOB, "Physics")

    assert client.get(f"/chats/{chat['id']}", headers=headers(BOB)).status_code == 404
    assert client.post(f"/chats/{chat['id']}/messages", json={"message": qa("Hi")}, headers=headers(BOB)).status_code == 404
    assert client.patch(f"/chats/{chat['id']}", json={"title": "Mine"}, headers=headers(BOB)).status_code == 404
    assert client.delete(f"/chats/{chat['id']}", headers=headers(BOB)).status_code == 404
    assert chat_titles(client, BOB, bob_subject) == []
    # Bob cannot start a chat in Alice's subject either.
    response = client.post("/chats", json={"message": qa("Sneaky")}, headers=in_subject(BOB, ml))
    assert response.status_code == 400
    assert len(client.get(f"/chats/{chat['id']}", headers=headers(ALICE)).json()["messages"]) == 1


def test_bad_requests_are_refused(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    assert client.post("/chats", json={"message": qa("No subject")}, headers=headers(ALICE)).status_code == 400
    assert client.get("/chats", headers=headers(ALICE)).status_code == 400
    assert client.post("/chats", json={"message": {"answer": "no question"}}, headers=in_subject(ALICE, ml)).status_code == 422
    huge = qa("Big", answer="x" * (600 * 1024))
    assert client.post("/chats", json={"message": huge}, headers=in_subject(ALICE, ml)).status_code == 422
    assert client.get("/chats/not-a-chat", headers=headers(ALICE)).status_code == 404


def test_deleting_a_subject_or_resetting_removes_its_chats(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    db = make_subject(client, ALICE, "DBMS")
    new_chat(client, ALICE, ml, qa("Kernels"))
    kept = new_chat(client, ALICE, db, qa("Joins"))

    body = client.delete(f"/subjects/{ml}", headers=headers(ALICE)).json()
    assert body["chats_removed"] == 1
    assert [c["id"] for c in accounts.tables["chats"].values()] == [kept["id"]]
    assert len(accounts.tables["chat_messages"]) == 1

    reset = client.delete("/documents", headers=headers(ALICE)).json()
    assert reset["chats_removed"] == 1
    assert accounts.tables["chats"] == {} and accounts.tables["chat_messages"] == {}


def test_a_database_without_the_chat_tables_says_what_to_run(accounts):
    client = TestClient(app)
    ml = make_subject(client, ALICE, "Machine Learning")
    del accounts.tables["chats"]
    response = client.get("/chats", headers=in_subject(ALICE, ml))
    assert response.status_code == 503 and "schema.sql" in response.json()["detail"]


def test_local_mode_chats(tmp_path, monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    with patch("backend.document_store.UPLOAD_DIR", tmp_path), \
            patch("backend.document_store.METADATA_FILE", tmp_path / "documents_metadata.json"):
        set_current_user(None)
        set_current_subject(None)
        ml, db = "11111111-0000-4000-8000-000000000001", "11111111-0000-4000-8000-000000000002"
        chat = chat_store.create_chat(ml, "Kernels")
        chat_store.add_message(chat["id"], qa("Kernels"))
        chat_store.add_message(chat["id"], qa("Margins"))
        chat_store.create_chat(db, "Joins")
        assert [c["title"] for c in chat_store.list_chats(ml)] == ["Kernels"]
        assert [m["question"] for m in chat_store.get_messages(chat["id"])] == ["Kernels", "Margins"]
        assert chat_store.rename_chat(chat["id"], "SVM")["title"] == "SVM"
        assert chat_store.delete_subject_chats(db) == 1
        assert chat_store.delete_chat(chat["id"]) and chat_store.get_chat(chat["id"]) is None
        assert (tmp_path / "chats.json").exists()
