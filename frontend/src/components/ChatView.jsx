import React, { useEffect, useRef, useState } from "react";
import { fileKind, percent, shortLocation } from "../citations";
import { useDismiss } from "../useDismiss";
import { AgentSteps } from "./AgentSteps";
import {
  IconAlert,
  IconArrowUp,
  IconCheck,
  IconCheckCircle,
  IconChevronDown,
  IconCopy,
  IconDownload,
  IconList,
  BrandMark,
  IconPanelRight,
  IconPlus,
  IconUpload,
} from "./Icons";
import { MarkdownAnswer } from "./MarkdownAnswer";

const REFUSAL_PREFIX = "i cannot answer this question based on the uploaded documents";

function isRefusal(text) {
  return (text || "").trim().toLowerCase().startsWith(REFUSAL_PREFIX);
}

/** A plain-language reason for a refusal, taken from the agent's steps. */
function refusalReason(msg) {
  const stopped = (msg.steps || []).filter((s) => s.status === "refuse" && s.step !== "Refuse").pop();
  if (!stopped) return null;
  if (stopped.step === "Router") return "This request isn't a question about your documents, so Claro didn't search them.";
  if (stopped.step === "Verifier") {
    const threshold = stopped.detail.match(/below the ([\d.]+) threshold/);
    if (msg.bestScore != null && threshold) {
      return `The closest passage matched ${percent(msg.bestScore)}%, below the ${percent(Number(threshold[1]))}% needed to answer.`;
    }
    if (/no passages/i.test(stopped.detail)) return "No passages in your documents matched this question.";
    return "The passages found don't contain an answer to this question.";
  }
  if (stopped.step === "Citation check") return "The draft answer couldn't be tied to a passage, so Claro withheld it.";
  if (stopped.step === "Generator") return "The AI service didn't respond. Try again in a moment.";
  return null;
}

