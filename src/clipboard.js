// 剪贴板：主题子树 ⇄ 缩进大纲文本。纯函数，便于测试。
// 复制出去的文本是 Roam 自己的格式（"- " + 每层 4 个空格），粘回 Roam 大纲里也能正确还原层级。

const INDENT = '    ';

/**
 * 子树 → 大纲文本。trees: [{text, children: [...]}]
 * 块内换行：续行缩进到 "- " 之后对齐（Roam 复制出来也是这样），解析时会接回同一个块。
 */
export function toOutline(trees) {
  const lines = [];
  const walk = (n, depth) => {
    const pad = INDENT.repeat(depth);
    const [first, ...rest] = String(n.text ?? '').split('\n');
    lines.push(`${pad}- ${first}`);
    for (const r of rest) lines.push(`${pad}  ${r}`);
    (n.children || []).forEach((c) => walk(c, depth + 1));
  };
  trees.forEach((t) => walk(t, 0));
  return lines.join('\n');
}

/**
 * 大纲 / 普通多行文本 → 子树。规则：
 * - 每个非空行一个主题；前导的 "- " "* " "+ " "• " 去掉，"1. " 这类编号保留（那是内容）
 * - 层级按缩进（Tab 算 4 个空格），用缩进栈判断，所以 2 空格、4 空格、Tab 都行
 * - 某行没有项目符号、且缩进比上一个有符号的行更深 → 视为上一块的续行（块内换行）
 */
export function parseOutline(text) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const roots = [];
  const stack = []; // [{indent, node}]
  let lastBulleted = null; // {indent, node}
  let anyBullet = false;
  for (const line of raw) if (/^\s*[-*+•]\s/.test(line)) anyBullet = true;

  for (const line of raw) {
    if (!line.trim()) continue;
    const expanded = line.replace(/\t/g, INDENT);
    const indent = expanded.length - expanded.trimStart().length;
    const body = expanded.trimStart();
    const m = body.match(/^[-*+•]\s+(.*)$/) || (body === '-' ? ['', ''] : null);
    if (anyBullet && !m && lastBulleted && indent > lastBulleted.indent) {
      // 续行：保留相对缩进之外的内容
      lastBulleted.node.text += '\n' + body;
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

export function countTrees(trees) {
  let n = 0;
  const walk = (t) => {
    n++;
    (t.children || []).forEach(walk);
  };
  trees.forEach(walk);
  return n;
}

/** 从导图的树节点取出要复制的子树（只要 text 和 children）。 */
export function snapshot(node) {
  return { text: node.text ?? '', children: node.children.map(snapshot) };
}
