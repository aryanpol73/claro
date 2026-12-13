import React, { useEffect, useRef, useState } from "react";
import { useDismiss } from "../useDismiss";
import { IconCheck, IconChevronDown, IconEdit, IconFolder, IconGrid, IconMore, IconPlus, IconTrash, IconX } from "./Icons";

const docCount = (n) => `${n} document${n === 1 ? "" : "s"}`;

/** The current subject at the top of the sidebar; opens a list to switch, add or rename. */
export function SubjectSwitcher({ subjects, subjectId, onSelect, onCreate, onRename, onShowAll }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const current = subjects?.find((s) => s.id === subjectId);

  function pick(action) {
    setOpen(false);
    action();
  }

  return (
    <div className="subject-switcher" ref={ref}>
      <button
        className="subject-current"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (subjects?.length ? setOpen((v) => !v) : onCreate())}
      >
        <span className="subject-icon"><IconFolder size={16} /></span>
        <span className="subject-current-text">
          <small>Subject</small>
          <strong>{current ? current.name : subjects?.length ? "Choose a subject" : "Create a subject"}</strong>
        </span>
        {subjects?.length ? <IconChevronDown size={16} className={`subject-chevron${open ? " is-open" : ""}`} /> : <IconPlus size={16} />}
      </button>

      {open && (
        <div className="menu subject-menu" role="menu">
          {subjects.map((s) => (
            <button
              key={s.id}
              className={`menu-item subject-option${s.id === subjectId ? " is-current" : ""}`}
              role="menuitemradio"
              aria-checked={s.id === subjectId}
              onClick={() => pick(() => onSelect(s.id))}
            >
              <span className="subject-option-name">{s.name}</span>
              <small>{s.document_count}</small>
              {s.id === subjectId && <IconCheck size={15} />}
            </button>
          ))}
          <div className="menu-sep" />
          <button className="menu-item" role="menuitem" onClick={() => pick(onCreate)}>
            <IconPlus size={15} />New subject
          </button>
          {current && (
            <button className="menu-item" role="menuitem" onClick={() => pick(() => onRename(current))}>
              <IconEdit size={15} />Rename “{current.name}”
            </button>
          )}
          <button className="menu-item" role="menuitem" onClick={() => pick(onShowAll)}>
            <IconGrid size={15} />All subjects
          </button>
        </div>
      )}
    </div>
  );
}

function SubjectCard({ subject, current, onOpen, onRename, onDelete }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useDismiss(menuOpen, () => setMenuOpen(false));

  return (
    <li className={`subject-card${current ? " is-current" : ""}`}>
      <button className="subject-card-main" onClick={() => onOpen(subject.id)}>
        <span className="subject-card-icon"><IconFolder size={22} /></span>
        <strong>{subject.name}</strong>
        <small>{docCount(subject.document_count)}{current ? " · Open now" : ""}</small>
      </button>
      <div className="subject-card-actions" ref={menuRef}>
        <button
          className="icon-btn"
          aria-label={`Actions for ${subject.name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <IconMore />
        </button>
        {menuOpen && (
          <div className="menu" role="menu" style={{ right: 0, top: "calc(100% + 4px)" }}>
            <button className="menu-item" role="menuitem" onClick={() => { setMenuOpen(false); onRename(subject); }}>
              <IconEdit size={15} />Rename
            </button>
            <div className="menu-sep" />
            <button className="menu-item is-danger" role="menuitem" onClick={() => { setMenuOpen(false); onDelete(subject); }}>
              <IconTrash size={15} />Delete subject
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

/** Every subject as a card. Shown on first sign-in, and from "All subjects". */
export function SubjectsHome({ subjects, subjectId, onOpen, onCreate, onRename, onDelete, onBack }) {
  const empty = subjects && subjects.length === 0;
  return (
    <main className="chat">
      <header className="chat-header">
        <div className="chat-title">
          <h1>Subjects</h1>
          {subjects?.length > 0 && <span className="hide-mobile">{subjects.length} in total</span>}
        </div>
        {subjectId && onBack && (
          <div className="chat-actions">
            <button className="btn btn-ghost btn-sm" onClick={onBack}>Back</button>
          </div>
        )}
      </header>
      <div className="chat-scroll">
        <div className="subjects-home">
          <div className="welcome-head">
            <h2>{empty ? "Make your first subject" : "Your subjects"}</h2>
            <p>
              {empty
                ? "A subject keeps one course's notes, slides and papers together. Claro only searches the subject you are in, so answers never mix courses."
                : "Each subject has its own documents. Pick one to study it; Claro only searches inside the subject you are in."}
            </p>
          </div>
          {subjects === null ? (
            <p className="subjects-loading"><span className="spinner" />Loading your subjects…</p>
          ) : (
            <ul className="subject-grid">
              {subjects.map((s) => (
                <SubjectCard
                  key={s.id}
                  subject={s}
                  current={s.id === subjectId}
                  onOpen={onOpen}
                  onRename={onRename}
                  onDelete={onDelete}
                />
              ))}
              <li>
                <button className="subject-card-new" onClick={onCreate}>
                  <IconPlus size={22} />
                  <strong>New subject</strong>
                  <small>e.g. Machine Learning, DBMS</small>
                </button>
              </li>
            </ul>
          )}
        </div>
      </div>
    </main>
  );
}

/**
 * Name a new subject, rename one, or move a document to another subject.
 * onSubmit returns an error message to show, or nothing on success.
 */
export function SubjectDialog({ mode, subject, doc, subjects = [], currentId, onSubmit, onClose }) {
  const [name, setName] = useState(mode === "rename" ? subject?.name || "" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const previous = document.activeElement;
    (inputRef.current || dialogRef.current)?.focus();
    function onKey(e) {
      if (e.key === "Escape") closeRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);

  async function submit(value) {
    setBusy(true);
    setError("");
    const problem = await onSubmit(value);
    setBusy(false);
    if (problem) setError(problem);
  }

  const title = mode === "create" ? "New subject" : mode === "rename" ? "Rename subject" : "Move to another subject";
  const targets = subjects.filter((s) => s.id !== currentId);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog dialog-sm" role="dialog" aria-modal="true" aria-labelledby="subject-dialog-title" tabIndex={-1} ref={dialogRef}>
        <div className="dialog-head">
          <h2 id="subject-dialog-title">{title}</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}><IconX /></button>
        </div>
        <div className="dialog-body">
          {mode === "move" ? (
            <div className="dialog-section">
              <p>Move <strong>{doc?.original_filename || doc?.name}</strong> to:</p>
              {targets.length === 0 ? (
                <p>You have no other subject yet. Make one from the subject menu first.</p>
              ) : (
                <div className="move-targets">
                  {targets.map((s) => (
                    <button key={s.id} className="move-target" disabled={busy} onClick={() => submit(s.id)}>
                      <IconFolder size={16} />
                      <span>{s.name}</span>
                      <small>{docCount(s.document_count)}</small>
                    </button>
                  ))}
                </div>
              )}
              {error && <p className="form-message is-error" role="alert">{error}</p>}
            </div>
          ) : (
            <form
              className="dialog-section"
              onSubmit={(e) => {
                e.preventDefault();
                submit(name);
              }}
            >
              <label className="field">
                Subject name
                <input
                  ref={inputRef}
                  value={name}
                  maxLength={60}
                  placeholder="e.g. Machine Learning"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              {error && <p className="form-message is-error" role="alert">{error}</p>}
              <div className="dialog-actions">
                <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>
                  {busy ? "Saving…" : mode === "create" ? "Create subject" : "Save"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
