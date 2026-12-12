"""Tests for the Syllabus Coverage Checker and the Concept Map."""
import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from backend import study
from backend.main import app

NOTES = "n" * 64
SYLLABUS = "s" * 64


def chunk(score, page=1, doc=NOTES, text="Normalization removes redundancy using normal forms."):
    return {"text": text, "score": score, "vector_score": score, "chunk_id": f"{doc}-{page}",
            "document_id": doc, "source": "dbms_notes.pdf", "page": page, "page_type": "page"}


# ---------------------------------------------------------------- parsing

def test_parse_syllabus_units_bullets_and_separators():
    text = """UNIT I: Introduction to DBMS – Data models, Schema; Instances (8 hrs)
Unit 2 - PL/SQL
- Implicit and explicit cursors
• Triggers, Stored procedures
3. Normalization: 1NF, BCNF
Credits: 4"""
    topics = study.parse_syllabus(text)
    names = [t["topic"] for t in topics]
    assert names == ["Introduction to DBMS", "Data models", "Schema", "Instances", "PL/SQL",
                     "Implicit and explicit cursors", "Triggers", "Stored procedures", "Normalization", "1NF", "BCNF"]
    assert topics[0]["unit"] == "Unit I" and topics[-1]["unit"] == "Unit 2"


def test_parse_syllabus_drops_duplicates_and_noise():
    assert [t["topic"] for t in study.parse_syllabus("Joins, joins, 12, Hours: 10\nJoins")] == ["Joins"]


# ---------------------------------------------------------------- coverage

def fake_search(scores):
    def search(query, top_k=3, metadata_filter=None):
        return [chunk(scores[query], page=i + 1) for i in range(2)] if scores.get(query) is not None else []
    return search


def test_coverage_labels_by_best_score():
    scores = {"Normalization": 0.8, "Triggers": 0.55, "Hashing": 0.3, "Indexing": None}
    with patch.object(study, "retrieve_documents", side_effect=fake_search(scores)):
        report = study.check_coverage("Normalization, Triggers, Hashing, Indexing")
    by_topic = {t.topic: t for t in report.topics}
    assert by_topic["Normalization"].status == "covered" and by_topic["Normalization"].citations[0].page == 1
    assert by_topic["Triggers"].status == "partial"
    assert by_topic["Hashing"].status == "missing" and by_topic["Hashing"].citations == []
    assert by_topic["Indexing"].status == "missing" and by_topic["Indexing"].best_score is None
    assert (report.covered, report.partial, report.missing) == (1, 1, 2)
    assert [t.topic for t in report.topics] == ["Normalization", "Triggers", "Hashing", "Indexing"]


def test_coverage_never_counts_the_syllabus_itself():
    filters = []

    def search(query, top_k=3, metadata_filter=None):
        filters.append(metadata_filter)
        return [chunk(0.95, doc=SYLLABUS)]

    with patch.object(study, "retrieve_documents", side_effect=search):
        report = study.check_coverage("Normalization", exclude_document_id=SYLLABUS)
    assert report.topics[0].status == "missing"
    assert filters[0] == {"document_id": {"$nin": [SYLLABUS]}}


def test_coverage_rejects_empty_syllabus():
    with pytest.raises(study.StudyError):
        study.check_coverage("  \n 12 \n")


# ---------------------------------------------------------------- concept map

class ScriptedLLM:
    def __init__(self, reply):
        self.reply, self.prompts = reply, []

    def invoke(self, messages):
        self.prompts.append(messages[-1].content)
        return SimpleNamespace(content=json.dumps(self.reply))


MAP = {"title": "Regularization", "nodes": [
    {"name": "Regularization", "summary": "Penalises large weights.", "sources": [1], "children": [
        {"name": "Lasso (L1)", "summary": "Can set weights to zero.", "sources": [2], "children": []},
        {"name": "Ridge (L2)", "summary": "Shrinks weights, never zero.", "sources": ["2"], "children": []},
        {"name": "Elastic Net", "summary": "Not in the notes.", "sources": [9], "children": []},
    ]},
    {"name": "Uncited idea", "summary": "No source.", "sources": []},
]}


@pytest.fixture
def llm_ready():
    with patch.object(study, "is_llm_configured", return_value=True):
        yield


def test_concept_map_keeps_only_cited_nodes(llm_ready):
    llm = ScriptedLLM(MAP)
    passages = [chunk(0.8, page=4), chunk(0.7, page=5)]
    with patch.object(study, "retrieve_documents", return_value=passages), patch.object(study, "_get_llm", return_value=llm):
        result = study.build_concept_map("Regularization", document_id=NOTES)
    assert [n.name for n in result.nodes] == ["Regularization"]
    assert [c.name for c in result.nodes[0].children] == ["Lasso (L1)", "Ridge (L2)"]
    assert result.nodes[0].children[1].citations == [2]
    assert [s.page for s in result.sources] == [4, 5]
    assert "<context>" in llm.prompts[0]


def test_concept_map_ignores_weak_passages(llm_ready):
    with patch.object(study, "retrieve_documents", return_value=[chunk(0.2)]):
        with pytest.raises(study.StudyError, match="Nothing about"):
            study.build_concept_map("Quantum gravity")


def test_concept_map_needs_a_key():
    with patch.object(study, "is_llm_configured", return_value=False), patch.object(study, "is_gemini_configured", return_value=False):
        with pytest.raises(study.StudyError, match="GROQ_API_KEY"):
            study.build_concept_map("Anything")


def test_concept_map_with_no_cited_nodes_fails(llm_ready):
    llm = ScriptedLLM({"title": "x", "nodes": [{"name": "A", "summary": "b", "sources": [7]}]})
    with patch.object(study, "retrieve_documents", return_value=[chunk(0.8)]), patch.object(study, "_get_llm", return_value=llm):
        with pytest.raises(study.StudyError, match="broader"):
            study.build_concept_map("Normalization")


# ---------------------------------------------------------------- routes

def test_coverage_route(llm_ready):
    with patch.object(study, "retrieve_documents", side_effect=fake_search({"Joins": 0.9, "Hashing": 0.1})):
        response = TestClient(app).post("/study/coverage", json={"syllabus_text": "Joins, Hashing"})
    assert response.status_code == 200
    assert [t["status"] for t in response.json()["topics"]] == ["covered", "missing"]


def test_coverage_route_needs_input():
    response = TestClient(app).post("/study/coverage", json={})
    assert response.status_code == 400


def test_concept_map_route(llm_ready):
    llm = ScriptedLLM(MAP)
    with patch.object(study, "retrieve_documents", return_value=[chunk(0.8), chunk(0.7, page=2)]), \
            patch.object(study, "_get_llm", return_value=llm):
        response = TestClient(app).post("/study/concept-map", json={"topic": "Regularization"})
    assert response.status_code == 200 and response.json()["title"] == "Regularization"
