# AIBridge

**Zero-dependency, live-canvas HTTP bridge for ComfyUI.**  
Let any AI agent (Claude Code, Codex, Antigravity, Gemini CLI, or plain `curl`/Python scripts) inspect, build, edit, screenshot, save, and run workflows directly on your open ComfyUI browser canvas — with **no mouse, no keyboard, no focus stealing, and no MCP server required**.

---

## Why AIBridge Is Better Than an MCP Server

Most ComfyUI MCP servers (and sidebar-panel plugins) add an entire extra layer of machinery between your agent and ComfyUI. For driving a **live ComfyUI canvas** from terminal agents or scripts, a tiny in-process HTTP↔WebSocket bridge beats an MCP server on every axis:

| Dimension | ComfyUI MCP Server | **AIBridge** |
|---|---|---|
| **Agent compatibility** | Must be configured per client (`claude.json`, `config.toml`, `mcp_config.json`, etc.) and breaks across protocol/SDK versions | **Works with every agent & script out of the box** — anything that can run `curl` or HTTP works immediately |
| **Live canvas visibility** | Standard ComfyUI MCPs only hit headless `POST /prompt` — your browser canvas stays blank and you can't see nodes execute | Drives your **actual open browser tab** via `app.loadGraphData` and `app.queuePrompt` — live green node highlights, progress bars, `PreviewImage`, and `Preview3D` |
| **Sidebar / context split** | Sidebar-panel MCPs spawn a separate isolated agent inside ComfyUI that doesn't share context with your terminal agent | Your **existing terminal agent** (that just installed nodes, downloaded models, or debugged logs) directly drives the canvas |
| **Undo & safety** | Headless edits overwrite files or bypass LiteGraph history | Native LiteGraph mutations with **`Ctrl+Z` undo** and a fixed allowlist of safe canvas commands (no arbitrary JS eval) |
| **Context window overhead** | Injects 50–100+ JSON tool schemas into every prompt turn | **Zero prompt token overhead** — 8 self-explanatory REST endpoints |
| **Runtime footprint** | Requires Node.js/Python MCP daemon, extra ports, or clicking "Connect" in a sidebar | **~350 lines total**, zero extra dependencies, rides ComfyUI's existing `/ws` WebSocket on `127.0.0.1:8188` |
| **Desktop / focus impact** | UI-automation fallbacks steal mouse/keyboard or get blocked by focus guards | **100% background** — never touches your pointer, keyboard, or window focus |

> **When you still need MCP:** Only for sandboxed chat-only apps (like Claude Desktop or ChatGPT Desktop) that have no shell/HTTP tool. Even then, a thin MCP shim calling AIBridge's HTTP endpoints is far cleaner than a monolithic MCP.

---

## How It Works

```
Any Agent / CLI / Script
        │  HTTP (127.0.0.1:8188/agent/*)
        ▼
ComfyUI Backend (__init__.py)
        │  PromptServer.instance.send_sync("agent.canvas.cmd", ..., sid=client_id)
        ▼  (ComfyUI's existing /ws WebSocket)
Open ComfyUI Browser Tab (web/agent_bridge.js)
        │  app.loadGraphData / app.queuePrompt / LiteGraph ops / canvas.toDataURL
        │  POST /agent/reply (returns result to awaiting HTTP call)
        ▼
Live Canvas (highlights, progress bars, PreviewImage, Preview3D, Ctrl+Z)
```

---

## Installation

1. Clone into your ComfyUI `custom_nodes/` folder:
   ```bash
   cd /path/to/ComfyUI/custom_nodes
   git clone https://github.com/KewkLW/AIBridge.git ComfyUI-Agent-Canvas-Bridge
   ```
2. If you launch ComfyUI with `--disable-all-custom-nodes --whitelist-custom-nodes ...`, include `ComfyUI-Agent-Canvas-Bridge` in the whitelist.
3. Restart ComfyUI and refresh your browser tab (`F5`) once to load `agent_bridge.js`.

