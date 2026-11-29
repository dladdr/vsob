const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  sliceSubpath,
  mediaKind,
  evaluateExpression,
  matchesFilter,
} = require("../out/contentModel");
const row = {
  path: "Books/Book.md",
  name: "Book.md",
  ext: "md",
  folder: "Books",
  size: 123,
  tags: ["book", "reading"],
  links: ["Author"],
  properties: { price: 12, age: 3, status: "reading", title: "A Book" },
};
test("heading slices preserve nested headings and stop at a sibling heading", () => {
  const text = "# Intro\nBody\n## Nested\nNested body\n# Next\nEnd";
  const slice = sliceSubpath(text, "#Intro");
  assert.equal(slice.text, "# Intro\nBody\n## Nested\nNested body\n");
  assert.equal(text.slice(slice.start, slice.end), slice.text);
  assert.equal(sliceSubpath(text, "#Missing").found, false);
});
test("block slices identify a full paragraph or list and exclude the identifier", () => {
  const text = "Previous\n\n- First\n- Second ^list-id\n\nNext";
  const slice = sliceSubpath(text, "#^list-id");
  assert.equal(slice.text, "- First\n- Second\n");
  assert.equal(
    text.slice(slice.start, slice.end),
    "- First\n- Second ^list-id\n",
  );
  assert.equal(sliceSubpath(text, "#^missing").found, false);
});
test("all advertised binary formats are classified before text decoding", () => {
  for (const ext of ["png", "AVIF", "svg"])
    assert.equal(mediaKind("file." + ext), "image");
  for (const ext of ["mp3", "ogg", "flac", "m4a"])
    assert.equal(mediaKind("file." + ext), "audio");
  for (const ext of ["mp4", "mov", "mkv", "webm"])
    assert.equal(mediaKind("file." + ext), "video");
  assert.equal(mediaKind("book.PDF"), "pdf");
  assert.equal(mediaKind("Books.base"), "base");
});
test("Bases comparisons, arithmetic, functions and recursive filters are evaluated without eval", () => {
  assert.equal(evaluateExpression("price / age", row), 4);
  assert.equal(
    evaluateExpression('if(price > 10, title.toUpperCase(), "cheap")', row),
    "A BOOK",
  );
  assert.equal(
    evaluateExpression('file.hasTag("book") && file.inFolder("Books")', row),
    true,
  );
  assert.equal(
    evaluateExpression("formula.ppu.toFixed(2)", row, { ppu: "price / age" }),
    "4.00",
  );
  assert.equal(
    matchesFilter(
      {
        and: [
          'file.ext == "md"',
          { or: ["price > 10", 'status == "done"'] },
          { not: ['file.hasTag("done")'] },
        ],
      },
      row,
      {},
    ),
    true,
  );
  assert.equal(matchesFilter({ not: ['file.hasTag("book")'] }, row, {}), false);
});
test("malicious, unsupported and circular expressions are rejected", () => {
  assert.throws(() => evaluateExpression("globalThis.process.exit()", row));
  assert.throws(() =>
    evaluateExpression('note.constructor("return process")()', row),
  );
  assert.throws(() => evaluateExpression("price; process.exit()", row));
  assert.throws(
    () =>
      evaluateExpression("formula.a", row, { a: "formula.b", b: "formula.a" }),
    /Circular/,
  );
});

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
function modelHarness(files, options = {}) {
  const uri = (p) => ({ fsPath: p, toString: () => p });
  const vscode = {
    Uri: { file: uri },
    RelativePattern: class {
      constructor(baseUri, pattern) {
        this.baseUri = baseUri;
        this.pattern = pattern;
      }
    },
    commands: {
      executeCommand: async (_command, text) => "<p>" + text + "</p>",
    },
    workspace: {
      workspaceFolders: (options.folders || ["/vault"]).map((folder) => ({
        uri: uri(folder),
      })),
      getConfiguration: options.getConfiguration,
      textDocuments: [],
      findFiles: async (pattern) => {
        if (options.patterns) options.patterns.push(pattern);
        return Object.keys(files).map(uri);
      },
      fs: {
        readFile: async (u) => Buffer.from(files[u.fsPath]),
        stat: async (u) => ({ size: Buffer.byteLength(files[u.fsPath]) }),
      },
    },
  };
  const exports = {};
  vm.runInNewContext(
    fs.readFileSync(path.resolve(__dirname, "../out/modelBuilder.js"), "utf8"),
    {
      exports,
      Buffer,
      require(name) {
        if (name === "vscode") return vscode;
        if (name === "./contentModel") return require("../out/contentModel");
        if (name === "./utils")
          return {
            resolveFileUri: async (base, file, folders, scope) => {
              if (options.resolutionScopes)
                options.resolutionScopes.push(scope.fsPath);
              return {
                uri:
                  files[file] !== undefined
                    ? uri(file)
                    : files["/vault/" + file] !== undefined
                      ? uri("/vault/" + file)
                      : null,
              };
            },
            readTextFile: async (u) => files[u.fsPath],
            isImageFile: (filename) => mediaKind(filename) === "image",
            getImageMime: () => "image/png",
          };
        if (name === "./vendor/yaml.cjs")
          return require("../out/vendor/yaml.cjs");
        return require(name);
      },
    },
  );
  return (nodes) =>
    exports.buildModel(
      {
        uri: uri(options.documentPath || "/vault/board.canvas"),
        getText: () => JSON.stringify({ nodes }),
      },
      {
        asWebviewUri: (u) => ({
          toString: () => "https://local.test" + u.fsPath,
        }),
      },
    );
}
const geometry = { id: "a", type: "file", x: 0, y: 0, width: 300, height: 200 };
test("model enriches heading cards with preview and exact editable source ranges", async () => {
  const text = "# Intro\nOriginal\n# Other\nUnchanged";
  const model = await modelHarness({ "/vault/Note.md": text })([
    { ...geometry, file: "Note.md", subpath: "#Intro" },
  ]);
  const node = model.data.nodes[0];
  assert.equal(node._fileText, "# Intro\nOriginal\n");
  assert.equal(node._originalFileText, text);
  assert.equal(
    text.slice(node._subpathStart, node._subpathEnd),
    node._fileEditText,
  );
  assert.equal(node._fileHtml, "<p># Intro\nOriginal\n</p>");
});
test("binary file cards receive local webview URLs without UTF8 previews", async () => {
  const build = modelHarness({
    "/vault/Movie.mp4": "binary",
    "/vault/Paper.pdf": "binary",
  });
  const result = await build([
    { ...geometry, file: "Movie.mp4" },
    { ...geometry, id: "b", file: "Paper.pdf" },
  ]);
  assert.equal(result.data.nodes[0]._mediaKind, "video");
  assert.equal(
    result.data.nodes[0]._mediaUri,
    "https://local.test/vault/Movie.mp4",
  );
  assert.equal(result.data.nodes[1]._mediaKind, "pdf");
  assert.equal(result.data.nodes[1]._fileText, undefined);
});
test("wiki links resolve vault notes and recursive transclusions terminate", async () => {
  const build = modelHarness({
    "/vault/Note.md": "![[Other]]",
    "/vault/Other.md": "![[Note]]",
  });
  const result = await build([
    { ...geometry, file: "Note.md" },
    {
      ...geometry,
      id: "text",
      type: "text",
      text: "[[Note|Readable label]] ![[Note]]",
    },
  ]);
  assert.match(result.data.nodes[0]._fileHtml, /recursive embed/);
  assert.match(
    result.data.nodes[1]._contentHtml,
    /data-canvas-file="\/vault\/Note.md"/,
  );
  assert.match(result.data.nodes[1]._contentHtml, /Readable label/);
});
test("Bases YAML filters and formula columns return computed real vault rows", async () => {
  const base =
    'filters:\n  and:\n    - file.ext == "md"\n    - status == "reading"\nformulas:\n  doubled: price * 2\nviews:\n  - type: table\n    name: Reading\n    order:\n      - file.name\n      - formula.doubled\n';
  const build = modelHarness({
    "/vault/Books.base": base,
    "/vault/A.md": "---\nstatus: reading\nprice: 12\n---\nBody",
    "/vault/B.md": "---\nstatus: done\nprice: 5\n---\nBody",
  });
  const result = await build([
    { ...geometry, file: "Books.base", subpath: "#Reading" },
  ]);
  const data = result.data.nodes[0]._baseData;
  assert.equal(data.activeView, "Reading");
  assert.equal(data.views[0].rows.length, 1);
  assert.equal(data.views[0].rows[0].values["formula.doubled"], 24);
});

