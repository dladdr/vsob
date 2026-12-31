const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

async function eventually(check) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for the custom canvas editor');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

exports.run = async function() {
  const manifest = require('../../package.json');
  const extension = vscode.extensions.getExtension(`${manifest.publisher}.${manifest.name}`);
  assert.ok(extension, 'extension is installed in the isolated VS Code instance');
  await extension.activate();
  assert.ok((await vscode.commands.getCommands()).includes('obsidianCanvas.toggleSnapping'));
  console.log('PASS: extension activates and registers its toggle command');

  // WorkspaceConfiguration objects are snapshots; fetch a fresh one after changes.
  const config = () => vscode.workspace.getConfiguration('obsidianCanvas');
  assert.equal(config().get('snapping'), true);
  await vscode.commands.executeCommand('obsidianCanvas.toggleSnapping');
  await eventually(() => config().get('snapping') === false);
  assert.equal(config().inspect('snapping').globalValue, false);
  await vscode.commands.executeCommand('obsidianCanvas.toggleSnapping');
  await eventually(() => config().get('snapping') === true);
  console.log('PASS: toggle command changes and persists the actual VS Code setting');

  await config().update('snapping', true, vscode.ConfigurationTarget.Workspace);
  await vscode.commands.executeCommand('obsidianCanvas.toggleSnapping');
  await eventually(() => config().get('snapping') === false);
  assert.equal(config().inspect('snapping').workspaceValue, false);
  await config().update('snapping', undefined, vscode.ConfigurationTarget.Workspace);
  console.log('PASS: a workspace override does not prevent toggling');

  const filename = path.join(process.env.VSOB_TEST_WORKSPACE, 'blank.canvas');
  await fs.writeFile(filename, '');
  const uri = vscode.Uri.file(filename);
  await vscode.commands.executeCommand('vscode.openWith', uri, 'obsidian.canvas', { preview: false });
  await eventually(() => vscode.window.tabGroups.all.some(group => group.tabs.some(tab =>
    tab.input instanceof vscode.TabInputCustom && tab.input.uri.toString() === uri.toString() && tab.input.viewType === 'obsidian.canvas',
  )));
  console.log('PASS: an empty .canvas opens using the registered custom editor');

  for (const key of ['snapping', 'grid', 'readOnly', 'showLabels']) {
    const scoped = () => vscode.workspace.getConfiguration('obsidianCanvas', uri);
    await scoped().update(key, false, vscode.ConfigurationTarget.WorkspaceFolder);
    await vscode.commands.executeCommand('obsidianCanvas.toggle' + ({snapping:'Snapping',grid:'Grid',readOnly:'ReadOnly',showLabels:'Labels'})[key]);
    await eventually(() => scoped().get(key) === true);
    assert.equal(scoped().inspect(key).workspaceFolderValue, true);
    await scoped().update(key, undefined, vscode.ConfigurationTarget.WorkspaceFolder);
  }
  const commands = await vscode.commands.getCommands();
  assert.ok(commands.includes('obsidianCanvas.openTools'));
  assert.ok(commands.includes('obsidianCanvas.exportPNG'));
  assert.ok(commands.includes('obsidianCanvas.jumpToGroup'));
  console.log('PASS: focused canvas toggles respect folder overrides and expose export/group commands');


  const document = await vscode.workspace.openTextDocument(uri);
  const data = { nodes: [{ id: 'saved', type: 'text', text: 'Saved through VS Code', x: 10, y: 20, width: 100, height: 100 }], edges: [] };
  const edit = new vscode.WorkspaceEdit();
  edit.insert(uri, new vscode.Position(0, 0), JSON.stringify(data));
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  assert.equal(document.isDirty, true);
  assert.equal(await document.save(), true);
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), data);
  await vscode.commands.executeCommand('undo');
  await eventually(() => document.getText() === '');
  assert.equal(document.getText(), '');
  await vscode.commands.executeCommand('redo');
  assert.deepEqual(JSON.parse(document.getText()), data);
  await document.save();
  console.log('PASS: custom editor document edits, saves, undo and redo use the real workspace');

  // Exercise the production receive handler with a real VS Code document and
  // WorkspaceEdit implementation. Only the webview transport is captured.
  const { ObsidianCanvasEditorProvider } = require('../../out/editorProvider.js');
  const messages = [];
  let receive, disposeProvider, duplicateSaveOnFlush = false;
  await new ObsidianCanvasEditorProvider(extension).resolveCustomTextEditor(document, {
    webview: {
      options: {},
      asWebviewUri: resource => resource,
      onDidReceiveMessage: callback => { receive = callback; return new vscode.Disposable(() => {}); },
      postMessage: async message => {
        messages.push(message);
        if (message.type === 'flushRequest') {
          if (duplicateSaveOnFlush) {
            duplicateSaveOnFlush = false;
            await receive({type:'saveDocument',requestId:700,baseVersion:document.version,data:JSON.parse(document.getText())});
          }
          await receive({ type: 'flushComplete', requestId: message.requestId });
        }
        return true;
      },
    },
    onDidDispose: callback => { disposeProvider = callback; return new vscode.Disposable(() => {}); },
  }, new vscode.CancellationTokenSource().token);
  await receive({ type: 'ready' });
  await eventually(() => messages.some(m => m.type === 'render'));
  const baseVersion = document.version;
  const local = structuredClone(data);
  local.nodes[0].text = 'Edited through the production webview handler';
  local.metadata = { retained: true };
  local.nodes[0]._thirdParty = 'retained';
  await receive({ type: 'updateCanvas', data: local, baseVersion, requestId: 101 });
  await eventually(() => messages.some(m => m.requestId === 101));
  assert.equal(messages.find(m => m.requestId === 101).type, 'saved');
  assert.deepEqual(JSON.parse(document.getText()), local);
  await document.save();
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), local);
  await vscode.commands.executeCommand('undo');
  await eventually(() => messages.some(m => m.type === 'render' && m.version === document.version));
  assert.deepEqual(JSON.parse(document.getText()), data);
  assert.deepEqual(messages.filter(m => m.type === 'render').at(-1).model.sourceData, data);
  await vscode.commands.executeCommand('redo');
  await eventually(() => messages.some(m => m.type === 'render' && m.version === document.version));
  assert.deepEqual(JSON.parse(document.getText()), local);
  await document.save();
  // Moving, explicitly saving and undoing must use the same document history.
  // Each response is sent only after the authoritative post-history model exists.
  const beforeMoves = structuredClone(local);
  for (const [index, x] of [110, 230].entries()) {
    const moved = structuredClone(beforeMoves); moved.nodes[0].x = x;
    const requestId = 200 + index;
    await receive({ type: 'updateCanvas', data: moved, baseVersion: document.version, requestId });
    await eventually(() => messages.some(m => m.type === 'saved' && m.requestId === requestId));
    await receive({ type: 'saveDocument', data: moved, baseVersion: document.version, requestId: requestId + 20 });
    await eventually(() => messages.some(m => m.type === 'saved' && m.requestId === requestId + 20));
    assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).nodes[0].x, x);
    const cleanVersion = document.version;
    assert.equal(document.isDirty, false);
    await receive({ type:'saveDocument', data:moved, baseVersion:document.version, requestId:requestId+40 });
    await eventually(() => messages.some(m => m.requestId === requestId + 40));
    assert.equal(messages.find(m => m.requestId === requestId + 40).type, 'saved', 'saving an already clean canvas succeeds');
    assert.equal(document.version, cleanVersion, 'a second save does not add a document edit');
  }
  for (const [index, x] of [110, beforeMoves.nodes[0].x].entries()) {
    const requestId = 300 + index;
    await receive({ type: 'history', direction: 'undo', requestId });
    const ack = messages.find(m => m.type === 'historyApplied' && m.requestId === requestId);
    assert.ok(ack, 'undo acknowledges its post-history model');
    assert.equal(ack.model.sourceData.nodes[0].x, x);
    assert.equal(JSON.parse(document.getText()).nodes[0].x, x);
    assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).nodes[0].x, 230, 'undo changes the buffer, not the already saved file');
  }
  await receive({ type:'history', direction:'redo', requestId:400 });
  assert.equal(messages.find(m => m.type === 'historyApplied' && m.requestId === 400).model.sourceData.nodes[0].x, 110);
  console.log('PASS: move/save/undo/redo restores each geometry through the production history protocol');
  await document.save();
  const doubleSaved = JSON.parse(document.getText()); doubleSaved.nodes[0].x = 245;
  await receive({type:'updateCanvas',requestId:699,baseVersion:document.version,data:doubleSaved});
  await eventually(() => messages.some(m => m.requestId === 699));
  duplicateSaveOnFlush = true;
  await document.save();
  await eventually(() => messages.some(m => m.requestId === 700));
  assert.equal(messages.find(m => m.requestId === 700).type,'saved','native save plus webview save must not reject an already successful write');
  console.log('PASS: overlapping native/webview save completes once without a false conflict');
  const connected = {
    nodes: [
      { id: 'group', type: 'group', label: 'Group', x: 0, y: 0, width: 400, height: 300 },
      { ...doubleSaved.nodes[0], text: '[[Rich note]]', x: 40, y: 40 },
      { id: 'link', type: 'link', url: 'https://example.org', x: 480, y: 0, width: 200, height: 100 },
    ],
    edges: [{ id: 'edge', fromNode: 'saved', toNode: 'link' }],
  };
  async function apply(type, data, requestId) {
    await receive({ type, data, requestId, baseVersion: document.version });
    await eventually(() => messages.some(m => m.type === 'saved' && m.requestId === requestId));
    return messages.find(m => m.type === 'saved' && m.requestId === requestId);
  }
  await apply('updateCanvas', connected, 801);
  const move = structuredClone(connected);
  move.nodes[1].x = 120;
  assert.equal((await apply('updateCanvas', move, 802)).geometryOnly, true);
  const resized = structuredClone(move);
  resized.nodes[0].width = 450;
  resized.nodes[0].height = 380;
  await apply('updateCanvas', resized, 803);
  await apply('saveDocument', resized, 804);
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), resized);
  await receive({ type:'history', direction:'undo', requestId:805 });
  assert.deepEqual(JSON.parse(document.getText()), move, 'undo only the group resize');
  await apply('saveDocument', move, 806);
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), move);
  await receive({ type:'history', direction:'redo', requestId:807 });
  assert.deepEqual(JSON.parse(document.getText()), resized, 'save after undo preserves redo');
  await apply('saveDocument', resized, 808);
  console.log('PASS: consecutive connected-card movement and group resize have independent history and persist after undo/redo');
  disposeProvider();
  console.log('PASS: production provider messages edit, persist, undo and redo the real document with immediate render updates');

  const { buildModel } = require('../../out/modelBuilder.js');
  const notePath = path.join(process.env.VSOB_TEST_WORKSPACE, 'Rich note.md');
  await fs.writeFile(notePath, '---\nstatus: Reading\nscore: 3\n---\n# Included\n**Rich note preview**\n\n# Excluded\nOther section');
  const fileNode = { id: 'reference', type: 'file', file: notePath, subpath: '#Included', x: 0, y: 0, width: 300, height: 200 };
  const richModel = await buildModel({ uri, getText: () => JSON.stringify({ nodes: [fileNode], edges: [] }) });
  assert.equal(richModel.error, undefined);
  assert.match(richModel.data.nodes[0]._fileHtml || '', /<h1[^>]*>Included<\/h1>/);
  assert.match(richModel.data.nodes[0]._fileHtml, /<strong>Rich note preview<\/strong>/);
  assert.doesNotMatch(richModel.data.nodes[0]._fileHtml, /Excluded/);
  assert.equal(richModel.sourceData.nodes[0]._originalFileText, undefined);
  console.log('PASS: real Markdown extension renders a referenced heading on first model construction');

  const { editEmbeddedFile } = require('../../out/workspaceFeatures.js');
  const noteDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(notePath));
  const originalNote = noteDocument.getText();
  const savedNote = originalNote.replace('Rich note preview', 'Edited and persisted from canvas');
  const savedReference = await editEmbeddedFile(document, {
    path: notePath,
    originalText: originalNote,
    baseVersion: noteDocument.version,
    text: savedNote,
  }, new Set([notePath]));
  assert.equal(savedReference.version, noteDocument.version);
  assert.equal(noteDocument.isDirty, false);
  assert.equal(await fs.readFile(notePath, 'utf8'), savedNote);
  console.log('PASS: embedded Save note persists the referenced file to disk before acknowledging success');


  const basePath = path.join(process.env.VSOB_TEST_WORKSPACE, 'Reading.base');
  await fs.writeFile(basePath, 'filters:\n  and:\n    - file.ext == "md"\n    - status == "Reading"\nformulas:\n  doubled: score * 2\nviews:\n  - type: table\n    name: Reading\n    order:\n      - file.name\n      - formula.doubled\n');
  const baseModel = await buildModel({ uri, getText: () => JSON.stringify({ nodes: [{ ...fileNode, file: basePath, subpath: '#Reading' }], edges: [] }) });
  const view = baseModel.data.nodes[0]._baseData.views[0];
  assert.equal(view.error, undefined);
  assert.ok(view.rows.some(row => row.path === notePath && row.values['formula.doubled'] === 6));
  console.log('PASS: actual workspace files and frontmatter produce filtered Bases rows and formula values');
  const externalVault = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'canvas-vault-'));
  try {
    await fs.writeFile(path.join(externalVault, 'Note.md'), '# External note\n![[Shared]]');
    await fs.writeFile(path.join(externalVault, 'Shared.md'), 'EXTERNAL VAULT CONTENT');
    await fs.writeFile(path.join(process.env.VSOB_TEST_WORKSPACE, 'Shared.md'), 'WRONG WORKSPACE CONTENT');
    await fs.writeFile(path.join(externalVault, 'External.base'), 'views:\n  - type: table\n    name: External\n');
    await vscode.workspace.getConfiguration('obsidianCanvas', uri).update('vaultRoot', externalVault, vscode.ConfigurationTarget.WorkspaceFolder);
    const externalModel = await buildModel({ uri, getText: () => JSON.stringify({ nodes: [
      { ...fileNode, id: 'external-note', file: 'Note.md', subpath: undefined },
      { ...fileNode, id: 'external-base', file: 'External.base', subpath: undefined },
    ], edges: [] }) });
    assert.match(externalModel.data.nodes[0]._fileHtml, /EXTERNAL VAULT CONTENT/);
    assert.doesNotMatch(externalModel.data.nodes[0]._fileHtml, /WRONG WORKSPACE/);
    const externalBase = externalModel.data.nodes[1]._baseData;
    assert.equal(externalBase.error, undefined);
    assert.ok(externalBase.views[0].rows.some(row => row.path === path.join(externalVault, 'Shared.md')));
    assert.ok(externalModel.dependencies.includes(path.join(externalVault, 'Shared.md')));
    assert.ok(externalModel.watchRoots.includes(externalVault));
    console.log('PASS: configured external vault retains canvas scope for nested embeds and Bases queries');
  } finally {
    await vscode.workspace.getConfiguration('obsidianCanvas', uri).update('vaultRoot', undefined, vscode.ConfigurationTarget.WorkspaceFolder);
    await fs.rm(externalVault, { recursive: true, force: true });
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
};
