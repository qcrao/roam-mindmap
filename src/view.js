// 思维导图视图：全屏浮层，节点 = Roam 块。
// 显示用 renderString（Roam 原生渲染 [[链接]]、加粗等），编辑时只给当前节点挂一个 renderBlock，
// 这样中文输入法、[[ 补全、块引用全部是 Roam 原生行为。数据变化通过 addPullWatch 实时同步。
//
// 不用 ui.mainWindow.registerComponent：2026-12-14 试过一次，组件（同时用了 hooks 和 ui.react.Block）
// 渲染出错让整个 Roam 白屏，刷新也不恢复，只能用 ?disablejs=true 加载一次救回。具体原因没隔离；
// 参数是以 props.children 传进去的。浮层方案不依赖它，出错也只影响浮层本身。

import {
  loadTree, indexTree, countSubtree, ancestors, updateString, childUids,
  createBlock, moveBlock, reorderChildren, deleteBlock, setOpen, planDrop, planShift,
} from './model.js';
import { layout, edgePath, refPath, GAP } from './layout.js';
import { UndoLedger } from './history.js';
import { toOutline, parseOutline, countTrees, snapshot } from './clipboard.js';
import { topmost, docOrder, todoState, setTodo, nextTodo, extractRefs, appendRef, removeRef } from './ops.js';
import { planSlides, boxOf, fitBox } from './present.js';
import { Minimap, SCENE_LIMIT } from './minimap.js';
import { buildScene, resolveImages, sceneToSVG, sceneToCanvas, canvasToBlob, download, safeFilename } from './export.js';
import { computeDrop, dropToTarget, subtreeUids } from './drop.js';
import { isDarkTheme } from './styles.js';
import { renderInline, isPlain, isComplex, plainText } from './render.js';
import { THEMES, AUTO, getTheme, shapeFor, edgeKind, edgeWidth } from './themes.js';

// renderString 计入 Roam 的 mutation 限额（1500/分钟），导图自己最多用这么多，留足给写操作
const RENDER_BUDGET_PER_MIN = 200;

const api = () => window.roamAlphaAPI;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl';
const WATCH_PATTERN =
  '[:block/uid :block/string :node/title :block/order :block/open {:block/children ...}]';

const K = isMac ? { mod: '⌘', shift: '⇧', alt: '⌥' } : { mod: 'Ctrl', shift: 'Shift', alt: 'Alt' };
// Roam 的撤销历史最多 50 步（2026-12-14 实测：建 70 个块撤 70 次，只撤回 50 个）。
// 一次导图操作的写入超过这个数，⌘Z 就撤不干净，所以批量操作封顶 50 次写入。
const BATCH_LIMIT = 50;
// 粘贴、复制主题超过这么多个时，改用一次 fromMarkdown（只占一步撤销）
const PER_BLOCK_MAX = 40;

// 帮助面板：分组；按键串里空格分隔 = 组合键，" / " 分隔 = 任选其一
// 两栏，每栏三组；按键串里空格分隔 = 组合键，" / " 分隔 = 任选其一
const SHORTCUT_COLUMNS = [
  [
    ['Create', [
      ['Tab', 'New subtopic'],
      ['Enter', 'New topic below'],
      [`${K.shift} Enter`, 'New topic above'],
      [`${K.mod} ${K.shift} Enter`, 'Insert parent topic'],
      [`${K.mod} D`, 'Duplicate'],
    ]],
    ['Edit', [
      ['Space / F2', 'Edit topic (or double-click)'],
      ['Enter / Esc', 'Finish editing'],
      [`${K.mod} Enter`, 'Toggle TODO / DONE'],
      ['Click\u00a0☐', 'Tick a task'],
      ['Delete', 'Delete topics'],
      [`${K.mod} C / X / V`, 'Copy, cut, paste'],
    ]],
    ['Link', [
      ['L', 'Link to another topic'],
      ['Click\u00a0line', 'Select link, Delete removes'],
    ]],
    ['Find & focus', [
      [`${K.mod} F`, 'Find in map'],
      [`${K.mod} ]`, 'Focus on selected topic'],
      [`${K.mod} [`, 'Back out one level'],
    ]],
  ],
  [
    ['Select', [
      ['Arrows', 'Move selection'],
      [`${K.shift} Click`, `Add to selection (${K.mod}-click too)`],
      [`${K.shift} Drag`, 'Box-select on empty space'],
      [`${K.mod} A`, 'Select all'],
      ['Esc', 'Back to one topic'],
    ]],
    ['Organize', [
      ['Drag', 'Move topics'],
      [`${K.alt} ↑ / ↓`, 'Move up / down'],
      [`${K.mod} /`, 'Collapse / expand'],
      [`${K.mod} ↑ / ↓`, 'Collapse / expand (as in Roam)'],
      [`${K.mod} Z`, 'Undo'],
      [`${K.mod} ${K.shift} Z`, 'Redo'],
    ]],
    ['View', [
      [`${K.mod} = / - / 0`, 'Zoom in / out / fit'],
      ['Scroll', 'Pan the map'],
      ['P', 'Present'],
      ['M', 'Minimap'],
      ['R', 'Show / hide links'],
      ['S', 'Style'],
    ]],
  ],
];

// 工具栏图标（16px，描边随文字颜色）
const ICONS = {
  search: '<path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.5-3.5"/>',
  refs: '<path d="M3 12c0-5 4-8 9-8"/><path d="M9.5 2.5 12 4l-1.5 2.5"/><circle cx="3" cy="12.5" r="1.3"/>',
  minimap: '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><rect x="8" y="8" width="4.5" height="3.5" rx=".8"/>',
  style: '<path d="M8 1.5a6.5 6.5 0 1 0 0 13c1 0 1.3-.8.9-1.6-.5-.9 0-1.9 1.1-1.9h1.5a3 3 0 0 0 3-3C14.5 4.4 11.6 1.5 8 1.5z"/><circle cx="4.8" cy="7" r=".9"/><circle cx="7.5" cy="4.6" r=".9"/><circle cx="10.8" cy="5.8" r=".9"/>',
  export: '<path d="M8 2v8M4.5 6.5 8 10l3.5-3.5M2.5 11.5v2h11v-2"/>',
  present: '<path d="M5 3.2v9.6L12.5 8z"/>',
  help: '<circle cx="8" cy="8" r="6.5"/><path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4"/><circle cx="8" cy="11.6" r=".5"/>',
  close: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
};
const icon = (name) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

// 导图内复制的内容（跨视图共享）：粘贴时剪贴板文本和它一致，就用原始子树，保证块内容一字不差
let lastCopy = null;

export class MindMapView {
  constructor(rootUid, { onClose, themeId = AUTO, onThemeChange, prefs = {}, onPrefChange } = {}) {
    this.rootUid = rootUid;
    this.prefs = { minimap: true, refs: true, ...prefs };
    this.onPrefChange = onPrefChange;
    this.sel = new Set([rootUid]); // 多选集合（含主选中 this.selected）
    this.ledger = new UndoLedger();
    this.peekOpen = new Set(); // 只在导图里临时展开（搜索命中被折叠时），不写回 Roam
    this.rootFolded = false; // 中心主题是页面时的折叠状态：页面在 Roam 里没有 open，只记在导图里
    // 打开时中心主题若在大纲里是折叠的，先只在导图里展开（和 Roam 放大进一个块一样能看到子块），不写回
    this.peekOpen.add(rootUid);
    this.order = new Map();
    this.writing = 0;
    this.ownUntil = 0;
    this.onClose = onClose;
    this.themeId = themeId;
    this.onThemeChange = onThemeChange;
    this.roamDark = isDarkTheme();
    this.theme = getTheme(themeId, this.roamDark);
    this.renderStamps = []; // 最近一分钟 renderString 调用时间
    this.tree = null;
    this.index = new Map();
    this.positions = new Map();
    this.sides = new Map();
    this.els = new Map(); // uid -> {el, textEl, editEl, foldEl, text}
    this.selected = rootUid;
    this.editing = null; // {uid, ro}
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
    // 大图整张塞进屏幕会小到看不清：这时改成 80% 并以中心主题为中心
    if (this.view.s < 0.6) {
      const r = this.positions.get(this.rootUid);
      const s = 0.8;
      this.setView({ s, tx: this.viewport.clientWidth / 2 - s * (r.x + r.w / 2), ty: this.viewport.clientHeight / 2 - s * (r.y + r.h / 2) }, false);
    }
    this.select(this.rootUid);
    this.watchCb = () => {
      // 不是导图自己发起的变化（编辑文字、别处的改动）→ 撤销分组账本作废，⌘Z 回到一次一步
      if (this.editing || (!this.writing && Date.now() > this.ownUntil)) this.ledger.invalidate();
      this.scheduleRefresh();
    };
    api().data.addPullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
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
    // 必须传齐三个参数：不带参数的 removePullWatch 会移除整个 Roam 的所有 watch
    if (this.watchCb) api().data.removePullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
    // unmountNode 也计入 Roam 的 mutation 限额：只卸载真正由 Roam 渲染过的节点
    for (const rec of this.els.values()) if (rec.roamRendered) safeUnmount(rec.textEl);
    this.els.clear();
    if (this.presenting) this.stopPresent();
    if (document.fullscreenElement === this.overlay) document.exitFullscreen?.().catch(() => {});
    this.minimap?.destroy();
    this.cleanups.splice(0).forEach((fn) => fn());
    this.overlay.remove();
    this.onClose?.();
  }

