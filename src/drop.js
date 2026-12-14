// 拖拽落点计算（纯函数，便于测试）。仿 XMind：不必精确压在主题上——
// 鼠标在某主题外侧的空白里，就插到它的子主题之间；压在主题上，中部 = 当子主题，上下沿 = 插到它前/后。

const HOVER_PAD = 4; // 主题矩形外扩，压线也算压中
const REACH_X = 320; // 主题外侧多远之内还算"在它右边"
const REACH_Y = 90; // 子主题列上下多远之内还算
const SLOT_GAP = 20; // 插到列首/列尾时，占位框离相邻主题的距离

/**
 * @param {object} a
 * @param {Map} a.positions uid → {x,y,w,h,side,depth,parentUid}
 * @param {Map} a.index uid → {node,parent,index,depth}
 * @param {string} a.rootUid
 * @param {string} a.dragUid
 * @param {number} a.mx 鼠标在导图坐标系里的位置
 * @param {number} a.my
 * @param {number} [a.hGap] 父子水平间距（用于没有子主题时放占位框）
 * @returns {null | {parentUid, side, index, kids, slot:{x,y}, onTopOf?:string}}
 *   kids：插入位置所在的那一列（同侧、可见、不含被拖的），index：插到 kids 的第几个前面
 */
export function computeDrop({ positions, index, rootUid, dragUid, mx, my, hGap = 36, banned: bannedIn }) {
  const root = positions.get(rootUid);
  if (!root) return null;
  // 多选拖动时调用方传入所有被拖主题子树的并集
  const banned = bannedIn || subtreeUids(index, dragUid);
  const rootCx = root.x + root.w / 2;

  // 1. 直接压在某个主题上
  for (const [uid, p] of positions) {
    if (banned.has(uid)) continue;
    if (mx < p.x - HOVER_PAD || mx > p.x + p.w + HOVER_PAD || my < p.y - HOVER_PAD || my > p.y + p.h + HOVER_PAD) continue;
    if (uid === rootUid) {
      const side = mx < rootCx ? -1 : 1;
      return slotAt(positions, index, rootUid, uid, side, banned, Infinity, my, hGap, uid);
    }
    const fy = (my - p.y) / p.h;
    if (fy > 0.3 && fy < 0.7) return slotAt(positions, index, rootUid, uid, p.side, banned, Infinity, my, hGap, uid);
    // 插到它前/后：在父主题那一列里按位置算
    const parentUid = p.parentUid;
    const kids = visibleKids(positions, index, rootUid, parentUid, p.side, banned);
    const i = kids.indexOf(uid);
    return slotAt(positions, index, rootUid, parentUid, p.side, banned, fy <= 0.3 ? i : i + 1, my, hGap, uid);
  }

  // 2. 在空白处：找"外侧边缘在鼠标内侧、且竖直方向够近"的主题当父主题，越近越深越优先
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
    // 子主题列的左边缘之外才算"进了这一列"，否则更像是要当它的兄弟
    const score = dy * 2 + dx * 0.6;
    if (!best || score < best.score) best = { uid, score };
  }
  if (!best) return null;
  return slotAt(positions, index, rootUid, best.uid, side, banned, null, my, hGap, null);
}

/** 被拖主题和它的整棵子树（不能拖到自己里面）。 */
export function subtreeUids(index, uid) {
  const out = new Set();
  const walk = (n) => {
    out.add(n.uid);
    n.children.forEach(walk);
  };
  const e = index.get(uid);
  if (e) walk(e.node);
  return out;
}

/** 某主题在导图上可见的子主题（根主题只取一侧），去掉被拖的那棵。 */
function visibleKids(positions, index, rootUid, parentUid, side, banned) {
  const e = index.get(parentUid);
  if (!e) return [];
  return e.node.children
    .map((c) => c.uid)
    .filter((u) => !banned.has(u) && positions.has(u) && (parentUid !== rootUid || positions.get(u).side === side));
}

/**
 * 在 parentUid 的子主题列里定插入位置和占位框坐标。
 * at：明确的插入下标；null = 按鼠标高度算；Infinity = 放到最后。
 */
function slotAt(positions, index, rootUid, parentUid, side, banned, at, my, hGap, onTopOf) {
  const p = positions.get(parentUid);
  const kids = visibleKids(positions, index, rootUid, parentUid, side, banned);
  let i = at;
  if (i === null) {
    i = kids.length;
    for (let k = 0; k < kids.length; k++) {
      const q = positions.get(kids[k]);
      if (my < q.y + q.h / 2) { i = k; break; }
    }
  } else if (i === Infinity) i = kids.length;

  let x, y;
  let room = Infinity; // 插入处上下可用的空隙（插在两个主题中间时才有限）
  if (kids.length) {
    // 对齐到这一列的内侧边缘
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
  // 折叠着的父主题：子主题看不见，只能放到最后
  const e = index.get(parentUid);
  const collapsed = parentUid !== rootUid && e && !e.node.open && e.node.children.length > 0;
  if (collapsed) i = Infinity;
  return { parentUid, side, index: i, kids, slot: { x, y, room }, onTopOf, collapsed };
}

/**
 * 把落点转成 planDrop 的参数：{targetUid, where}。kids 为空（或折叠）就当子主题追加。
 */
export function dropToTarget(drop) {
  const { parentUid, index: i, kids, collapsed } = drop;
  if (collapsed || !kids.length) return { targetUid: parentUid, where: 'child' };
  if (i < kids.length) return { targetUid: kids[i], where: 'before' };
  return { targetUid: kids[kids.length - 1], where: 'after' };
}
