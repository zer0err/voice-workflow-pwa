"use strict";
/* 语音工作流 PWA 测试版：本地规则引擎（无云端 AI），语音走浏览器 Web Speech API。 */

const KIND_LABEL = { trigger: "触发", condition: "判断", action: "动作", ai: "AI", notify: "通知" };
let seq = 0;
const nid = () => "n" + (++seq) + "_" + Date.now().toString(36);

function detectKind(text) {
  if (/^(每天|每周|每月|每小时|定时|当|如果收到|收到.*时|监控)/.test(text) || /点(抓取|检查|发送|提醒|运行)/.test(text) && /每天|早上|晚上|上午|下午/.test(text)) return "trigger";
  if (/^如果|^假如|^当.+时$/.test(text) || /是否|大于|小于|超过|低于/.test(text) && /^如果/.test(text)) return "condition";
  if (/通知|提醒我|发到|发送到|推送|告诉我/.test(text)) return "notify";
  if (/AI|总结|分析|生成|翻译|分类|提取|润色|改写/i.test(text)) return "ai";
  return "action";
}

function cleanStep(s) {
  return s.replace(/^(然后|接着|再|之后|随后|并且|同时|就|则|那么)+/, "")
          .replace(/^(帮我|请|麻烦)/, "")
          .replace(/[。！!？?]+$/, "").trim();
}

/* 把一句话拆成步骤链；处理 如果…就…否则… 分支 */
function parseGenerate(sentence) {
  const s = sentence.trim();
  const nodes = [], edges = [];
  const add = (label, kind) => {
    const n = { id: nid(), label, kind: kind || detectKind(label) };
    nodes.push(n); return n;
  };
  const link = (a, b, label) => edges.push({ from: a.id, to: b.id, label: label || "" });

  // 先切出 如果…否则… 段
  const condMatch = s.match(/^(.*?)[，,]?如果(.+?)(?:就|则|那么)(.+?)(?:[，,]?否则(.+))?$/);
  let head = s, cond = null, yesPart = null, noPart = null;
  if (condMatch) {
    head = condMatch[1]; cond = "如果" + condMatch[2].trim();
    yesPart = condMatch[3]; noPart = condMatch[4] || null;
  }
  const splitSteps = (part) => part
    .split(/然后|接着|随后|之后|，再|再(?=[\u4e00-\u9fa5])|，|。|；|;/)
    .map(cleanStep).filter(x => x.length >= 2);

  let prev = null;
  for (const step of splitSteps(head)) {
    const n = add(step);
    if (prev) link(prev, n);
    prev = n;
  }
  if (cond) {
    const c = add(cleanStep(cond), "condition");
    if (prev) link(prev, c);
    const yesSteps = splitSteps(yesPart || "");
    let yp = null;
    yesSteps.forEach((step, i) => {
      const n = add(step);
      if (i === 0) link(c, n, "是"); else link(yp, n);
      yp = n;
    });
    if (noPart) {
      const noSteps = splitSteps(noPart);
      let np = null;
      noSteps.forEach((step, i) => {
        const n = add(step);
        if (i === 0) link(c, n, "否"); else link(np, n);
        np = n;
      });
    }
  }
  if (!nodes.length) return null;
  if (nodes[0].kind === "action" && /每天|定时|当|收到|监控/.test(nodes[0].label)) nodes[0].kind = "trigger";
  return { nodes, edges };
}

/* 编辑指令解析，返回操作对象或 null */
function parseEdit(sentence, graph) {
  const s = sentence.trim().replace(/[。！!]+$/, "");
  if (/^(整理一下|整理|自动整理|排版)$/.test(s)) return { op: "tidy" };
  if (/^(撤销|撤回|undo)$/i.test(s)) return { op: "undo" };
  if (/^(重做|redo)$/i.test(s)) return { op: "redo" };
  if (/^(清空|全部删除|重新开始)$/.test(s)) return { op: "clear" };
  if (/导出.*n8n/i.test(s)) return { op: "exportN8n" };
  if (/导出/.test(s)) return { op: "exportJson" };

  let m = s.match(/^把(.+?)(?:改成|改名为|换成|重命名为)(.+)$/);
  if (m) return { op: "rename", target: m[1].trim(), label: cleanStep(m[2]) };

  m = s.match(/^(?:删除|删掉|去掉|移除)(.+)$/);
  if (m) return { op: "delete", target: m[1].trim() };

  m = s.match(/^在(.+?)(?:后面|之后|后)(?:添加|加|增加|插入)(?:一步|一个节点)?(.+)$/);
  if (m) return { op: "insertAfter", target: m[1].trim(), label: cleanStep(m[2]) };

  m = s.match(/^在(.+?)(?:前面|之前|前)(?:添加|加|增加|插入)(?:一步|一个节点)?(.+)$/);
  if (m) return { op: "insertBefore", target: m[1].trim(), label: cleanStep(m[2]) };

  m = s.match(/^(?:添加|加|增加|新增|插入)(?:一步|一个节点|一个步骤)?(.+)$/);
  if (m && graph.nodes.length) return { op: "append", label: cleanStep(m[1]) };

  return null;
}

