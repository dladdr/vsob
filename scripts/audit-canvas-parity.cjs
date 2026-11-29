// Start the production webview harness first: node tests/ui/server.cjs
// Run from the repository root after npm run build. These are diagnostic probes,
// not passing regression tests: they record the current behavior, including bugs.
// The original baseline is archived in docs/obsidian-canvas-probes.json. New
// observations go to test-results/ unless an explicit output path is supplied.
const root = require("node:path").resolve(__dirname, "..");
const { chromium, expect } = require("@playwright/test");
const fs = require("node:fs/promises");
const results = [];
const card = (id, text = "Original") => ({
  id,
  type: "text",
  x: 0,
  y: 0,
  width: 300,
  height: 140,
  text,
});
(async () => {
  const browser = await chromium.launch();
  try {
    async function pageFor(data) {
      const p = await browser.newPage({
        viewport: { width: 1100, height: 800 },
      });
      await p.addInitScript(() => {
        window.messages = [];
        window.acquireVsCodeApi = () => ({
          getState: () => null,
          setState() {},
          postMessage: (m) => window.messages.push(m),
        });
      });
      await p.goto("http://127.0.0.1:4173");
      await post(p, { data });
      await expect(p.locator(".node")).toHaveCount(data.nodes.length);
      return p;
    }
    async function post(p, model) {
      await p.evaluate(
        (model) =>
          new Promise((resolve) => {
            function h(e) {
              if (e.data.type === "render") {
                window.removeEventListener("message", h);
                resolve();
              }
            }
            window.addEventListener("message", h);
            window.postMessage({ type: "render", model }, location.origin);
          }),
        model,
      );
    }
    async function move(p, id, dx = 17, dy = 23) {
      const b = await p
        .locator('.node[data-node-id="' + id + '"]')
        .boundingBox();
      await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await p.mouse.down();
      await p.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, {
        steps: 3,
      });
      await p.mouse.up();
    }
    async function save(p) {
      await expect
        .poll(() =>
          p.evaluate(
            () =>
              window.messages.filter((m) => m.type === "updateCanvas").length,
          ),
        )
        .toBeGreaterThan(0);
      return p.evaluate(
        () =>
          window.messages.filter((m) => m.type === "updateCanvas").at(-1).data,
      );
    }
    {
      const n = { ...card("one"), _thirdParty: "keep-me", custom: "preserved" };
      const p = await pageFor({
        metadata: { keep: true },
        nodes: [n],
        edges: [],
      });
      await move(p, "one");
      const data = await save(p);
      results.push({
        id: "Q01",
        probe:
          "Move a node with root metadata and underscore-prefixed node data",
        observed: {
          rootMetadataRetained: !!data.metadata,
          underscoreNodeFieldRetained: "_thirdParty" in data.nodes[0],
          ordinaryNodeFieldRetained: data.nodes[0].custom === "preserved",
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({
        nodes: [
          card("one", "# Heading\n\nParagraph"),
          {
            ...card("two", ["```js", "const n = 1;", "```"].join("\n")),
            x: 400,
          },
        ],
        edges: [],
      });
      results.push({
        id: "Q02",
        probe: "Render standalone heading and fenced code text cards",
        observed: {
          headingElementCount: await p.locator("#nodes h1").count(),
          codeBlockCount: await p.locator("#nodes pre").count(),
          text: await p.locator("#nodes").innerText(),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({ nodes: [card("old")], edges: [] });
      await post(p, { error: "Invalid JSON", raw: "{broken" });
      await expect(p.locator("#status")).toHaveText("Invalid JSON");
      await p.mouse.dblclick(600, 450);
      const editor = p.locator("textarea");
      const count = await editor.count();
      let emitted = null;
      if (count) {
        await editor.fill("New card after error");
        await editor.press("Control+Enter");
        emitted = await save(p);
      }
      results.push({
        id: "Q03",
        probe: "Valid canvas becomes invalid, then double-click its empty area",
        observed: {
          editableDespiteError: count > 0,
          emittedNodeIds: emitted?.nodes.map((n) => n.id),
          staleOriginalNodeIncluded: emitted?.nodes.some((n) => n.id === "old"),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({ nodes: [card("one")], edges: [] });
      await p.locator(".node").dblclick();
      await p.locator("textarea").fill("Local edit");
      await post(p, {
        data: {
          nodes: [
            card("one", "External edit"),
            { ...card("external-added", "Added externally"), x: 450 },
          ],
          edges: [],
        },
      });
      await p.locator("textarea").press("Control+Enter");
      const conflictShown = await p.getByRole('button', { name: 'Copy draft', exact: true }).count() > 0;
      const data = conflictShown ? null : await save(p);
      results.push({
        id: "Q04",
        probe:
          "External model arrives during text editing, then finish local edit",
        observed: {
          conflictShown,
          savedText: data?.nodes[0].text,
          externalTextRetained: data?.nodes[0].text === "External edit",
          externalAddedNodeRetained: data?.nodes.some(
            (n) => n.id === "external-added",
          ),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({
        nodes: [card("one", "[Open project](https://github.com/dladdr/vsob)")],
        edges: [],
      });
      const a = p.locator(".node a");
      const rect = await a.boundingBox();
      await p.keyboard.down("Control");
      await p.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await p.keyboard.up("Control");
      results.push({
        id: "Q05",
        probe: "Ctrl-click an inline Markdown hyperlink using real hit testing",
        observed: {
          openExternalMessages: await p.evaluate(
            () =>
              window.messages.filter((m) => m.type === "openExternal").length,
          ),
          pointerEvents: await a.evaluate(
            (e) => getComputedStyle(e).pointerEvents,
          ),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({
        nodes: [
          {
            id: "link",
            type: "link",
            x: 0,
            y: 0,
            width: 300,
            height: 140,
            url: "https://obsidian.md",
          },
        ],
        edges: [],
      });
      await p.locator(".node").click({ modifiers: ["Control"] });
      results.push({
        id: "Q06",
        probe: "Ctrl-click a native link card using real hit testing",
        observed: {
          openExternalMessages: await p.evaluate(
            () =>
              window.messages.filter((m) => m.type === "openExternal").length,
          ),
          displayedText: await p.locator(".node").innerText(),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({ nodes: [card("one")], edges: [] });
      await p.evaluate(() => new Promise(resolve => {
        const received = event => {
          if (event.data.type !== 'clipboardContent') return;
          window.removeEventListener('message', received);
          resolve();
        };
        window.addEventListener('message', received);
        window.postMessage(
          { type: "clipboardContent", text: "A pasted plain-text note" },
          location.origin,
        );
      }));
      results.push({
        id: "Q07",
        probe: "Extension bridge returns a plain-text clipboard payload",
        observed: { newCardsCreated: (await p.locator(".node").count()) - 1 },
      });
      await p.close();
    }
    {
      const p = await browser.newPage();
      const response = await p.request.post("http://127.0.0.1:4173/model", {
        data: "null",
        headers: { "Content-Type": "text/plain" },
      });
      results.push({
        id: "Q08",
        probe: "Build a model from valid JSON null instead of a canvas object",
        observed: {
          httpStatus: response.status(),
          body: await response.text(),
        },
      });
      await p.close();
    }
    {
      const nodes = [
        {
          id: "outer",
          type: "group",
          label: "Outer",
          x: 0,
          y: 0,
          width: 500,
          height: 400,
        },
        {
          id: "inner",
          type: "group",
          label: "Inner",
          x: 40,
          y: 40,
          width: 300,
          height: 250,
        },
        { ...card("child", "Child"), x: 80, y: 100, width: 100, height: 80 },
      ];
      const p = await pageFor({ nodes, edges: [] });
      const label = p.locator(".group-label").filter({ hasText: "Outer" });
      const b = await label.boundingBox();
      await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await p.mouse.down();
      await p.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 70, {
        steps: 3,
      });
      await p.mouse.up();
      const d = await save(p);
      results.push({
        id: "Q09",
        probe: "Drag the outer group containing an inner group and a card",
        observed: {
          positions: d.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y })),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({
        nodes: [
          {
            id: "group",
            type: "group",
            label: "Group",
            x: 0,
            y: 0,
            width: 300,
            height: 200,
          },
          { ...card("card"), x: 500 },
        ],
        edges: [{ id: "edge", fromNode: "group", toNode: "card" }],
      });
      await p.locator(".group-label").click();
      await p.keyboard.press("Delete");
      const d = await save(p);
      results.push({
        id: "Q10",
        probe: "Delete a group with an imported connection",
        observed: {
          nodeIds: d.nodes.map((n) => n.id),
          edges: d.edges,
          visibleEdgeElements: await p.locator(".edge-group").count(),
        },
      });
      await p.close();
    }
    {
      const p = await pageFor({
        nodes: [
          {
            id: "file",
            type: "file",
            file: "note.md",
            x: 0,
            y: 0,
            width: 300,
            height: 140,
            _filePath: "/tmp/note.md",
            _fileText: "Preview note",
          },
        ],
        edges: [],
      });
      await p.locator(".node").click({ modifiers: ["Control"] });
      results.push({
        id: "Q11",
        probe: "Ctrl-click an enriched Markdown file card",
        observed: {
          openFileMessages: await p.evaluate(
            () => window.messages.filter((m) => m.type === "openFile").length,
          ),
        },
      });
      await p.close();
    }
    {
      const text = Array.from(
        { length: 40 },
        (_, i) => `- [ ] Long note line ${i + 1}`,
      ).join("\n");
      const p = await pageFor({ nodes: [card("long", text)], edges: [] });
      await p.locator(".node").click();
      const content = p.locator(".node-preview");
      const before = await p
        .locator("#stage")
        .evaluate((el) => el.style.transform);
      await p.mouse.wheel(0, 120);
      await expect
        .poll(async () => (await content.evaluate(el => el.scrollTop)) > 0 ||
          (await p.locator('#stage').evaluate(el => el.style.transform)) !== before)
        .toBe(true);
      results.push({
        id: "Q12",
        probe: "Wheel over the overflowing content of a selected card",
        observed: {
          overflow: await content.evaluate(
            (el) => el.scrollHeight > el.clientHeight,
          ),
          contentScrollTop: await content.evaluate((el) => el.scrollTop),
          viewportPanned:
            (await p.locator("#stage").evaluate((el) => el.style.transform)) !==
            before,
        },
      });
      await p.close();
    }
    const outputPath = require('node:path').resolve(process.argv[2] || root + '/test-results/obsidian-canvas-probes.json');
    await fs.mkdir(require('node:path').dirname(outputPath), { recursive: true });
    await fs.writeFile(
      outputPath,
      JSON.stringify(results, null, 2) + "\n",
    );
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
