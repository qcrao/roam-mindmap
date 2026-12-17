import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, assignSides } from '../src/layout.js';
import { normalize, indexTree, planDrop, planShift, isDescendant } from '../src/model.js';

const n = (uid, children = [], open = true) => ({ uid, text: uid, isPage: false, open, children });
const tree = n('R', [n('A', [n('A1'), n('A2', [n('A21')])]), n('B'), n('C', [n('C1')], false), n('D')]);
const size = () => ({ w: 60, h: 20 });

test('normalize sorts children by order and maps page/open', () => {
  const t = normalize({ ':block/uid': 'p', ':node/title': 'Page', ':block/children': [
    { ':block/uid': 'b', ':block/string': 'B', ':block/order': 1, ':block/open': false },
    { ':block/uid': 'a', ':block/string': 'A', ':block/order': 0 },
  ] });
  assert.equal(t.isPage, true);
  assert.equal(t.text, 'Page');
  assert.deepEqual(t.children.map((c) => c.uid), ['a', 'b']);
  assert.equal(t.children[1].open, false);
});

test('layout: root centred, branches balanced left/right, children outward', () => {
  const { positions, sides } = layout(tree, size, new Map());
  const R = positions.get('R');
  assert.equal(R.x + R.w / 2, 0);
  assert.ok([...sides.values()].includes(1) && [...sides.values()].includes(-1));
  for (const [uid, p] of positions) {
    if (!p.parentUid) continue;
    const pp = positions.get(p.parentUid);
    if (p.side > 0) assert.ok(p.x > pp.x + pp.w, `${uid} should be right of parent`);
    else assert.ok(p.x + p.w < pp.x, `${uid} should be left of parent`);
  }
  assert.ok(!positions.has('C1'), 'collapsed children are hidden');
});

test('layout: a collapsed root shows only itself', () => {
  const { positions } = layout({ ...tree, open: false }, size, new Map());
  assert.deepEqual([...positions.keys()], ['R']);
  assert.equal(positions.get('R').x + positions.get('R').w / 2, 0);
});

test('layout: siblings do not overlap vertically', () => {
  const { positions } = layout(tree, size, new Map());
  const rows = [...positions.values()].filter((p) => p.depth > 0);
  for (const a of rows) for (const b of rows) {
    if (a === b || a.side !== b.side || a.depth !== b.depth) continue;
    assert.ok(a.y + a.h <= b.y || b.y + b.h <= a.y, 'overlap');
  }
});

test('assignSides keeps known sides and puts new ones on lighter side', () => {
  const prev = new Map([['A', 1], ['B', 1], ['C', -1]]);
  const s = assignSides(tree, () => 20, prev);
  assert.equal(s.get('A'), 1);
  assert.equal(s.get('D'), -1);
});

test('planDrop: illegal and no-op drops return null', () => {
  const idx = indexTree(tree);
  assert.equal(planDrop(idx, 'A', 'A21', 'child'), null, 'into own descendant');
  assert.equal(planDrop(idx, 'A', 'A', 'child'), null);
  assert.equal(planDrop(idx, 'A1', 'A', 'child'), null, 'already child');
  assert.equal(planDrop(idx, 'A', 'B', 'before'), null, 'same position');
  assert.ok(isDescendant(idx, 'A', 'A21'));
});

test('planDrop: reorder within parent, move across parents', () => {
  const idx = indexTree(tree);
  assert.deepEqual(planDrop(idx, 'A', 'D', 'after'), { kind: 'reorder', parentUid: 'R', uids: ['B', 'C', 'D', 'A'] });
  assert.deepEqual(planDrop(idx, 'A21', 'B', 'before'), { kind: 'move', parentUid: 'R', order: 1 });
  assert.deepEqual(planDrop(idx, 'B', 'A2', 'child'), { kind: 'move', parentUid: 'A2', order: 'last' });
});

test('planShift moves within siblings and stops at edges', () => {
  const idx = indexTree(tree);
  assert.deepEqual(planShift(idx, 'B', -1), { parentUid: 'R', uids: ['B', 'A', 'C', 'D'] });
  assert.equal(planShift(idx, 'A', -1), null);
  assert.equal(planShift(idx, 'R', 1), null);
});