function findNode(graph, target) {
  if (/最后一步|最后一个|末尾/.test(target)) return graph.nodes[graph.nodes.length - 1];
  if (/第一步|第一个|开头/.test(target)) return graph.nodes[0];
  const t = target.replace(/^(那个|这个|节点|步骤)/, "").trim();
  return graph.nodes.find(n => n.label.includes(t) || t.includes(n.label)) ||
         graph.nodes.find(n => [...t].filter(c => n.label.includes(c)).length >= Math.min(3, t.length));
}

/* 分层布局：按最长路径分层，层内横向排开（手机竖排优先） */
function layout(graph) {
  const depth = {};
  const incoming = {};
  graph.nodes.forEach(n => { depth[n.id] = 0; incoming[n.id] = 0; });
  graph.edges.forEach(e => { if (incoming[e.to] !== undefined) incoming[e.to]++; });
  let queue = graph.nodes.filter(n => incoming[n.id] === 0).map(n => n.id);
  const indeg = { ...incoming };
  while (queue.length) {
    const id = queue.shift();
    graph.edges.filter(e => e.from === id).forEach(e => {
      depth[e.to] = Math.max(depth[e.to], depth[id] + 1);
      if (--indeg[e.to] === 0) queue.push(e.to);
    });
  }
  const layers = {};
  graph.nodes.forEach(n => { (layers[depth[n.id]] = layers[depth[n.id]] || []).push(n); });
  const W = 168, GX = 36, GY = 96;
  Object.entries(layers).forEach(([d, ns]) => {
    ns.forEach((n, i) => {
      n.x = i * (W + GX) - ((ns.length - 1) * (W + GX)) / 2;
      n.y = Number(d) * GY;
    });
  });
  return graph;
}

function toN8n(graph) {
  const typeOf = k => k === "trigger" ? "n8n-nodes-base.scheduleTrigger"
    : k === "condition" ? "n8n-nodes-base.if" : "n8n-nodes-base.noOp";
  const nodes = graph.nodes.map((n, i) => ({
    parameters: n.kind === "trigger" ? { rule: { interval: [{ field: "hours", hoursInterval: 24 }] } }
      : { notes: "TODO: replace with a real node — " + n.label },
    id: n.id, name: n.label.slice(0, 40) || ("Step " + (i + 1)),
    type: typeOf(n.kind), typeVersion: 1,
    position: [240 + (n.x || 0), 200 + (n.y || 0)]
  }));
  const nameOf = id => (nodes.find(n => n.id === id) || {}).name;
  const connections = {};
  graph.edges.forEach(e => {
    const from = nameOf(e.from), to = nameOf(e.to);
    if (!from || !to) return;
    connections[from] = connections[from] || { main: [[]] };
    const src = graph.nodes.find(n => n.id === e.from);
    let idx = 0;
    if (src && src.kind === "condition") idx = e.label === "否" ? 1 : 0;
    while (connections[from].main.length <= idx) connections[from].main.push([]);
    connections[from].main[idx].push({ node: to, type: "main", index: 0 });
  });
  return { name: "Voice Workflow (PWA test)", nodes, connections, settings: {} };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseGenerate, parseEdit, findNode, layout, toN8n, detectKind };
}

