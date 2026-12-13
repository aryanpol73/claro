import json
import os
from collections import OrderedDict
from pathlib import Path
from threading import Lock
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool

from backend.config import (
    ALLOWED_EXTENSIONS,
    MAX_FILE_SIZE_MB,
    is_gemini_configured,
    is_groq_configured,
    is_llm_configured,
    is_key_setup_allowed,
    is_pinecone_configured,
    update_api_keys,
)
from backend.agent import run_agent, stream_agent
from backend.auth import (
    auth_enabled,
    current_subject_id,
    current_user_id,
    has_user,
    is_subject_id,
    is_uuid,
    require_user,
)
from backend import chat_store
from backend import file_store
from backend.document_metadata import generate_document_id
from backend.document_loader import load_document
from backend.document_store import (
    clear_all_documents,
    delete_document as delete_document_meta,
    get_document as get_document_meta,
    list_documents as list_documents_meta,
    save_document,
    set_document_subject,
    update_document_summary,
)
from backend.supabase_client import SupabaseError
from backend.subject_store import (
    SubjectError,
    create_subject,
    delete_all_subject_records,
    delete_subject_record,
    get_subject,
    list_subjects,
    rename_subject,
)
from backend.ingestion_pipeline import ingest_document
from backend.rag import (
    PAGE_TYPE_LABELS,
    RAGResponse,
    summarize_document,
    synthesize_cross_documents,
)
from backend.vectorstore import delete_all_vectors, delete_vectors_by_document_id, document_exists
from backend.study import ConceptMap, CoverageReport, StudyError, build_concept_map, check_coverage

router = APIRouter(dependencies=[Depends(require_user)])


class HistoryTurn(BaseModel):
    question: str = Field(..., max_length=2000)
    answer: str = Field(default="", max_length=20000)


class QuestionInput(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)
    history: List[HistoryTurn] = Field(
        default_factory=list,
        max_length=20,
        description="Earlier question/answer pairs of this chat, oldest first (conversation memory).",
    )
    document_id: Optional[str] = Field(
        default=None,
        description="Optional 64-char SHA-256 document_id to scope retrieval.",
    )
    top_k: Optional[int] = Field(default=4, ge=1, le=15)

    @field_validator("document_id", mode="before")
    @classmethod
    def clean_document_id(cls, value: Optional[str]) -> Optional[str]:
        if not value or str(value).strip() == "":
            return None
        cleaned = str(value).strip()
        if len(cleaned) == 64 and cleaned.isalnum():
            return cleaned
        raise ValueError("document_id must be a valid 64-character SHA-256 hex string.")


class SynthesizeInput(BaseModel):
    topic: str = Field(..., min_length=2, max_length=2000)
    document_ids: Optional[List[str]] = Field(
        default=None,
        description="Optional list of document IDs to synthesize across. If empty, uses whole library.",
    )


class CompareInput(BaseModel):
    document_ids: List[str] = Field(..., min_length=2, max_length=10)
    focus: Optional[str] = Field(
        default="Compare research objectives, methodology, key findings, and limitations.",
        max_length=1000,
    )


class KeysInput(BaseModel):
    groq_api_key: Optional[str] = None
    google_api_key: Optional[str] = None
    pinecone_api_key: Optional[str] = None
    pinecone_index_name: Optional[str] = None
    llm_model: Optional[str] = None



def _local_file(document_id: str, original_filename: Optional[str] = None) -> Optional[Path]:
    """Local copy of a stored document (fetched from permanent storage if needed)."""
    if original_filename is None:
        meta = get_document_meta(document_id)
        original_filename = meta.get("original_filename") if meta else None
    return file_store.local_file(document_id, original_filename)


@router.get("/")
def home():
    return {
        "app": "Claro",
        "description": "AI-Powered Academic Research Assistant",
        "version": "1.0.0",
        "status": "operational",
    }


