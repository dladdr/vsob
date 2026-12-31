const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const card = (id, text = id) => ({ id, type: 'text', text, x: 0, y: 0, width: 100, height: 100 });
const tick = () => new Promise(resolve => setImmediate(resolve));

async function harness(initial, options = {}) {
  let text = JSON.stringify(initial);
  let receive, change, dispose, willSave, didSave, flushDraft;
  const messages = [];
  const saveTimeouts = [];
  const commands = [];
  const watcherCallbacks = [];
  const uri = { fsPath: '/workspace/test.canvas', toString: () => 'file:///workspace/test.canvas' };
  const document = { uri, isDirty: true, save: options.saveDocument || (async () => true), version: 1, getText: () => text, get lineCount() { return text.split('\n').length; } };
  function external(data) {
    text = typeof data === 'string' ? data : JSON.stringify(data);
    document.version++;
    change({ document });
  }
  const vscode = {
    Uri: { file: p => ({ fsPath: p }), joinPath: (u, ...p) => ({ fsPath: path.join(u.fsPath, ...p) }) },
    commands: { executeCommand: async name => { commands.push(name); } },
    RelativePattern: class {},
    Range: class { constructor(...args) { this.args = args; } },
    WorkspaceEdit: class { replace(_uri, _range, content) { this.content = content; } },
    workspace: {
      workspaceFolders: [],
      createFileSystemWatcher: () => ({
        onDidChange: fn => watcherCallbacks.push(fn), onDidCreate() {}, onDidDelete() {}, dispose() {},
      }),
      getConfiguration: () => ({ get: (_name, fallback) => fallback }),
      onDidChangeTextDocument: callback => { change = callback; return { dispose() {} }; },
      onDidChangeConfiguration: () => ({ dispose() {} }),
      onWillSaveTextDocument: callback => { willSave = callback; return { dispose() {} }; },
      onDidSaveTextDocument: callback => { didSave = callback; return { dispose() {} }; },
      applyEdit: async edit => {
        if (options.applyFailure === 'throw') throw new Error('review failure');
        if (options.applyFailure === 'false') return false;
        text = edit.content;
        document.isDirty = true;
        document.version++;
        change({ document });
        return true;
      },
    },
  };
  const modules = new Map();
  function load(filename) {
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} };
    modules.set(filename, module);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, Buffer, console, setTimeout: (fn, delay) => {
        if (delay === 30000) saveTimeouts.push(fn);
        return setTimeout(fn, delay);
      }, clearTimeout,
      require(name) {
        if (name === 'vscode') return vscode;
        if (name === './webviewHtml') return { getWebviewHtml: () => '<html></html>' };
        if (name === './modelBuilder' && options.previewDependencies) return { buildModel: async () => ({ data: initial, sourceData: initial, ...options.previewDependencies }), canvasValidationError: () => undefined };
        if (name === './modelBuilder' && options.delayedModels) {
          const actual = load(path.join(root, 'out/modelBuilder.js'));
          return { ...actual, async buildModel(snapshot, webview) {
            const model = await actual.buildModel(snapshot, webview);
            if (snapshot.getText().includes('slow-model')) await options.delayedModels;
            return model;
          } };
        }
        if (name.startsWith('.')) return load(path.resolve(path.dirname(filename), name + (path.extname(name) ? '' : '.js')));
        return require(name);
      },
    }, { filename });
    return module.exports;
  }
  const { ObsidianCanvasEditorProvider } = load(path.join(root, 'out/editorProvider.js'));
  const provider = new ObsidianCanvasEditorProvider({ extensionUri: { fsPath: root } });
  await provider.resolveCustomTextEditor(document, {
    get active() { return options.active !== false; },
    webview: { onDidReceiveMessage: cb => { receive = cb; }, postMessage: async m => {
      messages.push(m);
      if (m.type === 'flushRequest') {
        if (flushDraft) await receive({ type: 'updateCanvas', data: flushDraft, requestId: 900, baseVersion: document.version });
        if (!options.holdFlush) await receive({ type: 'flushComplete', requestId: m.requestId });
      }
      return true;
    } },
    onDidDispose: cb => { dispose = cb; },
  }, {});
  async function until(predicate) {
    for (let i = 0; i < 100; i++) { if (predicate()) return; await tick(); }
    assert.fail('provider did not produce expected message');
  }
  async function ready() { await receive({ type: 'ready' }); await until(() => messages.some(m => m.type === 'render')); }
  async function send(data, requestId = 1, baseVersion = 1) {
    await receive({ type: 'updateCanvas', data, requestId, baseVersion });
    await until(() => messages.some(m => m.requestId === requestId));
    return messages.find(m => m.requestId === requestId);
  }
  async function participantSave(data) {
    flushDraft = data;
    const waits = [];
    willSave({ document, waitUntil: promise => waits.push(promise) });
    await Promise.all(waits);
    didSave(document);
  }
  return { saveTimeouts, change, startNativeSave: () => { const waits=[]; willSave({document,waitUntil:p=>waits.push(p)}); return Promise.all(waits); }, finishNativeSave: (dirty = false) => { document.isDirty=dirty; didSave(document); }, commands, provider, fileChanged: name => watcherCallbacks.forEach(fn => fn({fsPath:name,toString:()=>`file://${name}`})), document, messages, external, ready, send, receive, until, participantSave, dispose: () => dispose(), data: () => JSON.parse(text) };
}

