import React, { useRef, useState } from "react";
import { useDismiss } from "../useDismiss";
import { IconMore } from "./Icons";

const SHOWN = 8;
const DAY = 24 * 60 * 60 * 1000;

/** Today / Yesterday / Previous 7 days / Older, by when each chat was last used. */
function groupChats(chats) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups = [
    { label: "Today", from: today, items: [] },
    { label: "Yesterday", from: today - DAY, items: [] },
    { label: "Previous 7 days", from: today - 7 * DAY, items: [] },
    { label: "Older", from: -Infinity, items: [] },
  ];
  for (const chat of chats) {
    const used = new Date(chat.updated_at || chat.created_at).getTime() || 0;
    groups.find((g) => used >= g.from).items.push(chat);
  }
  return groups.filter((g) => g.items.length);
}

function ChatRow({ chat, active, onOpen, onRename, onDelete }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const menuRef = useDismiss(menuOpen, () => setMenuOpen(false));
  const finished = useRef(false);

  function startEditing() {
    finished.current = false;
    setTitle(chat.title);
    setEditing(true);
  }

  // Enter or leaving the box saves; Escape cancels. Runs once per edit.
  async function finish(commit) {
    if (finished.current) return;
    finished.current = true;
    setEditing(false);
    const next = title.trim();
    if (commit && next && next !== chat.title) {
      const ok = await onRename(chat, next);
      if (!ok) setTitle(chat.title);
    } else {
      setTitle(chat.title);
    }
  }

  if (editing) {
    return (
      <li className="chat-row is-editing">
        <input
          className="chat-rename"
          aria-label="Chat name"
          value={title}
          maxLength={120}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => finish(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finish(true);
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              finish(false);
            }
          }}
        />
      </li>
    );
  }

  return (
    <li className={`chat-row${active ? " is-active" : ""}`}>
      <button className="chat-main" aria-current={active ? "page" : undefined} title={chat.title} onClick={() => onOpen(chat.id)}>
        {chat.title}
      </button>
      <div ref={menuRef} style={{ position: "relative" }}>
        <button
          className="icon-btn doc-more"
          aria-label={`Actions for chat ${chat.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <IconMore />
        </button>
        {menuOpen && (
          <div className="menu" role="menu" style={{ right: 0, top: "calc(100% + 4px)" }}>
            <button className="menu-item" role="menuitem" onClick={() => { setMenuOpen(false); startEditing(); }}>
              Rename
            </button>
            <div className="menu-sep" />
            <button className="menu-item is-danger" role="menuitem" onClick={() => { setMenuOpen(false); onDelete(chat); }}>
              Delete chat
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

/** The current subject's saved chats in the sidebar, newest first. */
export function ChatList({ chats, chatId, onOpen, onRename, onDelete }) {
  const [showAll, setShowAll] = useState(false);
  if (chats === null) return <p className="rail-empty">Loading chats…</p>;
  if (!chats.length) return <p className="rail-empty">Your questions and answers are saved here.</p>;

  const visible = showAll ? chats : chats.slice(0, SHOWN);
  // Keep the open chat visible even when it is older than the first few.
  if (!showAll && chatId && !visible.some((c) => c.id === chatId)) {
    const open = chats.find((c) => c.id === chatId);
    if (open) visible.push(open);
  }

  return (
    <div className="chat-list">
      {groupChats(visible).map((group) => (
        <div key={group.label} className="chat-group">
          <span className="chat-group-label">{group.label}</span>
          <ul>
            {group.items.map((chat) => (
              <ChatRow
                key={`${chat.id}:${chat.title}`}
                chat={chat}
                active={chat.id === chatId}
                onOpen={onOpen}
                onRename={onRename}
                onDelete={onDelete}
              />
            ))}
          </ul>
        </div>
      ))}
      {chats.length > SHOWN && (
        <button className="chat-more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${chats.length} chats`}
        </button>
      )}
    </div>
  );
}
