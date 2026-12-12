import React from "react";

/** The agent's steps (Memory, Router, Retriever, Verifier, Generator, Citation check, Refuse). */
export function AgentSteps({ steps = [], pending = false }) {
  return (
    <ol className="agent-steps">
      {steps.map((s, i) => (
        <li key={i} className={`agent-step is-${s.status || "ok"}`}>
          <span className="agent-step-dot" />
          <span className="agent-step-name">{s.step}</span>
          <span className="agent-step-ms">{s.ms ? `${s.ms} ms` : ""}</span>
          <span className="agent-step-detail">{s.detail}</span>
        </li>
      ))}
      {pending && (
        <li className="agent-step is-pending">
          <span className="agent-step-dot" />
          <span className="agent-step-name">Working</span>
          <span className="agent-step-ms" />
          <span className="agent-step-detail">Waiting for the next step…</span>
        </li>
      )}
    </ol>
  );
}