test('geometry acknowledgements skip slow previews and retain a usable next revision', async () => {
  const original = { nodes: [card('a'), card('b')], edges: [{id:'ab',fromNode:'a',toNode:'b'}] };
  const h = await harness(original);
  await h.ready();
  const moved = { ...original, nodes: [card('b'), { ...card('a'), x: 100 }] };
  const first = await h.send(moved);
  assert.equal(first.geometryOnly, true);
  assert.equal(first.model, undefined);
  const resized = structuredClone(moved);
  resized.nodes[0].width = 175;
  const next = await h.send(resized, 2, first.version);
  assert.equal(next.geometryOnly, true);
  assert.deepEqual(h.data(), resized);
  const changed = structuredClone(resized);
  changed.nodes[0].text = '[[New reference]]';
  const preview = await h.send(changed, 3, next.version);
  assert.deepEqual(JSON.parse(JSON.stringify(preview.model.sourceData)), changed);
  assert.equal(preview.geometryOnly, undefined);
});

test('dirty-only and unrelated document events skip refreshes while preview dependencies still update', async () => {
  const h = await harness({ nodes: [card('a')], edges: [] }, { previewDependencies: {dependencies:['/workspace/note.md']} });
  await h.ready();
  const renders = () => h.messages.filter(m => m.type === 'render').length;
  const edit = fsPath => h.change({ document:{uri:{fsPath,toString:()=>fsPath}}, contentChanges:[{}] });
  h.change({document:h.document,contentChanges:[]});
  edit('/workspace/unrelated.md');
  await tick();
  assert.equal(renders(), 1);
  edit('/workspace/note.md');
  await h.until(() => renders() === 2);
});

test('a pending undo cannot operate on another editor after a focus switch', async () => {
  const options = { active: true };
  const h = await harness({ nodes: [card('a')], edges: [] }, options);
  await h.ready();
  await h.startNativeSave();
  const history = h.receive({ type: 'history', direction: 'undo', requestId: 99 });
  options.active = false;
  h.finishNativeSave();
  await history;
  assert.deepEqual(h.commands, []);
  assert.match(h.messages.find(m => m.requestId === 99).reason, /Focus/);
});

test('a native write of the preceding version cannot acknowledge an explicit save of a dirty canvas', async () => {
  let writes = 0;
  const h = await harness({ nodes: [card('a')], edges: [] }, {
    holdFlush: true,
    saveDocument: async () => { writes++; h.document.isDirty = false; return true; },
  });
  await h.ready();
  let flushed = false;
  const participant = h.startNativeSave().then(() => { flushed = true; });
  const data = { nodes: [{ ...card('a'), x: 123 }], edges: [] };
  await h.receive({ type: 'saveDocument', data, requestId: 99, baseVersion: 1 });
  await h.until(() => flushed);
  await participant;
  assert.deepEqual(h.data(), data);
  assert.equal(h.messages.some(m => m.requestId === 99), false);
  h.finishNativeSave(true);
  await h.until(() => h.messages.some(m => m.requestId === 99));
  assert.equal(writes, 1);
  assert.equal(h.messages.find(m => m.requestId === 99).type, 'saved');
  assert.equal(h.document.version, 2);
});

