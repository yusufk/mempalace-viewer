"""MemPalace Viewer API — serves palace data from ChromaDB."""
import json
import os
import time
from http.server import HTTPServer, BaseHTTPRequestHandler
from socketserver import ThreadingMixIn
from urllib.parse import urlparse, parse_qs

import chromadb

def _default_palace_path():
    """Main palace: PALACE_PATH env, else palace_path from ~/.mempalace/config.json
    (the same file the mempalace CLI and server read), else ~/.mempalace/palace."""
    env = os.environ.get("PALACE_PATH")
    if env:
        return os.path.expanduser(env)
    try:
        with open(os.path.expanduser("~/.mempalace/config.json")) as fh:
            cfg_path = json.load(fh).get("palace_path")
        if cfg_path:
            return os.path.expanduser(cfg_path)
    except (OSError, ValueError):
        pass
    return os.path.expanduser("~/.mempalace/palace")


PALACE_PATH = _default_palace_path()
print(f"[mempalace-viewer] palace: {PALACE_PATH}", flush=True)
PORT = int(os.environ.get("API_PORT", "3001"))
# Loopback only by default: the API serves palace contents without auth.
HOST = os.environ.get("API_HOST", "127.0.0.1")

client = chromadb.PersistentClient(path=PALACE_PATH)
col = client.get_collection("mempalace_drawers")

# Simple cache for structure (expensive to compute with 57K+ drawers)
_structure_cache = {"data": None, "ts": 0}
CACHE_TTL = 300  # 5 minutes


def get_structure():
    """Return wings → rooms → counts (paginated, cached)."""
    now = time.time()
    if _structure_cache["data"] and (now - _structure_cache["ts"]) < CACHE_TTL:
        return _structure_cache["data"]

    tree = {}
    batch_size = 5000
    offset = 0
    while True:
        batch = col.get(include=["metadatas"], limit=batch_size, offset=offset)
        metas = batch["metadatas"]
        if not metas:
            break
        for m in metas:
            w, r = m.get("wing", "unknown"), m.get("room", "unknown")
            tree.setdefault(w, {}).setdefault(r, 0)
            tree[w][r] += 1
        if len(metas) < batch_size:
            break
        offset += batch_size

    _structure_cache["data"] = tree
    _structure_cache["ts"] = now
    return tree


def get_drawers(wing=None, room=None, limit=500, offset=0, content=True):
    """Return drawers, optionally filtered. content=False returns metadata only."""
    where = {}
    if wing and room:
        where = {"$and": [{"wing": wing}, {"room": room}]}
    elif wing:
        where = {"wing": wing}
    elif room:
        where = {"room": room}

    result = col.get(
        where=where if where else None,
        include=["documents", "metadatas"] if content else ["metadatas"],
        limit=limit,
        offset=offset,
    )
    drawers = []
    for i, rid in enumerate(result["ids"]):
        meta = result["metadatas"][i] or {}
        d = {"id": rid, "wing": meta.get("wing", "unknown"), "room": meta.get("room", "unknown")}
        if content:
            d.update(meta)
            d["content"] = result["documents"][i]
        drawers.append(d)
    return drawers


def get_drawer(drawer_id):
    result = col.get(ids=[drawer_id], include=["documents", "metadatas"])
    if not result["ids"]:
        return None
    return {"id": drawer_id, "content": result["documents"][0], **(result["metadatas"][0] or {})}


def search(query, limit=10):
    """Semantic search."""
    result = col.query(query_texts=[query], n_results=limit, include=["documents", "metadatas", "distances"])
    hits = []
    for i, doc in enumerate(result["documents"][0]):
        meta = result["metadatas"][0][i]
        hits.append({
            "id": result["ids"][0][i],
            "content": doc,
            "distance": result["distances"][0][i],
            **meta,
        })
    return hits


def get_tunnels():
    """Return explicit cross-wing tunnel connections from tunnels.json."""
    tunnels_path = os.path.join(os.path.dirname(PALACE_PATH), "tunnels.json")
    try:
        with open(tunnels_path, "r") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def find_similar(drawer_id, limit=8):
    """Find drawers similar to a given drawer, across different rooms."""
    source = col.get(ids=[drawer_id], include=["documents", "metadatas"])
    if not source["documents"]:
        return []
    src_meta = source["metadatas"][0]
    results = col.query(
        query_texts=[source["documents"][0]],
        n_results=limit + 20,
        include=["metadatas", "distances"],
    )
    hits = []
    for i in range(len(results["ids"][0])):
        rid = results["ids"][0][i]
        meta = results["metadatas"][0][i]
        dist = results["distances"][0][i]
        if not meta or rid == drawer_id:
            continue
        if meta.get("wing") == src_meta.get("wing") and meta.get("room") == src_meta.get("room"):
            continue
        hits.append({"id": rid, "wing": meta.get("wing","?"), "room": meta.get("room","?"), "distance": dist})
        if len(hits) >= limit:
            break
    return {"source": {"id": drawer_id, "wing": src_meta["wing"], "room": src_meta["room"]}, "similar": hits}


ALLOWED_ORIGINS = set(
    os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
)
ALLOWED_HOSTS = {f"localhost:{PORT}", f"127.0.0.1:{PORT}"}


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        origin = self.headers.get("Origin")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _host_ok(self):
        # Rejects DNS-rebinding requests whose Host is not loopback.
        if self.headers.get("Host") in ALLOWED_HOSTS:
            return True
        self.send_response(403)
        self.end_headers()
        return False

    def _json(self, data, status=200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self._cors()
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def do_OPTIONS(self):
        if not self._host_ok():
            return
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if not self._host_ok():
            return
        url = urlparse(self.path)
        qs = parse_qs(url.query)

        if url.path == "/api/structure":
            self._json(get_structure())
        elif url.path == "/api/drawers":
            self._json(get_drawers(
                wing=qs.get("wing", [None])[0],
                room=qs.get("room", [None])[0],
                limit=int(qs.get("limit", [50])[0]),
                offset=int(qs.get("offset", [0])[0]),
                content=qs.get("content", ["1"])[0] != "0",
            ))
        elif url.path == "/api/drawer":
            d = get_drawer(qs.get("id", [""])[0])
            self._json(d if d else {"error": "not found"}, 200 if d else 404)
        elif url.path == "/api/search":
            q = qs.get("q", [""])[0]
            if not q:
                self._json({"error": "missing ?q="}, 400)
                return
            self._json(search(q, limit=int(qs.get("limit", [10])[0])))
        elif url.path == "/api/stats":
            self._json({"total": col.count(), "structure": get_structure()})
        elif url.path == "/api/tunnels":
            self._json(get_tunnels())
        elif url.path == "/api/similar":
            did = qs.get("id", [""])[0]
            if not did:
                self._json({"error": "missing ?id="}, 400)
                return
            self._json(find_similar(did, limit=int(qs.get("limit", [8])[0])))
        else:
            self._json({"error": "not found"}, 404)

    def log_message(self, fmt, *args):
        pass  # quiet


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True


if __name__ == "__main__":
    print(f"MemPalace API on http://{HOST}:{PORT} (palace: {PALACE_PATH})")
    ThreadedHTTPServer((HOST, PORT), Handler).serve_forever()
