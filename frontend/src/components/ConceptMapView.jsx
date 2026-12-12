import React, { useState } from "react";
import { shortLocation } from "../citations";
import { IconAlert, IconChevronRight } from "./Icons";
import { docName, postJson } from "../studyApi";
import { StudyShell } from "./StudyShell";

/** Nodes along the selected path: path[i] is the index chosen in column i. */
function columnsFor(nodes, path) {
  const columns = [nodes];
  let level = nodes;
  for (const index of path) {
    const node = level[index];
    if (!node || !node.children?.length) break;
    level = node.children;
    columns.push(level);
  }
  return columns;
}

function selectedNode(nodes, path) {
  let level = nodes;
  let node = null;
  for (const index of path) {
    node = level?.[index];
    level = node?.children;
  }
  return node;
}

export function ConceptMapView({ documents, scopeId, onScope, apiBase, onOpenSources, onOpenRail, onExit }) {
  const ready = documents.filter((d) => d.status === "ready");
  const [topic, setTopic] = useState("");
  const [map, setMap] = useState(null);
  const [path, setPath] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function build(e) {
    e.preventDefault();
    if (!topic.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await postJson(apiBase, "/study/concept-map", { topic: topic.trim(), document_id: scopeId || null });
      setMap(result);
      setPath([0]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function choose(column, index) {
    setPath((p) => [...p.slice(0, column), index]);
  }

  const node = map ? selectedNode(map.nodes, path) : null;
  const nodeCitations = node ? node.citations.map((n) => map.sources[n - 1]).filter(Boolean) : [];
  const siblings = map && path.length ? columnsFor(map.nodes, path)[path.length - 1] : [];
  const others = siblings.filter((s) => s !== node);

  return (
    <StudyShell
      title={map ? map.title : "Concept map"}
      meta={map ? "Pick a concept to open the next level" : null}
      actions={map && <button className="btn btn-secondary btn-sm" onClick={() => { setMap(null); setPath([]); }}>New map</button>}
      onOpenRail={onOpenRail}
      onExit={onExit}
    >
      {!map ? (
        <form className="study-form" onSubmit={build}>
          <div className="study-intro">
            <h2>Turn a unit into a concept map</h2>
            <p>Claro maps the main ideas of a unit from your notes. Click through the levels, compare related concepts and jump to the pages behind each one.</p>
          </div>
          {ready.length === 0 ? (
            <div className="notice"><span className="notice-title"><IconAlert />{documents.length ? "Your notes are not indexed yet" : "Upload your notes first"}</span></div>
          ) : (
            <>
              <label className="field">
                <span>Unit or topic</span>
                <input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={300} placeholder="e.g. Regularization, Normalization, Process scheduling" />
              </label>
              <label className="field">
                <span>From</span>
                <select value={scopeId} onChange={(e) => onScope(e.target.value)}>
                  <option value="">All documents</option>
                  {ready.map((d) => <option key={d.document_id} value={d.document_id}>{docName(d)}</option>)}
                </select>
              </label>
              <button type="submit" className="btn btn-primary" disabled={!topic.trim() || busy}>
                {busy ? <><span className="spinner" />Mapping your notes…</> : "Build map"}
              </button>
            </>
          )}
          {error && <div className="notice is-error" role="alert"><p className="notice-reason">{error}</p></div>}
        </form>
      ) : (
        <div className="cmap">
          <div className="cmap-columns" role="tree" aria-label={map.title}>
            {columnsFor(map.nodes, path).map((column, c) => (
              <ul key={c} className="cmap-column" role="group">
                {column.map((n, i) => {
                  const active = path[c] === i;
                  return (
                    <li key={`${n.name}-${i}`} role="treeitem" aria-selected={active} aria-expanded={n.children.length ? active : undefined}>
                      <button className={`cmap-node${active ? " is-active" : ""}`} onClick={() => choose(c, i)}>
                        <span>{n.name}</span>
                        {n.children.length > 0 && <IconChevronRight size={14} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ))}
          </div>

          {node && (
            <article className="cmap-detail" aria-live="polite">
              <h3>{node.name}</h3>
              <p>{node.summary}</p>
              <div className="source-chips" aria-label="Sources">
                {nodeCitations.map((c, i) => (
                  <button key={c.chunk_id} className="chip" onClick={() => onOpenSources(nodeCitations, i + 1)}>
                    <span className="chip-num">{i + 1}</span>
                    <span className="chip-label">{c.source} · {shortLocation(c)}</span>
                  </button>
                ))}
              </div>
              {others.length > 0 && (
                <div className="cmap-related">
                  <span>Also at this level</span>
                  <div>
                    {others.map((s) => (
                      <button key={s.name} className="suggestion" onClick={() => choose(path.length - 1, siblings.indexOf(s))}>
                        {s.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </article>
          )}
        </div>
      )}
    </StudyShell>
  );
}