test('provider merges a stale-base independent edit and delivers immediate undo and redo', async () => {
  const base = { nodes: [card('a')], edges: [], metadata: 'keep' };
  const h = await harness(base);
  await h.ready();
  const remote = { ...base, nodes: [card('a'), card('remote')] };
  h.external(remote);
  const local = { ...base, nodes: [card('a', 'local text')] };
  const ack = await h.send(local);
  assert.equal(ack.type, 'saved');
  assert.equal(h.data().nodes.length, 2);
  assert.equal(h.data().nodes[0].text, 'local text');
  h.external(remote); // Undo immediately, without waiting out a cooldown.
  await h.until(() => h.messages.some(m => m.type === 'render' && m.version === h.document.version));
  assert.equal(h.messages.at(-1).model.sourceData.nodes[0].text, 'a');
  h.external({ ...remote, nodes: [card('a', 'local text'), card('remote')] });
  await h.until(() => h.messages.some(m => m.type === 'render' && m.version === h.document.version));
  assert.equal(h.messages.at(-1).model.sourceData.nodes[0].text, 'local text');
});

test('provider rejects same-field conflict and leaves the current document intact', async () => {
  const h = await harness({ nodes: [card('a')], edges: [] });
  await h.ready();
  h.external({ nodes: [card('a', 'remote')], edges: [] });
  const ack = await h.send({ nodes: [card('a', 'local')], edges: [] });
  assert.equal(ack.type, 'saveRejected');
  assert.equal(h.data().nodes[0].text, 'remote');
});

for (const applyFailure of ['false', 'throw']) {
  test(`provider reports applyEdit ${applyFailure} without a false success acknowledgement`, async () => {
    const h = await harness({ nodes: [card('a')], edges: [] }, { applyFailure });
    await h.ready();
    const ack = await h.send({ nodes: [card('a', 'changed')], edges: [] });
    assert.equal(ack.type, 'saveRejected');
    assert.equal(h.document.version, 1);
    assert.equal(h.data().nodes[0].text, 'a');
    assert.equal(h.messages.some(m => m.type === 'saved'), false);
  });
}

test('provider discards a slow obsolete model build', async () => {
  let resolve;
  const delayedModels = new Promise(r => { resolve = r; });
  const h = await harness({ nodes: [card('slow-model')], edges: [] }, { delayedModels });
  await h.receive({ type: 'ready' });
  h.external({ nodes: [card('new-model')], edges: [] });
  await h.until(() => h.messages.some(m => m.type === 'render' && m.version === 2));
  resolve();
  await tick();
  assert.equal(h.messages.filter(m => m.type === 'render').length, 1);
  assert.equal(h.messages.at(-1).version, 2);
});

test('provider does not save a merged graph containing a dangling edge', async () => {
  const base = { nodes: [card('a'), card('b')], edges: [] };
  const h = await harness(base);
  await h.ready();
  const remote = { ...base, edges: [{ id: 'edge', fromNode: 'a', toNode: 'b' }] };
  h.external(remote);
  const ack = await h.send({ nodes: [card('a')], edges: [] });
  assert.equal(ack.type, 'saveRejected');
  assert.deepEqual(h.data(), remote);
});

test('save participant waits for active draft flush and its workspace edit', async () => {
  const h = await harness({ nodes: [card('a')], edges: [] });
  await h.ready();
  const draft = { nodes: [card('a', 'latest active typing')], edges: [] };
  await h.participantSave(draft);
  assert.deepEqual(h.data(), draft, 'the data is applied before the save participant completes');
  assert.equal(h.messages.find(m => m.requestId === 900).type, 'saved');
});


test('provider refreshes transcluded media and vault query dependencies on disk changes', async () => {
  const h = await harness({ nodes: [card('a')], edges: [] }, {
    previewDependencies: { dependencies: ['/workspace/embedded.md', '/workspace/bg.png'], watchRoots: ['/vault'] },
  });
  await h.ready();
  for (const filename of ['/workspace/embedded.md', '/workspace/bg.png', '/vault/new-note.md']) {
    const before = h.messages.filter(m => m.type === 'render').length;
    h.fileChanged(filename);
    await h.until(() => h.messages.filter(m => m.type === 'render').length > before);
  }
  const before = h.messages.length;
  h.fileChanged('/vault-other/unrelated.md');
  await tick();
  assert.equal(h.messages.length, before, 'directory boundary prevents unrelated query refresh');
});

test('provider routes command palette actions to the focused canvas and forgets disposed panels', async () => {
  const h = await harness({ nodes: [], edges: [] });
  assert.equal(h.provider.activeResource(), h.document.uri);
  await h.provider.dispatchCommand('export');
  await h.provider.dispatchCommand('jumpToGroup');
  await h.provider.dispatchCommand('tools');
  assert.deepEqual(h.messages.filter(m => m.type === 'canvasCommand').map(m => m.command), ['export', 'jumpToGroup', 'tools']);
  h.dispose();
  assert.equal(h.provider.activeResource(), undefined);
});


