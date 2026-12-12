import React, { useEffect, useState } from "react";
import { locationLabel, percent } from "../citations";
import { AgentSteps } from "./AgentSteps";
import { apiFetch, openFile } from "../auth";
import { IconChevronLeft, IconChevronRight, IconExternal, IconX } from "./Icons";

const ROUTE_LABELS = {
  document_question: "Question about the documents",
  summary: "Summary of one document",
  comparison: "Comparison of documents",
  out_of_scope: "Not about the documents",
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = /[\p{L}\p{N}]+/gu;
const GAP = "[^\\p{L}\\p{N}]+";

/** Find the cited passage in the page text: [start, end] or null. Tolerant of spacing and punctuation. */
function findPassage(text, snippet) {
  const words = (snippet || "").replace(/…$/, "").match(WORD) || [];
  if (!text || words.length < 3) return null;
  for (const headLen of [8, 5, 3]) {
    const head = new RegExp(words.slice(0, Math.min(headLen, words.length)).map(escapeRegex).join(GAP), "iu");
    const start = head.exec(text);
    if (!start) continue;
    let end = start.index + start[0].length;
    const tail = new RegExp(words.slice(-Math.min(5, words.length)).map(escapeRegex).join(GAP), "iu");
    const rest = text.slice(start.index);
    const found = tail.exec(rest);
    if (found && found.index + found[0].length < snippet.length * 1.6) {
      end = start.index + found.index + found[0].length;
    }
    return [start.index, end];
  }
  return null;
}

function SourceViewer({ citation, apiBase, isPdf }) {
  const [page, setPage] = useState(citation.page || 1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${apiBase}/documents/${citation.document_id}/pages/${page}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok) {
          setData(body);
          setError("");
        } else {
          setData(null);
          setError(res.status === 404 ? "This document is no longer in your library." : body.detail || "Could not load this page.");
        }
      })
      .catch(() => {
        if (!cancelled) setError("Cannot reach the server to load this page.");
      });
    return () => {
      cancelled = true;
    };
  }, [apiBase, citation.document_id, page]);

  const range = data && data.page === citation.page ? findPassage(data.text, citation.snippet) : null;
  const fileUrl = `${apiBase}/documents/${citation.document_id}/file`;

  return (
    <>
      <div className={`paper${!data && !error ? " is-loading" : ""}`} aria-live="polite">
        {error ? (
          <span className="paper-error">{error}</span>
        ) : !data ? (
          <span className="spinner" aria-label="Loading page" />
        ) : range ? (
          <>
            {data.text.slice(0, range[0])}
            <mark ref={(el) => el?.scrollIntoView({ block: "center" })}>{data.text.slice(range[0], range[1])}</mark>
            {data.text.slice(range[1])}
          </>
        ) : (
          data.text
        )}
      </div>
      <div className="page-nav">
        <div className="page-nav-controls">
          <button className="icon-btn is-bordered" aria-label="Previous page" disabled={!data || data.page <= 1} onClick={() => setPage(data.page - 1)}>
            <IconChevronLeft size={14} />
          </button>
          <span>{data ? `${data.page_label} ${data.page} of ${data.total}` : locationLabel(citation)}</span>
          <button className="icon-btn is-bordered" aria-label="Next page" disabled={!data || data.page >= data.total} onClick={() => setPage(data.page + 1)}>
            <IconChevronRight size={14} />
          </button>
        </div>
        <button type="button" className="link-btn" onClick={() => openFile(fileUrl, isPdf ? `#page=${page}` : "")}>
          {isPdf ? "Open full PDF" : "Open original"} <IconExternal size={13} style={{ verticalAlign: "-2px" }} />
        </button>
      </div>
    </>
  );
}

const maxPanelWidth = () => Math.max(360, Math.min(760, window.innerWidth * 0.6));

