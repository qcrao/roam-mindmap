// src/model.js
var PULL_PATTERN = "[:block/uid :block/string :node/title :block/order :block/open {:block/children ...}]";
var api = () => window.roamAlphaAPI;
function normalize(raw) {
  if (!raw) return null;
  const kids = (raw[":block/children"] || []).slice().sort((a, b) => (a[":block/order"] ?? 0) - (b[":block/order"] ?? 0)).map(normalize);
  const isPage = raw[":node/title"] != null;
  return {
    uid: raw[":block/uid"],
    text: isPage ? raw[":node/title"] : raw[":block/string"] ?? "",
    isPage,
    // Roam 里块默认展开；只有显式 false 才算折叠
    open: raw[":block/open"] !== false,
    children: kids
  };
}
function loadTree(rootUid) {
  const raw = api().pull(PULL_PATTERN, [":block/uid", rootUid]);
  return normalize(raw);
}
function indexTree(root) {
  const map = /* @__PURE__ */ new Map();
  const walk2 = (node, parent, index, depth) => {
    map.set(node.uid, { node, parent, index, depth });
    node.children.forEach((c, i) => walk2(c, node, i, depth + 1));
  };
  if (root) walk2(root, null, 0, 0);
  return map;
}
function isDescendant(index, ancestorUid, uid) {
  let cur = index.get(uid);
  while (cur && cur.parent) {
    if (cur.parent.uid === ancestorUid) return true;
    cur = index.get(cur.parent.uid);
  }
  return false;
}
function countSubtree(node) {
  return 1 + node.children.reduce((s, c) => s + countSubtree(c), 0);
}
async function createBlock(parentUid, order, string = "") {
  const uid = api().util.generateUID();
  await api().data.block.create({
    location: { "parent-uid": parentUid, order },
    block: { uid, string }
  });
  return uid;
}
function moveBlock(uid, parentUid, order) {
  return api().data.block.move({
    location: { "parent-uid": parentUid, order },
    block: { uid }
  });
}
function reorderChildren(parentUid, uids) {
  return api().data.block.reorderBlocks({ location: { "parent-uid": parentUid }, blocks: uids });
}
function deleteBlock(uid) {
  return api().data.block.delete({ block: { uid } });
}
function setOpen(uid, open) {
  return api().data.block.update({ block: { uid, open } });
}
function planDrop(index, dragUid, targetUid, where) {
  if (dragUid === targetUid) return null;
  if (isDescendant(index, dragUid, targetUid)) return null;
  const drag = index.get(dragUid);
  const target = index.get(targetUid);
  if (!drag || !target || !drag.parent) return null;
  if (where === "child") {
    if (drag.parent.uid === targetUid) return null;
    return { kind: "move", parentUid: targetUid, order: "last" };
  }
  if (!target.parent) return null;
  const parent = target.parent;
  const siblings = parent.children.map((c) => c.uid);
  if (drag.parent.uid === parent.uid) {
    const rest = siblings.filter((u) => u !== dragUid);
    const ti2 = rest.indexOf(targetUid);
    rest.splice(where === "before" ? ti2 : ti2 + 1, 0, dragUid);
    if (rest.join() === siblings.join()) return null;
    return { kind: "reorder", parentUid: parent.uid, uids: rest };
  }
  const ti = siblings.indexOf(targetUid);
  return { kind: "move", parentUid: parent.uid, order: where === "before" ? ti : ti + 1 };
}
function planShift(index, uid, delta) {
  const e = index.get(uid);
  if (!e || !e.parent) return null;
  const uids = e.parent.children.map((c) => c.uid);
  const to = e.index + delta;
  if (to < 0 || to >= uids.length) return null;
  uids.splice(e.index, 1);
  uids.splice(to, 0, uid);
  return { parentUid: e.parent.uid, uids };
}
function ancestors(uid) {
  const out = [];
  let cur = uid;
  for (let guard = 0; guard < 100; guard++) {
    const raw = api().pull("[{:block/_children [:block/uid :block/string :node/title]}]", [":block/uid", cur]);
    const p = raw?.[":block/_children"]?.[0];
    if (!p) break;
    const isPage = p[":node/title"] != null;
    out.unshift({ uid: p[":block/uid"], text: isPage ? p[":node/title"] : p[":block/string"] ?? "", isPage });
    if (isPage) break;
    cur = p[":block/uid"];
  }
  return out;
}
function updateString(uid, string) {
  return api().data.block.update({ block: { uid, string } });
}
function childUids(uid) {
  const raw = api().pull("[{:block/children [:block/uid :block/order]}]", [":block/uid", uid]);
  return (raw?.[":block/children"] || []).slice().sort((a, b) => a[":block/order"] - b[":block/order"]).map((c) => c[":block/uid"]);
}

// src/layout.js
var GAP = {
  rootH: 64,
  // 根 → 一级的水平距离
  h: 36,
  // 其余层级的水平距离
  v1: 22,
  // 一级分支之间的垂直间距
  v: 10
  // 其余兄弟之间的垂直间距
};
var visibleChildren = (node) => node.open ? node.children : [];
function assignSides(root, heightOf, prev = /* @__PURE__ */ new Map()) {
  const sides = /* @__PURE__ */ new Map();
  const kids = root.children;
  const known = kids.filter((c) => prev.has(c.uid));
  if (known.length === 0) {
    const total = kids.reduce((s, c) => s + heightOf(c), 0);
    let acc = 0;
    for (const c of kids) {
      const h = heightOf(c);
      sides.set(c.uid, acc + h / 2 <= total / 2 || acc === 0 ? 1 : -1);
      acc += h;
    }
    return sides;
  }
  let right = 0;
  let left = 0;
  for (const c of known) {
    const s = prev.get(c.uid);
    sides.set(c.uid, s);
    if (s > 0) right += heightOf(c);
    else left += heightOf(c);
  }
  for (const c of kids) {
    if (sides.has(c.uid)) continue;
    const s = right <= left ? 1 : -1;
    sides.set(c.uid, s);
    if (s > 0) right += heightOf(c);
    else left += heightOf(c);
  }
  return sides;
}
function layout(root, sizeOf, prevSides, gapOverride) {
  const GAP_ = { ...GAP, ...gapOverride || {} };
  if (!root.open) {
    const rs2 = sizeOf(root.uid);
    const positions2 = /* @__PURE__ */ new Map([[root.uid, { x: -rs2.w / 2, y: -rs2.h / 2, w: rs2.w, h: rs2.h, side: 0, depth: 0, branch: -1, parentUid: null }]]);
    return { positions: positions2, sides: new Map(prevSides) };
  }
  const heights = /* @__PURE__ */ new Map();
  const subtreeHeight = (node, depth) => {
    const { h } = sizeOf(node.uid);
    const kids = visibleChildren(node);
    let total = h;
    if (kids.length) {
      const gap = depth === 0 ? GAP_.v1 : GAP_.v;
      const sum = kids.reduce((s, c) => s + subtreeHeight(c, depth + 1), 0) + gap * (kids.length - 1);
      total = Math.max(h, sum);
    }
    heights.set(node.uid, total);
    return total;
  };
  subtreeHeight(root, 0);
  const sides = assignSides(root, (c) => heights.get(c.uid), prevSides);
  const positions = /* @__PURE__ */ new Map();
  const place = (node, anchorX, centerY, side, depth, branch, parentUid) => {
    const { w, h } = sizeOf(node.uid);
    const x = side > 0 ? anchorX : anchorX - w;
    positions.set(node.uid, { x, y: centerY - h / 2, w, h, side, depth, branch, parentUid });
    const kids = visibleChildren(node);
    if (!kids.length) return;
    const childX = side > 0 ? x + w + GAP_.h : x - GAP_.h;
    stack(kids, childX, centerY, side, depth + 1, branch, node.uid, GAP_.v);
  };
  const stack = (kids, anchorX, centerY, side, depth, branchOf, parentUid, gap) => {
    const total = kids.reduce((s, c) => s + heights.get(c.uid), 0) + gap * (kids.length - 1);
    let y = centerY - total / 2;
    kids.forEach((c, i) => {
      const ch = heights.get(c.uid);
      const branch = typeof branchOf === "function" ? branchOf(c, i) : branchOf;
      place(c, anchorX, y + ch / 2, side, depth, branch, parentUid);
      y += ch + gap;
    });
  };
  const rs = sizeOf(root.uid);
  positions.set(root.uid, { x: -rs.w / 2, y: -rs.h / 2, w: rs.w, h: rs.h, side: 0, depth: 0, branch: -1, parentUid: null });
  const branchIndex = new Map(root.children.map((c, i) => [c.uid, i]));
  const right = root.children.filter((c) => sides.get(c.uid) > 0);
  const left = root.children.filter((c) => sides.get(c.uid) < 0);
  stack(right, rs.w / 2 + GAP_.rootH, 0, 1, 1, (c) => branchIndex.get(c.uid), root.uid, GAP_.v1);
  stack(left, -rs.w / 2 - GAP_.rootH, 0, -1, 1, (c) => branchIndex.get(c.uid), root.uid, GAP_.v1);
  return { positions, sides };
}
function edgePath(p, c, opt = {}) {
  const { kind = "curve", width = 2, bottom = (d) => d > 1 } = opt;
  const side = c.side;
  const anchorY = (n) => n.depth > 0 && bottom(n.depth) ? n.y + n.h - 1 : n.y + n.h / 2;
  let x1;
  if (p.depth === 0) {
    const inset = kind === "taper" ? Math.min(18, p.w / 4) : 0;
    x1 = p.x + p.w / 2 + side * (p.w / 2 - inset);
  } else {
    x1 = side > 0 ? p.x + p.w : p.x;
  }
  const y1 = anchorY(p);
  const x2 = side > 0 ? c.x : c.x + c.w;
  const y2 = anchorY(c);
  const mx = (x1 + x2) / 2;
  const f = (n) => Math.round(n * 10) / 10;
  if (kind === "taper") {
    const w0 = width / 2;
    const w1 = 0.9;
    return {
      filled: true,
      d: `M${f(x1)},${f(y1 - w0)} C${f(mx)},${f(y1 - w0)} ${f(mx)},${f(y2 - w1)} ${f(x2)},${f(y2 - w1)} L${f(x2)},${f(y2 + w1)} C${f(mx)},${f(y2 + w1)} ${f(mx)},${f(y1 + w0)} ${f(x1)},${f(y1 + w0)} Z`
    };
  }
  if (kind === "elbow") {
    const tx = p.depth === 0 ? mx : x1 + side * 14;
    const dy = y2 - y1;
    const r = Math.min(8, Math.abs(dy) / 2, Math.abs(x2 - tx));
    if (Math.abs(dy) < 1) return { filled: false, d: `M${f(x1)},${f(y1)} H${f(x2)}` };
    const sy = Math.sign(dy);
    return {
      filled: false,
      d: `M${f(x1)},${f(y1)} H${f(tx)} V${f(y2 - sy * r)} Q${f(tx)},${f(y2)} ${f(tx + side * r)},${f(y2)} H${f(x2)}`
    };
  }
  if (kind === "straight") {
    return { filled: false, d: `M${f(x1)},${f(y1)} L${f(x2)},${f(y2)}` };
  }
  return { filled: false, d: `M${f(x1)},${f(y1)} C${f(mx)},${f(y1)} ${f(mx)},${f(y2)} ${f(x2)},${f(y2)}` };
}
function refPath(a, b, clear = null) {
  if (clear) return refPathOuter(a, b, clear);
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const pa = borderPoint(a, ca, cb, 4);
  const pb = borderPoint(b, cb, ca, 6);
  const dx = pb.x - pa.x, dy = pb.y - pa.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const bulge = Math.min(90, len * 0.28);
  const c1 = { x: pa.x + dx * 0.25 + nx * bulge, y: pa.y + dy * 0.25 + ny * bulge };
  const c2 = { x: pa.x + dx * 0.75 + nx * bulge, y: pa.y + dy * 0.75 + ny * bulge };
  const f = (n) => Math.round(n * 10) / 10;
  const tx = pb.x - c2.x, ty = pb.y - c2.y;
  const tl = Math.hypot(tx, ty) || 1;
  const ux = tx / tl, uy = ty / tl;
  const size = 9;
  const bx = pb.x - ux * size, by = pb.y - uy * size;
  const arrow = `M${f(pb.x)},${f(pb.y)} L${f(bx - uy * size * 0.5)},${f(by + ux * size * 0.5)} L${f(bx + uy * size * 0.5)},${f(by - ux * size * 0.5)} Z`;
  return { d: `M${f(pa.x)},${f(pa.y)} C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(bx)},${f(by)}`, arrow };
}
function borderPoint(r, c, toward, gap) {
  const dx = toward.x - c.x, dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const sx = dx ? (r.w / 2 + gap) / Math.abs(dx) : Infinity;
  const sy = dy ? (r.h / 2 + gap) / Math.abs(dy) : Infinity;
  const k = Math.min(sx, sy);
  return { x: c.x + dx * k, y: c.y + dy * k };
}
function refPathOuter(a, b, { side, x }) {
  const f = (n) => Math.round(n * 10) / 10;
  const ax = side > 0 ? a.x + a.w + 4 : a.x - 4;
  const bx = side > 0 ? b.x + b.w + 6 : b.x - 6;
  const ay = a.y + a.h / 2, by = b.y + b.h / 2;
  const size = 9;
  const tipX = bx, baseX = bx + side * size;
  const arrow = `M${f(tipX)},${f(by)} L${f(baseX)},${f(by - size * 0.5)} L${f(baseX)},${f(by + size * 0.5)} Z`;
  const dir = by >= ay ? 1 : -1;
  const r = Math.min(14, Math.abs(by - ay) / 2);
  const xi = x - side * r;
  return {
    d: `M${f(ax)},${f(ay)} H${f(xi)} Q${f(x)},${f(ay)} ${f(x)},${f(ay + dir * r)} V${f(by - dir * r)} Q${f(x)},${f(by)} ${f(xi)},${f(by)} H${f(baseX)}`,
    arrow
  };
}

// src/history.js
var LIMIT = 50;
var UndoLedger = class {
  constructor() {
    this.undoStack = [];
    this.redoStack = [];
    this.expectChange = 0;
  }
  /** 记录一次导图操作（steps = 实际成功执行的写入次数）。 */
  record(steps) {
    if (steps > 0) {
      this.undoStack.push(steps);
      this.redoStack = [];
      let sum = 0;
      for (let i = this.undoStack.length - 1; i >= 0; i--) {
        sum += this.undoStack[i];
        if (sum > LIMIT) {
          this.undoStack = this.undoStack.slice(i + 1);
          break;
        }
      }
    }
  }
  /** 外部变化（编辑、别处改动）：作废账本。 */
  invalidate() {
    this.undoStack = [];
    this.redoStack = [];
  }
  /** ⌘Z：返回要调用几次 data.undo()，并把这组挪到 redo 栈。账本为空时 = 1（原生行为）。 */
  takeUndo() {
    const n = this.undoStack.pop();
    if (n == null) return { steps: 1, tracked: false };
    this.redoStack.push(n);
    return { steps: n, tracked: true };
  }
  /** ⌘⇧Z：同理。 */
  takeRedo() {
    const n = this.redoStack.pop();
    if (n == null) return { steps: 1, tracked: false };
    this.undoStack.push(n);
    return { steps: n, tracked: true };
  }
};

// src/clipboard.js
var INDENT = "    ";
function toOutline(trees) {
  const lines = [];
  const walk2 = (n, depth) => {
    const pad = INDENT.repeat(depth);
    const [first, ...rest] = String(n.text ?? "").split("\n");
    lines.push(`${pad}- ${first}`);
    for (const r of rest) lines.push(`${pad}  ${r}`);
    (n.children || []).forEach((c) => walk2(c, depth + 1));
  };
  trees.forEach((t) => walk2(t, 0));
  return lines.join("\n");
}
function parseOutline(text) {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const roots = [];
  const stack = [];
  let lastBulleted = null;
  let anyBullet = false;
  for (const line of raw) if (/^\s*[-*+•]\s/.test(line)) anyBullet = true;
  for (const line of raw) {
    if (!line.trim()) continue;
    const expanded = line.replace(/\t/g, INDENT);
    const indent = expanded.length - expanded.trimStart().length;
    const body = expanded.trimStart();
    const m = body.match(/^[-*+•]\s+(.*)$/) || (body === "-" ? ["", ""] : null);
    if (anyBullet && !m && lastBulleted && indent > lastBulleted.indent) {
      lastBulleted.node.text += "\n" + body;
      continue;
    }
    const node = { text: m ? m[1] : body, children: [] };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length) stack[stack.length - 1].node.children.push(node);
    else roots.push(node);
    stack.push({ indent, node });
    if (m || !anyBullet) lastBulleted = { indent, node };
  }
  return roots;
}
function countTrees(trees) {
  let n = 0;
  const walk2 = (t) => {
    n++;
    (t.children || []).forEach(walk2);
  };
  trees.forEach(walk2);
  return n;
}
function snapshot(node) {
  return { text: node.text ?? "", children: node.children.map(snapshot) };
}

// src/ops.js
function topmost(index, uids, rootUid, order) {
  const set = new Set(uids);
  const out = [];
  for (const uid of set) {
    if (uid === rootUid || !index.has(uid)) continue;
    let p = index.get(uid).parent;
    let covered = false;
    while (p) {
      if (set.has(p.uid) && p.uid !== rootUid) {
        covered = true;
        break;
      }
      p = index.get(p.uid)?.parent;
    }
    if (!covered) out.push(uid);
  }
  return out.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}
function docOrder(tree) {
  const m = /* @__PURE__ */ new Map();
  let i = 0;
  const walk2 = (n) => {
    m.set(n.uid, i++);
    n.children.forEach(walk2);
  };
  if (tree) walk2(tree);
  return m;
}
var TODO_RE = /^\{\{(\[\[)?TODO(\]\])?\}\}\s?/;
var DONE_RE = /^\{\{(\[\[)?DONE(\]\])?\}\}\s?/;
function todoState(text) {
  if (TODO_RE.test(text)) return "todo";
  if (DONE_RE.test(text)) return "done";
  return "none";
}
function setTodo(text, state) {
  const body = String(text ?? "").replace(TODO_RE, "").replace(DONE_RE, "");
  if (state === "todo") return `{{[[TODO]]}} ${body}`;
  if (state === "done") return `{{[[DONE]]}} ${body}`;
  return body;
}
function nextTodo(state) {
  return state === "none" ? "todo" : state === "todo" ? "done" : "none";
}
function extractRefs(text) {
  const out = [];
  const s = String(text ?? "");
  const re = /\(\(([\w-]{9})\)\)/g;
  let m;
  while (m = re.exec(s)) {
    if (s.slice(Math.max(0, m.index - 2), m.index) === "](") continue;
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}
function appendRef(text, uid) {
  const t = String(text ?? "");
  return `${t}${t && !/\s$/.test(t) ? " " : ""}((${uid}))`;
}
function removeRef(text, uid) {
  const u = uid.replace(/[-]/g, "\\-");
  const ref = `(?:\\{\\{(?:\\[\\[)?embed(?:\\]\\])?:\\s*\\(\\(${u}\\)\\)\\s*\\}\\}|(?<!\\]\\()\\(\\(${u}\\)\\))`;
  return String(text ?? "").replace(new RegExp(`[ \\t]${ref}(?=$|\\n)`, "g"), "").replace(new RegExp(`${ref} ?`, "g"), "");
}

// src/present.js
var MAX_SLIDES = 80;
function planSlides(tree, visible) {
  if (!tree) return [];
  const all = [...visible];
  const slides = [{ focus: tree.uid, uids: all, overview: true }];
  const subtree = (n) => {
    const out = [];
    const walk3 = (m) => {
      if (!visible.has(m.uid)) return;
      out.push(m.uid);
      m.children.forEach(walk3);
    };
    walk3(n);
    return out;
  };
  const walk2 = (n, depth) => {
    if (slides.length >= MAX_SLIDES) return;
    const kids = n.children.filter((c) => visible.has(c.uid));
    if (depth === 1 || depth > 1 && kids.length) slides.push({ focus: n.uid, uids: subtree(n) });
    kids.forEach((c) => walk2(c, depth + 1));
  };
  tree.children.filter((c) => visible.has(c.uid)).forEach((c) => walk2(c, 1));
  if (slides.length > 1) slides.push({ focus: tree.uid, uids: all, overview: true });
  return slides;
}
function boxOf(positions, uids) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const u of uids) {
    const p = positions.get(u);
    if (!p) continue;
    x1 = Math.min(x1, p.x);
    y1 = Math.min(y1, p.y);
    x2 = Math.max(x2, p.x + p.w);
    y2 = Math.max(y2, p.y + p.h);
  }
  return { x1, y1, x2, y2 };
}
function fitBox(box, vw, vh, { pad = 80, maxScale = 1.8, minScale = 0.15 } = {}) {
  const w = Math.max(1, box.x2 - box.x1);
  const h = Math.max(1, box.y2 - box.y1);
  const s = Math.max(minScale, Math.min(maxScale, (vw - pad * 2) / w, (vh - pad * 2) / h));
  return { s, tx: vw / 2 - s * (box.x1 + box.x2) / 2, ty: vh / 2 - s * (box.y1 + box.y2) / 2 };
}