---

## API Reference (v1.1)

All endpoints are served directly by ComfyUI (default `http://127.0.0.1:8188`). Every endpoint accepts an optional `client_id` (query param for `GET`, JSON field for `POST`) to target a specific browser tab when multiple tabs are open.

### 1. Status & connected tabs
```bash
curl -s http://127.0.0.1:8188/agent/status
```
```json
{"ok": true, "bridge_version": "1.1.0", "connected_clients": 1, "client_ids": ["..."], "workflows_dir": "..."}
```

### 2. Inspect the live canvas
```bash
curl -s "http://127.0.0.1:8188/agent/canvas"          # node list, inputs/outputs, widget values
curl -s "http://127.0.0.1:8188/agent/canvas?full=1"   # includes full serialized LiteGraph JSON
```

### 3. Load a workflow onto the live canvas (and optionally run it)
Loads from `user/default/workflows/` by filename, or pass an inline `"workflow": { ... }` object:
```bash
curl -s -X POST http://127.0.0.1:8188/agent/load_workflow \
  -H "Content-Type: application/json" \
  -d '{
    "filename": "Hunyuan3D-2.1 Full Workflow (4090 Optimized).json",
    "fit_view": true,
    "run": true
  }'
```

### 4. Save the live canvas back to `user/default/workflows/`
```bash
curl -s -X POST http://127.0.0.1:8188/agent/save_workflow \
  -H "Content-Type: application/json" \
  -d '{"filename": "my_edited_workflow.json"}'
```

### 5. Build & edit the live graph (`POST /agent/patch`)
Supports atomic multi-step edits with optional `"ref"` aliases so you can create nodes and wire them in a single call:
```bash
curl -s -X POST http://127.0.0.1:8188/agent/patch \
  -H "Content-Type: application/json" \
  -d '{
    "ops": [
      {"op": "add_node", "type": "EmptyLatentImage", "pos": [100, 100], "widgets": {"width": 1024, "height": 1024}, "ref": "lat"},
      {"op": "add_node", "type": "KSampler", "pos": [450, 100], "widgets": {"steps": 20, "seed": 42}, "ref": "sam"},
      {"op": "connect", "from_node": "lat", "from_slot": 0, "to_node": "sam", "to_slot": "latent_image"},
      {"op": "set_widget", "node_id": 37, "widget": "steps", "value": 25},
      {"op": "set_mode", "node_id": 44, "mode": 4},
      {"op": "move_node", "node_id": 37, "pos": [600, 200]},
      {"op": "disconnect", "node_id": 44, "input_slot": 0},
      {"op": "remove_node", "node_id": 99},
      {"op": "fit_view"}
    ]
  }'
```
Supported ops: `add_node`, `remove_node`, `connect`, `disconnect`, `move_node`, `set_widget`, `set_mode` (`0`=active, `2`=mute, `4`=bypass), `clear_canvas`, `fit_view`.

### 6. Run the live canvas
Queues from the browser tab's own `clientId` so live progress and previews render directly on screen:
```bash
curl -s -X POST http://127.0.0.1:8188/agent/run \
  -H "Content-Type: application/json" \
  -d '{"batch_count": 1}'
```

### 7. Read live validation & execution errors
```bash
curl -s http://127.0.0.1:8188/agent/errors
```

### 8. Screenshot the live canvas
```bash
curl -s "http://127.0.0.1:8188/agent/screenshot" -o canvas.png        # raw PNG
curl -s "http://127.0.0.1:8188/agent/screenshot?format=json"          # base64 data URL
```

---

## Security Note

AIBridge shares the same trust boundary as ComfyUI's own `/prompt` API and executes only a fixed allowlist of canvas actions (no arbitrary JavaScript execution). Keep ComfyUI bound to `--listen 127.0.0.1` unless you intentionally expose it on a trusted private network (e.g. Tailscale).

## License

MIT
