// Mind Map — 在 Roam 里像 XMind 一样操作大纲。每个主题都是真实的 Roam 块。
// onload 注册入口（命令、右键菜单、顶栏图标、设置）；onunload 关闭导图并清理一切（Depot 审核硬要求）。

import { MindMapView } from './view.js';
import { injectStyles, removeStyles } from './styles.js';
import { THEMES, AUTO } from './themes.js';

const CMD_PAGE = 'Mind Map: Open current page';
const CMD_BLOCK = 'Mind Map: Open focused block';
const CTX_LABEL = 'Open as mind map';
const ICON_ID = 'mm-topbar-icon';

const S = {
  icon: 'topbar-icon', // 是否显示顶栏图标
  iconOpens: 'icon-opens', // 'page' | 'block'
  theme: 'theme', // 主题 id 或 'auto'
  minimap: 'minimap', // 是否显示小地图
  refs: 'refs', // 是否画块引用连线
};

let current = null;
let ext = null;
let iconTimer = null;

const setting = (key, fallback) => {
  const v = ext?.settings.get(key);
  return v == null ? fallback : v;
};

function todayUid() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}-${d.getFullYear()}`;
}

async function openMap(uid) {
  if (!uid) return;
  if (current) await current.close();
  injectStyles();
  current = new MindMapView(uid, {
    onClose: () => (current = null),
    themeId: setting(S.theme, AUTO),
    onThemeChange: (id) => ext?.settings.set(S.theme, id),
    prefs: { minimap: setting(S.minimap, true), refs: setting(S.refs, true) },
    onPrefChange: (key, v) => ext?.settings.set(S[key], v),
  });
  // 调试：localStorage['mindmap:debug'] = '1' 时把当前视图挂到 window 上，便于测性能
  if (localStorage.getItem('mindmap:debug') === '1') window.__mindmapView = current;
  await current.open();
}

async function currentPageUid() {
  const uid = await window.roamAlphaAPI.ui.mainWindow.getOpenPageOrBlockUid();
  return uid || todayUid(); // Daily Notes 日志视图返回 null：用今天的日记页
}

async function focusedOrPageUid() {
  return window.roamAlphaAPI.ui.getFocusedBlock()?.['block-uid'] || currentPageUid();
}

// ---------------- 顶栏图标 ----------------

// 思维导图图标：中心节点 + 左右各两个分支
const ICON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
  <rect x="5.5" y="6.5" width="5" height="3" rx="1.2" fill="currentColor" stroke="none"/>
  <path d="M10.5 8 C12 8 12 4 13.5 4 M10.5 8 C12 8 12 12 13.5 12 M5.5 8 C4 8 4 4 2.5 4 M5.5 8 C4 8 4 12 2.5 12"/>
</svg>`;

function ensureIcon() {
  if (!setting(S.icon, true)) return removeIcon();
  if (document.getElementById(ICON_ID)) return;
  const bar = document.querySelector('.rm-topbar');
  if (!bar) return;
  const btn = document.createElement('span');
  btn.id = ICON_ID;
  btn.className = 'bp3-button bp3-minimal bp3-small';
  btn.title = 'Open as mind map';
  btn.style.cssText = 'color:#5c7080;display:inline-flex;align-items:center;justify-content:center;';
  btn.innerHTML = ICON_SVG;
  // 按住 mousedown 时 Roam 会先让编辑中的块失焦，所以在 mousedown 时就记下焦点块
  let focused = null;
  btn.addEventListener('mousedown', () => {
    focused = window.roamAlphaAPI.ui.getFocusedBlock()?.['block-uid'] || null;
  });
  btn.addEventListener('click', async (e) => {
    const mode = String(setting(S.iconOpens, 'page')); // 兼容 Roam 直接存下拉选项文字的情况
    const wantBlock = mode === 'block' || mode.startsWith('Block') || e.shiftKey;
    openMap(wantBlock && focused ? focused : await currentPageUid());
  });
  // 放在顶栏搜索框右边（和 Roam 自带图标一排）；找不到就放到最后
  const search = bar.querySelector('.rm-find-or-create-wrapper');
  if (search?.parentElement === bar) bar.insertBefore(btn, search.nextSibling);
  else bar.appendChild(btn);
}

function removeIcon() {
  document.getElementById(ICON_ID)?.remove();
}

// ---------------- 设置面板 ----------------

function createSettings(extensionAPI) {
  extensionAPI.settings.panel.create({
    tabTitle: 'Mind Map',
    settings: [
      {
        id: S.icon,
        name: 'Top bar icon',
        description: 'Show a mind map button in Roam’s top bar.',
        action: {
          type: 'switch',
          onChange: (e) => {
            extensionAPI.settings.set(S.icon, e.target.checked);
            ensureIcon();
          },
        },
      },
      {
        id: S.iconOpens,
        name: 'Icon opens',
        description: 'What the top bar icon maps. Shift-click always maps the block you are editing.',
        action: {
          type: 'select',
          items: ['Current page', 'Block being edited (or current page)'],
          onChange: (v) => extensionAPI.settings.set(S.iconOpens, v), // 存选项原文，面板重开时能显示当前值
        },
      },
      {
        id: S.theme,
        name: 'Style',
        description: 'Default style. You can also switch styles inside the map (press S).',
        action: {
          type: 'select',
          items: ['auto', ...THEMES.map((t) => t.id)],
          onChange: (v) => extensionAPI.settings.set(S.theme, v),
        },
      },
      {
        id: S.minimap,
        name: 'Minimap',
        description: 'Show an overview in the bottom-right corner (press M in the map to toggle).',
        action: { type: 'switch', onChange: (e) => extensionAPI.settings.set(S.minimap, e.target.checked) },
      },
      {
        id: S.refs,
        name: 'Block-reference lines',
        description: 'Draw a dashed arrow from a topic to any block it references with ((…)) that is also on the map (press R to toggle).',
        action: { type: 'switch', onChange: (e) => extensionAPI.settings.set(S.refs, e.target.checked) },
      },
    ],
  });
}

export default {
  onload({ extensionAPI }) {
    ext = extensionAPI;
    injectStyles();
    for (const k of [S.icon, S.minimap, S.refs]) if (extensionAPI.settings.get(k) == null) extensionAPI.settings.set(k, true);
    createSettings(extensionAPI);

    extensionAPI.ui.commandPalette.addCommand({
      label: CMD_PAGE,
      callback: async () => openMap(await currentPageUid()),
    });
    extensionAPI.ui.commandPalette.addCommand({
      label: CMD_BLOCK,
      callback: async () => openMap(await focusedOrPageUid()),
    });
    window.roamAlphaAPI.ui.blockContextMenu.addCommand({
      label: CTX_LABEL,
      callback: (ctx) => openMap(ctx['block-uid']),
    });

    // Roam 会在某些视图切换时重建顶栏，定时补回图标（只查一次 getElementById，开销可忽略）
    ensureIcon();
    iconTimer = setInterval(ensureIcon, 1500);
    console.log('[mindmap] loaded');
  },

  async onunload() {
    clearInterval(iconTimer);
    removeIcon();
    if (current) await current.close();
    window.roamAlphaAPI.ui.blockContextMenu.removeCommand({ label: CTX_LABEL });
    removeStyles();
    ext = null;
    console.log('[mindmap] unloaded');
  },
};
