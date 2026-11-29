// Use the production HTML generator and model builder. Only the VS Code API
// boundary is replaced; all renderer scripts and styles are served unchanged.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const modules = new Map();
const vscode = {
  Uri: { joinPath: (uri, ...parts) => ({ fsPath: path.join(uri.fsPath, ...parts) }) },
  workspace: { workspaceFolders: [] },
};

function load(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, exports: module.exports, Buffer,
    require(name) {
      if (name === 'vscode') return vscode;
      if (name.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filename), name + (path.extname(name) ? '' : '.js'));
        if (resolved.includes(path.sep + 'vendor' + path.sep)) return require(resolved);
        return load(resolved);
      }
      return require(name);
    },
  }, { filename });
  return module.exports;
}

const { getWebviewHtml } = load(path.join(root, 'out/webviewHtml.js'));
const { buildModel } = load(path.join(root, 'out/modelBuilder.js'));
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1:4173');
    if (req.method === 'POST' && url.pathname === '/model') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      const model = await buildModel({ getText: () => text, uri: { fsPath: '/test/example.canvas' } });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(model));
    } else if (url.pathname === '/') {
      const html = getWebviewHtml({
        cspSource: 'http://127.0.0.1:4173',
        asWebviewUri: uri => '/media/' + path.relative(path.join(root, 'media'), uri.fsPath).split(path.sep).join('/'),
      }, { fsPath: root });
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    } else if (url.pathname.startsWith('/media/')) {
      const filename = path.resolve(root, '.' + decodeURIComponent(url.pathname));
      const allowedRoot = path.join(root, 'media') + path.sep;
      if (!filename.startsWith(allowedRoot) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) { res.writeHead(404); res.end(); return; }
      const mime = { '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(filename)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      res.end(fs.readFileSync(filename));
    } else {
      res.writeHead(404); res.end();
    }
  } catch (error) {
    console.error(error);
    res.writeHead(500); res.end(String(error));
  }
}).listen(4173, '127.0.0.1');
