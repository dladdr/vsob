const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup(settings = {}) {
  const root = "/vault";
  const uri = (name) => ({
    fsPath: name,
    scheme: "file",
    toString: () => `file://${name}`,
  });
  const note = {
    uri: uri("/vault/note.md"),
    version: 4,
    lineCount: 1,
    getText() {
      return this.text;
    },
    text: "dirty unsaved text",
    save: async () => true,
  };
  const data = {
    nodes: [
      {
        id: "text",
        type: "text",
        text: "# hello",
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      },
    ],
    edges: [],
  };
  const document = {
    uri: uri("/vault/test.canvas"),
    getText: () => JSON.stringify(data),
  };
  let picker = [],
    target,
    applied = [],
    updates = [];
  const entries = new Map([
    [
      "/vault/folder",
      [
        ["note.md", 1],
        ["nested", 2],
        [".secret", 1],
      ],
    ],
    ["/vault/folder/nested", [["image.png", 1]]],
  ]);
  const vscode = {
    Uri: {
      file: uri,
      parse: (value) => ({
        ...uri(value.replace(/^file:\/\//, "")),
        scheme: value.split(":")[0],
      }),
      joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)),
    },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    Position: class {},
    Range: class {},
    FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
    WorkspaceEdit: class {
      changes = [];
      createFile(u, options) {
        this.changes.push({ type: "create", uri: u, options });
      }
      insert(u, _position, text) {
        this.changes.push({ type: "insert", uri: u, text });
      }
      replace(u, _range, text) {
        this.changes.push({ type: "replace", uri: u, text });
      }
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) => settings[key] ?? fallback,
        inspect: () => ({}),
        update: async (key, value, target) =>
          updates.push({ key, value, target }),
      }),
      getWorkspaceFolder: () => ({ uri: uri(root) }),
      openTextDocument: async () => note,
      applyEdit: async (edit) => {
        applied.push(edit);
        for (const change of edit.changes)
          if (change.type === "replace") {
            note.text = change.text;
            note.version++;
          }
        return true;
      },
      fs: {
        readDirectory: async (u) => entries.get(u.fsPath) || [],
        stat: async (u) => {
          if (entries.has(u.fsPath)) return { type: 2 };
          if (u.fsPath.includes("exists")) return { type: 1 };
          if (u.fsPath.endsWith("missing")) throw new Error("missing");
          return { type: 1 };
        },
        writeFile: async () => {},
      },
    },
    window: {
      showOpenDialog: async () => picker,
      showSaveDialog: async () => target,
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, "../out/workspaceFeatures.js"),
      "utf8",
    ),
    {
      module,
      exports: module.exports,
      Buffer,
      require: (name) => (name === "vscode" ? vscode : require(name)),
    },
  );
  return {
    ...module.exports,
    document,
    note,
    data,
    applied,
    updates,
    uri,
    setPicker: (value) => (picker = value),
    setTarget: (value) => (target = value),
  };
}

test("workspace imports relative files and recursively groups a folder without hidden entries", async () => {
  const h = setup();
  h.setPicker([h.uri("/vault/images/a.png"), h.uri("/vault/note.md")]);
  const files = await h.workspaceAction(h.document, { action: "pickFiles" });
  assert.equal(files.nodes[0].file, "images/a.png");
  assert.equal(files.nodes[1].x, 340);
  h.setPicker([h.uri("/vault/folder")]);
  const folder = await h.workspaceAction(h.document, {
    action: "importFolder",
  });
  assert.equal(folder.nodes[0].type, "group");
  assert.deepEqual(
    Array.from(folder.nodes.slice(1), (node) => node.file),
    ["folder/note.md", "folder/nested/image.png"],
  );
});

test("embedded editing accepts the exact dirty buffer and rejects competing edits or old revisions", async () => {
  const h = setup();
  const references = new Set(["/vault/note.md"]);
  await assert.rejects(
    h.editEmbeddedFile(
      h.document,
      { path: "/vault/other.md", originalText: "", text: "bad" },
      references,
    ),
    /not referenced/,
  );
  await assert.rejects(
    h.editEmbeddedFile(
      h.document,
      { path: "/vault/note.md", originalText: "disk contents", text: "bad" },
      references,
    ),
    /changed elsewhere/,
  );
  await assert.rejects(
    h.editEmbeddedFile(
      h.document,
      {
        path: "/vault/note.md",
        originalText: h.note.text,
        baseVersion: 3,
        text: "bad",
      },
      references,
    ),
    /changed elsewhere/,
  );
  assert.equal(h.applied.length, 0);
  const result = await h.editEmbeddedFile(
    h.document,
    {
      path: "/vault/note.md",
      originalText: h.note.text,
      baseVersion: 4,
      text: "new local contents",
    },
    references,
  );
  assert.equal(result.version, 5);
  assert.equal(h.note.text, "new local contents");
});

