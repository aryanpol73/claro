import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChatView } from "./components/ChatView";
import { BottomNav, DocumentRail, IconRail } from "./components/DocumentRail";
import { SettingsDialog } from "./components/SettingsDialog";
import { SourcePanel } from "./components/SourcePanel";
import { apiFetch, setActiveSubject, signOut } from "./auth";
import { CoverageView } from "./components/CoverageView";
import { ConceptMapView } from "./components/ConceptMapView";
import { SubjectDialog, SubjectsHome } from "./components/Subjects";
import { getApiBase } from "./config";
import { locationLabel } from "./citations";
import { isStandalone, promptPwaInstall, subscribeInstallable } from "./registerServiceWorker";

const API_BASE = getApiBase();
const SUPPORTED = [".pdf", ".docx", ".pptx", ".txt", ".md"];
const MEMORY_TURNS = 4;
const WIDE = "(min-width: 1200px)";
const PANEL_MIN = 340;
const PANEL_DEFAULT = 440;

function readNumber(key, fallback) {
  const n = Number(localStorage.getItem(key));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// The free Render server sleeps when idle and can take a minute to start again.
// Keep trying the health check until it answers, then give up after a few minutes.
const RETRY_DELAYS_MS = [2000, 3000, 5000];
const SLOW_AFTER_MS = 4000;
const GIVE_UP_AFTER_MS = 3 * 60 * 1000;

// An upload whose connection drops (the free server restarting, or the host's edge
// turning the request away) is sent again once the server answers. This is safe:
// the server recognises a file it already has and does not index it twice.
const UPLOAD_ATTEMPTS = 3;
const UPLOAD_RETRY_STATUSES = [429, 502, 503, 504];
const SERVER_WAIT_MS = 90 * 1000;
const SERVER_POLL_MS = 3000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the health check answers, up to SERVER_WAIT_MS. Returns whether it did. */
async function waitForServer() {
  const deadline = Date.now() + SERVER_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await apiFetch(`${API_BASE}/health`);
      if (res.ok) return true;
    } catch {
      // still unreachable
    }
    await sleep(SERVER_POLL_MS);
  }
  return false;
}

/** Read a server-sent-events response, calling onEvent(type, data) for each event. */
async function readEventStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let type = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) type = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (data) onEvent(type, JSON.parse(data));
    }
  }
}

