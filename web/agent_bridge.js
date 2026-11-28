import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

async function sendReply(request_id, payload) {
  try {
    await fetch("/agent/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id, ...payload }),
    });
  } catch (err) {
    console.error("[AIBridge] Failed to send reply:", err);
  }
}

function fitGraphToView() {
  try {
    const canvas = app.canvas;
    const graph = app.graph;
    if (!canvas || !graph || !graph._nodes || graph._nodes.length === 0) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of graph._nodes) {
      const [x, y] = n.pos || [0, 0];
      const [w, h] = n.size || [200, 100];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
    }
    const pad = 80;
    const bw = Math.max(1, maxX - minX + pad * 2);
    const bh = Math.max(1, maxY - minY + pad * 2);
    const vw = canvas.canvas?.clientWidth || window.innerWidth;
    const vh = canvas.canvas?.clientHeight || window.innerHeight;
    const scale = Math.min(1.0, Math.min(vw / bw, vh / bh));
    canvas.ds.scale = scale;
    canvas.ds.offset[0] = -minX + pad + (vw / scale - bw) / 2;
    canvas.ds.offset[1] = -minY + pad + (vh / scale - bh) / 2;
    canvas.setDirty(true, true);
  } catch (err) {
    console.warn("[AIBridge] fitGraphToView skipped:", err);
  }
}

function resolveNode(idOrRef, refs) {
  if (typeof idOrRef === "string" && refs.has(idOrRef)) {
    return refs.get(idOrRef);
  }
  return app.graph.getNodeById(Number(idOrRef));
}

function resolveSlotIndex(slots, slotRef) {
  if (typeof slotRef === "number") return slotRef;
  if (!Array.isArray(slots)) return -1;
  return slots.findIndex((s) => s.name === slotRef);
}

function setNodeWidget(node, widgetRef, value) {
  const widgets = node.widgets || [];
  const w = typeof widgetRef === "number"
    ? widgets[widgetRef]
    : widgets.find((x) => x.name === widgetRef);
  if (!w) return { ok: false, error: `widget '${widgetRef}' not found` };
  w.value = value;
  if (typeof w.callback === "function") {
    try {
      w.callback(value, app.canvas, node, [0, 0], null);
    } catch (_) {}
  }
  return { ok: true, widget: w.name, value: w.value };
}

function applyOps(ops) {
  const results = [];
  const refs = new Map();
  const LG = window.LiteGraph;

  for (const op of ops || []) {
    try {
      if (op.op === "fit_view") {
        fitGraphToView();
        results.push({ op: "fit_view", ok: true });
      } else if (op.op === "clear_canvas") {
        app.graph.clear();
        results.push({ op: "clear_canvas", ok: true });
      } else if (op.op === "add_node") {
        if (!LG || typeof LG.createNode !== "function") {
          results.push({ op: "add_node", ok: false, error: "LiteGraph.createNode unavailable" });
          continue;
        }
        const node = LG.createNode(op.type);
        if (!node) {
          results.push({ op: "add_node", type: op.type, ok: false, error: `Unknown node type: ${op.type}` });
          continue;
        }
        if (Array.isArray(op.pos) && op.pos.length === 2) {
          node.pos = [Number(op.pos[0]), Number(op.pos[1])];
        }
        if (op.title) node.title = String(op.title);
        app.graph.add(node);
        if (op.widgets && typeof op.widgets === "object") {
          for (const [k, v] of Object.entries(op.widgets)) {
            setNodeWidget(node, k, v);
          }
        }
        if (op.ref) refs.set(String(op.ref), node);
        results.push({ op: "add_node", type: op.type, node_id: node.id, ref: op.ref || null, ok: true });
      } else if (op.op === "remove_node") {
        const node = resolveNode(op.node_id, refs);
        if (!node) {
          results.push({ op: "remove_node", node_id: op.node_id, ok: false, error: "node not found" });
          continue;
        }
        app.graph.remove(node);
        results.push({ op: "remove_node", node_id: node.id, ok: true });
      } else if (op.op === "move_node") {
        const node = resolveNode(op.node_id, refs);
        if (!node) {
          results.push({ op: "move_node", node_id: op.node_id, ok: false, error: "node not found" });
          continue;
        }
        node.pos = [Number(op.pos[0]), Number(op.pos[1])];
        results.push({ op: "move_node", node_id: node.id, pos: [...node.pos], ok: true });
      } else if (op.op === "connect") {
        const fromNode = resolveNode(op.from_node, refs);
        const toNode = resolveNode(op.to_node, refs);
        if (!fromNode || !toNode) {
          results.push({ op: "connect", ok: false, error: "from_node or to_node not found" });
          continue;
        }
        const fromIdx = resolveSlotIndex(fromNode.outputs, op.from_slot ?? 0);
        const toIdx = resolveSlotIndex(toNode.inputs, op.to_slot ?? 0);
        if (fromIdx < 0 || toIdx < 0) {
          results.push({ op: "connect", ok: false, error: `invalid slot (${op.from_slot} -> ${op.to_slot})` });
          continue;
        }
        const link = fromNode.connect(fromIdx, toNode, toIdx);
        results.push({
          op: "connect",
          from_node: fromNode.id,
          from_slot: fromIdx,
          to_node: toNode.id,
          to_slot: toIdx,
          link_id: link ? link.id : null,
          ok: Boolean(link),
        });
      } else if (op.op === "disconnect") {
        const node = resolveNode(op.node_id, refs);
        if (!node) {
          results.push({ op: "disconnect", node_id: op.node_id, ok: false, error: "node not found" });
          continue;
        }
        const idx = resolveSlotIndex(node.inputs, op.input_slot ?? 0);
        if (idx < 0) {
          results.push({ op: "disconnect", node_id: node.id, ok: false, error: `invalid input_slot ${op.input_slot}` });
          continue;
        }
        node.disconnectInput(idx);
        results.push({ op: "disconnect", node_id: node.id, input_slot: idx, ok: true });
      } else if (op.op === "set_mode") {
        const node = resolveNode(op.node_id, refs);
        if (!node) {
          results.push({ op: "set_mode", node_id: op.node_id, ok: false, error: "node not found" });
          continue;
        }
        node.mode = Number(op.mode);
        results.push({ op: "set_mode", node_id: node.id, mode: node.mode, ok: true });
      } else if (op.op === "set_widget") {
        const node = resolveNode(op.node_id, refs);
        if (!node) {
          results.push({ op: "set_widget", node_id: op.node_id, ok: false, error: "node not found" });
          continue;
        }
        const r = setNodeWidget(node, op.widget, op.value);
        results.push({ op: "set_widget", node_id: node.id, ...r });
      } else {
        results.push({ op: op.op, ok: false, error: "unknown op" });
      }
    } catch (err) {
      results.push({ op: op.op, ok: false, error: String(err) });
    }
  }
  app.graph.setDirtyCanvas(true, true);
  return results;
}