test("Base rows open absolute paths and exclude files from other workspace roots", async () => {
  const build = modelHarness({
    "/vault/Books.base": "views:\n  - type: table\n    name: Files\n",
    "/vault/Note.md": "Body",
    "/other/Private.md": "Private",
  });
  const result = await build([{ ...geometry, file: "Books.base" }]);
  const rows = result.data.nodes[0]._baseData.views[0].rows;
  assert.ok(rows.some((row) => row.path === "/vault/Note.md"));
  assert.ok(rows.every((row) => row.path.startsWith("/vault/")));
});
test("unsupported Bases syntax is surfaced instead of returning misleading rows", async () => {
  const build = modelHarness({
    "/vault/Books.base":
      "filters: file.unknownFunction()\nviews:\n  - type: table\n    name: Broken\n",
    "/vault/Note.md": "Body",
  });
  const result = await build([{ ...geometry, file: "Books.base" }]);
  assert.match(
    result.data.nodes[0]._baseData.views[0].error,
    /Unknown function/,
  );
});

test("subpath parsing ignores fenced headings and includes standalone list block markers", () => {
  const text =
    "```md\n# Fake\n```\n# Real\nBody\n```\n# Inside\n```\n# Next\nAfter";
  assert.equal(sliceSubpath(text, "#Fake").found, false);
  assert.equal(
    sliceSubpath(text, "#Real").text,
    "# Real\nBody\n```\n# Inside\n```\n",
  );
  const list = "Before\n\n- First\n- Second\n\n^list\n\nAfter";
  assert.match(sliceSubpath(list, "#^list").text, /- First\n- Second/);
  assert.equal(sliceSubpath(text, "#%xx").found, false);
});

