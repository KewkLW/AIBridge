"""AIBridge (ComfyUI-Agent-Canvas-Bridge): drive the live ComfyUI browser canvas over local HTTP."""

from __future__ import annotations

import asyncio
import base64
import json
import uuid
from pathlib import Path
from typing import Any

from aiohttp import web
from server import PromptServer

WEB_DIRECTORY = "./web"
NODE_CLASS_MAPPINGS: dict[str, Any] = {}
NODE_DISPLAY_NAME_MAPPINGS: dict[str, str] = {}

_BRIDGE_VERSION = "1.1.0"
_PENDING: dict[str, asyncio.Future] = {}
_WORKFLOWS_DIR = Path(__file__).resolve().parents[2] / "user" / "default" / "workflows"


async def _dispatch_to_canvas(
    cmd: str,
    payload: dict[str, Any],
    timeout: float = 15.0,
    client_id: str | None = None,
) -> dict[str, Any]:
    sockets = getattr(PromptServer.instance, "sockets", {})
    if not sockets:
        return {
            "ok": False,
            "error": "No ComfyUI browser tab is connected to /ws. Open or refresh http://127.0.0.1:8188 first.",
        }

    if client_id and client_id not in sockets:
        return {
            "ok": False,
            "error": f"Unknown client_id '{client_id}'. Connected clients: {list(sockets.keys())}",
        }

    req_id = uuid.uuid4().hex
    loop = asyncio.get_running_loop()
    fut: asyncio.Future = loop.create_future()
    _PENDING[req_id] = fut

    msg = {"request_id": req_id, "cmd": cmd, **payload}
    PromptServer.instance.send_sync("agent.canvas.cmd", msg, sid=client_id)

    try:
        return await asyncio.wait_for(fut, timeout=timeout)
    except asyncio.TimeoutError:
        return {
            "ok": False,
            "error": (
                f"Timed out after {timeout}s waiting for browser canvas reply. "
                "If ComfyUI was just restarted, refresh the browser tab (F5) once to load agent_bridge.js."
            ),
        }
    finally:
        _PENDING.pop(req_id, None)


def _resolve_workflow_path(filename: str) -> Path:
    p = Path(filename)
    if p.is_absolute() and p.is_file():
        return p
    candidate = _WORKFLOWS_DIR / filename
    if candidate.is_file():
        return candidate
    if not filename.endswith(".json"):
        candidate_json = _WORKFLOWS_DIR / f"{filename}.json"
        if candidate_json.is_file():
            return candidate_json
    raise FileNotFoundError(f"Workflow not found: {filename} (searched {_WORKFLOWS_DIR})")


@PromptServer.instance.routes.get("/agent/status")
async def agent_status(_request: web.Request) -> web.Response:
    sockets = getattr(PromptServer.instance, "sockets", {})
    return web.json_response({
        "ok": True,
        "bridge_version": _BRIDGE_VERSION,
        "connected_clients": len(sockets),
        "client_ids": list(sockets.keys()),
        "workflows_dir": str(_WORKFLOWS_DIR),
    })


@PromptServer.instance.routes.post("/agent/reply")
async def agent_reply(request: web.Request) -> web.Response:
    data = await request.json()
    req_id = data.get("request_id")
    fut = _PENDING.get(req_id)
    if fut is not None and not fut.done():
        fut.set_result(data)
    return web.json_response({"ok": True})


@PromptServer.instance.routes.post("/agent/load_workflow")
async def agent_load_workflow(request: web.Request) -> web.Response:
    body = await request.json()
    fit_view = bool(body.get("fit_view", True))
    auto_run = bool(body.get("run", False))
    timeout = float(body.get("timeout", 15.0))
    client_id = body.get("client_id")

    if "workflow" in body:
        workflow = body["workflow"]
        if isinstance(workflow, str):
            workflow = json.loads(workflow)
        name = body.get("name", "agent_workflow.json")
    elif "filename" in body:
        try:
            wf_path = _resolve_workflow_path(body["filename"])
        except FileNotFoundError as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=404)
        workflow = json.loads(wf_path.read_text(encoding="utf-8-sig"))
        name = wf_path.name
    else:
        return web.json_response(
            {"ok": False, "error": "Provide either 'filename' or 'workflow' in JSON body."},
            status=400,
        )

    res = await _dispatch_to_canvas(
        "load_workflow",
        {"workflow": workflow, "name": name, "fit_view": fit_view, "run": auto_run},
        timeout=timeout,
        client_id=client_id,
    )
    return web.json_response(res, status=200 if res.get("ok") else 504)