function collectErrors() {
  const registered = window.LiteGraph?.registered_node_types || {};
  const missingTypes = [];
  for (const n of app.graph?._nodes || []) {
    if (n.type && !registered[n.type]) {
      missingTypes.push({ node_id: n.id, type: n.type, title: n.title });
    }
  }
  return {
    missing_node_types: missingTypes,
    last_node_errors: app.lastNodeErrors || null,
    last_execution_error: app.lastExecutionError || null,
  };
}

app.registerExtension({
  name: "ComfyUI.AgentCanvasBridge",
  setup() {
    console.log("[AIBridge] Extension v1.1 active and listening for agent.canvas.cmd");
    api.addEventListener("agent.canvas.cmd", async (ev) => {
      const detail = ev.detail || {};
      const { request_id, cmd } = detail;
      try {
        if (cmd === "load_workflow") {
          await app.loadGraphData(detail.workflow, true, true, detail.name || "agent_workflow.json");
          if (detail.fit_view !== false) {
            setTimeout(fitGraphToView, 150);
          }
          let queued = false;
          if (detail.run) {
            await app.queuePrompt(0, 1);
            queued = true;
          }
          await sendReply(request_id, {
            ok: true,
            name: detail.name,
            node_count: app.graph?._nodes?.length || 0,
            queued,
          });
        } else if (cmd === "run") {
          await app.queuePrompt(0, detail.batch_count || 1);
          await sendReply(request_id, { ok: true, queued: true });
        } else if (cmd === "patch") {
          const results = applyOps(detail.ops);
          await sendReply(request_id, { ok: true, results });
        } else if (cmd === "get_canvas") {
          const nodes = (app.graph?._nodes || []).map((n) => ({
            id: n.id,
            type: n.type,
            title: n.title,
            mode: n.mode,
            pos: n.pos ? [n.pos[0], n.pos[1]] : null,
            inputs: (n.inputs || []).map((i) => ({ name: i.name, type: i.type, link: i.link ?? null })),
            outputs: (n.outputs || []).map((o) => ({ name: o.name, type: o.type, links: o.links || [] })),
            widgets: (n.widgets || []).map((w) => ({ name: w.name, value: w.value })),
          }));
          await sendReply(request_id, {
            ok: true,
            node_count: nodes.length,
            nodes,
            full_graph: detail.full ? app.graph.serialize() : undefined,
          });
        } else if (cmd === "get_errors") {
          await sendReply(request_id, { ok: true, ...collectErrors() });
        } else if (cmd === "screenshot") {
          app.canvas?.draw?.(true, true);
          const el = app.canvas?.canvas;
          if (!el) {
            await sendReply(request_id, { ok: false, error: "Canvas element unavailable" });
            return;
          }
          await sendReply(request_id, {
            ok: true,
            width: el.width,
            height: el.height,
            data_url: el.toDataURL("image/png"),
          });
        } else {
          await sendReply(request_id, { ok: false, error: `Unknown cmd: ${cmd}` });
        }
      } catch (err) {
        console.error("[AIBridge] Command error:", err);
        await sendReply(request_id, { ok: false, error: String(err?.stack || err) });
      }
    });
  },
});
