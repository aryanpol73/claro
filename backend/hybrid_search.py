import re
from typing import Any, Dict, List, Optional
from backend.auth import pinecone_namespace
from backend.config import TOP_K_RESULTS
from backend.document_store import registered_document_ids
from backend.embeddings import get_embeddings
from backend.vectorstore import get_pinecone_index


def _compute_lexical_overlap(query: str, text: str) -> float:
    """Compute normalized token overlap between query and text for hybrid ranking."""
    query_tokens = set(re.findall(r"\w+", query.lower()))
    if not query_tokens:
        return 0.0
    text_tokens = set(re.findall(r"\w+", text.lower()))
    overlap = len(query_tokens & text_tokens)
    return overlap / len(query_tokens)


def _library_filter(
    metadata_filter: Optional[Dict[str, Any]],
    allowed_ids: set[str],
) -> Optional[Dict[str, Any]]:
    """Combine the caller's filter with "only documents still in the library".

    Returns None when the caller scoped to a document that is no longer in the library.
    """
    library_only = {"document_id": {"$in": sorted(allowed_ids)}}
    if not metadata_filter:
        return library_only

    scoped_id = metadata_filter.get("document_id")
    if isinstance(scoped_id, str):
        return metadata_filter if scoped_id in allowed_ids else None

    return {"$and": [metadata_filter, library_only]}


def retrieve_documents(
    query: str,
    top_k: int = TOP_K_RESULTS,
    metadata_filter: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Retrieve and rank the most relevant document chunks from Pinecone.
    Performs vector similarity search combined with lexical boost for hybrid ranking.
    Only documents that are currently in the library are searched, so vectors left
    behind in Pinecone (for example after the server's disk was wiped) are never cited.
    """
    if not query or not query.strip():
        return []

    clean_query = query.strip()
    if len(clean_query) > 2000:
        clean_query = clean_query[:2000]

    if top_k <= 0:
        top_k = TOP_K_RESULTS

    allowed_ids = registered_document_ids()
    if not allowed_ids:
        return []

    effective_filter = _library_filter(metadata_filter, allowed_ids)
    if effective_filter is None:
        return []

    # Retrieve slightly more candidates for hybrid re-ranking
    candidate_k = min(top_k * 2, 20)

    try:
        index = get_pinecone_index()
        embedding_model = get_embeddings()

        query_vector = embedding_model.embed_query(clean_query)

        results = index.query(
            vector=query_vector,
            top_k=candidate_k,
            include_metadata=True,
            filter=effective_filter,
            namespace=pinecone_namespace(),
        )

        matches = (
            results.get("matches", [])
            if isinstance(results, dict)
            else getattr(results, "matches", None) or []
        )

    except Exception as error:
        print(f"Retrieval error in hybrid search: {error}")
        return []

    candidate_docs: List[Dict[str, Any]] = []

    for match in matches:
        metadata = (
            match.get("metadata", {})
            if isinstance(match, dict)
            else (getattr(match, "metadata", None) or {})
        )
        if hasattr(metadata, "items") and not isinstance(metadata, dict):
            metadata = dict(metadata)

        document_id = str(metadata.get("document_id") or "")
        if document_id not in allowed_ids:
            continue

        text = metadata.get("text") or ""
        vector_score = float(match.get("score") if isinstance(match, dict) else (getattr(match, "score", 0.0) or 0.0))

        # Lexical boost: give up to +0.15 boost for exact term matches
        lexical_boost = _compute_lexical_overlap(clean_query, text) * 0.15
        combined_score = vector_score + lexical_boost

        candidate_docs.append({
            "text": text,
            "score": round(combined_score, 4),
            "vector_score": round(vector_score, 4),
            "chunk_id": str(match.get("id") if isinstance(match, dict) else getattr(match, "id", "")),
            "document_id": document_id,
            "source": str(metadata.get("source") or "Unknown Document"),
            "page": metadata.get("page") or "",
            "page_type": str(metadata.get("page_type") or "page"),
            "metadata": metadata,
        })

    # Sort candidates by combined score and take top_k
    candidate_docs.sort(key=lambda d: d["score"], reverse=True)
    return candidate_docs[:top_k]