  buildDom() {
    const o = document.createElement('div');
    o.className = `mm-overlay mm-theme-${this.theme.id}`;
    o.tabIndex = -1;
    o.innerHTML = `
      <div class="mm-toolbar">
        <span class="mm-crumbs"></span><span class="mm-title"></span>
        <span class="mm-sep"></span>
        <button class="mm-btn" data-act="zoom-out" title="Zoom out (${MOD}+-)">−</button>
        <span class="mm-zoom">100%</span>
        <button class="mm-btn" data-act="zoom-in" title="Zoom in (${MOD}+=)">+</button>
        <button class="mm-btn" data-act="fit" title="Fit (${MOD}+0)">Fit</button>
        <span class="mm-sep"></span>
        <button class="mm-btn mm-icon" data-act="search" title="Find (${MOD}+F)">${icon('search')}</button>
        <button class="mm-btn mm-icon" data-act="link" title="Link the selected topic to another topic: click this, then click the target (L)">${icon('refs')}</button>
        <button class="mm-btn mm-icon" data-act="minimap" title="Minimap (M)">${icon('minimap')}</button>
        <button class="mm-btn mm-icon" data-act="theme" title="Style (S)">${icon('style')}</button>
        <button class="mm-btn mm-icon" data-act="export" title="Export">${icon('export')}</button>
        <button class="mm-btn mm-icon" data-act="present" title="Present (P)">${icon('present')}</button>
        <button class="mm-btn mm-icon" data-act="help" title="Shortcuts (?)">${icon('help')}</button>
        <button class="mm-btn mm-icon" data-act="close" title="Close (Esc)">${icon('close')}</button>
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
    document.body.classList.add('mm-open');
    this.cleanups.push(() => document.body.classList.remove('mm-open'));
    this.overlay = o;
    this.viewport = o.querySelector('.mm-viewport');
    this.stage = o.querySelector('.mm-stage');
    this.svg = o.querySelector('.mm-edges');
    this.dropSvg = o.querySelector('.mm-drop-svg');
    this.nodesEl = o.querySelector('.mm-nodes');
    this.titleEl = o.querySelector('.mm-title');
    this.crumbsEl = o.querySelector('.mm-crumbs');
    this.zoomEl = o.querySelector('.mm-zoom');
    this.refsSvg = o.querySelector('.mm-refs');
    this.minimap = new Minimap(o, (cx, cy) => this.centerOn(cx, cy));
    this.minimap.setVisible(this.prefs.minimap);
    this.syncToggles();
  }

  bindEvents() {
    const on = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this.cleanups.push(() => target.removeEventListener(type, fn, opts));
    };
    on(window, 'keydown', (e) => this.onKeyDown(e), true);
    on(this.overlay.querySelector('.mm-toolbar'), 'click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'close') this.close();
      else if (act === 'fit') this.fit(true);
      else if (act === 'zoom-in') this.zoomBy(1.2);
      else if (act === 'zoom-out') this.zoomBy(1 / 1.2);
      else if (act === 'help') this.togglePanel('help');
      else if (act === 'theme') this.togglePanel('theme');
      else if (act === 'export') this.togglePanel('export');
      else if (act === 'search') this.openSearch();
      else if (act === 'link') this.startLink();
      else if (act === 'minimap') this.togglePref('minimap');
      else if (act === 'present') this.startPresent();
    });
    on(this.crumbsEl, 'click', (e) => {
      const uid = e.target.closest('[data-uid]')?.dataset.uid;
      if (uid) this.setRoot(uid, { selectUid: this.rootUid });
    });
    // 剪贴板：用 copy / cut / paste 事件（不读系统剪贴板，不需要权限）。窗口捕获阶段处理并截住，
    // 免得 Roam 自己的处理器也去动它选中的块
    on(window, 'copy', (e) => this.onClipboard(e, 'copy'), true);
    on(window, 'cut', (e) => this.onClipboard(e, 'cut'), true);
    on(window, 'paste', (e) => this.onClipboard(e, 'paste'), true);
    on(document, 'fullscreenchange', () => {
      if (this.presenting?.fullscreen && !document.fullscreenElement) this.stopPresent();
    });
    on(this.viewport, 'wheel', (e) => this.onWheel(e), { passive: false });
    on(this.viewport, 'pointerdown', (e) => this.onPointerDown(e));
    on(window, 'pointermove', (e) => this.onPointerMove(e));
    on(window, 'pointerup', (e) => this.onPointerUp(e));
    on(this.viewport, 'dblclick', (e) => {
      if (this.presenting || e.target.closest?.('.mm-fold, .mm-ref')) return;
      const uid = this.nodeUidFromEvent(e);
      if (uid && !this.editing) this.startEdit(uid);
    });
    // 渲染内容里的链接、按钮不响应（导图里点击 = 选中）；编辑中的节点放行
    const swallow = (e) => {
      const node = e.target.closest?.('.mm-node');
      if (this.presenting) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!node || node.classList.contains('mm-editing') || e.target.closest('.mm-fold')) return;
      // 任务复选框：点一下 TODO ⇄ DONE（导图自己画的 ☐，或 Roam 渲染的复选框）
      if (!this.presenting && e.target.closest('.mm-check, .check-container')) {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === 'click') this.toggleCheck(node.dataset.uid);
        return;
      }
      // 图片的点击交给 Roam：弹出原生的看图弹窗（缩放、复制、下载）。刚拖完主题松手不算点击
      if (e.target.tagName === 'IMG' && Date.now() - (this.dragEndedAt || 0) > 300) return;
      e.preventDefault();
      e.stopPropagation();
    };
    on(this.nodesEl, 'click', swallow, true);
    on(this.nodesEl, 'mousedown', swallow, true);
    on(window, 'resize', () => {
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
          console.error('[mindmap] refresh failed', err);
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
      this.toast('This block no longer exists.');
      await sleep(800);
      return this.close();
    }
    // 什么都没变（比如编辑时每个按键都会触发 watch，而编辑中的节点不渲染文本）就整轮跳过
    const sig = signature(tree, this.editing?.uid);
    if (sig === this.lastSig && !this.forceRelayout) return;
    this.lastSig = sig;
    this.forceRelayout = false;
    // 中心主题是块时和大纲一样读它的 open；是页面时用导图自己记的折叠状态
    if (tree.isPage) tree.open = !this.rootFolded;
    // 搜索时临时展开的主题：只改导图里的这份树（layout、拖放、导航都读 n.open），不写回 Roam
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
    this.titleEl.textContent = plainText(tree.text) || 'Untitled';

    // 可见节点：看 open 状态（中心主题也一样，收起后只剩它自己）
    const visible = [];
    const walk = (n, depth) => {
      visible.push(n);
      if (n.open) n.children.forEach((c) => walk(c, depth + 1));
    };
    walk(tree, 0);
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
        const el = document.createElement('div');
        el.className = 'mm-node mm-measuring';
        el.dataset.uid = n.uid;
        const textEl = document.createElement('div');
        textEl.className = 'mm-text';
        const editEl = document.createElement('div');
        editEl.className = 'mm-edit';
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
      const cls = `mm-node mm-d${d > 1 ? 'n' : d} mm-s-${shapeFor(this.theme, d)}`;
      if (rec.cls !== cls) {
        // 保留状态类（选中、编辑、拖拽等），只换层级和形状
        rec.el.classList.remove(...(rec.cls || 'mm-node').split(' '));
        rec.el.classList.add(...cls.split(' '));
        rec.cls = cls;
      }
      const hidden = !n.open && n.children.length > 0;
      if (hidden && !rec.foldEl) {
        rec.foldEl = document.createElement('div');
        rec.foldEl.className = 'mm-fold';
        rec.foldEl.title = 'Expand';
        rec.foldEl.addEventListener('click', (e) => {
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
      nodes: visible.length, renders: T.renders,
      load: Math.round(T.load - T.t0), dom: Math.round(T.dom - T.load), render: Math.round(T.render - T.dom),
      classes: Math.round(T.classes - T.render), measure: Math.round(T.measure - T.classes),
      layout: Math.round(T.layout - T.measure), paint: Math.round(T.end - T.layout), total: Math.round(T.end - T.t0),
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
      // Roam 按 DOM 元素缓存渲染根：卸载过的元素再渲染会是空的，所以换一个新元素
      safeUnmount(rec.textEl);
      rec.textEl = freshEl(rec.textEl, 'mm-text');
      rec.roamRendered = false;
    }
    const text = node.text || '';
    if (node.isPage || isPlain(text)) {
      rec.textEl.textContent = text;
      return;
    }
    if (isComplex(text) && this.takeRenderBudget()) {
      rec.roamRendered = true;
      rec.textEl.textContent = '';
      return api().ui.components.renderString({ el: rec.textEl, string: text })
        .then(() => this.watchImages(rec.textEl))
        .catch(() => { rec.textEl.innerHTML = renderInline(text, resolveRef); });
    }
    rec.textEl.innerHTML = renderInline(text, resolveRef);
  }

  /** 图片加载完尺寸才确定：加载（或失败）后合并成一帧重排，避免和相邻主题重叠。 */
  watchImages(el) {
    for (const img of el.querySelectorAll('img')) {
      if (img.complete) continue;
      const done = () => {
        if (this.closed || this.imgFrame) return;
        this.imgFrame = requestAnimationFrame(() => {
          this.imgFrame = 0;
          if (!this.closed) this.relayout();
        });
      };
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    }
  }

  takeRenderBudget() {
    const now = Date.now();
    while (this.renderStamps.length && now - this.renderStamps[0] > 60000) this.renderStamps.shift();
    if (this.renderStamps.length >= RENDER_BUDGET_PER_MIN) return false;
    this.renderStamps.push(now);
    return true;
  }

  /** 只重新测量 + 布局 + 画线（编辑时文本变化、折叠时用）。 */
  relayout(T = {}) {
    if (!this.tree) return;
    const sizes = new Map();
    for (const [uid, rec] of this.els) sizes.set(uid, { w: rec.el.offsetWidth, h: rec.el.offsetHeight });
    T.measure = performance.now();
    const theme = this.theme;
    if (this.animateNext) {
      this.animateNext = false;
      this.stage.classList.add('mm-animate');
      clearTimeout(this.animTimer);
      this.animTimer = setTimeout(() => this.stage.classList.remove('mm-animate'), 320);
    }
    const { positions, sides } = layout(this.tree, (uid) => sizes.get(uid) || { w: 40, h: 24 }, this.sides, theme.gap);
    T.layout = performance.now();
    this.positions = positions;
    this.sides = sides;

    const palette = theme.palette;
    const bottom = (depth) => shapeFor(theme, depth) === 'underline';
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
        rec.el.style.setProperty('--mm-c', color);
        rec.color = color;
      }
      if (rec.side !== p.side) {
        rec.el.classList.toggle('mm-left', p.side < 0);
        rec.side = p.side;
      }
      if (rec.measuring !== false) {
        rec.el.classList.remove('mm-measuring');
        rec.measuring = false;
      }
      if (rec.foldEl) {
        rec.foldEl.classList.toggle('mm-right', p.side >= 0); // 中心主题（side 0）的折叠数字放右边
        rec.foldEl.classList.toggle('mm-left', p.side < 0);
      }
      if (p.parentUid) {
        const kind = edgeKind(theme, p.depth);
        const width = edgeWidth(theme, p.depth);
        const { d, filled } = edgePath(positions.get(p.parentUid), p, { kind, width, bottom });
        paths.push(filled
          ? `<path data-c="${uid}" d="${d}" fill="${color}"/>`
          : `<path data-c="${uid}" d="${d}" fill="none" stroke="${color}" stroke-width="${width}"/>`);
      }
    }
    this.svg.innerHTML = paths.join('');
    this.drawRefs();
    if (this.drag?.active) this.markDragSource(true);
    if (this.presenting) this.applyPresentDims();
    this.drawMinimap();
  }

  /** 块引用连线：((uid)) / {{embed: ((uid))}} 指向的块也在图上（且可见）时，画一条带箭头的虚线。 */
  drawRefs() {
    if (!this.prefs.refs || !this.index) {
      this.refsSvg.innerHTML = '';
      return;
    }
    const out = [];
    for (const [uid, p] of this.positions) {
      const node = this.index.get(uid)?.node;
      if (!node || node.isPage || !node.text.includes('((')) continue;
      for (const to of extractRefs(node.text)) {
        const q = this.positions.get(to);
        if (!q || to === uid) continue;
        const { d, arrow } = refPath(p, q, this.refClear(p, q));
        const c = this.els.get(uid)?.color || 'var(--mm-muted)';
        const on = this.linkSel && this.linkSel.from === uid && this.linkSel.to === to ? ' mm-ref-on' : '';
        out.push(`<g data-from="${uid}" data-to="${to}" class="mm-ref${on}"><path class="mm-ref-hit" d="${d}" fill="none" stroke="transparent" stroke-width="12"/><path class="mm-ref-line" d="${d}" fill="none" stroke="${c}" stroke-width="1.6" stroke-dasharray="6 4"/><path d="${arrow}" fill="${c}"/></g>`);
      }
    }
    this.refsSvg.innerHTML = out.join('');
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
      this.miniTimer = setTimeout(() => this.drawMinimapBase(), this.stage.classList.contains('mm-animate') ? 320 : 60);
    }
    this.drawMinimapView();
  }

  drawMinimapBase() {
    if (!this.minimap?.visible || !this.positions?.size || this.presenting || !this.overlay.isConnected) return;
    if (this.positions.size <= SCENE_LIMIT) {
      this.minimap.drawScene(this.exportScene());
    } else {
      const colors = new Map();
      for (const [uid, rec] of this.els) colors.set(uid, rec.color);
      this.minimap.drawSimple(this.positions, colors, { frame: this.selColor() });
    }
    this.drawMinimapView();
  }

  drawMinimapView() {
    this.minimap.drawView(this.view, this.viewport.clientWidth, this.viewport.clientHeight, this.selColor());
  }

  selColor() {
    return getComputedStyle(this.overlay).getPropertyValue('--mm-sel').trim() || '#2f80ed';
  }

  centerOn(cx, cy) {
    const { s } = this.view;
    this.setView({ s, tx: this.viewport.clientWidth / 2 - s * cx, ty: this.viewport.clientHeight / 2 - s * cy }, false);
  }

  togglePref(key) {
    this.prefs[key] = !this.prefs[key];
    this.onPrefChange?.(key, this.prefs[key]);
    if (key === 'minimap') {
      this.minimap.setVisible(this.prefs.minimap);
      this.drawMinimap();
    } else if (key === 'refs') this.drawRefs();
    this.syncToggles();
    if (key === 'refs' && this.prefs.refs) {
      const n = this.refsSvg.querySelectorAll('g[data-from]').length;
      this.toast(n
        ? `Showing ${n} link${n > 1 ? 's' : ''}`
        : 'No links yet. Select a topic, press L, then click the topic to link to.');
      return;
    }
    this.toast(`${key === 'refs' ? 'Links' : 'Minimap'} ${this.prefs[key] ? 'on' : 'off'}`);
  }

  syncToggles() {
    for (const k of ['minimap', 'refs']) this.overlay.querySelector(`[data-act="${k}"]`)?.classList.toggle('mm-active', !!this.prefs[k]);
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
    this.sel = new Set([uid]);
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
      rec.el.classList.toggle('mm-selected', on);
      rec.el.classList.toggle('mm-multi', on && this.sel.size > 1);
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
    this.stage.style.transition = animate ? 'transform .18s ease-out' : '';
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
      this.toast('Rename the page from its title in Roam.');
      return;
    }
    await this.commitEdit({ refresh: false });
    this.select(uid);
    const ed = { uid, before: entry.node.text };
    this.editing = ed;
    rec.el.classList.add('mm-editing');
    this.markSelected();
    // 挂载是异步的：期间用户可能已经按了 Esc / 点了别处（commitEdit 把 this.editing 换掉了）。
    // 每个 await 之后检查，被取消就把半挂载的编辑器拆干净，否则会留下孤儿编辑器和死焦点。
    const cancelled = async () => {
      if (this.editing === ed) return false;
      await this.endRoamEdit(rec, uid);
      return true;
    };
    await api().ui.components.renderBlock({ uid, el: rec.editEl, 'open?': false });
    if (await cancelled()) return;
    // 让 Roam 进入这个块的编辑态：窗口 id 从输入框 DOM id 里取（block-input-<window-id>-<uid>）
    await this.focusEditor(uid, rec, (entry.node.text || '').length);
    if (await cancelled()) return;
    const ro = new ResizeObserver(() => this.relayout());
    ro.observe(rec.el);
    this.editing.ro = ro;
    // Roam 自己也会结束编辑（比如补全菜单里按 Esc：关菜单的同时退出编辑并"选中"这个块）。
    // 编辑器消失时必须马上同步状态，否则后续按键会落到 Roam 的块选中态上（Backspace = 删块）。
    // textarea 短暂不存在不代表编辑结束；只有 Roam 的焦点块已经不是这个块，才算真的结束。
    const mo = new MutationObserver(() => {
      clearTimeout(this.editing?.checkTimer);
      if (!this.editing) return;
      this.editing.checkTimer = setTimeout(() => {
        if (this.editing?.uid !== uid || rec.editEl.querySelector('textarea')) return;
        if (api().ui.getFocusedBlock()?.['block-uid'] === uid) return;
        if (this.editing.reenter != null) {
          // 补全菜单里按的 Esc：用户只想关菜单。先清掉 Roam 留下的块选中态，再回到原光标处继续编辑
          const caret = this.editing.reenter;
          this.editing.reenter = null;
          if (document.querySelector('.block-highlight-blue')) this.dispatchEscape(document.body);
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
    const windowId = input.id.slice('block-input-'.length, -(uid.length + 1));
    await api().ui.setBlockFocusAndSelection({
      location: { 'block-uid': uid, 'window-id': windowId },
      selection: { start: caret, end: caret },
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
    const typed = rec?.el.querySelector('textarea')?.value;
    if (rec) {
      await this.endRoamEdit(rec, ed.uid);
      rec.el.classList.remove('mm-editing');
      rec.text = null; // 强制按数据库里的最新文本重新渲染
    }
    // 打字是 Roam 自己的撤销步，账本对不上了（保存后再读；保存若还没落地，用输入框的值判断）
    const after = freshText(ed.uid);
    if (after !== ed.before || (typed != null && typed !== ed.before)) this.ledger.invalidate();
    this.lastSig = null; // 签名里不含编辑中节点的文字，结束编辑后必须重新渲染一轮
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
    const ta = rec.editEl.querySelector('textarea');
    if (ta) {
      this.dispatchEscape(ta);
      await waitFor(() => api().ui.getFocusedBlock()?.['block-uid'] !== uid, 500);
    }
    if (document.querySelector('.block-highlight-blue')) this.dispatchEscape(document.body);
    safeUnmount(rec.editEl);
    rec.editEl = freshEl(rec.editEl, 'mm-edit');
  }

  dispatchEscape(target) {
    this.synthetic = true;
    try {
      target.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true,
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
      console.error('[mindmap] write failed', err);
      this.toast('Something went wrong; part of the change may not have been applied.');
    } finally {
      this.ledger.record(steps);
      this.writing--;
      if (!steps && !this.writing) this.busy = false;
      this.ownUntil = Date.now() + 800; // watch 回调是异步到达的
    }
  }

  tooMany(n) {
    if (n <= BATCH_LIMIT) return false;
    this.toast(`That’s ${n} topics. Roam can undo at most ${BATCH_LIMIT} steps, so please do ${BATCH_LIMIT} or fewer at a time.`);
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
    const r = await w(() => api().data.block.fromMarkdown({ location: { 'parent-uid': parentUid, order }, 'markdown-string': toOutline(trees) }));
    return r?.uids || [];
  }

  /** 粘贴 / 复制主题前检查写入次数；不行就提示并返回 false。 */
  checkInsert(groups, extra = 0) {
    let total = extra;
    for (const trees of groups) {
      const c = this.insertCost(trees);
      if (c == null) {
        this.toast(`That’s ${countTrees(trees)} topics, and some start with #, -, tabs or spaces that Roam would change in one step. Please do ${PER_BLOCK_MAX} or fewer at a time.`);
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
      return w(() => createBlock(parentUid, 'last'));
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
    this.sel = new Set([uid]);
    await this.refresh();
    await this.startEdit(uid);
  }

