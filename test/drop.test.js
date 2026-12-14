import test from 'node:test';
import assert from 'node:assert/strict';
import { layout } from '../src/layout.js';
import { indexTree } from '../src/model.js';
import { computeDrop, dropToTarget } from '../src/drop.js';

const n = (uid, children = [], open = true) => ({ uid, text: uid, isPage: false, open, children });
// A、B 在右侧，C、D 在左侧（固定 sides，避免依赖平衡算法）
const tree = n('R', [n('A', [n('A1'), n('A2'), n('A3')]), n('B'), n('C', [n('C1')], false), n('D')]);
const sidesIn = new Map([['A', 1], ['B', 1], ['C', -1], ['D', -1]]);
const { positions } = layout(tree, () => ({ w: 60, h: 20 }), sidesIn);
const index = indexTree(tree);
const P = (u) => positions.get(u);
const drop = (dragUid, mx, my) => computeDrop({ positions, index, rootUid: 'R', dragUid, mx, my });

test('drop: hovering the middle of a topic makes it the parent (append)', () => {
  const b = P('B');
  const d = drop('D', b.x + b.w / 2, b.y + b.h / 2);
  assert.equal(d.parentUid, 'B');
  assert.deepEqual(dropToTarget(d), { targetUid: 'B', where: 'child' });
});

test('drop: top / bottom edge of a topic inserts before / after it', () => {
  const a2 = P('A2');
  assert.deepEqual(dropToTarget(drop('B', a2.x + 10, a2.y + 2)), { targetUid: 'A2', where: 'before' });
  assert.deepEqual(dropToTarget(drop('B', a2.x + 10, a2.y + a2.h - 2)), { targetUid: 'A3', where: 'before' });
});

test('drop: empty space in the gap between two children inserts there', () => {
  const a1 = P('A1'), a2 = P('A2');
  const gapY = (a1.y + a1.h + a2.y) / 2;
  const d = drop('B', a1.x + 5, gapY); // 在子主题那一列、两个主题之间的空隙
  assert.equal(d.parentUid, 'A');
  assert.deepEqual(dropToTarget(d), { targetUid: 'A2', where: 'before' });
});

test('drop: empty space to the right of a leaf makes it the parent', () => {
  const b = P('B');
  const d = drop('A1', b.x + b.w + 40, b.y + b.h / 2);
  assert.equal(d.parentUid, 'B');
  assert.deepEqual(dropToTarget(d), { targetUid: 'B', where: 'child' });
  assert.ok(d.slot.x > b.x + b.w, 'placeholder sits right of the new parent');
});

test('drop: cannot drop a topic into its own subtree', () => {
  const a2 = P('A2');
  const d = drop('A', a2.x + a2.w / 2, a2.y + a2.h / 2);
  assert.ok(!d || !['A', 'A1', 'A2', 'A3'].includes(d.parentUid));
});

test('drop: left of the central topic targets the left side', () => {
  const r = P('R'), dd = P('D');
  const d = drop('B', dd.x + dd.w / 2, dd.y + dd.h + 30); // 左侧一级主题那一列的正下方
  assert.equal(d.parentUid, 'R');
  assert.equal(d.side, -1);
  assert.deepEqual(dropToTarget(d), { targetUid: 'D', where: 'after' });
  assert.ok(d.slot.x <= r.x);
});

test('drop: collapsed parent appends to the end', () => {
  const c = P('C');
  const d = drop('B', c.x + c.w / 2, c.y + c.h / 2);
  assert.equal(d.parentUid, 'C');
  assert.equal(d.collapsed, true);
  assert.deepEqual(dropToTarget(d), { targetUid: 'C', where: 'child' });
});

test('drop: far away from everything gives no target', () => {
  assert.equal(drop('B', 5000, 5000), null);
});
