const assert = require('node:assert/strict');
const { test } = require('node:test');
const { merge } = require('../media/canvas-sync.js');

const card = (id, extra = {}) => ({ id, type: 'text', x: 0, y: 0, width: 100, height: 100, text: id, ...extra });

test('merge distinguishes deleting an empty object from leaving it unchanged', () => {
  const result = merge({ metadata: {} }, {}, { metadata: { changed: true } });
  assert.ok(result.conflicts.length, 'deletion versus modification requires a conflict');
});

test('independent card additions and edits preserve root, node and edge extension fields', () => {
  const base = { metadata: { owner: 'test' }, nodes: [card('a', { _fileText: 'original', _thirdParty: { nested: true } })], edges: [] };
  const local = structuredClone(base);
  local.nodes[0].text = 'local text';
  const remote = structuredClone(base);
  remote.metadata.changed = true;
  remote.nodes[0].color = '6';
  remote.nodes.push(card('b'));
  remote.edges.push({ id: 'edge', fromNode: 'a', toNode: 'b', _thirdParty: true });
  const result = merge(base, local, remote);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.data.metadata, { owner: 'test', changed: true });
  assert.deepEqual(result.data.nodes[0], { ...local.nodes[0], color: '6' });
  assert.deepEqual(result.data.nodes[1], remote.nodes[1]);
  assert.deepEqual(result.data.edges, remote.edges);
});

test('concurrent deletion and edit preserves the local draft and reports conflict', () => {
  const base = { nodes: [card('a')], edges: [] };
  for (const [local, remote] of [
    [{ nodes: [], edges: [] }, { nodes: [card('a', { text: 'changed' })], edges: [] }],
    [{ nodes: [card('a', { text: 'changed' })], edges: [] }, { nodes: [], edges: [] }],
  ]) {
    const result = merge(base, local, remote);
    assert.ok(result.conflicts.length);
    assert.deepEqual(result.data.nodes, local.nodes);
  }
});

test('one-sided draw-order changes survive unrelated edits', () => {
  const base = { nodes: [card('a'), card('b'), card('c')], edges: [] };
  const local = { nodes: [card('c'), card('b'), card('a')], edges: [] };
  const remote = structuredClone(base);
  remote.nodes[1].text = 'remote';
  const result = merge(base, local, remote);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.data.nodes.map(n => n.id), ['c', 'b', 'a']);
  assert.equal(result.data.nodes[1].text, 'remote');
});

test('conflicting draw-order changes are surfaced instead of silently discarded', () => {
  const base = { nodes: [card('a'), card('b'), card('c')], edges: [] };
  const local = { nodes: [card('b'), card('a'), card('c')], edges: [] };
  const remote = { nodes: [card('a'), card('c'), card('b')], edges: [] };
  assert.ok(merge(base, local, remote).conflicts.length);
});

test('local draw order survives a remote card addition', () => {
  const base = { nodes: [card('a'), card('b')], edges: [] };
  const local = { nodes: [card('b'), card('a')], edges: [] };
  const remote = { nodes: [card('a'), card('b'), card('c')], edges: [] };
  const result = merge(base, local, remote);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.data.nodes.filter(n => n.id !== 'c').map(n => n.id), ['b', 'a']);
  assert.ok(result.data.nodes.some(n => n.id === 'c'));
});

test('prototype-shaped extension keys remain ordinary own data', () => {
  const base = JSON.parse('{"__proto__":{"original":true},"constructor":"user-data","nodes":[],"edges":[]}');
  const local = structuredClone(base);
  local.extra = true;
  const remote = structuredClone(base);
  remote.__proto__.remote = true;
  const result = merge(base, local, remote);
  assert.deepEqual(result.conflicts, []);
  assert.ok(Object.hasOwn(result.data, '__proto__'));
  assert.deepEqual(result.data.__proto__, { original: true, remote: true });
  assert.equal(result.data.constructor, 'user-data');
  assert.equal({}.remote, undefined);
});


test('remote prepends and middle insertions preserve their draw order during unrelated local edits', () => {
  const base = { nodes: [card('a'), card('b')], edges: [] };
  const local = structuredClone(base); local.nodes[0].text = 'local';
  for (const ids of [['c', 'a', 'b'], ['a', 'c', 'b']]) {
    const remote = { nodes: ids.map(id => card(id)), edges: [] };
    const result = merge(base, local, remote);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.data.nodes.map(n => n.id), ids);
    assert.equal(result.data.nodes.find(n => n.id === 'a').text, 'local');
  }
});

test('simultaneous insertions keep each side ordering constraints and are symmetric', () => {
  const base = { nodes: [card('a'), card('b')], edges: [] };
  const local = { nodes: [card('x'), card('a'), card('b')], edges: [] };
  const remote = { nodes: [card('a'), card('y'), card('b')], edges: [] };
  for (const [left, right] of [[local, remote], [remote, local]]) {
    const result = merge(base, left, right);
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.data.nodes.map(n => n.id), ['x', 'a', 'y', 'b']);
  }
});

test('incompatible concurrent insert placement and existing-item reorder require review', () => {
  const base = { nodes: [card('a'), card('b')], edges: [] };
  const local = { nodes: [card('b'), card('a')], edges: [] };
  const remote = { nodes: [card('a'), card('c'), card('b')], edges: [] };
  assert.ok(merge(base, local, remote).conflicts.includes('$.nodes.order'));
});