/* ---------- UI ---------- */
if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  let graph = { nodes: [], edges: [] };
  let history = [], future = [], selectedId = null, changedIds = new Set();
  let view = { x: 0, y: 0, k: 1 };

  try {
    const saved = JSON.parse(localStorage.getItem("vw-graph") || "null");
    if (saved && saved.nodes) graph = saved;
  } catch (e) { /* ignore */ }

  const status = (msg, err) => { const el = $("status"); el.textContent = msg; el.className = err ? "err" : ""; };

  function snapshot() {
    history.push(JSON.stringify(graph));
    if (history.length > 50) history.shift();
    future = [];
  }
  function persist() { try { localStorage.setItem("vw-graph", JSON.stringify(graph)); } catch (e) {} }

  function render() {
    layout(graph);
    const nodesEl = $("nodes"), svg = $("edges");
    nodesEl.innerHTML = ""; svg.innerHTML = "";
    $("empty").style.display = graph.nodes.length ? "none" : "flex";
    const byId = Object.fromEntries(graph.nodes.map(n => [n.id, n]));
    graph.edges.forEach(e => {
      const a = byId[e.from], b = byId[e.to];
      if (!a || !b) return;
      const x1 = a.x + 84, y1 = a.y + 56, x2 = b.x + 84, y2 = b.y;
      const mid = (y1 + y2) / 2;
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`);
      p.setAttribute("fill", "none"); p.setAttribute("stroke", "#7fa393"); p.setAttribute("stroke-width", "2");
      svg.appendChild(p);
      const tri = document.createElementNS("http://www.w3.org/2000/svg", "path");
      tri.setAttribute("d", `M${x2 - 5},${y2 - 8} L${x2 + 5},${y2 - 8} L${x2},${y2} Z`);
      tri.setAttribute("fill", "#7fa393"); svg.appendChild(tri);
      if (e.label) {
        const t = document.createElementNS("http://www.w3.org/2000/svg", "text");
        t.setAttribute("x", (x1 + x2) / 2 + 6); t.setAttribute("y", mid);
        t.setAttribute("font-size", "12"); t.setAttribute("fill", "#0e5c46");
        t.textContent = e.label; svg.appendChild(t);
      }
    });
    graph.nodes.forEach(n => {
      const d = document.createElement("div");
      d.className = "node " + n.kind + (n.id === selectedId ? " selected" : "") + (changedIds.has(n.id) ? " changed" : "");
      d.style.left = n.x + "px"; d.style.top = n.y + "px";
      d.innerHTML = `<span class="kind">${KIND_LABEL[n.kind] || ""}</span>`;
      d.appendChild(document.createTextNode(n.label));
      d.onclick = ev => { ev.stopPropagation(); selectedId = n.id; render(); status("已选中：" + n.label + "（可说“删除这个”或“在它后面加…”）"); };
      nodesEl.appendChild(d);
    });
    applyView(); persist();
  }

  function applyView() {
    $("world").style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`;
  }
  function fit() {
    if (!graph.nodes.length) { view = { x: innerWidth / 2, y: 40, k: 1 }; applyView(); return; }
    const xs = graph.nodes.map(n => n.x), ys = graph.nodes.map(n => n.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs) + 168;
    const minY = Math.min(...ys), maxY = Math.max(...ys) + 70;
    const stage = $("stage").getBoundingClientRect();
    view.k = Math.min(1.1, stage.width / (maxX - minX + 40), stage.height / (maxY - minY + 40));
    view.x = (stage.width - (maxX - minX) * view.k) / 2 - minX * view.k;
    view.y = Math.max(16, (stage.height - (maxY - minY) * view.k) / 2 - minY * view.k);
    applyView();
  }

  function applyCommand(sentence) {
    const s = sentence.trim();
    if (!s) return;
    changedIds = new Set();
    const edit = graph.nodes.length ? parseEdit(s, graph) : null;
    if (!edit) {
      const g = parseGenerate(s);
      if (!g) { status("没听懂，换个说法试试，例如：每天9点抓新闻，然后总结，再发邮件", true); return; }
      snapshot(); graph = g; selectedId = null;
      changedIds = new Set(g.nodes.map(n => n.id));
      render(); fit();
      status(`已生成 ${g.nodes.length} 个节点。继续说“添加一步…”或“把X改成Y”来修改。`);
      return;
    }
    const need = label => { if (!label) { status("要加的内容没听清", true); return false; } return true; };
    switch (edit.op) {
      case "tidy": render(); fit(); status("已整理布局"); return;
      case "undo": return doUndo();
      case "redo": return doRedo();
      case "clear": snapshot(); graph = { nodes: [], edges: [] }; selectedId = null; render(); fit(); status("已清空"); return;
      case "exportJson": return showExport("工作流 JSON", JSON.stringify(graph, null, 2));
      case "exportN8n": return showExport("n8n JSON（动作节点是占位，导入后替换）", JSON.stringify(toN8n(graph), null, 2));
      case "rename": {
        const n = findNode(graph, edit.target);
        if (!n) return status("没找到要改的节点：" + edit.target, true);
        snapshot(); n.label = edit.label; n.kind = detectKind(edit.label);
        changedIds = new Set([n.id]); render(); status("已改名为：" + edit.label); return;
      }
      case "delete": {
        const n = /这个|它/.test(edit.target) && selectedId
          ? graph.nodes.find(x => x.id === selectedId) : findNode(graph, edit.target);
        if (!n) return status("没找到要删的节点：" + edit.target, true);
        snapshot();
        const preds = graph.edges.filter(e => e.to === n.id).map(e => e.from);
        const succs = graph.edges.filter(e => e.from === n.id);
        graph.edges = graph.edges.filter(e => e.from !== n.id && e.to !== n.id);
        preds.forEach(p => succs.forEach(sc => graph.edges.push({ from: p, to: sc.to, label: sc.label })));
        graph.nodes = graph.nodes.filter(x => x.id !== n.id);
        if (selectedId === n.id) selectedId = null;
        render(); fit(); status("已删除：" + n.label); return;
      }
      case "append": case "insertAfter": case "insertBefore": {
        if (!need(edit.label)) return;
        snapshot();
        const n = { id: nid(), label: edit.label, kind: detectKind(edit.label) };
        graph.nodes.push(n);
        if (edit.op === "append") {
          const tail = selectedId ? graph.nodes.find(x => x.id === selectedId)
            : graph.nodes[graph.nodes.length - 2];
          if (tail) graph.edges.push({ from: tail.id, to: n.id, label: "" });
        } else {
          const t = /它|这个/.test(edit.target) && selectedId
            ? graph.nodes.find(x => x.id === selectedId) : findNode(graph, edit.target);
          if (!t) { graph.nodes.pop(); history.pop(); return status("没找到位置：" + edit.target, true); }
          if (edit.op === "insertAfter") {
            const outs = graph.edges.filter(e => e.from === t.id);
            graph.edges = graph.edges.filter(e => e.from !== t.id);
            graph.edges.push({ from: t.id, to: n.id, label: "" });
            outs.forEach(o => graph.edges.push({ from: n.id, to: o.to, label: o.label }));
          } else {
            const ins = graph.edges.filter(e => e.to === t.id);
            graph.edges = graph.edges.filter(e => e.to !== t.id);
            ins.forEach(o => graph.edges.push({ from: o.from, to: n.id, label: o.label }));
            graph.edges.push({ from: n.id, to: t.id, label: "" });
          }
        }
        changedIds = new Set([n.id]); selectedId = n.id;
        render(); fit(); status("已添加：" + edit.label); return;
      }
    }
  }

  function doUndo() {
    if (!history.length) return status("没有可撤销的了");
    future.push(JSON.stringify(graph));
    graph = JSON.parse(history.pop()); selectedId = null; render(); fit(); status("已撤销");
  }
  function doRedo() {
    if (!future.length) return status("没有可重做的了");
    history.push(JSON.stringify(graph));
    graph = JSON.parse(future.pop()); selectedId = null; render(); fit(); status("已重做");
  }

  function showExport(title, text) {
    $("dlgTitle").textContent = title;
    $("dlgBody").innerHTML = "";
    const ta = document.createElement("textarea"); ta.value = text; ta.readOnly = true;
    const copy = document.createElement("button"); copy.textContent = "复制";
    copy.onclick = async () => { try { await navigator.clipboard.writeText(text); status("已复制到剪贴板"); } catch (e) { ta.select(); } };
    const dl = document.createElement("button"); dl.textContent = "下载";
    dl.style.marginLeft = "8px";
    dl.onclick = () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      a.download = title.includes("n8n") ? "workflow-n8n.json" : "workflow.json";
      a.click(); URL.revokeObjectURL(a.href);
    };
    $("dlgBody").append(ta, copy, dl);
    $("dlg").showModal();
  }

  async function simulate() {
    if (!graph.nodes.length) return status("先生成一个流程图", true);
    const byId = Object.fromEntries(graph.nodes.map(n => [n.id, n]));
    let cur = graph.nodes.find(n => !graph.edges.some(e => e.to === n.id)) || graph.nodes[0];
    const seen = new Set();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      selectedId = cur.id; render();
      status("运行中：" + cur.label);
      await new Promise(r => setTimeout(r, 900));
      const outs = graph.edges.filter(e => e.from === cur.id);
      if (!outs.length) break;
      let next = outs[0];
      if (cur.kind === "condition" && outs.length > 1) {
        const yes = confirm("判断：" + cur.label + "\n\n条件成立吗？（确定=是，取消=否）");
        next = outs.find(o => o.label === (yes ? "是" : "否")) || outs[0];
      }
      cur = byId[next.to];
    }
    status("模拟运行完成");
  }

  /* 输入与语音 */
  const input = $("text");
  const submit = () => { const v = input.value; input.value = ""; applyCommand(v); };
  $("send").onclick = submit;
  input.addEventListener("keydown", e => { if (e.key === "Enter") submit(); });
  document.querySelectorAll(".example").forEach(b => b.onclick = () => applyCommand(b.textContent));

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recog = null, listening = false;
  $("mic").onclick = () => {
    if (!SR) return status("这个浏览器不支持语音识别，请用 Chrome，或打字输入。", true);
    if (listening) { recog.stop(); return; }
    recog = new SR();
    recog.lang = "zh-CN"; recog.interimResults = true; recog.continuous = false;
    recog.onstart = () => { listening = true; $("mic").classList.add("listening"); status("正在听…说完自动执行"); };
    recog.onresult = e => {
      let interim = "", final = "";
      for (const r of e.results) (r.isFinal ? final += r[0].transcript : interim += r[0].transcript);
      input.value = final || interim;
      if (final) { input.value = ""; applyCommand(final); }
    };
    recog.onerror = e => status("语音识别出错：" + e.error + "（检查麦克风权限/网络）", true);
    recog.onend = () => { listening = false; $("mic").classList.remove("listening"); };
    try { recog.start(); } catch (e) { status("语音启动失败：" + e.message, true); }
  };

  $("undo").onclick = doUndo;
  $("redo").onclick = doRedo;
  $("tidy").onclick = () => { render(); fit(); status("已整理布局"); };
  $("clear").onclick = () => applyCommand("清空");
  $("simulate").onclick = simulate;
  $("exportJson").onclick = () => graph.nodes.length ? showExport("工作流 JSON", JSON.stringify(graph, null, 2)) : status("先生成一个流程图", true);
  $("exportN8n").onclick = () => graph.nodes.length ? showExport("n8n JSON（动作节点是占位，导入后替换）", JSON.stringify(toN8n(graph), null, 2)) : status("先生成一个流程图", true);
  $("helpBtn").onclick = () => {
    $("dlgTitle").textContent = "用法";
    $("dlgBody").innerHTML = "生成：每天早上9点抓取新闻，用AI总结，然后发到邮箱<br>" +
      "分支：如果金额大于100就通知我，否则记录到表格<br>" +
      "修改：添加一步发送邮件 / 在总结后面加一步翻译 / 把抓取新闻改成抓取RSS / 删除最后一步<br>" +
      "其他：整理一下 / 撤销 / 清空 / 导出 n8n<br><br>" +
      "点节点可选中，再说“删除这个”。拖动画布移动，双指或按钮缩放。<br>" +
      "测试版用本地规则引擎生成流程图（离线可用）；语音识别走浏览器服务，需要联网。";
    $("dlg").showModal();
  };
  $("dlgClose").onclick = () => $("dlg").close();

  /* 画布拖动/缩放 */
  const stage = $("stage");
  let pointers = new Map(), lastDist = 0;
  stage.addEventListener("pointerdown", e => { pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  stage.addEventListener("pointermove", e => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) { view.x += e.clientX - prev.x; view.y += e.clientY - prev.y; applyView(); }
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastDist) view.k = Math.max(.3, Math.min(2.5, view.k * d / lastDist));
      lastDist = d; applyView();
    }
  });
  const endPointer = e => { pointers.delete(e.pointerId); if (pointers.size < 2) lastDist = 0; };
  stage.addEventListener("pointerup", endPointer);
  stage.addEventListener("pointercancel", endPointer);
  $("zoomIn").onclick = () => { view.k = Math.min(2.5, view.k * 1.2); applyView(); };
  $("zoomOut").onclick = () => { view.k = Math.max(.3, view.k / 1.2); applyView(); };
  $("zoomFit").onclick = fit;

  /* PWA 安装 */
  let installPrompt = null;
  addEventListener("beforeinstallprompt", e => {
    e.preventDefault(); installPrompt = e; $("install").hidden = false;
  });
  $("install").onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    status(outcome === "accepted" ? "已安装到桌面" : "已取消安装");
    installPrompt = null; $("install").hidden = true;
  };
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  render(); fit();
}