function Answer({ msg, index, active, onOpenCitation, onOpenSteps }) {
  const [copied, setCopied] = useState(false);
  const activeCitation = active.messageIndex === index ? active.citationIndex : null;
  const citations = msg.citations || [];

  function copy() {
    navigator.clipboard?.writeText(msg.answer || "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const stepsLink = msg.steps?.length > 0 && (
    <button className="btn btn-ghost" onClick={() => onOpenSteps(index)}>
      <IconList size={15} />How Claro answered
    </button>
  );

  if (msg.isError) {
    return (
      <div className="notice is-error" role="alert">
        <span className="notice-title"><IconAlert />Something went wrong</span>
        <p className="notice-reason">{msg.answer}</p>
      </div>
    );
  }

  if (!msg.grounded) {
    const refusal = isRefusal(msg.answer);
    const reason = refusal ? refusalReason(msg) : null;
    return (
      <div className="answer">
        <div className="notice">
          <span className="notice-title"><IconAlert />{refusal ? "Not in your documents" : "Couldn't answer"}</span>
          {refusal && <p>{msg.answer}</p>}
          {(reason || !refusal) && <p className="notice-reason">{reason || msg.answer}</p>}
        </div>
        {stepsLink && <div className="answer-actions">{stepsLink}</div>}
      </div>
    );
  }

  return (
    <div className="answer">
      <div className="answer-status">
        <span className="answer-status-label">
          <IconCheckCircle />
          Answered from {citations.length} source{citations.length === 1 ? "" : "s"}
          {msg.latencyMs != null && <span>· {(msg.latencyMs / 1000).toFixed(1)} s</span>}
        </span>
      </div>
      <MarkdownAnswer
        text={msg.answer}
        citations={citations}
        activeIndex={activeCitation}
        onCitationClick={(n) => onOpenCitation(index, n)}
      />
      {citations.length > 0 && (
        <div className="source-chips" aria-label="Sources">
          {citations.map((c, i) => (
            <button
              key={c.chunk_id || i}
              className={`chip${activeCitation === i + 1 ? " is-active" : ""}`}
              onClick={() => onOpenCitation(index, i + 1)}
              title={`Open ${c.source} at ${shortLocation(c)}`}
            >
              <span className="chip-num">{i + 1}</span>
              <span className="chip-label">{c.source}{c.page != null ? ` · ${shortLocation(c)}` : ""}</span>
            </button>
          ))}
        </div>
      )}
      <div className="answer-actions">
        {stepsLink}
        <button className="btn btn-ghost" onClick={copy}>
          {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning." : hour < 17 ? "Good afternoon." : "Good evening.";
}

function WelcomeHead({ title, children }) {
  return (
    <div className="welcome-head">
      <span className="welcome-greeting">{greeting()}</span>
      <h2>{title}</h2>
      <span className="welcome-fleuron" aria-hidden="true">❦</span>
      <p>{children}</p>
    </div>
  );
}

const STEPS = [
  ["I", "Upload", "Each file is split into passages and indexed with its page numbers."],
  ["II", "Ask", "Ask anything, then follow up. Claro remembers the conversation."],
  ["III", "Verify", "Click any citation to open the exact page, highlighted."],
];

function FirstRun({ onUpload, isUploading }) {
  const input = useRef(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div className="welcome is-split">
      <WelcomeHead title="What shall we study?">
        Claro answers only from the files you upload and cites the page behind every claim. If the answer is not in your files, it says so.
      </WelcomeHead>
      <div className="welcome-split">
      <div
        className={`upload-hero${dragging ? " is-dragging" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files?.length) onUpload(Array.from(e.dataTransfer.files));
        }}
      >
        <span className="upload-hero-icon"><IconUpload size={24} /></span>
        <strong>Drop PDF, Word, PowerPoint, text or Markdown files</strong>
        <button className="btn btn-primary" onClick={() => input.current?.click()} disabled={isUploading}>
          {isUploading ? <><span className="spinner" />Reading and indexing…</> : "Choose files"}
        </button>
        <small>Up to 50 MB each. A file you upload twice is recognised and not indexed again.</small>
        <input
          ref={input}
          type="file"
          multiple
          accept=".pdf,.docx,.pptx,.txt,.md"
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            if (e.target.files?.length) onUpload(Array.from(e.target.files));
            e.target.value = "";
          }}
        />
      </div>
      <ol className="steps-stack" aria-label="How Claro works" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {STEPS.map(([num, name, text]) => (
          <li key={num} className="step-card">
            <span className="step-num" aria-hidden="true">{num}</span>
            <strong>{name}</strong>
            <p>{text}</p>
          </li>
        ))}
      </ol>
      </div>
    </div>
  );
}

function Welcome({ documents, onAsk, onSummarize }) {
  const first = documents.find((d) => d.status === "ready") || documents[0];
  const suggestions = [
    "What are the main topics covered in these notes?",
    "Explain the most important definitions with examples.",
    "What questions could come up in an exam from this material?",
  ];
  return (
    <div className="welcome">
      <WelcomeHead title="What shall we study?">
        Every answer cites the exact page. Choose a file in Documents to search only that file.
      </WelcomeHead>
      <div className="suggestions">
        {suggestions.map((s) => (
          <button key={s} className="suggestion" onClick={() => onAsk(s)}>{s}</button>
        ))}
        {first && (
          <button className="suggestion" onClick={() => onSummarize(first)}>
            Summarize {first.original_filename || first.name}
          </button>
        )}
      </div>
    </div>
  );
}

function Composer({ documents, scopeId, onScope, onAsk, onSummarize, onCompare, isAsking }) {
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(null); // "scope" | "summarize" | null
  const toolsRef = useDismiss(Boolean(menu), () => setMenu(null));
  const textareaRef = useRef(null);

  const ready = documents.filter((d) => d.status === "ready");
  const canAsk = documents.length > 0;
  const scoped = documents.find((d) => d.document_id === scopeId);
  const scopeName = scoped ? scoped.original_filename || scoped.name : "All documents";

  function resize(el) {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  function submit() {
    const q = text.trim();
    if (!q || isAsking || !canAsk) return;
    onAsk(q);
    setText("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }

  function summarizeClick() {
    if (scoped) onSummarize(scoped);
    else if (ready.length === 1) onSummarize(ready[0]);
    else setMenu(menu === "summarize" ? null : "summarize");
  }

  return (
    <div className="composer-wrap">
      <form className="composer" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label htmlFor="question" className="sr-only">Ask about your documents</label>
        <textarea
          id="question"
          ref={textareaRef}
          rows={2}
          value={text}
          disabled={!canAsk}
          placeholder={canAsk ? (scoped ? `Ask about ${scopeName}…` : "Ask about your documents…") : "Upload a document to start asking…"}
          onChange={(e) => { setText(e.target.value); resize(e.target); }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer-row">
          <div className="composer-tools" ref={toolsRef}>
            {canAsk && (
              <>
                <button
                  type="button"
                  className={`chip${scoped ? " is-active" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={menu === "scope"}
                  onClick={() => setMenu(menu === "scope" ? null : "scope")}
                  title="Choose which documents to search"
                >
                  <span className="chip-label" style={{ maxWidth: 180 }}>{scopeName}</span>
                  <IconChevronDown size={14} />
                </button>
                <button type="button" className="chip" onClick={summarizeClick} disabled={isAsking || ready.length === 0}>
                  Summarize
                </button>
                <button
                  type="button"
                  className="chip"
                  onClick={onCompare}
                  disabled={isAsking || ready.length < 2}
                  title={ready.length < 2 ? "Add at least two documents to compare them" : "Compare your documents"}
                >
                  Compare
                </button>
              </>
            )}
            {menu && (
              <div className="menu" role="menu">
                <div className="menu-title">{menu === "scope" ? "Search in" : "Summarize which document?"}</div>
                {menu === "scope" && (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!scopeId}
                    className={`menu-item${!scopeId ? " is-selected" : ""}`}
                    onClick={() => { onScope(""); setMenu(null); }}
                  >
                    <span className="menu-item-label">All documents</span>
                    {!scopeId && <IconCheck size={15} />}
                  </button>
                )}
                {(menu === "scope" ? documents : ready).map((d) => {
                  const kind = fileKind(d);
                  const selected = menu === "scope" && d.document_id === scopeId;
                  return (
                    <button
                      type="button"
                      key={d.document_id}
                      role={menu === "scope" ? "menuitemradio" : "menuitem"}
                      aria-checked={menu === "scope" ? selected : undefined}
                      className={`menu-item${selected ? " is-selected" : ""}`}
                      onClick={() => {
                        setMenu(null);
                        if (menu === "scope") onScope(d.document_id);
                        else onSummarize(d);
                      }}
                    >
                      <span className={`doc-badge ${kind}`}>{kind === "docx" ? "DOC" : kind === "pptx" ? "PPT" : kind.toUpperCase()}</span>
                      <span className="menu-item-label">{d.original_filename || d.name}</span>
                      {selected && <IconCheck size={15} />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <button type="submit" className="send-btn" aria-label="Send question" disabled={!text.trim() || isAsking || !canAsk}>
            {isAsking ? <span className="spinner" /> : <IconArrowUp size={18} />}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ChatView({
  documents,
  messages,
  isAsking,
  pendingQuestion,
  liveSteps,
  scopeId,
  onScope,
  onAsk,
  onSummarize,
  onCompare,
  onOpenCitation,
  onOpenSteps,
  active,
  panelOpen,
  onTogglePanel,
  onNewChat,
  subjectName,
  chatTitle,
  onUpload,
  isUploading,
  onExport,
}) {
  const endRef = useRef(null);

  useEffect(() => {
    if (!messages.length && !isAsking) return;
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, isAsking, liveSteps.length]);

  const title = messages.length ? chatTitle || messages[0].question : subjectName || "New chat";
  const hasSources = messages.some((m) => (m.citations || []).length || (m.steps || []).length);

  return (
    <main className="chat">
      <header className="chat-header">
        <div className="chat-title">
          <BrandMark className="only-mobile" />
          <h1 title={title}>{title.length > 60 ? `${title.slice(0, 57)}…` : title}</h1>
          {messages.length > 0 && (
            <span className="hide-mobile">{messages.length} question{messages.length === 1 ? "" : "s"}</span>
          )}
        </div>
        <div className="chat-actions">
          {messages.length > 0 && onNewChat && (
            <button className="icon-btn is-bordered only-mobile" aria-label="New chat" onClick={onNewChat}>
              <IconPlus size={18} />
            </button>
          )}
          {messages.length > 0 && (
            <button className="btn btn-secondary btn-sm hide-mobile" onClick={onExport}>
              <IconDownload size={15} />Export
            </button>
          )}
          {hasSources && (
            <button
              className="icon-btn is-bordered"
              aria-label={panelOpen ? "Hide sources panel" : "Show sources panel"}
              aria-pressed={panelOpen}
              onClick={onTogglePanel}
            >
              <IconPanelRight />
            </button>
          )}
        </div>
      </header>

      <div className="chat-scroll">
        {documents.length === 0 && messages.length === 0 ? (
          <FirstRun onUpload={onUpload} isUploading={isUploading} />
        ) : messages.length === 0 && !isAsking ? (
          <Welcome documents={documents} onAsk={onAsk} onSummarize={onSummarize} />
        ) : (
          <div className="chat-column" aria-live="polite">
            {messages.map((msg, i) => (
              <React.Fragment key={i}>
                <div className="msg-user">
                  {msg.question}
                  {msg.scopeName && <span className="msg-scope">In {msg.scopeName}</span>}
                </div>
                <Answer
                  msg={msg}
                  index={i}
                  active={active}
                  onOpenCitation={onOpenCitation}
                  onOpenSteps={onOpenSteps}
                />
              </React.Fragment>
            ))}
            {isAsking && (
              <>
                {pendingQuestion && <div className="msg-user">{pendingQuestion}</div>}
                <div className="thinking" role="status">
                  <span className="thinking-title"><span className="spinner" />Claro is working on it…</span>
                  {liveSteps.length > 0 && <AgentSteps steps={liveSteps} pending />}
                </div>
              </>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>

      <Composer
        documents={documents}
        scopeId={scopeId}
        onScope={onScope}
        onAsk={onAsk}
        onSummarize={onSummarize}
        onCompare={onCompare}
        isAsking={isAsking}
      />
    </main>
  );
}
