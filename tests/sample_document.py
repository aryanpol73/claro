from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch


@contextmanager
def uploaded_notes(client):
    """Upload the sample PDF into a fresh local registry for one test."""
    sample = Path(__file__).resolve().parents[1] / "data" / "notes.pdf"
    with TemporaryDirectory() as directory:
        uploads = Path(directory)
        with (
            patch("backend.file_store.UPLOAD_DIR", uploads),
            patch("backend.document_store.UPLOAD_DIR", uploads),
            patch("backend.document_store.METADATA_FILE", uploads / "documents_metadata.json"),
            patch("backend.api.is_pinecone_configured", return_value=False),
        ):
            with sample.open("rb") as pdf:
                response = client.post("/upload", files={"file": (sample.name, pdf, "application/pdf")})
            assert response.status_code == 200, response.text
            yield response.json()["document_id"]
