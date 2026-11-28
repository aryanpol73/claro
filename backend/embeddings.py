import os
from contextlib import nullcontext
from threading import Lock
from typing import List
from dotenv import load_dotenv

from backend.config import DATA_DIR, EMBEDDING_MODEL, get_google_api_key

load_dotenv()

# Prevent HuggingFace Hub symlink errors and warnings on Windows
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

_fastembed_instance = None
_model_init_lock = Lock()
DEFAULT_LOCAL_MODEL = "BAAI/bge-base-en-v1.5"
RENDER_LOCAL_MODEL = "Xenova/bge-base-en-v1.5-int8"


class FastEmbeddingsWrapper:
    """Lightweight, local ONNX embeddings matching Pinecone 768-dimension schema."""

    def __init__(self, model_name: str = DEFAULT_LOCAL_MODEL):
        from fastembed import TextEmbedding

        self.model_name = model_name
        cache_path = str(DATA_DIR / "fastembed_cache")
        os.makedirs(cache_path, exist_ok=True)
        self._batch_size = 32
        self._inference_lock = nullcontext()
        if os.getenv("RENDER") == "true" and model_name.lower() == DEFAULT_LOCAL_MODEL.lower():
            from fastembed.common.model_description import ModelSource, PoolingType

            # Use the same BGE model and pooling in a smaller int8 ONNX export.
            # Serial inference bounds memory for simultaneous uploads and queries.
            supported_models = TextEmbedding.list_supported_models()
            if not any(model["model"] == RENDER_LOCAL_MODEL for model in supported_models):
                TextEmbedding.add_custom_model(
                    model=RENDER_LOCAL_MODEL,
                    pooling=PoolingType.CLS,
                    normalization=True,
                    sources=ModelSource(hf="Xenova/bge-base-en-v1.5"),
                    dim=768,
                    model_file="onnx/model_quantized.onnx",
                )
            self._batch_size = 1
            self._inference_lock = Lock()
            self.model = TextEmbedding(
                model_name=RENDER_LOCAL_MODEL, cache_dir=cache_path,
                threads=1, enable_cpu_mem_arena=False,
            )
        else:
            self.model = TextEmbedding(model_name=model_name, cache_dir=cache_path)

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []
        with self._inference_lock:
            return [list(map(float, vec)) for vec in self.model.embed(texts, batch_size=self._batch_size)]

    def embed_query(self, text: str) -> List[float]:
        with self._inference_lock:
            results = list(self.model.query_embed(text))
        if not results:
            return [0.0] * 768
        return [float(x) for x in results[0]]


def get_embeddings():
    """
    Returns an embedding generator.
    Prioritizes GoogleGenerativeAIEmbeddings if GOOGLE_API_KEY is configured and model is gemini,
    otherwise uses local FastEmbed BAAI/bge-base-en-v1.5 (768 dimensions, zero rate limits).
    """
    google_key = get_google_api_key()
    if google_key and "gemini" in EMBEDDING_MODEL.lower():
        try:
            from langchain_google_genai import GoogleGenerativeAIEmbeddings

            return GoogleGenerativeAIEmbeddings(
                model=EMBEDDING_MODEL,
                google_api_key=google_key,
                output_dimensionality=768,
            )
        except Exception as e:
            print(f"Notice: Google embeddings fallback to FastEmbed: {e}")

    global _fastembed_instance
    with _model_init_lock:
        if _fastembed_instance is None:
            model_name = EMBEDDING_MODEL if "bge" in EMBEDDING_MODEL.lower() else DEFAULT_LOCAL_MODEL
            _fastembed_instance = FastEmbeddingsWrapper(model_name=model_name)
    return _fastembed_instance
