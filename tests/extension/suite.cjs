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

  const document = await vscode.workspace.openTextDocument(uri);
  const data = { nodes: [{ id: 'saved', type: 'text', text: 'Saved through VS Code', x: 10, y: 20, width: 100, height: 100 }], edges: [] };
  const edit = new vscode.WorkspaceEdit();
  edit.insert(uri, new vscode.Position(0, 0), JSON.stringify(data));
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  assert.equal(document.isDirty, true);
  assert.equal(await document.save(), true);
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), data);
  await vscode.commands.executeCommand('undo');
  assert.equal(document.getText(), '');
  await vscode.commands.executeCommand('redo');
  assert.deepEqual(JSON.parse(document.getText()), data);
  await document.save();
  console.log('PASS: custom editor document edits, saves, undo and redo use the real workspace');

  // Exercise the production receive handler with a real VS Code document and
  // WorkspaceEdit implementation. Only the webview transport is captured.
  const { ObsidianCanvasEditorProvider } = require('../../out/editorProvider.js');
  const messages = [];
  let receive, disposeProvider;
  await new ObsidianCanvasEditorProvider(extension).resolveCustomTextEditor(document, {
    webview: {
      options: {},
      asWebviewUri: resource => resource,
      onDidReceiveMessage: callback => { receive = callback; return new vscode.Disposable(() => {}); },
      postMessage: async message => {
        messages.push(message);
        if (message.type === 'flushRequest') await receive({ type: 'flushComplete', requestId: message.requestId });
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
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
};