@router.get("/health")
@router.get("/status")
def system_status():
    docs = list_documents_meta() if has_user() else []
    return {
        "status": "ready",
        "groq_configured": is_groq_configured(),
        "gemini_configured": is_gemini_configured(),
        "llm_configured": is_llm_configured(),
        "pinecone_configured": is_pinecone_configured(),
        "total_documents": len(docs),
        "allowed_extensions": list(ALLOWED_EXTENSIONS),
        "max_file_size_mb": MAX_FILE_SIZE_MB,
        "llm_model": os.getenv("LLM_MODEL", "openai/gpt-oss-20b"),
        "key_setup_allowed": is_key_setup_allowed(),
        "auth_enabled": auth_enabled(),
    }


@router.get("/config")
def get_config():
    return {
        "groq_configured": is_groq_configured(),
        "gemini_configured": is_gemini_configured(),
        "llm_configured": is_llm_configured(),
        "pinecone_configured": is_pinecone_configured(),
        "pinecone_index_name": os.getenv("PINECONE_INDEX_NAME", "academic-files-rag"),
        "llm_model": os.getenv("LLM_MODEL", "openai/gpt-oss-20b"),
        "key_setup_allowed": is_key_setup_allowed(),
    }


@router.post("/config/keys")
def set_api_keys(payload: KeysInput):
    if not is_key_setup_allowed():
        raise HTTPException(
            status_code=403,
            detail="API keys are managed on the server. Set ALLOW_KEY_SETUP=true on the server to change them here.",
        )
    result = update_api_keys(
        groq_api_key=payload.groq_api_key,
        google_api_key=payload.google_api_key,
        pinecone_api_key=payload.pinecone_api_key,
        pinecone_index_name=payload.pinecone_index_name,
        llm_model=payload.llm_model,
    )
    return {
        "status": "success",
        "message": "Configuration updated successfully",
        **result,
    }


