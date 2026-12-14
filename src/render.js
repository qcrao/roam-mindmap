// 轻量 Roam 行内渲染器：把常见语法转成和 Roam 同 class 的 HTML。
//
// 为什么不全用 ui.components.renderString：2026-12-14 实测，renderString 计入 Roam 的
// "1500 次/分钟" mutation 限额。打开 2000 个节点的导图会把限额用光，接下来一分钟里
// 用户自己的编辑（导图里的新建/移动/删除）全部报错。所以只有本渲染器处理不了的内容
// （{{组件}}、图片、LaTeX、代码块等）才交给 renderString，并且有预算上限（见 view.js）。

const esc = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 渲染器处理不了、需要交给 Roam 的内容。 */
const COMPLEX = /\{\{|!\[|\$\$|```|<iframe|:hiccup|\[\[>\]\]/;

/** 纯文本（没有任何标记字符）可以直接 textContent，完全不用解析。 */
const MARKUP = /[[\]()#*_^~`{}$!:]|https?:/;

export function isPlain(text) {
  return !MARKUP.test(text);
}

const TODO = /\{\{\[\[(TODO|DONE)\]\]\}\}|\{\{(TODO|DONE)\}\}/g;

export function isComplex(text) {
  return COMPLEX.test(text.replace(TODO, ''));
}

const checkbox = (done) =>
  `<span class="mm-check${done ? ' mm-done' : ''}">${done ? '☑' : '☐'}</span>`;

const pageRef = (title) =>
  `<span data-link-title="${esc(title)}"><span class="rm-page-ref__brackets">[[</span>` +
  `<span class="rm-page-ref rm-page-ref--link">${esc(title)}</span>` +
  `<span class="rm-page-ref__brackets">]]</span></span>`;

const tagRef = (title) =>
  `<span data-tag="${esc(title)}" class="rm-page-ref rm-page-ref--tag">#${esc(title)}</span>`;

/** 找到与 start 处 "[[" 配对的 "]]"（支持嵌套 [[a [[b]]]]），返回 "]]" 的下标或 -1。 */
function matchBrackets(text, start) {
  let depth = 0;
  for (let i = start; i < text.length - 1; i++) {
    if (text[i] === '[' && text[i + 1] === '[') {
      depth++;
      i++;
    } else if (text[i] === ']' && text[i + 1] === ']') {
      depth--;
      if (depth === 0) return i;
      i++;
    }
  }
  return -1;
}

const PAIRS = [
  ['**', 'strong', 'rm-bold'],
  ['__', 'em', 'rm-italics'],
  ['^^', 'span', 'rm-highlight'],
  ['~~', 'del', 'rm-strikethrough'],
];

/**
 * 行内渲染。resolveRef(uid) => 被引用块的文本（或 null）。
 * 返回 HTML 字符串；调用方应先用 isComplex 判断是否需要 renderString。
 */
export function renderInline(text, resolveRef = () => null, depth = 0) {
  let out = '';
  let i = 0;
  let plain = '';
  const flush = () => {
    out += esc(plain);
    plain = '';
  };
  while (i < text.length) {
    const rest = text.slice(i);

    // {{[[TODO]]}} / {{[[DONE]]}}
    if (text[i] === '{') {
      const m = /^\{\{(?:\[\[)?(TODO|DONE)(?:\]\])?\}\}/.exec(rest);
      if (m) {
        flush();
        out += checkbox(m[1] === 'DONE');
        i += m[0].length;
        continue;
      }
    }
    // 行内代码：内部不再解析
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out += `<code>${esc(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    // [[页面]]（可嵌套）
    if (rest.startsWith('[[')) {
      const end = matchBrackets(text, i);
      if (end > 0) {
        flush();
        out += pageRef(text.slice(i + 2, end));
        i = end + 2;
        continue;
      }
    }
    // #[[标签]]
    if (rest.startsWith('#[[')) {
      const end = matchBrackets(text, i + 1);
      if (end > 0) {
        flush();
        out += tagRef(text.slice(i + 3, end));
        i = end + 2;
        continue;
      }
    }
    // #标签：前面必须是开头或空白
    if (text[i] === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      const m = /^#([^\s#,.!?;:()[\]{}"'`]+)/u.exec(rest);
      if (m) {
        flush();
        out += tagRef(m[1]);
        i += m[0].length;
        continue;
      }
    }
    // ((块引用))
    if (rest.startsWith('((')) {
      const m = /^\(\(([\w-]{9})\)\)/.exec(rest);
      if (m) {
        flush();
        const ref = depth < 2 ? resolveRef(m[1]) : null;
        const inner = ref == null ? esc(m[0]) : renderInline(ref, resolveRef, depth + 1);
        out += `<span class="rm-block-ref" data-uid="${m[1]}"><span>${inner}</span></span>`;
        i += m[0].length;
        continue;
      }
    }
    // [别名](链接)
    if (text[i] === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
      if (m) {
        flush();
        out += `<a class="rm-alias rm-alias--external">${renderInline(m[1], resolveRef, depth + 1)}</a>`;
        i += m[0].length;
        continue;
      }
    }
    // 裸链接
    if (text[i] === 'h' && /^https?:\/\//.test(rest)) {
      const m = /^https?:\/\/[^\s<>()]+/.exec(rest);
      flush();
      out += `<a class="rm-alias rm-alias--external">${esc(m[0])}</a>`;
      i += m[0].length;
      continue;
    }
    // **粗体** __斜体__ ^^高亮^^ ~~删除线~~
    const pair = PAIRS.find(([mark]) => rest.startsWith(mark));
    if (pair) {
      const [mark, tag, cls] = pair;
      const end = text.indexOf(mark, i + 2);
      if (end > i + 2) {
        flush();
        out += `<${tag} class="${cls}">${renderInline(text.slice(i + 2, end), resolveRef, depth)}</${tag}>`;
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

/** 导出、标题等场景：去掉标记只留文字。 */
export function plainText(text) {
  return (text || '')
    .replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/#\[\[([^\]]*)\]\]/g, '$1')
    .replace(/\*\*|__|\^\^|~~/g, '')
    .replace(/(^|\s)#(\S+)/g, '$1$2')
    .trim();
}