@PromptServer.instance.routes.post("/agent/save_workflow")
async def agent_save_workflow(request: web.Request) -> web.Response:
    body = await request.json()
    filename = str(body.get("filename", "")).strip()
    if not filename:
        return web.json_response({"ok": False, "error": "Provide 'filename' in JSON body."}, status=400)
    if not filename.endswith(".json"):
        filename += ".json"
    safe_name = Path(filename).name
    out_path = _WORKFLOWS_DIR / safe_name

    timeout = float(body.get("timeout", 15.0))
    client_id = body.get("client_id")
    res = await _dispatch_to_canvas("get_canvas", {"full": True}, timeout=timeout, client_id=client_id)
    if not res.get("ok") or "full_graph" not in res:
        return web.json_response(res, status=504)

    _WORKFLOWS_DIR.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(res["full_graph"], indent=2), encoding="utf-8")
    return web.json_response({
        "ok": True,
        "filename": safe_name,
        "path": str(out_path),
        "node_count": res.get("node_count", 0),
    })


@PromptServer.instance.routes.post("/agent/run")
async def agent_run(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        body = {}
    batch_count = int(body.get("batch_count", 1))
    timeout = float(body.get("timeout", 15.0))
    client_id = body.get("client_id")
    res = await _dispatch_to_canvas("run", {"batch_count": batch_count}, timeout=timeout, client_id=client_id)
    return web.json_response(res, status=200 if res.get("ok") else 504)


@PromptServer.instance.routes.post("/agent/patch")
async def agent_patch(request: web.Request) -> web.Response:
    body = await request.json()
    ops = body.get("ops", [])
    timeout = float(body.get("timeout", 15.0))
    client_id = body.get("client_id")
    res = await _dispatch_to_canvas("patch", {"ops": ops}, timeout=timeout, client_id=client_id)
    return web.json_response(res, status=200 if res.get("ok") else 504)


@PromptServer.instance.routes.get("/agent/canvas")
async def agent_get_canvas(request: web.Request) -> web.Response:
    full = request.query.get("full", "0") in ("1", "true", "yes")
    timeout = float(request.query.get("timeout", 10.0))
    client_id = request.query.get("client_id")
    res = await _dispatch_to_canvas("get_canvas", {"full": full}, timeout=timeout, client_id=client_id)
    return web.json_response(res, status=200 if res.get("ok") else 504)


@PromptServer.instance.routes.get("/agent/errors")
async def agent_get_errors(request: web.Request) -> web.Response:
    timeout = float(request.query.get("timeout", 10.0))
    client_id = request.query.get("client_id")
    res = await _dispatch_to_canvas("get_errors", {}, timeout=timeout, client_id=client_id)
    return web.json_response(res, status=200 if res.get("ok") else 504)


@PromptServer.instance.routes.get("/agent/screenshot")
async def agent_screenshot(request: web.Request) -> web.Response:
    fmt = request.query.get("format", "png").lower()
    timeout = float(request.query.get("timeout", 15.0))
    client_id = request.query.get("client_id")
    res = await _dispatch_to_canvas("screenshot", {}, timeout=timeout, client_id=client_id)
    if not res.get("ok"):
        return web.json_response(res, status=504)
    data_url = res.get("data_url", "")
    if fmt == "json":
        return web.json_response({
            "ok": True,
            "width": res.get("width"),
            "height": res.get("height"),
            "data_url": data_url,
        })
    if "," in data_url:
        raw = base64.b64decode(data_url.split(",", 1)[1])
        return web.Response(body=raw, content_type="image/png")
    return web.json_response({"ok": False, "error": "Empty canvas screenshot"}, status=500)


print(
    f"[AIBridge] v{_BRIDGE_VERSION} routes registered "
    "(/agent/status, /agent/canvas, /agent/errors, /agent/screenshot, "
    "/agent/load_workflow, /agent/save_workflow, /agent/patch, /agent/run)"
)
