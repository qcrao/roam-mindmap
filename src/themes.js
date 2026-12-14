// 主题：每个主题是一整套视觉语言——配色、背景、字体、每层节点的形状、连线样式、间距。
//
// 节点形状（shapes.root / l1 / ln）：
//   root      中心主题（各主题再用 CSS 细化）
//   outline   白底 + 分支色描边
//   tint      分支色淡底 + 深色字（圆角胶囊）
//   fill      分支色实底 + 白字
//   card      矩形卡片 + 左侧分支色色条
//   underline 只有文字 + 分支色下划线（连线接在下划线上）
//   plain     只有文字（连线接在文字中线）
// 连线（edges.root = 中心→一级，edges.other = 其余）：curve | taper（渐细实心枝干）| elbow（圆角折线）| straight

export const THEMES = [
  {
    id: 'classic',
    name: 'Classic',
    dark: false,
    palette: ['#e8590c', '#1c7ed6', '#2f9e44', '#ae3ec9', '#f08c00', '#0c8599', '#d6336c', '#5c7cfa'],
    shapes: { root: 'root', l1: 'outline', ln: 'underline' },
    edges: { root: 'curve', other: 'curve', width: [2.5, 2, 1.6] },
  },
  {
    id: 'fresh',
    name: 'Fresh',
    dark: false,
    palette: ['#ff8a65', '#4fc3f7', '#81c784', '#ba68c8', '#ffb74d', '#4db6ac', '#f06292', '#7986cb'],
    shapes: { root: 'root', l1: 'tint', ln: 'plain' },
    edges: { root: 'taper', other: 'curve', width: [10, 2, 1.6] },
    gap: { rootH: 72, h: 32, v1: 26, v: 8 },
  },
  {
    id: 'business',
    name: 'Business',
    dark: false,
    palette: ['#2b5797', '#4a7fb5', '#3d8b7d', '#6b6fb5', '#c27c2c', '#5a7d9a', '#8a5a83', '#3f6f9f'],
    shapes: { root: 'root', l1: 'card', ln: 'card' },
    edges: { root: 'elbow', other: 'elbow', width: [1.6, 1.4, 1.2] },
    gap: { rootH: 56, h: 40, v1: 18, v: 10 },
  },
  {
    id: 'midnight',
    name: 'Midnight',
    dark: true,
    palette: ['#ff7ab6', '#5cc8ff', '#7cf29c', '#c49bff', '#ffd166', '#38e1d4', '#ff9f68', '#8fa8ff'],
    shapes: { root: 'root', l1: 'tint', ln: 'plain' },
    edges: { root: 'curve', other: 'curve', width: [2.5, 2, 1.5], glow: true },
  },
  {
    id: 'paper',
    name: 'Paper',
    dark: false,
    palette: ['#8c3b2e', '#2f5d62', '#6b5b2a', '#5b3f6b', '#9a5b1e', '#3e5c3a', '#7a2f4f', '#334a6b'],
    shapes: { root: 'root', l1: 'underline', ln: 'underline' },
    edges: { root: 'curve', other: 'curve', width: [2.2, 1.6, 1.2] },
    gap: { rootH: 60, h: 30, v1: 20, v: 8 },
  },
  {
    id: 'vivid',
    name: 'Vivid',
    dark: false,
    palette: ['#ff5c5c', '#ffa62b', '#1fbf75', '#2d9cdb', '#8e6cef', '#ff5fa2', '#00b8a9', '#f2c94c'],
    shapes: { root: 'root', l1: 'fill', ln: 'underline' },
    edges: { root: 'taper', other: 'curve', width: [14, 2.6, 2] },
    gap: { rootH: 70, h: 34, v1: 24, v: 9 },
  },
];

export const AUTO = 'auto';

export function getTheme(id, roamIsDark) {
  if (!id || id === AUTO) id = roamIsDark ? 'midnight' : 'classic';
  return THEMES.find((t) => t.id === id) || THEMES[0];
}

export function shapeFor(theme, depth) {
  return depth === 0 ? theme.shapes.root : depth === 1 ? theme.shapes.l1 : theme.shapes.ln;
}

export function edgeKind(theme, childDepth) {
  return childDepth === 1 ? theme.edges.root : theme.edges.other;
}

export function edgeWidth(theme, childDepth) {
  const w = theme.edges.width;
  return w[Math.min(childDepth - 1, w.length - 1)];
}
