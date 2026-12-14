import test from 'node:test';
import assert from 'node:assert/strict';
import { toOutline, parseOutline, countTrees } from '../src/clipboard.js';
import { topmost, docOrder, todoState, setTodo, nextTodo, extractRefs } from '../src/ops.js';
import { UndoLedger } from '../src/history.js';
import { planSlides, boxOf, fitBox } from '../src/present.js';
import { indexTree } from '../src/model.js';

const n = (uid, children = [], open = true) => ({ uid, text: uid, isPage: false, open, children });

// ---------- 剪贴板 ----------

test('outline: round trip keeps text, nesting and in-block newlines', () => {
  const trees = [
    { text: 'A **bold** [[ref]]', children: [{ text: 'A1', children: [{ text: 'A11', children: [] }] }, { text: 'two\nlines', children: [] }] },
    { text: '# not a heading', children: [] },
  ];
  const text = toOutline(trees);
  assert.equal(text, '- A **bold** [[ref]]\n    - A1\n        - A11\n    - two\n      lines\n- # not a heading');
  assert.deepEqual(parseOutline(text), trees);
});

test('outline: plain multi-line text with tabs / 2-space indents becomes topics', () => {
  const t = parseOutline('Plan\n\tResearch\n\tBuild\n\t\tFrontend\nShip\n');
  assert.deepEqual(t.map((x) => x.text), ['Plan', 'Ship']);
  assert.deepEqual(t[0].children.map((x) => x.text), ['Research', 'Build']);
  assert.equal(t[0].children[1].children[0].text, 'Frontend');
  const t2 = parseOutline('* a\n  * b\n  * c\n* d');
  assert.equal(countTrees(t2), 4);
  assert.deepEqual(t2[0].children.map((x) => x.text), ['b', 'c']);
});

test('outline: numbered items keep their number, blank lines ignored', () => {
  const t = parseOutline('1. first\n\n2. second');
  assert.deepEqual(t.map((x) => x.text), ['1. first', '2. second']);
});

test('outline: single line paste is one topic', () => {
  assert.deepEqual(parseOutline('hello world'), [{ text: 'hello world', children: [] }]);
});

// ---------- 选择、TODO、引用 ----------

test('topmost: drops root and topics whose ancestor is also selected, keeps doc order', () => {
  const tree = n('R', [n('A', [n('A1'), n('A2')]), n('B', [n('B1')])]);
  const index = indexTree(tree);
  const order = docOrder(tree);
  assert.deepEqual(topmost(index, ['B1', 'A2', 'A', 'R'], 'R', order), ['A', 'B1']);
});

test('todo: states, cycle and rewrite keep the body', () => {
  assert.equal(todoState('{{[[TODO]]}} x'), 'todo');
  assert.equal(todoState('{{DONE}} x'), 'done');
  assert.equal(todoState('x'), 'none');
  assert.equal(setTodo('x', 'todo'), '{{[[TODO]]}} x');
  assert.equal(setTodo('{{[[TODO]]}} x', 'done'), '{{[[DONE]]}} x');
  assert.equal(setTodo('{{TODO}} x', 'none'), 'x');
  assert.deepEqual(['none', 'todo', 'done'].map(nextTodo), ['todo', 'done', 'none']);
});

test('refs: block refs and embeds, deduplicated', () => {
  assert.deepEqual(extractRefs('see ((abcDEF123)) and {{embed: ((x_y-z1234))}} ((abcDEF123))'), ['abcDEF123', 'x_y-z1234']);
  assert.deepEqual(extractRefs('[[page]] no refs'), []);
});

// ---------- 撤销账本 ----------

test('undo ledger: groups, redo, invalidation falls back to one step', () => {
  const l = new UndoLedger();
  l.record(3);
  l.record(1);
  assert.deepEqual(l.takeUndo(), { steps: 1, tracked: true });
  assert.deepEqual(l.takeUndo(), { steps: 3, tracked: true });
  assert.deepEqual(l.takeRedo(), { steps: 3, tracked: true });
  l.invalidate();
  assert.deepEqual(l.takeUndo(), { steps: 1, tracked: false });
  l.record(2);
  l.record(0); // 0 步的操作不入账
  assert.deepEqual(l.takeUndo(), { steps: 2, tracked: true });
});

// ---------- 演示 ----------

test('slides: overview, every level-1 branch, deeper only when it has children, overview again', () => {
  const tree = n('R', [n('A', [n('A1', [n('A11')]), n('A2')]), n('B'), n('C', [n('C1')], false)]);
  const visible = new Set(['R', 'A', 'A1', 'A11', 'A2', 'B', 'C']);
  const s = planSlides(tree, visible);
  assert.deepEqual(s.map((x) => x.focus), ['R', 'A', 'A1', 'B', 'C', 'R']);
  assert.deepEqual(s[1].uids, ['A', 'A1', 'A11', 'A2']);
  assert.deepEqual(s[4].uids, ['C'], 'collapsed children stay hidden');
});

