import React, { useEffect, useRef, useState } from "react";
import { IconAlert, IconCheckCircle, IconX } from "./Icons";
import { apiFetch } from "../auth";

function ServiceRow({ name, detail, ok }) {
  return (
    <div className="service-row">
      <div>
        {name}
        <small>{detail}</small>
      </div>
      <span className={`service-state${ok ? "" : " is-missing"}`}>
        {ok ? <IconCheckCircle size={15} /> : <IconAlert size={15} />}
        {ok ? "Connected" : "Key missing"}
      </span>
    </div>
  );
}

export function SettingsDialog({
  onClose,
  systemStatus,
  onRefreshStatus,
  theme,
  onTheme,
  documents,
  onIndexAll,
  onResetWorkspace,
  subjectCount = 0,
  installable,
  onInstall,
  apiBase,
}) {
  const dialogRef = useRef(null);
  const llmOk = Boolean(systemStatus?.llm_configured);
  const dbOk = Boolean(systemStatus?.pinecone_configured);
  const keysAllowed = systemStatus?.key_setup_allowed !== false;
  const [showKeys, setShowKeys] = useState(!(llmOk && dbOk));
  const [groqKey, setGroqKey] = useState("");
  const [pineconeKey, setPineconeKey] = useState("");
  const [indexName, setIndexName] = useState("academic-files-rag");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const pending = documents.filter((d) => d.status === "pending_index").length;

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  // Focus the dialog when it opens, close on Escape, and give focus back when it closes.
  useEffect(() => {
    const previous = document.activeElement;
    dialogRef.current?.focus();
    function onKey(e) {
      if (e.key === "Escape") closeRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);

  async function saveKeys(e) {
    e.preventDefault();
    if (!groqKey.trim() && !pineconeKey.trim()) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiFetch(`${apiBase}/config/keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groq_api_key: groqKey.trim() || undefined,
          pinecone_api_key: pineconeKey.trim() || undefined,
          pinecone_index_name: indexName.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMessage({ ok: true, text: "Keys saved." });
        setGroqKey("");
        setPineconeKey("");
        onRefreshStatus();
      } else {
        setMessage({ ok: false, text: data.detail || "Could not save the keys." });
      }
    } catch {
      setMessage({ ok: false, text: "Cannot reach the server." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabIndex={-1} ref={dialogRef}>
        <div className="dialog-head">
          <h2 id="settings-title">Settings</h2>
          <button className="icon-btn" aria-label="Close settings" onClick={onClose}><IconX /></button>
        </div>
        <div className="dialog-body">
          <section className="dialog-section" aria-labelledby="s-connection">
            <h3 id="s-connection">Connection</h3>
            <ServiceRow name="Language model" detail={`Groq · ${systemStatus?.llm_model || "openai/gpt-oss-20b"}`} ok={llmOk} />
            <ServiceRow name="Vector database" detail="Pinecone · stores the indexed passages" ok={dbOk} />
            <button className="btn btn-secondary btn-sm" style={{ alignSelf: "flex-start" }} onClick={onRefreshStatus}>Check again</button>
          </section>

          {keysAllowed ? (
            <section className="dialog-section" aria-labelledby="s-keys">
              <h3 id="s-keys">API keys</h3>
              {!showKeys ? (
                <button className="btn btn-secondary btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setShowKeys(true)}>Change API keys</button>
              ) : (
                <form onSubmit={saveKeys} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <label className="field">Groq API key
                    <input type="password" autoComplete="off" placeholder={llmOk ? "Saved · enter a new key to replace it" : "gsk_…"} value={groqKey} onChange={(e) => setGroqKey(e.target.value)} />
                  </label>
                  <label className="field">Pinecone API key
                    <input type="password" autoComplete="off" placeholder={dbOk ? "Saved · enter a new key to replace it" : "pcsk_…"} value={pineconeKey} onChange={(e) => setPineconeKey(e.target.value)} />
                  </label>
                  <label className="field">Pinecone index name
                    <input type="text" value={indexName} onChange={(e) => setIndexName(e.target.value)} />
                  </label>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <button className="btn btn-primary btn-sm" type="submit" disabled={saving || (!groqKey.trim() && !pineconeKey.trim())}>
                      {saving ? "Saving…" : "Save keys"}
                    </button>
                    {message && <span className={`form-message ${message.ok ? "is-ok" : "is-error"}`} role="status">{message.text}</span>}
                  </div>
                  <p>Get keys from <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">console.groq.com</a> and <a href="https://app.pinecone.io/" target="_blank" rel="noreferrer">app.pinecone.io</a>. They are stored in the server's .env file.</p>
                </form>
              )}
            </section>
          ) : (
            <section className="dialog-section">
              <h3>API keys</h3>
              <p>Keys for this deployment are managed on the server.</p>
            </section>
          )}

          <section className="dialog-section" aria-labelledby="s-look">
            <h3 id="s-look">Appearance</h3>
            <div className="segmented" role="group" aria-labelledby="s-look">
              <button aria-pressed={theme === "dark"} onClick={() => onTheme("dark")}>Dark</button>
              <button aria-pressed={theme === "light"} onClick={() => onTheme("light")}>Light</button>
            </div>
          </section>

          {installable && (
            <section className="dialog-section">
              <h3>App</h3>
              <p>Install Claro to open it from your desktop or home screen.</p>
              <button className="btn btn-secondary btn-sm" style={{ alignSelf: "flex-start" }} onClick={onInstall}>Install app</button>
            </section>
          )}

          <section className="dialog-section" aria-labelledby="s-workspace">
            <h3 id="s-workspace">Workspace</h3>
            {pending > 0 && dbOk && (
              <button className="btn btn-secondary btn-sm" style={{ alignSelf: "flex-start" }} onClick={onIndexAll}>
                Index {pending} pending document{pending === 1 ? "" : "s"}
              </button>
            )}
            <p>Reset deletes every subject and every document in them, with its file and all its vectors. This can't be undone.</p>
            <button className="btn btn-danger btn-sm" style={{ alignSelf: "flex-start" }} onClick={onResetWorkspace} disabled={documents.length === 0 && subjectCount === 0}>
              Reset workspace
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
