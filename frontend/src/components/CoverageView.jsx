import React, { useMemo, useState } from "react";
import { shortLocation } from "../citations";
import { IconAlert } from "./Icons";
import { docName, postJson } from "../studyApi";
import { StudyShell } from "./StudyShell";

const STATUS = {
  covered: { label: "Covered", hint: "Clearly explained in your notes" },
  partial: { label: "Partly covered", hint: "Mentioned, but only loosely matched" },
  missing: { label: "Missing", hint: "Not found in your notes" },
};

export function CoverageView({ documents, apiBase, onOpenSources, onOpenRail, onExit }) {
  const ready = documents.filter((d) => d.status === "ready");
  const [source, setSource] = useState("paste");
  const [text, setText] = useState("");
  const [syllabusId, setSyllabusId] = useState("");
  const [report, setReport] = useState(null);
  const [filter, setFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const canRun = source === "paste" ? text.trim().length > 0 : Boolean(syllabusId);

  async function run(e) {
    e.preventDefault();
    if (!canRun || busy) return;
    setBusy(true);
    setError("");
    try {
      const body = source === "paste" ? { syllabus_text: text } : { syllabus_document_id: syllabusId };
      setReport(await postJson(apiBase, "/study/coverage", body));
      setFilter("all");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const groups = useMemo(() => {
    if (!report) return [];
    const map = new Map();
    for (const t of report.topics) {
      if (filter !== "all" && t.status !== filter) continue;
      const key = t.unit || "Topics";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(t);
    }
    return [...map.entries()];
  }, [report, filter]);

  const total = report ? report.topics.length : 0;
  const pct = (n) => (total ? Math.round((n / total) * 100) : 0);

  return (
    <StudyShell
      title="Syllabus coverage"
      meta={report ? `${total} topics · ${pct(report.covered)}% covered` : null}
      actions={report && <button className="btn btn-secondary btn-sm" onClick={() => setReport(null)}>New check</button>}
      onOpenRail={onOpenRail}
      onExit={onExit}
    >
      {!report ? (
        <form className="study-form" onSubmit={run}>
          <div className="study-intro">
            <h2>Check your notes against the syllabus</h2>
            <p>Every syllabus topic is searched in your notes and marked covered, partly covered or missing, with a link to the matching page.</p>
          </div>
          {ready.length === 0 ? (
            <div className="notice"><span className="notice-title"><IconAlert />{documents.length ? "Your notes are not indexed yet" : "Upload your notes first"}</span></div>
          ) : (
            <>
              <div className="segmented" role="tablist" aria-label="Syllabus source">
                <button type="button" role="tab" aria-selected={source === "paste"} className={source === "paste" ? "is-active" : ""} onClick={() => setSource("paste")}>Paste syllabus</button>
                <button type="button" role="tab" aria-selected={source === "doc"} className={source === "doc" ? "is-active" : ""} onClick={() => setSource("doc")}>Uploaded syllabus</button>
              </div>
              {source === "paste" ? (
                <label className="field">
                  <span>Syllabus</span>
                  <textarea
                    rows={9}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    maxLength={20000}
                    placeholder={"Unit 1: Introduction to DBMS – data models, schema, instances\nUnit 2: PL/SQL – cursors, triggers, stored procedures\nUnit 3: Normalization – 1NF, 2NF, 3NF, BCNF"}
                  />
                </label>
              ) : (
                <label className="field">
                  <span>Syllabus document</span>
                  <select value={syllabusId} onChange={(e) => setSyllabusId(e.target.value)}>
                    <option value="">Choose a document…</option>
                    {ready.map((d) => <option key={d.document_id} value={d.document_id}>{docName(d)}</option>)}
                  </select>
                  <small>It is left out of the search, so it can't cover itself.</small>
                </label>
              )}
              <button type="submit" className="btn btn-primary" disabled={!canRun || busy}>
                {busy ? <><span className="spinner" />Checking each topic…</> : "Check coverage"}
              </button>
            </>
          )}
          {error && <div className="notice is-error" role="alert"><p className="notice-reason">{error}</p></div>}
        </form>
      ) : (
        <>
          <div className="coverage-summary">
            <div className="coverage-bar" role="img" aria-label={`${report.covered} covered, ${report.partial} partly covered, ${report.missing} missing`}>
              <span className="is-covered" style={{ width: `${pct(report.covered)}%` }} />
              <span className="is-partial" style={{ width: `${pct(report.partial)}%` }} />
              <span className="is-missing" style={{ width: `${pct(report.missing)}%` }} />
            </div>
            <div className="coverage-filters" role="tablist" aria-label="Filter topics">
              <button role="tab" aria-selected={filter === "all"} className={`chip${filter === "all" ? " is-active" : ""}`} onClick={() => setFilter("all")}>
                All <strong>{total}</strong>
              </button>
              {Object.entries(STATUS).map(([key, s]) => (
                <button key={key} role="tab" aria-selected={filter === key} className={`chip${filter === key ? " is-active" : ""}`} onClick={() => setFilter(key)}>
                  <span className={`status-dot is-${key}`} />{s.label} <strong>{report[key]}</strong>
                </button>
              ))}
            </div>
          </div>

          {groups.length === 0 && <p className="panel-empty">No topics in this group.</p>}
          {groups.map(([unit, topics]) => (
            <section key={unit} className="coverage-unit">
              <h3>{unit}</h3>
              <ul>
                {topics.map((t) => (
                  <li key={t.topic} className="coverage-row">
                    <span className={`status-dot is-${t.status}`} title={STATUS[t.status].hint} />
                    <div className="coverage-topic">
                      <span>{t.topic}</span>
                      <small className={`is-${t.status}`}>{STATUS[t.status].label}</small>
                    </div>
                    <div className="coverage-links">
                      {t.citations.length === 0 ? (
                        <span className="coverage-none">Not in your notes</span>
                      ) : (
                        t.citations.slice(0, 2).map((c, i) => (
                          <button key={c.chunk_id} className="chip" onClick={() => onOpenSources(t.citations, i + 1)} title={c.source}>
                            <span className="chip-label">{shortLocation(c)}</span>
                          </button>
                        ))
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </StudyShell>
  );
}
