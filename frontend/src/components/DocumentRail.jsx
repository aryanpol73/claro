import React, { useRef, useState } from "react";
import { fileKind, locationNoun } from "../citations";
import { useDismiss } from "../useDismiss";
import {
  BrandMark,
  IconChat,
  IconCheckCircle,
  IconFile,
  IconGrid,
  IconHistory,
  IconMap,
  IconMore,
  IconPlus,
  IconSettings,
  IconSidebar,
  IconX,
} from "./Icons";
import { openFile } from "../auth";
import { SubjectSwitcher } from "./Subjects";
import { ChatList } from "./ChatList";

const ACCEPT = ".pdf,.docx,.pptx,.txt,.md";

/** One plain-language line for the server connection, and the dot colour that goes with it. */
function connectionState(systemStatus, connection) {
  const connected = systemStatus?.llm_configured && systemStatus?.pinecone_configured;
  const offline = connection === "offline";
  const text = offline
    ? "Can't reach the server"
    : connection === "waking"
    ? "Waking up server…"
    : !systemStatus
    ? "Connecting to server…"
    : connected
    ? `Connected · ${systemStatus.llm_model || "LLM"}`
    : "Setup needed";
  const dot = offline ? " is-off" : !systemStatus ? " is-warn" : connected ? "" : " is-off";
  return { text, dot, offline };
}

function docStatus(doc) {
  if (doc.status === "failed") return { text: "Could not read this file", tone: "is-error" };
  if (doc.status === "pending_index") return { text: "Not indexed yet", tone: "is-warn" };
  const count = doc.total_pages;
  const noun = locationNoun(fileKind(doc), count);
  return { text: count ? `${count} ${noun} · Ready` : "Ready", tone: "" };
}

