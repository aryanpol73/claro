import re
from pathlib import Path
from typing import Iterable, List, Tuple
from langchain_core.documents import Document

from backend.pdf_ingestion import load_pdf

# Text, Markdown and Word files have no fixed pages, so they are split into numbered
# sections of roughly this many characters (a new section also starts at each heading).
SECTION_TARGET_CHARS = 1500
MARKDOWN_HEADING = re.compile(r"^#{1,6}\s+\S")


def _group_into_sections(blocks: Iterable[Tuple[str, bool]]) -> List[str]:
    """Group (text, is_heading) blocks into sections.

    A section ends before a heading, or once it reaches SECTION_TARGET_CHARS.
    """
    sections: List[str] = []
    current: List[str] = []
    current_len = 0

    for text, is_heading in blocks:
        text = text.strip()
        if not text:
            continue
        if current and (is_heading or current_len >= SECTION_TARGET_CHARS):
            sections.append("\n\n".join(current))
            current, current_len = [], 0
        current.append(text)
        current_len += len(text)

    if current:
        sections.append("\n\n".join(current))
    return sections


def _sections_to_documents(sections: List[str], source_name: str) -> List[Document]:
    return [
        Document(
            page_content=section,
            metadata={
                "source": source_name,
                "page": number,
                "page_type": "section",
                "total_pages": len(sections),
            },
        )
        for number, section in enumerate(sections, start=1)
    ]


def _load_text(file_path: Path) -> List[Document]:
    """Load .txt and .md files as numbered sections."""
    raw = file_path.read_text(encoding="utf-8-sig", errors="replace")
    raw = raw.replace("\r\n", "\n").replace("\r", "\n")
    is_markdown = file_path.suffix.lower() == ".md"

    blocks: List[Tuple[str, bool]] = []
    for paragraph in re.split(r"\n\s*\n", raw):
        first_line = paragraph.strip().split("\n", 1)[0]
        is_heading = is_markdown and bool(MARKDOWN_HEADING.match(first_line))
        blocks.append((paragraph, is_heading))

    return _sections_to_documents(_group_into_sections(blocks), file_path.name)


def _iter_docx_blocks(file_path: Path) -> Iterable[Tuple[str, bool]]:
    """Yield (text, is_heading) for paragraphs and tables in document order."""
    from docx import Document as DocxDocument
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = DocxDocument(str(file_path))
    for child in doc.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            paragraph = Paragraph(child, doc)
            style_name = (paragraph.style.name if paragraph.style is not None else "") or ""
            is_heading = style_name.startswith("Heading") or style_name == "Title"
            yield paragraph.text, is_heading
        elif tag == "tbl":
            table = Table(child, doc)
            rows = []
            for row in table.rows:
                cells = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if cells:
                    rows.append(" | ".join(dict.fromkeys(cells)))
            yield "\n".join(rows), False


def _load_docx(file_path: Path) -> List[Document]:
    """Load .docx files as numbered sections that follow the document's headings."""
    try:
        sections = _group_into_sections(_iter_docx_blocks(file_path))
        if sections:
            return _sections_to_documents(sections, file_path.name)
    except Exception as e:
        print(f"python-docx parsing failed for {file_path.name}: {e}. Falling back to docx2txt.")

    from langchain_community.document_loaders import Docx2txtLoader

    docs = Docx2txtLoader(str(file_path)).load()
    text = "\n\n".join(doc.page_content for doc in docs)
    blocks = [(paragraph, False) for paragraph in re.split(r"\n\s*\n", text)]
    return _sections_to_documents(_group_into_sections(blocks), file_path.name)


def load_document(file_path: str) -> List[Document]:
    """Load and parse .pdf, .docx, .pptx, .txt and .md documents.

    Every returned page carries metadata["page"] (1-indexed) and metadata["page_type"]:
    "page" for PDF, "slide" for PowerPoint, "section" for Word, text and Markdown.
    """
    file_path_obj = Path(file_path)
    file_extension = file_path_obj.suffix.lower()

    if file_extension == ".pdf":
        return load_pdf(str(file_path_obj))

    if file_extension == ".docx":
        return _load_docx(file_path_obj)

    if file_extension == ".pptx":
        from backend.pptx_ingestion import load_pptx
        return load_pptx(str(file_path_obj))

    if file_extension in (".txt", ".md"):
        return _load_text(file_path_obj)

    raise ValueError(
        f"Unsupported file type '{file_extension}'. Claro supports .pdf, .docx, .pptx, .txt and .md documents."
    )
