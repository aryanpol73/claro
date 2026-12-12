import React from "react";
import { BrandMark } from "./Icons";

/** Header and scroll area shared by the study tools, matching the chat view. */
export function StudyShell({ title, meta, actions, onExit, children }) {
  return (
    <main className="chat">
      <header className="chat-header">
        <div className="chat-title">
          <BrandMark className="only-mobile" />
          <h1>{title}</h1>
          {meta && <span className="hide-mobile">{meta}</span>}
        </div>
        <div className="chat-actions">
          {actions}
          <button className="btn btn-ghost btn-sm hide-mobile" onClick={onExit}>Back to chat</button>
        </div>
      </header>
      <div className="chat-scroll">
        <div className="study-column">{children}</div>
      </div>
    </main>
  );
}