@router.post("/documents/{document_id}/index")
async def index_document_endpoint(document_id: str):
    """Index or re-index a single document into Pinecone."""
    meta = get_document_meta(document_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Document not found.")

    file_path = await run_in_threadpool(_local_file, document_id, meta.get("original_filename"))
    if not file_path:
        raise HTTPException(status_code=404, detail="Stored document file not found.")

    if not is_pinecone_configured():
        raise HTTPException(status_code=400, detail="PINECONE_API_KEY is required to index documents.")

    res = await run_in_threadpool(
        ingest_document,
        str(file_path),
        document_id,
        meta.get("original_filename"),
    )
    return {
        "status": "success",
        "message": f"Successfully indexed {res.get('total_chunks', 0)} chunks into vector store.",
        **res,
    }


@router.post("/documents/index-all")
async def index_all_documents_endpoint():
    """Batch-index all documents that are pending index or stored."""
    if not is_pinecone_configured():
        raise HTTPException(status_code=400, detail="PINECONE_API_KEY is required to index documents.")

    docs = list_documents_meta()
    results = []
    for doc in docs:
        doc_id = doc.get("document_id")
        file_path = await run_in_threadpool(_local_file, doc_id, doc.get("original_filename"))
        if file_path:
            try:
                res = await run_in_threadpool(
                    ingest_document,
                    str(file_path),
                    doc_id,
                    doc.get("original_filename"),
                )
                results.append({"document_id": doc_id, "status": "success", "chunks": res.get("total_chunks", 0)})
            except Exception as e:
                results.append({"document_id": doc_id, "status": "failed", "error": str(e)})
    return {
        "status": "complete",
        "indexed_count": len([r for r in results if r["status"] == "success"]),
        "results": results,
    }


def _agent_kwargs(request: QuestionInput) -> Dict[str, Any]:
    return {
        "question": request.question,
        "history": [turn.model_dump() for turn in request.history],
        "document_id": request.document_id,
        "top_k": request.top_k or 4,
    }


@router.post("/ask", response_model=RAGResponse)
def ask(request: QuestionInput) -> RAGResponse:
    """Answer a research question through the agent, with cite-or-refuse grounding."""
    try:
        return run_agent(**_agent_kwargs(request))
    except Exception as e:
        safe_err = str(e).encode("ascii", "replace").decode("ascii")
        print(f"Error in /ask route: {safe_err}")
        raise HTTPException(status_code=500, detail=f"Failed to answer question: {safe_err}")


@router.post("/ask/stream")
def ask_stream(request: QuestionInput) -> StreamingResponse:
    """Same as /ask, but streams each agent step as a server-sent event, then the result."""
    kwargs = _agent_kwargs(request)

    def events():
        for event in stream_agent(**kwargs):
            yield f"event: {event['type']}\ndata: {json.dumps(event['data'], default=str)}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class CoverageInput(BaseModel):
    syllabus_text: Optional[str] = Field(default=None, max_length=20000)
    syllabus_document_id: Optional[str] = None
    document_ids: List[str] = Field(default_factory=list, max_length=50)


class ConceptMapInput(BaseModel):
    topic: str = Field(min_length=1, max_length=300)
    document_id: Optional[str] = None


def _document_text(document_id: str) -> str:
    meta = get_document_meta(document_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Syllabus document not found.")
    path = _local_file(document_id, meta.get("original_filename"))
    if not path:
        raise HTTPException(status_code=404, detail="The syllabus file is missing. Upload it again.")
    return "\n".join(page.page_content for page in load_document(str(path)))


@router.post("/study/coverage", response_model=CoverageReport)
def syllabus_coverage(request: CoverageInput) -> CoverageReport:
    """Label every syllabus topic covered, partly covered or missing in the notes, with page links."""
    text = (request.syllabus_text or "").strip()
    if not text and request.syllabus_document_id:
        text = _document_text(request.syllabus_document_id)
    if not text:
        raise HTTPException(status_code=400, detail="Paste your syllabus or pick the syllabus document.")
    try:
        return check_coverage(
            text,
            document_ids=request.document_ids or None,
            exclude_document_id=request.syllabus_document_id,
        )
    except StudyError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/study/concept-map", response_model=ConceptMap)
def concept_map(request: ConceptMapInput) -> ConceptMap:
    """Build a clickable concept map for a unit or topic, every node cited."""
    try:
        return build_concept_map(request.topic, document_id=request.document_id or None)
    except StudyError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/synthesize", response_model=RAGResponse)
def synthesize(request: SynthesizeInput) -> RAGResponse:
    """Synthesize academic findings across multiple papers."""
    try:
        return synthesize_cross_documents(
            topic=request.topic,
            document_ids=request.document_ids,
        )
    except Exception as e:
        safe_err = str(e).encode("ascii", "replace").decode("ascii")
        print(f"Error in /synthesize route: {safe_err}")
        raise HTTPException(status_code=500, detail=f"Failed to synthesize documents: {safe_err}")


@router.post("/compare", response_model=RAGResponse)
def compare(request: CompareInput) -> RAGResponse:
    """Compare two or more selected papers on methods, findings, and limitations."""
    prompt = (
        f"Comparative Analysis Focus: {request.focus}\n"
        f"Compare and contrast the provided documents in terms of objectives, methodology, datasets, and conclusions."
    )
    try:
        return synthesize_cross_documents(
            topic=prompt,
            document_ids=request.document_ids,
        )
    except Exception as e:
        safe_err = str(e).encode("ascii", "replace").decode("ascii")
        print(f"Error in /compare route: {safe_err}")
        raise HTTPException(status_code=500, detail=f"Failed to compare documents: {safe_err}")


@router.post("/upload")
async def upload_file(file: UploadFile = File(...)) -> dict:
    """
    Ingest an academic document using SHA-256 content hashing.
    Duplicate files are idempotently recognized and skipped.
    """
    original_filename = Path(file.filename or "document.pdf").name
    file_ext = Path(original_filename).suffix.lower()

    if file_ext == ".ppt":
        raise HTTPException(
            status_code=400,
            detail="Old .ppt files are not supported. Open the file in PowerPoint, save it as .pptx and upload again.",
        )

    if file_ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file format '{file_ext}'. Allowed formats: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
        )

    try:
        file_bytes = await file.read()

        if not file_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")

        file_size_bytes = len(file_bytes)
        file_size_mb = file_size_bytes / (1024 * 1024)

        if file_size_mb > MAX_FILE_SIZE_MB:
            raise HTTPException(
                status_code=400,
                detail=f"File exceeds maximum allowed size of {MAX_FILE_SIZE_MB} MB.",
            )

        document_id = generate_document_id(file_bytes)

        subject_id = current_subject_id()
        if subject_id and not await run_in_threadpool(get_subject, subject_id):
            raise HTTPException(status_code=404, detail="This subject no longer exists. Pick a subject and upload again.")
        existing = await run_in_threadpool(get_document_meta, document_id)
        if existing and subject_id and existing.get("subject_id") not in (None, subject_id):
            other = await run_in_threadpool(get_subject, existing["subject_id"])
            if other:
                # One document, one subject: say where it is and let the user move it here.
                return {
                    "message": f'Already in your "{other["name"]}" subject',
                    "document_id": document_id,
                    "filename": existing.get("original_filename") or original_filename,
                    "skipped": True,
                    "other_subject": {"id": other["id"], "name": other["name"]},
                    "document": existing,
                }

        stored_path = await run_in_threadpool(file_store.save_file, document_id, original_filename, file_bytes)

        # If vector database is not configured yet, save file and extract metadata with pending_index status
        if not is_pinecone_configured():
            try:
                pages = await run_in_threadpool(load_document, str(stored_path))
                total_pages = len(pages)
            except Exception:
                total_pages = 0

            meta = save_document(
                document_id=document_id,
                original_filename=original_filename,
                stored_filename=stored_path.name,
                size_bytes=file_size_bytes,
                file_extension=file_ext,
                total_pages=total_pages,
                total_chunks=0,
                status="pending_index",
            )
            return {
                "message": f"Document uploaded ({total_pages} pages). Configure PINECONE_API_KEY in Setup to enable semantic search.",
                "document_id": document_id,
                "filename": original_filename,
                "skipped": False,
                "needs_indexing": True,
                "missing_keys": ["PINECONE_API_KEY"],
                "document": meta,
            }

        # Check if already indexed in Pinecone
        already_indexed = await run_in_threadpool(document_exists, document_id)
        if already_indexed:
            meta = save_document(
                document_id=document_id,
                original_filename=original_filename,
                stored_filename=stored_path.name,
                size_bytes=file_size_bytes,
                file_extension=file_ext,
                status="ready",
            )
            return {
                "message": "Document already indexed",
                "document_id": document_id,
                "filename": original_filename,
                "skipped": True,
                "document": meta,
            }

        # Ingest into vector store and index
        result = await run_in_threadpool(
            ingest_document,
            str(stored_path),
            document_id,
            original_filename,
        )

        doc_meta = get_document_meta(document_id)
        result["filename"] = original_filename
        result["skipped"] = False
        result["document"] = doc_meta
        return result

    except HTTPException:
        raise
    except Exception as e:
        print(f"UPLOAD ERROR: {e}")
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Failed to process document: {str(e)}")


@router.get("/files")
@router.get("/documents")
def list_files():
    """List all registered academic documents with full metadata."""
    try:
        docs = list_documents_meta()
        # Maintain backward compatibility with older 'name' attribute
        formatted_files = []
        for doc in docs:
            item = dict(doc)
            item["name"] = doc.get("original_filename") or doc.get("stored_filename") or doc.get("document_id")
            item["filename"] = item["name"]
            item["modified"] = doc.get("uploaded_at")
            formatted_files.append(item)
        return {"files": formatted_files, "documents": docs}
    except Exception as e:
        print(f"LIST FILES ERROR: {e}")
        raise HTTPException(status_code=500, detail="Failed to list documents.")


@router.get("/documents/{document_id}")
def get_document_details(document_id: str):
    """Retrieve detailed metadata for a specific document."""
    meta = get_document_meta(document_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Document not found.")
    return meta


@router.post("/documents/{document_id}/summarize")
def summarize_doc(document_id: str):
    """Generate an Academic Executive Brief for a document."""
    meta = get_document_meta(document_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Document not found.")

    original_filename = meta.get("original_filename", "document.pdf")
    result = summarize_document(document_id, original_filename)

    if result.get("status") == "success" and result.get("summary"):
        update_document_summary(document_id, result["summary"])

    return result


MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}

# Parsed pages of recently viewed documents, for the non-PDF preview.
_PAGE_CACHE: "OrderedDict[tuple, List[Any]]" = OrderedDict()
_PAGE_CACHE_LOCK = Lock()
_PAGE_CACHE_SIZE = 8


def _document_pages(document_id: str, stored_path: Path) -> List[Any]:
    key = (current_user_id(), document_id)
    with _PAGE_CACHE_LOCK:
        if key in _PAGE_CACHE:
            _PAGE_CACHE.move_to_end(key)
            return _PAGE_CACHE[key]
    pages = load_document(str(stored_path))
    with _PAGE_CACHE_LOCK:
        _PAGE_CACHE[key] = pages
        while len(_PAGE_CACHE) > _PAGE_CACHE_SIZE:
            _PAGE_CACHE.popitem(last=False)
    return pages


@router.get("/documents/{document_id}/pages/{page}")
async def get_document_page(document_id: str, page: int):
    """Text of one page, slide or section, for previewing files the browser cannot show."""
    meta = get_document_meta(document_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Document not found.")
    stored_path = await run_in_threadpool(_local_file, document_id, meta.get("original_filename"))
    if not stored_path:
        raise HTTPException(status_code=404, detail="Stored document file not found.")

    pages = await run_in_threadpool(_document_pages, document_id, stored_path)
    if not pages:
        raise HTTPException(status_code=404, detail="No readable text in this document.")

    number = min(max(page, 1), len(pages))
    current = pages[number - 1]
    page_type = str(current.metadata.get("page_type") or "page")
    return {
        "document_id": document_id,
        "filename": meta.get("original_filename"),
        "page": number,
        "page_type": page_type,
        "page_label": PAGE_TYPE_LABELS.get(page_type, "Page"),
        "total": len(pages),
        "text": current.page_content,
    }


@router.get("/documents/{document_id}/file")
@router.get("/files/{filename}")
def get_file(document_id: Optional[str] = None, filename: Optional[str] = None):
    """Serve the current user's original file inline, so PDFs preview in the browser."""
    if not document_id and filename:
        document_id = Path(filename).stem
    if not document_id or len(document_id) != 64 or not document_id.isalnum():
        raise HTTPException(status_code=404, detail="File not found.")

    meta = get_document_meta(document_id)
    if not meta:
        raise HTTPException(status_code=404, detail="File not found.")
    target_path = _local_file(document_id, meta.get("original_filename"))
    if not target_path:
        raise HTTPException(status_code=404, detail="File not found.")

    display_name = (meta.get("original_filename") or target_path.name).replace('"', "")
    return FileResponse(
        path=target_path,
        media_type=MEDIA_TYPES.get(target_path.suffix.lower(), "application/octet-stream"),
        headers={"Content-Disposition": f'inline; filename="{display_name}"'},
    )


@router.delete("/documents")
async def reset_workspace() -> dict:
    """Reset the workspace: delete every vector in Pinecone, every uploaded file, the registry
    and every subject."""
    vectors_cleared = False
    if is_pinecone_configured():
        try:
            vectors_cleared = await run_in_threadpool(delete_all_vectors)
        except Exception as e:
            print(f"RESET ERROR (Pinecone): {e}")
            raise HTTPException(status_code=500, detail="Could not clear the vector index. Nothing else was deleted.")

    removed = await run_in_threadpool(clear_all_documents)
    removed["chats_removed"] = await run_in_threadpool(chat_store.delete_all_chats)
    removed["subjects_removed"] = await run_in_threadpool(delete_all_subject_records)
    user = current_user_id()
    with _PAGE_CACHE_LOCK:
        for key in [k for k in _PAGE_CACHE if k[0] == user]:
            del _PAGE_CACHE[key]
    return {
        "message": "Workspace reset",
        "vectors_cleared": vectors_cleared,
        **removed,
    }


@router.delete("/documents/{document_id}")
async def delete_document(document_id: str) -> dict:
    """
    Remove a document's Pinecone vectors, physical file, and registry metadata.
    Enforces 'No Orphaned Data'.
    """
    if not document_id or not document_id.isalnum() or len(document_id) != 64:
        raise HTTPException(
            status_code=400,
            detail="document_id must be a 64-character SHA-256 hex digest.",
        )

    try:
        # 1. Purge Pinecone vectors
        deleted_vectors = 0
        if is_pinecone_configured():
            deleted_vectors = await run_in_threadpool(delete_vectors_by_document_id, document_id)

        # 2. Delete the stored file (local copy and permanent copy)
        meta = get_document_meta(document_id)
        file_deleted = await run_in_threadpool(
            file_store.delete_file, document_id, meta.get("original_filename") if meta else None
        )

        # 3. Clean up metadata store
        meta_deleted = delete_document_meta(document_id)
        with _PAGE_CACHE_LOCK:
            _PAGE_CACHE.pop((current_user_id(), document_id), None)

        if deleted_vectors == 0 and not file_deleted and not meta_deleted:
            raise HTTPException(
                status_code=404,
                detail="Document not found.",
            )

        return {
            "message": "Document deleted successfully",
            "document_id": document_id,
            "deleted_vectors": deleted_vectors,
            "file_deleted": file_deleted,
            "metadata_deleted": meta_deleted,
        }
    except HTTPException:
        raise
    except Exception as e:
        print(f"DELETE DOCUMENT ERROR: {e}")
        raise HTTPException(status_code=500, detail="Failed to delete document.")


# ---------------------------------------------------------------- subjects

class SubjectInput(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class MoveInput(BaseModel):
    subject_id: str = Field(min_length=1, max_length=64)


SUBJECTS_NOT_SET_UP = (
    "Subjects are not set up in the database yet. Run supabase/schema.sql again in "
    "Supabase (SQL Editor), then reload Claro."
)


CHATS_NOT_SET_UP = (
    "Saved chats are not set up in the database yet. Run supabase/schema.sql again in "
    "Supabase (SQL Editor), then reload Claro."
)


def _subjects_unavailable(error: Exception, detail: str = SUBJECTS_NOT_SET_UP) -> HTTPException:
    """A Supabase error on a new table almost always means the new schema was not run."""
    print(f"DATABASE ERROR: {error}")
    return HTTPException(status_code=503, detail=detail)


def _subject_or_404(subject_id: str) -> Dict[str, Any]:
    subject = get_subject(subject_id) if is_subject_id(subject_id) else None
    if not subject:
        raise HTTPException(status_code=404, detail="Subject not found.")
    return subject


@router.get("/subjects")
def get_subjects() -> dict:
    """The user's subjects with their document counts. Unfiled documents go into "General"."""
    try:
        return {"subjects": list_subjects()}
    except SupabaseError as e:
        raise _subjects_unavailable(e)


@router.post("/subjects", status_code=201)
def post_subject(body: SubjectInput) -> dict:
    try:
        subject = create_subject(body.name)
    except SubjectError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except SupabaseError as e:
        raise _subjects_unavailable(e)
    return {"subject": {**subject, "document_count": 0}}


@router.patch("/subjects/{subject_id}")
def patch_subject(subject_id: str, body: SubjectInput) -> dict:
    _subject_or_404(subject_id)
    try:
        return {"subject": rename_subject(subject_id, body.name)}
    except SubjectError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/subjects/{subject_id}")
async def remove_subject(subject_id: str) -> dict:
    """Delete a subject with every document in it: files, vectors and registry entries."""
    await run_in_threadpool(_subject_or_404, subject_id)
    docs = await run_in_threadpool(list_documents_meta, True)
    removed = 0
    for doc in docs:
        if doc.get("subject_id") != subject_id:
            continue
        try:
            await delete_document(doc["document_id"])
            removed += 1
        except HTTPException as e:
            if e.status_code != 404:
                raise
    chats_removed = await run_in_threadpool(chat_store.delete_subject_chats, subject_id)
    await run_in_threadpool(delete_subject_record, subject_id)
    return {
        "message": "Subject deleted",
        "subject_id": subject_id,
        "documents_removed": removed,
        "chats_removed": chats_removed,
    }


@router.post("/documents/{document_id}/move")
def move_document(document_id: str, body: MoveInput) -> dict:
    """Move a document to another subject. Nothing is re-indexed."""
    subject = _subject_or_404(body.subject_id.strip().lower())
    if not get_document_meta(document_id):
        raise HTTPException(status_code=404, detail="Document not found.")
    set_document_subject(document_id, subject["id"])
    return {"document": get_document_meta(document_id), "subject": {"id": subject["id"], "name": subject["name"]}}


# ---------------------------------------------------------------- saved chats

MAX_MESSAGE_BYTES = 512 * 1024


def _check_saved_message(value: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if value is None:
        return value
    question = value.get("question")
    if not isinstance(question, str) or not question.strip():
        raise ValueError("A saved message needs its question.")
    if not isinstance(value.get("answer", ""), str):
        raise ValueError("The answer must be text.")
    if len(json.dumps(value, default=str)) > MAX_MESSAGE_BYTES:
        raise ValueError("This answer is too large to save.")
    return value


class ChatMessageInput(BaseModel):
    """One question and its answer, as the browser shows it (citations, steps and all)."""
    message: Dict[str, Any]

    @field_validator("message")
    @classmethod
    def check_message(cls, value):
        return _check_saved_message(value)


class NewChatInput(BaseModel):
    title: str = Field(default="", max_length=2000)
    message: Optional[Dict[str, Any]] = None

    @field_validator("message")
    @classmethod
    def check_message(cls, value):
        return _check_saved_message(value)


class ChatTitleInput(BaseModel):
    title: str = Field(min_length=1, max_length=2000)


def _chat_or_404(chat_id: str) -> Dict[str, Any]:
    chat = chat_store.get_chat(chat_id) if is_uuid(chat_id) else None
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found.")
    return chat


def _current_subject_or_400() -> str:
    subject_id = current_subject_id()
    if not subject_id or not get_subject(subject_id):
        raise HTTPException(status_code=400, detail="Pick a subject first.")
    return subject_id


@router.get("/chats")
def get_chats() -> dict:
    """The current subject's saved chats, most recently used first."""
    try:
        return {"chats": chat_store.list_chats(_current_subject_or_400())}
    except SupabaseError as e:
        raise _subjects_unavailable(e, CHATS_NOT_SET_UP)


@router.post("/chats", status_code=201)
def post_chat(body: NewChatInput) -> dict:
    """Start a saved chat in the current subject, usually with its first question and answer."""
    try:
        subject_id = _current_subject_or_400()
        title = body.title or (body.message or {}).get("question", "")
        chat = chat_store.create_chat(subject_id, title)
        if body.message is not None:
            chat = chat_store.add_message(chat["id"], body.message) or chat
        return {"chat": chat}
    except SupabaseError as e:
        raise _subjects_unavailable(e, CHATS_NOT_SET_UP)


@router.get("/chats/{chat_id}")
def get_chat(chat_id: str) -> dict:
    """A saved chat with every question and answer, in order."""
    try:
        chat = _chat_or_404(chat_id)
        return {"chat": chat, "messages": chat_store.get_messages(chat_id)}
    except SupabaseError as e:
        raise _subjects_unavailable(e, CHATS_NOT_SET_UP)


@router.post("/chats/{chat_id}/messages", status_code=201)
def post_chat_message(chat_id: str, body: ChatMessageInput) -> dict:
    try:
        _chat_or_404(chat_id)
        return {"chat": chat_store.add_message(chat_id, body.message)}
    except SupabaseError as e:
        raise _subjects_unavailable(e, CHATS_NOT_SET_UP)


@router.patch("/chats/{chat_id}")
def patch_chat(chat_id: str, body: ChatTitleInput) -> dict:
    if not body.title.strip():
        raise HTTPException(status_code=400, detail="Give the chat a name.")
    try:
        _chat_or_404(chat_id)
        return {"chat": chat_store.rename_chat(chat_id, body.title)}
    except SupabaseError as e:
        raise _subjects_unavailable(e, CHATS_NOT_SET_UP)


@router.delete("/chats/{chat_id}")
def remove_chat(chat_id: str) -> dict:
    try:
        _chat_or_404(chat_id)
        chat_store.delete_chat(chat_id)
        return {"message": "Chat deleted", "chat_id": chat_id}
    except SupabaseError as e:
        raise _subjects_unavailable(e, CHATS_NOT_SET_UP)
