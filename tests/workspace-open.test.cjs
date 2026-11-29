const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function providerFor(text) {
  const calls = [];
  const notices = [];
  const vscode = {
    Uri: { file: (fsPath) => ({ fsPath }) },
    ViewColumn: { Active: 1 },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    Range: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
      }
    },
    workspace: {
      openTextDocument: async () => ({
        getText: () => text,
        positionAt: (offset) => ({
          line: text.slice(0, offset).split("\n").length - 1,
          character: 0,
        }),
      }),
    },
    window: {
      showTextDocument: async (_doc, options) => {
        calls.push(options);
        return { revealRange: (range) => calls.push({ revealed: range }) };
      },
      showInformationMessage: (text) => notices.push(text),
      showErrorMessage: (text) => assert.fail(text),
    },
  };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
      module,
      exports: module.exports,
      Buffer,
      require: (name) =>
        name === "vscode"
          ? vscode
          : name.startsWith(".")
            ? load(
                path.resolve(
                  path.dirname(filename),
                  name + (path.extname(name) ? "" : ".js"),
                ),
              )
            : require(name),
    });
    return module.exports;
  }
  const { ObsidianCanvasEditorProvider } = load(
    path.resolve(__dirname, "../out/editorProvider.js"),
  );
  return { provider: new ObsidianCanvasEditorProvider({}), calls, notices };
}

test("opening a referenced heading or block reveals its source location", async () => {
  const h = providerFor(
    "# First\nHello\n\n## Target\nParagraph\n\nBlock text ^block-id\n",
  );
  await h.provider.openFile("/vault/note.md", "#Target");
  assert.equal(h.calls[0].selection.start.line, 3);
  assert.equal(h.calls[1].revealed.start.line, 3);
  await h.provider.openFile("/vault/note.md", "#^block-id");
  assert.equal(h.calls[2].selection.start.line, 6);
  assert.equal(h.notices.length, 0);
});

test("missing referenced sections open the note and report the missing section", async () => {
  const h = providerFor("# Existing\nBody\n");
  await h.provider.openFile("/vault/note.md", "#Missing");
  assert.equal(h.calls[0].selection, undefined);
  assert.match(h.notices[0], /Section #Missing was not found/);
});
