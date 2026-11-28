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
    console.error("[AgentCanvasBridge] Failed to send reply:", err);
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
    console.warn("[AgentCanvasBridge] fitGraphToView skipped:", err);
  }
}

function applyOps(ops) {
  const results = [];
  for (const op of ops || []) {
    if (op.op === "fit_view") {
      fitGraphToView();
      results.push({ op: "fit_view", ok: true });
      continue;
    }
    const node = app.graph.getNodeById(Number(op.node_id));
    if (!node) {
      results.push({ op: op.op, node_id: op.node_id, ok: false, error: "node not found" });
      continue;
    }
    if (op.op === "set_mode") {
      node.mode = Number(op.mode);
      results.push({ op: "set_mode", node_id: node.id, mode: node.mode, ok: true });
    } else if (op.op === "set_widget") {
      const widgets = node.widgets || [];
      let w = null;
      if (typeof op.widget === "number") {
        w = widgets[op.widget];
      } else {
        w = widgets.find((x) => x.name === op.widget);
      }
      if (!w) {
        results.push({ op: "set_widget", node_id: node.id, widget: op.widget, ok: false, error: "widget not found" });
        continue;
      }
      w.value = op.value;
      if (typeof w.callback === "function") {
        try {
          w.callback(op.value, app.canvas, node, [0, 0], null);
        } catch (_) {}
      }
      results.push({ op: "set_widget", node_id: node.id, widget: w.name, value: w.value, ok: true });
    } else {
      results.push({ op: op.op, ok: false, error: "unknown op" });
    }
  }
  app.graph.setDirtyCanvas(true, true);
  return results;
}

app.registerExtension({
  name: "ComfyUI.AgentCanvasBridge",
  setup() {
    console.log("[AgentCanvasBridge] Extension active and listening for agent.canvas.cmd");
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
            widgets: (n.widgets || []).map((w) => ({ name: w.name, value: w.value })),
          }));
          await sendReply(request_id, {
            ok: true,
            node_count: nodes.length,
            nodes,
            full_graph: detail.full ? app.graph.serialize() : undefined,
          });
        } else {
          await sendReply(request_id, { ok: false, error: `Unknown cmd: ${cmd}` });
        }
      } catch (err) {
        console.error("[AgentCanvasBridge] Command error:", err);
        await sendReply(request_id, { ok: false, error: String(err?.stack || err) });
      }
    });
  },
});
