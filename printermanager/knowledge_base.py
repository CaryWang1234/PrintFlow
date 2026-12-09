"""
Agent Knowledge Base Manager
FRC Team 11019 Xplore
Vector knowledge base for PDF/TXT documents using chromadb + sentence_transformers
"""

import os
import hashlib
import json
import logging
import threading
from pathlib import Path
from typing import List, Optional
from datetime import datetime

logger = logging.getLogger(__name__)

# ==================== Config ====================
KB_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "knowledge_base")
FILES_DIR = os.path.join(KB_DIR, "files")
DB_PATH = os.path.join(KB_DIR, "vector_db")
CHUNK_SIZE = 500
CHUNK_OVERLAP = 50
EMBEDDING_MODEL = "paraphrase-multilingual-MiniLM-L12-v2"
TOP_K = 5
# HuggingFace mirror for China mainland (set env HF_ENDPOINT before loading model)
HF_MIRROR = os.environ.get("HF_ENDPOINT", "https://hf-mirror.com")
os.environ["HF_ENDPOINT"] = HF_MIRROR

# Suppress verbose download logs from httpcore/httpx/huggingface
for _noisy in ("httpcore", "httpx", "huggingface_hub", "sentence_transformers",
               "urllib3", "charset_normalizer", "tqdm"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)
# ================================================

os.makedirs(FILES_DIR, exist_ok=True)
os.makedirs(DB_PATH, exist_ok=True)


