// 导出 PNG / SVG。不引第三方库：按导图里每个元素的实际位置和计算样式生成一份"绘制清单"
// （矩形、文字片段、连线、图片），同一份清单输出为 SVG 文本，或画到 canvas 上得到 PNG。
// PNG 用 canvas 画，能直接用 Roam 页面里已经加载的字体（Inter 等），和屏幕上一模一样。
// 跨域图片（没有 CORS 头）画进 canvas 会"污染"画布、导致无法导出，所以先检测，画不了就画占位框。

const PAD = 48;
const MAX_SIDE = 16384; // 浏览器 canvas 单边上限
const MAX_PIXELS = 48e6; // 控制内存

/**
 * 收集绘制清单。坐标统一换算到导图坐标系（和 positions 一致，不受当前缩放影响）。
 * @param {object} v MindMapView 实例
 */
export function buildScene(v) {
  const vr = v.viewport.getBoundingClientRect();
  // 用画布实际生效的变换（v.view 要等下一帧才写进 DOM，过渡动画中也可能是中间值），节点和连线才对得上
  const m = new DOMMatrixReadOnly(getComputedStyle(v.stage).transform === 'none' ? undefined : getComputedStyle(v.stage).transform);
  const tx = m.e, ty = m.f, s = m.a || 1;
  const toMap = (r) => ({ x: (r.left - vr.left - tx) / s, y: (r.top - vr.top - ty) / s, w: r.width / s, h: r.height / s });
  const items = [];

  // 连线（主线 + 块引用连线）：直接取 SVG 里的 path
  for (const svg of [v.svg, v.refsSvg]) {
    if (!svg) continue;
    for (const p of svg.querySelectorAll('path')) {
      items.push({
        t: 'path', d: p.getAttribute('d'),
        fill: resolveColor(p.getAttribute('fill'), v.overlay), stroke: resolveColor(p.getAttribute('stroke'), v.overlay),
        width: +p.getAttribute('stroke-width') || 0, dash: p.getAttribute('stroke-dasharray') || '',
        opacity: +(p.getAttribute('opacity') ?? getComputedStyle(p).opacity ?? 1) * (+getComputedStyle(svg).opacity || 1),
      });
    }
  }

  for (const rec of v.els.values()) walk(rec.el, 1, items, toMap);

  // 外接框
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const it of items) {
    const b = it.t === 'path' ? pathBox(it.d) : it;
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
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  const cls = el.classList;
  if (cls.contains('mm-edit') || cls.contains('katex-mathml') || el.tagName === 'INPUT' || el.tagName === 'SCRIPT') return;
  if (cls.contains('react-resizable-handle')) return;
  const a = alpha * (parseFloat(cs.opacity) || 0);
  if (a <= 0.01) return;
  const r = el.getBoundingClientRect();
  if (r.width <= 1 && r.height <= 1 && cs.overflow === 'hidden') return; // 视觉隐藏（屏幕阅读器用）的元素
  const box = toMap(r);

  // 背景与边框
  const rr = cs.borderTopLeftRadius;
  const radius = rr.endsWith('%') ? Math.min(box.w, box.h) * parseFloat(rr) / 100 : Math.min(parseFloat(rr) || 0, box.w / 2, box.h / 2);
  const grad = parseGradient(cs.backgroundImage);
  const bgc = normColor(cs.backgroundColor);
  if (grad || !isTransparent(bgc)) {
    // background-clip：背景只画到边框内侧（Roam 的项目符号是 13px 的框、4px 透明边，实际只露出 5px 的圆点）
    let bb = box, br = radius;
    if (cs.backgroundClip === 'padding-box' || cs.backgroundClip === 'content-box') {
      const pad = cs.backgroundClip === 'content-box';
      const l = (parseFloat(cs.borderLeftWidth) || 0) + (pad ? parseFloat(cs.paddingLeft) || 0 : 0);
      const r = (parseFloat(cs.borderRightWidth) || 0) + (pad ? parseFloat(cs.paddingRight) || 0 : 0);
      const t = (parseFloat(cs.borderTopWidth) || 0) + (pad ? parseFloat(cs.paddingTop) || 0 : 0);
      const b = (parseFloat(cs.borderBottomWidth) || 0) + (pad ? parseFloat(cs.paddingBottom) || 0 : 0);
      bb = { x: box.x + l, y: box.y + t, w: Math.max(0, box.w - l - r), h: Math.max(0, box.h - t - b) };
      br = Math.min(cs.borderTopLeftRadius.endsWith('%') ? Infinity : Math.max(0, radius - t), bb.w / 2, bb.h / 2);
    }
    items.push({ t: 'rect', ...bb, r: br, fill: grad ? null : bgc, grad, opacity: a });
  }
  const sides = ['Top', 'Right', 'Bottom', 'Left'].map((k) => ({
    w: parseFloat(cs[`border${k}Width`]) || 0, c: normColor(cs[`border${k}Color`]), st: cs[`border${k}Style`],
  }));
  const vis = sides.filter((b) => b.w > 0 && b.st !== 'none' && !isTransparent(b.c));
  if (vis.length === 4 && sides.every((b) => b.w === sides[0].w && b.c === sides[0].c)) {
    const bw = sides[0].w;
    if (sides[0].st === 'double' && bw >= 3) {
      const t = bw / 3;
      items.push({ t: 'rect', x: box.x + t / 2, y: box.y + t / 2, w: box.w - t, h: box.h - t, r: radius, stroke: sides[0].c, sw: t, opacity: a });
      items.push({ t: 'rect', x: box.x + bw - t / 2, y: box.y + bw - t / 2, w: box.w - 2 * bw + t, h: box.h - 2 * bw + t, r: Math.max(0, radius - bw), stroke: sides[0].c, sw: t, opacity: a });
    } else {
      items.push({ t: 'rect', x: box.x + bw / 2, y: box.y + bw / 2, w: box.w - bw, h: box.h - bw, r: Math.max(0, radius - bw / 2), stroke: sides[0].c, sw: bw, opacity: a });
    }
  } else {
    const [T, R, B, L] = sides;
    const strip = (b, x, y, w, h) => {
      if (b.w > 0 && b.st !== 'none' && !isTransparent(b.c)) items.push({ t: 'rect', x, y, w, h, r: 0, fill: b.c, opacity: a });
    };
    strip(T, box.x, box.y, box.w, T.w);
    strip(B, box.x, box.y + box.h - B.w, box.w, B.w);
    strip(L, box.x, box.y, L.w, box.h);
    strip(R, box.x + box.w - R.w, box.y, R.w, box.h);
  }

  if (el.tagName === 'IMG' || el.tagName === 'CANVAS') {
    items.push({ t: 'image', ...box, el, src: el.tagName === 'IMG' ? el.currentSrc || el.src : null, opacity: a });
    return;
  }
  if (el.tagName === 'IFRAME' || el.tagName === 'VIDEO') {
    // 视频、网页嵌入画不出来：画一个带 ▶ 的占位框
    items.push({ t: 'media', ...box, opacity: a });
    return;
  }
  if (el.tagName === 'svg' || el.tagName === 'SVG') return; // 图标类内联 svg 不导出

  for (const child of el.childNodes) {
    if (child.nodeType === 1) walk(child, a, items, toMap);
    else if (child.nodeType === 3 && child.textContent.trim()) textRuns(child, cs, a, items, toMap);
  }
}