test('history waits for an explicit disk save and the save acknowledgement follows persistence', async () => {
  let finish;
  const diskSave=new Promise(resolve=>{finish=resolve;});
  const h=await harness({nodes:[card('a')],edges:[]},{saveDocument:()=>diskSave});
  await h.ready();
  await h.receive({type:'saveDocument',requestId:50,baseVersion:1,data:{nodes:[card('a','moved')],edges:[]}});
  await tick();
  const history=h.receive({type:'history',direction:'undo',requestId:51});
  await tick();
  assert.equal(h.commands.length,0);
  assert.equal(h.messages.some(m=>m.type==='saved'),false);
  finish(true);await history;
  assert.deepEqual(h.commands,['undo']);
  assert.ok(h.messages.findIndex(m=>m.type==='saved') < h.messages.findIndex(m=>m.type==='historyApplied'));
});

test('an explicit save failure is rejected without acknowledging a successful save', async () => {
  const h=await harness({nodes:[card('a')],edges:[]},{saveDocument:async()=>false});
  await h.ready();
  await h.receive({type:'saveDocument',requestId:60,baseVersion:1,data:{nodes:[card('a','edited')],edges:[]}});
  await h.until(()=>h.saveTimeouts.length > 0);
  h.saveTimeouts[0](); // A genuine failure has no native completion, even after the deadline.
  await h.until(()=>h.messages.some(m=>m.requestId===60));
  assert.equal(h.messages.find(m=>m.requestId===60).type,'saveRejected');
});


test('a second Save on a clean canvas skips the redundant write and native save', async () => {
  let calls=0;
  const original={nodes:[card('a')],edges:[]};
  const h=await harness(original,{saveDocument:async()=>{calls++;return false;}});
  h.document.isDirty=false;
  await h.ready();
  await h.receive({type:'saveDocument',requestId:70,baseVersion:1,data:original});
  await h.until(()=>h.messages.some(m=>m.requestId===70));
  assert.equal(h.messages.find(m=>m.requestId===70).type,'saved');
  assert.equal(h.document.version,1,'save-only operation does not reformat or add an undo step');
  assert.equal(calls,0);
});

test('a native save completing concurrently is successful when the buffer is now clean', async () => {
  let h;
  h=await harness({nodes:[card('a')],edges:[]},{saveDocument:async()=>{h.document.isDirty=false;return false;}});
  await h.ready();
  await h.receive({type:'saveDocument',requestId:71,baseVersion:1,data:{nodes:[card('a','changed')],edges:[]}});
  await h.until(()=>h.messages.some(m=>m.requestId===71));
  assert.equal(h.messages.find(m=>m.requestId===71).type,'saved');
});


test('save RPC false followed by delayed native completion acknowledges success only after did-save', async () => {
  let h,called=false;
  h=await harness({nodes:[card('a')],edges:[]},{saveDocument:async()=>{
    called=true;
    await h.startNativeSave();
    return false; // The native shortcut is still completing its write.
  }});
  await h.ready();
  await h.receive({type:'saveDocument',requestId:80,baseVersion:1,data:{nodes:[card('a','renamed')],edges:[]}});
  await h.until(()=>called);
  await tick();
  assert.equal(h.document.isDirty,true);
  assert.equal(h.messages.some(m=>m.requestId===80),false,'do not reject the active save before its completion event');
  h.finishNativeSave();
  await h.until(()=>h.messages.some(m=>m.requestId===80));
  assert.equal(h.messages.find(m=>m.requestId===80).type,'saved');
});


test('native will-save can arrive after the save RPC has already returned false', async () => {
  let h, called = false;
  h = await harness({nodes:[card('a')],edges:[]}, {saveDocument: async () => {
    called = true;
    return false;
  }});
  await h.ready();
  await h.receive({type:'saveDocument',requestId:81,baseVersion:1,data:{nodes:[card('a','late native save')],edges:[]}});
  await h.until(() => called);
  await tick();
  assert.equal(h.messages.some(m => m.requestId === 81), false);
  await h.startNativeSave();
  assert.equal(h.messages.some(m => m.requestId === 81), false);
  h.finishNativeSave();
  await h.until(() => h.messages.some(m => m.requestId === 81));
  assert.equal(h.messages.find(m => m.requestId === 81).type, 'saved');
});
