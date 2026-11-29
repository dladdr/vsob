const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async () => {
  const manifest = require(path.join(process.env.VSOB_PACKAGED_EXTENSION_PATH, 'package.json'));
  const extension = vscode.extensions.getExtension(`${manifest.publisher}.${manifest.name}`);
  assert.ok(extension, 'packaged extension is discovered');
  await extension.activate();
  assert.equal(path.resolve(extension.extensionPath), path.resolve(process.env.VSOB_PACKAGED_EXTENSION_PATH));
  const root = process.env.VSOB_TEST_WORKSPACE;
  await fs.writeFile(path.join(root, 'note.md'), '---\nstatus: ready\n---\n# Packed runtime\nWorking');
  const base = path.join(root, 'view.base');
  await fs.writeFile(base, 'filters: file.ext == "md"\nviews:\n  - type: table\n    name: Notes\n    order: [file.name]\n');
  const { buildModel } = require(path.join(extension.extensionPath, 'out/modelBuilder.js'));
  const model = await buildModel({
    uri: vscode.Uri.file(path.join(root, 'test.canvas')),
    getText: () => JSON.stringify({ nodes: [{ id: 'base', type: 'file', file: base, x: 0, y: 0, width: 300, height: 200 }], edges: [] }),
  });
  assert.equal(model.error, undefined);
  assert.equal(model.data.nodes[0]._fileError, undefined);
  assert.equal(model.data.nodes[0]._baseData.error, undefined);
  assert.equal(model.data.nodes[0]._baseData.views[0].rows.length, 1);
  for (const resource of ['media/vendor/pdfjs/pdf.mjs', 'media/vendor/pdfjs/pdf.worker.mjs', 'media/vendor/pdfjs/LICENSE', 'out/vendor/yaml.cjs', 'media/canvas-controls.js', 'media/content-features.js', 'media/workspace-features.js']) {
    assert.ok((await fs.stat(path.join(extension.extensionPath, resource))).size > 0, resource);
  }
  console.log('PASS: isolated VSIX activates and runs Bases/YAML without checkout dependencies; bundled PDF and UI resources exist');
};
