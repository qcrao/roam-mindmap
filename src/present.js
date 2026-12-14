// 演示模式的幻灯片规划（纯函数）。
// 顺序：全图 → 按文档顺序逐个讲分支（每个一级主题一页；更深的主题只有带子主题时才单独一页）→ 回到全图。
// 每页 = {focus, uids}：focus 是这页讲的主题，uids 是要高亮的主题（focus 和它可见的整棵子树）。

const MAX_SLIDES = 80;

export function planSlides(tree, visible) {
  if (!tree) return [];
  const all = [...visible];
  const slides = [{ focus: tree.uid, uids: all, overview: true }];
  const subtree = (n) => {
    const out = [];
    const walk = (m) => {
      if (!visible.has(m.uid)) return;
      out.push(m.uid);
      m.children.forEach(walk);
    };
    walk(n);
    return out;
  };
  const walk = (n, depth) => {
    if (slides.length >= MAX_SLIDES) return;
    const kids = n.children.filter((c) => visible.has(c.uid));
    if (depth === 1 || (depth > 1 && kids.length)) slides.push({ focus: n.uid, uids: subtree(n) });
    kids.forEach((c) => walk(c, depth + 1));
  };
  tree.children.filter((c) => visible.has(c.uid)).forEach((c) => walk(c, 1));
  if (slides.length > 1) slides.push({ focus: tree.uid, uids: all, overview: true });
  return slides;
}

/** 一组主题的外接矩形（导图坐标）。 */
export function boxOf(positions, uids) {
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

/** 让矩形居中铺满视口的视图参数（留边，放大有上限，小分支不会被放得太夸张）。 */
export function fitBox(box, vw, vh, { pad = 80, maxScale = 1.8, minScale = 0.15 } = {}) {
  const w = Math.max(1, box.x2 - box.x1);
  const h = Math.max(1, box.y2 - box.y1);
  const s = Math.max(minScale, Math.min(maxScale, (vw - pad * 2) / w, (vh - pad * 2) / h));
  return { s, tx: vw / 2 - s * (box.x1 + box.x2) / 2, ty: vh / 2 - s * (box.y1 + box.y2) / 2 };
}
