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
      if (name.startsWith('.')) return load(path.resolve(path.dirname(filename), name + '.js'));
      return require(name);
    },
  }, { filename });
  return module.exports;
}

const { getWebviewHtml } = load(path.join(root, 'out/webviewHtml.js'));
const { buildModel } = load(path.join(root, 'out/modelBuilder.js'));
const media = new Set(['main.js', 'snapping.js', 'canvas-sync.js', 'main.css']);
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
        asWebviewUri: uri => '/media/' + path.basename(uri.fsPath),
      }, { fsPath: root });
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    } else if (url.pathname.startsWith('/media/') && media.has(path.basename(url.pathname))) {
      res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
      res.end(fs.readFileSync(path.join(root, 'media', path.basename(url.pathname))));
    } else {
      res.writeHead(404); res.end();
    }
  } catch (error) {
    console.error(error);
    res.writeHead(500); res.end(String(error));
  }
}).listen(4173, '127.0.0.1');