test("Bases date calendar arithmetic, lazy if, typed helpers and named/custom summaries follow documented examples", () => {
  const { summarizeValues } = require("../out/contentModel");
  assert.equal(
    evaluateExpression('date("2024-12-01") + "1M" + "4h" + "3m"', row).month,
    1,
  );
  assert.equal(evaluateExpression('(date("2024-01-31") + "1M").day', row), 29);
  assert.equal(
    evaluateExpression('date("2024-01-01") == date("2024-01-01")', row),
    true,
  );
  assert.equal(
    evaluateExpression('date("2025-05-27").format("YYYY-MM-DD")', row),
    "2025-05-27",
  );
  assert.equal(
    evaluateExpression('if(missing, missing.toFixed(2), "No value")', row),
    "No value",
  );
  assert.equal(
    evaluateExpression('title.lower().containsAll("a", "book")', row),
    true,
  );
  assert.equal(evaluateExpression("(-2.3).abs().ceil()", row), 3);
  assert.equal(summarizeValues("Average", [2, 4, null]), 3);
  assert.equal(summarizeValues("Empty", [1, null, ""]), 2);
  assert.equal(
    summarizeValues("customAverage", [1, 2, 4], {
      customAverage: "values.mean().round(3)",
    }),
    2.333,
  );
});
test("wiki binary embeds generate real media controls and a hydrated PDF target", async () => {
  const build = modelHarness({
    "/vault/Audio.mp3": "binary",
    "/vault/Video.webm": "binary",
    "/vault/Paper.pdf": "binary",
  });
  const result = await build([
    {
      ...geometry,
      type: "text",
      text: "![[Audio.mp3]] ![[Video.webm]] ![[Paper.pdf#page=2]]",
    },
  ]);
  const html = result.data.nodes[0]._contentHtml;
  assert.match(html, /<audio controls/);
  assert.match(html, /<video controls/);
  assert.match(
    html,
    /data-canvas-pdf="https:\/\/local.test\/vault\/Paper.pdf"/,
  );
  assert.match(html, /data-subpath="#page=2"/);
});

test("Bases list expressions support map, filter, reduce and lazy guarded branches", () => {
  assert.deepEqual(
    evaluateExpression("[1,2,3].map(value + 1)", row),
    [2, 3, 4],
  );
  assert.deepEqual(
    evaluateExpression("[1,2,3].filter(value > 1)", row),
    [2, 3],
  );
  assert.equal(evaluateExpression("[1,2,3].reduce(acc + value, 0)", row), 6);
  assert.equal(
    evaluateExpression(
      '[1, null, 3].filter(value.isType("number")).reduce(if(acc == null || value > acc, value, acc), null)',
      row,
    ),
    3,
  );
});

test("heading and block narrowing options exclude code samples and preserve target references", () => {
  const { listSubpaths } = require("../out/contentModel");
  assert.deepEqual(
    listSubpaths(
      "# Title\n## Another ###\nBody ^block-id\n```md\n# Fake\nCode ^fake\n```",
    ),
    [
      { type: "heading", label: "Title", subpath: "#Title" },
      { type: "heading", label: "Another", subpath: "#Another" },
      { type: "block", label: "block-id", subpath: "#^block-id" },
    ],
  );
});