class KnowledgeBaseManager:
    def __init__(self):
        self._encoder = None
        self._client = None
        self._collection = None
        self._splitter = None
        self._initialized = False
        self._init_lock = threading.Lock()
        self._db_lock = threading.Lock()       # protects chromadb operations
        self._tasks_lock = threading.Lock()    # protects _indexing_tasks dict
        self._indexing_tasks = {}  # filename -> {"status", "progress", "message"}

    def _ensure_initialized(self):
        """Lazy load models to avoid slow startup. Thread-safe."""
        if self._initialized:
            return True
        with self._init_lock:
            if self._initialized:
                return True
            try:
                from sentence_transformers import SentenceTransformer
                import chromadb
                from langchain_text_splitters import RecursiveCharacterTextSplitter

                logger.info(f"Loading embedding model: {EMBEDDING_MODEL} ...")
                self._encoder = SentenceTransformer(EMBEDDING_MODEL)

                self._client = chromadb.PersistentClient(path=DB_PATH)
                self._collection = self._client.get_or_create_collection(
                    name="kb_collection",
                    metadata={"hnsw:space": "cosine"}
                )

                self._splitter = RecursiveCharacterTextSplitter(
                    chunk_size=CHUNK_SIZE,
                    chunk_overlap=CHUNK_OVERLAP,
                    separators=["\n\n", "\n", "。", "！", "？", "；", "，", ".", "!", "?", ";", ",", " ", ""]
                )

                self._initialized = True
                logger.info(f"Knowledge base initialized. Collection count: {self._collection.count()}")
                return True
            except Exception as e:
                logger.error(f"Failed to initialize knowledge base: {e}")
                return False

    def _read_file(self, file_path: Path) -> Optional[str]:
        """Read file content based on extension."""
        if file_path.suffix.lower() == ".txt":
            try:
                with open(file_path, "r", encoding="utf-8") as f:
                    return f.read()
            except Exception as e:
                logger.error(f"Failed to read txt {file_path.name}: {e}")
                return None
        elif file_path.suffix.lower() == ".pdf":
            try:
                from pypdf import PdfReader
                reader = PdfReader(str(file_path))
                text = "".join(page.extract_text() or "" for page in reader.pages)
                return text
            except Exception as e:
                logger.error(f"Failed to read pdf {file_path.name}: {e}")
                return None
        return None

    def _index_text(self, text: str, source: str) -> int:
        """Split text into chunks and index into vector DB. Returns chunk count."""
        if not text or len(text.strip()) < 10:
            return 0

        text = text.replace("\r\n", "\n").strip()
        chunks = self._splitter.split_text(text)
        if not chunks:
            return 0

        embeddings = self._encoder.encode(chunks, convert_to_numpy=True).tolist()
        ids = [hashlib.md5(f"{source}_{i}_{chunk[:30]}".encode()).hexdigest()[:16]
               for i, chunk in enumerate(chunks)]
        metadatas = [{"source": source, "chunk_idx": i} for i in range(len(chunks))]

        self._collection.add(
            ids=ids,
            documents=chunks,
            embeddings=embeddings,
            metadatas=metadatas
        )
        return len(chunks)

    def _remove_chunks_by_source(self, source: str) -> int:
        """Remove all chunks belonging to a source file. Returns removed count."""
        try:
            results = self._collection.get(
                where={"source": source},
                include=[]
            )
            if results and results["ids"]:
                count = len(results["ids"])
                self._collection.delete(ids=results["ids"])
                return count
        except Exception as e:
            logger.error(f"Failed to remove chunks for {source}: {e}")
        return 0

    def _do_index_file(self, save_path: str, safe_name: str):
        """Background indexing task."""
        try:
            self._indexing_tasks[safe_name] = {"status": "reading", "progress": 10, "message": "Reading file..."}

            text = self._read_file(Path(save_path))
            if text is None or len(text.strip()) < 10:
                self._indexing_tasks[safe_name] = {"status": "error", "progress": -1, "message": "No valid text content"}
                return

            self._indexing_tasks[safe_name] = {"status": "indexing", "progress": 30, "message": "Splitting text..."}

            # Remove old chunks
            with self._db_lock:
                self._remove_chunks_by_source(safe_name)

            self._indexing_tasks[safe_name] = {"status": "indexing", "progress": 50, "message": "Generating embeddings..."}

            text = text.replace("\r\n", "\n").strip()
            chunks = self._splitter.split_text(text)
            if not chunks:
                self._indexing_tasks[safe_name] = {"status": "error", "progress": -1, "message": "No chunks generated"}
                return

            self._indexing_tasks[safe_name] = {"status": "indexing", "progress": 60, "message": f"Encoding {len(chunks)} chunks..."}

            embeddings = self._encoder.encode(chunks, convert_to_numpy=True).tolist()

            self._indexing_tasks[safe_name] = {"status": "indexing", "progress": 85, "message": "Storing vectors..."}

            ids = [hashlib.md5(f"{safe_name}_{i}_{chunk[:30]}".encode()).hexdigest()[:16]
                   for i, chunk in enumerate(chunks)]
            metadatas = [{"source": safe_name, "chunk_idx": i} for i in range(len(chunks))]

            with self._db_lock:
                self._collection.add(
                    ids=ids,
                    documents=chunks,
                    embeddings=embeddings,
                    metadatas=metadatas
                )

            self._indexing_tasks[safe_name] = {
                "status": "done", "progress": 100,
                "message": f"Indexed {len(chunks)} chunks",
                "chunks": len(chunks)
            }
            logger.info(f"Knowledge base: indexed {safe_name} -> {len(chunks)} chunks")

        except Exception as e:
            logger.error(f"Indexing failed for {safe_name}: {e}")
            self._indexing_tasks[safe_name] = {"status": "error", "progress": -1, "message": str(e)}

    # ==================== Public API ====================

    def add_file(self, file_data, filename: str) -> dict:
        """Save uploaded file and start background indexing."""
        if not self._ensure_initialized():
            return {"success": False, "message": "Knowledge base initialization failed"}

        safe_name = os.path.basename(filename)
        ext = Path(safe_name).suffix.lower()
        if ext not in (".txt", ".pdf"):
            return {"success": False, "message": "Only .txt and .pdf files are supported"}

        save_path = os.path.join(FILES_DIR, safe_name)
        file_data.save(save_path)

        # Start background indexing
        self._indexing_tasks[safe_name] = {"status": "indexing", "progress": 5, "message": "Queued..."}
        t = threading.Thread(target=self._do_index_file, args=(save_path, safe_name), daemon=True)
        t.start()

        return {
            "success": True,
            "filename": safe_name,
            "message": f"File saved, indexing in progress..."
        }

    def get_indexing_status(self) -> list:
        """Return status of all indexing tasks (thread-safe snapshot)."""
        with self._tasks_lock:
            snapshot = list(self._indexing_tasks.items())
        return [{"filename": name, **info} for name, info in snapshot]

    def clear_indexing_status(self, filename: str):
        """Remove completed/failed indexing status."""
        self._indexing_tasks.pop(filename, None)

    def remove_file(self, filename: str) -> dict:
        """Remove file and its vectors from knowledge base."""
        if not self._ensure_initialized():
            return {"success": False, "message": "Knowledge base not initialized"}

        safe_name = os.path.basename(filename)
        file_path = os.path.join(FILES_DIR, safe_name)

        with self._db_lock:
            removed_chunks = self._remove_chunks_by_source(safe_name)

        if os.path.exists(file_path):
            os.remove(file_path)

        self._indexing_tasks.pop(safe_name, None)

        logger.info(f"Knowledge base: removed {safe_name} ({removed_chunks} chunks)")
        return {
            "success": True,
            "removed_chunks": removed_chunks,
            "message": f"Removed {safe_name}"
        }

    def list_files(self) -> list:
        """List all indexed files with metadata."""
        files = []
        for fname in os.listdir(FILES_DIR):
            fpath = os.path.join(FILES_DIR, fname)
            if os.path.isfile(fpath):
                stat = os.stat(fpath)
                # Count chunks for this file
                chunk_count = 0
                if self._initialized:
                    try:
                        results = self._collection.get(
                            where={"source": fname},
                            include=[]
                        )
                        chunk_count = len(results["ids"]) if results and results["ids"] else 0
                    except Exception:
                        pass
                files.append({
                    "name": fname,
                    "size_kb": round(stat.st_size / 1024, 1),
                    "ext": Path(fname).suffix.lower(),
                    "modified": datetime.fromtimestamp(stat.st_mtime).isoformat(),
                    "chunks": chunk_count,
                })
        files.sort(key=lambda x: x["name"])
        return files

    def get_status(self) -> dict:
        """Return knowledge base status."""
        if not self._ensure_initialized():
            return {
                "initialized": False,
                "file_count": len(self.list_files()),
                "chunk_count": 0,
                "model": EMBEDDING_MODEL,
            }
        return {
            "initialized": True,
            "file_count": len(self.list_files()),
            "chunk_count": self._collection.count(),
            "model": EMBEDDING_MODEL,
        }

    def query(self, text: str, top_k: int = None) -> dict:
        """Query the knowledge base and return top results."""
        if not self._ensure_initialized():
            return {"success": False, "message": "Knowledge base not initialized", "results": []}

        if not text or not text.strip():
            return {"success": False, "message": "Query text is empty", "results": []}

        total = self._collection.count()
        if total == 0:
            return {"success": True, "query": text, "results": [], "total_chunks": 0,
                    "message": "Knowledge base is empty. Please upload and index files first."}

        k = min(top_k or TOP_K, total, 20)

        try:
            query_embedding = self._encoder.encode([text.strip()], convert_to_numpy=True).tolist()
            results = self._collection.query(
                query_embeddings=query_embedding,
                n_results=k,
                include=["documents", "metadatas", "distances"]
            )

            docs = results["documents"][0] if results.get("documents") else []
            metas = results["metadatas"][0] if results.get("metadatas") else []
            dists = results["distances"][0] if results.get("distances") else []

            formatted = []
            for doc, meta, dist in zip(docs, metas, dists):
                formatted.append({
                    "content": doc,
                    "source": meta.get("source", "unknown"),
                    "distance": round(dist, 4),
                    "similarity": round(1 - dist, 4),
                })

            return {
                "success": True,
                "query": text,
                "results": formatted,
                "total_chunks": total,
            }
        except Exception as e:
            logger.error(f"Query failed: {e}")
            return {"success": False, "message": f"Query error: {e}", "results": []}

    def export_knowledge_base(self) -> dict:
        """Export all documents and metadata as JSON."""
        if not self._ensure_initialized():
            return {"success": False, "message": "Knowledge base not initialized"}

        total = self._collection.count()
        if total == 0:
            return {"success": False, "message": "Knowledge base is empty"}

        try:
            all_data = self._collection.get(include=["documents", "metadatas"])
            export = {
                "exported_at": datetime.now().isoformat(),
                "model": EMBEDDING_MODEL,
                "total_chunks": total,
                "files": {},
            }
            for doc, meta in zip(all_data["documents"], all_data["metadatas"]):
                source = meta.get("source", "unknown")
                if source not in export["files"]:
                    export["files"][source] = []
                export["files"][source].append({
                    "chunk_idx": meta.get("chunk_idx", 0),
                    "content": doc,
                })

            # Sort chunks within each file
            for source in export["files"]:
                export["files"][source].sort(key=lambda x: x["chunk_idx"])

            return {"success": True, "data": export}
        except Exception as e:
            logger.error(f"Export failed: {e}")
            return {"success": False, "message": f"Export error: {e}"}


knowledge_base_manager = KnowledgeBaseManager()