// src/export.js
var PAD = 48;
var MAX_SIDE = 16384;
var MAX_PIXELS = 48e6;
function buildScene(v) {
  const vr = v.viewport.getBoundingClientRect();
  const m = new DOMMatrixReadOnly(getComputedStyle(v.stage).transform === "none" ? void 0 : getComputedStyle(v.stage).transform);
  const tx = m.e, ty = m.f, s = m.a || 1;
  const toMap = (r) => ({ x: (r.left - vr.left - tx) / s, y: (r.top - vr.top - ty) / s, w: r.width / s, h: r.height / s });
  const items = [];
  for (const svg of [v.svg, v.refsSvg]) {
    if (!svg) continue;
    for (const p of svg.querySelectorAll("path")) {
      items.push({
        t: "path",
        d: p.getAttribute("d"),
        fill: resolveColor(p.getAttribute("fill"), v.overlay),
        stroke: resolveColor(p.getAttribute("stroke"), v.overlay),
        width: +p.getAttribute("stroke-width") || 0,
        dash: p.getAttribute("stroke-dasharray") || "",
        opacity: +(p.getAttribute("opacity") ?? getComputedStyle(p).opacity ?? 1) * (+getComputedStyle(svg).opacity || 1)
      });
    }
  }
  for (const rec of v.els.values()) walk(rec.el, 1, items, toMap);
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const it of items) {
    const b = it.t === "path" ? pathBox(it.d) : it;
    if (!b) continue;
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  const bg = normColor(getComputedStyle(v.overlay).backgroundColor);
  return { items, box: { x: x1 - PAD, y: y1 - PAD, w: x2 - x1 + PAD * 2, h: y2 - y1 + PAD * 2 }, bg };
}
function walk(el, alpha, items, toMap) {
  const cs = getComputedStyle(el);
  if (cs.display === "none" || cs.visibility === "hidden") return;
  const cls = el.classList;
  if (cls.contains("mm-edit") || cls.contains("katex-mathml") || el.tagName === "INPUT" || el.tagName === "SCRIPT") return;
  if (cls.contains("react-resizable-handle")) return;
  const a = alpha * (parseFloat(cs.opacity) || 0);
  if (a <= 0.01) return;
  const r = el.getBoundingClientRect();
  if (r.width <= 1 && r.height <= 1 && cs.overflow === "hidden") return;
  const box = toMap(r);
  const rr = cs.borderTopLeftRadius;
  const radius = rr.endsWith("%") ? Math.min(box.w, box.h) * parseFloat(rr) / 100 : Math.min(parseFloat(rr) || 0, box.w / 2, box.h / 2);
  const grad = parseGradient(cs.backgroundImage);
  const bgc = normColor(cs.backgroundColor);
  if (grad || !isTransparent(bgc)) {
    let bb = box, br = radius;
    if (cs.backgroundClip === "padding-box" || cs.backgroundClip === "content-box") {
      const pad = cs.backgroundClip === "content-box";
      const l = (parseFloat(cs.borderLeftWidth) || 0) + (pad ? parseFloat(cs.paddingLeft) || 0 : 0);
      const r3 = (parseFloat(cs.borderRightWidth) || 0) + (pad ? parseFloat(cs.paddingRight) || 0 : 0);
      const t = (parseFloat(cs.borderTopWidth) || 0) + (pad ? parseFloat(cs.paddingTop) || 0 : 0);
      const b = (parseFloat(cs.borderBottomWidth) || 0) + (pad ? parseFloat(cs.paddingBottom) || 0 : 0);
      bb = { x: box.x + l, y: box.y + t, w: Math.max(0, box.w - l - r3), h: Math.max(0, box.h - t - b) };
      br = Math.min(cs.borderTopLeftRadius.endsWith("%") ? Infinity : Math.max(0, radius - t), bb.w / 2, bb.h / 2);
    }
    items.push({ t: "rect", ...bb, r: br, fill: grad ? null : bgc, grad, opacity: a });
  }
  const sides = ["Top", "Right", "Bottom", "Left"].map((k) => ({
    w: parseFloat(cs[`border${k}Width`]) || 0,
    c: normColor(cs[`border${k}Color`]),
    st: cs[`border${k}Style`]
  }));
  const vis = sides.filter((b) => b.w > 0 && b.st !== "none" && !isTransparent(b.c));
  if (vis.length === 4 && sides.every((b) => b.w === sides[0].w && b.c === sides[0].c)) {
    const bw = sides[0].w;
    if (sides[0].st === "double" && bw >= 3) {
      const t = bw / 3;
      items.push({ t: "rect", x: box.x + t / 2, y: box.y + t / 2, w: box.w - t, h: box.h - t, r: radius, stroke: sides[0].c, sw: t, opacity: a });
      items.push({ t: "rect", x: box.x + bw - t / 2, y: box.y + bw - t / 2, w: box.w - 2 * bw + t, h: box.h - 2 * bw + t, r: Math.max(0, radius - bw), stroke: sides[0].c, sw: t, opacity: a });
    } else {
      items.push({ t: "rect", x: box.x + bw / 2, y: box.y + bw / 2, w: box.w - bw, h: box.h - bw, r: Math.max(0, radius - bw / 2), stroke: sides[0].c, sw: bw, opacity: a });
    }
  } else {
    const [T, R, B, L] = sides;
    const strip = (b, x, y, w, h) => {
      if (b.w > 0 && b.st !== "none" && !isTransparent(b.c)) items.push({ t: "rect", x, y, w, h, r: 0, fill: b.c, opacity: a });
    };
    strip(T, box.x, box.y, box.w, T.w);
    strip(B, box.x, box.y + box.h - B.w, box.w, B.w);
    strip(L, box.x, box.y, L.w, box.h);
    strip(R, box.x + box.w - R.w, box.y, R.w, box.h);
  }
  if (el.tagName === "IMG" || el.tagName === "CANVAS") {
    items.push({ t: "image", ...box, el, src: el.tagName === "IMG" ? el.currentSrc || el.src : null, opacity: a });
    return;
  }
  if (el.tagName === "IFRAME" || el.tagName === "VIDEO") {
    items.push({ t: "media", ...box, opacity: a });
    return;
  }
  if (el.tagName === "svg" || el.tagName === "SVG") return;
  for (const child of el.childNodes) {
    if (child.nodeType === 1) walk(child, a, items, toMap);
    else if (child.nodeType === 3 && child.textContent.trim()) textRuns(child, cs, a, items, toMap);
  }
}
function textRuns(node, cs, alpha, items, toMap) {
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const color = normColor(cs.color);
  const deco = cs.textDecorationLine;
  const range = document.createRange();
  const text = node.textContent;
  range.selectNodeContents(node);
  const rects = range.getClientRects();
  const push = (str, r) => {
    if (!str.trim()) return;
    const b = toMap(r);
    items.push({ t: "text", text: str.replace(/\s+$/, ""), x: b.x, y: b.y, w: b.w, h: b.h, font, size: parseFloat(cs.fontSize), color, deco, opacity: alpha });
  };
  if (rects.length <= 1) {
    if (rects[0]) push(text, rects[0]);
    return;
  }
  let start = 0, lineTop = null, first = null, last = null;
  for (let i = 0; i < text.length; i++) {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const r = range.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    if (lineTop !== null && Math.abs(r.top - lineTop) > r.height / 2) {
      push(text.slice(start, i), merge(first, last));
      start = i;
      first = null;
    }
    if (!first) {
      first = r;
      lineTop = r.top;
    }
    last = r;
  }
  if (first) push(text.slice(start), merge(first, last));
}
function merge(a, b) {
  const left = Math.min(a.left, b.left), right = Math.max(a.right, b.right);
  const top = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
  return { left, top, width: right - left, height: bottom - top };
}
function isTransparent(c) {
  c = normColor(c);
  return !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
}
function normColor(c) {
  if (!c) return c;
  const m = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.e-]+%?))?\)$/.exec(c.trim());
  if (!m) return c;
  const ch = (v) => Math.round(Math.min(1, Math.max(0, +v)) * 255);
  let a = m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : +m[4];
  a = Math.round(a * 1e3) / 1e3;
  return a >= 1 ? `rgb(${ch(m[1])}, ${ch(m[2])}, ${ch(m[3])})` : `rgba(${ch(m[1])}, ${ch(m[2])}, ${ch(m[3])}, ${a})`;
}
function resolveColor(c, scope) {
  if (!c || c === "none") return null;
  const m = c.match(/^var\((--[\w-]+)\)$/);
  return normColor(m ? getComputedStyle(scope).getPropertyValue(m[1]).trim() : c);
}
function parseGradient(bgImage) {
  const m = /^linear-gradient\((.*)\)$/.exec(String(bgImage || "").trim());
  if (!m) return null;
  const parts = splitTop(m[1]);
  let angle = 180;
  if (/deg$/.test(parts[0])) angle = parseFloat(parts.shift());
  else if (/^to /.test(parts[0])) {
    const dir = parts.shift();
    angle = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270 }[dir] ?? 180;
  }
  const stops = parts.map((p, i) => {
    const mm = /^(.*?)(?:\s+([\d.]+)%)?$/.exec(p.trim());
    return { c: normColor(mm[1].trim()), p: mm[2] != null ? +mm[2] / 100 : i / Math.max(1, parts.length - 1) };
  });
  return stops.length >= 2 ? { angle, stops } : null;
}
function splitTop(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function gradientLine(g, x, y, w, h) {
  const t = g.angle * Math.PI / 180;
  const dx = Math.sin(t), dy = -Math.cos(t);
  const len = Math.abs(w * dx) + Math.abs(h * dy);
  const cx = x + w / 2, cy = y + h / 2;
  return { x1: cx - dx * len / 2, y1: cy - dy * len / 2, x2: cx + dx * len / 2, y2: cy + dy * len / 2 };
}
function pathBox(d) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  let cx = 0, cy = 0;
  const addX = (x) => {
    cx = x;
    x1 = Math.min(x1, x);
    x2 = Math.max(x2, x);
  };
  const addY = (y) => {
    cy = y;
    y1 = Math.min(y1, y);
    y2 = Math.max(y2, y);
  };
  for (const [, cmd, args] of String(d).matchAll(/([MLCQHVZ])([^MLCQHVZ]*)/gi)) {
    const n = (args.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) || []).map(Number);
    const c = cmd.toUpperCase();
    if (c === "H") n.forEach(addX);
    else if (c === "V") n.forEach(addY);
    else for (let k = 0; k + 1 < n.length; k += 2) {
      addX(n[k]);
      addY(n[k + 1]);
    }
  }
  if (!isFinite(x1)) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
var esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function sceneToSVG({ items, box, bg }) {
  const defs = [];
  const body = [];
  let gid = 0;
  for (const it of items) {
    const op = it.opacity != null && it.opacity < 0.999 ? ` opacity="${+it.opacity.toFixed(3)}"` : "";
    if (it.t === "path") {
      body.push(`<path d="${esc(it.d)}" fill="${esc(it.fill || "none")}"${it.stroke ? ` stroke="${esc(it.stroke)}" stroke-width="${it.width}" stroke-linecap="round" stroke-linejoin="round"` : ""}${it.dash ? ` stroke-dasharray="${esc(it.dash)}"` : ""}${op}/>`);
    } else if (it.t === "rect") {
      let fill = it.fill ? esc(it.fill) : "none";
      if (it.grad) {
        const id = `g${gid++}`;
        const l = gradientLine(it.grad, it.x, it.y, it.w, it.h);
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${r2(l.x1)}" y1="${r2(l.y1)}" x2="${r2(l.x2)}" y2="${r2(l.y2)}">${it.grad.stops.map((s) => `<stop offset="${s.p}" stop-color="${esc(s.c)}"/>`).join("")}</linearGradient>`);
        fill = `url(#${id})`;
      }
      body.push(`<rect x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" rx="${r2(it.r || 0)}" fill="${fill}"${it.stroke ? ` stroke="${esc(it.stroke)}" stroke-width="${it.sw}"` : ""}${op}/>`);
    } else if (it.t === "text") {
      const deco = /line-through|underline/.test(it.deco) ? ` text-decoration="${esc(it.deco.split(" ")[0])}"` : "";
      body.push(`<text x="${r2(it.x)}" y="${r2(it.y + it.h / 2)}" dominant-baseline="central" style="font:${esc(it.font)}" fill="${esc(it.color)}" textLength="${r2(it.w)}" lengthAdjust="spacingAndGlyphs" xml:space="preserve"${deco}${op}>${esc(it.text)}</text>`);
    } else if (it.t === "media") {
      body.push(`<rect x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" rx="6" fill="rgba(127,127,127,.15)" stroke="rgba(127,127,127,.5)" stroke-dasharray="4 3"/><path d="M${r2(it.x + it.w / 2 - 10)},${r2(it.y + it.h / 2 - 13)} l24,13 l-24,13 z" fill="rgba(127,127,127,.6)"/>`);
    } else if (it.t === "image") {
      if (!it.data && !it.src) continue;
      body.push(`<image href="${esc(it.data || it.src)}" x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" preserveAspectRatio="xMidYMid meet"${op}/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(box.w)}" height="${Math.ceil(box.h)}" viewBox="${r2(box.x)} ${r2(box.y)} ${r2(box.w)} ${r2(box.h)}">` + (defs.length ? `<defs>${defs.join("")}</defs>` : "") + `<rect x="${r2(box.x)}" y="${r2(box.y)}" width="${r2(box.w)}" height="${r2(box.h)}" fill="${esc(bg)}"/>` + body.join("") + "</svg>";
}
var r2 = (n) => Math.round(n * 100) / 100;
async function sceneToCanvas({ items, box, bg }, { scale = 2 } = {}) {
  const k = Math.min(scale, MAX_SIDE / box.w, MAX_SIDE / box.h, Math.sqrt(MAX_PIXELS / (box.w * box.h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(box.w * k));
  canvas.height = Math.max(1, Math.floor(box.h * k));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(k, 0, 0, k, -box.x * k, -box.y * k);
  ctx.fillStyle = bg;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  const skippedImages = paintScene(ctx, items);
  return { canvas, scale: k, skippedImages };
}
function paintScene(ctx, items) {
  let skippedImages = 0;
  for (const it of items) {
    ctx.save();
    ctx.globalAlpha = it.opacity ?? 1;
    if (it.t === "path") {
      const p = new Path2D(it.d);
      if (it.fill) {
        ctx.fillStyle = it.fill;
        ctx.fill(p);
      }
      if (it.stroke && it.width) {
        ctx.strokeStyle = it.stroke;
        ctx.lineWidth = it.width;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (it.dash) ctx.setLineDash(it.dash.split(/[\s,]+/).map(Number));
        ctx.stroke(p);
      }
    } else if (it.t === "rect") {
      ctx.beginPath();
      ctx.roundRect(it.x, it.y, Math.max(0, it.w), Math.max(0, it.h), it.r || 0);
      if (it.grad) {
        const l = gradientLine(it.grad, it.x, it.y, it.w, it.h);
        const g = ctx.createLinearGradient(l.x1, l.y1, l.x2, l.y2);
        for (const s of it.grad.stops) g.addColorStop(s.p, s.c);
        ctx.fillStyle = g;
        ctx.fill();
      } else if (it.fill) {
        ctx.fillStyle = it.fill;
        ctx.fill();
      }
      if (it.stroke) {
        ctx.strokeStyle = it.stroke;
        ctx.lineWidth = it.sw;
        ctx.stroke();
      }
    } else if (it.t === "text") {
      ctx.font = it.font;
      ctx.fillStyle = it.color;
      ctx.textBaseline = "middle";
      const cy = it.y + it.h / 2;
      const mw = ctx.measureText(it.text).width;
      if (mw > 0 && Math.abs(mw - it.w) / it.w > 0.03) {
        ctx.translate(it.x, 0);
        ctx.scale(it.w / mw, 1);
        ctx.fillText(it.text, 0, cy);
      } else ctx.fillText(it.text, it.x, cy);
      if (/line-through/.test(it.deco)) {
        ctx.fillRect(it.x, cy, it.w, Math.max(1, it.size / 14));
      }
    } else if (it.t === "media") {
      ctx.fillStyle = "rgba(127,127,127,.15)";
      ctx.strokeStyle = "rgba(127,127,127,.5)";
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.roundRect(it.x, it.y, it.w, it.h, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "rgba(127,127,127,.6)";
      ctx.beginPath();
      ctx.moveTo(it.x + it.w / 2 - 10, it.y + it.h / 2 - 13);
      ctx.lineTo(it.x + it.w / 2 + 14, it.y + it.h / 2);
      ctx.lineTo(it.x + it.w / 2 - 10, it.y + it.h / 2 + 13);
      ctx.fill();
    } else if (it.t === "image") {
      if (it.draw) ctx.drawImage(it.draw, it.x, it.y, it.w, it.h);
      else {
        skippedImages++;
        ctx.fillStyle = "rgba(127,127,127,.15)";
        ctx.strokeStyle = "rgba(127,127,127,.5)";
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.roundRect(it.x, it.y, it.w, it.h, 4);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  return skippedImages;
}
async function resolveImages(items) {
  await Promise.all(items.filter((it) => it.t === "image").map(async (it) => {
    let d = canDraw(it.el) ? it.el : null;
    if (!d && it.src) d = await loadCors(it.src);
    if (!d && it.src && /firebasestorage\.googleapis\.com/.test(it.src)) {
      try {
        const f = await window.roamAlphaAPI.file.get({ url: it.src });
        d = await createImageBitmap(f);
      } catch {
      }
    }
    it.draw = d;
    if (d) it.data = toDataURL(d);
  }));
}
function loadCors(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(canDraw(img) ? img : null);
    img.onerror = () => resolve(null);
    img.src = src + (src.includes("?") ? "&" : "?") + "mmx=1";
    setTimeout(() => resolve(null), 8e3);
  });
}
function toDataURL(d) {
  try {
    const w = d.naturalWidth || d.width, h = d.naturalHeight || d.height;
    const k = Math.min(1, 1600 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d").drawImage(d, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}
function canDraw(img) {
  if (!img) return false;
  if (img.tagName === "IMG" && (!img.complete || !img.naturalWidth)) return false;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    const x = c.getContext("2d");
    x.drawImage(img, 0, 0, 1, 1);
    x.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}
function canvasToBlob(canvas) {
  const url = canvas.toDataURL("image/png");
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return Promise.resolve(new Blob([bytes], { type: "image/png" }));
}
function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2e3);
}
function safeFilename(s) {
  return String(s || "mind map").replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "mind map";
}

// src/minimap.js
var MAX_W = 260;
var MAX_H = 180;
var MIN_W = 120;
var MIN_H = 60;
var PAD2 = 6;
var SCENE_LIMIT = 400;
var Minimap = class {
  /**
   * @param {HTMLElement} host 放在哪个容器里（导图浮层）
   * @param {(cx:number, cy:number) => void} onJump 以导图坐标为中心跳转
   */
  constructor(host, onJump) {
    this.onJump = onJump;
    const el = document.createElement("div");
    el.className = "mm-minimap";
    el.innerHTML = '<canvas class="mm-mini-base"></canvas><canvas class="mm-mini-view"></canvas>';
    host.appendChild(el);
    this.el = el;
    this.base = el.firstChild;
    this.top = el.lastChild;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.map = null;
    const jump = (e) => {
      if (!this.map) return;
      const r = this.top.getBoundingClientRect();
      const { k, ox, oy } = this.map;
      this.onJump((e.clientX - r.left - ox) / k, (e.clientY - r.top - oy) / k);
    };
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.dragging = true;
      el.setPointerCapture(e.pointerId);
      jump(e);
    });
    el.addEventListener("pointermove", (e) => this.dragging && jump(e));
    el.addEventListener("pointerup", () => this.dragging = false);
    el.addEventListener("wheel", (e) => e.stopPropagation());
  }
  setVisible(on) {
    this.el.style.display = on ? "" : "none";
    this.visible = on;
  }
  /** 按导图外接框定尺寸（长宽比自适应），算出映射。尺寸变了才重设 canvas。 */
  fit(box) {
    const mw = Math.max(1, box.w), mh = Math.max(1, box.h);
    let W = MAX_W, H = Math.round(W * (mh / mw));
    if (H > MAX_H) {
      H = MAX_H;
      W = Math.max(MIN_W, Math.round(H * (mw / mh)));
    }
    H = Math.max(MIN_H, H);
    if (W !== this.W || H !== this.H) {
      this.W = W;
      this.H = H;
      for (const c of [this.base, this.top]) {
        c.width = W * this.dpr;
        c.height = H * this.dpr;
        c.style.width = `${W}px`;
        c.style.height = `${H}px`;
      }
    }
    const k = Math.min((W - PAD2 * 2) / mw, (H - PAD2 * 2) / mh);
    this.map = { k, ox: (W - mw * k) / 2 - box.x * k, oy: (H - mh * k) / 2 - box.y * k, box };
    const ctx = this.base.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.base.width, this.base.height);
    ctx.setTransform(this.dpr * k, 0, 0, this.dpr * k, this.dpr * this.map.ox, this.dpr * this.map.oy);
    return ctx;
  }
  /** 真实缩略图：画导出场景（图片直接用页面上的 <img>，缩略图不读像素，不怕跨域）。 */
  drawScene(scene) {
    if (!this.visible || !scene.items.length) return;
    const ctx = this.fit(scene.box);
    for (const it of scene.items) if (it.t === "image" && !it.draw && it.el?.complete !== false) it.draw = it.el;
    ctx.imageSmoothingQuality = "high";
    paintScene(ctx, scene.items);
  }
  /** 简化画法（主题很多时）：连线 + 主题块 + 文字灰条。 */
  drawSimple(positions, colors, style) {
    if (!this.visible || !positions.size) return;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const p of positions.values()) {
      x1 = Math.min(x1, p.x);
      y1 = Math.min(y1, p.y);
      x2 = Math.max(x2, p.x + p.w);
      y2 = Math.max(y2, p.y + p.h);
    }
    const ctx = this.fit({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    const k = this.map.k;
    ctx.lineWidth = Math.max(1.4, 0.8 / k);
    for (const [uid, p] of positions) {
      const pp = p.parentUid && positions.get(p.parentUid);
      if (!pp) continue;
      const sx = p.side > 0 ? pp.x + pp.w : pp.x, sy = pp.y + pp.h / 2;
      const ex = p.side > 0 ? p.x : p.x + p.w, ey = p.y + p.h / 2;
      const mx = (sx + ex) / 2;
      ctx.strokeStyle = colors.get(uid) || style.frame;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(mx, sy, mx, ey, ex, ey);
      ctx.stroke();
    }
    for (const [uid, p] of positions) {
      ctx.fillStyle = colors.get(uid) || style.frame;
      ctx.globalAlpha = p.depth === 0 ? 1 : p.depth === 1 ? 0.75 : 0.45;
      ctx.fillRect(p.x, p.y + p.h * 0.2, p.w, p.h * 0.6);
    }
    ctx.globalAlpha = 1;
  }
  /** 视口框：框外压暗，整张图都在视口里时不画。 */
  drawView(view, vw, vh, frame) {
    if (!this.visible || !this.map) return;
    const { k, ox, oy, box } = this.map;
    const ctx = this.top.getContext("2d");
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const x = -view.tx / view.s, y = -view.ty / view.s, w = vw / view.s, h = vh / view.s;
    if (x <= box.x && y <= box.y && x + w >= box.x + box.w && y + h >= box.y + box.h) return;
    const rx = ox + x * k, ry = oy + y * k, rw = w * k, rh = h * k;
    ctx.fillStyle = "rgba(0,0,0,0.14)";
    ctx.beginPath();
    ctx.rect(0, 0, this.W, this.H);
    ctx.rect(rx, ry, rw, rh);
    ctx.fill("evenodd");
    ctx.strokeStyle = frame;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx, ry, rw, rh);
  }
  destroy() {
    this.el.remove();
  }
};

// src/drop.js
var HOVER_PAD = 4;
var REACH_X = 320;
var REACH_Y = 90;
var SLOT_GAP = 20;
function computeDrop({ positions, index, rootUid, dragUid, mx, my, hGap = 36, banned: bannedIn }) {
  const root = positions.get(rootUid);
  if (!root) return null;
  const banned = bannedIn || subtreeUids(index, dragUid);
  const rootCx = root.x + root.w / 2;
  for (const [uid, p] of positions) {
    if (banned.has(uid)) continue;
    if (mx < p.x - HOVER_PAD || mx > p.x + p.w + HOVER_PAD || my < p.y - HOVER_PAD || my > p.y + p.h + HOVER_PAD) continue;
    if (uid === rootUid) {
      const side2 = mx < rootCx ? -1 : 1;
      return slotAt(positions, index, rootUid, uid, side2, banned, Infinity, my, hGap, uid);
    }
    const fy = (my - p.y) / p.h;
    if (fy > 0.3 && fy < 0.7) return slotAt(positions, index, rootUid, uid, p.side, banned, Infinity, my, hGap, uid);
    const parentUid = p.parentUid;
    const kids = visibleKids(positions, index, rootUid, parentUid, p.side, banned);
    const i = kids.indexOf(uid);
    return slotAt(positions, index, rootUid, parentUid, p.side, banned, fy <= 0.3 ? i : i + 1, my, hGap, uid);
  }
  const side = mx < rootCx ? -1 : 1;
  let best = null;
  for (const [uid, p] of positions) {
    if (banned.has(uid)) continue;
    if (uid !== rootUid && p.side !== side) continue;
    const outer = uid === rootUid ? rootCx + side * (p.w / 2) : side > 0 ? p.x + p.w : p.x;
    const dx = (mx - outer) * side;
    if (dx < 0 || dx > REACH_X) continue;
    const kids = visibleKids(positions, index, rootUid, uid, side, banned);
    let top = p.y, bottom = p.y + p.h;
    for (const k of kids) {
      const q = positions.get(k);
      top = Math.min(top, q.y);
      bottom = Math.max(bottom, q.y + q.h);
    }
    const dy = my < top ? top - my : my > bottom ? my - bottom : 0;
    if (dy > REACH_Y) continue;
    const score = dy * 2 + dx * 0.6;
    if (!best || score < best.score) best = { uid, score };
  }
  if (!best) return null;
  return slotAt(positions, index, rootUid, best.uid, side, banned, null, my, hGap, null);
}
function subtreeUids(index, uid) {
  const out = /* @__PURE__ */ new Set();
  const walk2 = (n) => {
    out.add(n.uid);
    n.children.forEach(walk2);
  };
  const e = index.get(uid);
  if (e) walk2(e.node);
  return out;
}
function visibleKids(positions, index, rootUid, parentUid, side, banned) {
  const e = index.get(parentUid);
  if (!e) return [];
  return e.node.children.map((c) => c.uid).filter((u) => !banned.has(u) && positions.has(u) && (parentUid !== rootUid || positions.get(u).side === side));
}
function slotAt(positions, index, rootUid, parentUid, side, banned, at, my, hGap, onTopOf) {
  const p = positions.get(parentUid);
  const kids = visibleKids(positions, index, rootUid, parentUid, side, banned);
  let i = at;
  if (i === null) {
    i = kids.length;
    for (let k = 0; k < kids.length; k++) {
      const q = positions.get(kids[k]);
      if (my < q.y + q.h / 2) {
        i = k;
        break;
      }
    }
  } else if (i === Infinity) i = kids.length;
  let x, y;
  let room = Infinity;
  if (kids.length) {
    const qs = kids.map((u) => positions.get(u));
    x = side > 0 ? Math.min(...qs.map((q) => q.x)) : Math.max(...qs.map((q) => q.x + q.w));
    if (i === 0) y = qs[0].y - SLOT_GAP;
    else if (i >= qs.length) y = qs[qs.length - 1].y + qs[qs.length - 1].h + SLOT_GAP;
    else {
      y = (qs[i - 1].y + qs[i - 1].h + qs[i].y) / 2;
      room = qs[i].y - (qs[i - 1].y + qs[i - 1].h);
    }
  } else {
    const outer = parentUid === rootUid ? p.x + p.w / 2 + side * (p.w / 2) : side > 0 ? p.x + p.w : p.x;
    x = outer + side * hGap;
    y = p.y + p.h / 2;
  }
  const e = index.get(parentUid);
  const collapsed = parentUid !== rootUid && e && !e.node.open && e.node.children.length > 0;
  if (collapsed) i = Infinity;
  return { parentUid, side, index: i, kids, slot: { x, y, room }, onTopOf, collapsed };
}
function dropToTarget(drop) {
  const { parentUid, index: i, kids, collapsed } = drop;
  if (collapsed || !kids.length) return { targetUid: parentUid, where: "child" };
  if (i < kids.length) return { targetUid: kids[i], where: "before" };
  return { targetUid: kids[kids.length - 1], where: "after" };
}

// src/styles.js
var STYLE_ID = "mm-styles";
var CSS = `
/* ---------------- \u57FA\u7840 ---------------- */
.mm-overlay {
  --mm-bg: #f7f8fa; --mm-bg-image: none; --mm-bg-size: auto;
  --mm-fg: #1f2933; --mm-muted: #7b8794; --mm-node-bg: #ffffff;
  --mm-sel: #2f80ed; --mm-bar-bg: rgba(255,255,255,0.92); --mm-border: rgba(31,41,51,0.12);
  --mm-tint: 18%; --mm-font: inherit;
  position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column; outline: none;
  background-color: var(--mm-bg); background-image: var(--mm-bg-image); background-size: var(--mm-bg-size);
  color: var(--mm-fg); font-family: var(--mm-font); font-size: 14px; line-height: 1.45;
}

/* ---------------- \u4E3B\u9898\u53D8\u91CF ---------------- */
.mm-theme-fresh { --mm-bg: #fbf8f3; --mm-fg: #3a3a48; --mm-sel: #ff7043; --mm-tint: 22%; }
.mm-theme-business {
  --mm-bg: #f4f6f9; --mm-fg: #1d2b3a; --mm-sel: #2b5797;
  --mm-bg-image: linear-gradient(rgba(43,87,151,.06) 1px, transparent 1px), linear-gradient(90deg, rgba(43,87,151,.06) 1px, transparent 1px);
  --mm-bg-size: 24px 24px;
}
.mm-theme-midnight {
  --mm-bg: #0d131f; --mm-fg: #e6edf7; --mm-muted: #8a9bb4; --mm-node-bg: #151e2e; --mm-sel: #8fa8ff;
  --mm-bar-bg: rgba(21,30,46,0.9); --mm-border: rgba(230,237,247,0.12); --mm-tint: 20%;
  --mm-bg-image: radial-gradient(rgba(255,255,255,.07) 1px, transparent 1px); --mm-bg-size: 22px 22px;
}
.mm-theme-paper {
  --mm-bg: #f4eddf; --mm-fg: #2b2118; --mm-muted: #8a7a66; --mm-node-bg: #fbf7ee; --mm-sel: #8c3b2e;
  --mm-bar-bg: rgba(251,247,238,0.92); --mm-border: rgba(43,33,24,0.15);
  --mm-bg-image: radial-gradient(ellipse at center, rgba(255,255,255,.55), rgba(0,0,0,0) 70%);
  --mm-font: "Iowan Old Style", "Palatino Linotype", Palatino, "Songti SC", "STSong", serif;
}
.mm-theme-vivid { --mm-bg: #ffffff; --mm-fg: #1b1b1f; --mm-sel: #111; }
/* Roam \u7ED9\u6BCF\u4E2A div \u90FD\u8BBE\u4E86\u5B57\u4F53\uFF0C\u4E3B\u9898\u5B57\u4F53\u8981\u76F4\u63A5\u5199\u5230\u8282\u70B9\u4E0A */
.mm-theme-paper .mm-node, .mm-theme-paper .mm-node div, .mm-theme-paper .mm-toolbar { font-family: var(--mm-font); }

/* ---------------- \u5DE5\u5177\u680F ---------------- */
.mm-toolbar {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 3;
  display: flex; align-items: center; gap: 4px; padding: 4px 6px 4px 12px; font-family: inherit;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 10px;
  box-shadow: 0 4px 18px rgba(0,0,0,0.08); backdrop-filter: blur(6px); user-select: none;
}
.mm-title { font-weight: 600; max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 4px; }
.mm-crumbs { display: flex; align-items: center; min-width: 0; max-width: 320px; overflow: hidden; color: var(--mm-muted); font-size: 12.5px; }
.mm-crumbs:empty { display: none; }
.mm-crumb { cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; padding: 2px 4px; border-radius: 5px; flex: 0 1 auto; }
.mm-crumb:hover { background: var(--mm-border); color: var(--mm-fg); }
.mm-crumb-sep { padding: 0 2px; opacity: .6; flex: none; }
.mm-zoom { color: var(--mm-muted); font-variant-numeric: tabular-nums; min-width: 44px; text-align: center; font-size: 12px; }
.mm-btn {
  border: 0; background: transparent; color: var(--mm-fg); cursor: pointer; border-radius: 6px;
  min-width: 28px; height: 28px; padding: 0 8px; font-size: 13px; font-family: inherit;
}
.mm-btn:hover, .mm-btn.mm-on { background: var(--mm-border); }
.mm-btn.mm-icon { padding: 0; width: 30px; display: inline-flex; align-items: center; justify-content: center; color: var(--mm-muted); }
.mm-btn.mm-icon:hover, .mm-btn.mm-icon.mm-on { color: var(--mm-fg); }
.mm-btn.mm-icon.mm-active { color: var(--mm-sel); }
.mm-btn svg { display: block; }
.mm-sep { width: 1px; height: 18px; background: var(--mm-border); margin: 0 2px; }

/* ---------------- \u753B\u5E03 ---------------- */
.mm-viewport { position: relative; flex: 1; overflow: hidden; }
.mm-viewport.mm-panning { cursor: grabbing; }
.mm-stage { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.mm-viewport.mm-moving .mm-stage { will-change: transform; }
.mm-edges { position: absolute; left: 0; top: 0; overflow: visible !important; pointer-events: none; }
.mm-edges path { stroke-linecap: round; stroke-linejoin: round; }
.mm-theme-midnight .mm-edges { filter: drop-shadow(0 0 3px rgba(143,168,255,.45)); }

/* ---------------- \u8282\u70B9\uFF1A\u901A\u7528 ---------------- */
.mm-node {
  position: absolute; left: 0; top: 0; width: max-content; max-width: 300px; min-width: 24px; box-sizing: border-box;
  padding: 3px 6px; border-radius: 6px;
  cursor: default; user-select: none; white-space: normal; overflow-wrap: break-word;
  contain: layout style;
}
.mm-node.mm-measuring { visibility: hidden; }
.mm-node .mm-text { white-space: pre-wrap; }
.mm-node .mm-text:empty::before { content: '\\00a0'; }
.mm-node.mm-d1 { font-size: 15px; font-weight: 600; }

/* \u5F62\u72B6 */
.mm-s-outline { background: var(--mm-node-bg); border: 2px solid var(--mm-c); border-radius: 8px; padding: 6px 12px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
.mm-s-tint { background: color-mix(in srgb, var(--mm-c) var(--mm-tint), var(--mm-node-bg)); border-radius: 17px; padding: 6px 15px; }
.mm-theme-midnight .mm-s-tint { color: color-mix(in srgb, var(--mm-c) 55%, #ffffff); border: 1px solid color-mix(in srgb, var(--mm-c) 45%, transparent); }
.mm-s-fill { background: var(--mm-c); color: #fff; border-radius: 10px; padding: 7px 15px; font-weight: 700; box-shadow: 0 3px 10px color-mix(in srgb, var(--mm-c) 35%, transparent); }
.mm-s-fill .rm-page-ref, .mm-s-fill .rm-page-ref__brackets { color: inherit !important; }
.mm-s-card {
  background: var(--mm-node-bg); border: 1px solid var(--mm-border); border-left: 4px solid var(--mm-c);
  border-radius: 4px; padding: 5px 10px; box-shadow: 0 1px 2px rgba(29,43,58,.06);
}
.mm-s-card.mm-left { border-left-width: 1px; border-right: 4px solid var(--mm-c); }
.mm-s-card.mm-dn { font-size: 13px; padding: 3px 9px; }
.mm-s-underline { border-bottom: 2px solid var(--mm-c); border-radius: 0; padding: 2px 4px; }
.mm-theme-paper .mm-s-underline { border-bottom-width: 1.5px; }
.mm-theme-paper .mm-d1.mm-s-underline { font-size: 16px; font-style: italic; border-bottom-width: 2px; }
.mm-s-plain { padding: 3px 6px; }
.mm-theme-fresh .mm-s-plain.mm-dn::before {
  content: ''; position: absolute; left: -3px; top: 50%; width: 6px; height: 6px; margin-top: -3px; border-radius: 50%; background: var(--mm-c);
}
.mm-theme-fresh .mm-s-plain.mm-dn.mm-left::before { left: auto; right: -3px; }

/* \u4E2D\u5FC3\u4E3B\u9898 */
.mm-s-root { font-size: 20px; font-weight: 700; padding: 10px 20px; border-radius: 10px; max-width: 420px; background: #24313f; color: #fff; }
.mm-theme-fresh .mm-s-root { background: linear-gradient(135deg, #ff8a65, #ff6f91); border-radius: 27px; padding: 12px 28px; box-shadow: 0 8px 22px rgba(255,111,145,.35); }
.mm-theme-business .mm-s-root { background: #1f3a5f; border-radius: 4px; padding: 12px 24px; font-size: 19px; font-weight: 600; letter-spacing: .02em; box-shadow: 0 4px 12px rgba(31,58,95,.25); }
.mm-theme-midnight .mm-s-root { background: linear-gradient(135deg, #6a5cff, #c04dff); border-radius: 14px; box-shadow: 0 0 28px rgba(150,95,255,.55); }
.mm-theme-paper .mm-s-root { background: transparent; color: var(--mm-fg); border: 3px double var(--mm-fg); border-radius: 4px; font-size: 22px; font-weight: 600; padding: 10px 22px; }
.mm-theme-vivid .mm-s-root { background: #111; border-radius: 27px; padding: 12px 28px; font-weight: 800; }
.mm-s-root .rm-page-ref, .mm-s-root .rm-page-ref__brackets { color: inherit !important; }
/* \u6DF1\u8272\u4E3B\u9898\u4E0B Roam \u9ED8\u8BA4\u7684\u6DF1\u84DD\u94FE\u63A5\u770B\u4E0D\u6E05 */
.mm-theme-midnight .mm-node .rm-page-ref--link, .mm-theme-midnight .mm-node .rm-page-ref--tag,
.mm-theme-midnight .mm-node a { color: #9cc2ff !important; }
.mm-theme-midnight .mm-node .rm-page-ref__brackets { color: #5d6b82 !important; }

/* \u72B6\u6001 */
.mm-node.mm-selected { outline: 2px solid var(--mm-sel); outline-offset: 3px; }
.mm-node.mm-multi { outline-style: solid; box-shadow: 0 0 0 6px color-mix(in srgb, var(--mm-sel) 14%, transparent); }
.mm-node.mm-match { box-shadow: 0 0 0 4px color-mix(in srgb, #ffc400 45%, transparent); }
.mm-node.mm-match-current { box-shadow: 0 0 0 5px color-mix(in srgb, #ff9f00 80%, transparent); }
.mm-boxsel { position: absolute; z-index: 3; pointer-events: none; border: 1px solid var(--mm-sel); background: color-mix(in srgb, var(--mm-sel) 10%, transparent); border-radius: 3px; }
.mm-ghost-count {
  position: absolute; right: -9px; top: -9px; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box;
  border-radius: 10px; background: var(--mm-sel); color: #fff; font: 600 11px/20px system-ui, sans-serif; text-align: center;
}
.mm-refs { pointer-events: none; }
.mm-refs .mm-ref { opacity: .7; }
/* \u8FDE\u7EBF\u53EF\u70B9\uFF1A\u900F\u660E\u7684\u7C97\u63CF\u8FB9\u505A\u547D\u4E2D\u533A */
.mm-refs .mm-ref-hit { pointer-events: stroke; cursor: pointer; }
.mm-refs .mm-ref:hover { opacity: 1; }
.mm-refs .mm-ref.mm-ref-on { opacity: 1; }
.mm-refs .mm-ref.mm-ref-on .mm-ref-line { stroke: var(--mm-sel); stroke-width: 2.6; }
.mm-refs .mm-ref.mm-ref-on path:last-child { fill: var(--mm-sel); }
/* \u8FDE\u7EBF\u6A21\u5F0F */
.mm-overlay.mm-linking .mm-viewport, .mm-overlay.mm-linking .mm-node { cursor: crosshair !important; }
.mm-node.mm-link-target { box-shadow: 0 0 0 4px color-mix(in srgb, var(--mm-sel) 45%, transparent); }
.mm-node.mm-link-bad { cursor: not-allowed !important; opacity: .6; }
.mm-node.mm-editing { background: var(--mm-node-bg); color: var(--mm-fg); outline: 2px solid var(--mm-sel); outline-offset: 3px; min-width: 120px; }
.mm-node.mm-editing .mm-text { display: none; }
.mm-node.mm-drag-src, .mm-edges path.mm-drag-src { opacity: 0.25; }
.mm-node.mm-drop-parent { box-shadow: 0 0 0 3px color-mix(in srgb, var(--mm-sel) 45%, transparent); }
.mm-drop-svg { pointer-events: none; }
.mm-overlay.mm-dragging-on, .mm-overlay.mm-dragging-on * { cursor: grabbing !important; }
/* \u62D6\u52A8\u5F71\u5B50\uFF1A\u4E3B\u9898\u672C\u8EAB\u7684\u6837\u5B50\uFF0C\u7565\u5FAE\u62AC\u8D77 */
.mm-node.mm-drag-ghost {
  position: absolute; z-index: 5; pointer-events: none; opacity: .8;
  box-shadow: 0 10px 28px rgba(0,0,0,.22); outline: none;
}
/* \u653E\u4E0B\u540E\u5404\u4E3B\u9898\u6ED1\u5230\u65B0\u4F4D\u7F6E\uFF1B\u8FDE\u7EBF\u4E0D\u597D\u63D2\u503C\uFF0C\u6DE1\u5165 */
.mm-stage.mm-animate .mm-node { transition: transform .26s cubic-bezier(.2,.8,.2,1); }
.mm-stage.mm-animate .mm-edges:not(.mm-drop-svg) { animation: mm-edge-in .32s ease-out; }
@keyframes mm-edge-in { 0%, 40% { opacity: 0; } 100% { opacity: 1; } }

/* \u6E32\u67D3\u5185\u5BB9\uFF1A\u94FE\u63A5\u4E0D\u62A2\u70B9\u51FB\uFF08\u70B9\u51FB = \u9009\u4E2D\uFF09 */
.mm-node .mm-text .rm-page-ref, .mm-node .mm-text a { pointer-events: none; }
.mm-node .mm-text img { max-width: 260px; max-height: 200px; display: block; cursor: pointer; pointer-events: auto; }
.mm-node .react-resizable-handle { display: none !important; }
/* \u4EE3\u7801\u5757\uFF1ARoam \u7ED9\u5B83\u5199\u6B7B\u4E86 388px \u5BBD\uFF0C\u4F1A\u6491\u51FA\u4E3B\u9898\u6846\u3002\u542B\u4EE3\u7801\u5757\u7684\u4E3B\u9898\u653E\u5BBD\u5230 520px\uFF0C\u4EE3\u7801\u5757\u8DDF\u7740\u4E3B\u9898\u5BBD\u5EA6\u8D70\uFF0C\u957F\u884C\u5728\u6846\u5185\u6362\u884C */
.mm-node:has(.rm-code-block) { max-width: 520px; }
.mm-node .mm-text .rm-inline-code-block, .mm-node .mm-text .rm-code-block, .mm-node .mm-text .rm-code-block > div,
.mm-node .mm-text .cm-editor { width: auto !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box; }
.mm-node .mm-text .cm-scroller { overflow-x: hidden !important; }
.mm-node .mm-text .cm-content { white-space: pre-wrap !important; word-break: break-word; }
/* \u8BED\u8A00\u9009\u62E9\u680F\u662F\u7F16\u8F91\u7528\u7684\uFF0C\u5BFC\u56FE\u91CC\u53EA\u5360\u5730\u65B9 */
.mm-node .mm-text .rm-code-block__settings-bar { display: none !important; }
.mm-node .mm-text code {
  font-size: .88em; padding: 0 4px; border-radius: 4px; border: 0 !important;
  color: inherit !important; background: color-mix(in srgb, var(--mm-c, #888) 16%, transparent) !important;
}
.mm-node .mm-text del { text-decoration: line-through; opacity: .6; }
.mm-node .rm-block-ref { border-bottom: 1px solid color-mix(in srgb, var(--mm-c, #999) 60%, transparent); }
.mm-check { margin-right: 4px; color: var(--mm-c, var(--mm-muted)); cursor: pointer; }
.mm-node .check-container, .mm-node .check-container input { cursor: pointer; pointer-events: auto; }

/* \u7F16\u8F91\u6001\uFF1ArenderBlock \u6E32\u67D3\u51FA\u5B8C\u6574\u5757\u884C\uFF0C\u8FD9\u91CC\u53EA\u7559\u8F93\u5165\u6846 */
.mm-edit .rm-bullet, .mm-edit .block-expand, .mm-edit .rm-block-children,
.mm-edit .rm-multibar, .mm-edit .rm-block-separator, .mm-edit .block-ref-count-button { display: none !important; }
.mm-edit .rm-block-main { padding: 0 !important; min-height: 0 !important; }
.mm-edit .roam-block-container, .mm-edit .rm-block__input { padding: 0 !important; margin: 0 !important; }
.mm-edit textarea.rm-block-input { padding: 0 !important; min-width: 100px; color: var(--mm-fg); }
.mm-edit .controls { display: none !important; }

/* \u6298\u53E0\u6570\u5B57 */
.mm-fold {
  position: absolute; top: 50%; transform: translateY(-50%);
  min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; border-radius: 9px;
  background: var(--mm-node-bg); border: 1.5px solid var(--mm-c, var(--mm-muted)); color: var(--mm-fg);
  font-size: 11px; line-height: 15px; text-align: center; font-weight: 600; font-style: normal; cursor: pointer;
}
.mm-fold.mm-right { right: -26px; }
.mm-fold.mm-left { left: -26px; }

/* ---------------- \u6D6E\u5C42\u90E8\u4EF6 ---------------- */
.mm-toast {
  position: absolute; bottom: 22px; left: 50%; transform: translateX(-50%); z-index: 4;
  background: var(--mm-fg); color: var(--mm-bg); padding: 8px 14px; border-radius: 8px;
  font-size: 13px; box-shadow: 0 6px 20px rgba(0,0,0,0.18); transition: opacity .2s;
}
.mm-panel {
  position: absolute; right: 16px; top: 60px; z-index: 4;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 12px;
  padding: 12px 14px; box-shadow: 0 8px 28px rgba(0,0,0,0.14); font-size: 12.5px; backdrop-filter: blur(8px);
}
.mm-panel h4 { margin: 0 0 10px; font-size: 13px; }
.mm-help {
  width: min(720px, calc(100vw - 48px)); max-height: calc(100vh - 110px); overflow: auto; box-sizing: border-box;
  padding: 16px 22px 14px; left: 50%; right: auto; transform: translateX(-50%);
}
.mm-help h4 { font-size: 14px; margin-bottom: 4px !important; }
.mm-help-grid { display: grid; grid-template-columns: 1fr 1fr; column-gap: 36px; }
.mm-help-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
/* \u952E\u4F4D\u5217\u5728\u6574\u4E2A\u9762\u677F\u91CC\u540C\u5BBD\uFF1A\u6BCF\u7EC4\u7684\u8BF4\u660E\u6587\u5B57\u90FD\u4ECE\u540C\u4E00\u6761\u7AD6\u7EBF\u5F00\u59CB */
.mm-help section { display: grid; grid-template-columns: 128px 1fr; column-gap: 12px; align-content: start; }
.mm-help section h5 { grid-column: 1 / -1; }
.mm-help-foot { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--mm-border); color: var(--mm-muted); font-size: 12px; display: flex; align-items: center; gap: 6px; }
.mm-help h5 {
  margin: 8px 0 4px !important; font-size: 11px !important; font-weight: 600; letter-spacing: .06em; text-transform: uppercase;
  color: var(--mm-muted); padding-bottom: 4px; border-bottom: 1px solid var(--mm-border);
}
.mm-help-row { display: contents; }
.mm-keys { display: flex; align-items: center; gap: 3px; padding: 3px 0; flex-wrap: nowrap; }
.mm-desc { min-width: 0; color: var(--mm-fg); padding: 3px 0; line-height: 18px; align-self: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* \u4E0D\u7528 <kbd>\uFF1ARoam \u5168\u5C40\u628A kbd \u753B\u6210\u5927\u9ED1\u5757 */
.mm-kbd {
  display: inline-block; min-width: 18px; height: 20px; padding: 0 5px; box-sizing: border-box; text-align: center;
  font: 500 11.5px/18px ui-sans-serif, system-ui, -apple-system, sans-serif; color: var(--mm-fg);
  background: var(--mm-node-bg); border: 1px solid var(--mm-border); border-bottom-width: 2px; border-radius: 5px; white-space: nowrap;
}
.mm-or { color: var(--mm-muted); padding: 0 2px; font-size: 11px; }
@media (max-width: 700px) { .mm-help-grid { grid-template-columns: 1fr; } .mm-desc { white-space: normal; } }

.mm-export { width: 260px; padding: 12px; }
.mm-menu-item {
  display: block; width: 100%; text-align: left; border: 0; background: none; color: var(--mm-fg); cursor: pointer;
  padding: 7px 10px; border-radius: 7px; font: inherit;
}
.mm-menu-item:hover { background: var(--mm-border); }
.mm-menu-item b { display: block; font-weight: 600; font-size: 13px; }
.mm-menu-item span { display: block; color: var(--mm-muted); font-size: 12px; margin-top: 1px; }
.mm-note { margin: 8px 10px 2px !important; color: var(--mm-muted); font-size: 11.5px; line-height: 15px; }

/* \u67E5\u627E */
.mm-search {
  position: absolute; right: 16px; top: 60px; z-index: 4; display: flex; align-items: center; gap: 2px;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 10px; padding: 4px 4px 4px 10px;
  box-shadow: 0 8px 28px rgba(0,0,0,0.14); backdrop-filter: blur(8px);
}
.mm-search input {
  width: 200px; border: 0 !important; outline: none !important; box-shadow: none !important; background: transparent !important;
  color: var(--mm-fg); font: inherit; font-size: 13px; padding: 4px 0 !important; margin: 0 !important;
}
.mm-search .mm-count { color: var(--mm-muted); font-size: 12px; min-width: 52px; text-align: right; padding-right: 6px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.mm-search.mm-none .mm-count { color: #e5484d; }

/* \u5C0F\u5730\u56FE */
.mm-minimap {
  position: absolute; right: 16px; bottom: 16px; z-index: 3; padding: 0; border-radius: 10px; overflow: hidden; cursor: pointer;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); box-shadow: 0 4px 18px rgba(0,0,0,0.10); backdrop-filter: blur(6px);
}
.mm-minimap { background: var(--mm-bg, #f6f7f9); }
.mm-minimap canvas { display: block; }
.mm-minimap .mm-mini-view { position: absolute; left: 0; top: 0; }

/* \u6F14\u793A */
.mm-presenting .mm-toolbar, .mm-presenting .mm-minimap, .mm-presenting .mm-panel, .mm-presenting .mm-toast { display: none !important; }
.mm-presenting .mm-viewport { cursor: pointer; }
.mm-presenting .mm-fold { pointer-events: none; }
.mm-presenting .mm-node, .mm-presenting .mm-edges path, .mm-presenting .mm-refs g { transition: opacity .45s ease; }
.mm-presenting .mm-node.mm-dim, .mm-presenting .mm-edges .mm-dim { opacity: .12; }
.mm-presenting .mm-node.mm-focus { box-shadow: 0 0 0 5px color-mix(in srgb, var(--mm-c, var(--mm-sel)) 22%, transparent); }
.mm-hud {
  position: absolute; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 4; display: flex; align-items: center; gap: 2px;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 999px; padding: 3px 6px;
  box-shadow: 0 6px 20px rgba(0,0,0,0.12); opacity: .35; transition: opacity .2s; user-select: none;
}
.mm-hud:hover { opacity: 1; }
.mm-hud .mm-btn { border-radius: 999px; font-size: 16px; }
.mm-hud-n { min-width: 54px; text-align: center; font-size: 12.5px; color: var(--mm-muted); font-variant-numeric: tabular-nums; }
.mm-themes { width: 372px; left: 50%; right: auto; transform: translateX(-50%); }
.mm-theme-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.mm-theme-card {
  border: 2px solid var(--mm-border); border-radius: 10px; padding: 0; overflow: hidden; cursor: pointer;
  background: none; font: inherit; color: var(--mm-fg); text-align: center;
}
.mm-theme-card:hover { border-color: var(--mm-muted); }
.mm-theme-card.mm-on { border-color: var(--mm-sel); }
.mm-theme-card svg { display: block; width: 100%; height: 66px; }
.mm-theme-card span { display: block; padding: 4px 0 5px; font-size: 12px; }
/* Roam \u5168\u5C40\u7ED9 label \u52A0\u7C97\u3001\u52A0\u4E0B\u8FB9\u8DDD\uFF0C\u7ED9 checkbox \u52A0\u5916\u8FB9\u8DDD\uFF1A\u8FD9\u91CC\u5168\u90E8\u91CD\u7F6E\uFF0C\u6846\u548C\u6587\u5B57\u624D\u80FD\u5C45\u4E2D\u5BF9\u9F50 */
.mm-theme-auto {
  margin: 12px 0 0 !important; padding: 0 !important; display: flex !important; align-items: center; gap: 8px;
  font-weight: 400 !important; font-size: 12.5px; line-height: 16px; color: var(--mm-muted); cursor: pointer;
}
.mm-theme-auto input { margin: 0 !important; width: 14px; height: 14px; flex: none; cursor: pointer; accent-color: var(--mm-sel); }
.mm-theme-auto span { display: block; }

/* \u5BFC\u56FE\u6253\u5F00\u65F6\uFF0CRoam \u6302\u5728 body \u4E0A\u7684\u8865\u5168\u83DC\u5355\u3001Blueprint \u5F39\u5C42\u8981\u76D6\u5728\u5BFC\u56FE\u4E0A\u9762 */
body.mm-open > .rm-autocomplete__results, body.mm-open > .bp3-portal,
body.mm-open > .rm-autocomplete__wrapper { z-index: 1001 !important; }
/* portal \u672C\u8EAB\u4E0D\u5B9A\u4F4D\uFF0Cz-index \u4E0D\u751F\u6548\uFF1B\u771F\u6B63\u94FA\u6EE1\u5C4F\u5E55\u7684\u662F\u91CC\u9762\u7684 .bp3-overlay\uFF08\u770B\u56FE\u5F39\u7A97\u3001\u5BF9\u8BDD\u6846\u3001\u901A\u77E5\uFF09\u3002
   Roam \u7684\u770B\u56FE\u5F39\u7A97\u5305\u5728 .roam-lift-modal \u91CC\uFF0C\u4E0D\u662F body \u7684\u76F4\u63A5\u5B50\u5143\u7D20 */
body.mm-open .bp3-portal > .bp3-overlay, body.mm-open .roam-lift-modal { z-index: 1001 !important; }
`;
function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}
function removeStyles() {
  document.getElementById(STYLE_ID)?.remove();
}
function isDarkTheme() {
  const probe = document.querySelector(".roam-body-main") || document.body;
  const m = getComputedStyle(probe).backgroundColor.match(/\d+(\.\d+)?/g);
  if (!m) return false;
  const [r, g, b, a] = m.map(Number);
  if (a === 0) return false;
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

// src/render.js
var esc2 = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
var COMPLEX = /\{\{|!\[|\$\$|```|<iframe|:hiccup|\[\[>\]\]/;
var MARKUP = /[[\]()#*_^~`{}$!:]|https?:/;
function isPlain(text) {
  return !MARKUP.test(text);
}
var TODO = /\{\{\[\[(TODO|DONE)\]\]\}\}|\{\{(TODO|DONE)\}\}/g;
function isComplex(text) {
  return COMPLEX.test(text.replace(TODO, ""));
}
var checkbox = (done) => `<span class="mm-check${done ? " mm-done" : ""}">${done ? "\u2611" : "\u2610"}</span>`;
var pageRef = (title) => `<span data-link-title="${esc2(title)}"><span class="rm-page-ref__brackets">[[</span><span class="rm-page-ref rm-page-ref--link">${esc2(title)}</span><span class="rm-page-ref__brackets">]]</span></span>`;
var tagRef = (title) => `<span data-tag="${esc2(title)}" class="rm-page-ref rm-page-ref--tag">#${esc2(title)}</span>`;
function matchBrackets(text, start) {
  let depth = 0;
  for (let i = start; i < text.length - 1; i++) {
    if (text[i] === "[" && text[i + 1] === "[") {
      depth++;
      i++;
    } else if (text[i] === "]" && text[i + 1] === "]") {
      depth--;
      if (depth === 0) return i;
      i++;
    }
  }
  return -1;
}
var PAIRS = [
  ["**", "strong", "rm-bold"],
  ["__", "em", "rm-italics"],
  ["^^", "span", "rm-highlight"],
  ["~~", "del", "rm-strikethrough"]
];
function renderInline(text, resolveRef2 = () => null, depth = 0) {
  let out = "";
  let i = 0;
  let plain = "";
  const flush = () => {
    out += esc2(plain);
    plain = "";
  };
  while (i < text.length) {
    const rest = text.slice(i);
    if (text[i] === "{") {
      const m = /^\{\{(?:\[\[)?(TODO|DONE)(?:\]\])?\}\}/.exec(rest);
      if (m) {
        flush();
        out += checkbox(m[1] === "DONE");
        i += m[0].length;
        continue;
      }
    }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        flush();
        out += `<code>${esc2(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith("[[")) {
      const end = matchBrackets(text, i);
      if (end > 0) {
        flush();
        out += pageRef(text.slice(i + 2, end));
        i = end + 2;
        continue;
      }
    }
    if (rest.startsWith("#[[")) {
      const end = matchBrackets(text, i + 1);
      if (end > 0) {
        flush();
        out += tagRef(text.slice(i + 3, end));
        i = end + 2;
        continue;
      }
    }
    if (text[i] === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      const m = /^#([^\s#,.!?;:()[\]{}"'`]+)/u.exec(rest);
      if (m) {
        flush();
        out += tagRef(m[1]);
        i += m[0].length;
        continue;
      }
    }
    if (rest.startsWith("((")) {
      const m = /^\(\(([\w-]{9})\)\)/.exec(rest);
      if (m) {
        flush();
        const ref = depth < 2 ? resolveRef2(m[1]) : null;
        const inner = ref == null ? esc2(m[0]) : renderInline(ref, resolveRef2, depth + 1);
        out += `<span class="rm-block-ref" data-uid="${m[1]}"><span>${inner}</span></span>`;
        i += m[0].length;
        continue;
      }
    }
    if (text[i] === "[") {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
      if (m) {
        flush();
        out += `<a class="rm-alias rm-alias--external">${renderInline(m[1], resolveRef2, depth + 1)}</a>`;
        i += m[0].length;
        continue;
      }
    }
    if (text[i] === "h" && /^https?:\/\//.test(rest)) {
      const m = /^https?:\/\/[^\s<>()]+/.exec(rest);
      flush();
      out += `<a class="rm-alias rm-alias--external">${esc2(m[0])}</a>`;
      i += m[0].length;
      continue;
    }
    const pair = PAIRS.find(([mark]) => rest.startsWith(mark));
    if (pair) {
      const [mark, tag, cls] = pair;
      const end = text.indexOf(mark, i + 2);
      if (end > i + 2) {
        flush();
        out += `<${tag} class="${cls}">${renderInline(text.slice(i + 2, end), resolveRef2, depth)}</${tag}>`;
        i = end + 2;
        continue;
      }
    }
    plain += text[i];
    i++;
  }
  flush();
  return out;
}
function plainText(text) {
  return (text || "").replace(/\[\[([^\]]*)\]\]/g, "$1").replace(/#\[\[([^\]]*)\]\]/g, "$1").replace(/\*\*|__|\^\^|~~/g, "").replace(/(^|\s)#(\S+)/g, "$1$2").trim();
}

// src/themes.js
var THEMES = [
  {
    id: "classic",
    name: "Classic",
    dark: false,
    palette: ["#e8590c", "#1c7ed6", "#2f9e44", "#ae3ec9", "#f08c00", "#0c8599", "#d6336c", "#5c7cfa"],
    shapes: { root: "root", l1: "outline", ln: "underline" },
    edges: { root: "curve", other: "curve", width: [2.5, 2, 1.6] }
  },
  {
    id: "fresh",
    name: "Fresh",
    dark: false,
    palette: ["#ff8a65", "#4fc3f7", "#81c784", "#ba68c8", "#ffb74d", "#4db6ac", "#f06292", "#7986cb"],
    shapes: { root: "root", l1: "tint", ln: "plain" },
    edges: { root: "taper", other: "curve", width: [10, 2, 1.6] },
    gap: { rootH: 72, h: 32, v1: 26, v: 8 }
  },
  {
    id: "business",
    name: "Business",
    dark: false,
    palette: ["#2b5797", "#4a7fb5", "#3d8b7d", "#6b6fb5", "#c27c2c", "#5a7d9a", "#8a5a83", "#3f6f9f"],
    shapes: { root: "root", l1: "card", ln: "card" },
    edges: { root: "elbow", other: "elbow", width: [1.6, 1.4, 1.2] },
    gap: { rootH: 56, h: 40, v1: 18, v: 10 }
  },
  {
    id: "midnight",
    name: "Midnight",
    dark: true,
    palette: ["#ff7ab6", "#5cc8ff", "#7cf29c", "#c49bff", "#ffd166", "#38e1d4", "#ff9f68", "#8fa8ff"],
    shapes: { root: "root", l1: "tint", ln: "plain" },
    edges: { root: "curve", other: "curve", width: [2.5, 2, 1.5], glow: true }
  },
  {
    id: "paper",
    name: "Paper",
    dark: false,
    palette: ["#8c3b2e", "#2f5d62", "#6b5b2a", "#5b3f6b", "#9a5b1e", "#3e5c3a", "#7a2f4f", "#334a6b"],
    shapes: { root: "root", l1: "underline", ln: "underline" },
    edges: { root: "curve", other: "curve", width: [2.2, 1.6, 1.2] },
    gap: { rootH: 60, h: 30, v1: 20, v: 8 }
  },
  {
    id: "vivid",
    name: "Vivid",
    dark: false,
    palette: ["#ff5c5c", "#ffa62b", "#1fbf75", "#2d9cdb", "#8e6cef", "#ff5fa2", "#00b8a9", "#f2c94c"],
    shapes: { root: "root", l1: "fill", ln: "underline" },
    edges: { root: "taper", other: "curve", width: [14, 2.6, 2] },
    gap: { rootH: 70, h: 34, v1: 24, v: 9 }
  }
];
var AUTO = "auto";
function getTheme(id, roamIsDark) {
  if (!id || id === AUTO) id = roamIsDark ? "midnight" : "classic";
  return THEMES.find((t) => t.id === id) || THEMES[0];
}
function shapeFor(theme, depth) {
  return depth === 0 ? theme.shapes.root : depth === 1 ? theme.shapes.l1 : theme.shapes.ln;
}
function edgeKind(theme, childDepth) {
  return childDepth === 1 ? theme.edges.root : theme.edges.other;
}
function edgeWidth(theme, childDepth) {
  const w = theme.edges.width;
  return w[Math.min(childDepth - 1, w.length - 1)];
}

// src/view.js
var RENDER_BUDGET_PER_MIN = 200;
var api2 = () => window.roamAlphaAPI;
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var isMac = /Mac|iPhone|iPad/.test(navigator.platform);
var MOD = isMac ? "\u2318" : "Ctrl";
var WATCH_PATTERN = "[:block/uid :block/string :node/title :block/order :block/open {:block/children ...}]";
var K = isMac ? { mod: "\u2318", shift: "\u21E7", alt: "\u2325" } : { mod: "Ctrl", shift: "Shift", alt: "Alt" };
var BATCH_LIMIT = 50;
var PER_BLOCK_MAX = 40;
var SHORTCUT_COLUMNS = [
  [
    ["Create", [
      ["Tab", "New subtopic"],
      ["Enter", "New topic below"],
      [`${K.shift} Enter`, "New topic above"],
      [`${K.mod} ${K.shift} Enter`, "Insert parent topic"],
      [`${K.mod} D`, "Duplicate"]
    ]],
    ["Edit", [
      ["Space / F2", "Edit topic (or double-click)"],
      ["Enter / Esc", "Finish editing"],
      [`${K.mod} Enter`, "Toggle TODO / DONE"],
      ["Click\xA0\u2610", "Tick a task"],
      ["Delete", "Delete topics"],
      [`${K.mod} C / X / V`, "Copy, cut, paste"]
    ]],
    ["Link", [
      ["L", "Link to another topic"],
      ["Click\xA0line", "Select link, Delete removes"]
    ]],
    ["Find & focus", [
      [`${K.mod} F`, "Find in map"],
      [`${K.mod} ]`, "Focus on selected topic"],
      [`${K.mod} [`, "Back out one level"]
    ]]
  ],
  [
    ["Select", [
      ["Arrows", "Move selection"],
      [`${K.shift} Click`, `Add to selection (${K.mod}-click too)`],
      [`${K.shift} Drag`, "Box-select on empty space"],
      [`${K.mod} A`, "Select all"],
      ["Esc", "Back to one topic"]
    ]],
    ["Organize", [
      ["Drag", "Move topics"],
      [`${K.alt} \u2191 / \u2193`, "Move up / down"],
      [`${K.mod} /`, "Collapse / expand"],
      [`${K.mod} \u2191 / \u2193`, "Collapse / expand (as in Roam)"],
      [`${K.mod} Z`, "Undo"],
      [`${K.mod} ${K.shift} Z`, "Redo"]
    ]],
    ["View", [
      [`${K.mod} = / - / 0`, "Zoom in / out / fit"],
      ["Scroll", "Pan the map"],
      ["P", "Present"],
      ["M", "Minimap"],
      ["R", "Show / hide links"],
      ["S", "Style"]
    ]]
  ]
];
var ICONS = {
  search: '<path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.5-3.5"/>',
  refs: '<path d="M3 12c0-5 4-8 9-8"/><path d="M9.5 2.5 12 4l-1.5 2.5"/><circle cx="3" cy="12.5" r="1.3"/>',
  minimap: '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><rect x="8" y="8" width="4.5" height="3.5" rx=".8"/>',
  style: '<path d="M8 1.5a6.5 6.5 0 1 0 0 13c1 0 1.3-.8.9-1.6-.5-.9 0-1.9 1.1-1.9h1.5a3 3 0 0 0 3-3C14.5 4.4 11.6 1.5 8 1.5z"/><circle cx="4.8" cy="7" r=".9"/><circle cx="7.5" cy="4.6" r=".9"/><circle cx="10.8" cy="5.8" r=".9"/>',
  export: '<path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M2.5 11.5v2h11v-2"/>',
  present: '<path d="M5 3.2v9.6L12.5 8z"/>',
  help: '<circle cx="8" cy="8" r="6.5"/><path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4"/><circle cx="8" cy="11.6" r=".5"/>',
  close: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>'
};
var icon = (name) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
var lastCopy = null;
var MindMapView = class {
  constructor(rootUid, { onClose, themeId = AUTO, onThemeChange, prefs = {}, onPrefChange } = {}) {
    this.rootUid = rootUid;
    this.prefs = { minimap: true, refs: true, ...prefs };
    this.onPrefChange = onPrefChange;
    this.sel = /* @__PURE__ */ new Set([rootUid]);
    this.ledger = new UndoLedger();
    this.peekOpen = /* @__PURE__ */ new Set();
    this.rootFolded = false;
    this.peekOpen.add(rootUid);
    this.order = /* @__PURE__ */ new Map();
    this.writing = 0;
    this.ownUntil = 0;
    this.onClose = onClose;
    this.themeId = themeId;
    this.onThemeChange = onThemeChange;
    this.roamDark = isDarkTheme();
    this.theme = getTheme(themeId, this.roamDark);
    this.renderStamps = [];
    this.tree = null;
    this.index = /* @__PURE__ */ new Map();
    this.positions = /* @__PURE__ */ new Map();
    this.sides = /* @__PURE__ */ new Map();
    this.els = /* @__PURE__ */ new Map();
    this.selected = rootUid;
    this.editing = null;
    this.view = { tx: 0, ty: 0, s: 1 };
    this.refreshing = false;
    this.dirty = false;
    this.closed = false;
    this.drag = null;
    this.pan = null;
    this.cleanups = [];
  }
  // ---------------- 生命周期 ----------------
  async open() {
    this.buildDom();
    this.bindEvents();
    await this.refresh();
    if (this.closed) return;
    this.fit(false);
    if (this.view.s < 0.6) {
      const r = this.positions.get(this.rootUid);
      const s = 0.8;
      this.setView({ s, tx: this.viewport.clientWidth / 2 - s * (r.x + r.w / 2), ty: this.viewport.clientHeight / 2 - s * (r.y + r.h / 2) }, false);
    }
    this.select(this.rootUid);
    this.watchCb = () => {
      if (this.editing || !this.writing && Date.now() > this.ownUntil) this.ledger.invalidate();
      this.scheduleRefresh();
    };
    api2().data.addPullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
    this.updateCrumbs();
    this.overlay.focus();
  }
  watchEntity() {
    return `[:block/uid "${this.rootUid}"]`;
  }
  async close() {
    if (this.closed) return;
    await this.commitEdit();
    this.closed = true;
    if (this.watchCb) api2().data.removePullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
    for (const rec of this.els.values()) if (rec.roamRendered) safeUnmount(rec.textEl);
    this.els.clear();
    if (this.presenting) this.stopPresent();
    if (document.fullscreenElement === this.overlay) document.exitFullscreen?.().catch(() => {
    });
    this.minimap?.destroy();
    this.cleanups.splice(0).forEach((fn) => fn());
    this.overlay.remove();
    this.onClose?.();
  }
  buildDom() {
    const o = document.createElement("div");
    o.className = `mm-overlay mm-theme-${this.theme.id}`;
    o.tabIndex = -1;
    o.innerHTML = `
      <div class="mm-toolbar">
        <span class="mm-crumbs"></span><span class="mm-title"></span>
        <span class="mm-sep"></span>
        <button class="mm-btn" data-act="zoom-out" title="Zoom out (${MOD}+-)">\u2212</button>
        <span class="mm-zoom">100%</span>
        <button class="mm-btn" data-act="zoom-in" title="Zoom in (${MOD}+=)">+</button>
        <button class="mm-btn" data-act="fit" title="Fit (${MOD}+0)">Fit</button>
        <span class="mm-sep"></span>
        <button class="mm-btn mm-icon" data-act="search" title="Find (${MOD}+F)">${icon("search")}</button>
        <button class="mm-btn mm-icon" data-act="link" title="Link the selected topic to another topic: click this, then click the target (L)">${icon("refs")}</button>
        <button class="mm-btn mm-icon" data-act="minimap" title="Minimap (M)">${icon("minimap")}</button>
        <button class="mm-btn mm-icon" data-act="theme" title="Style (S)">${icon("style")}</button>
        <button class="mm-btn mm-icon" data-act="export" title="Export">${icon("export")}</button>
        <button class="mm-btn mm-icon" data-act="present" title="Present (P)">${icon("present")}</button>
        <button class="mm-btn mm-icon" data-act="help" title="Shortcuts (?)">${icon("help")}</button>
        <button class="mm-btn mm-icon" data-act="close" title="Close (Esc)">${icon("close")}</button>
      </div>
      <div class="mm-viewport">
        <div class="mm-stage">
          <svg class="mm-edges" width="1" height="1"></svg>
          <svg class="mm-edges mm-refs" width="1" height="1"></svg>
          <div class="mm-nodes"></div>
          <svg class="mm-edges mm-drop-svg" width="1" height="1"></svg>
        </div>
      </div>`;
    document.body.appendChild(o);
    document.body.classList.add("mm-open");
    this.cleanups.push(() => document.body.classList.remove("mm-open"));
    this.overlay = o;
    this.viewport = o.querySelector(".mm-viewport");
    this.stage = o.querySelector(".mm-stage");
    this.svg = o.querySelector(".mm-edges");
    this.dropSvg = o.querySelector(".mm-drop-svg");
    this.nodesEl = o.querySelector(".mm-nodes");
    this.titleEl = o.querySelector(".mm-title");
    this.crumbsEl = o.querySelector(".mm-crumbs");
    this.zoomEl = o.querySelector(".mm-zoom");
    this.refsSvg = o.querySelector(".mm-refs");
    this.minimap = new Minimap(o, (cx, cy) => this.centerOn(cx, cy));
    this.minimap.setVisible(this.prefs.minimap);
    this.syncToggles();
  }
  bindEvents() {
    const on = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this.cleanups.push(() => target.removeEventListener(type, fn, opts));
    };
    on(window, "keydown", (e) => this.onKeyDown(e), true);
    on(this.overlay.querySelector(".mm-toolbar"), "click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") this.close();
      else if (act === "fit") this.fit(true);
      else if (act === "zoom-in") this.zoomBy(1.2);
      else if (act === "zoom-out") this.zoomBy(1 / 1.2);
      else if (act === "help") this.togglePanel("help");
      else if (act === "theme") this.togglePanel("theme");
      else if (act === "export") this.togglePanel("export");
      else if (act === "search") this.openSearch();
      else if (act === "link") this.startLink();
      else if (act === "minimap") this.togglePref("minimap");
      else if (act === "present") this.startPresent();
    });
    on(this.crumbsEl, "click", (e) => {
      const uid = e.target.closest("[data-uid]")?.dataset.uid;
      if (uid) this.setRoot(uid, { selectUid: this.rootUid });
    });
    on(window, "copy", (e) => this.onClipboard(e, "copy"), true);
    on(window, "cut", (e) => this.onClipboard(e, "cut"), true);
    on(window, "paste", (e) => this.onClipboard(e, "paste"), true);
    on(document, "fullscreenchange", () => {
      if (this.presenting?.fullscreen && !document.fullscreenElement) this.stopPresent();
    });
    on(this.viewport, "wheel", (e) => this.onWheel(e), { passive: false });
    on(this.viewport, "pointerdown", (e) => this.onPointerDown(e));
    on(window, "pointermove", (e) => this.onPointerMove(e));
    on(window, "pointerup", (e) => this.onPointerUp(e));
    on(this.viewport, "dblclick", (e) => {
      if (this.presenting || e.target.closest?.(".mm-fold, .mm-ref")) return;
      const uid = this.nodeUidFromEvent(e);
      if (uid && !this.editing) this.startEdit(uid);
    });
    const swallow = (e) => {
      const node = e.target.closest?.(".mm-node");
      if (this.presenting) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!node || node.classList.contains("mm-editing") || e.target.closest(".mm-fold")) return;
      if (!this.presenting && e.target.closest(".mm-check, .check-container")) {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === "click") this.toggleCheck(node.dataset.uid);
        return;
      }
      if (e.target.tagName === "IMG" && Date.now() - (this.dragEndedAt || 0) > 300) return;
      e.preventDefault();
      e.stopPropagation();
    };
    on(this.nodesEl, "click", swallow, true);
    on(this.nodesEl, "mousedown", swallow, true);
    on(window, "resize", () => {
      if (this.presenting) this.showSlide(this.presenting.i);
      else this.applyView();
    });
  }
  // ---------------- 同步与渲染 ----------------
  scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), 16);
  }
  async refresh() {
    if (this.closed) return;
    if (this.refreshing) {
      this.dirty = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.dirty = false;
        try {
          await this.refreshOnce();
        } catch (err) {
          console.error("[mindmap] refresh failed", err);
        }
      } while (this.dirty && !this.closed);
    })();
    await this.refreshing;
    this.refreshing = false;
    if (!this.writing) this.busy = false;
  }
  async refreshOnce() {
    const T = { t0: performance.now() };
    const tree = loadTree(this.rootUid);
    T.load = performance.now();
    if (!tree) {
      this.toast("This block no longer exists.");
      await sleep(800);
      return this.close();
    }
    const sig = signature(tree, this.editing?.uid);
    if (sig === this.lastSig && !this.forceRelayout) return;
    this.lastSig = sig;
    this.forceRelayout = false;
    if (tree.isPage) tree.open = !this.rootFolded;
    if (this.peekOpen.size) {
      const peek = (n) => {
        if (this.peekOpen.has(n.uid)) {
          if (n.open) this.peekOpen.delete(n.uid);
          else n.open = n.peek = true;
        }
        n.children.forEach(peek);
      };
      peek(tree);
    }
    this.tree = tree;
    this.index = indexTree(tree);
    this.order = docOrder(tree);
    this.titleEl.textContent = plainText(tree.text) || "Untitled";
    const visible = [];
    const walk2 = (n, depth) => {
      visible.push(n);
      if (n.open) n.children.forEach((c) => walk2(c, depth + 1));
    };
    walk2(tree, 0);
    const visibleSet = new Set(visible.map((n) => n.uid));
    for (const [uid, rec] of this.els) {
      if (!visibleSet.has(uid)) {
        if (this.editing?.uid === uid) await this.commitEdit({ refresh: false });
        if (rec.roamRendered) safeUnmount(rec.textEl);
        rec.el.remove();
        this.els.delete(uid);
      }
    }
    const renders = [];
    const frag = document.createDocumentFragment();
    for (const n of visible) {
      let rec = this.els.get(n.uid);
      if (!rec) {
        const el = document.createElement("div");
        el.className = "mm-node mm-measuring";
        el.dataset.uid = n.uid;
        const textEl = document.createElement("div");
        textEl.className = "mm-text";
        const editEl = document.createElement("div");
        editEl.className = "mm-edit";
        el.append(textEl, editEl);
        frag.appendChild(el);
        rec = { el, textEl, editEl, foldEl: null, text: null, shape: null };
        this.els.set(n.uid, rec);
      }
      if (rec.text !== n.text && this.editing?.uid !== n.uid) {
        rec.text = n.text;
        const p = this.renderText(rec, n);
        if (p) renders.push(p);
      }
    }
    this.nodesEl.appendChild(frag);
    T.dom = performance.now();
    await Promise.all(renders);
    T.render = performance.now();
    T.renders = renders.length;
    if (this.closed) return;
    const depthOf = (uid) => this.index.get(uid).depth;
    for (const n of visible) {
      const rec = this.els.get(n.uid);
      const d = depthOf(n.uid);
      const cls = `mm-node mm-d${d > 1 ? "n" : d} mm-s-${shapeFor(this.theme, d)}`;
      if (rec.cls !== cls) {
        rec.el.classList.remove(...(rec.cls || "mm-node").split(" "));
        rec.el.classList.add(...cls.split(" "));
        rec.cls = cls;
      }
      const hidden = !n.open && n.children.length > 0;
      if (hidden && !rec.foldEl) {
        rec.foldEl = document.createElement("div");
        rec.foldEl.className = "mm-fold";
        rec.foldEl.title = "Expand";
        rec.foldEl.addEventListener("click", (e) => {
          e.stopPropagation();
          this.toggleFold(n.uid);
        });
        rec.el.appendChild(rec.foldEl);
      } else if (!hidden && rec.foldEl) {
        rec.foldEl.remove();
        rec.foldEl = null;
      }
      if (rec.foldEl) rec.foldEl.textContent = String(countSubtree(n) - 1);
    }
    T.classes = performance.now();
    this.relayout(T);
    T.end = performance.now();
    this.timings = {
      nodes: visible.length,
      renders: T.renders,
      load: Math.round(T.load - T.t0),
      dom: Math.round(T.dom - T.load),
      render: Math.round(T.render - T.dom),
      classes: Math.round(T.classes - T.render),
      measure: Math.round(T.measure - T.classes),
      layout: Math.round(T.layout - T.measure),
      paint: Math.round(T.end - T.layout),
      total: Math.round(T.end - T.t0)
    };
    for (const u of this.sel) if (!visibleSet.has(u)) this.sel.delete(u);
    if (!this.index.has(this.selected) || !visibleSet.has(this.selected)) {
      this.select(this.nearestVisibleAncestor(this.selected, visibleSet));
    } else {
      this.sel.add(this.selected);
      this.markSelected();
    }
    if (this.search) this.markSearch();
    if (this.linkSel && !this.refsSvg.querySelector(`g[data-from="${this.linkSel.from}"][data-to="${this.linkSel.to}"]`)) this.linkSel = null;
  }
  /**
   * 渲染节点文字。三档：纯文本直接 textContent；常见 Roam 语法用自带的 renderInline；
   * 只有 {{组件}}、图片、LaTeX 这类才调 renderString（计入 Roam 限额，有预算）。
   * 同步完成时返回 undefined，只有走 renderString 才返回 Promise。
   */
  renderText(rec, node) {
    if (rec.roamRendered) {
      safeUnmount(rec.textEl);
      rec.textEl = freshEl(rec.textEl, "mm-text");
      rec.roamRendered = false;
    }
    const text = node.text || "";
    if (node.isPage || isPlain(text)) {
      rec.textEl.textContent = text;
      return;
    }
    if (isComplex(text) && this.takeRenderBudget()) {
      rec.roamRendered = true;
      rec.textEl.textContent = "";
      return api2().ui.components.renderString({ el: rec.textEl, string: text }).then(() => this.watchImages(rec.textEl)).catch(() => {
        rec.textEl.innerHTML = renderInline(text, resolveRef);
      });
    }
    rec.textEl.innerHTML = renderInline(text, resolveRef);
  }
  /** 图片加载完尺寸才确定：加载（或失败）后合并成一帧重排，避免和相邻主题重叠。 */
  watchImages(el) {
    for (const img of el.querySelectorAll("img")) {
      if (img.complete) continue;
      const done = () => {
        if (this.closed || this.imgFrame) return;
        this.imgFrame = requestAnimationFrame(() => {
          this.imgFrame = 0;
          if (!this.closed) this.relayout();
        });
      };
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", done, { once: true });
    }
  }
  takeRenderBudget() {
    const now = Date.now();
    while (this.renderStamps.length && now - this.renderStamps[0] > 6e4) this.renderStamps.shift();
    if (this.renderStamps.length >= RENDER_BUDGET_PER_MIN) return false;
    this.renderStamps.push(now);
    return true;
  }
  /** 只重新测量 + 布局 + 画线（编辑时文本变化、折叠时用）。 */
  relayout(T = {}) {
    if (!this.tree) return;
    const sizes = /* @__PURE__ */ new Map();
    for (const [uid, rec] of this.els) sizes.set(uid, { w: rec.el.offsetWidth, h: rec.el.offsetHeight });
    T.measure = performance.now();
    const theme = this.theme;
    if (this.animateNext) {
      this.animateNext = false;
      this.stage.classList.add("mm-animate");
      clearTimeout(this.animTimer);
      this.animTimer = setTimeout(() => this.stage.classList.remove("mm-animate"), 320);
    }
    const { positions, sides } = layout(this.tree, (uid) => sizes.get(uid) || { w: 40, h: 24 }, this.sides, theme.gap);
    T.layout = performance.now();
    this.positions = positions;
    this.sides = sides;
    const palette = theme.palette;
    const bottom = (depth) => shapeFor(theme, depth) === "underline";
    const paths = [];
    for (const [uid, p] of positions) {
      const rec = this.els.get(uid);
      if (!rec) continue;
      const tf = `translate(${p.x}px, ${p.y}px)`;
      if (rec.tf !== tf) {
        rec.el.style.transform = tf;
        rec.tf = tf;
      }
      const color = p.depth === 0 ? palette[0] : palette[p.branch % palette.length];
      if (rec.color !== color) {
        rec.el.style.setProperty("--mm-c", color);
        rec.color = color;
      }
      if (rec.side !== p.side) {
        rec.el.classList.toggle("mm-left", p.side < 0);
        rec.side = p.side;
      }
      if (rec.measuring !== false) {
        rec.el.classList.remove("mm-measuring");
        rec.measuring = false;
      }
      if (rec.foldEl) {
        rec.foldEl.classList.toggle("mm-right", p.side >= 0);
        rec.foldEl.classList.toggle("mm-left", p.side < 0);
      }
      if (p.parentUid) {
        const kind = edgeKind(theme, p.depth);
        const width = edgeWidth(theme, p.depth);
        const { d, filled } = edgePath(positions.get(p.parentUid), p, { kind, width, bottom });
        paths.push(filled ? `<path data-c="${uid}" d="${d}" fill="${color}"/>` : `<path data-c="${uid}" d="${d}" fill="none" stroke="${color}" stroke-width="${width}"/>`);
      }
    }
    this.svg.innerHTML = paths.join("");
    this.drawRefs();
    if (this.drag?.active) this.markDragSource(true);
    if (this.presenting) this.applyPresentDims();
    this.drawMinimap();
  }
  /** 块引用连线：((uid)) / {{embed: ((uid))}} 指向的块也在图上（且可见）时，画一条带箭头的虚线。 */
  drawRefs() {
    if (!this.prefs.refs || !this.index) {
      this.refsSvg.innerHTML = "";
      return;
    }
    const out = [];
    for (const [uid, p] of this.positions) {
      const node = this.index.get(uid)?.node;
      if (!node || node.isPage || !node.text.includes("((")) continue;
      for (const to of extractRefs(node.text)) {
        const q = this.positions.get(to);
        if (!q || to === uid) continue;
        const { d, arrow } = refPath(p, q, this.refClear(p, q));
        const c = this.els.get(uid)?.color || "var(--mm-muted)";
        const on = this.linkSel && this.linkSel.from === uid && this.linkSel.to === to ? " mm-ref-on" : "";
        out.push(`<g data-from="${uid}" data-to="${to}" class="mm-ref${on}"><path class="mm-ref-hit" d="${d}" fill="none" stroke="transparent" stroke-width="12"/><path class="mm-ref-line" d="${d}" fill="none" stroke="${c}" stroke-width="1.6" stroke-dasharray="6 4"/><path d="${arrow}" fill="${c}"/></g>`);
      }
    }
    this.refsSvg.innerHTML = out.join("");
  }
  /** 两个主题在同一侧时，算出连线要绕到的外侧 x（越过两者之间所有主题），避免压字。 */
  refClear(p, q) {
    if (!p.side || p.side !== q.side) return null;
    const y1 = Math.min(p.y, q.y), y2 = Math.max(p.y + p.h, q.y + q.h);
    let x = p.side > 0 ? Math.max(p.x + p.w, q.x + q.w) : Math.min(p.x, q.x);
    for (const r of this.positions.values()) {
      if (r.y + r.h < y1 || r.y > y2 || r.side !== p.side) continue;
      x = p.side > 0 ? Math.max(x, r.x + r.w) : Math.min(x, r.x);
    }
    return { side: p.side, x: x + p.side * 28 };
  }
  /** 缩略图：布局稳定后（节点动画结束）才重画底图；视口框每次都重画。 */
  drawMinimap(full = true) {
    if (!this.minimap?.visible || !this.positions?.size || this.presenting) return;
    if (full) {
      clearTimeout(this.miniTimer);
      this.miniTimer = setTimeout(() => this.drawMinimapBase(), this.stage.classList.contains("mm-animate") ? 320 : 60);
    }
    this.drawMinimapView();
  }
  drawMinimapBase() {
    if (!this.minimap?.visible || !this.positions?.size || this.presenting || !this.overlay.isConnected) return;
    if (this.positions.size <= SCENE_LIMIT) {
      this.minimap.drawScene(this.exportScene());
    } else {
      const colors = /* @__PURE__ */ new Map();
      for (const [uid, rec] of this.els) colors.set(uid, rec.color);
      this.minimap.drawSimple(this.positions, colors, { frame: this.selColor() });
    }
    this.drawMinimapView();
  }
  drawMinimapView() {
    this.minimap.drawView(this.view, this.viewport.clientWidth, this.viewport.clientHeight, this.selColor());
  }
  selColor() {
    return getComputedStyle(this.overlay).getPropertyValue("--mm-sel").trim() || "#2f80ed";
  }
  centerOn(cx, cy) {
    const { s } = this.view;
    this.setView({ s, tx: this.viewport.clientWidth / 2 - s * cx, ty: this.viewport.clientHeight / 2 - s * cy }, false);
  }
  togglePref(key) {
    this.prefs[key] = !this.prefs[key];
    this.onPrefChange?.(key, this.prefs[key]);
    if (key === "minimap") {
      this.minimap.setVisible(this.prefs.minimap);
      this.drawMinimap();
    } else if (key === "refs") this.drawRefs();
    this.syncToggles();
    if (key === "refs" && this.prefs.refs) {
      const n = this.refsSvg.querySelectorAll("g[data-from]").length;
      this.toast(n ? `Showing ${n} link${n > 1 ? "s" : ""}` : "No links yet. Select a topic, press L, then click the topic to link to.");
      return;
    }
    this.toast(`${key === "refs" ? "Links" : "Minimap"} ${this.prefs[key] ? "on" : "off"}`);
  }
  syncToggles() {
    for (const k of ["minimap", "refs"]) this.overlay.querySelector(`[data-act="${k}"]`)?.classList.toggle("mm-active", !!this.prefs[k]);
  }
  nearestVisibleAncestor(uid, visibleSet) {
    let cur = this.index.get(uid);
    while (cur) {
      if (visibleSet.has(cur.node.uid)) return cur.node.uid;
      cur = cur.parent ? this.index.get(cur.parent.uid) : null;
    }
    return this.rootUid;
  }
  // ---------------- 选择与视图 ----------------
  /** 单选（清掉多选）。 */
  select(uid, { reveal = true } = {}) {
    this.selected = uid;
    this.sel = /* @__PURE__ */ new Set([uid]);
    this.markSelected();
    if (reveal) this.reveal(uid);
  }
  /** ⇧/⌘ 点击：加入或移出多选；主选中跟着走。 */
  toggleSelect(uid) {
    if (this.sel.has(uid) && this.sel.size > 1) {
      this.sel.delete(uid);
      if (this.selected === uid) this.selected = [...this.sel].pop();
    } else {
      this.sel.add(uid);
      this.selected = uid;
    }
    this.markSelected();
  }
  selectMany(uids, primary = uids[0]) {
    if (!uids.length) return;
    this.sel = new Set(uids);
    this.selected = primary;
    this.markSelected();
  }
  markSelected() {
    for (const [uid, rec] of this.els) {
      const on = this.sel.has(uid) && !this.editing && !this.presenting;
      rec.el.classList.toggle("mm-selected", on);
      rec.el.classList.toggle("mm-multi", on && this.sel.size > 1);
    }
  }
  /** 当前要操作的主题：多选归一化（去根、去被祖先覆盖的），文档顺序。 */
  targets() {
    return topmost(this.index, this.sel, this.rootUid, this.order);
  }
  /** 同一帧内多次 setView（滚轮、拖动一帧能来好几个事件）只写一次 DOM。 */
  applyView() {
    if (this.viewFrame) return;
    this.viewFrame = requestAnimationFrame(() => {
      this.viewFrame = 0;
      const { tx, ty, s } = this.view;
      this.stage.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
      this.zoomEl.textContent = `${Math.round(s * 100)}%`;
      if (this.minimap?.visible && !this.presenting) this.drawMinimapView();
    });
  }
  bounds() {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const p of this.positions.values()) {
      x1 = Math.min(x1, p.x - 30);
      y1 = Math.min(y1, p.y);
      x2 = Math.max(x2, p.x + p.w + 30);
      y2 = Math.max(y2, p.y + p.h);
    }
    return { x1, y1, x2, y2 };
  }
  fit(animate) {
    const vw = this.viewport.clientWidth;
    const vh = this.viewport.clientHeight;
    const b = this.bounds();
    if (!isFinite(b.x1)) return;
    const s = Math.min(1, (vw - 80) / (b.x2 - b.x1), (vh - 120) / (b.y2 - b.y1));
    this.setView({ s, tx: vw / 2 - s * (b.x1 + b.x2) / 2, ty: vh / 2 + 20 - s * (b.y1 + b.y2) / 2 }, animate);
  }
  setView(v, animate) {
    this.view = v;
    this.stage.style.transition = animate ? "transform .18s ease-out" : "";
    this.applyView();
  }
  zoomBy(f, cx = this.viewport.clientWidth / 2, cy = this.viewport.clientHeight / 2) {
    const { tx, ty, s } = this.view;
    const ns = Math.min(3, Math.max(0.15, s * f));
    const k = ns / s;
    this.setView({ s: ns, tx: cx - (cx - tx) * k, ty: cy - (cy - ty) * k }, false);
  }
  /** 选中节点滚出视口时，最小平移把它带回来。 */
  reveal(uid) {
    const p = this.positions.get(uid);
    if (!p) return;
    const { tx, ty, s } = this.view;
    const vw = this.viewport.clientWidth;
    const vh = this.viewport.clientHeight;
    const m = 60;
    const left = tx + p.x * s, right = tx + (p.x + p.w) * s;
    const top = ty + p.y * s, bottom = ty + (p.y + p.h) * s;
    let dx = 0, dy = 0;
    if (left < m) dx = m - left;
    else if (right > vw - m) dx = vw - m - right;
    if (top < m + 50) dy = m + 50 - top;
    else if (bottom > vh - m) dy = vh - m - bottom;
    if (dx || dy) this.setView({ s, tx: tx + dx, ty: ty + dy }, true);
  }
  // ---------------- 编辑 ----------------
  async startEdit(uid) {
    const entry = this.index.get(uid);
    const rec = this.els.get(uid);
    if (!entry || !rec) return;
    if (entry.node.isPage) {
      this.toast("Rename the page from its title in Roam.");
      return;
    }
    await this.commitEdit({ refresh: false });
    this.select(uid);
    const ed = { uid, before: entry.node.text };
    this.editing = ed;
    rec.el.classList.add("mm-editing");
    this.markSelected();
    const cancelled = async () => {
      if (this.editing === ed) return false;
      await this.endRoamEdit(rec, uid);
      return true;
    };
    await api2().ui.components.renderBlock({ uid, el: rec.editEl, "open?": false });
    if (await cancelled()) return;
    await this.focusEditor(uid, rec, (entry.node.text || "").length);
    if (await cancelled()) return;
    const ro = new ResizeObserver(() => this.relayout());
    ro.observe(rec.el);
    this.editing.ro = ro;
    const mo = new MutationObserver(() => {
      clearTimeout(this.editing?.checkTimer);
      if (!this.editing) return;
      this.editing.checkTimer = setTimeout(() => {
        if (this.editing?.uid !== uid || rec.editEl.querySelector("textarea")) return;
        if (api2().ui.getFocusedBlock()?.["block-uid"] === uid) return;
        if (this.editing.reenter != null) {
          const caret = this.editing.reenter;
          this.editing.reenter = null;
          if (document.querySelector(".block-highlight-blue")) this.dispatchEscape(document.body);
          this.focusEditor(uid, rec, caret);
        } else {
          this.commitEdit();
        }
      }, 120);
    });
    mo.observe(rec.editEl, { childList: true, subtree: true });
    this.editing.mo = mo;
    this.relayout();
  }
  async focusEditor(uid, rec, caret) {
    const input = await waitFor(() => rec.editEl.querySelector(`[id^="block-input-"][id$="-${uid}"]`), 1500);
    if (!input) return;
    const windowId = input.id.slice("block-input-".length, -(uid.length + 1));
    await api2().ui.setBlockFocusAndSelection({
      location: { "block-uid": uid, "window-id": windowId },
      selection: { start: caret, end: caret }
    });
  }
  async commitEdit({ refresh = true } = {}) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    this.editEndedAt = Date.now();
    clearTimeout(ed.checkTimer);
    ed.ro?.disconnect();
    ed.mo?.disconnect();
    const rec = this.els.get(ed.uid);
    const typed = rec?.el.querySelector("textarea")?.value;
    if (rec) {
      await this.endRoamEdit(rec, ed.uid);
      rec.el.classList.remove("mm-editing");
      rec.text = null;
    }
    const after = freshText(ed.uid);
    if (after !== ed.before || typed != null && typed !== ed.before) this.ledger.invalidate();
    this.lastSig = null;
    this.overlay.focus();
    if (refresh) await this.refresh();
    this.markSelected();
  }
  /**
   * 结束 Roam 对这个块的编辑并卸载编辑器。唯一可靠的方式（2026-12-14 实测）：
   * textarea.blur() 不会结束——Roam 的焦点状态还留着，变成"死焦点"，之后按键会错乱；
   * 在 textarea 上派发 Esc = Roam 正常退出编辑（文本保存），但会把块留在蓝色选中态；
   * 再在 body 上派发一次 Esc 清掉选中，否则 Roam 会把 Backspace/⌘X 作用到这个块上。
   */
  async endRoamEdit(rec, uid) {
    const ta = rec.editEl.querySelector("textarea");
    if (ta) {
      this.dispatchEscape(ta);
      await waitFor(() => api2().ui.getFocusedBlock()?.["block-uid"] !== uid, 500);
    }
    if (document.querySelector(".block-highlight-blue")) this.dispatchEscape(document.body);
    safeUnmount(rec.editEl);
    rec.editEl = freshEl(rec.editEl, "mm-edit");
  }
  dispatchEscape(target) {
    this.synthetic = true;
    try {
      target.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true
      }));
    } finally {
      this.synthetic = false;
    }
  }
  // ---------------- 写操作 ----------------
  /**
   * 执行一次导图操作：里面每个 Roam 写入用 w(() => …) 包起来计数，结束后记入撤销账本，
   * ⌘Z 一次撤掉整组。中途失败也按实际成功的步数记账。
   */
  /** 上一次写入还没落地（本地索引是旧的）：这时再写可能是空操作或基于旧文本，撤销账本会对不上。 */
  blocked() {
    return !!(this.busy || this.writing);
  }
  async run(fn) {
    this.busy = true;
    this.writing++;
    let steps = 0;
    const w = async (thunk) => {
      const r = await thunk();
      steps++;
      return r;
    };
    try {
      return await fn(w);
    } catch (err) {
      console.error("[mindmap] write failed", err);
      this.toast("Something went wrong; part of the change may not have been applied.");
    } finally {
      this.ledger.record(steps);
      this.writing--;
      if (!steps && !this.writing) this.busy = false;
      this.ownUntil = Date.now() + 800;
    }
  }
  tooMany(n) {
    if (n <= BATCH_LIMIT) return false;
    this.toast(`That\u2019s ${n} topics. Roam can undo at most ${BATCH_LIMIT} steps, so please do ${BATCH_LIMIT} or fewer at a time.`);
    return true;
  }
  /** 插入一组子树要几次写入：小的逐块建（内容一字不差），大的一次 fromMarkdown。null = 太大且内容会被 fromMarkdown 改写。 */
  insertCost(trees) {
    const n = countTrees(trees);
    if (n <= PER_BLOCK_MAX) return n;
    return markdownSafe(trees) ? 1 : null;
  }
  async insertTrees(w, parentUid, order, trees) {
    if (countTrees(trees) <= PER_BLOCK_MAX) return this.createTrees(w, parentUid, order, trees);
    const r = await w(() => api2().data.block.fromMarkdown({ location: { "parent-uid": parentUid, order }, "markdown-string": toOutline(trees) }));
    return r?.uids || [];
  }
  /** 粘贴 / 复制主题前检查写入次数；不行就提示并返回 false。 */
  checkInsert(groups, extra = 0) {
    let total = extra;
    for (const trees of groups) {
      const c = this.insertCost(trees);
      if (c == null) {
        this.toast(`That\u2019s ${countTrees(trees)} topics, and some start with #, -, tabs or spaces that Roam would change in one step. Please do ${PER_BLOCK_MAX} or fewer at a time.`);
        return false;
      }
      total += c;
    }
    return !this.tooMany(total);
  }
  async addChild(parentUid) {
    const e = this.index.get(parentUid);
    if (!e) return;
    const uid = await this.run(async (w) => {
      if (!e.node.open) await this.expand(w, e.node);
      return w(() => createBlock(parentUid, "last"));
    });
    if (uid) await this.afterCreate(uid);
  }
  async addSibling(uid, after) {
    const e = this.index.get(uid);
    if (!e) return;
    if (!e.parent) return this.addChild(uid);
    const newUid = await this.run((w) => w(() => createBlock(e.parent.uid, after ? e.index + 1 : e.index)));
    if (!newUid) return;
    if (e.depth === 1) this.sides.set(newUid, this.sides.get(uid));
    await this.afterCreate(newUid);
  }
  async afterCreate(uid) {
    this.selected = uid;
    this.sel = /* @__PURE__ */ new Set([uid]);
    await this.refresh();
    await this.startEdit(uid);
  }
  async deleteSelected() {
    const targets = this.targets();
    if (!targets.length) {
      this.toast("The central topic can\u2019t be deleted here.");
      return;
    }
    if (this.tooMany(targets.length)) return;
    const gone = /* @__PURE__ */ new Set();
    for (const u of targets) subtreeUids(this.index, u).forEach((x) => gone.add(x));
    const first = this.index.get(targets[0]);
    const sibs = first.parent.children;
    const next = sibs.slice(first.index + 1).find((c) => !gone.has(c.uid))?.uid || sibs.slice(0, first.index).reverse().find((c) => !gone.has(c.uid))?.uid || first.parent.uid;
    await this.run(async (w) => {
      for (const u of targets) await w(() => deleteBlock(u));
    });
    this.selected = next;
    this.sel = /* @__PURE__ */ new Set([next]);
    await this.refresh();
    this.select(next);
    const n = gone.size;
    this.toast(`Deleted ${n} topic${n > 1 ? "s" : ""} \xB7 ${MOD}+Z to undo`);
  }
  /** 写一个主题的折叠状态。页面（只会是中心主题）没有 open，只改导图自己的状态，不写 Roam。 */
  async setFold(w, node, open) {
    if (node.isPage) {
      this.rootFolded = !open;
      this.forceRelayout = true;
      return;
    }
    await w(() => setOpen(node.uid, open));
  }
  expand(w, node) {
    return this.setFold(w, node, true);
  }
  /** 折叠/展开。force 不传时切换（⌘/），传 false/true 时只收起/只展开（Roam 原生的 ⌘↑ / ⌘↓）。 */
  async toggleFold(uid, force) {
    if (this.blocked()) return;
    const e = this.index.get(uid);
    if (!e || !e.node.children.length) return;
    const many = this.sel.size > 1 && this.sel.has(uid);
    if (!many && force !== void 0 && e.node.open === force) return;
    if (e.node.peek && !many) {
      this.peekOpen.delete(uid);
      this.forceRelayout = true;
      return this.refresh();
    }
    let list = [uid];
    if (many) {
      list = this.targets();
      if (this.sel.has(this.rootUid)) list = [this.rootUid, ...list];
      list = list.filter((u) => this.index.get(u)?.node.children.length);
    }
    if (this.tooMany(list.length)) return;
    const open = force ?? !e.node.open;
    await this.run(async (w) => {
      for (const u of list) {
        const n = this.index.get(u).node;
        if (n.peek) {
          if (!open) this.peekOpen.delete(u);
        } else if (n.open !== open) await this.setFold(w, n, open);
      }
    });
    this.forceRelayout = true;
    await this.refresh();
  }
  async shift(delta) {
    const plan = planShift(this.index, this.selected, delta);
    if (!plan) return;
    await this.run((w) => w(() => reorderChildren(plan.parentUid, plan.uids)));
    await this.refresh();
    this.reveal(this.selected);
  }
  async undoRedo(redo) {
    const { steps } = redo ? this.ledger.takeRedo() : this.ledger.takeUndo();
    this.writing++;
    try {
      for (let i = 0; i < steps; i++) await (redo ? api2().data.redo() : api2().data.undo());
    } finally {
      this.writing--;
      this.ownUntil = Date.now() + 800;
    }
    await this.refresh();
  }
  /** ⌘Enter：无 → TODO → DONE → 无。多选时都切到主选中的下一个状态。 */
  async cycleTodo() {
    const uids = [...this.sel].filter((u) => this.index.get(u) && !this.index.get(u).node.isPage);
    if (!uids.length) return this.toast("Pages can\u2019t be tasks.");
    if (this.tooMany(uids.length)) return;
    const primary = this.index.get(this.selected)?.node.isPage ? uids[0] : this.selected;
    const next = nextTodo(todoState(this.index.get(primary).node.text));
    await this.run(async (w) => {
      for (const u of uids) {
        const text = freshText(u) ?? this.index.get(u).node.text;
        const t = setTodo(text, next);
        if (t !== text) await w(() => updateString(u, t));
      }
    });
    await this.refresh();
  }
  /** 点复选框：TODO ⇄ DONE。 */
  async toggleCheck(uid) {
    if (this.blocked()) return;
    const text = freshText(uid);
    if (text == null) return;
    const st = todoState(text);
    if (st === "none") return;
    const t = setTodo(text, st === "todo" ? "done" : "todo");
    if (t === text) return;
    await this.run((w) => w(() => updateString(uid, t)));
    await this.refresh();
  }
  /** 按树结构创建（子树逐个 create，生成新 uid）。返回顶层新块的 uid。 */
  async createTrees(w, parentUid, order, trees) {
    const made = [];
    let o = order;
    for (const t of trees) {
      const uid = await w(() => createBlock(parentUid, o, t.text));
      if (typeof o === "number") o++;
      made.push(uid);
      if (t.children?.length) await this.createTrees(w, uid, "last", t.children);
    }
    return made;
  }
  onClipboard(e, kind) {
    if (this.closed || this.editing || this.presenting) return;
    const t = e.target;
    if (t?.tagName === "TEXTAREA" || t?.tagName === "INPUT" || t?.isContentEditable) return;
    if (document.querySelector(".bp3-portal .bp3-overlay-open > .bp3-overlay-backdrop")) return;
    e.preventDefault();
    const repeat = this.clipRepeat;
    this.clipRepeat = false;
    if (kind !== "copy" && (repeat || this.blocked())) return;
    e.stopImmediatePropagation();
    if (kind === "paste") return this.paste(e.clipboardData?.getData("text/plain") || "");
    const targets = this.sel.has(this.rootUid) && this.sel.size === 1 ? [this.rootUid] : this.targets();
    const trees = targets.map((u) => snapshot(this.index.get(u).node));
    const text = toOutline(trees);
    e.clipboardData?.setData("text/plain", text);
    lastCopy = { text, trees };
    const n = countTrees(trees);
    if (kind === "cut") {
      if (targets[0] === this.rootUid) return this.toast("Copied. The central topic can\u2019t be cut.");
      return this.deleteSelected();
    }
    this.toast(`Copied ${n} topic${n > 1 ? "s" : ""}`);
  }
  /** 粘贴为主选中主题的子主题。导图里复制的原样还原；外部文本按缩进拆成主题。 */
  async paste(text) {
    const parentUid = this.selected;
    const e = this.index.get(parentUid);
    if (!e) return;
    const trees = lastCopy && lastCopy.text === text ? lastCopy.trees : parseOutline(text);
    if (!trees.length) return this.toast("Nothing to paste");
    if (!this.checkInsert([trees], 1)) return;
    const made = await this.run(async (w) => {
      if (!e.node.open && !e.node.peek) await this.expand(w, e.node);
      return this.insertTrees(w, parentUid, "last", trees);
    });
    if (!made?.length) return;
    if (e.depth === 0) for (const u of made) this.sides.delete(u);
    await this.refresh();
    this.selectMany(made);
    this.reveal(made[0]);
  }
  /** ⌘D：复制选中的主题（连同子主题）到它自己后面。 */
  async duplicate() {
    const targets = this.targets();
    if (!targets.length) return;
    const trees = targets.map((u) => snapshot(this.index.get(u).node));
    if (!this.checkInsert(trees.map((t) => [t]))) return;
    const made = await this.run(async (w) => {
      const out = [];
      for (let i = targets.length - 1; i >= 0; i--) {
        const en = this.index.get(targets[i]);
        const [uid] = await this.insertTrees(w, en.parent.uid, en.index + 1, [trees[i]]);
        if (en.depth === 1) this.sides.set(uid, this.sides.get(targets[i]));
        out.unshift(uid);
      }
      return out;
    });
    if (!made?.length) return;
    await this.refresh();
    this.selectMany(made);
  }
  /** ⌘⇧Enter：在选中主题（同一父主题下的）上面插入一个父主题。 */
  async insertParent() {
    const targets = this.targets();
    if (!targets.length) return this.toast("The central topic can\u2019t get a parent here.");
    const first = this.index.get(targets[0]);
    const parentUid = first.parent.uid;
    const group = targets.filter((u) => this.index.get(u).parent.uid === parentUid);
    if (this.tooMany(group.length + 1)) return;
    const uid = await this.run(async (w) => {
      const nu = await w(() => createBlock(parentUid, first.index));
      for (const u of group) await w(() => moveBlock(u, nu, "last"));
      return nu;
    });
    if (!uid) return;
    if (first.depth === 1) this.sides.set(uid, this.sides.get(targets[0]));
    this.animateNext = true;
    await this.afterCreate(uid);
  }
  // ---------------- 连线（块引用）----------------
  linkError(from, to) {
    const a = this.index.get(from)?.node, b = this.index.get(to)?.node;
    if (!a || !b) return "Pick a topic on this map.";
    if (a.isPage) return "The page title can\u2019t hold a link. Start from another topic.";
    if (b.isPage) return "Pages can\u2019t be linked to. Pick another topic.";
    if (from === to) return "Pick a different topic.";
    if (extractRefs(a.text).includes(to)) return "These topics are already linked.";
    return null;
  }
  /** 进入连线模式：从主选中主题拉出一条虚线，点另一个主题完成。 */
  startLink() {
    if (this.presenting || this.editing) return;
    const from = this.selected;
    if (!from || this.index.get(from)?.node.isPage) return this.toast("Select the topic to link from first.");
    this.togglePanel(null);
    this.selectLink(null);
    this.linking = { from };
    this.overlay.classList.add("mm-linking");
    this.overlay.querySelector('[data-act="link"]')?.classList.add("mm-on");
    this.toast("Click the topic to link to \xB7 Esc to cancel");
  }
  updateLink(e) {
    const L = this.linking;
    const vr = this.viewport.getBoundingClientRect();
    const { tx, ty, s } = this.view;
    const mx = (e.clientX - vr.left - tx) / s, my = (e.clientY - vr.top - ty) / s;
    const to = this.nodeUidFromEvent(e);
    const ok = to && !this.linkError(L.from, to);
    if (L.hover !== to) {
      if (L.hover) this.els.get(L.hover)?.el.classList.remove("mm-link-target", "mm-link-bad");
      L.hover = to;
      if (to && to !== L.from) this.els.get(to)?.el.classList.add(ok ? "mm-link-target" : "mm-link-bad");
    }
    const p = this.positions.get(L.from);
    const q = ok ? this.positions.get(to) : { x: mx - 1, y: my - 1, w: 2, h: 2 };
    const { d, arrow } = refPath(p, q);
    this.dropSvg.innerHTML = `<path d="${d}" fill="none" stroke="var(--mm-sel)" stroke-width="2" stroke-dasharray="6 4"/><path d="${arrow}" fill="var(--mm-sel)"/>`;
  }
  cancelLink() {
    const L = this.linking;
    if (!L) return;
    this.linking = null;
    if (L.hover) this.els.get(L.hover)?.el.classList.remove("mm-link-target", "mm-link-bad");
    this.dropSvg.innerHTML = "";
    this.overlay.classList.remove("mm-linking");
    this.overlay.querySelector('[data-act="link"]')?.classList.remove("mm-on");
    this.toastEl?.remove();
  }
  async finishLink(to) {
    const from = this.linking.from;
    if (!to) return this.cancelLink();
    const err = this.linkError(from, to);
    if (err) return this.toast(err);
    this.cancelLink();
    if (this.blocked()) return;
    const text = freshText(from);
    if (text == null) return;
    if (extractRefs(text).includes(to)) return this.toast("These topics are already linked.");
    await this.run((w) => w(() => updateString(from, appendRef(text, to))));
    if (!this.prefs.refs) this.togglePref("refs");
    await this.refresh();
    this.select(from, { reveal: false });
    this.toast(`Linked \xB7 ${MOD}+Z to undo \xB7 click the line to select it`);
  }
  selectLink(link) {
    this.linkSel = link;
    for (const g of this.refsSvg.querySelectorAll("g[data-from]")) {
      g.classList.toggle("mm-ref-on", !!link && g.dataset.from === link.from && g.dataset.to === link.to);
    }
    if (link) for (const rec of this.els.values()) rec.el.classList.remove("mm-selected", "mm-multi");
    else this.markSelected();
  }
  async deleteLink() {
    const { from, to } = this.linkSel;
    this.linkSel = null;
    this.lastDeleteAt = Date.now();
    if (this.blocked()) return;
    const text = freshText(from);
    if (text == null) return;
    const next = removeRef(text, to);
    if (next === text) return this.refresh();
    await this.run((w) => w(() => updateString(from, next)));
    await this.refresh();
    this.select(from, { reveal: false });
    this.toast(`Link removed \xB7 ${MOD}+Z to undo`);
  }
  // ---------------- 聚焦（钻取）----------------
  /** 以另一个块为中心主题重新打开（⌘] 钻进去、⌘[ 或面包屑退出来）。 */
  async setRoot(uid, { selectUid } = {}) {
    if (!uid || uid === this.rootUid) return;
    await this.commitEdit({ refresh: false });
    if (this.search) this.closeSearch();
    if (this.watchCb) api2().data.removePullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
    this.rootUid = uid;
    this.rootFolded = false;
    for (const rec of this.els.values()) {
      if (rec.roamRendered) safeUnmount(rec.textEl);
      rec.el.remove();
    }
    this.els.clear();
    this.sides = /* @__PURE__ */ new Map();
    this.positions = /* @__PURE__ */ new Map();
    this.peekOpen.clear();
    this.peekOpen.add(uid);
    this.lastSig = null;
    this.selected = uid;
    this.sel = /* @__PURE__ */ new Set([uid]);
    await this.refresh();
    if (this.closed) return;
    if (this.watchCb) api2().data.addPullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
    this.updateCrumbs();
    this.fit(false);
    if (this.view.s < 0.6) {
      const r = this.positions.get(uid);
      this.setView({ s: 0.8, tx: this.viewport.clientWidth / 2 - 0.8 * (r.x + r.w / 2), ty: this.viewport.clientHeight / 2 - 0.8 * (r.y + r.h / 2) }, false);
    }
    this.select(selectUid && this.positions.has(selectUid) ? selectUid : uid);
  }
  focusIn() {
    const uid = this.selected;
    if (uid === this.rootUid) return;
    if (this.index.get(uid)?.node.isPage) return;
    this.setRoot(uid);
  }
  focusOut() {
    const up = this.crumbs?.at(-1);
    if (!up) return this.toast("Already at the top.");
    this.setRoot(up.uid, { selectUid: this.rootUid });
  }
  updateCrumbs() {
    this.crumbs = ancestors(this.rootUid);
    this.crumbsEl.innerHTML = this.crumbs.map((c) => `<span class="mm-crumb" data-uid="${c.uid}" title="${escAttr(plainText(c.text))}">${escHtml(plainText(c.text) || "Untitled")}</span><span class="mm-crumb-sep">\u203A</span>`).join("");
  }
  // ---------------- 查找 ----------------
  openSearch() {
    if (this.searchEl) {
      this.searchEl.querySelector("input").select();
      return;
    }
    this.togglePanel(null);
    const el = document.createElement("div");
    el.className = "mm-search";
    el.innerHTML = `<input type="text" placeholder="Find in map" spellcheck="false"><span class="mm-count"></span>
      <button class="mm-btn" data-s="prev" title="Previous (${K.shift} Enter)">\u2191</button><button class="mm-btn" data-s="next" title="Next (Enter)">\u2193</button><button class="mm-btn" data-s="close" title="Close (Esc)">\u2715</button>`;
    const input = el.querySelector("input");
    input.addEventListener("input", () => this.runSearch(input.value));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (e.key === "Enter") {
        e.preventDefault();
        this.stepSearch(e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.closeSearch();
      } else if (mod && e.key === "f") {
        e.preventDefault();
        input.select();
      }
    });
    el.addEventListener("click", (e) => {
      const a = e.target.closest("[data-s]")?.dataset.s;
      if (a === "close") this.closeSearch();
      else if (a) this.stepSearch(a === "next" ? 1 : -1);
    });
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.overlay.appendChild(el);
    this.anchorTo(el, "search");
    this.searchEl = el;
    this.overlay.querySelector('[data-act="search"]')?.classList.add("mm-active");
    this.search = { q: "", matches: [], i: -1 };
    this.updateSearchCount();
    input.focus();
  }
  closeSearch() {
    this.searchEl?.remove();
    this.searchEl = null;
    this.search = null;
    this.overlay.querySelector('[data-act="search"]')?.classList.remove("mm-active");
    this.markSearch();
    this.overlay.focus();
  }
  runSearch(q) {
    const needle = q.trim().toLowerCase();
    const matches = [];
    if (needle && this.tree) {
      const walk2 = (n) => {
        if (plainText(n.text).toLowerCase().includes(needle)) matches.push(n.uid);
        n.children.forEach(walk2);
      };
      walk2(this.tree);
    }
    this.search = { q, matches, i: matches.length ? 0 : -1 };
    if (matches.length) this.gotoMatch();
    else {
      this.markSearch();
      this.updateSearchCount();
    }
  }
  stepSearch(d) {
    const st = this.search;
    if (!st?.matches.length) return;
    st.i = (st.i + d + st.matches.length) % st.matches.length;
    this.gotoMatch();
  }
  /** 跳到当前命中：被折叠的祖先只在导图里临时展开，然后选中并居中。 */
  async gotoMatch() {
    const st = this.search;
    const uid = st.matches[st.i];
    let changed = false;
    let e = this.index.get(uid);
    while (e?.parent) {
      const pe = this.index.get(e.parent.uid);
      if (!pe.node.open) {
        this.peekOpen.add(pe.node.uid);
        changed = true;
      }
      e = pe;
    }
    if (changed) {
      this.forceRelayout = true;
      await this.refresh();
    }
    if (this.search !== st) return;
    this.select(uid, { reveal: false });
    const p = this.positions.get(uid);
    if (p) {
      const { tx, ty, s } = this.view;
      const vw = this.viewport.clientWidth, vh = this.viewport.clientHeight;
      const sx = tx + (p.x + p.w / 2) * s, sy = ty + (p.y + p.h / 2) * s;
      if (sx < 80 || sx > vw - 80 || sy < 120 || sy > vh - 80) this.centerOn(p.x + p.w / 2, p.y + p.h / 2);
    }
    this.markSearch();
    this.updateSearchCount();
  }
  markSearch() {
    const st = this.search;
    const set = new Set(st?.matches || []);
    const cur = st?.matches[st.i];
    for (const [uid, rec] of this.els) {
      rec.el.classList.toggle("mm-match", set.has(uid));
      rec.el.classList.toggle("mm-match-current", uid === cur);
    }
  }
  updateSearchCount() {
    const st = this.search;
    const el = this.searchEl?.querySelector(".mm-count");
    if (!el) return;
    el.textContent = !st.q.trim() ? "" : st.matches.length ? `${st.i + 1} / ${st.matches.length}` : "No results";
    this.searchEl.classList.toggle("mm-none", !!st.q.trim() && !st.matches.length);
  }
  // ---------------- 导出 ----------------
  exportScene() {
    const marks = [...this.nodesEl.querySelectorAll(".mm-selected, .mm-match, .mm-match-current, .mm-multi")];
    const saved = marks.map((el) => [el, el.className]);
    marks.forEach((el) => el.classList.remove("mm-selected", "mm-match", "mm-match-current", "mm-multi"));
    try {
      return buildScene(this);
    } finally {
      saved.forEach(([el, c]) => el.className = c);
    }
  }
  async exportSVG() {
    const scene = this.exportScene();
    await resolveImages(scene.items);
    return sceneToSVG(scene);
  }
  async exportPNG(scale = 2) {
    const scene = this.exportScene();
    await resolveImages(scene.items);
    const { canvas, skippedImages, scale: used } = await sceneToCanvas(scene, { scale });
    return { blob: await canvasToBlob(canvas), width: canvas.width, height: canvas.height, skippedImages, scale: used };
  }
  async doExport(kind) {
    this.togglePanel(null);
    const name = safeFilename(plainText(this.tree?.text));
    this.toast("Exporting\u2026");
    try {
      if (kind === "svg") {
        download(new Blob([await this.exportSVG()], { type: "image/svg+xml" }), `${name}.svg`);
        this.toast("Exported SVG");
      } else if (kind === "png") {
        const r = await this.exportPNG();
        download(r.blob, `${name}.png`);
        const notes = [];
        if (r.scale < 1.99) notes.push(`large map, saved at ${Math.round(r.scale * 50)}% of full resolution; SVG keeps full detail`);
        if (r.skippedImages) notes.push(`${r.skippedImages} image(s) couldn\u2019t be read and are shown as placeholders`);
        this.toast(notes.length ? `Exported PNG \xB7 ${notes.join(" \xB7 ")}` : "Exported PNG");
      } else if (kind === "copy") {
        const p = this.exportPNG().then((r) => r.blob);
        await navigator.clipboard.write([new ClipboardItem({ "image/png": p })]);
        this.toast("Image copied");
      }
    } catch (err) {
      console.error("[mindmap] export failed", err);
      this.toast("Export failed. Try SVG, or a smaller branch.");
    }
  }
  // ---------------- 演示 ----------------
  startPresent() {
    if (this.presenting || !this.tree) return;
    this.cancelLink();
    this.selectLink(null);
    this.commitEdit({ refresh: false });
    this.togglePanel(null);
    if (this.search) this.closeSearch();
    const slides = planSlides(this.tree, new Set(this.positions.keys()));
    const hud = document.createElement("div");
    hud.className = "mm-hud";
    hud.innerHTML = `<button class="mm-btn" data-p="prev" title="Previous (\u2190)">\u2039</button><span class="mm-hud-n"></span><button class="mm-btn" data-p="next" title="Next (\u2192)">\u203A</button><button class="mm-btn" data-p="exit" title="Exit (Esc)">\u2715</button>`;
    hud.addEventListener("pointerdown", (e) => e.stopPropagation());
    hud.addEventListener("click", (e) => {
      const a = e.target.closest("[data-p]")?.dataset.p;
      if (a === "exit") this.stopPresent();
      else if (a) this.stepSlide(a === "next" ? 1 : -1);
    });
    this.overlay.appendChild(hud);
    this.presenting = { slides, i: 0, hud, savedView: { ...this.view }, fullscreen: false };
    this.overlay.classList.add("mm-presenting");
    this.minimap.setVisible(false);
    for (const rec of this.els.values()) rec.el.classList.remove("mm-selected", "mm-multi");
    const p = this.presenting;
    const fs = this.overlay.requestFullscreen?.();
    if (fs) {
      fs.then(() => {
        if (this.presenting === p) p.fullscreen = true;
      }).catch(() => {
      });
    }
    this.showSlide(0);
  }
  stepSlide(d) {
    const p = this.presenting;
    if (!p) return;
    const i = Math.max(0, Math.min(p.slides.length - 1, p.i + d));
    if (i !== p.i) this.showSlide(i);
  }
  showSlide(i) {
    const p = this.presenting;
    p.i = i;
    const slide = p.slides[i];
    this.applyPresentDims();
    const box = boxOf(this.positions, slide.uids);
    if (!Number.isFinite(box.x1)) return this.stopPresent();
    const v = fitBox(box, this.viewport.clientWidth, this.viewport.clientHeight, { pad: 90, maxScale: 1.6 });
    this.view = v;
    this.stage.style.transition = "transform .6s cubic-bezier(.4,0,.2,1)";
    this.applyView();
    p.hud.querySelector(".mm-hud-n").textContent = `${i + 1} / ${p.slides.length}`;
  }
  /** 本页之外的主题、连线调淡。 */
  applyPresentDims() {
    const p = this.presenting;
    const slide = p.slides[p.i];
    const set = new Set(slide.uids);
    for (const [uid, rec] of this.els) {
      rec.el.classList.toggle("mm-dim", !set.has(uid));
      rec.el.classList.toggle("mm-focus", !slide.overview && uid === slide.focus);
    }
    for (const path of this.svg.querySelectorAll("path[data-c]")) {
      const u = path.dataset.c;
      path.classList.toggle("mm-dim", !set.has(u) || !slide.overview && u === slide.focus);
    }
    for (const g of this.refsSvg.querySelectorAll("g[data-from]")) {
      g.classList.toggle("mm-dim", !set.has(g.dataset.from) || !set.has(g.dataset.to));
    }
  }
  stopPresent() {
    const p = this.presenting;
    if (!p) return;
    this.presenting = null;
    p.hud.remove();
    this.overlay.classList.remove("mm-presenting");
    for (const rec of this.els.values()) rec.el.classList.remove("mm-dim", "mm-focus");
    this.svg.querySelectorAll(".mm-dim").forEach((x) => x.classList.remove("mm-dim"));
    this.refsSvg.querySelectorAll(".mm-dim").forEach((x) => x.classList.remove("mm-dim"));
    if (document.fullscreenElement === this.overlay) document.exitFullscreen?.().catch(() => {
    });
    this.minimap.setVisible(this.prefs.minimap);
    this.setView(p.savedView, true);
    this.markSelected();
  }
  // ---------------- 键盘 ----------------
  onKeyDown(e) {
    if (this.closed || this.synthetic) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (this.editing) {
      if (e.isComposing || e.keyCode === 229) return;
      if (document.querySelector(".rm-autocomplete__results")) {
        if (e.key === "Escape") this.editing.reenter = e.target.selectionStart ?? 0;
        return;
      }
      if (e.key === "Escape" || e.key === "Enter" && !e.shiftKey && !mod && !e.altKey) {
        stop(e);
        this.commitEdit();
      } else if (e.key === "Tab" && !e.shiftKey) {
        stop(e);
        const uid = this.editing.uid;
        this.commitEdit().then(() => this.addChild(uid));
      }
      return;
    }
    if (document.querySelector(".bp3-portal .bp3-overlay-open > .bp3-overlay-backdrop")) return;
    if (e.target?.tagName === "TEXTAREA" || e.target?.tagName === "INPUT") return;
    const ae = document.activeElement;
    if (ae && ae !== document.body && !this.overlay.contains(ae) && (ae.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(ae.tagName))) return;
    if (this.drag?.active) {
      if (e.key === "Escape") this.cancelDrag();
      stop(e);
      return;
    }
    if (this.linking) {
      if (e.key === "Escape") this.cancelLink();
      stop(e);
      return;
    }
    if (this.linkSel && !this.presenting) {
      if (e.key === "Delete" || e.key === "Backspace") {
        stop(e);
        if (!e.repeat && !this.blocked()) this.deleteLink();
        return;
      }
      if (e.key === "Escape") {
        stop(e);
        this.selectLink(null);
        return;
      }
      this.selectLink(null);
    }
    if (this.presenting) {
      const k2 = e.key;
      if (k2 === "Escape") this.stopPresent();
      else if (k2 === "ArrowRight" || k2 === "ArrowDown" || k2 === "PageDown" || k2 === "Enter" || k2 === " " && !e.shiftKey) this.stepSlide(1);
      else if (k2 === "ArrowLeft" || k2 === "ArrowUp" || k2 === "PageUp" || k2 === " " && e.shiftKey) this.stepSlide(-1);
      else if (k2 === "Home") this.showSlide(0);
      else if (k2 === "End") this.showSlide(this.presenting.slides.length - 1);
      stop(e);
      return;
    }
    if (this.boxSel) return;
    const sel = this.selected;
    const k = e.key;
    const lower = k.length === 1 ? k.toLowerCase() : k;
    if (mod && !e.altKey && (lower === "c" || lower === "x" || lower === "v")) {
      this.clipRepeat = e.repeat;
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }
    const writeKey = k === "Tab" || k === "Enter" || k === "Delete" || k === "Backspace" || e.altKey && (k === "ArrowUp" || k === "ArrowDown") || mod && (k === "/" || k === "ArrowUp" || k === "ArrowDown" || lower === "z" || lower === "y" || lower === "d");
    if (writeKey && (this.busy || this.writing || e.repeat)) {
      stop(e);
      return;
    }
    let handled = true;
    if (k === "Escape") {
      if (this.panelEl) this.togglePanel(null);
      else if (this.search) this.closeSearch();
      else if (this.sel.size > 1) this.select(sel, { reveal: false });
      else this.close();
    } else if (k === "Tab" && !e.shiftKey) this.addChild(sel);
    else if (k === "Enter" && mod && e.shiftKey) this.insertParent();
    else if (k === "Enter" && mod) this.cycleTodo();
    else if (k === "Enter" && !mod) this.addSibling(sel, !e.shiftKey);
    else if (k === " " || k === "F2") this.startEdit(sel);
    else if ((k === "Delete" || k === "Backspace") && !mod) {
      const now = Date.now();
      if (!e.repeat && now - (this.editEndedAt || 0) > 500 && now - (this.lastDeleteAt || 0) > 400) {
        this.lastDeleteAt = now;
        this.deleteSelected();
      }
    } else if (e.altKey && (k === "ArrowUp" || k === "ArrowDown")) this.shift(k === "ArrowUp" ? -1 : 1);
    else if (k.startsWith("Arrow") && !mod && !e.altKey) this.navigate(k.slice(5).toLowerCase());
    else if (mod && k === "/") this.toggleFold(sel);
    else if (mod && !e.altKey && !e.shiftKey && (k === "ArrowUp" || k === "ArrowDown")) this.toggleFold(sel, k === "ArrowDown");
    else if (mod && (k === "z" || k === "Z")) this.undoRedo(e.shiftKey);
    else if (mod && k === "y") this.undoRedo(true);
    else if (mod && (k === "=" || k === "+")) this.zoomBy(1.2);
    else if (mod && k === "-") this.zoomBy(1 / 1.2);
    else if (mod && k === "0") this.fit(true);
    else if (mod && lower === "a") this.selectMany([...this.positions.keys()], sel);
    else if (mod && lower === "d") this.duplicate();
    else if (mod && lower === "f") this.openSearch();
    else if (mod && k === "]") this.focusIn();
    else if (mod && k === "[") this.focusOut();
    else if (k === "?") this.togglePanel("help");
    else if (mod || e.altKey) handled = false;
    else if (lower === "s") this.togglePanel("theme");
    else if (lower === "p") this.startPresent();
    else if (lower === "m") this.togglePref("minimap");
    else if (lower === "r") this.togglePref("refs");
    else if (lower === "l") this.startLink();
    else handled = false;
    if (handled) stop(e);
  }
  navigate(dir) {
    const cur = this.positions.get(this.selected);
    const entry = this.index.get(this.selected);
    if (!cur || !entry) return;
    const cy = cur.y + cur.h / 2;
    const closestByY = (uids) => {
      let best2 = null, bd2 = Infinity;
      for (const u of uids) {
        const p = this.positions.get(u);
        if (!p) continue;
        const d = Math.abs(p.y + p.h / 2 - cy);
        if (d < bd2) {
          bd2 = d;
          best2 = u;
        }
      }
      return best2;
    };
    if (dir === "left" || dir === "right") {
      const want = dir === "right" ? 1 : -1;
      let target = null;
      if (cur.depth === 0) {
        if (entry.node.open) target = closestByY(entry.node.children.filter((c) => this.sides.get(c.uid) === want).map((c) => c.uid));
      } else if (cur.side === want) {
        if (entry.node.open) target = closestByY(entry.node.children.map((c) => c.uid));
      } else {
        target = cur.parentUid;
      }
      if (target) this.select(target);
      return;
    }
    const step = dir === "up" ? -1 : 1;
    if (entry.parent) {
      const sibs = entry.parent.children.filter((c) => cur.depth > 1 || this.sides.get(c.uid) === cur.side);
      const i = sibs.findIndex((c) => c.uid === this.selected);
      const t = sibs[i + step];
      if (t) return this.select(t.uid);
    }
    let best = null, bd = Infinity;
    for (const [u, p] of this.positions) {
      if (u === this.selected || p.side !== cur.side || p.depth !== cur.depth) continue;
      const dy = (p.y + p.h / 2 - cy) * step;
      if (dy <= 0) continue;
      const d = dy + Math.abs(p.x - cur.x) * 0.5;
      if (d < bd) {
        bd = d;
        best = u;
      }
    }
    if (best) this.select(best);
  }
  // ---------------- 鼠标：选择、拖拽、平移、缩放 ----------------
  nodeUidFromEvent(e) {
    return e.target.closest?.(".mm-node")?.dataset.uid || null;
  }
  onWheel(e) {
    e.preventDefault();
    if (this.presenting) return;
    if (e.ctrlKey || e.metaKey) {
      const r = this.viewport.getBoundingClientRect();
      this.zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    } else {
      const { tx, ty, s } = this.view;
      this.setView({ s, tx: tx - e.deltaX, ty: ty - e.deltaY }, false);
    }
    this.markMoving();
  }
  /** 平移/缩放期间提示合成层（will-change），停下 200ms 后撤掉，避免长期占显存、文字发糊。 */
  markMoving() {
    this.viewport.classList.add("mm-moving");
    clearTimeout(this.movingTimer);
    this.movingTimer = setTimeout(() => this.viewport.classList.remove("mm-moving"), 200);
  }
  onPointerDown(e) {
    if (this.presenting) {
      if (e.button === 0) this.stepSlide(1);
      return;
    }
    if (this.linking) {
      if (e.button === 0) this.finishLink(this.nodeUidFromEvent(e));
      return;
    }
    const hit = e.target.closest?.(".mm-ref");
    if (hit && e.button === 0) {
      this.selectLink({ from: hit.dataset.from, to: hit.dataset.to });
      this.overlay.focus();
      return;
    }
    if (this.linkSel) this.selectLink(null);
    if (e.button !== 0 || e.target.closest(".mm-fold")) return;
    const uid = this.nodeUidFromEvent(e);
    if (uid && this.editing?.uid === uid) return;
    if (this.editing) this.commitEdit();
    const multi = e.shiftKey || (isMac ? e.metaKey : e.ctrlKey);
    if (uid && multi) {
      this.toggleSelect(uid);
    } else if (uid) {
      if (!(this.sel.has(uid) && this.sel.size > 1)) this.select(uid, { reveal: false });
      else {
        this.selected = uid;
        this.markSelected();
      }
      if (uid !== this.rootUid) this.drag = { uid, x: e.clientX, y: e.clientY, active: false, pressedInSel: this.sel.size > 1 };
    } else if (e.shiftKey) {
      const o = this.overlay.getBoundingClientRect();
      const box = document.createElement("div");
      box.className = "mm-boxsel";
      this.overlay.appendChild(box);
      this.boxSel = { x: e.clientX, y: e.clientY, ox: o.left, oy: o.top, el: box, base: new Set(this.sel) };
    } else {
      this.pan = { x: e.clientX, y: e.clientY, tx: this.view.tx, ty: this.view.ty };
      this.viewport.classList.add("mm-panning");
    }
    this.overlay.focus();
  }
  onPointerMove(e) {
    if (this.linking) return this.updateLink(e);
    if (this.boxSel) return this.updateBoxSel(e);
    if (this.pan) {
      const { s } = this.view;
      this.setView({ s, tx: this.pan.tx + e.clientX - this.pan.x, ty: this.pan.ty + e.clientY - this.pan.y }, false);
      this.markMoving();
      return;
    }
    const d = this.drag;
    if (!d) return;
    d.cx = e.clientX;
    d.cy = e.clientY;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      this.startDrag(d);
    }
    this.moveGhost();
    this.updateDrop();
  }
  updateBoxSel(e) {
    const b = this.boxSel;
    const x1 = Math.min(b.x, e.clientX), x2 = Math.max(b.x, e.clientX);
    const y1 = Math.min(b.y, e.clientY), y2 = Math.max(b.y, e.clientY);
    Object.assign(b.el.style, { left: `${x1 - b.ox}px`, top: `${y1 - b.oy}px`, width: `${x2 - x1}px`, height: `${y2 - y1}px` });
    const vr = this.viewport.getBoundingClientRect();
    const { tx, ty, s } = this.view;
    const mx1 = (x1 - vr.left - tx) / s, mx2 = (x2 - vr.left - tx) / s;
    const my1 = (y1 - vr.top - ty) / s, my2 = (y2 - vr.top - ty) / s;
    const hit = [];
    for (const [uid, p] of this.positions) {
      if (p.x < mx2 && p.x + p.w > mx1 && p.y < my2 && p.y + p.h > my1) hit.push(uid);
    }
    const all = [.../* @__PURE__ */ new Set([...b.base, ...hit])];
    this.selectMany(all, hit[hit.length - 1] || this.selected);
  }
  /** 拖动开始：影子用主题本身的样子（同主题样式、同缩放），原位置整棵子树调淡。 */
  startDrag(d) {
    d.active = true;
    d.uids = d.pressedInSel ? this.targets() : [d.uid];
    if (!d.uids.includes(d.uid)) d.uids = [d.uid];
    const rec = this.els.get(d.uid);
    const g = rec.el.cloneNode(true);
    g.classList.remove("mm-selected", "mm-measuring");
    g.classList.add("mm-drag-ghost");
    g.querySelector(".mm-fold")?.remove();
    g.querySelector(".mm-edit")?.remove();
    g.removeAttribute("data-uid");
    g.style.transform = "";
    g.style.transformOrigin = "0 0";
    g.style.scale = String(Math.min(1, this.view.s) * 0.9);
    g.style.setProperty("--mm-c", rec.color || "");
    this.overlay.appendChild(g);
    if (d.uids.length > 1) {
      const badge = document.createElement("span");
      badge.className = "mm-ghost-count";
      badge.textContent = String(d.uids.length);
      g.appendChild(badge);
    }
    d.ghost = g;
    d.ghostW = rec.el.offsetWidth;
    d.banned = /* @__PURE__ */ new Set();
    for (const u of d.uids) subtreeUids(this.index, u).forEach((x) => d.banned.add(x));
    this.markDragSource(true);
    this.overlay.classList.add("mm-dragging-on");
    this.autoPanLoop();
  }
  moveGhost() {
    const d = this.drag;
    const o = this.overlay.getBoundingClientRect();
    d.ghost.style.left = `${d.cx + 14 - o.left}px`;
    d.ghost.style.top = `${d.cy + 14 - o.top}px`;
  }
  /** 被拖的整棵子树（主题 + 连线）调淡；off=false 时恢复。 */
  markDragSource(on, ids = this.drag?.banned) {
    if (!ids) return;
    for (const u of ids) this.els.get(u)?.el.classList.toggle("mm-drag-src", on);
    for (const path of this.svg.querySelectorAll("path[data-c]")) {
      if (ids.has(path.dataset.c)) path.classList.toggle("mm-drag-src", on);
    }
  }
  /** 鼠标位置 → 落点；画虚线占位框和连到新父主题的虚线。 */
  updateDrop() {
    const d = this.drag;
    const vr = this.viewport.getBoundingClientRect();
    const { tx, ty, s } = this.view;
    const mx = (d.cx - vr.left - tx) / s;
    const my = (d.cy - vr.top - ty) / s;
    const hGap = this.theme.gap?.h ?? GAP.h;
    const drop = computeDrop({ positions: this.positions, index: this.index, rootUid: this.rootUid, dragUid: d.uid, mx, my, hGap, banned: d.banned });
    d.drop = drop;
    this.nodesEl.querySelector(".mm-drop-parent")?.classList.remove("mm-drop-parent");
    if (!drop) {
      this.dropSvg.innerHTML = "";
      return;
    }
    this.els.get(drop.parentUid)?.el.classList.add("mm-drop-parent");
    const { x: sx, y: sy, room } = drop.slot;
    const h = room >= 34 ? 26 : Math.max(4, Math.min(26, room - 8));
    const w = Math.min(d.ghostW, h < 12 ? 140 : 180);
    const bx = drop.side > 0 ? sx : sx - w;
    const pp = this.positions.get(drop.parentUid);
    const fake = { x: bx, y: sy - h / 2, w, h, side: drop.side, depth: pp.depth + 1 };
    const { d: path } = edgePath(pp, fake, { kind: "curve", width: 2, bottom: () => false });
    const color = drop.parentUid === this.rootUid ? "var(--mm-sel)" : this.els.get(drop.parentUid)?.color || "var(--mm-sel)";
    this.dropSvg.innerHTML = `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="5 4"/>` + (h < 12 ? `<rect x="${bx}" y="${sy - h / 2}" width="${w}" height="${h}" rx="${h / 2}" fill="${color}"/>` : `<rect x="${bx}" y="${sy - h / 2}" width="${w}" height="${h}" rx="7" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="2" stroke-dasharray="5 4"/>`);
  }
  /** 拖到视口边缘时自动平移（离边越近越快）。 */
  autoPanLoop() {
    const step = () => {
      const d = this.drag;
      if (!d?.active || this.closed) return;
      const r = this.viewport.getBoundingClientRect();
      const EDGE = 48, MAX = 14;
      const speed = (dist) => dist < EDGE ? Math.ceil((EDGE - dist) / EDGE * MAX) : 0;
      const vx = speed(d.cx - r.left) - speed(r.right - d.cx);
      const vy = speed(d.cy - r.top) - speed(r.bottom - d.cy);
      if (vx || vy) {
        const { tx, ty, s } = this.view;
        this.setView({ s, tx: tx + vx, ty: ty + vy }, false);
        this.updateDrop();
      }
      d.panFrame = requestAnimationFrame(step);
    };
    this.drag.panFrame = requestAnimationFrame(step);
  }
  /** 结束拖动的视觉状态（放下或取消都要走）。 */
  endDragVisuals(d) {
    cancelAnimationFrame(d.panFrame);
    d.ghost?.remove();
    this.dropSvg.innerHTML = "";
    this.nodesEl.querySelector(".mm-drop-parent")?.classList.remove("mm-drop-parent");
    this.markDragSource(false, d.banned);
    this.overlay.classList.remove("mm-dragging-on");
  }
  cancelDrag() {
    const d = this.drag;
    this.drag = null;
    if (d?.active) {
      this.endDragVisuals(d);
      this.dragEndedAt = Date.now();
    }
  }
  async onPointerUp() {
    if (this.boxSel) {
      this.boxSel.el.remove();
      this.boxSel = null;
      return;
    }
    if (this.pan) {
      this.pan = null;
      this.viewport.classList.remove("mm-panning");
      return;
    }
    const d = this.drag;
    if (!d || !d.active) {
      if (d?.pressedInSel) this.select(d.uid, { reveal: false });
      this.drag = null;
      return;
    }
    this.dragEndedAt = Date.now();
    this.endDragVisuals(d);
    this.drag = null;
    const drop = d.drop;
    if (!drop || this.blocked()) return;
    if (d.uids.length > 1) return this.dropMany(d.uids, drop);
    const { targetUid, where } = dropToTarget(drop);
    const plan = planDrop(this.index, d.uid, targetUid, where);
    const toRoot = drop.parentUid === this.rootUid;
    const sideChanged = toRoot && this.sides.get(d.uid) !== drop.side;
    if (!plan && !sideChanged) return;
    if (toRoot) this.sides.set(d.uid, drop.side);
    else this.sides.delete(d.uid);
    this.animateNext = true;
    await this.run(async (w) => {
      if (plan?.kind === "reorder") await w(() => reorderChildren(plan.parentUid, plan.uids));
      else if (plan) await w(() => moveBlock(d.uid, plan.parentUid, plan.order));
      if (drop.collapsed) await w(() => setOpen(drop.parentUid, true));
    });
    this.forceRelayout = true;
    await this.refresh();
    this.select(d.uid);
  }
  /** 多个主题一起放下：先都移到新父主题末尾，再一次重排成最终顺序（插在落点处，保持原文档顺序）。 */
  async dropMany(uids, drop) {
    if (this.tooMany(uids.length + 1)) return;
    const parentUid = drop.parentUid;
    const pe = this.index.get(parentUid);
    if (!pe) return;
    const moving = new Set(uids);
    const { targetUid, where } = dropToTarget(drop);
    const base = pe.node.children.map((c) => c.uid).filter((u) => !moving.has(u));
    let at = base.length;
    if (where === "before") at = base.indexOf(targetUid);
    else if (where === "after") at = base.indexOf(targetUid) + 1;
    if (at < 0) at = base.length;
    const final = [...base.slice(0, at), ...uids, ...base.slice(at)];
    const toRoot = parentUid === this.rootUid;
    for (const u of uids) {
      if (toRoot) this.sides.set(u, drop.side);
      else this.sides.delete(u);
    }
    this.animateNext = true;
    await this.run(async (w) => {
      for (const u of uids) {
        if (this.index.get(u)?.parent?.uid !== parentUid) await w(() => moveBlock(u, parentUid, "last"));
      }
      if (final.join() !== childUids(parentUid).join()) await w(() => reorderChildren(parentUid, final));
      if (drop.collapsed) await w(() => setOpen(parentUid, true));
    });
    this.forceRelayout = true;
    await this.refresh();
    this.selectMany(uids.filter((u) => this.positions.has(u)), uids[0]);
  }
  // ---------------- 小部件 ----------------
  toast(msg) {
    this.toastEl?.remove();
    const t = document.createElement("div");
    t.className = "mm-toast";
    t.textContent = msg;
    this.overlay.appendChild(t);
    this.toastEl = t;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      t.style.opacity = "0";
      setTimeout(() => t.remove(), 250);
    }, 2600);
  }
  /** 打开/关闭浮动面板（help | theme）；同一个再点一次就关。 */
  togglePanel(kind) {
    const was = this.panelKind;
    this.panelEl?.remove();
    this.panelEl = null;
    this.panelKind = null;
    this.overlay.querySelectorAll(".mm-btn.mm-on").forEach((b) => b.classList.remove("mm-on"));
    if (!kind || kind === was) return;
    const el = document.createElement("div");
    if (kind === "help") {
      el.className = "mm-panel mm-help";
      const keys = (spec) => spec.split(" / ").map((alt) => alt.split(" ").map((k) => `<span class="mm-kbd">${escHtml(k)}</span>`).join("")).join('<span class="mm-or">/</span>');
      el.innerHTML = `<h4>Keyboard shortcuts</h4><div class="mm-help-grid">${SHORTCUT_COLUMNS.map((col) => `<div class="mm-help-col">${col.map(([title, rows]) => `<section><h5>${title}</h5>${rows.map(([k, v]) => `<div class="mm-help-row"><span class="mm-keys">${keys(k)}</span><span class="mm-desc">${escHtml(v)}</span></div>`).join("")}</section>`).join("")}</div>`).join("")}</div>
        <div class="mm-help-foot"><span class="mm-kbd">?</span> opens this list any time \xB7 <span class="mm-kbd">Esc</span> closes the map</div>`;
    } else if (kind === "export") {
      el.className = "mm-panel mm-export";
      el.innerHTML = `<h4>Export</h4>
        <button class="mm-menu-item" data-x="png"><b>PNG image</b><span>High resolution, for slides and chat</span></button>
        <button class="mm-menu-item" data-x="svg"><b>SVG image</b><span>Vector, stays sharp at any size</span></button>
        <button class="mm-menu-item" data-x="copy"><b>Copy as image</b><span>PNG to the clipboard</span></button>
        <p class="mm-note">Exports the visible topics. Collapsed branches stay collapsed.</p>`;
      el.addEventListener("click", (e) => {
        const x = e.target.closest("[data-x]")?.dataset.x;
        if (x) this.doExport(x);
      });
    } else {
      el.className = "mm-panel mm-themes";
      el.innerHTML = `<h4>Style</h4><div class="mm-theme-grid">${THEMES.map(
        (t) => `<button class="mm-theme-card${t.id === this.theme.id && this.themeId !== AUTO ? " mm-on" : ""}" data-theme="${t.id}">${themePreview(t)}<span>${t.name}</span></button>`
      ).join("")}</div>
      <label class="mm-theme-auto"><input type="checkbox" ${this.themeId === AUTO ? "checked" : ""}><span>Auto: Classic in light mode, Midnight in dark mode</span></label>`;
      el.addEventListener("click", (e) => {
        const card = e.target.closest("[data-theme]");
        if (card) this.setTheme(card.dataset.theme);
      });
      el.querySelector("input").addEventListener("change", (e) => {
        this.setTheme(e.target.checked ? AUTO : this.theme.id);
      });
    }
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.overlay.appendChild(el);
    if (kind !== "help") this.anchorTo(el, kind);
    this.overlay.querySelector(`[data-act="${kind}"]`)?.classList.add("mm-on");
    this.panelEl = el;
    this.panelKind = kind;
  }
  /** 弹出面板放到对应工具栏按钮正下方（水平居中对齐按钮，超出屏幕时往里收）。 */
  anchorTo(el, act) {
    const btn = this.overlay.querySelector(`[data-act="${act}"]`);
    if (!btn) return;
    const o = this.overlay.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const bar = this.overlay.querySelector(".mm-toolbar").getBoundingClientRect();
    const w = el.offsetWidth;
    const left = Math.max(12, Math.min(o.width - w - 12, b.left + b.width / 2 - w / 2 - o.left));
    Object.assign(el.style, { left: `${left}px`, right: "auto", top: `${bar.bottom - o.top + 8}px`, transform: "none" });
  }
  setTheme(id) {
    this.themeId = id;
    const next = getTheme(id, this.roamDark);
    this.overlay.classList.remove(`mm-theme-${this.theme.id}`);
    this.overlay.classList.add(`mm-theme-${next.id}`);
    this.theme = next;
    this.onThemeChange?.(id);
    this.forceRelayout = true;
    this.refresh().then(() => {
      this.reveal(this.selected);
      if (this.panelKind === "theme") {
        this.panelKind = null;
        this.togglePanel("theme");
      }
    });
  }
};
function themePreview(t) {
  const bg = { classic: "#f7f8fa", fresh: "#fbf8f3", business: "#f4f6f9", midnight: "#0d131f", paper: "#f4eddf", vivid: "#ffffff" }[t.id];
  const root = { classic: "#24313f", fresh: "#ff7a7a", business: "#1f3a5f", midnight: "#8a5cff", paper: "none", vivid: "#111" }[t.id];
  const ys = [14, 28, 42, 56];
  let s = `<svg viewBox="0 0 120 66"><rect width="120" height="66" fill="${bg}"/>`;
  ys.forEach((y, i) => {
    const c = t.palette[i];
    const right = i % 2 === 0;
    const x2 = right ? 84 : 36;
    const x1 = right ? 66 : 54;
    const yy = right ? y - 4 : y + 2;
    if (t.edges.root === "taper") {
      s += `<path d="M${x1},31 C${(x1 + x2) / 2},31 ${(x1 + x2) / 2},${yy} ${x2},${yy} L${x2},${yy + 1} C${(x1 + x2) / 2},${yy + 1} ${(x1 + x2) / 2},35 ${x1},35 Z" fill="${c}"/>`;
    } else if (t.edges.root === "elbow") {
      const mx = (x1 + x2) / 2;
      s += `<path d="M${x1},33 H${mx} V${yy} H${x2}" fill="none" stroke="${c}" stroke-width="1.4"/>`;
    } else {
      s += `<path d="M${x1},33 C${(x1 + x2) / 2},33 ${(x1 + x2) / 2},${yy} ${x2},${yy}" fill="none" stroke="${c}" stroke-width="1.6"/>`;
    }
    const bx = right ? 84 : 12;
    const shape = t.shapes.l1;
    if (shape === "fill") s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="3" fill="${c}"/>`;
    else if (shape === "tint") s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="5" fill="${c}" opacity=".3"/>`;
    else if (shape === "outline") s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="2.5" fill="#fff" stroke="${c}" stroke-width="1.2"/>`;
    else if (shape === "card") s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="1" fill="#fff" stroke="#d5dbe3" stroke-width=".6"/><rect x="${right ? bx : bx + 21}" y="${yy - 5}" width="3" height="10" fill="${c}"/>`;
    else s += `<line x1="${bx}" y1="${yy + 4}" x2="${bx + 24}" y2="${yy + 4}" stroke="${c}" stroke-width="1.4"/>`;
  });
  s += root === "none" ? `<rect x="44" y="26" width="32" height="14" rx="1" fill="none" stroke="#2b2118" stroke-width="1.6"/>` : `<rect x="44" y="26" width="32" height="14" rx="${t.id === "business" ? 1.5 : 7}" fill="${root}"/>`;
  return s + "</svg>";
}
function signature(tree, editingUid) {
  const parts = [];
  const walk2 = (n) => {
    parts.push(n.uid, n.open ? "1" : "0", n.uid === editingUid ? "" : n.text, String(n.children.length));
    n.children.forEach(walk2);
  };
  walk2(tree);
  return parts.join("");
}
function markdownSafe(trees) {
  const ok = (t) => {
    const text = t.text ?? "";
    if (!text) return false;
    for (const line of text.split("\n")) {
      if (line !== line.trim() || line.includes("	") || /^#/.test(line) || /^[-*+]\s/.test(line)) return false;
    }
    return (t.children || []).every(ok);
  };
  return trees.every(ok);
}
function escHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, "&quot;");
}
function resolveRef(uid) {
  return api2().pull("[:block/string]", [":block/uid", uid])?.[":block/string"] ?? null;
}
function stop(e) {
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}
function freshEl(el, className) {
  const n = document.createElement("div");
  n.className = className;
  el.replaceWith(n);
  return n;
}
function safeUnmount(el) {
  try {
    api2().ui.components.unmountNode(el);
  } catch {
  }
}
async function waitFor(fn, timeout) {
  const t0 = Date.now();
  for (; ; ) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) return null;
    await sleep(30);
  }
}
function freshText(uid) {
  return api2().pull("[:block/string]", [":block/uid", uid])?.[":block/string"];
}

