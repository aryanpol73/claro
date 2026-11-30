import React, { useState, useEffect } from "react";
import { Header } from "./components/Header";
import { Sidebar } from "./components/Sidebar";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { SynthesisWorkspace } from "./components/SynthesisWorkspace";
import { DocumentReader } from "./components/DocumentReader";
import { LibraryView } from "./components/LibraryView";
import { SetupModal } from "./components/SetupModal";
import { BottomNav } from "./components/BottomNav";
import { InstallPromptModal } from "./components/InstallPromptModal";
import { getApiBase } from "./config";
import { subscribeInstallable, isStandalone } from "./registerServiceWorker";

const API_BASE = getApiBase();

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("claro_theme") || "dark");
  const [activeMode, setActiveMode] = useState(() => {
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search).get("mode");
      if (p && ["qa", "synthesis", "reader", "library"].includes(p)) return p;
    }
    return "qa";
  });
  const [systemStatus, setSystemStatus] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [selectedDocumentId, setSelectedDocumentId] = useState("");
  const [multiSelectedIds, setMultiSelectedIds] = useState([]);

  // Mobile & PWA States
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isInstallable, setIsInstallable] = useState(false);

  // Q&A Chat State
  const [messages, setMessages] = useState([]);
  const [isAsking, setIsAsking] = useState(false);

  // Ingestion State
  const [isUploading, setIsUploading] = useState(false);

  // Synthesis State
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [synthesisResult, setSynthesisResult] = useState(null);

  // Reader State
  const [readerDocId, setReaderDocId] = useState("");
  const [readerPage, setReaderPage] = useState(1);

  // Setup Modal & Toast
  const [isSetupOpen, setIsSetupOpen] = useState(false);
  const [toast, setToast] = useState(null);

  // Subscribe to PWA installation state
  useEffect(() => {
    const unsub = subscribeInstallable((canInstall) => {
      setIsInstallable(canInstall);
    });
    if (isStandalone()) {
      document.body.classList.add("pwa-standalone");
    }
    return () => unsub();
  }, []);

  // Initialize Theme
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("claro_theme", theme);
  }, [theme]);

  function toggleTheme() {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }

  function showToast(message, type = "info") {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  }

  // Load Status & Documents
  async function fetchStatus() {
    try {
      const res = await fetch(`${API_BASE}/health`);
      if (res.ok) {
        const data = await res.json();
        setSystemStatus(data);
      }
    } catch (e) {
      console.warn("Backend not reachable at", API_BASE, e);
    }
  }

  async function fetchDocuments() {
    try {
      const res = await fetch(`${API_BASE}/documents`);
      if (res.ok) {
        const data = await res.json();
        const docs = data.documents || data.files || [];
        setDocuments(docs);
        if (docs.length > 0 && !readerDocId) {
          setReaderDocId(docs[0].document_id);
        }
      }
    } catch (e) {
      console.error("Failed to load documents:", e);
    }
  }

  useEffect(() => {
    let isMounted = true;
    async function init() {
      try {
        const statusRes = await fetch(`${API_BASE}/health`);
        if (statusRes.ok && isMounted) {
          const statusData = await statusRes.json();
          setSystemStatus(statusData);
        }
      } catch (err) {
        console.warn("Backend initialization warning:", err);
      }

      try {
        const docsRes = await fetch(`${API_BASE}/documents`);
        if (docsRes.ok && isMounted) {
          const docsData = await docsRes.json();
          const docs = docsData.documents || docsData.files || [];
          setDocuments(docs);
          if (docs.length > 0) {
            setReaderDocId((prev) => prev || docs[0].document_id);
          }
        }
      } catch (err) {
        console.error("Initial documents load error:", err);
      }
    }
    init();
    return () => { isMounted = false; };
  }, []);

  const selectedDocObj = documents.find((d) => d.document_id === selectedDocumentId);
  const selectedDocumentName = selectedDocObj ? (selectedDocObj.original_filename || selectedDocObj.name) : "";

  // File Upload Handler
  async function handleUploadFile(file) {
    if (!file) return;

    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (![".pdf", ".docx", ".pptx", ".ppt"].includes(ext)) {
      showToast("Only PDF, DOCX, and PPTX documents are supported.", "error");
      return;
    }

    if (file.size > 50 * 1024 * 1024) {
      showToast("File size exceeds 50 MB limit.", "error");
      return;
    }

    setIsUploading(true);
    const formData = new FormData();
    formData.append("file", file);

    const apiBase = getApiBase();
    try {
      const res = await fetch(`${apiBase}/upload`, {
        method: "POST",
        body: formData,
      });

      const data = await res.json().catch(() => null);

      if (res.ok && data?.document_id) {
        if (data.status === "failed") {
          showToast(data.message || "Could not extract readable text from the document.", "error");
        } else if (data.skipped) {
          showToast(`Document already indexed (${data.filename})`, "info");
        } else if (data.needs_indexing) {
          showToast(`"${data.filename}" saved (${data.document?.total_pages || 0} pages). Configure API keys in Setup to index.`, "info");
        } else {
          showToast(`"${data.filename}" indexed successfully (${data.total_pages || 0} pages)!`, "success");
        }
        await fetchDocuments();
        await fetchStatus();
      } else {
        const detail = typeof data?.detail === "string" ? data.detail : null;
        const fallback = res.ok
          ? "The server returned an unexpected upload response."
          : `Upload failed (HTTP ${res.status}).`;
        showToast(detail || fallback, "error");
      }
    } catch (e) {
      console.error("Upload error:", e);
      const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
      const errorMsg = isOffline
        ? "Network offline. Please check your internet connection."
        : "Could not reach the upload server. Please try again.";
      showToast(errorMsg, "error");
    } finally {
      setIsUploading(false);
    }
  }

  // Delete Document Handler
  async function handleDeleteDocument(documentId, filename) {
    if (!window.confirm(`Are you sure you want to delete "${filename}"? All vectors and physical files will be purged.`)) {
      return;
    }

    const apiBase = getApiBase();
    try {
      const res = await fetch(`${apiBase}/documents/${documentId}`, {
        method: "DELETE",
      });

      let data = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }

      if (res.ok) {
        showToast(`Document "${filename}" deleted.`, "info");
        if (selectedDocumentId === documentId) setSelectedDocumentId("");
        setMultiSelectedIds((prev) => prev.filter((id) => id !== documentId));
        await fetchDocuments();
        await fetchStatus();
      } else {
        showToast(data.detail || "Failed to delete document.", "error");
      }
    } catch (e) {
      console.error("Delete error:", e);
      showToast("Cannot connect to backend to delete document.", "error");
    }
  }

  // Ask Question Handler
  async function handleAskQuestion(question) {
    if (!question.trim()) return;

    setIsAsking(true);
    try {
      const res = await fetch(`${API_BASE}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question,
          ...(selectedDocumentId ? { document_id: selectedDocumentId } : {}),
        }),
      });

      const data = await res.json();
      if (res.ok) {
        setMessages((prev) => [
          ...prev,
          {
            question,
            answer: data.answer,
            citations: data.citations || [],
            grounded: data.grounded,
            scopedDocumentName: selectedDocumentName || null,
            timestamp: new Date().toISOString(),
          },
        ]);
      } else {
        const errorMsg = data.detail || "Failed to retrieve answer from Claro.";
        showToast(errorMsg, "error");
        setMessages((prev) => [
          ...prev,
          {
            question,
            answer: `Unable to complete request: ${errorMsg}`,
            citations: [],
            grounded: false,
            isError: true,
            scopedDocumentName: selectedDocumentName || null,
            timestamp: new Date().toISOString(),
          },
        ]);
      }
    } catch (e) {
      console.error("Q&A error:", e);
      const networkMsg = "Network error communicating with Claro backend. Please check that the server is running on port 8000.";
      showToast(networkMsg, "error");
      setMessages((prev) => [
        ...prev,
        {
          question,
          answer: `Network connection error: ${networkMsg}`,
          citations: [],
          grounded: false,
          isError: true,
          scopedDocumentName: selectedDocumentName || null,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsAsking(false);
    }
  }

  // Synthesis Handler
  async function handleRunSynthesis(topic, docIds) {
    setIsSynthesizing(true);
    const apiBase = getApiBase();
    try {
      const res = await fetch(`${apiBase}/synthesize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic,
          document_ids: docIds && docIds.length > 0 ? docIds : null,
        }),
      });

      let data = {};
      try {
        data = await res.json();
      } catch {
        const textErr = await res.text().catch(() => "");
        data = { detail: textErr || `Server returned HTTP ${res.status}` };
      }

      if (res.ok) {
        setSynthesisResult(data);
      } else {
        showToast(data.detail || "Synthesis generation failed.", "error");
      }
    } catch (e) {
      console.error("Synthesis error:", e);
      showToast("Cannot connect to backend to generate synthesis.", "error");
    } finally {
      setIsSynthesizing(false);
    }
  }

  // Document Reader Navigation
  function handleOpenReader(docId, page = 1) {
    setReaderDocId(docId);
    setReaderPage(page || 1);
    setActiveMode("reader");
  }

  function handleScopeToDoc(docId, name) {
    setSelectedDocumentId(docId);
    setActiveMode("qa");
    showToast(`Search scoped to: "${name}"`, "info");
  }

  function toggleMultiSelect(docId) {
    setMultiSelectedIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  }

  return (
    <div className="app-container">
      {/* Toast Notification */}
      {toast && (
        <div
          style={{
            ...styles.toast,
            borderLeftColor:
              toast.type === "error"
                ? "var(--rose)"
                : toast.type === "success"
                ? "var(--emerald)"
                : "var(--primary)",
          }}
          className="animate-fade-in"
        >
          {toast.message}
        </div>
      )}

      {/* Header */}
      <Header
        activeMode={activeMode}
        setActiveMode={(mode) => {
          setActiveMode(mode);
          setIsMobileSidebarOpen(false);
        }}
        systemStatus={systemStatus}
        onOpenSetup={() => setIsSetupOpen(true)}
        documentCount={documents.length}
        theme={theme}
        toggleTheme={toggleTheme}
        onOpenMobileSidebar={() => setIsMobileSidebarOpen((prev) => !prev)}
        onOpenInstall={() => setIsInstallModalOpen(true)}
        isInstallable={isInstallable}
      />

      {/* Main Workspace Layout */}
      <div className="workspace-layout">
        {/* Document Library Sidebar */}
        <Sidebar
          documents={documents}
          selectedDocumentId={selectedDocumentId}
          onSelectDocument={setSelectedDocumentId}
          multiSelectedIds={multiSelectedIds}
          onToggleMultiSelect={toggleMultiSelect}
          onUploadFile={handleUploadFile}
          onDeleteDocument={handleDeleteDocument}
          onOpenReader={handleOpenReader}
          onRefresh={() => {
            fetchDocuments();
            fetchStatus();
            showToast("Library updated", "info");
          }}
          isUploading={isUploading}
          collapsed={activeMode === "library"}
          mobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
        />

        {/* Dynamic Mode Center Canvas */}
        <main style={styles.mainCanvas} className="workspace-canvas">
          {activeMode === "qa" && (
            <ChatWorkspace
              messages={messages}
              onAskQuestion={handleAskQuestion}
              isAsking={isAsking}
              selectedDocumentId={selectedDocumentId}
              selectedDocumentName={selectedDocumentName}
              onClearScope={() => setSelectedDocumentId("")}
              onOpenReader={handleOpenReader}
            />
          )}

          {activeMode === "synthesis" && (
            <SynthesisWorkspace
              documents={documents}
              multiSelectedIds={multiSelectedIds}
              onToggleMultiSelect={toggleMultiSelect}
              onRunSynthesis={handleRunSynthesis}
              isSynthesizing={isSynthesizing}
              synthesisResult={synthesisResult}
            />
          )}

          {activeMode === "reader" && (
            <DocumentReader
              documents={documents}
              activeDocId={readerDocId}
              onSelectDoc={setReaderDocId}
              targetPage={readerPage}
              onScopeToDoc={handleScopeToDoc}
            />
          )}

          {activeMode === "library" && (
            <LibraryView
              documents={documents}
              onSelectDoc={handleOpenReader}
              onScopeToDoc={handleScopeToDoc}
              onDeleteDoc={handleDeleteDocument}
            />
          )}
        </main>
      </div>

      {/* Mobile Glassmorphic Bottom Navigation */}
      <BottomNav
        activeMode={activeMode}
        setActiveMode={(mode) => {
          setActiveMode(mode);
          setIsMobileSidebarOpen(false);
        }}
        documentCount={documents.length}
        onOpenMobileSidebar={() => setIsMobileSidebarOpen((prev) => !prev)}
        isMobileSidebarOpen={isMobileSidebarOpen}
      />

      {/* PWA Install Promotion Modal */}
      <InstallPromptModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
      />

      {/* Credentials Setup Modal */}
      <SetupModal
        isOpen={isSetupOpen}
        onClose={() => setIsSetupOpen(false)}
        systemStatus={systemStatus}
        onRefresh={() => {
          fetchStatus();
          showToast("Credentials re-verified", "info");
        }}
      />
    </div>
  );
}

const styles = {
  mainCanvas: {
    display: "flex",
    flex: 1,
    height: "100%",
    overflow: "hidden",
    position: "relative",
  },
  toast: {
    position: "fixed",
    top: "76px",
    right: "24px",
    zIndex: 999,
    padding: "10px 18px",
    borderRadius: "var(--radius-md)",
    backgroundColor: "var(--bg-elevated)",
    border: "1px solid var(--border-medium)",
    borderLeft: "3px solid var(--primary)",
    color: "var(--text-primary)",
    fontSize: "13px",
    fontWeight: "600",
    boxShadow: "var(--shadow-lg)",
  },
};

export default App;