function exportChat(messages) {
  const lines = ["# Claro research notes", ""];
  messages.forEach((m, i) => {
    lines.push(`## ${i + 1}. ${m.question}`, "", m.answer || "", "");
    (m.citations || []).forEach((c, j) => {
      lines.push(`[${j + 1}] ${c.source}${c.page != null ? `, ${locationLabel(c)}` : ""}: "${c.snippet}"`);
    });
    lines.push("");
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `claro-notes-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App({ user = null }) {
  const [theme, setTheme] = useState(() => localStorage.getItem("claro_theme") || "light");
  // The sidebar starts as a column of icons; Ctrl+B pins the full sidebar open.
  const [railCollapsed, setRailCollapsed] = useState(() => localStorage.getItem("claro_rail") !== "expanded");
  const [panelWidth, setPanelWidth] = useState(() => readNumber("claro_panel_w", PANEL_DEFAULT));
  const [systemStatus, setSystemStatus] = useState(null);
  // "connecting" -> "waking" (slow or failing, still retrying) -> "online" or "offline" (gave up).
  const [connection, setConnection] = useState("connecting");
  const [connectRun, setConnectRun] = useState(0);
  const [documents, setDocuments] = useState([]);
  const [messages, setMessages] = useState([]);
  const [isAsking, setIsAsking] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [liveSteps, setLiveSteps] = useState([]);
  const [isUploading, setIsUploading] = useState(false);
  const [scopeId, setScopeId] = useState("");
  const [panel, setPanel] = useState({ open: false, messageIndex: null, citationIndex: 1, tab: "sources" });
  const [railOpen, setRailOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [installable, setInstallable] = useState(false);
  const [toast, setToast] = useState(null);
  const [view, setView] = useState("chat");
  const [studySources, setStudySources] = useState(null);
  // Subjects: null until loaded. Everything the app shows belongs to subjectId.
  const [subjects, setSubjects] = useState(null);
  const [subjectId, setSubjectId] = useState(null);
  const [subjectDialog, setSubjectDialog] = useState(null);
  const subjectKey = `claro_subject:${user?.id || "local"}`;
  // Saved chats of the current subject (null while loading), and the one on screen.
  const [chats, setChats] = useState(null);
  const [chatId, setChatId] = useState(null);
  const chatIdRef = useRef(null);
  const saveQueue = useRef(Promise.resolve());

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("claro_theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("claro_rail", railCollapsed ? "collapsed" : "expanded");
  }, [railCollapsed]);

  useEffect(() => {
    localStorage.setItem("claro_panel_w", String(Math.round(panelWidth)));
  }, [panelWidth]);

  const toggleRail = useCallback(() => {
    setRailCollapsed((c) => !c);
    setRailOpen(false);
  }, []);

  // Ctrl+B (Cmd+B on a Mac) collapses or expands the sidebar, as in most editors.
  useEffect(() => {
    function onKey(e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleRail();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggleRail]);

  useEffect(() => subscribeInstallable((can) => setInstallable(can && !isStandalone())), []);

  const showToast = useCallback((text, tone = "info", action = null) => {
    setToast({ text, tone, action, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), toast.action ? 10000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/health`);
      if (res.ok) setSystemStatus(await res.json());
    } catch (e) {
      console.warn("Backend not reachable", e);
    }
  }, []);

  const fetchDocuments = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/documents`);
      if (res.ok) {
        const data = await res.json();
        setDocuments(data.documents || data.files || []);
      }
    } catch (e) {
      console.error("Failed to load documents", e);
    }
  }, []);

  const loadSubjects = useCallback(async () => {
    const res = await apiFetch(`${API_BASE}/subjects`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Could not load your subjects (HTTP ${res.status}).`);
    const list = data.subjects || [];
    setSubjects(list);
    return list;
  }, []);

  const openChatId = useCallback((id) => {
    chatIdRef.current = id;
    setChatId(id);
  }, []);

  const loadChats = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/chats`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `Could not load your chats (HTTP ${res.status}).`);
      setChats(data.chats || []);
    } catch (e) {
      setChats([]);
      setToast({ text: e.message, tone: "error", action: null, id: Date.now() });
    }
  }, []);

  // Switch the subject everything works in. The open chat, the file scope and the
  // sources panel belong to the old subject, so they are cleared.
  const selectSubject = useCallback((id) => {
    setActiveSubject(id);
    setSubjectId(id);
    openChatId(null);
    setChats(id ? null : []);
    if (id) localStorage.setItem(subjectKey, id);
    else localStorage.removeItem(subjectKey);
    setMessages([]);
    setScopeId("");
    setStudySources(null);
    setPanel((p) => ({ ...p, open: false, messageIndex: null }));
    setRailOpen(false);
    setView((v) => (!id ? "subjects" : v === "subjects" ? "chat" : v));
    setDocuments([]);
    if (id) {
      fetchDocuments();
      loadChats();
    }
    fetchStatus();
  }, [subjectKey, fetchDocuments, fetchStatus, loadChats, openChatId]);

  // Pick up where the user left off: the subject they last used, else their first one.
  const initSubjects = useCallback(async (preferId) => {
    try {
      const list = await loadSubjects();
      const wanted = preferId || localStorage.getItem(subjectKey);
      selectSubject(list.find((s) => s.id === wanted)?.id ?? list[0]?.id ?? null);
    } catch (e) {
      setSubjects([]);
      showToast(e.message, "error");
    }
  }, [loadSubjects, selectSubject, subjectKey, showToast]);

  useEffect(() => {
    let alive = true;
    let retryTimer;
    let attempt = 0;
    const started = Date.now();
    // A sleeping server often holds the first request open while it starts, so say
    // it is waking up if no answer has come back after a few seconds.
    const slowTimer = setTimeout(() => alive && setConnection("waking"), SLOW_AFTER_MS);

    async function tryConnect() {
      try {
        const res = await apiFetch(`${API_BASE}/health`);
        if (!res.ok) throw new Error(`Health check returned ${res.status}`);
        const status = await res.json();
        if (!alive) return;
        clearTimeout(slowTimer);
        setSystemStatus(status);
        setConnection("online");
        initSubjects();
      } catch (e) {
        if (!alive) return;
        console.warn("Backend not reachable yet", e);
        if (Date.now() - started > GIVE_UP_AFTER_MS) {
          clearTimeout(slowTimer);
          setConnection("offline");
          return;
        }
        setConnection("waking");
        retryTimer = setTimeout(tryConnect, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]);
        attempt += 1;
      }
    }

    tryConnect();
    return () => {
      alive = false;
      clearTimeout(slowTimer);
      clearTimeout(retryTimer);
    };
  }, [connectRun, initSubjects]);

  const retryConnection = useCallback(() => {
    setConnection("connecting");
    setConnectRun((n) => n + 1);
  }, []);

  // Escape closes the drawers when they cover the chat
  useEffect(() => {
    function onKey(e) {
      if (e.key !== "Escape" || settingsOpen) return;
      if (railOpen) setRailOpen(false);
      else if (panel.open && !window.matchMedia(WIDE).matches) setPanel((p) => ({ ...p, open: false }));
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [railOpen, panel.open, settingsOpen]);

  // ---------- Documents ----------

  async function handleUpload(files) {
    const accepted = [];
    for (const file of files) {
      const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
      if (ext === ".ppt") showToast(`${file.name}: save it as .pptx in PowerPoint, then upload again.`, "error");
      else if (!SUPPORTED.includes(ext)) showToast(`${file.name}: only PDF, Word, PowerPoint, text and Markdown files are supported.`, "error");
      else if (file.size > 50 * 1024 * 1024) showToast(`${file.name} is larger than 50 MB.`, "error");
      else accepted.push(file);
    }
    if (!accepted.length) return;
    if (!subjectId) {
      showToast("Make a subject first, then add its documents.", "error");
      return;
    }

    setIsUploading(true);
    let added = 0;
    let duplicates = 0;
    const elsewhere = [];
    for (const file of accepted) {
      let outcome = null;
      for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
        if (attempt > 1) {
          showToast(`Connection dropped. Retrying ${file.name}…`);
          await sleep(2000);
          if (!(await waitForServer())) break;
        }
        try {
          const form = new FormData();
          form.append("file", file);
          const res = await apiFetch(`${API_BASE}/upload`, { method: "POST", body: form });
          if (UPLOAD_RETRY_STATUSES.includes(res.status)) continue;
          outcome = { res, data: await res.json().catch(() => null), retried: attempt > 1 };
          break;
        } catch {
          // The connection dropped before a reply came back; try again.
        }
      }

      if (!outcome) {
        showToast(`${file.name}: the connection to the server dropped. Try uploading it again.`, "error");
        continue;
      }
      const { res, data, retried } = outcome;
      if (!res.ok || !data?.document_id) {
        showToast(`${file.name}: ${data?.detail || `upload failed (HTTP ${res.status})`}`, "error");
      } else if (data.status === "failed") {
        showToast(`${file.name}: no readable text found.`, "error");
      } else if (data.other_subject) {
        elsewhere.push({ id: data.document_id, name: data.filename || file.name, from: data.other_subject.name });
      } else if (data.skipped && !retried) {
        duplicates += 1;
      } else {
        // A retry that finds the file already indexed means the dropped attempt finished.
        added += 1;
      }
    }
    setIsUploading(false);
    await fetchDocuments();
    fetchStatus();
    loadSubjects().catch(() => {});
    const parts = [];
    if (added) parts.push(`${added} document${added === 1 ? "" : "s"} added`);
    if (duplicates) parts.push(`${duplicates} already in this subject`);
    const summary = parts.length ? `${parts.join(", ")}. ` : "";
    if (elsewhere.length) {
      const where = elsewhere.length === 1
        ? `${elsewhere[0].name} is already in “${elsewhere[0].from}”.`
        : `${elsewhere.length} files are already in other subjects.`;
      const target = subjectId;
      showToast(summary + where, "info", {
        label: "Move here",
        onClick: () => moveDocuments(elsewhere.map((e) => e.id), target),
      });
    } else if (summary) {
      showToast(summary.trim(), "success");
    }
  }

  async function moveDocument(documentId, targetId) {
    try {
      const res = await apiFetch(`${API_BASE}/documents/${documentId}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject_id: targetId }),
      });
      const data = await res.json().catch(() => ({}));
      return res.ok ? null : data.detail || `Could not move the file (HTTP ${res.status}).`;
    } catch {
      return "Cannot reach the server.";
    }
  }

  async function moveDocuments(ids, targetId) {
    const problems = [];
    for (const id of ids) {
      const problem = await moveDocument(id, targetId);
      if (problem) problems.push(problem);
    }
    await fetchDocuments();
    fetchStatus();
    loadSubjects().catch(() => {});
    if (problems.length) showToast(problems[0], "error");
    else showToast(`Moved ${ids.length === 1 ? "the file" : `${ids.length} files`} here.`, "success");
  }

  // ---------- Subjects ----------

  async function switchSubject(id) {
    if (id === subjectId) {
      setView((v) => (v === "subjects" ? "chat" : v));
      setRailOpen(false);
      return;
    }
    if (isAsking) {
      showToast("Wait for the answer to finish before switching subjects.");
      return;
    }
    await saveQueue.current; // the last answer is saved in the subject it was asked in
    selectSubject(id);
  }

  async function sendSubject(url, method, body) {
    try {
      const res = await apiFetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      return res.ok ? { data } : { error: data.detail || `Something went wrong (HTTP ${res.status}).` };
    } catch {
      return { error: "Cannot reach the server." };
    }
  }

  async function submitSubjectDialog(value) {
    const { mode, subject, doc } = subjectDialog;
    if (mode === "create") {
      const { data, error } = await sendSubject(`${API_BASE}/subjects`, "POST", { name: value });
      if (error) return error;
      setSubjectDialog(null);
      await loadSubjects().catch(() => {});
      selectSubject(data.subject.id);
      showToast(`Created “${data.subject.name}”. Add its documents to start.`, "success");
      return null;
    }
    if (mode === "rename") {
      const { data, error } = await sendSubject(`${API_BASE}/subjects/${subject.id}`, "PATCH", { name: value });
      if (error) return error;
      setSubjectDialog(null);
      await loadSubjects().catch(() => {});
      showToast(`Renamed to “${data.subject.name}”.`, "success");
      return null;
    }
    // move
    const problem = await moveDocument(doc.document_id, value);
    if (problem) return problem;
    setSubjectDialog(null);
    if (scopeId === doc.document_id) setScopeId("");
    await fetchDocuments();
    fetchStatus();
    loadSubjects().catch(() => {});
    const target = subjects?.find((s) => s.id === value);
    showToast(`Moved ${doc.original_filename || doc.name} to “${target?.name || "the other subject"}”.`, "success");
    return null;
  }

  async function handleDeleteSubject(subject) {
    const count = subject.document_count;
    const what = count ? ` and its ${count} document${count === 1 ? "" : "s"}` : "";
    if (!window.confirm(`Delete “${subject.name}”${what}? Their files and search index entries are removed. This can't be undone.`)) return;
    const { data, error } = await sendSubject(`${API_BASE}/subjects/${subject.id}`, "DELETE");
    if (error) {
      showToast(error, "error");
      return;
    }
    const list = await loadSubjects().catch(() => subjects || []);
    if (subject.id === subjectId) {
      selectSubject(list[0]?.id ?? null);
      setView("subjects");
    }
    showToast(`Deleted “${subject.name}”${data.documents_removed ? ` and ${data.documents_removed} document${data.documents_removed === 1 ? "" : "s"}` : ""}.`);
  }

  async function handleDelete(doc) {
    const name = doc.original_filename || doc.name;
    if (!window.confirm(`Delete "${name}"? Its file and all its vectors will be removed.`)) return;
    try {
      const res = await apiFetch(`${API_BASE}/documents/${doc.document_id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.detail || "Could not delete the document.", "error");
        return;
      }
      if (scopeId === doc.document_id) setScopeId("");
      showToast(`Deleted ${name}.`);
      await fetchDocuments();
      fetchStatus();
    } catch {
      showToast("Cannot reach the server.", "error");
    }
  }

  async function handleReset() {
    if (!window.confirm("Reset the workspace? This deletes every subject and every document, with its file and all its vectors. This can't be undone.")) return;
    try {
      const res = await apiFetch(`${API_BASE}/documents`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.detail || "Could not reset the workspace.", "error");
        return;
      }
      setMessages([]);
      setScopeId("");
      setPanel((p) => ({ ...p, open: false, messageIndex: null }));
      setSettingsOpen(false);
      await initSubjects();
      showToast(`Workspace reset. ${data.documents_removed ?? 0} documents removed.`);
    } catch {
      showToast("Cannot reach the server.", "error");
    }
  }

  async function handleIndexAll() {
    try {
      const res = await apiFetch(`${API_BASE}/documents/index-all`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) showToast(`Indexed ${data.indexed_count ?? 0} documents.`, "success");
      else showToast(data.detail || "Indexing failed.", "error");
      await fetchDocuments();
    } catch {
      showToast("Cannot reach the server.", "error");
    }
  }

  // ---------- Asking ----------

  async function handleAsk(question, { documentId, scopeName } = {}) {
    if (!question.trim() || isAsking) return;
    const scope = documentId === undefined ? scopeId : documentId;
    const scopedDoc = documents.find((d) => d.document_id === scope);
    const history = messages
      .filter((m) => !m.isError)
      .slice(-MEMORY_TURNS)
      .map((m) => ({ question: m.question, answer: (m.answer || "").slice(0, 1500) }));
    const payload = { question, history, ...(scope ? { document_id: scope } : {}) };
    const base = {
      question,
      scopeName: scopeName || (scopedDoc ? scopedDoc.original_filename || scopedDoc.name : null),
    };

    setIsAsking(true);
    setPendingQuestion(question);
    setLiveSteps([]);
    setRailOpen(false);

    let result = null;
    let errorText = null;
    try {
      try {
        const res = await apiFetch(`${API_BASE}/ask/stream`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify(payload),
        });
        if (res.ok && res.body) {
          await readEventStream(res, (type, data) => {
            if (type === "step") setLiveSteps((prev) => [...prev, data]);
            else if (type === "result") result = data;
          });
        }
      } catch (streamErr) {
        console.warn("Streaming unavailable, falling back to /ask", streamErr);
      }
      if (!result) {
        const res = await apiFetch(`${API_BASE}/ask`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) result = data;
        else errorText = data.detail || "Claro could not answer this question.";
      }
    } catch {
      errorText = "Cannot reach the Claro server. Check that the backend is running.";
    }

    const message = result
      ? {
          ...base,
          answer: result.answer,
          citations: result.citations || [],
          grounded: result.grounded,
          steps: result.steps || [],
          route: result.route,
          latencyMs: result.latency_ms,
          bestScore: result.best_score,
          standaloneQuestion: result.standalone_question,
        }
      : { ...base, answer: errorText, citations: [], grounded: false, isError: true };

    const nextIndex = messages.length;
    setMessages((prev) => [...prev, message]);
    if (!message.isError) saveMessage(message);
    if (message.citations.length && window.matchMedia(WIDE).matches) {
      setPanel({ open: true, messageIndex: nextIndex, citationIndex: 1, tab: "sources" });
    }
    setIsAsking(false);
    setPendingQuestion("");
    setLiveSteps([]);
  }

  /**
   * Save a finished question and answer. The first one starts a saved chat in the
   * current subject; later ones are added to it. Saves run one after another, so a
   * quick follow-up never starts a second chat.
   */
  function saveMessage(message) {
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const existing = chatIdRef.current;
        const res = await apiFetch(existing ? `${API_BASE}/chats/${existing}/messages` : `${API_BASE}/chats`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.chat) throw new Error(data.detail || `HTTP ${res.status}`);
        const saved = data.chat;
        if (!existing) openChatId(saved.id);
        setChats((list) => [saved, ...(list || []).filter((c) => c.id !== saved.id)]);
      } catch (e) {
        showToast(`This answer could not be saved (${e.message}). It is still on screen.`, "error");
      }
    });
  }

  async function openChat(id) {
    if (isAsking) {
      showToast("Wait for the answer to finish first.");
      return;
    }
    await saveQueue.current; // the last answer belongs to the chat it was asked in
    setRailOpen(false);
    if (id === chatIdRef.current) {
      setView("chat");
      return;
    }
    try {
      const res = await apiFetch(`${API_BASE}/chats/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.detail || "Could not open this chat.", "error");
        if (res.status === 404) setChats((list) => (list || []).filter((c) => c.id !== id));
        return;
      }
      openChatId(id);
      setMessages(data.messages || []);
      setScopeId("");
      setPanel((p) => ({ ...p, open: false, messageIndex: null }));
      setView("chat");
    } catch {
      showToast("Cannot reach the server.", "error");
    }
  }

  async function renameChat(chat, title) {
    const { data, error } = await sendSubject(`${API_BASE}/chats/${chat.id}`, "PATCH", { title });
    if (error) {
      showToast(error, "error");
      return false;
    }
    setChats((list) => (list || []).map((c) => (c.id === chat.id ? { ...c, title: data.chat.title } : c)));
    return true;
  }

  async function deleteChat(chat) {
    if (!window.confirm(`Delete the chat “${chat.title}”? Its questions and answers are removed. This can't be undone.`)) return;
    const { error } = await sendSubject(`${API_BASE}/chats/${chat.id}`, "DELETE");
    if (error) {
      showToast(error, "error");
      return;
    }
    setChats((list) => (list || []).filter((c) => c.id !== chat.id));
    if (chat.id === chatIdRef.current) {
      openChatId(null);
      setMessages([]);
      setPanel((p) => ({ ...p, open: false, messageIndex: null }));
    }
    showToast("Chat deleted.");
  }

  function handleSummarize(doc) {
    const name = doc.original_filename || doc.name;
    handleAsk(`Summarize ${name}`, { documentId: doc.document_id, scopeName: name });
  }

  function handleCompare() {
    handleAsk("Compare my documents: their objectives, methods, key findings and limitations.", {
      documentId: "",
      scopeName: "All documents",
    });
  }

  async function handleNewChat() {
    if (isAsking) {
      showToast("Wait for the answer to finish first.");
      return;
    }
    await saveQueue.current; // the last answer belongs to the chat it was asked in
    openChatId(null);
    setView("chat");
    setMessages([]);
    setPanel((p) => ({ ...p, open: false, messageIndex: null }));
    setRailOpen(false);
  }

  function openCitation(messageIndex, citationIndex) {
    setPanel({ open: true, messageIndex, citationIndex, tab: "sources" });
  }

  function openSteps(messageIndex) {
    setPanel({ open: true, messageIndex, citationIndex: 1, tab: "steps" });
  }

  function togglePanel() {
    setPanel((p) => {
      if (p.open) return { ...p, open: false };
      return { ...p, open: true, messageIndex: p.messageIndex ?? messages.length - 1 };
    });
  }

  function openStudySources(citations, citationIndex = 1) {
    setStudySources({ citations, steps: [] });
    setPanel({ open: true, messageIndex: null, citationIndex, tab: "sources" });
  }

  function openView(next) {
    setView(next);
    setRailOpen(false);
    setPanel((p) => ({ ...p, open: false }));
  }

  const studyProps = {
    documents,
    apiBase: API_BASE,
    onOpenSources: openStudySources,
    onOpenRail: () => setRailOpen(true),
    onExit: () => openView("chat"),
  };

  const panelMessage = view !== "chat" ? studySources : panel.messageIndex != null ? messages[panel.messageIndex] : null;
  const showPanel = panel.open && Boolean(panelMessage);
  const active = { messageIndex: showPanel ? panel.messageIndex : null, citationIndex: panel.citationIndex };

  return (
    <div
      className={`app${railCollapsed ? " is-collapsed" : ""}${railOpen ? " has-rail" : ""}${showPanel ? " has-panel" : ""}`}
      style={{ "--panel-w": `${panelWidth}px` }}
    >
      <IconRail
        documents={documents}
        view={view}
        onOpenView={openView}
        onNewChat={handleNewChat}
        onOpenRail={() => setRailOpen(true)}
        onOpenSettings={() => { setRailOpen(false); setSettingsOpen(true); }}
        onExpand={toggleRail}
        user={user}
        systemStatus={systemStatus}
        connection={connection}
      />
      <DocumentRail
        documents={documents}
        scopeId={scopeId}
        onScope={(id) => { setScopeId(id); setRailOpen(false); }}
        onUpload={handleUpload}
        isUploading={isUploading}
        onDelete={handleDelete}
        onSummarize={handleSummarize}
        onNewChat={handleNewChat}
        user={user}
        onSignOut={signOut}
        view={view}
        onOpenView={openView}
        systemStatus={systemStatus}
        connection={connection}
        onRetryConnection={retryConnection}
        onOpenSettings={() => { setRailOpen(false); setSettingsOpen(true); }}
        onClose={() => setRailOpen(false)}
        collapsed={railCollapsed}
        onToggleCollapsed={toggleRail}
        apiBase={API_BASE}
        subjects={subjects}
        subjectId={subjectId}
        onSelectSubject={switchSubject}
        onCreateSubject={() => setSubjectDialog({ mode: "create" })}
        onRenameSubject={(subject) => setSubjectDialog({ mode: "rename", subject })}
        onShowSubjects={() => openView("subjects")}
        onMoveDocument={(doc) => setSubjectDialog({ mode: "move", doc })}
        chats={chats}
        chatId={chatId}
        onOpenChat={openChat}
        onRenameChat={renameChat}
        onDeleteChat={deleteChat}
      />

      <BottomNav
        view={view}
        onOpenView={openView}
        documents={documents}
        railOpen={railOpen}
        onToggleRail={() => {
          setPanel((p) => ({ ...p, open: false }));
          setRailOpen((open) => !open);
        }}
        onOpenSettings={() => { setRailOpen(false); setSettingsOpen(true); }}
      />

      {view === "subjects" ? (
        <SubjectsHome
          subjects={subjects}
          subjectId={subjectId}
          onOpen={switchSubject}
          onCreate={() => setSubjectDialog({ mode: "create" })}
          onRename={(subject) => setSubjectDialog({ mode: "rename", subject })}
          onDelete={handleDeleteSubject}
          onBack={() => openView("chat")}
        />
      ) : view === "coverage" ? (
        <CoverageView key={subjectId} {...studyProps} />
      ) : view === "map" ? (
        <ConceptMapView key={subjectId} {...studyProps} scopeId={scopeId} onScope={setScopeId} />
      ) : (
      <ChatView
        documents={documents}
        messages={messages}
        isAsking={isAsking}
        pendingQuestion={pendingQuestion}
        liveSteps={liveSteps}
        scopeId={scopeId}
        onScope={setScopeId}
        onAsk={(q) => handleAsk(q)}
        onSummarize={handleSummarize}
        onCompare={handleCompare}
        onOpenCitation={openCitation}
        onOpenSteps={openSteps}
        active={active}
        panelOpen={showPanel}
        onTogglePanel={togglePanel}
        onOpenRail={() => setRailOpen(true)}
        onNewChat={handleNewChat}
        subjectName={subjects?.find((s) => s.id === subjectId)?.name}
        chatTitle={chats?.find((c) => c.id === chatId)?.title}
        onUpload={handleUpload}
        isUploading={isUploading}
        onExport={() => exportChat(messages)}
      />
      )}

      {showPanel && (
        <SourcePanel
          message={panelMessage}
          citationIndex={panel.citationIndex}
          tab={panel.tab}
          onTab={(tab) => setPanel((p) => ({ ...p, tab }))}
          onSelectCitation={(citationIndex) => setPanel((p) => ({ ...p, citationIndex }))}
          onClose={() => setPanel((p) => ({ ...p, open: false }))}
          apiBase={API_BASE}
          documents={documents}
          width={panelWidth}
          minWidth={PANEL_MIN}
          onResize={setPanelWidth}
        />
      )}

      <div
        className="backdrop"
        aria-hidden="true"
        onClick={() => {
          setRailOpen(false);
          setPanel((p) => ({ ...p, open: false }));
        }}
      />

      {settingsOpen && (
        <SettingsDialog
          onClose={() => setSettingsOpen(false)}
          systemStatus={systemStatus}
          onRefreshStatus={fetchStatus}
          theme={theme}
          onTheme={setTheme}
          documents={documents}
          onIndexAll={handleIndexAll}
          onResetWorkspace={handleReset}
          subjectCount={subjects?.length || 0}
          installable={installable}
          onInstall={async () => {
            await promptPwaInstall();
            setInstallable(false);
          }}
          apiBase={API_BASE}
        />
      )}

      {subjectDialog && (
        <SubjectDialog
          mode={subjectDialog.mode}
          subject={subjectDialog.subject}
          doc={subjectDialog.doc}
          subjects={subjects || []}
          currentId={subjectId}
          onSubmit={submitSubjectDialog}
          onClose={() => setSubjectDialog(null)}
        />
      )}

      {toast && (
        <div key={toast.id} className={`toast is-${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          {toast.action && (
            <button
              className="toast-action"
              onClick={() => {
                const { onClick } = toast.action;
                setToast(null);
                onClick();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