test("Bases resolves folder-scoped relative vaultRoot against its containing workspace folder", async () => {
  const scopes = [];
  const build = modelHarness(
    {
      "/second/Vault/Books.base": "views:\n  - type: table\n    name: Files\n",
      "/second/Vault/Note.md": "Included",
      "/first/Vault/Private.md": "Excluded",
    },
    {
      folders: ["/first", "/second"],
      documentPath: "/second/board.canvas",
      getConfiguration: (_section, scope) => {
        scopes.push(scope.fsPath);
        return { get: () => "Vault" };
      },
    },
  );
  const model = await build([
    { ...geometry, file: "/second/Vault/Books.base" },
  ]);
  const rows = model.data.nodes[0]._baseData.views[0].rows;
  assert.deepEqual(scopes, ["/second/board.canvas"]);
  assert.ok(rows.some((row) => row.path === "/second/Vault/Note.md"));
  assert.ok(rows.every((row) => row.path.startsWith("/second/Vault/")));
  assert.deepEqual([...model.watchRoots], ["/second/Vault"]);
});
test("model dependency collection covers group backgrounds, transcluded notes and missing wiki references", async () => {
  const build = modelHarness({
    "/vault/Texture.png": "pixels",
    "/vault/Inner.md": "![[Deep]]",
    "/vault/Deep.md": "Content",
  });
  const model = await build([
    { ...geometry, id: "g", type: "group", background: "Texture.png" },
    { ...geometry, id: "text", type: "text", text: "![[Inner]] [[Missing]]" },
  ]);
  assert.ok(model.dependencies.includes("/vault/Texture.png"));
  assert.ok(model.dependencies.includes("/vault/Inner.md"));
  assert.ok(model.dependencies.includes("/vault/Deep.md"));
  assert.ok(model.watchRoots.includes("/vault"));
});

test("external configured vault Bases enumeration and nested links retain original canvas settings scope", async () => {
  const patterns = [],
    resolutionScopes = [],
    configScopes = [];
  const build = modelHarness(
    {
      "/external/Books.base": "views:\n  - type: table\n    name: Files\n",
      "/external/Note.md": "![[/external/Deep.md]]",
      "/external/Deep.md": "Nested",
      "/workspace/Wrong.md": "Excluded",
    },
    {
      folders: ["/workspace"],
      documentPath: "/workspace/board.canvas",
      patterns,
      resolutionScopes,
      getConfiguration: (_section, scope) => {
        configScopes.push(scope.fsPath);
        return { get: () => "/external" };
      },
    },
  );
  const model = await build([
    { ...geometry, file: "/external/Books.base" },
    { ...geometry, id: "note", file: "/external/Note.md" },
  ]);
  assert.equal(patterns[0].baseUri.fsPath, "/external");
  assert.equal(patterns[0].pattern, "**/*");
  assert.deepEqual(configScopes, ["/workspace/board.canvas"]);
  assert.ok(resolutionScopes.length >= 3);
  assert.ok(
    resolutionScopes.every((scope) => scope === "/workspace/board.canvas"),
  );
  assert.ok(
    model.data.nodes[0]._baseData.views[0].rows.every((row) =>
      row.path.startsWith("/external/"),
    ),
  );
});
test("wiki examples inside code and escaped wiki markup remain literal instead of resolving/transcluding", async () => {
  const build = modelHarness({ "/vault/Other.md": "Expanded contents" });
  const text =
    "`![[Other]]`\n``![[Other]] ` code``\n```md\n![[Other]]\n```\n~~~\n[[Other]]\n~~~\n\\[[Other]]\nReal ![[Other]]";
  const model = await build([{ ...geometry, type: "text", text }]);
  const html = model.data.nodes[0]._contentHtml;
  assert.equal((html.match(/canvas-transclusion/g) || []).length, 1);
  assert.match(html, /`!\[\[Other\]\]`/);
  assert.match(html, /```md\n!\[\[Other\]\]\n```/);
  assert.match(html, /\\\[\[Other\]\]/);
});

test("literal replacement marker text never collides with resolved wiki link placeholders", async () => {
  const build = modelHarness({ "/vault/Note.md": "Note" });
  const text =
    "CANVASREPLACEMENT0END CANVASREPLACEMENTX0END [[Note|Correct link]]";
  const model = await build([{ ...geometry, type: "text", text }]);
  const html = model.data.nodes[0]._contentHtml;
  assert.match(html, /CANVASREPLACEMENT0END CANVASREPLACEMENTX0END/);
  assert.match(
    html,
    /<a href="#" data-canvas-file="\/vault\/Note.md" data-subpath="">Correct link<\/a>/,
  );
  assert.equal((html.match(/<a /g) || []).length, 1);
});