// src/extension.js
var CMD_PAGE = "Mind Map: Open current page";
var CMD_BLOCK = "Mind Map: Open focused block";
var CTX_LABEL = "Open as mind map";
var ICON_ID = "mm-topbar-icon";
var S = {
  icon: "topbar-icon",
  // 是否显示顶栏图标
  iconOpens: "icon-opens",
  // 'page' | 'block'
  theme: "theme",
  // 主题 id 或 'auto'
  minimap: "minimap",
  // 是否显示小地图
  refs: "refs"
  // 是否画块引用连线
};
var current = null;
var ext = null;
var iconTimer = null;
var setting = (key, fallback) => {
  const v = ext?.settings.get(key);
  return v == null ? fallback : v;
};
function todayUid() {
  const d = /* @__PURE__ */ new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}-${d.getFullYear()}`;
}
async function openMap(uid) {
  if (!uid) return;
  if (current) await current.close();
  injectStyles();
  current = new MindMapView(uid, {
    onClose: () => current = null,
    themeId: setting(S.theme, AUTO),
    onThemeChange: (id) => ext?.settings.set(S.theme, id),
    prefs: { minimap: setting(S.minimap, true), refs: setting(S.refs, true) },
    onPrefChange: (key, v) => ext?.settings.set(S[key], v)
  });
  if (localStorage.getItem("mindmap:debug") === "1") window.__mindmapView = current;
  await current.open();
}
async function currentPageUid() {
  const uid = await window.roamAlphaAPI.ui.mainWindow.getOpenPageOrBlockUid();
  return uid || todayUid();
}
async function focusedOrPageUid() {
  return window.roamAlphaAPI.ui.getFocusedBlock()?.["block-uid"] || currentPageUid();
}
var ICON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
  <rect x="5.5" y="6.5" width="5" height="3" rx="1.2" fill="currentColor" stroke="none"/>
  <path d="M10.5 8 C12 8 12 4 13.5 4 M10.5 8 C12 8 12 12 13.5 12 M5.5 8 C4 8 4 4 2.5 4 M5.5 8 C4 8 4 12 2.5 12"/>
</svg>`;
function ensureIcon() {
  if (!setting(S.icon, true)) return removeIcon();
  if (document.getElementById(ICON_ID)) return;
  const bar = document.querySelector(".rm-topbar");
  if (!bar) return;
  const btn = document.createElement("span");
  btn.id = ICON_ID;
  btn.className = "bp3-button bp3-minimal bp3-small";
  btn.title = "Open as mind map";
  btn.style.cssText = "color:#5c7080;display:inline-flex;align-items:center;justify-content:center;";
  btn.innerHTML = ICON_SVG;
  let focused = null;
  btn.addEventListener("mousedown", () => {
    focused = window.roamAlphaAPI.ui.getFocusedBlock()?.["block-uid"] || null;
  });
  btn.addEventListener("click", async (e) => {
    const mode = String(setting(S.iconOpens, "page"));
    const wantBlock = mode === "block" || mode.startsWith("Block") || e.shiftKey;
    openMap(wantBlock && focused ? focused : await currentPageUid());
  });
  const search = bar.querySelector(".rm-find-or-create-wrapper");
  if (search?.parentElement === bar) bar.insertBefore(btn, search.nextSibling);
  else bar.appendChild(btn);
}
function removeIcon() {
  document.getElementById(ICON_ID)?.remove();
}
function createSettings(extensionAPI) {
  extensionAPI.settings.panel.create({
    tabTitle: "Mind Map",
    settings: [
      {
        id: S.icon,
        name: "Top bar icon",
        description: "Show a mind map button in Roam\u2019s top bar.",
        action: {
          type: "switch",
          onChange: (e) => {
            extensionAPI.settings.set(S.icon, e.target.checked);
            ensureIcon();
          }
        }
      },
      {
        id: S.iconOpens,
        name: "Icon opens",
        description: "What the top bar icon maps. Shift-click always maps the block you are editing.",
        action: {
          type: "select",
          items: ["Current page", "Block being edited (or current page)"],
          onChange: (v) => extensionAPI.settings.set(S.iconOpens, v)
          // 存选项原文，面板重开时能显示当前值
        }
      },
      {
        id: S.theme,
        name: "Style",
        description: "Default style. You can also switch styles inside the map (press S).",
        action: {
          type: "select",
          items: ["auto", ...THEMES.map((t) => t.id)],
          onChange: (v) => extensionAPI.settings.set(S.theme, v)
        }
      },
      {
        id: S.minimap,
        name: "Minimap",
        description: "Show an overview in the bottom-right corner (press M in the map to toggle).",
        action: { type: "switch", onChange: (e) => extensionAPI.settings.set(S.minimap, e.target.checked) }
      },
      {
        id: S.refs,
        name: "Block-reference lines",
        description: "Draw a dashed arrow from a topic to any block it references with ((\u2026)) that is also on the map (press R to toggle).",
        action: { type: "switch", onChange: (e) => extensionAPI.settings.set(S.refs, e.target.checked) }
      }
    ]
  });
}
var extension_default = {
  onload({ extensionAPI }) {
    ext = extensionAPI;
    injectStyles();
    for (const k of [S.icon, S.minimap, S.refs]) if (extensionAPI.settings.get(k) == null) extensionAPI.settings.set(k, true);
    createSettings(extensionAPI);
    extensionAPI.ui.commandPalette.addCommand({
      label: CMD_PAGE,
      callback: async () => openMap(await currentPageUid())
    });
    extensionAPI.ui.commandPalette.addCommand({
      label: CMD_BLOCK,
      callback: async () => openMap(await focusedOrPageUid())
    });
    window.roamAlphaAPI.ui.blockContextMenu.addCommand({
      label: CTX_LABEL,
      callback: (ctx) => openMap(ctx["block-uid"])
    });
    ensureIcon();
    iconTimer = setInterval(ensureIcon, 1500);
    console.log("[mindmap] loaded");
  },
  async onunload() {
    clearInterval(iconTimer);
    removeIcon();
    if (current) await current.close();
    window.roamAlphaAPI.ui.blockContextMenu.removeCommand({ label: CTX_LABEL });
    removeStyles();
    ext = null;
    console.log("[mindmap] unloaded");
  }
};
export {
  extension_default as default
};
