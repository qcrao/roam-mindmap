// 导图操作里的纯逻辑：选择归一化、TODO 切换、块引用提取。都不碰 Roam API，便于测试。

/**
 * 多选归一化：去掉根、去掉"祖先也被选中"的节点（操作祖先就够了），按文档顺序排列。
 * order: uid → 先序遍历序号。
 */
export function topmost(index, uids, rootUid, order) {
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

/** 先序遍历序号（文档顺序）。 */
export function docOrder(tree) {
  const m = new Map();
  let i = 0;
  const walk = (n) => {
    m.set(n.uid, i++);
    n.children.forEach(walk);
  };
  if (tree) walk(tree);
  return m;
}

// Roam 的任务标记有两种写法：{{[[TODO]]}} 和 {{TODO}}
const TODO_RE = /^\{\{(\[\[)?TODO(\]\])?\}\}\s?/;
const DONE_RE = /^\{\{(\[\[)?DONE(\]\])?\}\}\s?/;

export function todoState(text) {
  if (TODO_RE.test(text)) return 'todo';
  if (DONE_RE.test(text)) return 'done';
  return 'none';
}

/** 把文本设成指定任务状态（none / todo / done），保留正文。 */
export function setTodo(text, state) {
  const body = String(text ?? '').replace(TODO_RE, '').replace(DONE_RE, '');
  if (state === 'todo') return `{{[[TODO]]}} ${body}`;
  if (state === 'done') return `{{[[DONE]]}} ${body}`;
  return body;
}

/** ⌘Enter 的循环：无 → TODO → DONE → 无（和 Roam 一致）。 */
export function nextTodo(state) {
  return state === 'none' ? 'todo' : state === 'todo' ? 'done' : 'none';
}

/** 文本里引用的块 uid：((uid))、{{embed: ((uid))}}。去重，保持出现顺序。 */
export function extractRefs(text) {
  const out = [];
  const s = String(text ?? '');
  const re = /\(\(([\w-]{9})\)\)/g;
  let m;
  while ((m = re.exec(s))) {
    if (s.slice(Math.max(0, m.index - 2), m.index) === '](') continue; // [别名](((uid)))：是链接文字，不算连线
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** 在文本末尾追加对 uid 的块引用（连线）。 */
export function appendRef(text, uid) {
  const t = String(text ?? '');
  return `${t}${t && !/\s$/.test(t) ? ' ' : ''}((${uid}))`;
}

/**
 * 去掉文本里对 uid 的引用（含 {{embed: ((uid))}}）。只删引用本身和紧挨着的一个空格，
 * 文本其他部分（换行、缩进、代码块、[别名](((uid)))）原样保留。
 */
export function removeRef(text, uid) {
  const u = uid.replace(/[-]/g, '\\-');
  const ref = `(?:\\{\\{(?:\\[\\[)?embed(?:\\]\\])?:\\s*\\(\\(${u}\\)\\)\\s*\\}\\}|(?<!\\]\\()\\(\\(${u}\\)\\))`;
  return String(text ?? '')
    .replace(new RegExp(`[ \\t]${ref}(?=$|\\n)`, 'g'), '') // 行尾的引用：连同前面的一个空格
    .replace(new RegExp(`${ref} ?`, 'g'), ''); // 其余位置：连同后面的一个空格
}