/** The panel's left edge: drag it, or focus it and use the arrow keys, to change the width. */
function ResizeHandle({ width, minWidth, onResize }) {
  const [dragging, setDragging] = useState(false);
  const clamp = (w) => Math.round(Math.min(maxPanelWidth(), Math.max(minWidth, w)));

  function onPointerDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  }

  function onPointerMove(e) {
    if (dragging) onResize(clamp(window.innerWidth - e.clientX));
  }

  function onKeyDown(e) {
    const step = e.shiftKey ? 80 : 24;
    if (e.key === "ArrowLeft") onResize(clamp(width + step));
    else if (e.key === "ArrowRight") onResize(clamp(width - step));
    else if (e.key === "Home") onResize(clamp(minWidth));
    else if (e.key === "End") onResize(clamp(maxPanelWidth()));
    else return;
    e.preventDefault();
  }

  return (
    <div
      className={`panel-resize${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the sources panel"
      aria-valuemin={minWidth}
      aria-valuemax={Math.round(maxPanelWidth())}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={onKeyDown}
    />
  );
}

export function SourcePanel({ message, citationIndex, tab, onTab, onSelectCitation, onClose, apiBase, documents, width, minWidth = 340, onResize }) {
  const citations = message?.citations || [];
  const steps = message?.steps || [];
  const active = citations[(citationIndex || 1) - 1];
  const activeDoc = active && documents.find((d) => d.document_id === active.document_id);
  const isPdf = activeDoc ? String(activeDoc.file_extension || "").toLowerCase() === ".pdf" : /\.pdf$/i.test(active?.source || "");

  return (
    <aside className="panel" aria-label="Sources and steps">
      {onResize && <ResizeHandle width={width} minWidth={minWidth} onResize={onResize} />}
      <div className="panel-header">
        <div className="tabs" role="tablist">
          <button role="tab" className="tab" aria-selected={tab === "sources"} onClick={() => onTab("sources")}>
            Sources <span>{citations.length}</span>
          </button>
          <button role="tab" className="tab" aria-selected={tab === "steps"} onClick={() => onTab("steps")}>
            Steps <span>{steps.length}</span>
          </button>
        </div>
        <button className="icon-btn" aria-label="Close panel" onClick={onClose}>
          <IconX />
        </button>
      </div>

      <div className="panel-body" role="tabpanel">
        {tab === "sources" ? (
          citations.length === 0 ? (
            <p className="panel-empty">This answer has no sources. Claro only cites passages it actually used.</p>
          ) : (
            <>
              <div className="source-card">
                <div className="source-card-head">
                  <span className="source-title">
                    <span className="source-num">{citationIndex || 1}</span>
                    <span title={active.source}>{active.source}</span>
                  </span>
                  <span className="source-meta">
                    {locationLabel(active)}
                    {active.score != null ? ` · ${percent(active.score)}% match` : ""}
                  </span>
                </div>
                <SourceViewer key={`${active.chunk_id}-${citationIndex}`} citation={active} apiBase={apiBase} isPdf={isPdf} />
              </div>
              {citations.map((c, i) =>
                i + 1 === (citationIndex || 1) ? null : (
                  <button key={c.chunk_id || i} className="source-row" onClick={() => onSelectCitation(i + 1)}>
                    <span className="source-row-head">
                      <strong><b>{i + 1}</b>{c.source}</strong>
                      <span>
                        {locationLabel(c)}
                        {c.score != null ? ` · ${percent(c.score)}%` : ""}
                      </span>
                    </span>
                    <p>“{c.snippet}”</p>
                  </button>
                )
              )}
            </>
          )
        ) : steps.length === 0 ? (
          <p className="panel-empty">No steps recorded for this answer.</p>
        ) : (
          <>
            <div className="steps-meta">
              {message.route && <span>Route: <strong>{ROUTE_LABELS[message.route] || message.route}</strong></span>}
              {message.standaloneQuestion && message.standaloneQuestion !== message.question && (
                <span>Searched for: <strong>{message.standaloneQuestion}</strong></span>
              )}
              {message.latencyMs != null && <span>Total time: <strong>{(message.latencyMs / 1000).toFixed(1)} s</strong></span>}
              {message.bestScore != null && <span>Best match: <strong>{percent(message.bestScore)}%</strong></span>}
            </div>
            <AgentSteps steps={steps} />
          </>
        )}
      </div>
    </aside>
  );
}
