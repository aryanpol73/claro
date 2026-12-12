const PAGE_LABELS = { page: "Page", slide: "Slide", section: "Section" };
const SHORT_LABELS = { page: "p.", slide: "slide", section: "sec." };

/** "Page 4", "Slide 12" or "Section 3" for a citation. */
export function locationLabel(citation) {
  if (!citation || citation.page == null) return "";
  const label = PAGE_LABELS[citation.page_type] || "Page";
  return `${label} ${citation.page}`;
}

/** "p. 4", "slide 12" or "sec. 3", for compact chips. */
export function shortLocation(citation) {
  if (!citation || citation.page == null) return "";
  return `${SHORT_LABELS[citation.page_type] || "p."} ${citation.page}`;
}

/** File kind from a document record: pdf, docx, pptx, txt or md. */
export function fileKind(doc) {
  const ext = String(doc?.file_extension || "").toLowerCase()
    || String(doc?.original_filename || doc?.name || "").toLowerCase().replace(/^.*(\.[a-z0-9]+)$/, "$1");
  const kind = ext.replace(".", "");
  return ["pdf", "docx", "pptx", "txt", "md"].includes(kind) ? kind : "txt";
}

/** "pages", "slides" or "sections" for a file kind. */
export function locationNoun(kind, count = 2) {
  const base = kind === "pdf" ? "page" : kind === "pptx" ? "slide" : "section";
  return count === 1 ? base : `${base}s`;
}

/** Turn a percentage score into whole percent. */
export function percent(score) {
  return score == null ? null : Math.round(score * 100);
}
