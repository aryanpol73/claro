import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { locationLabel } from "../citations";

// Turn [n] markers into links the renderer can recognise; leave real Markdown links alone.
function linkCitationMarkers(text) {
  return text.replace(/\[(\d+)\](?!\()/g, (_, n) => `[\\[${n}\\]](#cite-${n})`);
}

/**
 * Renders an answer as Markdown (headings, lists, tables, code) and turns each
 * citation marker [n] into a pill that highlights citations[n - 1].
 */
export function MarkdownAnswer({ text, citations = [], activeIndex = null, onCitationClick }) {
  if (!text) return null;

  const components = {
    a: ({ href, children }) => {
      if (href && href.startsWith("#cite-")) {
        const index = parseInt(href.slice(6), 10);
        const citation = citations[index - 1];
        const isActive = activeIndex === index;
        const title = citation ? `${citation.source} · ${locationLabel(citation)}` : `Source [${index}]`;
        const select = () => onCitationClick && onCitationClick(index);
        // A span (not a button) so the pill stays inline and never wraps away from its punctuation.
        return (
          <span
            role="button"
            tabIndex={0}
            className={`citation-pill${isActive ? " is-active" : ""}`}
            onClick={select}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                select();
              }
            }}
            title={title}
          >
            {index}
          </span>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    },
    table: ({ children }) => (
      <div className="md-table-wrap">
        <table>{children}</table>
      </div>
    ),
  };

  return (
    <div className="md-content">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {linkCitationMarkers(text)}
      </ReactMarkdown>
    </div>
  );
}
