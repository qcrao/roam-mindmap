// 样式注入。主题通过 .mm-theme-<id> 切换 CSS 变量和中心主题外观；节点形状用 .mm-s-<shape>。

const STYLE_ID = 'mm-styles';

const CSS = `
/* ---------------- 基础 ---------------- */
.mm-overlay {
  --mm-bg: #f7f8fa; --mm-bg-image: none; --mm-bg-size: auto;
  --mm-fg: #1f2933; --mm-muted: #7b8794; --mm-node-bg: #ffffff;
  --mm-sel: #2f80ed; --mm-bar-bg: rgba(255,255,255,0.92); --mm-border: rgba(31,41,51,0.12);
  --mm-tint: 18%; --mm-font: inherit;
  position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column; outline: none;
  background-color: var(--mm-bg); background-image: var(--mm-bg-image); background-size: var(--mm-bg-size);
  color: var(--mm-fg); font-family: var(--mm-font); font-size: 14px; line-height: 1.45;
}

/* ---------------- 主题变量 ---------------- */
.mm-theme-fresh { --mm-bg: #fbf8f3; --mm-fg: #3a3a48; --mm-sel: #ff7043; --mm-tint: 22%; }
.mm-theme-business {
  --mm-bg: #f4f6f9; --mm-fg: #1d2b3a; --mm-sel: #2b5797;
  --mm-bg-image: linear-gradient(rgba(43,87,151,.06) 1px, transparent 1px), linear-gradient(90deg, rgba(43,87,151,.06) 1px, transparent 1px);
  --mm-bg-size: 24px 24px;
}
.mm-theme-midnight {
  --mm-bg: #0d131f; --mm-fg: #e6edf7; --mm-muted: #8a9bb4; --mm-node-bg: #151e2e; --mm-sel: #8fa8ff;
  --mm-bar-bg: rgba(21,30,46,0.9); --mm-border: rgba(230,237,247,0.12); --mm-tint: 20%;
  --mm-bg-image: radial-gradient(rgba(255,255,255,.07) 1px, transparent 1px); --mm-bg-size: 22px 22px;
}
.mm-theme-paper {
  --mm-bg: #f4eddf; --mm-fg: #2b2118; --mm-muted: #8a7a66; --mm-node-bg: #fbf7ee; --mm-sel: #8c3b2e;
  --mm-bar-bg: rgba(251,247,238,0.92); --mm-border: rgba(43,33,24,0.15);
  --mm-bg-image: radial-gradient(ellipse at center, rgba(255,255,255,.55), rgba(0,0,0,0) 70%);
  --mm-font: "Iowan Old Style", "Palatino Linotype", Palatino, "Songti SC", "STSong", serif;
}
.mm-theme-vivid { --mm-bg: #ffffff; --mm-fg: #1b1b1f; --mm-sel: #111; }
/* Roam 给每个 div 都设了字体，主题字体要直接写到节点上 */
.mm-theme-paper .mm-node, .mm-theme-paper .mm-node div, .mm-theme-paper .mm-toolbar { font-family: var(--mm-font); }

/* ---------------- 工具栏 ---------------- */
.mm-toolbar {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 3;
  display: flex; align-items: center; gap: 4px; padding: 4px 6px 4px 12px; font-family: inherit;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 10px;
  box-shadow: 0 4px 18px rgba(0,0,0,0.08); backdrop-filter: blur(6px); user-select: none;
}
.mm-title { font-weight: 600; max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 4px; }
.mm-crumbs { display: flex; align-items: center; min-width: 0; max-width: 320px; overflow: hidden; color: var(--mm-muted); font-size: 12.5px; }
.mm-crumbs:empty { display: none; }
.mm-crumb { cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; padding: 2px 4px; border-radius: 5px; flex: 0 1 auto; }
.mm-crumb:hover { background: var(--mm-border); color: var(--mm-fg); }
.mm-crumb-sep { padding: 0 2px; opacity: .6; flex: none; }
.mm-zoom { color: var(--mm-muted); font-variant-numeric: tabular-nums; min-width: 44px; text-align: center; font-size: 12px; }
.mm-btn {
  border: 0; background: transparent; color: var(--mm-fg); cursor: pointer; border-radius: 6px;
  min-width: 28px; height: 28px; padding: 0 8px; font-size: 13px; font-family: inherit;
}
.mm-btn:hover, .mm-btn.mm-on { background: var(--mm-border); }
.mm-btn.mm-icon { padding: 0; width: 30px; display: inline-flex; align-items: center; justify-content: center; color: var(--mm-muted); }
.mm-btn.mm-icon:hover, .mm-btn.mm-icon.mm-on { color: var(--mm-fg); }
.mm-btn.mm-icon.mm-active { color: var(--mm-sel); }
.mm-btn svg { display: block; }
.mm-sep { width: 1px; height: 18px; background: var(--mm-border); margin: 0 2px; }

/* ---------------- 画布 ---------------- */
.mm-viewport { position: relative; flex: 1; overflow: hidden; }
.mm-viewport.mm-panning { cursor: grabbing; }
.mm-stage { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.mm-viewport.mm-moving .mm-stage { will-change: transform; }
.mm-edges { position: absolute; left: 0; top: 0; overflow: visible !important; pointer-events: none; }
.mm-edges path { stroke-linecap: round; stroke-linejoin: round; }
.mm-theme-midnight .mm-edges { filter: drop-shadow(0 0 3px rgba(143,168,255,.45)); }

/* ---------------- 节点：通用 ---------------- */
.mm-node {
  position: absolute; left: 0; top: 0; width: max-content; max-width: 300px; min-width: 24px; box-sizing: border-box;
  padding: 3px 6px; border-radius: 6px;
  cursor: default; user-select: none; white-space: normal; overflow-wrap: break-word;
  contain: layout style;
}
.mm-node.mm-measuring { visibility: hidden; }
.mm-node .mm-text { white-space: pre-wrap; }
.mm-node .mm-text:empty::before { content: '\\00a0'; }
.mm-node.mm-d1 { font-size: 15px; font-weight: 600; }

/* 形状 */
.mm-s-outline { background: var(--mm-node-bg); border: 2px solid var(--mm-c); border-radius: 8px; padding: 6px 12px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
.mm-s-tint { background: color-mix(in srgb, var(--mm-c) var(--mm-tint), var(--mm-node-bg)); border-radius: 17px; padding: 6px 15px; }
.mm-theme-midnight .mm-s-tint { color: color-mix(in srgb, var(--mm-c) 55%, #ffffff); border: 1px solid color-mix(in srgb, var(--mm-c) 45%, transparent); }
.mm-s-fill { background: var(--mm-c); color: #fff; border-radius: 10px; padding: 7px 15px; font-weight: 700; box-shadow: 0 3px 10px color-mix(in srgb, var(--mm-c) 35%, transparent); }
.mm-s-fill .rm-page-ref, .mm-s-fill .rm-page-ref__brackets { color: inherit !important; }
.mm-s-card {
  background: var(--mm-node-bg); border: 1px solid var(--mm-border); border-left: 4px solid var(--mm-c);
  border-radius: 4px; padding: 5px 10px; box-shadow: 0 1px 2px rgba(29,43,58,.06);
}
.mm-s-card.mm-left { border-left-width: 1px; border-right: 4px solid var(--mm-c); }
.mm-s-card.mm-dn { font-size: 13px; padding: 3px 9px; }
.mm-s-underline { border-bottom: 2px solid var(--mm-c); border-radius: 0; padding: 2px 4px; }
.mm-theme-paper .mm-s-underline { border-bottom-width: 1.5px; }
.mm-theme-paper .mm-d1.mm-s-underline { font-size: 16px; font-style: italic; border-bottom-width: 2px; }
.mm-s-plain { padding: 3px 6px; }
.mm-theme-fresh .mm-s-plain.mm-dn::before {
  content: ''; position: absolute; left: -3px; top: 50%; width: 6px; height: 6px; margin-top: -3px; border-radius: 50%; background: var(--mm-c);
}
.mm-theme-fresh .mm-s-plain.mm-dn.mm-left::before { left: auto; right: -3px; }

/* 中心主题 */
.mm-s-root { font-size: 20px; font-weight: 700; padding: 10px 20px; border-radius: 10px; max-width: 420px; background: #24313f; color: #fff; }
.mm-theme-fresh .mm-s-root { background: linear-gradient(135deg, #ff8a65, #ff6f91); border-radius: 27px; padding: 12px 28px; box-shadow: 0 8px 22px rgba(255,111,145,.35); }
.mm-theme-business .mm-s-root { background: #1f3a5f; border-radius: 4px; padding: 12px 24px; font-size: 19px; font-weight: 600; letter-spacing: .02em; box-shadow: 0 4px 12px rgba(31,58,95,.25); }
.mm-theme-midnight .mm-s-root { background: linear-gradient(135deg, #6a5cff, #c04dff); border-radius: 14px; box-shadow: 0 0 28px rgba(150,95,255,.55); }
.mm-theme-paper .mm-s-root { background: transparent; color: var(--mm-fg); border: 3px double var(--mm-fg); border-radius: 4px; font-size: 22px; font-weight: 600; padding: 10px 22px; }
.mm-theme-vivid .mm-s-root { background: #111; border-radius: 27px; padding: 12px 28px; font-weight: 800; }
.mm-s-root .rm-page-ref, .mm-s-root .rm-page-ref__brackets { color: inherit !important; }
/* 深色主题下 Roam 默认的深蓝链接看不清 */
.mm-theme-midnight .mm-node .rm-page-ref--link, .mm-theme-midnight .mm-node .rm-page-ref--tag,
.mm-theme-midnight .mm-node a { color: #9cc2ff !important; }
.mm-theme-midnight .mm-node .rm-page-ref__brackets { color: #5d6b82 !important; }

/* 状态 */
.mm-node.mm-selected { outline: 2px solid var(--mm-sel); outline-offset: 3px; }
.mm-node.mm-multi { outline-style: solid; box-shadow: 0 0 0 6px color-mix(in srgb, var(--mm-sel) 14%, transparent); }
.mm-node.mm-match { box-shadow: 0 0 0 4px color-mix(in srgb, #ffc400 45%, transparent); }
.mm-node.mm-match-current { box-shadow: 0 0 0 5px color-mix(in srgb, #ff9f00 80%, transparent); }
.mm-boxsel { position: absolute; z-index: 3; pointer-events: none; border: 1px solid var(--mm-sel); background: color-mix(in srgb, var(--mm-sel) 10%, transparent); border-radius: 3px; }
.mm-ghost-count {
  position: absolute; right: -9px; top: -9px; min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box;
  border-radius: 10px; background: var(--mm-sel); color: #fff; font: 600 11px/20px system-ui, sans-serif; text-align: center;
}
.mm-refs { pointer-events: none; }
.mm-refs .mm-ref { opacity: .7; }
/* 连线可点：透明的粗描边做命中区 */
.mm-refs .mm-ref-hit { pointer-events: stroke; cursor: pointer; }
.mm-refs .mm-ref:hover { opacity: 1; }
.mm-refs .mm-ref.mm-ref-on { opacity: 1; }
.mm-refs .mm-ref.mm-ref-on .mm-ref-line { stroke: var(--mm-sel); stroke-width: 2.6; }
.mm-refs .mm-ref.mm-ref-on path:last-child { fill: var(--mm-sel); }
/* 连线模式 */
.mm-overlay.mm-linking .mm-viewport, .mm-overlay.mm-linking .mm-node { cursor: crosshair !important; }
.mm-node.mm-link-target { box-shadow: 0 0 0 4px color-mix(in srgb, var(--mm-sel) 45%, transparent); }
.mm-node.mm-link-bad { cursor: not-allowed !important; opacity: .6; }
.mm-node.mm-editing { background: var(--mm-node-bg); color: var(--mm-fg); outline: 2px solid var(--mm-sel); outline-offset: 3px; min-width: 120px; }
.mm-node.mm-editing .mm-text { display: none; }
.mm-node.mm-drag-src, .mm-edges path.mm-drag-src { opacity: 0.25; }
.mm-node.mm-drop-parent { box-shadow: 0 0 0 3px color-mix(in srgb, var(--mm-sel) 45%, transparent); }
.mm-drop-svg { pointer-events: none; }
.mm-overlay.mm-dragging-on, .mm-overlay.mm-dragging-on * { cursor: grabbing !important; }
/* 拖动影子：主题本身的样子，略微抬起 */
.mm-node.mm-drag-ghost {
  position: absolute; z-index: 5; pointer-events: none; opacity: .8;
  box-shadow: 0 10px 28px rgba(0,0,0,.22); outline: none;
}
/* 放下后各主题滑到新位置；连线不好插值，淡入 */
.mm-stage.mm-animate .mm-node { transition: transform .26s cubic-bezier(.2,.8,.2,1); }
.mm-stage.mm-animate .mm-edges:not(.mm-drop-svg) { animation: mm-edge-in .32s ease-out; }
@keyframes mm-edge-in { 0%, 40% { opacity: 0; } 100% { opacity: 1; } }

/* 渲染内容：链接不抢点击（点击 = 选中） */
.mm-node .mm-text .rm-page-ref, .mm-node .mm-text a { pointer-events: none; }
.mm-node .mm-text img { max-width: 260px; max-height: 200px; display: block; cursor: pointer; pointer-events: auto; }
.mm-node .react-resizable-handle { display: none !important; }
/* 代码块：Roam 给它写死了 388px 宽，会撑出主题框。含代码块的主题放宽到 520px，代码块跟着主题宽度走，长行在框内换行 */
.mm-node:has(.rm-code-block) { max-width: 520px; }
.mm-node .mm-text .rm-inline-code-block, .mm-node .mm-text .rm-code-block, .mm-node .mm-text .rm-code-block > div,
.mm-node .mm-text .cm-editor { width: auto !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box; }
.mm-node .mm-text .cm-scroller { overflow-x: hidden !important; }
.mm-node .mm-text .cm-content { white-space: pre-wrap !important; word-break: break-word; }
/* 语言选择栏是编辑用的，导图里只占地方 */
.mm-node .mm-text .rm-code-block__settings-bar { display: none !important; }
.mm-node .mm-text code {
  font-size: .88em; padding: 0 4px; border-radius: 4px; border: 0 !important;
  color: inherit !important; background: color-mix(in srgb, var(--mm-c, #888) 16%, transparent) !important;
}
.mm-node .mm-text del { text-decoration: line-through; opacity: .6; }
.mm-node .rm-block-ref { border-bottom: 1px solid color-mix(in srgb, var(--mm-c, #999) 60%, transparent); }
.mm-check { margin-right: 4px; color: var(--mm-c, var(--mm-muted)); cursor: pointer; }
.mm-node .check-container, .mm-node .check-container input { cursor: pointer; pointer-events: auto; }

/* 编辑态：renderBlock 渲染出完整块行，这里只留输入框 */
.mm-edit .rm-bullet, .mm-edit .block-expand, .mm-edit .rm-block-children,
.mm-edit .rm-multibar, .mm-edit .rm-block-separator, .mm-edit .block-ref-count-button { display: none !important; }
.mm-edit .rm-block-main { padding: 0 !important; min-height: 0 !important; }
.mm-edit .roam-block-container, .mm-edit .rm-block__input { padding: 0 !important; margin: 0 !important; }
.mm-edit textarea.rm-block-input { padding: 0 !important; min-width: 100px; color: var(--mm-fg); }
.mm-edit .controls { display: none !important; }

/* 折叠数字 */
.mm-fold {
  position: absolute; top: 50%; transform: translateY(-50%);
  min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; border-radius: 9px;
  background: var(--mm-node-bg); border: 1.5px solid var(--mm-c, var(--mm-muted)); color: var(--mm-fg);
  font-size: 11px; line-height: 15px; text-align: center; font-weight: 600; font-style: normal; cursor: pointer;
}
.mm-fold.mm-right { right: -26px; }
.mm-fold.mm-left { left: -26px; }

/* ---------------- 浮层部件 ---------------- */
.mm-toast {
  position: absolute; bottom: 22px; left: 50%; transform: translateX(-50%); z-index: 4;
  background: var(--mm-fg); color: var(--mm-bg); padding: 8px 14px; border-radius: 8px;
  font-size: 13px; box-shadow: 0 6px 20px rgba(0,0,0,0.18); transition: opacity .2s;
}
.mm-panel {
  position: absolute; right: 16px; top: 60px; z-index: 4;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 12px;
  padding: 12px 14px; box-shadow: 0 8px 28px rgba(0,0,0,0.14); font-size: 12.5px; backdrop-filter: blur(8px);
}
.mm-panel h4 { margin: 0 0 10px; font-size: 13px; }
.mm-help {
  width: min(720px, calc(100vw - 48px)); max-height: calc(100vh - 110px); overflow: auto; box-sizing: border-box;
  padding: 16px 22px 14px; left: 50%; right: auto; transform: translateX(-50%);
}
.mm-help h4 { font-size: 14px; margin-bottom: 4px !important; }
.mm-help-grid { display: grid; grid-template-columns: 1fr 1fr; column-gap: 36px; }
.mm-help-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
/* 键位列在整个面板里同宽：每组的说明文字都从同一条竖线开始 */
.mm-help section { display: grid; grid-template-columns: 128px 1fr; column-gap: 12px; align-content: start; }
.mm-help section h5 { grid-column: 1 / -1; }
.mm-help-foot { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--mm-border); color: var(--mm-muted); font-size: 12px; display: flex; align-items: center; gap: 6px; }
.mm-help h5 {
  margin: 8px 0 4px !important; font-size: 11px !important; font-weight: 600; letter-spacing: .06em; text-transform: uppercase;
  color: var(--mm-muted); padding-bottom: 4px; border-bottom: 1px solid var(--mm-border);
}
.mm-help-row { display: contents; }
.mm-keys { display: flex; align-items: center; gap: 3px; padding: 3px 0; flex-wrap: nowrap; }
.mm-desc { min-width: 0; color: var(--mm-fg); padding: 3px 0; line-height: 18px; align-self: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 不用 <kbd>：Roam 全局把 kbd 画成大黑块 */
.mm-kbd {
  display: inline-block; min-width: 18px; height: 20px; padding: 0 5px; box-sizing: border-box; text-align: center;
  font: 500 11.5px/18px ui-sans-serif, system-ui, -apple-system, sans-serif; color: var(--mm-fg);
  background: var(--mm-node-bg); border: 1px solid var(--mm-border); border-bottom-width: 2px; border-radius: 5px; white-space: nowrap;
}
.mm-or { color: var(--mm-muted); padding: 0 2px; font-size: 11px; }
@media (max-width: 700px) { .mm-help-grid { grid-template-columns: 1fr; } .mm-desc { white-space: normal; } }

.mm-export { width: 260px; padding: 12px; }
.mm-menu-item {
  display: block; width: 100%; text-align: left; border: 0; background: none; color: var(--mm-fg); cursor: pointer;
  padding: 7px 10px; border-radius: 7px; font: inherit;
}
.mm-menu-item:hover { background: var(--mm-border); }
.mm-menu-item b { display: block; font-weight: 600; font-size: 13px; }
.mm-menu-item span { display: block; color: var(--mm-muted); font-size: 12px; margin-top: 1px; }
.mm-note { margin: 8px 10px 2px !important; color: var(--mm-muted); font-size: 11.5px; line-height: 15px; }

/* 查找 */
.mm-search {
  position: absolute; right: 16px; top: 60px; z-index: 4; display: flex; align-items: center; gap: 2px;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 10px; padding: 4px 4px 4px 10px;
  box-shadow: 0 8px 28px rgba(0,0,0,0.14); backdrop-filter: blur(8px);
}
.mm-search input {
  width: 200px; border: 0 !important; outline: none !important; box-shadow: none !important; background: transparent !important;
  color: var(--mm-fg); font: inherit; font-size: 13px; padding: 4px 0 !important; margin: 0 !important;
}
.mm-search .mm-count { color: var(--mm-muted); font-size: 12px; min-width: 52px; text-align: right; padding-right: 6px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.mm-search.mm-none .mm-count { color: #e5484d; }

/* 小地图 */
.mm-minimap {
  position: absolute; right: 16px; bottom: 16px; z-index: 3; padding: 0; border-radius: 10px; overflow: hidden; cursor: pointer;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); box-shadow: 0 4px 18px rgba(0,0,0,0.10); backdrop-filter: blur(6px);
}
.mm-minimap { background: var(--mm-bg, #f6f7f9); }
.mm-minimap canvas { display: block; }
.mm-minimap .mm-mini-view { position: absolute; left: 0; top: 0; }

/* 演示 */
.mm-presenting .mm-toolbar, .mm-presenting .mm-minimap, .mm-presenting .mm-panel, .mm-presenting .mm-toast { display: none !important; }
.mm-presenting .mm-viewport { cursor: pointer; }
.mm-presenting .mm-fold { pointer-events: none; }
.mm-presenting .mm-node, .mm-presenting .mm-edges path, .mm-presenting .mm-refs g { transition: opacity .45s ease; }
.mm-presenting .mm-node.mm-dim, .mm-presenting .mm-edges .mm-dim { opacity: .12; }
.mm-presenting .mm-node.mm-focus { box-shadow: 0 0 0 5px color-mix(in srgb, var(--mm-c, var(--mm-sel)) 22%, transparent); }
.mm-hud {
  position: absolute; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 4; display: flex; align-items: center; gap: 2px;
  background: var(--mm-bar-bg); border: 1px solid var(--mm-border); border-radius: 999px; padding: 3px 6px;
  box-shadow: 0 6px 20px rgba(0,0,0,0.12); opacity: .35; transition: opacity .2s; user-select: none;
}
.mm-hud:hover { opacity: 1; }
.mm-hud .mm-btn { border-radius: 999px; font-size: 16px; }
.mm-hud-n { min-width: 54px; text-align: center; font-size: 12.5px; color: var(--mm-muted); font-variant-numeric: tabular-nums; }
.mm-themes { width: 372px; left: 50%; right: auto; transform: translateX(-50%); }
.mm-theme-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.mm-theme-card {
  border: 2px solid var(--mm-border); border-radius: 10px; padding: 0; overflow: hidden; cursor: pointer;
  background: none; font: inherit; color: var(--mm-fg); text-align: center;
}
.mm-theme-card:hover { border-color: var(--mm-muted); }
.mm-theme-card.mm-on { border-color: var(--mm-sel); }
.mm-theme-card svg { display: block; width: 100%; height: 66px; }
.mm-theme-card span { display: block; padding: 4px 0 5px; font-size: 12px; }
/* Roam 全局给 label 加粗、加下边距，给 checkbox 加外边距：这里全部重置，框和文字才能居中对齐 */
.mm-theme-auto {
  margin: 12px 0 0 !important; padding: 0 !important; display: flex !important; align-items: center; gap: 8px;
  font-weight: 400 !important; font-size: 12.5px; line-height: 16px; color: var(--mm-muted); cursor: pointer;
}
.mm-theme-auto input { margin: 0 !important; width: 14px; height: 14px; flex: none; cursor: pointer; accent-color: var(--mm-sel); }
.mm-theme-auto span { display: block; }

/* 导图打开时，Roam 挂在 body 上的补全菜单、Blueprint 弹层要盖在导图上面 */
body.mm-open > .rm-autocomplete__results, body.mm-open > .bp3-portal,
body.mm-open > .rm-autocomplete__wrapper { z-index: 1001 !important; }
/* portal 本身不定位，z-index 不生效；真正铺满屏幕的是里面的 .bp3-overlay（看图弹窗、对话框、通知）。
   Roam 的看图弹窗包在 .roam-lift-modal 里，不是 body 的直接子元素 */
body.mm-open .bp3-portal > .bp3-overlay, body.mm-open .roam-lift-modal { z-index: 1001 !important; }
`;

export function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

export function removeStyles() {
  document.getElementById(STYLE_ID)?.remove();
}

export function isDarkTheme() {
  const probe = document.querySelector('.roam-body-main') || document.body;
  const m = getComputedStyle(probe).backgroundColor.match(/\d+(\.\d+)?/g);
  if (!m) return false;
  const [r, g, b, a] = m.map(Number);
  if (a === 0) return false;
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}
