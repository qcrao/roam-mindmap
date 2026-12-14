// 数据层：从 Roam 拉取以 rootUid 为根的整棵树，并封装所有写操作。
// 写操作全部走 roamAlphaAPI.data.block.*，每次调用都是 Roam 原生撤销栈里的一步
// （2026-12-14 实测：create / move / 整棵子树 delete 都能被一次 ⌘Z 完整还原，uid 不变）。

const PULL_PATTERN =
  '[:block/uid :block/string :node/title :block/order :block/open {:block/children ...}]';

const api = () => window.roamAlphaAPI;

/** 把 Roam pull 结果转成 {uid, text, isPage, open, children[]}，children 按 order 排序。 */
export function normalize(raw) {
  if (!raw) return null;
  const kids = (raw[':block/children'] || [])
    .slice()
    .sort((a, b) => (a[':block/order'] ?? 0) - (b[':block/order'] ?? 0))
    .map(normalize);
  const isPage = raw[':node/title'] != null;
  return {
    uid: raw[':block/uid'],
    text: isPage ? raw[':node/title'] : raw[':block/string'] ?? '',
    isPage,
    // Roam 里块默认展开；只有显式 false 才算折叠
    open: raw[':block/open'] !== false,
    children: kids,
  };
}

export function loadTree(rootUid) {
  const raw = api().pull(PULL_PATTERN, [':block/uid', rootUid]);
  return normalize(raw);
}

/** 建立 uid → {node, parent, index} 索引，方便导航和写操作。 */
export function indexTree(root) {
  const map = new Map();
  const walk = (node, parent, index, depth) => {
    map.set(node.uid, { node, parent, index, depth });
    node.children.forEach((c, i) => walk(c, node, i, depth + 1));
  };
  if (root) walk(root, null, 0, 0);
  return map;
}

export function isDescendant(index, ancestorUid, uid) {
  let cur = index.get(uid);
  while (cur && cur.parent) {
    if (cur.parent.uid === ancestorUid) return true;
    cur = index.get(cur.parent.uid);
  }
  return false;
}

export function countSubtree(node) {
  return 1 + node.children.reduce((s, c) => s + countSubtree(c), 0);
}

// ---------- 写操作 ----------

export async function createBlock(parentUid, order, string = '') {
  const uid = api().util.generateUID();
  await api().data.block.create({
    location: { 'parent-uid': parentUid, order },
    block: { uid, string },
  });
  return uid;
}

export function moveBlock(uid, parentUid, order) {
  return api().data.block.move({
    location: { 'parent-uid': parentUid, order },
    block: { uid },
  });
}

export function reorderChildren(parentUid, uids) {
  return api().data.block.reorderBlocks({ location: { 'parent-uid': parentUid }, blocks: uids });
}

export function deleteBlock(uid) {
  return api().data.block.delete({ block: { uid } });
}

export function setOpen(uid, open) {
  return api().data.block.update({ block: { uid, open } });
}

/**
 * 计算"把 dragUid 放到 target 的 before/after/child 位置"对应的写操作参数。
 * 纯函数，便于测试。返回 {kind:'reorder', parentUid, uids} 或 {kind:'move', parentUid, order}，
 * 或 null（非法：拖到自身/后代、或位置没变）。
 */
export function planDrop(index, dragUid, targetUid, where) {
  if (dragUid === targetUid) return null;
  if (isDescendant(index, dragUid, targetUid)) return null;
  const drag = index.get(dragUid);
  const target = index.get(targetUid);
  if (!drag || !target || !drag.parent) return null;

  if (where === 'child') {
    if (drag.parent.uid === targetUid) return null;
    return { kind: 'move', parentUid: targetUid, order: 'last' };
  }
  if (!target.parent) return null; // 根节点没有兄弟
  const parent = target.parent;
  const siblings = parent.children.map((c) => c.uid);
  if (drag.parent.uid === parent.uid) {
    const rest = siblings.filter((u) => u !== dragUid);
    const ti = rest.indexOf(targetUid);
    rest.splice(where === 'before' ? ti : ti + 1, 0, dragUid);
    if (rest.join() === siblings.join()) return null;
    return { kind: 'reorder', parentUid: parent.uid, uids: rest };
  }
  const ti = siblings.indexOf(targetUid);
  return { kind: 'move', parentUid: parent.uid, order: where === 'before' ? ti : ti + 1 };
}

/** 同级上移/下移一位（Alt+↑/↓）。返回新的 uid 顺序或 null。 */
export function planShift(index, uid, delta) {
  const e = index.get(uid);
  if (!e || !e.parent) return null;
  const uids = e.parent.children.map((c) => c.uid);
  const to = e.index + delta;
  if (to < 0 || to >= uids.length) return null;
  uids.splice(e.index, 1);
  uids.splice(to, 0, uid);
  return { parentUid: e.parent.uid, uids };
}

/** 从页面到 uid 的父级（不含 uid 自己），自上而下：[{uid, text, isPage}]。 */
export function ancestors(uid) {
  const out = [];
  let cur = uid;
  for (let guard = 0; guard < 100; guard++) {
    const raw = api().pull('[{:block/_children [:block/uid :block/string :node/title]}]', [':block/uid', cur]);
    const p = raw?.[':block/_children']?.[0];
    if (!p) break;
    const isPage = p[':node/title'] != null;
    out.unshift({ uid: p[':block/uid'], text: isPage ? p[':node/title'] : p[':block/string'] ?? '', isPage });
    if (isPage) break;
    cur = p[':block/uid'];
  }
  return out;
}

export function updateString(uid, string) {
  return api().data.block.update({ block: { uid, string } });
}

/** 直接从数据库读当前子块顺序（写入后本地索引已过期时用）。 */
export function childUids(uid) {
  const raw = api().pull('[{:block/children [:block/uid :block/order]}]', [':block/uid', uid]);
  return (raw?.[':block/children'] || []).slice().sort((a, b) => a[':block/order'] - b[':block/order']).map((c) => c[':block/uid']);
}