test('fitBox: centres the box and caps zoom', () => {
  const positions = new Map([['a', { x: 0, y: 0, w: 100, h: 20 }], ['b', { x: 0, y: 40, w: 50, h: 20 }]]);
  const box = boxOf(positions, ['a', 'b']);
  assert.deepEqual(box, { x1: 0, y1: 0, x2: 100, y2: 60 });
  const v = fitBox(box, 1000, 600);
  assert.equal(v.s, 1.8);
  assert.equal(v.tx + v.s * 50, 500);
  assert.equal(v.ty + v.s * 30, 300);
});

test('export: color(srgb) from color-mix becomes rgb/rgba', async () => {
  const { normColor, parseGradient } = await import('../src/export.js');
  assert.equal(normColor('color(srgb 1 0.5 0)'), 'rgb(255, 128, 0)');
  assert.equal(normColor('color(srgb 0.1 0.2 0.3 / 0.45)'), 'rgba(26, 51, 77, 0.45)');
  assert.equal(normColor('rgb(1, 2, 3)'), 'rgb(1, 2, 3)');
  assert.deepEqual(parseGradient('linear-gradient(90deg, rgb(255, 0, 0) 0%, rgb(0, 0, 255) 100%)'), { angle: 90, stops: [{ c: 'rgb(255, 0, 0)', p: 0 }, { c: 'rgb(0, 0, 255)', p: 1 }] });
});

test('export: path bounding box understands H / V and curves', async () => {
  const { pathBox } = await import('../src/export.js');
  assert.deepEqual(pathBox('M10,20 H50 Q60,20 60,30 V80 Q60,90 50,90 H5'), { x: 5, y: 20, w: 55, h: 70 });
  assert.deepEqual(pathBox('M0,0 C10,-5 20,5 30,0'), { x: 0, y: -5, w: 30, h: 10 });
});

test('links: append and remove a block reference', async () => {
  const { appendRef, removeRef, extractRefs } = await import('../src/ops.js');
  assert.equal(appendRef('Plan', 'abcdefghi'), 'Plan ((abcdefghi))');
  assert.equal(appendRef('', 'abcdefghi'), '((abcdefghi))');
  assert.equal(appendRef('Plan ', 'abcdefghi'), 'Plan ((abcdefghi))');
  assert.equal(removeRef('Plan ((abcdefghi)) and ((zzzzzzzzz))', 'abcdefghi'), 'Plan and ((zzzzzzzzz))');
  assert.equal(removeRef('{{embed: ((a-b_cdefg))}}', 'a-b_cdefg'), '');
  assert.equal(removeRef('x {{[[embed]]: ((a-b_cdefg))}} y', 'a-b_cdefg'), 'x y');
  assert.equal(removeRef('Plan ((abcdefghi))', 'abcdefghi'), 'Plan');
  // 只动引用本身：代码缩进、换行、别名链接原样保留
  const code = '```js\nif (x)  {\n    y()\n}```\nnote ((abcdefghi))';
  assert.equal(removeRef(code, 'abcdefghi'), '```js\nif (x)  {\n    y()\n}```\nnote');
  assert.equal(removeRef('line1\n((abcdefghi)) tail', 'abcdefghi'), 'line1\ntail');
  assert.equal(removeRef('[see](((abcdefghi))) and ((abcdefghi))', 'abcdefghi'), '[see](((abcdefghi))) and');
  assert.deepEqual(extractRefs('[see](((abcdefghi))) ((zzzzzzzzz))'), ['zzzzzzzzz']);
  assert.deepEqual(extractRefs(removeRef(appendRef('t ((zzzzzzzzz))', 'abcdefghi'), 'abcdefghi')), ['zzzzzzzzz']);
});

test('ledger: groups older than Roam\'s 50-step history are dropped, never half-undone', async () => {
  const { UndoLedger } = await import('../src/history.js');
  const l = new UndoLedger();
  l.record(30); l.record(30);
  assert.deepEqual(l.takeUndo(), { steps: 30, tracked: true });
  assert.deepEqual(l.takeUndo(), { steps: 1, tracked: false });
  const m = new UndoLedger();
  for (let i = 0; i < 10; i++) m.record(5);
  assert.equal(m.undoStack.length, 10);
  m.record(1);
  assert.equal(m.undoStack.reduce((a, b) => a + b, 0) <= 50, true);
});
