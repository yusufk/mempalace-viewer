# MemPalace Viewer

A 3D blueprint-style viewer for [MemPalace](https://github.com/milla-jovovich/mempalace) — the AI memory system that mines projects and conversations into a searchable palace.

![MemPalace Viewer](https://raw.githubusercontent.com/yusufk/mempalace-viewer/main/screenshot.png?v=3)

## Features

- **Two views** — toggle between the **Palace** (architectural blueprint) and the **Brain** (neural mass)
- **3D mansion layout** — wings, rooms, hallways, and curved staircases rendered as wireframe blueprints
- **Multi-floor** — every 3 wings get their own floor, connected by staircases
- **Interactive drawers** — click any memory cube (or neuron) to read its content in a side panel
- **Semantic search** — search memories and see results listed in the sidebar + highlighted in 3D
- **Visibility toggles** — show/hide wings and rooms with checkboxes
- **Blueprint aesthetic** — dark background, cyan wireframes, fog, grid floor

## Brain view

An alternative visualisation that renders the palace as a glowing neural mass inside a human-brain silhouette:

- **Wireframe shell** — the brain outline, baked from a GLB model into triangle edges
- **Neurons** — each memory (drawer) is a luminous node, distributed volumetrically and grouped by wing
- **Synapses** — a persistent fibre web connects nearby neurons (k-nearest neighbours)
- **Click to connect** — clicking a neuron lights up that memory and arcs glowing synapses to its most semantically similar memories, with travelling sparks
- **Quiet when idle** — the canvas renders on demand, so it only uses the GPU while you interact or an animation is playing

### Regenerating the brain geometry

The brain shell and wireframe are baked from a brain-shaped GLB model into coordinate-only JSON files (`public/brain-shell.json`, `public/brain-wire.json`). Only these coordinate files are committed; the source GLB is never redistributed.

```bash
node scripts/bake-brain.mjs /path/to/human-brain.glb
```

Any GLB with a brain-shaped mesh works. The output is normalised to a fixed scale, so the app does not depend on the original model's units.

**Model provenance**: the geometry shipped in this repo was baked from a low-poly human brain GLB model. The mesh itself is not included; only derived vertex and edge coordinates are stored. Replace with your own model via the bake script above if you prefer.

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌──────────────────┐
│  React +    │────▶│  API Server  │────▶│  ChromaDB Palace │
│  Three.js   │     │  (Python)    │     │  (~/.mempalace/) │
│  Frontend   │◀────│  port 3001   │◀────│                  │
└─────────────┘     └──────────────┘     └──────────────────┘
```

- **Frontend**: React + [@react-three/fiber](https://github.com/pmndrs/react-three-fiber) + [@react-three/drei](https://github.com/pmndrs/drei)
- **API**: Simple Python HTTP server that reads from the ChromaDB palace
- **Data**: MemPalace ChromaDB database (created by `mempalace mine`)

## Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Python](https://python.org/) 3.10+ with `mempalace` installed (`pip install mempalace`)
- A mined MemPalace at `~/.mempalace/palace/`

## Quick Start

```bash
# Install dependencies
npm install

# Start the API server (reads from ~/.mempalace/palace)
python api/server.py &

# Start the dev server
npm run dev
```

Open http://localhost:5173

## Configuration

The API server reads the main palace by default: `palace_path` from `~/.mempalace/config.json`, falling back to `~/.mempalace/palace`. Override with environment variables:

```bash
PALACE_PATH=/path/to/palace API_PORT=3001 python api/server.py
```

## API Endpoints

| Endpoint | Description |
|---|---|
| `GET /api/stats` | Total drawer count + wing/room structure |
| `GET /api/structure` | Wing → room → count tree |
| `GET /api/drawers?wing=&room=&limit=` | List drawers, optionally filtered |
| `GET /api/search?q=&limit=` | Semantic search across all memories |
| `GET /api/similar?id=&limit=` | Nearest semantic neighbours of a drawer (used for synapses) |
| `GET /api/tunnels` | Cross-wing tunnel links |

## License

MIT
