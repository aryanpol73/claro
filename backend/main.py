import os
import sys
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

# Ensure UTF-8 output encoding on Windows console
if sys.platform == "win32":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
os.environ["PYTHONIOENCODING"] = "utf-8"
os.environ["PYTHONUTF8"] = "1"
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

from backend.api import router


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Pre-warm embedding model in background thread to avoid cold-start delays on upload
    try:
        from backend.embeddings import get_embeddings
        await run_in_threadpool(get_embeddings)
        print("[*] Claro: Embedding model ready and warmed up.")
    except Exception as e:
        print(f"[*] Claro: Embedding warmup note: {e}")
    yield


app = FastAPI(
    title="Claro API",
    description="AI-Powered Academic Research Assistant & Cite-or-Refuse RAG Platform",
    version="1.0.0",
    lifespan=lifespan,
)

# Allowed origins for the production frontend and local development.
allowed_origins = [
    "https://claro-academic-rag-system.vercel.app",
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://127.0.0.1:5175",
    "http://localhost:3000",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|0\.0\.0\.0)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)