function DocRow({ doc, active, onScope, onSummarize, onDelete, onMove, apiBase }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useDismiss(menuOpen, () => setMenuOpen(false));
  const kind = fileKind(doc);
  const name = doc.original_filename || doc.name;
  const status = docStatus(doc);

  return (
    <li className={`doc-row${active ? " is-active" : ""}`}>
      <button
        className="doc-main"
        onClick={() => onScope(active ? "" : doc.document_id)}
        aria-pressed={active}
        title={active ? "Searching only this file. Click to search all documents." : "Ask about this file only"}
      >
        <span className={`doc-badge ${kind}`}>{kind === "docx" ? "DOC" : kind === "pptx" ? "PPT" : kind.toUpperCase()}</span>
        <span className="doc-text">
          <span className="doc-name" style={{ display: "block" }}>{name}</span>
          <span className={`doc-meta ${status.tone}`}>{status.text}</span>
        </span>
      </button>
      <div ref={menuRef} style={{ position: "relative" }}>
        <button
          className="icon-btn doc-more"
          aria-label={`Actions for ${name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <IconMore />
        </button>
        {menuOpen && (
          <div className="menu" role="menu" style={{ right: 0, top: "calc(100% + 4px)" }}>
            <button className="menu-item" role="menuitem" onClick={() => { setMenuOpen(false); onScope(doc.document_id); }}>
              Ask about this file only
            </button>
            <button className="menu-item" role="menuitem" onClick={() => { setMenuOpen(false); onSummarize(doc); }}>
              Summarize
            </button>
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => { setMenuOpen(false); openFile(`${apiBase}/documents/${doc.document_id}/file`); }}
            >
              Open original file
            </button>
            {onMove && (
              <button className="menu-item" role="menuitem" onClick={() => { setMenuOpen(false); onMove(doc); }}>
                Move to another subject
              </button>
            )}
            <div className="menu-sep" />
            <button className="menu-item is-danger" role="menuitem" onClick={() => { setMenuOpen(false); onDelete(doc); }}>
              Delete
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

export function DocumentRail({
  documents,
  scopeId,
  onScope,
  onUpload,
  isUploading,
  onDelete,
  onSummarize,
  onNewChat,
  user,
  onSignOut,
  view,
  onOpenView,
  systemStatus,
  connection = "online",
  onRetryConnection,
  onOpenSettings,
  onClose,
  collapsed,
  onToggleCollapsed,
  apiBase,
  subjects,
  subjectId,
  onSelectSubject,
  onCreateSubject,
  onRenameSubject,
  onShowSubjects,
  onMoveDocument,
  chats,
  chatId,
  onOpenChat,
  onRenameChat,
  onDeleteChat,
}) {
  const fileInput = useRef(null);
  const [dragging, setDragging] = useState(false);
  const { text: statusText, dot: statusDot, offline } = connectionState(systemStatus, connection);

  function handleDrop(e) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) onUpload(Array.from(e.dataTransfer.files));
  }

  return (
    <aside
      className={`rail${dragging ? " is-dragging" : ""}`}
      aria-label="Documents"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
      onDrop={handleDrop}
    >
      <div className="rail-brand">
        <span className="brand"><BrandMark />Claro</span>
        <button
          className="icon-btn rail-collapse"
          aria-label={collapsed ? "Keep the sidebar open" : "Collapse the sidebar (Ctrl+B)"}
          title={collapsed ? "Keep the sidebar open" : "Collapse the sidebar (Ctrl+B)"}
          onClick={onToggleCollapsed}
        >
          <IconSidebar size={18} />
        </button>
        <button className="icon-btn only-mobile" aria-label="Close documents" onClick={onClose}>
          <IconX />
        </button>
      </div>

      <SubjectSwitcher
        subjects={subjects}
        subjectId={subjectId}
        onSelect={onSelectSubject}
        onCreate={onCreateSubject}
        onRename={onRenameSubject}
        onShowAll={onShowSubjects}
      />

      <div className="rail-new">
        <button className="btn btn-secondary btn-block" onClick={onNewChat} disabled={!subjectId}>
          <IconPlus />New chat
        </button>
      </div>

      <nav className="rail-tools" aria-label="Study tools">
        <span className="rail-tools-head">Study tools</span>
        <button className={`rail-tool${view === "chat" ? " is-active" : ""}`} aria-current={view === "chat" ? "page" : undefined} onClick={() => onOpenView("chat")}>
          <IconChat size={15} />Chat
        </button>
        <button className={`rail-tool${view === "coverage" ? " is-active" : ""}`} aria-current={view === "coverage" ? "page" : undefined} onClick={() => onOpenView("coverage")}>
          <IconCheckCircle size={15} />Syllabus coverage
        </button>
        <button className={`rail-tool${view === "map" ? " is-active" : ""}`} aria-current={view === "map" ? "page" : undefined} onClick={() => onOpenView("map")}>
          <IconMap size={15} />Concept map
        </button>
      </nav>

      {/* Chats and documents scroll together; the account and status stay put. */}
      <div className="rail-scroll">
      {subjectId && (
        <>
          <div className="rail-section-head">
            <span>Chats{chats?.length ? ` · ${chats.length}` : ""}</span>
          </div>
          <ChatList chats={chats} chatId={chatId} onOpen={onOpenChat} onRename={onRenameChat} onDelete={onDeleteChat} />
        </>
      )}

      <div className="rail-section-head">
        <span>Documents · {documents.length}</span>
        <button className="icon-btn" aria-label="Add documents" disabled={!subjectId} onClick={() => fileInput.current?.click()}>
          <IconPlus />
        </button>
      </div>

      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        multiple
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          if (e.target.files?.length) onUpload(Array.from(e.target.files));
          e.target.value = "";
        }}
      />

      {!subjectId ? (
        <p className="rail-empty">Make a subject first, then add its notes, slides or papers.</p>
      ) : documents.length === 0 ? (
        <p className="rail-empty">No documents in this subject yet. Add its notes, slides or papers.</p>
      ) : (
        <ul className="doc-list" style={{ listStyle: "none", margin: 0 }}>
          {documents.map((doc) => (
            <DocRow
              key={doc.document_id}
              doc={doc}
              active={scopeId === doc.document_id}
              onScope={onScope}
              onSummarize={onSummarize}
              onDelete={onDelete}
              onMove={onMoveDocument}
              apiBase={apiBase}
            />
          ))}
        </ul>
      )}

      {isUploading ? (
        <div className="dropzone is-busy" role="status">
          <span className="spinner" />Reading and indexing…
        </div>
      ) : (
        documents.length > 0 && (
          <div className="dropzone">
            Drop files here or <button onClick={() => fileInput.current?.click()}>browse</button>
            <br />PDF, Word, PowerPoint, text or Markdown, up to 50 MB
          </div>
        )
      )}
      </div>

      {user && (
        <div className="rail-account">
          {user.avatar ? <img src={user.avatar} alt="" referrerPolicy="no-referrer" /> : <span className="rail-avatar">{(user.name || "?").slice(0, 1).toUpperCase()}</span>}
          <span className="rail-account-text">
            <strong title={user.name}>{user.name}</strong>
            {user.email !== user.name && <small title={user.email}>{user.email}</small>}
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onSignOut}>Sign out</button>
        </div>
      )}

      <div className="rail-footer">
        <span
          className="status"
          role="status"
          title={connection === "waking" ? "The server sleeps when nobody has used it for a while. It takes up to a minute to start." : undefined}
        >
          <span className={`status-dot${statusDot}`} />
          <span>{statusText}</span>
          {offline && onRetryConnection && (
            <button className="link-btn" onClick={onRetryConnection}>Retry</button>
          )}
        </span>
        <button className="icon-btn" aria-label="Settings" onClick={onOpenSettings}>
          <IconSettings size={17} />
        </button>
      </div>
    </aside>
  );
}

/**
 * Phone navigation: a bar along the bottom of the screen. A pill slides to the
 * active item. Library opens the documents drawer above the bar, and tapping it
 * again closes it.
 */
export function BottomNav({ view, onOpenView, documents, railOpen, onToggleRail, onOpenSettings }) {
  const items = [
    { id: "chat", label: "Chat", Icon: IconChat, page: true },
    { id: "coverage", label: "Coverage", Icon: IconCheckCircle, page: true },
    { id: "map", label: "Map", Icon: IconMap, page: true },
    { id: "library", label: "Library", Icon: IconFile, count: documents.length },
    { id: "settings", label: "Settings", Icon: IconSettings },
  ];
  const isActive = (item) => (item.id === "library" ? railOpen : item.page && !railOpen && view === item.id);
  const activeIndex = items.findIndex(isActive);

  function handle(item) {
    if (item.id === "library") onToggleRail();
    else if (item.id === "settings") onOpenSettings();
    else onOpenView(item.id);
  }

  return (
    <nav
      className="bottom-nav"
      aria-label="Main"
      style={{ "--nav-count": items.length, "--nav-index": Math.max(activeIndex, 0) }}
    >
      <span className={`bottom-nav-pill${activeIndex < 0 ? " is-hidden" : ""}`} aria-hidden="true" />
      {items.map((item) => {
        const active = isActive(item);
        const { Icon } = item;
        return (
          <button
            key={item.id}
            className={`bottom-nav-item${active ? " is-active" : ""}`}
            aria-current={item.page && active ? "page" : undefined}
            aria-expanded={item.id === "library" ? railOpen : undefined}
            aria-label={item.count ? `${item.label}, ${item.count} documents` : item.label}
            onClick={() => handle(item)}
          >
            <span className="bottom-nav-icon">
              <Icon size={21} />
              {item.count > 0 && <span className="bottom-nav-count" aria-hidden="true">{item.count}</span>}
            </span>
            <span className="bottom-nav-label" aria-hidden="true">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

/**
 * The collapsed sidebar: one column of labelled icons. Documents and the account
 * open the full sidebar over the chat; Ctrl+B or the last icon pins it open.
 */
export function IconRail({
  documents,
  view,
  onOpenView,
  onNewChat,
  onOpenRail,
  onOpenSettings,
  onExpand,
  user,
  systemStatus,
  connection = "online",
}) {
  const { text: statusText, dot: statusDot } = connectionState(systemStatus, connection);
  const tools = [
    { id: "subjects", label: "Subjects", Icon: IconGrid },
    { id: "chat", label: "Chat", Icon: IconChat },
    { id: "coverage", label: "Syllabus coverage", Icon: IconCheckCircle },
    { id: "map", label: "Concept map", Icon: IconMap },
  ];

  return (
    <nav className="icon-rail" aria-label="Sidebar">
      <BrandMark />
      <button className="rail-icon is-bordered" aria-label="New chat" data-tip="New chat" onClick={onNewChat}>
        <IconPlus size={18} />
      </button>
      <span className="icon-rail-sep" />
      {tools.map(({ id, label, Icon }) => (
        <button
          key={id}
          className="rail-icon"
          aria-label={label}
          data-tip={label}
          aria-current={view === id ? "page" : undefined}
          onClick={() => onOpenView(id)}
        >
          <Icon size={19} />
        </button>
      ))}
      <button className="rail-icon" aria-label="Saved chats" data-tip="Saved chats" aria-haspopup="dialog" onClick={onOpenRail}>
        <IconHistory size={19} />
      </button>
      <button
        className="rail-icon"
        aria-label={`Documents, ${documents.length}`}
        data-tip="Documents"
        aria-haspopup="dialog"
        onClick={onOpenRail}
      >
        <IconFile size={19} />
        {documents.length > 0 && <span className="rail-icon-count" aria-hidden="true">{documents.length}</span>}
      </button>

      <span className="icon-rail-spacer" />

      <span className={`status-dot${statusDot}`} role="status" title={statusText}>
        <span className="sr-only">{statusText}</span>
      </span>
      <button className="rail-icon" aria-label="Settings" data-tip="Settings" onClick={onOpenSettings}>
        <IconSettings size={19} />
      </button>
      {user && (
        <button className="rail-icon" aria-label={`Account: ${user.name}`} data-tip={user.name} onClick={onOpenRail}>
          {user.avatar
            ? <img src={user.avatar} alt="" referrerPolicy="no-referrer" />
            : <span className="rail-avatar">{(user.name || "?").slice(0, 1).toUpperCase()}</span>}
        </button>
      )}
      <button className="rail-icon" aria-label="Expand the sidebar (Ctrl+B)" data-tip="Expand sidebar" onClick={onExpand}>
        <IconSidebar size={19} />
      </button>
    </nav>
  );
}