/** 文字节点 → 按行切成若干片段，每片段记下位置和字体。 */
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
    items.push({ t: 'text', text: str.replace(/\s+$/, ''), x: b.x, y: b.y, w: b.w, h: b.h, font, size: parseFloat(cs.fontSize), color, deco, opacity: alpha });
  };
  if (rects.length <= 1) {
    if (rects[0]) push(text, rects[0]);
    return;
  }
  // 跨行：逐字取位置，按行分组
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
  return !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
}

/** Chrome 把 color-mix 的计算值写成 color(srgb r g b / a)：转成 rgba()，SVG 查看器和老工具都认。 */
export function normColor(c) {
  if (!c) return c;
  const m = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.e-]+%?))?\)$/.exec(c.trim());
  if (!m) return c;
  const ch = (v) => Math.round(Math.min(1, Math.max(0, +v)) * 255);
  let a = m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4];
  a = Math.round(a * 1000) / 1000;
  return a >= 1 ? `rgb(${ch(m[1])}, ${ch(m[2])}, ${ch(m[3])})` : `rgba(${ch(m[1])}, ${ch(m[2])}, ${ch(m[3])}, ${a})`;
}

function resolveColor(c, scope) {
  if (!c || c === 'none') return null;
  const m = c.match(/^var\((--[\w-]+)\)$/);
  return normColor(m ? getComputedStyle(scope).getPropertyValue(m[1]).trim() : c);
}