  async deleteSelected() {
    const targets = this.targets();
    if (!targets.length) {
      this.toast('The central topic can’t be deleted here.');
      return;
    }
    if (this.tooMany(targets.length)) return;
    // 删除后选中：第一个被删主题的下一个/上一个未被删的兄弟，否则父主题
    const gone = new Set();
    for (const u of targets) subtreeUids(this.index, u).forEach((x) => gone.add(x));
    const first = this.index.get(targets[0]);
    const sibs = first.parent.children;
    const next = sibs.slice(first.index + 1).find((c) => !gone.has(c.uid))?.uid ||
      sibs.slice(0, first.index).reverse().find((c) => !gone.has(c.uid))?.uid || first.parent.uid;
    await this.run(async (w) => {
      for (const u of targets) await w(() => deleteBlock(u));
    });
    this.selected = next;
    this.sel = new Set([next]);
    await this.refresh();
    this.select(next);
    const n = gone.size;
    this.toast(`Deleted ${n} topic${n > 1 ? 's' : ''} · ${MOD}+Z to undo`);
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
    // 单选且已经是目标状态（peek 时 open 也是 true）：什么都不写
    if (!many && force !== undefined && e.node.open === force) return;
    if (e.node.peek && !many) {
      // 搜索时临时展开的：只在导图里收起，不写 Roam
      this.peekOpen.delete(uid);
      this.forceRelayout = true;
      return this.refresh();
    }
    let list = [uid];
    if (many) {
      // targets() 会去掉中心主题（它不能被移动/删除），折叠时要把它加回来
      list = this.targets();
      if (this.sel.has(this.rootUid)) list = [this.rootUid, ...list];
      list = list.filter((u) => this.index.get(u)?.node.children.length);
    }
    if (this.tooMany(list.length)) return;
    const open = force ?? !e.node.open;
    await this.run(async (w) => {
      for (const u of list) {
        const n = this.index.get(u).node;
        if (n.peek) { if (!open) this.peekOpen.delete(u); } // 临时展开的：展开时保持，收起时只在导图里收
        else if (n.open !== open) await this.setFold(w, n, open);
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
      for (let i = 0; i < steps; i++) await (redo ? api().data.redo() : api().data.undo());
    } finally {
      this.writing--;
      this.ownUntil = Date.now() + 800;
    }
    await this.refresh();
  }

  /** ⌘Enter：无 → TODO → DONE → 无。多选时都切到主选中的下一个状态。 */
  async cycleTodo() {
    const uids = [...this.sel].filter((u) => this.index.get(u) && !this.index.get(u).node.isPage);
    if (!uids.length) return this.toast('Pages can’t be tasks.');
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
    if (st === 'none') return;
    const t = setTodo(text, st === 'todo' ? 'done' : 'todo');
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
      if (typeof o === 'number') o++;
      made.push(uid);
      if (t.children?.length) await this.createTrees(w, uid, 'last', t.children);
    }
    return made;
  }

  onClipboard(e, kind) {
    if (this.closed || this.editing || this.presenting) return;
    const t = e.target;
    if (t?.tagName === 'TEXTAREA' || t?.tagName === 'INPUT' || t?.isContentEditable) return;
    if (document.querySelector('.bp3-portal .bp3-overlay-open > .bp3-overlay-backdrop')) return;
    e.preventDefault();
    const repeat = this.clipRepeat;
    this.clipRepeat = false;
    if (kind !== 'copy' && (repeat || this.blocked())) return;
    e.stopImmediatePropagation();
    if (kind === 'paste') return this.paste(e.clipboardData?.getData('text/plain') || '');
    const targets = this.sel.has(this.rootUid) && this.sel.size === 1 ? [this.rootUid] : this.targets();
    const trees = targets.map((u) => snapshot(this.index.get(u).node));
    const text = toOutline(trees);
    e.clipboardData?.setData('text/plain', text);
    lastCopy = { text, trees };
    const n = countTrees(trees);
    if (kind === 'cut') {
      if (targets[0] === this.rootUid) return this.toast('Copied. The central topic can’t be cut.');
      return this.deleteSelected();
    }
    this.toast(`Copied ${n} topic${n > 1 ? 's' : ''}`);
  }

  /** 粘贴为主选中主题的子主题。导图里复制的原样还原；外部文本按缩进拆成主题。 */
  async paste(text) {
    const parentUid = this.selected;
    const e = this.index.get(parentUid);
    if (!e) return;
    const trees = lastCopy && lastCopy.text === text ? lastCopy.trees : parseOutline(text);
    if (!trees.length) return this.toast('Nothing to paste');
    if (!this.checkInsert([trees], 1)) return;
    const made = await this.run(async (w) => {
      if (!e.node.open && !e.node.peek) await this.expand(w, e.node);
      return this.insertTrees(w, parentUid, 'last', trees);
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
    // 倒序处理：在后面插入不影响前面主题的位置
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
    if (!targets.length) return this.toast('The central topic can’t get a parent here.');
    const first = this.index.get(targets[0]);
    const parentUid = first.parent.uid;
    const group = targets.filter((u) => this.index.get(u).parent.uid === parentUid);
    if (this.tooMany(group.length + 1)) return;
    const uid = await this.run(async (w) => {
      const nu = await w(() => createBlock(parentUid, first.index));
      for (const u of group) await w(() => moveBlock(u, nu, 'last'));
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
    if (!a || !b) return 'Pick a topic on this map.';
    if (a.isPage) return 'The page title can’t hold a link. Start from another topic.';
    if (b.isPage) return 'Pages can’t be linked to. Pick another topic.';
    if (from === to) return 'Pick a different topic.';
    if (extractRefs(a.text).includes(to)) return 'These topics are already linked.';
    return null;
  }

  /** 进入连线模式：从主选中主题拉出一条虚线，点另一个主题完成。 */
  startLink() {
    if (this.presenting || this.editing) return;
    const from = this.selected;
    if (!from || this.index.get(from)?.node.isPage) return this.toast('Select the topic to link from first.');
    this.togglePanel(null);
    this.selectLink(null);
    this.linking = { from };
    this.overlay.classList.add('mm-linking');
    this.overlay.querySelector('[data-act="link"]')?.classList.add('mm-on');
    this.toast('Click the topic to link to · Esc to cancel');
  }

  updateLink(e) {
    const L = this.linking;
    const vr = this.viewport.getBoundingClientRect();
    const { tx, ty, s } = this.view;
    const mx = (e.clientX - vr.left - tx) / s, my = (e.clientY - vr.top - ty) / s;
    const to = this.nodeUidFromEvent(e);
    const ok = to && !this.linkError(L.from, to);
    if (L.hover !== to) {
      if (L.hover) this.els.get(L.hover)?.el.classList.remove('mm-link-target', 'mm-link-bad');
      L.hover = to;
      if (to && to !== L.from) this.els.get(to)?.el.classList.add(ok ? 'mm-link-target' : 'mm-link-bad');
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
    if (L.hover) this.els.get(L.hover)?.el.classList.remove('mm-link-target', 'mm-link-bad');
    this.dropSvg.innerHTML = '';
    this.overlay.classList.remove('mm-linking');
    this.overlay.querySelector('[data-act="link"]')?.classList.remove('mm-on');
    this.toastEl?.remove();
  }

  async finishLink(to) {
    const from = this.linking.from;
    if (!to) return this.cancelLink(); // 点空白 = 取消
    const err = this.linkError(from, to);
    if (err) return this.toast(err); // 留在连线模式，换一个目标
    this.cancelLink();
    if (this.blocked()) return;
    const text = freshText(from);
    if (text == null) return;
    if (extractRefs(text).includes(to)) return this.toast('These topics are already linked.');
    await this.run((w) => w(() => updateString(from, appendRef(text, to))));
    if (!this.prefs.refs) this.togglePref('refs');
    await this.refresh();
    this.select(from, { reveal: false });
    this.toast(`Linked · ${MOD}+Z to undo · click the line to select it`);
  }

  selectLink(link) {
    this.linkSel = link;
    for (const g of this.refsSvg.querySelectorAll('g[data-from]')) {
      g.classList.toggle('mm-ref-on', !!link && g.dataset.from === link.from && g.dataset.to === link.to);
    }
    if (link) for (const rec of this.els.values()) rec.el.classList.remove('mm-selected', 'mm-multi');
    else this.markSelected();
  }

  async deleteLink() {
    const { from, to } = this.linkSel;
    this.linkSel = null;
    this.lastDeleteAt = Date.now(); // 紧跟的第二下 Delete 不能接着删掉起点主题
    if (this.blocked()) return;
    const text = freshText(from);
    if (text == null) return;
    const next = removeRef(text, to);
    if (next === text) return this.refresh();
    await this.run((w) => w(() => updateString(from, next)));
    await this.refresh();
    this.select(from, { reveal: false });
    this.toast(`Link removed · ${MOD}+Z to undo`);
  }

  // ---------------- 聚焦（钻取）----------------

  /** 以另一个块为中心主题重新打开（⌘] 钻进去、⌘[ 或面包屑退出来）。 */
  async setRoot(uid, { selectUid } = {}) {
    if (!uid || uid === this.rootUid) return;
    await this.commitEdit({ refresh: false });
    if (this.search) this.closeSearch();
    if (this.watchCb) api().data.removePullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
    this.rootUid = uid;
    this.rootFolded = false;
    for (const rec of this.els.values()) {
      if (rec.roamRendered) safeUnmount(rec.textEl);
      rec.el.remove();
    }
    this.els.clear();
    this.sides = new Map();
    this.positions = new Map();
    this.peekOpen.clear();
    this.peekOpen.add(uid); // 同构造函数：折叠着的新中心主题先只在导图里展开
    this.lastSig = null;
    this.selected = uid;
    this.sel = new Set([uid]);
    await this.refresh();
    if (this.closed) return;
    if (this.watchCb) api().data.addPullWatch(WATCH_PATTERN, this.watchEntity(), this.watchCb);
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
    if (!up) return this.toast('Already at the top.');
    this.setRoot(up.uid, { selectUid: this.rootUid });
  }

  updateCrumbs() {
    this.crumbs = ancestors(this.rootUid);
    this.crumbsEl.innerHTML = this.crumbs.map((c) =>
      `<span class="mm-crumb" data-uid="${c.uid}" title="${escAttr(plainText(c.text))}">${escHtml(plainText(c.text) || 'Untitled')}</span><span class="mm-crumb-sep">›</span>`).join('');
  }

  // ---------------- 查找 ----------------

  openSearch() {
    if (this.searchEl) {
      this.searchEl.querySelector('input').select();
      return;
    }
    this.togglePanel(null);
    const el = document.createElement('div');
    el.className = 'mm-search';
    el.innerHTML = `<input type="text" placeholder="Find in map" spellcheck="false"><span class="mm-count"></span>
      <button class="mm-btn" data-s="prev" title="Previous (${K.shift} Enter)">↑</button><button class="mm-btn" data-s="next" title="Next (Enter)">↓</button><button class="mm-btn" data-s="close" title="Close (Esc)">✕</button>`;
    const input = el.querySelector('input');
    input.addEventListener('input', () => this.runSearch(input.value));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (e.key === 'Enter') {
        e.preventDefault();
        this.stepSearch(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeSearch();
      } else if (mod && e.key === 'f') {
        e.preventDefault();
        input.select();
      }
    });
    el.addEventListener('click', (e) => {
      const a = e.target.closest('[data-s]')?.dataset.s;
      if (a === 'close') this.closeSearch();
      else if (a) this.stepSearch(a === 'next' ? 1 : -1);
    });
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.overlay.appendChild(el);
    this.anchorTo(el, 'search');
    this.searchEl = el;
    this.overlay.querySelector('[data-act="search"]')?.classList.add('mm-active');
    this.search = { q: '', matches: [], i: -1 };
    this.updateSearchCount();
    input.focus();
  }

  closeSearch() {
    this.searchEl?.remove();
    this.searchEl = null;
    this.search = null;
    this.overlay.querySelector('[data-act="search"]')?.classList.remove('mm-active');
    this.markSearch();
    this.overlay.focus();
  }

  runSearch(q) {
    const needle = q.trim().toLowerCase();
    const matches = [];
    if (needle && this.tree) {
      const walk = (n) => {
        if (plainText(n.text).toLowerCase().includes(needle)) matches.push(n.uid);
        n.children.forEach(walk);
      };
      walk(this.tree);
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
      rec.el.classList.toggle('mm-match', set.has(uid));
      rec.el.classList.toggle('mm-match-current', uid === cur);
    }
  }

  updateSearchCount() {
    const st = this.search;
    const el = this.searchEl?.querySelector('.mm-count');
    if (!el) return;
    el.textContent = !st.q.trim() ? '' : st.matches.length ? `${st.i + 1} / ${st.matches.length}` : 'No results';
    this.searchEl.classList.toggle('mm-none', !!st.q.trim() && !st.matches.length);
  }

  // ---------------- 导出 ----------------

  exportScene() {
    // 选中框、搜索高亮不进图片
    const marks = [...this.nodesEl.querySelectorAll('.mm-selected, .mm-match, .mm-match-current, .mm-multi')];
    const saved = marks.map((el) => [el, el.className]);
    marks.forEach((el) => el.classList.remove('mm-selected', 'mm-match', 'mm-match-current', 'mm-multi'));
    try {
      return buildScene(this);
    } finally {
      saved.forEach(([el, c]) => (el.className = c));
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
    this.toast('Exporting…');
    try {
      if (kind === 'svg') {
        download(new Blob([await this.exportSVG()], { type: 'image/svg+xml' }), `${name}.svg`);
        this.toast('Exported SVG');
      } else if (kind === 'png') {
        const r = await this.exportPNG();
        download(r.blob, `${name}.png`);
        const notes = [];
        if (r.scale < 1.99) notes.push(`large map, saved at ${Math.round(r.scale * 50)}% of full resolution; SVG keeps full detail`);
        if (r.skippedImages) notes.push(`${r.skippedImages} image(s) couldn’t be read and are shown as placeholders`);
        this.toast(notes.length ? `Exported PNG · ${notes.join(' · ')}` : 'Exported PNG');
      } else if (kind === 'copy') {
        const p = this.exportPNG().then((r) => r.blob);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': p })]);
        this.toast('Image copied');
      }
    } catch (err) {
      console.error('[mindmap] export failed', err);
      this.toast('Export failed. Try SVG, or a smaller branch.');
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
    const hud = document.createElement('div');
    hud.className = 'mm-hud';
    hud.innerHTML = `<button class="mm-btn" data-p="prev" title="Previous (←)">‹</button><span class="mm-hud-n"></span><button class="mm-btn" data-p="next" title="Next (→)">›</button><button class="mm-btn" data-p="exit" title="Exit (Esc)">✕</button>`;
    hud.addEventListener('pointerdown', (e) => e.stopPropagation());
    hud.addEventListener('click', (e) => {
      const a = e.target.closest('[data-p]')?.dataset.p;
      if (a === 'exit') this.stopPresent();
      else if (a) this.stepSlide(a === 'next' ? 1 : -1);
    });
    this.overlay.appendChild(hud);
    this.presenting = { slides, i: 0, hud, savedView: { ...this.view }, fullscreen: false };
    this.overlay.classList.add('mm-presenting');
    this.minimap.setVisible(false);
    for (const rec of this.els.values()) rec.el.classList.remove('mm-selected', 'mm-multi');
    const p = this.presenting;
    const fs = this.overlay.requestFullscreen?.();
    if (fs) {
      fs.then(() => {
        if (this.presenting === p) p.fullscreen = true;
      }).catch(() => {});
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
    if (!Number.isFinite(box.x1)) return this.stopPresent(); // 这一页的主题被别处删掉了
    const v = fitBox(box, this.viewport.clientWidth, this.viewport.clientHeight, { pad: 90, maxScale: 1.6 });
    this.view = v;
    this.stage.style.transition = 'transform .6s cubic-bezier(.4,0,.2,1)';
    this.applyView();
    p.hud.querySelector('.mm-hud-n').textContent = `${i + 1} / ${p.slides.length}`;
  }

  /** 本页之外的主题、连线调淡。 */
  applyPresentDims() {
    const p = this.presenting;
    const slide = p.slides[p.i];
    const set = new Set(slide.uids);
    for (const [uid, rec] of this.els) {
      rec.el.classList.toggle('mm-dim', !set.has(uid));
      rec.el.classList.toggle('mm-focus', !slide.overview && uid === slide.focus);
    }
    for (const path of this.svg.querySelectorAll('path[data-c]')) {
      const u = path.dataset.c;
      path.classList.toggle('mm-dim', !set.has(u) || (!slide.overview && u === slide.focus));
    }
    for (const g of this.refsSvg.querySelectorAll('g[data-from]')) {
      g.classList.toggle('mm-dim', !set.has(g.dataset.from) || !set.has(g.dataset.to));
    }
  }

  stopPresent() {
    const p = this.presenting;
    if (!p) return;
    this.presenting = null;
    p.hud.remove();
    this.overlay.classList.remove('mm-presenting');
    for (const rec of this.els.values()) rec.el.classList.remove('mm-dim', 'mm-focus');
    this.svg.querySelectorAll('.mm-dim').forEach((x) => x.classList.remove('mm-dim'));
    this.refsSvg.querySelectorAll('.mm-dim').forEach((x) => x.classList.remove('mm-dim'));
    if (document.fullscreenElement === this.overlay) document.exitFullscreen?.().catch(() => {});
    this.minimap.setVisible(this.prefs.minimap);
    this.setView(p.savedView, true);
    this.markSelected();
  }

  // ---------------- 键盘 ----------------

  onKeyDown(e) {
    if (this.closed || this.synthetic) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;

    if (this.editing) {
      // 输入法组合中、补全菜单打开时，按键全部交给 Roam
      if (e.isComposing || e.keyCode === 229) return;
      // 补全菜单开着时按键交给 Roam。Esc 会让 Roam 关菜单并结束编辑，记下光标，随后重新进入编辑
      if (document.querySelector('.rm-autocomplete__results')) {
        if (e.key === 'Escape') this.editing.reenter = e.target.selectionStart ?? 0;
        return;
      }
      if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey)) {
        stop(e);
        this.commitEdit();
      } else if (e.key === 'Tab' && !e.shiftKey) {
        stop(e);
        const uid = this.editing.uid;
        this.commitEdit().then(() => this.addChild(uid));
      }
      return;
    }

    // Roam 的弹窗（看图、对话框等）开着：按键都归它，Esc 只关弹窗不关导图。
    // 只认带遮罩的弹窗：Roam 常驻的通知容器也带 bp3-overlay-open，不能算。
    // 弹窗不一定是 body 的直接子元素（看图弹窗包在 .roam-lift-modal 里）
    if (document.querySelector('.bp3-portal .bp3-overlay-open > .bp3-overlay-backdrop')) return;
    // 按键来自任何输入框（包括导图里 Roam 正在重挂的编辑器）时，不当作导图快捷键
    if (e.target?.tagName === 'TEXTAREA' || e.target?.tagName === 'INPUT') return;
    // 焦点在导图外的输入框（比如 Roam 搜索）时不抢键
    const ae = document.activeElement;
    if (ae && ae !== document.body && !this.overlay.contains(ae) && (ae.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(ae.tagName))) return;

    if (this.drag?.active) {
      if (e.key === 'Escape') this.cancelDrag();
      stop(e);
      return;
    }
    // 连线模式：Esc 取消，其他键吞掉
    if (this.linking) {
      if (e.key === 'Escape') this.cancelLink();
      stop(e);
      return;
    }
    // 选中了一条连线：Delete 删除它，Esc 取消选中；其他键照常（同时取消选中）
    if (this.linkSel && !this.presenting) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        stop(e);
        if (!e.repeat && !this.blocked()) this.deleteLink();
        return;
      }
      if (e.key === 'Escape') {
        stop(e);
        this.selectLink(null);
        return;
      }
      this.selectLink(null);
    }
    // 演示中：只认翻页键，其他键一律吞掉（不能误触编辑、删除）
    if (this.presenting) {
      const k = e.key;
      if (k === 'Escape') this.stopPresent();
      else if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === 'Enter' || (k === ' ' && !e.shiftKey)) this.stepSlide(1);
      else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp' || (k === ' ' && e.shiftKey)) this.stepSlide(-1);
      else if (k === 'Home') this.showSlide(0);
      else if (k === 'End') this.showSlide(this.presenting.slides.length - 1);
      stop(e);
      return;
    }
    if (this.boxSel) return;
    const sel = this.selected;
    const k = e.key;
    const lower = k.length === 1 ? k.toLowerCase() : k;
    // ⌘C / ⌘X / ⌘V：不拦默认行为（浏览器要靠它派发 copy/cut/paste 事件），只挡住 Roam 自己的按键处理
    if (mod && !e.altKey && (lower === 'c' || lower === 'x' || lower === 'v')) {
      this.clipRepeat = e.repeat; // 长按 ⌘V / ⌘X 不能连粘连剪
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }
    const writeKey = k === 'Tab' || k === 'Enter' || k === 'Delete' || k === 'Backspace' ||
      (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) || (mod && (k === '/' || k === 'ArrowUp' || k === 'ArrowDown' || lower === 'z' || lower === 'y' || lower === 'd'));
    if (writeKey && (this.busy || this.writing || e.repeat)) {
      // 上一个操作还没落地：本地索引是旧的，再写可能是空操作，撤销账本就对不上了
      stop(e);
      return;
    }
    let handled = true;
    if (k === 'Escape') {
      if (this.panelEl) this.togglePanel(null);
      else if (this.search) this.closeSearch();
      else if (this.sel.size > 1) this.select(sel, { reveal: false });
      else this.close();
    } else if (k === 'Tab' && !e.shiftKey) this.addChild(sel);
    else if (k === 'Enter' && mod && e.shiftKey) this.insertParent();
    else if (k === 'Enter' && mod) this.cycleTodo();
    else if (k === 'Enter' && !mod) this.addSibling(sel, !e.shiftKey);
    else if (k === ' ' || k === 'F2') this.startEdit(sel);
    else if ((k === 'Delete' || k === 'Backspace') && !mod) {
      // 防连删：长按、或刚结束编辑时还在连按退格删字，都不能把整个主题删掉
      const now = Date.now();
      if (!e.repeat && now - (this.editEndedAt || 0) > 500 && now - (this.lastDeleteAt || 0) > 400) {
        this.lastDeleteAt = now;
        this.deleteSelected();
      }
    }
    else if (e.altKey && (k === 'ArrowUp' || k === 'ArrowDown')) this.shift(k === 'ArrowUp' ? -1 : 1);
    else if (k.startsWith('Arrow') && !mod && !e.altKey) this.navigate(k.slice(5).toLowerCase());
    else if (mod && k === '/') this.toggleFold(sel);
    // Roam 原生的折叠键：⌘↑ 收起、⌘↓ 展开（大纲里的肌肉记忆）
    else if (mod && !e.altKey && !e.shiftKey && (k === 'ArrowUp' || k === 'ArrowDown')) this.toggleFold(sel, k === 'ArrowDown');
    else if (mod && (k === 'z' || k === 'Z')) this.undoRedo(e.shiftKey);
    else if (mod && k === 'y') this.undoRedo(true);
    else if (mod && (k === '=' || k === '+')) this.zoomBy(1.2);
    else if (mod && k === '-') this.zoomBy(1 / 1.2);
    else if (mod && k === '0') this.fit(true);
    else if (mod && lower === 'a') this.selectMany([...this.positions.keys()], sel);
    else if (mod && lower === 'd') this.duplicate();
    else if (mod && lower === 'f') this.openSearch();
    else if (mod && k === ']') this.focusIn();
    else if (mod && k === '[') this.focusOut();
    else if (k === '?') this.togglePanel('help');
    else if (mod || e.altKey) handled = false;
    else if (lower === 's') this.togglePanel('theme');
    else if (lower === 'p') this.startPresent();
    else if (lower === 'm') this.togglePref('minimap');
    else if (lower === 'r') this.togglePref('refs');
    else if (lower === 'l') this.startLink();
    else handled = false;
    if (handled) stop(e);
  }

  navigate(dir) {
    const cur = this.positions.get(this.selected);
    const entry = this.index.get(this.selected);
    if (!cur || !entry) return;
    const cy = cur.y + cur.h / 2;
    const closestByY = (uids) => {
      let best = null, bd = Infinity;
      for (const u of uids) {
        const p = this.positions.get(u);
        if (!p) continue;
        const d = Math.abs(p.y + p.h / 2 - cy);
        if (d < bd) { bd = d; best = u; }
      }
      return best;
    };

    if (dir === 'left' || dir === 'right') {
      const want = dir === 'right' ? 1 : -1;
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

    // 上下：先在兄弟里走；走到头了就找同侧、同层、方向上最近的节点
    const step = dir === 'up' ? -1 : 1;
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
      if (d < bd) { bd = d; best = u; }
    }
    if (best) this.select(best);
  }

  // ---------------- 鼠标：选择、拖拽、平移、缩放 ----------------

  nodeUidFromEvent(e) {
    return e.target.closest?.('.mm-node')?.dataset.uid || null;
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
    this.viewport.classList.add('mm-moving');
    clearTimeout(this.movingTimer);
    this.movingTimer = setTimeout(() => this.viewport.classList.remove('mm-moving'), 200);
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
    const hit = e.target.closest?.('.mm-ref');
    if (hit && e.button === 0) {
      this.selectLink({ from: hit.dataset.from, to: hit.dataset.to });
      this.overlay.focus();
      return;
    }
    if (this.linkSel) this.selectLink(null);
    if (e.button !== 0 || e.target.closest('.mm-fold')) return;
    const uid = this.nodeUidFromEvent(e);
    if (uid && this.editing?.uid === uid) return; // 编辑中的节点：交给 Roam
    if (this.editing) this.commitEdit();
    const multi = e.shiftKey || (isMac ? e.metaKey : e.ctrlKey);
    if (uid && multi) {
      this.toggleSelect(uid);
    } else if (uid) {
      // 按在已选中的多选主题上：保留多选，一起拖
      if (!(this.sel.has(uid) && this.sel.size > 1)) this.select(uid, { reveal: false });
      else {
        this.selected = uid;
        this.markSelected();
      }
      if (uid !== this.rootUid) this.drag = { uid, x: e.clientX, y: e.clientY, active: false, pressedInSel: this.sel.size > 1 };
    } else if (e.shiftKey) {
      // ⇧ + 拖背景：框选
      const o = this.overlay.getBoundingClientRect();
      const box = document.createElement('div');
      box.className = 'mm-boxsel';
      this.overlay.appendChild(box);
      this.boxSel = { x: e.clientX, y: e.clientY, ox: o.left, oy: o.top, el: box, base: new Set(this.sel) };
    } else {
      this.pan = { x: e.clientX, y: e.clientY, tx: this.view.tx, ty: this.view.ty };
      this.viewport.classList.add('mm-panning');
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
    const all = [...new Set([...b.base, ...hit])];
    this.selectMany(all, hit[hit.length - 1] || this.selected);
  }

  /** 拖动开始：影子用主题本身的样子（同主题样式、同缩放），原位置整棵子树调淡。 */
  startDrag(d) {
    d.active = true;
    // 多选拖动：拖的是归一化后的所有主题
    d.uids = d.pressedInSel ? this.targets() : [d.uid];
    if (!d.uids.includes(d.uid)) d.uids = [d.uid];
    const rec = this.els.get(d.uid);
    const g = rec.el.cloneNode(true);
    g.classList.remove('mm-selected', 'mm-measuring');
    g.classList.add('mm-drag-ghost');
    g.querySelector('.mm-fold')?.remove();
    g.querySelector('.mm-edit')?.remove();
    g.removeAttribute('data-uid');
    g.style.transform = '';
    g.style.transformOrigin = '0 0';
    // 影子放在鼠标右下方、略缩小，不挡住落点预览
    g.style.scale = String(Math.min(1, this.view.s) * 0.9);
    g.style.setProperty('--mm-c', rec.color || '');
    this.overlay.appendChild(g);
    if (d.uids.length > 1) {
      const badge = document.createElement('span');
      badge.className = 'mm-ghost-count';
      badge.textContent = String(d.uids.length);
      g.appendChild(badge);
    }
    d.ghost = g;
    d.ghostW = rec.el.offsetWidth;
    d.banned = new Set();
    for (const u of d.uids) subtreeUids(this.index, u).forEach((x) => d.banned.add(x));
    this.markDragSource(true);
    this.overlay.classList.add('mm-dragging-on');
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
    for (const u of ids) this.els.get(u)?.el.classList.toggle('mm-drag-src', on);
    for (const path of this.svg.querySelectorAll('path[data-c]')) {
      if (ids.has(path.dataset.c)) path.classList.toggle('mm-drag-src', on);
    }
  }

  /** 鼠标位置 → 落点；画虚线占位框和连到新父主题的虚线。 */
  updateDrop() {
    const d = this.drag;
    const vr = this.viewport.getBoundingClientRect();
    const { tx, ty, s } = this.view;
    const mx = (d.cx - vr.left - tx) / s;
    const my = (d.cy - vr.top - ty) / s;
    const hGap = (this.theme.gap?.h ?? GAP.h);
    const drop = computeDrop({ positions: this.positions, index: this.index, rootUid: this.rootUid, dragUid: d.uid, mx, my, hGap, banned: d.banned });
    d.drop = drop;
    this.nodesEl.querySelector('.mm-drop-parent')?.classList.remove('mm-drop-parent');
    if (!drop) {
      this.dropSvg.innerHTML = '';
      return;
    }
    this.els.get(drop.parentUid)?.el.classList.add('mm-drop-parent');
    // 占位框：和被拖主题一样宽（封顶），高度取一行
    // 两个主题之间的缝放不下整框时，画成插入线，不压住相邻主题
    const { x: sx, y: sy, room } = drop.slot;
    const h = room >= 34 ? 26 : Math.max(4, Math.min(26, room - 8));
    const w = Math.min(d.ghostW, h < 12 ? 140 : 180);
    const bx = drop.side > 0 ? sx : sx - w;
    const pp = this.positions.get(drop.parentUid);
    const fake = { x: bx, y: sy - h / 2, w, h, side: drop.side, depth: pp.depth + 1 };
    const { d: path } = edgePath(pp, fake, { kind: 'curve', width: 2, bottom: () => false });
    const color = drop.parentUid === this.rootUid ? 'var(--mm-sel)' : (this.els.get(drop.parentUid)?.color || 'var(--mm-sel)');
    this.dropSvg.innerHTML =
      `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="5 4"/>` +
      (h < 12
        ? `<rect x="${bx}" y="${sy - h / 2}" width="${w}" height="${h}" rx="${h / 2}" fill="${color}"/>`
        : `<rect x="${bx}" y="${sy - h / 2}" width="${w}" height="${h}" rx="7" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="2" stroke-dasharray="5 4"/>`);
  }

  /** 拖到视口边缘时自动平移（离边越近越快）。 */
  autoPanLoop() {
    const step = () => {
      const d = this.drag;
      if (!d?.active || this.closed) return;
      const r = this.viewport.getBoundingClientRect();
      const EDGE = 48, MAX = 14;
      const speed = (dist) => (dist < EDGE ? Math.ceil(((EDGE - dist) / EDGE) * MAX) : 0);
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
    this.dropSvg.innerHTML = '';
    this.nodesEl.querySelector('.mm-drop-parent')?.classList.remove('mm-drop-parent');
    this.markDragSource(false, d.banned);
    this.overlay.classList.remove('mm-dragging-on');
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
      this.viewport.classList.remove('mm-panning');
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
    // 一级主题换到中心主题另一侧：顺序可能不变（plan 为 null），只改记忆的那一侧
    const toRoot = drop.parentUid === this.rootUid;
    const sideChanged = toRoot && this.sides.get(d.uid) !== drop.side;
    if (!plan && !sideChanged) return;
    if (toRoot) this.sides.set(d.uid, drop.side);
    else this.sides.delete(d.uid);
    this.animateNext = true;
    await this.run(async (w) => {
      if (plan?.kind === 'reorder') await w(() => reorderChildren(plan.parentUid, plan.uids));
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
    if (where === 'before') at = base.indexOf(targetUid);
    else if (where === 'after') at = base.indexOf(targetUid) + 1;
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
        if (this.index.get(u)?.parent?.uid !== parentUid) await w(() => moveBlock(u, parentUid, 'last'));
      }
      // 顺序没变就不写：空操作不一定算 Roam 的一步撤销，记了账就会多撤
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
    const t = document.createElement('div');
    t.className = 'mm-toast';
    t.textContent = msg;
    this.overlay.appendChild(t);
    this.toastEl = t;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      t.style.opacity = '0';
      setTimeout(() => t.remove(), 250);
    }, 2600);
  }

  /** 打开/关闭浮动面板（help | theme）；同一个再点一次就关。 */
  togglePanel(kind) {
    const was = this.panelKind;
    this.panelEl?.remove();
    this.panelEl = null;
    this.panelKind = null;
    this.overlay.querySelectorAll('.mm-btn.mm-on').forEach((b) => b.classList.remove('mm-on'));
    if (!kind || kind === was) return;
    const el = document.createElement('div');
    if (kind === 'help') {
      el.className = 'mm-panel mm-help';
      const keys = (spec) => spec.split(' / ').map((alt) =>
        alt.split(' ').map((k) => `<span class="mm-kbd">${escHtml(k)}</span>`).join('')).join('<span class="mm-or">/</span>');
      el.innerHTML = `<h4>Keyboard shortcuts</h4><div class="mm-help-grid">${SHORTCUT_COLUMNS.map((col) =>
        `<div class="mm-help-col">${col.map(([title, rows]) =>
          `<section><h5>${title}</h5>${rows.map(([k, v]) =>
            `<div class="mm-help-row"><span class="mm-keys">${keys(k)}</span><span class="mm-desc">${escHtml(v)}</span></div>`).join('')}</section>`).join('')}</div>`).join('')}</div>
        <div class="mm-help-foot"><span class="mm-kbd">?</span> opens this list any time · <span class="mm-kbd">Esc</span> closes the map</div>`;
    } else if (kind === 'export') {
      el.className = 'mm-panel mm-export';
      el.innerHTML = `<h4>Export</h4>
        <button class="mm-menu-item" data-x="png"><b>PNG image</b><span>High resolution, for slides and chat</span></button>
        <button class="mm-menu-item" data-x="svg"><b>SVG image</b><span>Vector, stays sharp at any size</span></button>
        <button class="mm-menu-item" data-x="copy"><b>Copy as image</b><span>PNG to the clipboard</span></button>
        <p class="mm-note">Exports the visible topics. Collapsed branches stay collapsed.</p>`;
      el.addEventListener('click', (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (x) this.doExport(x);
      });
    } else {
      el.className = 'mm-panel mm-themes';
      el.innerHTML = `<h4>Style</h4><div class="mm-theme-grid">${THEMES.map(
        (t) => `<button class="mm-theme-card${t.id === this.theme.id && this.themeId !== AUTO ? ' mm-on' : ''}" data-theme="${t.id}">${themePreview(t)}<span>${t.name}</span></button>`,
      ).join('')}</div>
      <label class="mm-theme-auto"><input type="checkbox" ${this.themeId === AUTO ? 'checked' : ''}><span>Auto: Classic in light mode, Midnight in dark mode</span></label>`;
      el.addEventListener('click', (e) => {
        const card = e.target.closest('[data-theme]');
        if (card) this.setTheme(card.dataset.theme);
      });
      el.querySelector('input').addEventListener('change', (e) => {
        this.setTheme(e.target.checked ? AUTO : this.theme.id);
      });
    }
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.overlay.appendChild(el);
    if (kind !== 'help') this.anchorTo(el, kind);
    this.overlay.querySelector(`[data-act="${kind}"]`)?.classList.add('mm-on');
    this.panelEl = el;
    this.panelKind = kind;
  }

  /** 弹出面板放到对应工具栏按钮正下方（水平居中对齐按钮，超出屏幕时往里收）。 */
  anchorTo(el, act) {
    const btn = this.overlay.querySelector(`[data-act="${act}"]`);
    if (!btn) return;
    const o = this.overlay.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const bar = this.overlay.querySelector('.mm-toolbar').getBoundingClientRect();
    const w = el.offsetWidth;
    const left = Math.max(12, Math.min(o.width - w - 12, b.left + b.width / 2 - w / 2 - o.left));
    Object.assign(el.style, { left: `${left}px`, right: 'auto', top: `${bar.bottom - o.top + 8}px`, transform: 'none' });
  }

  setTheme(id) {
    this.themeId = id;
    const next = getTheme(id, this.roamDark);
    this.overlay.classList.remove(`mm-theme-${this.theme.id}`);
    this.overlay.classList.add(`mm-theme-${next.id}`);
    this.theme = next;
    this.onThemeChange?.(id);
    // 形状、字体、间距都变了：强制重算 class、尺寸、布局
    this.forceRelayout = true;
    this.refresh().then(() => {
      this.reveal(this.selected);
      if (this.panelKind === 'theme') {
        this.panelKind = null;
        this.togglePanel('theme');
      }
    });
  }
}

/** 主题卡片上的小预览：中心主题 + 4 个分支，用该主题自己的配色和连线风格。 */
function themePreview(t) {
  const bg = { classic: '#f7f8fa', fresh: '#fbf8f3', business: '#f4f6f9', midnight: '#0d131f', paper: '#f4eddf', vivid: '#ffffff' }[t.id];
  const root = { classic: '#24313f', fresh: '#ff7a7a', business: '#1f3a5f', midnight: '#8a5cff', paper: 'none', vivid: '#111' }[t.id];
  const ys = [14, 28, 42, 56];
  let s = `<svg viewBox="0 0 120 66"><rect width="120" height="66" fill="${bg}"/>`;
  ys.forEach((y, i) => {
    const c = t.palette[i];
    const right = i % 2 === 0;
    const x2 = right ? 84 : 36;
    const x1 = right ? 66 : 54;
    const yy = right ? y - 4 : y + 2;
    if (t.edges.root === 'taper') {
      s += `<path d="M${x1},31 C${(x1 + x2) / 2},31 ${(x1 + x2) / 2},${yy} ${x2},${yy} L${x2},${yy + 1} C${(x1 + x2) / 2},${yy + 1} ${(x1 + x2) / 2},35 ${x1},35 Z" fill="${c}"/>`;
    } else if (t.edges.root === 'elbow') {
      const mx = (x1 + x2) / 2;
      s += `<path d="M${x1},33 H${mx} V${yy} H${x2}" fill="none" stroke="${c}" stroke-width="1.4"/>`;
    } else {
      s += `<path d="M${x1},33 C${(x1 + x2) / 2},33 ${(x1 + x2) / 2},${yy} ${x2},${yy}" fill="none" stroke="${c}" stroke-width="1.6"/>`;
    }
    const bx = right ? 84 : 12;
    const shape = t.shapes.l1;
    if (shape === 'fill') s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="3" fill="${c}"/>`;
    else if (shape === 'tint') s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="5" fill="${c}" opacity=".3"/>`;
    else if (shape === 'outline') s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="2.5" fill="#fff" stroke="${c}" stroke-width="1.2"/>`;
    else if (shape === 'card') s += `<rect x="${bx}" y="${yy - 5}" width="24" height="10" rx="1" fill="#fff" stroke="#d5dbe3" stroke-width=".6"/><rect x="${right ? bx : bx + 21}" y="${yy - 5}" width="3" height="10" fill="${c}"/>`;
    else s += `<line x1="${bx}" y1="${yy + 4}" x2="${bx + 24}" y2="${yy + 4}" stroke="${c}" stroke-width="1.4"/>`;
  });
  s += root === 'none'
    ? `<rect x="44" y="26" width="32" height="14" rx="1" fill="none" stroke="#2b2118" stroke-width="1.6"/>`
    : `<rect x="44" y="26" width="32" height="14" rx="${t.id === 'business' ? 1.5 : 7}" fill="${root}"/>`;
  return s + '</svg>';
}

/** 可见内容签名：结构、展开状态、文字（正在编辑的节点不算文字，它的变化由编辑框自己显示）。 */
function signature(tree, editingUid) {
  const parts = [];
  const walk = (n) => {
    parts.push(n.uid, n.open ? '1' : '0', n.uid === editingUid ? '' : n.text, String(n.children.length));
    n.children.forEach(walk);
  };
  walk(tree);
  return parts.join('\u0001');
}

/** fromMarkdown 会改写的内容：# 开头（变标题）、首尾空白和 Tab、以项目符号开头的行（变成新块）、空块。 */
function markdownSafe(trees) {
  const ok = (t) => {
    const text = t.text ?? '';
    if (!text) return false;
    for (const line of text.split('\n')) {
      if (line !== line.trim() || line.includes('\t') || /^#/.test(line) || /^[-*+]\s/.test(line)) return false;
    }
    return (t.children || []).every(ok);
  };
  return trees.every(ok);
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}

function resolveRef(uid) {
  return api().pull('[:block/string]', [':block/uid', uid])?.[':block/string'] ?? null;
}

function stop(e) {
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
}

/** 用同 class 的新空元素替换 el（Roam 不能往卸载过的元素里再次渲染）。 */
function freshEl(el, className) {
  const n = document.createElement('div');
  n.className = className;
  el.replaceWith(n);
  return n;
}

function safeUnmount(el) {
  try {
    api().ui.components.unmountNode(el);
  } catch {
    /* 没挂载过 */
  }
}

async function waitFor(fn, timeout) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) return null;
    await sleep(30);
  }
}

/** 直接从数据库读最新文本（本地索引可能还没刷新）。 */
function freshText(uid) {
  return api().pull('[:block/string]', [':block/uid', uid])?.[':block/string'];
}
