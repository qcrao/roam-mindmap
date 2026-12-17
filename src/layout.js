// 布局：XMind「思维导图」结构——根居中，一级分支左右平衡，往外逐层水平展开。
// 纯函数：输入树 + 每个节点的实测尺寸，输出每个节点的左上角坐标。根中心在 (0, 0)。

export const GAP = {
  rootH: 64, // 根 → 一级的水平距离
  h: 36, // 其余层级的水平距离
  v1: 22, // 一级分支之间的垂直间距
  v: 10, // 其余兄弟之间的垂直间距
};

const visibleChildren = (node) => (node.open ? node.children : []);

/**
 * 给一级子节点分配左右（1 = 右，-1 = 左）。
 * 已有分配的保持不动（避免新增节点时整张图跳来跳去）；新节点放到当前较轻的一侧。
 * 没有任何历史时，按顺序把前一半（按子树高度累计）放右边，和 XMind 默认一致。
 */
export function assignSides(root, heightOf, prev = new Map()) {
  const sides = new Map();
  const kids = root.children;
  const known = kids.filter((c) => prev.has(c.uid));
  if (known.length === 0) {
    const total = kids.reduce((s, c) => s + heightOf(c), 0);
    let acc = 0;
    for (const c of kids) {
      const h = heightOf(c);
      // 当前节点的中线还在前一半就放右边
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

/**
 * @param root  normalize() 产出的树
 * @param sizeOf uid => {w, h}
 * @param prevSides 上一次的一级左右分配
 * @returns {positions: Map<uid,{x,y,w,h,side,depth,branch,parentUid}>, sides: Map}
 */
export function layout(root, sizeOf, prevSides, gapOverride) {
  const GAP_ = { ...GAP, ...(gapOverride || {}) };
  if (!root.open) {
    // 中心主题收起：只剩它自己；左右分配原样保留，展开后分支还在原来那一侧
    const rs = sizeOf(root.uid);
    const positions = new Map([[root.uid, { x: -rs.w / 2, y: -rs.h / 2, w: rs.w, h: rs.h, side: 0, depth: 0, branch: -1, parentUid: null }]]);
    return { positions, sides: new Map(prevSides) };
  }
  const heights = new Map();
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
  const positions = new Map();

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
      const branch = typeof branchOf === 'function' ? branchOf(c, i) : branchOf;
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

/**
 * 连线。p = 父节点位置，c = 子节点位置（含 side、depth）。
 * opt.kind: curve | taper | elbow | straight；opt.width：线宽（taper 为起点宽度）；
 * opt.bottom(depth)：该层节点是否是下划线样式（连线接在下划线上而不是中线）。
 * 返回 {d, filled}：filled 为 true 时用 fill 画（渐细枝干），否则用 stroke。
 */
export function edgePath(p, c, opt = {}) {
  const { kind = 'curve', width = 2, bottom = (d) => d > 1 } = opt;
  const side = c.side;
  const anchorY = (n) => (n.depth > 0 && bottom(n.depth) ? n.y + n.h - 1 : n.y + n.h / 2);
  let x1;
  if (p.depth === 0) {
    // 渐细枝干从中心主题内部长出来，其余从中心主题边缘出发
    const inset = kind === 'taper' ? Math.min(18, p.w / 4) : 0;
    x1 = p.x + p.w / 2 + side * (p.w / 2 - inset);
  } else {
    x1 = side > 0 ? p.x + p.w : p.x;
  }
  const y1 = anchorY(p);
  const x2 = side > 0 ? c.x : c.x + c.w;
  const y2 = anchorY(c);
  const mx = (x1 + x2) / 2;
  const f = (n) => Math.round(n * 10) / 10;

  if (kind === 'taper') {
    const w0 = width / 2;
    const w1 = 0.9;
    return {
      filled: true,
      d: `M${f(x1)},${f(y1 - w0)} C${f(mx)},${f(y1 - w0)} ${f(mx)},${f(y2 - w1)} ${f(x2)},${f(y2 - w1)}` +
        ` L${f(x2)},${f(y2 + w1)} C${f(mx)},${f(y2 + w1)} ${f(mx)},${f(y1 + w0)} ${f(x1)},${f(y1 + w0)} Z`,
    };
  }
  if (kind === 'elbow') {
    // 父 → 竖直主干（离父节点 14px）→ 圆角拐到子节点
    const tx = p.depth === 0 ? mx : x1 + side * 14;
    const dy = y2 - y1;
    const r = Math.min(8, Math.abs(dy) / 2, Math.abs(x2 - tx));
    if (Math.abs(dy) < 1) return { filled: false, d: `M${f(x1)},${f(y1)} H${f(x2)}` };
    const sy = Math.sign(dy);
    return {
      filled: false,
      d: `M${f(x1)},${f(y1)} H${f(tx)} V${f(y2 - sy * r)} Q${f(tx)},${f(y2)} ${f(tx + side * r)},${f(y2)} H${f(x2)}`,
    };
  }
  if (kind === 'straight') {
    return { filled: false, d: `M${f(x1)},${f(y1)} L${f(x2)},${f(y2)}` };
  }
  return { filled: false, d: `M${f(x1)},${f(y1)} C${f(mx)},${f(y1)} ${f(mx)},${f(y2)} ${f(x2)},${f(y2)}` };
}

/**
 * 块引用连线：从引用方主题边缘弯到被引用主题边缘，末端带箭头。
 * a、b：{x,y,w,h}（导图坐标）。返回 {d, arrow}：d 是曲线，arrow 是箭头三角形（填充用）。
 */
export function refPath(a, b, clear = null) {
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
  // 箭头方向 = 曲线末端切线（c2 → pb）
  const tx = pb.x - c2.x, ty = pb.y - c2.y;
  const tl = Math.hypot(tx, ty) || 1;
  const ux = tx / tl, uy = ty / tl;
  const size = 9;
  const bx = pb.x - ux * size, by = pb.y - uy * size;
  const arrow = `M${f(pb.x)},${f(pb.y)} L${f(bx - uy * size * 0.5)},${f(by + ux * size * 0.5)} L${f(bx + uy * size * 0.5)},${f(by - ux * size * 0.5)} Z`;
  return { d: `M${f(pa.x)},${f(pa.y)} C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(bx)},${f(by)}`, arrow };
}

/** 从矩形中心朝 toward 方向的射线与矩形边的交点，再往外留 gap。 */
function borderPoint(r, c, toward, gap) {
  const dx = toward.x - c.x, dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const sx = dx ? (r.w / 2 + gap) / Math.abs(dx) : Infinity;
  const sy = dy ? (r.h / 2 + gap) / Math.abs(dy) : Infinity;
  const k = Math.min(sx, sy);
  return { x: c.x + dx * k, y: c.y + dy * k };
}

/** 同侧两个主题：从外侧边出发，绕到 clear.x 再回来，不穿过中间的主题。 */
function refPathOuter(a, b, { side, x }) {
  const f = (n) => Math.round(n * 10) / 10;
  const ax = side > 0 ? a.x + a.w + 4 : a.x - 4;
  const bx = side > 0 ? b.x + b.w + 6 : b.x - 6;
  const ay = a.y + a.h / 2, by = b.y + b.h / 2;
  const size = 9;
  // 箭头水平指向目标（从外侧回来）
  const tipX = bx, baseX = bx + side * size;
  const arrow = `M${f(tipX)},${f(by)} L${f(baseX)},${f(by - size * 0.5)} L${f(baseX)},${f(by + size * 0.5)} Z`;
  // 圆角折线：水平出去 → 竖直 → 水平回来；x 在两者之间所有主题的外侧，不会压到字
  const dir = by >= ay ? 1 : -1;
  const r = Math.min(14, Math.abs(by - ay) / 2);
  const xi = x - side * r;
  return {
    d: `M${f(ax)},${f(ay)} H${f(xi)} Q${f(x)},${f(ay)} ${f(x)},${f(ay + dir * r)} V${f(by - dir * r)} Q${f(x)},${f(by)} ${f(xi)},${f(by)} H${f(baseX)}`,
    arrow,
  };
}