test("read-only blocks file imports and embedded writes at host boundary", async () => {
  const h = setup({ readOnly: true });
  await assert.rejects(
    h.workspaceAction(h.document, { action: "pickFiles" }),
    /read-only/,
  );
  await assert.rejects(
    h.editEmbeddedFile(
      h.document,
      { path: "/vault/note.md", originalText: h.note.text, text: "x" },
      new Set(["/vault/note.md"]),
    ),
    /read-only/,
  );
  assert.equal(h.applied.length, 0);
});

test("text conversion creates a new note without overwrite and returns original text for a second canvas race check", async () => {
  const h = setup({ vaultRoot: "notes" });
  h.setTarget(h.uri("/vault/notes/card.md"));
  const result = await h.workspaceAction(h.document, {
    action: "createNote",
    nodeId: "text",
  });
  assert.equal(result.file, "card.md");
  assert.equal(result.text, "# hello");
  assert.equal(h.applied[0].changes[0].options.overwrite, false);
  assert.equal(h.applied[0].changes[1].text, "# hello");
  assert.equal(
    h.data.nodes[0].type,
    "text",
    "conversion response never mutates the canvas behind its revision bridge",
  );
});

test("PNG export rejects malformed and non-PNG payloads before opening a save dialog", async () => {
  const h = setup();
  await assert.rejects(
    h.workspaceAction(h.document, {
      action: "exportPNG",
      data: "data:text/plain;base64,eA==",
    }),
    /Invalid PNG/,
  );
  await assert.rejects(
    h.workspaceAction(h.document, {
      action: "exportPNG",
      data: "data:image/png;base64,eA==",
    }),
    /Invalid or oversized/,
  );
});

test("settings reject the entire invalid request before writes and persist valid declared options", async () => {
  const h = setup();
  await assert.rejects(
    h.updateCanvasSettings(h.document, { showLabels: false, gridSize: -1 }),
    /Invalid preference/,
  );
  await assert.rejects(
    h.updateCanvasSettings(h.document, {
      toString: "inherited keys are not settings",
    }),
    /Invalid preference/,
  );
  assert.equal(h.updates.length, 0);
  await h.updateCanvasSettings(h.document, {
    showLabels: false,
    dragModifier: "ctrl",
    gridSize: 32,
  });
  assert.deepEqual(
    Array.from(h.updates, (item) => item.key),
    ["showLabels", "dragModifier", "gridSize"],
  );
});

test("embedded Save note waits for disk persistence and rejects a failed save", async () => {
  const h = setup();
  let persisted = false;
  h.note.save = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    persisted = true;
    return true;
  };
  await h.editEmbeddedFile(
    h.document,
    {
      path: "/vault/note.md",
      originalText: h.note.text,
      text: "persisted note",
    },
    new Set(["/vault/note.md"]),
  );
  assert.equal(
    persisted,
    true,
    "success is returned only after save completes",
  );
  h.note.save = async () => false;
  await assert.rejects(
    h.editEmbeddedFile(
      h.document,
      {
        path: "/vault/note.md",
        originalText: h.note.text,
        text: "kept dirty buffer",
      },
      new Set(["/vault/note.md"]),
    ),
    /could not be saved to disk/,
  );
  assert.equal(h.note.text, "kept dirty buffer");
});


test("Explorer folder drops recursively import files once, skipping hidden entries", async () => {
  const h = setup();
  const result = await h.workspaceAction(h.document, {
    action: "dropFiles", uris: ["file:///vault/folder", "file:///vault/folder/note.md"],
  });
  assert.deepEqual(Array.from(result.nodes, node => node.file), ["folder/note.md", "folder/nested/image.png"]);
});

test("failed note save keeps the original text card instead of converting it", async () => {
  const h = setup();
  h.setTarget(h.uri("/vault/new.md"));
  h.note.save = async () => false;
  await assert.rejects(h.workspaceAction(h.document, { action: "createNote", nodeId: "text" }), /Unable to save the new note/);
  assert.equal(h.data.nodes[0].type, "text");
  assert.equal(h.data.nodes[0].text, "# hello");
});
