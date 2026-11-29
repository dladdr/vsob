const assert = require('node:assert/strict');
const { test } = require('node:test');
const { snapMovement } = require('../media/snapping');

const node = (id, x, y, width = 100, height = 100) => ({ id, x, y, width, height });
const starts = (...nodes) => new Map(nodes.map(n => [n.id, { x: n.x, y: n.y }]));

test('snaps both axes and marks both opposite edges and the centers', () => {
  const moving = node('moving', 295, 296), target = node('target', 300, 300);
  const result = snapMovement([moving, target], starts(moving), 0, 0, 1);
  assert.equal(result.dx, 5);
  assert.equal(result.dy, 4);
  for (const axis of ['x', 'y']) {
    assert.equal(result.guides.filter(g => g.axis === axis && g.kind === 'edge').length, 2);
    assert.equal(result.guides.filter(g => g.axis === axis && g.kind === 'center').length, 1);
  }
});

test('edge guides include corners of every aligned object', () => {
  const moving = node('moving', 0, 295);
  const result = snapMovement([
    moving, node('one', 200, 300), node('two', 400, 300),
  ], starts(moving), 0, 0, 1);
  assert.equal(result.dy, 5);
  for (const y of [300, 400]) {
    const guide = result.guides.find(g => g.axis === 'y' && g.kind === 'edge' && g.coordinate === y);
    assert.deepEqual(guide.points.map(p => p.x).sort((a, b) => a - b), [0, 100, 200, 300, 400, 500]);
  }
  const centers = result.guides.find(g => g.axis === 'y' && g.kind === 'center');
  assert.deepEqual(centers.points, [{ x: 50, y: 350 }, { x: 250, y: 350 }, { x: 450, y: 350 }]);
});

test('opposing edges can align without requiring equal item sizes', () => {
  const moving = node('moving', 95, 200, 100, 80), target = node('target', 200, 500, 150, 90);
  const result = snapMovement([moving, target], starts(moving), 0, 0, 1);
  assert.equal(result.dx, 5);
  const guide = result.guides.find(g => g.axis === 'x' && g.coordinate === 200);
  assert.deepEqual(guide.points, [
    { x: 200, y: 200 }, { x: 200, y: 280 }, { x: 200, y: 500 }, { x: 200, y: 590 },
  ]);
});

test('snap tolerance stays eight screen pixels at different zoom levels', () => {
  const moving = node('moving', 0, 0), target = node('target', 1000, 1000);
  assert.equal(snapMovement([moving, target], starts(moving), 993, 0, 1).dx, 1000);
  const far = snapMovement([moving, target], starts(moving), 993, 0, 2);
  assert.equal(far.dx, 993);
  assert.equal(far.guides.length, 0);
  assert.equal(snapMovement([moving, target], starts(moving), 986, 0, 0.5).dx, 1000);
});

test('multi-item drags preserve spacing and never snap to themselves', () => {
  const one = node('one', 0, 0), two = node('two', 300, 400);
  const noTargets = snapMovement([one, two], starts(one, two), 17, 23, 1);
  assert.equal(noTargets.dx, 17);
  assert.equal(noTargets.dy, 23);
  assert.deepEqual(noTargets.guides, []);
  const target = node('target', 700, 900);
  const result = snapMovement([one, two, target], starts(one, two), 397, 497, 1);
  assert.equal(result.dx, 400);
  assert.equal(result.dy, 500);
  assert.equal((two.x + result.dx) - (one.x + result.dx), 300);
});

test('chooses the closest matching alignment', () => {
  const moving = node('moving', 0, 0);
  const result = snapMovement([moving, node('near', 3, 500), node('far', 7, 800)], starts(moving), 0, 0, 1);
  assert.equal(result.dx, 3);
  assert.ok(result.guides.every(g => g.points.every(p => p.y < 800)));
});

test('resize snapping adjusts only active edges and includes all matching target guides', () => {
  const { snapResize } = require('../media/snapping.js');
  const nodes = [node('moving', 0, 0, 100, 100), node('one', 300, 300, 100, 100), node('two', 300, 600, 100, 100)];
  const result = snapResize(nodes, new Set(['moving']), { x: 0, y: 0, width: 297, height: 296 }, 'se', 1);
  assert.deepEqual(result.rect, { x: 0, y: 0, width: 300, height: 300 });
  assert.equal(result.guides.length, 2);
  assert.ok(result.guides.find(g => g.axis === 'x').points.some(p => p.y === 700));
  assert.deepEqual(snapResize(nodes, new Set(['moving']), { x: 0, y: 0, width: 290, height: 290 }, 'se', 2).rect, { x: 0, y: 0, width: 290, height: 290 });
});
