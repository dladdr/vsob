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