/** "linear-gradient(135deg, rgb(..) 0%, rgb(..))" → {angle, stops:[{c, p}]}；不是线性渐变返回 null。 */
export function parseGradient(bgImage) {
  const m = /^linear-gradient\((.*)\)$/.exec(String(bgImage || '').trim());
  if (!m) return null;
  const parts = splitTop(m[1]);
  let angle = 180;
  if (/deg$/.test(parts[0])) angle = parseFloat(parts.shift());
  else if (/^to /.test(parts[0])) {
    const dir = parts.shift();
    angle = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270 }[dir] ?? 180;
  }
  const stops = parts.map((p, i) => {
    const mm = /^(.*?)(?:\s+([\d.]+)%)?$/.exec(p.trim());
    return { c: normColor(mm[1].trim()), p: mm[2] != null ? +mm[2] / 100 : i / Math.max(1, parts.length - 1) };
  });
  return stops.length >= 2 ? { angle, stops } : null;
}

function splitTop(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** CSS 渐变角度 → 起止点（和 CSS 规范一致：渐变线长度刚好覆盖整个盒子）。 */
export function gradientLine(g, x, y, w, h) {
  const t = (g.angle * Math.PI) / 180;
  const dx = Math.sin(t), dy = -Math.cos(t);
  const len = Math.abs(w * dx) + Math.abs(h * dy);
  const cx = x + w / 2, cy = y + h / 2;
  return { x1: cx - (dx * len) / 2, y1: cy - (dy * len) / 2, x2: cx + (dx * len) / 2, y2: cy + (dy * len) / 2 };
}

export function pathBox(d) {
  // 只用到绝对坐标命令：M L C Q 是坐标对，H 只有 x，V 只有 y，Z 无参数
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  let cx = 0, cy = 0;
  const addX = (x) => { cx = x; x1 = Math.min(x1, x); x2 = Math.max(x2, x); };
  const addY = (y) => { cy = y; y1 = Math.min(y1, y); y2 = Math.max(y2, y); };
  for (const [, cmd, args] of String(d).matchAll(/([MLCQHVZ])([^MLCQHVZ]*)/gi)) {
    const n = (args.match(/-?\d*\.?\d+(?:e-?\d+)?/gi) || []).map(Number);
    const c = cmd.toUpperCase();
    if (c === 'H') n.forEach(addX);
    else if (c === 'V') n.forEach(addY);
    else for (let k = 0; k + 1 < n.length; k += 2) { addX(n[k]); addY(n[k + 1]); }
  }
  void cx; void cy;
  if (!isFinite(x1)) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// ---------------- SVG ----------------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function sceneToSVG({ items, box, bg }) {
  const defs = [];
  const body = [];
  let gid = 0;
  for (const it of items) {
    const op = it.opacity != null && it.opacity < 0.999 ? ` opacity="${+it.opacity.toFixed(3)}"` : '';
    if (it.t === 'path') {
      body.push(`<path d="${esc(it.d)}" fill="${esc(it.fill || 'none')}"${it.stroke ? ` stroke="${esc(it.stroke)}" stroke-width="${it.width}" stroke-linecap="round" stroke-linejoin="round"` : ''}${it.dash ? ` stroke-dasharray="${esc(it.dash)}"` : ''}${op}/>`);
    } else if (it.t === 'rect') {
      let fill = it.fill ? esc(it.fill) : 'none';
      if (it.grad) {
        const id = `g${gid++}`;
        const l = gradientLine(it.grad, it.x, it.y, it.w, it.h);
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${r2(l.x1)}" y1="${r2(l.y1)}" x2="${r2(l.x2)}" y2="${r2(l.y2)}">${it.grad.stops.map((s) => `<stop offset="${s.p}" stop-color="${esc(s.c)}"/>`).join('')}</linearGradient>`);
        fill = `url(#${id})`;
      }
      body.push(`<rect x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" rx="${r2(it.r || 0)}" fill="${fill}"${it.stroke ? ` stroke="${esc(it.stroke)}" stroke-width="${it.sw}"` : ''}${op}/>`);
    } else if (it.t === 'text') {
      const deco = /line-through|underline/.test(it.deco) ? ` text-decoration="${esc(it.deco.split(' ')[0])}"` : '';
      body.push(`<text x="${r2(it.x)}" y="${r2(it.y + it.h / 2)}" dominant-baseline="central" style="font:${esc(it.font)}" fill="${esc(it.color)}" textLength="${r2(it.w)}" lengthAdjust="spacingAndGlyphs" xml:space="preserve"${deco}${op}>${esc(it.text)}</text>`);
 } else if (it.t === 'media') {
      body.push(`<rect x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" rx="6" fill="rgba(127,127,127,.15)" stroke="rgba(127,127,127,.5)" stroke-dasharray="4 3"/><path d="M${r2(it.x + it.w / 2 - 10)},${r2(it.y + it.h / 2 - 13)} l24,13 l-24,13 z" fill="rgba(127,127,127,.6)"/>`);
    } else if (it.t === 'image') {
      if (!it.data && !it.src) continue;
      body.push(`<image href="${esc(it.data || it.src)}" x="${r2(it.x)}" y="${r2(it.y)}" width="${r2(it.w)}" height="${r2(it.h)}" preserveAspectRatio="xMidYMid meet"${op}/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(box.w)}" height="${Math.ceil(box.h)}" viewBox="${r2(box.x)} ${r2(box.y)} ${r2(box.w)} ${r2(box.h)}">` +
    (defs.length ? `<defs>${defs.join('')}</defs>` : '') +
    `<rect x="${r2(box.x)}" y="${r2(box.y)}" width="${r2(box.w)}" height="${r2(box.h)}" fill="${esc(bg)}"/>` +
    body.join('') + '</svg>';
}

const r2 = (n) => Math.round(n * 100) / 100;

// ---------------- PNG ----------------

/** 画到 canvas。返回 {canvas, scale, skippedImages}。 */
export async function sceneToCanvas({ items, box, bg }, { scale = 2 } = {}) {
  const k = Math.min(scale, MAX_SIDE / box.w, MAX_SIDE / box.h, Math.sqrt(MAX_PIXELS / (box.w * box.h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(box.w * k));
  canvas.height = Math.max(1, Math.floor(box.h * k));
  const ctx = canvas.getContext('2d');
  ctx.setTransform(k, 0, 0, k, -box.x * k, -box.y * k);
  ctx.fillStyle = bg;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  const skippedImages = paintScene(ctx, items);
  return { canvas, scale: k, skippedImages };
}

/** 把场景里的图元画到 ctx（坐标系已由调用方设好）。返回没画上的图片数。小地图也用它。 */
export function paintScene(ctx, items) {
  let skippedImages = 0;
  for (const it of items) {
    ctx.save();
    ctx.globalAlpha = it.opacity ?? 1;
    if (it.t === 'path') {
      const p = new Path2D(it.d);
      if (it.fill) {
        ctx.fillStyle = it.fill;
        ctx.fill(p);
      }
      if (it.stroke && it.width) {
        ctx.strokeStyle = it.stroke;
        ctx.lineWidth = it.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (it.dash) ctx.setLineDash(it.dash.split(/[\s,]+/).map(Number));
        ctx.stroke(p);
      }
    } else if (it.t === 'rect') {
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
    } else if (it.t === 'text') {
      ctx.font = it.font;
      ctx.fillStyle = it.color;
      ctx.textBaseline = 'middle';
      const cy = it.y + it.h / 2;
      const mw = ctx.measureText(it.text).width;
      // 字体回退导致宽度不同时横向缩放，保证不出框
      if (mw > 0 && Math.abs(mw - it.w) / it.w > 0.03) {
        ctx.translate(it.x, 0);
        ctx.scale(it.w / mw, 1);
        ctx.fillText(it.text, 0, cy);
      } else ctx.fillText(it.text, it.x, cy);
      if (/line-through/.test(it.deco)) {
        ctx.fillRect(it.x, cy, it.w, Math.max(1, it.size / 14));
      }
    } else if (it.t === 'media') {
      ctx.fillStyle = 'rgba(127,127,127,.15)';
      ctx.strokeStyle = 'rgba(127,127,127,.5)';
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.roundRect(it.x, it.y, it.w, it.h, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(127,127,127,.6)';
      ctx.beginPath();
      ctx.moveTo(it.x + it.w / 2 - 10, it.y + it.h / 2 - 13);
      ctx.lineTo(it.x + it.w / 2 + 14, it.y + it.h / 2);
      ctx.lineTo(it.x + it.w / 2 - 10, it.y + it.h / 2 + 13);
      ctx.fill();
    } else if (it.t === 'image') {
      if (it.draw) ctx.drawImage(it.draw, it.x, it.y, it.w, it.h);
      else {
        skippedImages++;
        ctx.fillStyle = 'rgba(127,127,127,.15)';
        ctx.strokeStyle = 'rgba(127,127,127,.5)';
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

/**
 * 把图片换成能画进 canvas 的版本。Roam 页面里的 <img> 没带 crossOrigin，直接画会"污染"画布
 * （Roam 托管在 firebasestorage 的图其实允许跨域，2026-12-14 实测）。依次尝试：
 * 原图可直接画 → 以 crossOrigin 重新加载 → Roam 的 file.get（加密图谱也能读）→ 放弃，画占位框。
 * 同时生成 data URL 给 SVG 内嵌，SVG 单独打开也有图。
 */
export async function resolveImages(items) {
  await Promise.all(items.filter((it) => it.t === 'image').map(async (it) => {
    let d = canDraw(it.el) ? it.el : null;
    if (!d && it.src) d = await loadCors(it.src);
    if (!d && it.src && /firebasestorage\.googleapis\.com/.test(it.src)) {
      try {
        const f = await window.roamAlphaAPI.file.get({ url: it.src });
        d = await createImageBitmap(f);
      } catch { /* 读不到就画占位框 */ }
    }
    it.draw = d;
    if (d) it.data = toDataURL(d);
  }));
}

function loadCors(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(canDraw(img) ? img : null);
    img.onerror = () => resolve(null);
    // 加个参数绕开浏览器缓存里那份不带 CORS 头的响应
    img.src = src + (src.includes('?') ? '&' : '?') + 'mmx=1';
    setTimeout(() => resolve(null), 8000);
  });
}

function toDataURL(d) {
  try {
    const w = d.naturalWidth || d.width, h = d.naturalHeight || d.height;
    const k = Math.min(1, 1600 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(d, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** 图片能否画进 canvas 而不污染它（同源、data URL，或带 CORS 头的跨域图）。 */
function canDraw(img) {
  if (!img) return false;
  if (img.tagName === 'IMG' && (!img.complete || !img.naturalWidth)) return false;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0, 1, 1);
    x.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

/**
 * canvas → PNG Blob。不用 toBlob：Chromium 把它的编码排进空闲任务，Roam 页面忙时要等约 1 秒才回调
 * （2026-12-14 实测，空画布也是 1017ms）。toDataURL 是同步编码，同尺寸几十毫秒。
 */
export function canvasToBlob(canvas) {
  const url = canvas.toDataURL('image/png');
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return Promise.resolve(new Blob([bytes], { type: 'image/png' }));
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFilename(s) {
  return (String(s || 'mind map').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'mind map');
}
