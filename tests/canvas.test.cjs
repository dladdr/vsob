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
      return require(name.startsWith('.') ? path.resolve(root, 'out', name) : name);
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
    nodes: [{ id: 'file', type: 'file', file: 'empty.canvas', x: 0, y: 0, width: 100, height: 100 }],
  }));
  assert.equal(model.data.nodes[0]._canvasError, undefined);
  assert.equal(JSON.stringify(model.data.nodes[0]._canvasData), '{}');
});

const node = { id: 'a', type: 'text', text: 'Hello', x: 0, y: 0, width: 100, height: 100 };

test('non-canvas JSON and malformed graph entries return error models instead of throwing', async () => {
  const buildModel = loadModelBuilder();
  const cases = [
    null, [], 'text', 42, true,
    { nodes: {} }, { edges: {} }, { nodes: [null] }, { edges: [null] },
    { nodes: [{ ...node, width: '100' }] },
    { nodes: [{ ...node, height: 0 }] },
    { nodes: [{ ...node, type: 'unsupported' }] },
    { nodes: [{ ...node, text: {} }] },
    { nodes: [node, node] },
    { nodes: [node], edges: [{ id: 'edge', fromNode: 'a', toNode: 'missing' }] },
    { nodes: [node], edges: [{ id: 'edge', fromNode: 'a', toNode: 'a', toEnd: 'invalid' }] },
  ];
  for (const value of cases) {
    const model = await buildModel(JSON.stringify(value));
    assert.match(model.error, /Canvas/);
    assert.equal(model.data, undefined, JSON.stringify(value));
    assert.equal(model.sourceData, undefined);
  }
});

test('valid extension properties are retained separately from preview enrichment', async () => {
  const data = {
    _plugin: { version: 1 },
    nodes: [{ ...node, type: 'file', file: 'example.md', subpath: '#Heading', _fileText: 'third-party value', custom: { enabled: true } }],
    edges: [{ id: 'self', fromNode: 'a', toNode: 'a', custom: ['value'] }],
  };
  const preview = '# Heading\nactual preview';
  const model = await loadModelBuilder(preview)(JSON.stringify(data));
  assert.equal(model.error, undefined);
  assert.equal(model.data.nodes[0]._fileText, preview);
  assert.deepEqual(JSON.parse(JSON.stringify(model.sourceData)), data);
  assert.notEqual(model.sourceData.nodes[0], model.data.nodes[0]);
});

test('invalid nested canvases report a preview error without invalidating the parent', async () => {
  const model = await loadModelBuilder('null')(JSON.stringify({
    nodes: [{ ...node, type: 'file', file: 'invalid.canvas' }],
  }));
  assert.equal(model.error, undefined);
  assert.equal(model.data.nodes[0]._canvasError, 'Invalid canvas');
  assert.equal(model.data.nodes[0]._canvasData, undefined);
});

function loadUtils(existingPaths = [], matches = [], configuration = () => "") {
  const exports = {};
  const searches = [];
  vm.runInNewContext(fs.readFileSync(path.join(root, 'out/utils.js'), 'utf8'), {
    exports,
    require(name) {
      if (name === 'fs') return { existsSync: candidate => existingPaths.includes(candidate) };
      if (name === 'vscode') return {
        Uri: { file: fsPath => ({ fsPath }) },
        workspace: { getConfiguration: (section, resource) => ({ get: () => configuration(section, resource) }), findFiles: async (...args) => { searches.push(args); return matches.map(fsPath => ({ fsPath })); } },
      };
      return require(name);
    },
  });
  return { ...exports, searches };
}

const folder = fsPath => ({ uri: { fsPath } });

test('canvas file paths prefer their containing vault root over local duplicates and other roots', async () => {
  const utils = loadUtils(['/vault/note.md', '/vault/canvases/note.md', '/other/note.md']);
  const result = await utils.resolveFileUri('/vault/canvases', 'note.md', [folder('/other'), folder('/vault')]);
  assert.equal(result.uri.fsPath, '/vault/note.md');
  assert.equal(utils.searches.length, 0);
});

test('legacy relative paths still resolve while ambiguous basename fallbacks stay unresolved', async () => {
  const local = loadUtils(['/vault/canvases/note.md']);
  assert.equal((await local.resolveFileUri('/vault/canvases', 'note.md', [folder('/vault')])).uri.fsPath, '/vault/canvases/note.md');
  const ambiguous = loadUtils([], ['/vault/one/note.md', '/vault/two/note.md']);
  assert.equal((await ambiguous.resolveFileUri('/vault', 'note.md', [folder('/vault')])).uri, null);
  assert.equal(ambiguous.searches[0][2], 2);
  const unique = loadUtils([], ['/vault/notes/note.md']);
  assert.equal((await unique.resolveFileUri('/vault', 'note.md', [folder('/vault')])).uri.fsPath, '/vault/notes/note.md');
});

test('AVIF files are treated as images with the correct MIME type', () => {
  const utils = loadUtils();
  assert.equal(utils.isImageFile('photo.AVIF'), true);
  assert.equal(utils.getImageMime('photo.avif'), 'image/avif');
});


test('folder-scoped vault roots resolve relative to the containing workspace in a multi-root workspace', async () => {
  const requests = [];
  const utils = loadUtils(['/first/notes/note.md', '/second/notes/note.md'], [], (section, resource) => {
    requests.push([section, resource.fsPath]);
    return resource.fsPath.startsWith('/second/') ? 'notes' : '';
  });
  const result = await utils.resolveFileUri('/second/canvases', 'note.md', [folder('/first'), folder('/second')]);
  assert.equal(result.uri.fsPath, '/second/notes/note.md');
  assert.deepEqual(requests, [['obsidianCanvas', '/second/canvases']]);
});

test('relative configured vault roots use the most specific containing workspace', async () => {
  const utils = loadUtils(['/parent/notes/note.md', '/parent/project/notes/note.md'], [], () => 'notes');
  const result = await utils.resolveFileUri('/parent/project/canvases', 'note.md', [folder('/parent'), folder('/parent/project')]);
  assert.equal(result.uri.fsPath, '/parent/project/notes/note.md');
});


test('explicit vault roots never fall through to same-name files in another vault', async () => {
  const utils = loadUtils(['/second/note.md', '/first/note.md'], ['/first/note.md'], () => '/configured');
  const result = await utils.resolveFileUri('/second/canvases', 'note.md', [folder('/first'), folder('/second')]);
  assert.equal(result.uri, null);
  assert.deepEqual(Array.from(result.tried), ['/configured/note.md']);
  assert.equal(utils.searches.length, 0);
});

test('nested external-vault links retain the originating canvas configuration scope', async () => {
  const utils = loadUtils(['/external/Other.md', '/workspace/Other.md'], [], (section, resource) => resource.fsPath === '/workspace/board.canvas' ? '/external' : '');
  const result = await utils.resolveFileUri('/external/notes', 'Other.md', [folder('/workspace')], { fsPath: '/workspace/board.canvas' });
  assert.equal(result.uri.fsPath, '/external/Other.md');
});
