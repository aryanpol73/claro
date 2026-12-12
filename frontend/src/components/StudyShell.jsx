import React from "react";
import { IconMenu } from "./Icons";

/** Header and scroll area shared by the study tools, matching the chat view. */
export function StudyShell({ title, meta, actions, onOpenRail, onExit, children }) {
  return (
    <main className="chat">
      <header className="chat-header">
        <div className="chat-title">
          <button className="icon-btn only-mobile" aria-label="Open documents" onClick={onOpenRail}>
            <IconMenu size={20} />
          </button>
          <h1>{title}</h1>
          {meta && <span className="hide-mobile">{meta}</span>}
        </div>
        <div className="chat-actions">
          {actions}
          <button className="btn btn-ghost btn-sm" onClick={onExit}>Back to chat</button>
        </div>
      </header>
      <div className="chat-scroll">
        <div className="study-column">{children}</div>
      </div>
    </main>
  );
}
