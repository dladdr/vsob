const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');

function loadModelBuilder(previewText = '') {
  const exports = {};
  vm.runInNewContext(fs.readFileSync(path.join(root, 'out/modelBuilder.js'), 'utf8'), {
    exports,
    require(name) {
      if (name === 'vscode') return { workspace: { workspaceFolders: [] } };
      if (name === './utils') return {
        resolveFileUri: async () => ({ uri: { fsPath: '/workspace/empty.canvas' } }),
        isImageFile: () => false,
        readTextFile: async () => previewText,
      };
      return require(name);
    },
  });
  return text => exports.buildModel({
    getText: () => text,
    uri: { fsPath: '/workspace/test.canvas' },
  });
}

test('blank canvases open without an error; malformed JSON still reports an error', async () => {
  const buildModel = loadModelBuilder();
  for (const text of ['', ' \t\r\n', '\uFEFF\n', '{}']) {
    const model = await buildModel(text);
    assert.equal(model.error, undefined);
    assert.equal(JSON.stringify(model.data), '{}');
  }
  assert.equal((await buildModel('{')).error, 'Invalid JSON');
});

test('blank embedded canvas files have an empty preview', async () => {
  const buildModel = loadModelBuilder(' \n');
  const model = await buildModel(JSON.stringify({
    nodes: [{ id: 'file', type: 'file', file: 'empty.canvas' }],
  }));
  assert.equal(model.data.nodes[0]._canvasError, undefined);
  assert.equal(JSON.stringify(model.data.nodes[0]._canvasData), '{}');
});

// Exercise the real webview script through its message and wheel handlers.
// Only the DOM and VS Code bridge are stubbed; no renderer logic is replaced.
function webview(initialState) {
  function element() {
    return {
      style: {}, dataset: {}, children: [], listeners: {},
      set innerHTML(value) { this.children = []; },
      classList: { add() {}, remove() {} },
      appendChild(child) { this.children.push(child); },
      setAttribute() {},
      addEventListener(name, fn) { this.listeners[name] = fn; },
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    };
  }
  const elements = Object.fromEntries(
    ['status', 'nodes', 'groups', 'edges', 'viewport', 'stage', 'snap-guides'].map(id => [id, element()]),
  );
  const listeners = {};
  let state = initialState;
  const source = fs.readFileSync(path.join(root, 'media/main.js'), 'utf8').replace(/\}\)\(\);\s*$/, `
    window.beginTestDrag = function(id) {
      var n = findNode(id);
      dragState = { startMX: 0, startMY: 0, nodeStarts: new Map([[id, { x: n.x, y: n.y }]]), moved: false };
      mode = 'dragging';
    };
  })();`);
  const window = {
    CanvasSnapping: require('../media/snapping'),
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  vm.runInNewContext(source, {
    acquireVsCodeApi: () => ({
      getState: () => state,
      setState: value => { state = JSON.parse(JSON.stringify(value)); },
      postMessage() {},
    }),
    document: {
      getElementById: id => elements[id],
      createElement: element,
      createElementNS: element,
      addEventListener() {},
    },
    window,
    setTimeout() {}, clearTimeout() {},
  });
  return {
    render(data) { listeners.message({ data: { type: 'render', model: { data } } }); },
    wheel(event) { elements.viewport.listeners.wheel({ preventDefault() {}, ...event }); },
    transform: () => elements.stage.style.transform,
    state: () => state,
    status: () => elements.status.textContent,
    drag(id, x, y) {
      window.beginTestDrag(id);
      listeners.mousemove({ clientX: x, clientY: y });
    },
    release() { listeners.mouseup({}); },
    guides: () => elements['snap-guides'].children,
    toggle(enabled) { listeners.message({ data: { type: 'snappingChanged', enabled } }); },
  };
}

function canvasAt(x, y) {
  return { nodes: [{ id: 'group', type: 'group', x, y, width: 200, height: 100 }], edges: [] };
}

test('refreshes preserve pan and zoom even when node bounds change', () => {
  const view = webview();
  view.render(canvasAt(100, 200));
  const initial = view.transform();
  view.wheel({ deltaX: 130, deltaY: -70 });
  view.wheel({ ctrlKey: true, deltaY: -25, clientX: 300, clientY: 200 });
  const moved = view.transform();
  assert.notEqual(moved, initial);
  for (const data of [canvasAt(100, 200), canvasAt(-900, -700), {}, canvasAt(500, 600)]) {
    view.render(data);
    assert.equal(view.transform(), moved);
  }
});

test('recreated webviews restore their viewport from VS Code state', () => {
  const view = webview();
  view.render(canvasAt(100, 200));
  view.wheel({ deltaX: 80, deltaY: 120 });
  view.wheel({ metaKey: true, deltaY: 30, clientX: 400, clientY: 300 });
  const restored = webview(view.state());
  restored.render(canvasAt(-500, -600));
  assert.equal(restored.transform(), view.transform());
});

test('an empty canvas remains usable and malformed saved viewport state is ignored', () => {
  const view = webview({ viewport: { scale: 'invalid' } });
  view.render({});
  assert.equal(view.status(), 'Double-click to create a node');
  assert.ok(!view.transform().includes('NaN'));
  assert.equal(view.state().viewport.scale, 1);
});

test('guides are visible only during dragging and clear on release or disabling snapping', () => {
  const view = webview();
  const data = { nodes: [
    { id: 'moving', type: 'group', x: 0, y: 0, width: 100, height: 100 },
    { id: 'target', type: 'group', x: 300, y: 400, width: 100, height: 100 },
  ] };
  view.render(data);
  assert.equal(view.guides().length, 0);
  view.drag('moving', 297, 396);
  assert.ok(view.guides().length > 0);
  assert.equal(data.nodes[0].x, 300);
  assert.equal(data.nodes[0].y, 400);
  view.release();
  assert.equal(view.guides().length, 0);
  view.drag('moving', 4, 4);
  assert.ok(view.guides().length > 0);
  view.toggle(false);
  assert.equal(view.guides().length, 0);
  view.release();
  view.drag('moving', 4, 4);
  assert.equal(view.guides().length, 0);
  assert.equal(data.nodes[0].x, 304);
  view.release();
});
