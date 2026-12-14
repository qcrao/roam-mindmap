// 小地图：右下角缩略图，和 XMind 一样是整张图的真实缩小版（主题样式、文字、图片、连线都和屏幕上一致）。
// 两层 canvas：底层缩略图只在布局稳定后重画（复用导出的场景），上层视口框随平移缩放即时重画。
// 主题很多时（> SCENE_LIMIT）改用按坐标的简化画法，保证不卡。
// 点击 / 拖动缩略图 = 把视图中心移到那里。
import { paintScene } from './export.js';

const MAX_W = 260;
const MAX_H = 180;
const MIN_W = 120;
const MIN_H = 60;
const PAD = 6;
export const SCENE_LIMIT = 400;

export class Minimap {
  /**
   * @param {HTMLElement} host 放在哪个容器里（导图浮层）
   * @param {(cx:number, cy:number) => void} onJump 以导图坐标为中心跳转
   */
  constructor(host, onJump) {
    this.onJump = onJump;
    const el = document.createElement('div');
    el.className = 'mm-minimap';
    el.innerHTML = '<canvas class="mm-mini-base"></canvas><canvas class="mm-mini-view"></canvas>';
    host.appendChild(el);
    this.el = el;
    this.base = el.firstChild;
    this.top = el.lastChild;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.map = null; // {k, ox, oy, box}：导图坐标 → 缩略图坐标
    const jump = (e) => {
      if (!this.map) return;
      const r = this.top.getBoundingClientRect();
      const { k, ox, oy } = this.map;
      this.onJump((e.clientX - r.left - ox) / k, (e.clientY - r.top - oy) / k);
    };
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      this.dragging = true;
      el.setPointerCapture(e.pointerId);
      jump(e);
    });
    el.addEventListener('pointermove', (e) => this.dragging && jump(e));
    el.addEventListener('pointerup', () => (this.dragging = false));
    el.addEventListener('wheel', (e) => e.stopPropagation());
  }

  setVisible(on) {
    this.el.style.display = on ? '' : 'none';
    this.visible = on;
  }

  /** 按导图外接框定尺寸（长宽比自适应），算出映射。尺寸变了才重设 canvas。 */
  fit(box) {
    const mw = Math.max(1, box.w), mh = Math.max(1, box.h);
    let W = MAX_W, H = Math.round(W * (mh / mw));
    if (H > MAX_H) { H = MAX_H; W = Math.max(MIN_W, Math.round(H * (mw / mh))); }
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
    const k = Math.min((W - PAD * 2) / mw, (H - PAD * 2) / mh);
    this.map = { k, ox: (W - mw * k) / 2 - box.x * k, oy: (H - mh * k) / 2 - box.y * k, box };
    const ctx = this.base.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.base.width, this.base.height);
    ctx.setTransform(this.dpr * k, 0, 0, this.dpr * k, this.dpr * this.map.ox, this.dpr * this.map.oy);
    return ctx;
  }

  /** 真实缩略图：画导出场景（图片直接用页面上的 <img>，缩略图不读像素，不怕跨域）。 */
  drawScene(scene) {
    if (!this.visible || !scene.items.length) return;
    const ctx = this.fit(scene.box);
    for (const it of scene.items) if (it.t === 'image' && !it.draw && it.el?.complete !== false) it.draw = it.el;
    ctx.imageSmoothingQuality = 'high';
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
    const ctx = this.top.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const x = -view.tx / view.s, y = -view.ty / view.s, w = vw / view.s, h = vh / view.s;
    if (x <= box.x && y <= box.y && x + w >= box.x + box.w && y + h >= box.y + box.h) return;
    const rx = ox + x * k, ry = oy + y * k, rw = w * k, rh = h * k;
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    ctx.beginPath();
    ctx.rect(0, 0, this.W, this.H);
    ctx.rect(rx, ry, rw, rh);
    ctx.fill('evenodd');
    ctx.strokeStyle = frame;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx, ry, rw, rh);
  }

  destroy() {
    this.el.remove();
  }
}
