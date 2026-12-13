const { test, expect } = require("@playwright/test");
const file = (extra = {}) => ({
  id: "file",
  type: "file",
  file: "Note.md",
  x: 0,
  y: 0,
  width: 500,
  height: 380,
  ...extra,
});
async function render(page, nodes) {
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.acquireVsCodeApi = () => ({
      getState: () =>
        JSON.parse(localStorage.getItem("contentState") || "null"),
      setState: (state) =>
        localStorage.setItem("contentState", JSON.stringify(state)),
      postMessage: (m) => window.bridgeMessages.push(m),
    });
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => !!window.CanvasApp)).toBe(true);
  await page.evaluate(
    (nodes) =>
      window.postMessage(
        {
          type: "render",
          model: {
            data: { nodes, edges: [] },
            sourceData: { nodes, edges: [] },
          },
        },
        location.origin,
      ),
    nodes,
  );
}
test("embedded note editor saves only selected source section and retains block identifier", async ({
  page,
}) => {
  const original = "# Before\nKeep\n\nBody ^block\n\n# After\nKeep too";
  const start = original.indexOf("Body"),
    end = original.indexOf("\n# After");
  await render(page, [
    file({
      _mediaKind: "markdown",
      subpath: "#^block",
      _filePath: "/vault/Note.md",
      _fileText: "Body",
      _fileEditText: "Body ^block\n",
      _fileHtml: "<p>Body</p>",
      _originalFileText: original,
      _subpathStart: start,
      _subpathEnd: end,
      _fileVersion: 4,
    }),
  ]);
  await page.getByRole("button", { name: "Edit note", exact: true }).click();
  await page.locator(".canvas-note-editor").fill("Edited body ^block\n");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(page.locator(".canvas-note-editor")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeDisabled();
  const message = await page.evaluate(() =>
    window.bridgeMessages.find((m) => m.type === "editEmbeddedFile"),
  );
  expect(message.originalText).toBe(original);
  expect(message.text).toBe(
    original.slice(0, start) + "Edited body ^block\n" + original.slice(end),
  );
  expect(message.baseVersion).toBe(4);
  await page.evaluate(
    (id) =>
      window.postMessage(
        {
          type: "workspaceResult",
          requestId: id,
          ok: false,
          error: "File changed externally",
        },
        location.origin,
      ),
    message.requestId,
  );
  await expect(page.locator(".canvas-note-status")).toContainText(
    "changed externally",
  );
  await expect(page.locator(".canvas-note-editor")).toHaveValue(
    "Edited body ^block\n",
  );
  await expect(page.locator(".canvas-note-editor")).toBeEnabled();
});
test("web and media cards render interactive native controls and external navigation", async ({
  page,
}) => {
  await page.route("https://example.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<button>Remote control</button>",
    }),
  );
  await render(page, [
    {
      id: "web",
      type: "link",
      url: "https://example.com/",
      x: 0,
      y: 0,
      width: 400,
      height: 300,
    },
    file({
      id: "audio",
      file: "Sound.mp3",
      x: 500,
      _mediaKind: "audio",
      _mediaUri: "data:audio/mpeg;base64,",
    }),
  ]);
  await expect(page.locator("iframe.canvas-web-frame")).toHaveAttribute(
    "src",
    "https://example.com/",
  );
  await expect(page.locator("audio")).toHaveAttribute("controls", "");
  await page.getByRole("button", { name: "example.com", exact: true }).click();
  expect(
    await page.evaluate(
      () => window.bridgeMessages.find((m) => m.type === "openExternal").href,
    ),
  ).toBe("https://example.com/");
});
test("nested canvas includes readable labels and connecting edges", async ({
  page,
}) => {
  await render(page, [
    file({
      file: "Nested.canvas",
      _isCanvas: true,
      _canvasData: {
        nodes: [
          {
            id: "a",
            type: "text",
            text: "First note",
            x: 0,
            y: 0,
            width: 150,
            height: 100,
          },
          {
            id: "b",
            type: "file",
            file: "Second.md",
            x: 250,
            y: 0,
            width: 150,
            height: 100,
          },
        ],
        edges: [{ id: "e", fromNode: "a", toNode: "b" }],
      },
    }),
  ]);
  await expect(page.locator(".canvas-nested-preview text")).toHaveText([
    "First note",
    "Second.md",
  ]);
  await expect(page.locator(".canvas-nested-preview line")).toHaveCount(1);
});
test("Bases pinned view, search and view switching render actual result values", async ({
  page,
}) => {
  await render(page, [
    file({
      file: "Books.base",
      subpath: "#Reading",
      _mediaKind: "base",
      _baseData: {
        activeView: "Reading",
        views: [
          {
            name: "All",
            type: "list",
            columns: [{ key: "file.name", name: "File" }],
            rows: [
              { path: "A.md", values: { "file.name": "Alpha" } },
              { path: "B.md", values: { "file.name": "Beta" } },
            ],
          },
          {
            name: "Reading",
            type: "table",
            columns: [
              { key: "file.name", name: "Book" },
              { key: "status", name: "Status" },
            ],
            rows: [
              {
                path: "A.md",
                values: { "file.name": "Alpha", status: "Reading" },
              },
            ],
          },
        ],
      },
    }),
  ]);
  await expect(page.locator(".canvas-base-views")).toHaveValue("1");
  await expect(page.locator(".canvas-base-table")).toContainText("Reading");
  await page.locator(".canvas-base-views").selectOption("0");
  await expect(page.locator(".canvas-base-results")).toContainText("Beta");
  await page
    .getByRole("textbox", { name: "Search base results" })
    .fill("Alpha");
  await expect(page.locator(".canvas-base-results")).not.toContainText("Beta");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  expect(
    await page.evaluate(
      () => window.bridgeMessages.find((m) => m.type === "openFile").path,
    ),
  ).toBe("A.md");
  await page.locator(".canvas-base-views").selectOption("0");
  await page.getByRole("button", { name: "Pin view", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.CanvasApp.getData().nodes[0].subpath),
    )
    .toBe("#All");
  await page
    .getByRole("button", { name: "Show default view", exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => window.CanvasApp.getData().nodes[0].subpath),
    )
    .toBeUndefined();
  await expect(page.locator(".canvas-base-views")).toHaveValue("0");
});
test("group image background uses the saved repeat style", async ({ page }) => {
  await render(page, [
    {
      id: "g",
      type: "group",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      background: "texture.png",
      backgroundStyle: "repeat",
      _backgroundUri: "data:image/png;base64,AA==",
    },
  ]);
  await expect(page.locator('.node[data-node-id="g"]')).toHaveCSS(
    "background-repeat",
    "repeat",
  );
  await expect(page.locator('.node[data-node-id="g"]')).toHaveCSS(
    "background-size",
    "auto",
  );
});

// Generate a valid two-page PDF with local Helvetica content, independent of external services.
function samplePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>",
    null,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, label] of [
    [3, "First PDF page"],
    [5, "Second PDF page"],
  ]) {
    const stream = "BT /F1 18 Tf 30 100 Td (" + label + ") Tj ET";
    objects[index] =
      "<< /Length " +
      Buffer.byteLength(stream) +
      " >>\nstream\n" +
      stream +
      "\nendstream";
  }
  let pdf = "%PDF-1.4\n",
    offsets = [0];
  objects.forEach((obj, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += index + 1 + " 0 obj\n" + obj + "\nendobj\n";
  });
  const xref = Buffer.byteLength(pdf);
  pdf += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  offsets.slice(1).forEach((offset) => {
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  });
  pdf +=
    "trailer\n<< /Size " +
    (objects.length + 1) +
    " /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF";
  return Buffer.from(pdf);
}
test("PDF renderer loads a real local document, honors the page subpath and changes pages", async ({
  page,
}) => {
  await page.route("**/sample.pdf", (route) =>
    route.fulfill({ contentType: "application/pdf", body: samplePdf() }),
  );
  await render(page, [
    file({
      file: "sample.pdf",
      _mediaKind: "pdf",
      _mediaUri: "/sample.pdf",
      subpath: "#page=2",
    }),
  ]);
  await expect(page.locator(".canvas-pdf-controls")).toContainText("2 / 2", {
    timeout: 15000,
  });
  await expect
    .poll(() =>
      page.locator(".canvas-pdf-page").evaluate((canvas) => canvas.width),
    )
    .toBeGreaterThan(100);
  await page
    .getByRole("button", { name: "Previous page", exact: true })
    .click();
  await expect(page.locator(".canvas-pdf-controls")).toContainText("1 / 2");
  await expect
    .poll(() =>
      page.locator(".canvas-pdf-page").evaluate((canvas) => {
        const data = canvas
          .getContext("2d")
          .getImageData(0, 0, canvas.width, canvas.height).data;
        let dark = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i] < 100 && data[i + 3] > 0) dark++;
        return dark;
      }),
    )
    .toBeGreaterThan(100);
  await expect(page.locator(".canvas-pdf-page")).toHaveAttribute("data-rendered-page", "1");
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  const exported = await page.evaluate(async () => {
    window.CanvasWorkspace.perform = async () => ({ saved: "test.png" });
    async function whitePixels(privacy) {
      const image = await window.CanvasApp.exportPNG({
        area: "all",
        resolution: 1,
        privacy,
        logo: false,
      });
      const bitmap = await createImageBitmap(await (await fetch(image)).blob());
      const output = document.createElement("canvas");
      output.width = bitmap.width;
      output.height = bitmap.height;
      const context = output.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const bytes = context.getImageData(
        0,
        0,
        output.width,
        output.height,
      ).data;
      let count = 0;
      for (let index = 0; index < bytes.length; index += 4)
        if (
          bytes[index] > 240 &&
          bytes[index + 1] > 240 &&
          bytes[index + 2] > 240 &&
          bytes[index + 3] > 250
        )
          count++;
      // Sample inside the lower PDF page, below the separately rendered card title.
      const mediaPixels = context.getImageData(80, 240, 420, 120).data;
      const digest = await crypto.subtle.digest('SHA-256', mediaPixels);
      return { white: count, mediaHash: Array.from(new Uint8Array(digest)).join(',') };
    }
    return {
      normal: await whitePixels(false),
      privacy: await whitePixels(true),
    };
  });
  await expect(page.locator(".canvas-pdf-page")).toHaveAttribute("data-rendered-page", "2");
  expect(exported.normal.white, "PDF page pixels are exported").toBeGreaterThan(5000);
  expect(
    exported.privacy.white,
    "Text-only privacy preserves PDF media pixels",
  ).toBeGreaterThan(5000);
  expect(exported.privacy.mediaHash, "Privacy preserves the actual PDF image pixels").toBe(exported.normal.mediaHash);
});

test("embedded note drafts survive incoming renders and reload without adopting an external baseline", async ({
  page,
}) => {
  const initial = file({
    _mediaKind: "markdown",
    _filePath: "/vault/Note.md",
    _fileText: "Original",
    _fileEditText: "Original",
    _fileHtml: "<p>Original</p>",
    _originalFileText: "Original",
    _fileVersion: 1,
  });
  await render(page, [initial]);
  await page.getByRole("button", { name: "Edit note", exact: true }).click();
  await page.locator(".canvas-note-editor").fill("Unsaved draft");
  const external = {
    ...initial,
    _fileText: "External change",
    _fileEditText: "External change",
    _fileHtml: "<p>External change</p>",
    _originalFileText: "External change",
    _fileVersion: 2,
  };
  async function refresh() {
    await page.evaluate(
      (node) =>
        window.postMessage(
          {
            type: "render",
            model: {
              data: { nodes: [node], edges: [] },
              sourceData: { nodes: [node], edges: [] },
            },
          },
          location.origin,
        ),
      external,
    );
  }
  await refresh();
  await expect(page.locator(".canvas-note-editor")).toHaveValue(
    "Unsaved draft",
  );
  await expect(page.locator(".canvas-note-editor")).toHaveCount(1);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!window.CanvasApp)).toBe(true);
  await refresh();
  await expect(page.locator(".canvas-note-editor")).toHaveValue(
    "Unsaved draft",
  );
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  const message = await page.evaluate(() =>
    window.bridgeMessages.find((m) => m.type === "editEmbeddedFile"),
  );
  expect(message.originalText).toBe("Original");
  expect(message.baseVersion).toBe(1);
  expect(message.text).toBe("Unsaved draft");
  await page.evaluate(
    (id) =>
      window.postMessage(
        {
          type: "workspaceResult",
          requestId: id,
          ok: false,
          error: "File changed externally",
        },
        location.origin,
      ),
    message.requestId,
  );
  await expect(page.locator(".canvas-note-status")).toHaveText(
    "File changed externally",
  );
  await expect(page.locator(".canvas-note-editor")).toHaveValue(
    "Unsaved draft",
  );
});

test("inline PDF and media transclusions hydrate into working content inside Markdown cards", async ({
  page,
}) => {
  await page.route("**/sample.pdf", (route) =>
    route.fulfill({ contentType: "application/pdf", body: samplePdf() }),
  );
  await render(page, [
    file({
      _mediaKind: "markdown",
      _fileHtml:
        '<audio class="canvas-rich-interactive" controls src="data:audio/mpeg;base64,"></audio><section class="canvas-inline-pdf" data-canvas-pdf="/sample.pdf" data-subpath="#page=2"></section>',
      _fileText: "![[Sound.mp3]] ![[Paper.pdf#page=2]]",
    }),
  ]);
  await expect(page.locator("audio")).toHaveAttribute("controls", "");
  await expect(page.locator(".canvas-pdf-controls")).toContainText("2 / 2", {
    timeout: 15000,
  });
  await expect
    .poll(() =>
      page.locator(".canvas-pdf-page").evaluate((canvas) => canvas.width),
    )
    .toBeGreaterThan(100);
});

test("embedded save acknowledgement updates the live rehydrated editor after its own source refresh", async ({
  page,
}) => {
  const initial = file({
    _mediaKind: "markdown",
    _filePath: "/vault/Note.md",
    _fileText: "Original",
    _fileEditText: "Original",
    _fileHtml: "<p>Original</p>",
    _originalFileText: "Original",
    _fileVersion: 1,
  });
  await render(page, [initial]);
  await page.getByRole("button", { name: "Edit note", exact: true }).click();
  await page.locator(".canvas-note-editor").fill("Saved note");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  const message = await page.evaluate(() =>
    window.bridgeMessages.find((m) => m.type === "editEmbeddedFile"),
  );
  await page.evaluate(
    (node) =>
      window.postMessage(
        {
          type: "render",
          model: {
            data: { nodes: [node], edges: [] },
            sourceData: { nodes: [node], edges: [] },
          },
        },
        location.origin,
      ),
    {
      ...initial,
      _fileText: "Saved note",
      _fileEditText: "Saved note",
      _fileHtml: "<p>Saved note</p>",
      _originalFileText: "Saved note",
      _fileVersion: 2,
    },
  );
  await expect(page.locator(".canvas-note-editor")).toHaveValue("Saved note");
  await expect(page.locator(".canvas-note-editor")).toBeDisabled();
  await page.evaluate(
    (id) =>
      window.postMessage(
        { type: "workspaceResult", requestId: id, ok: true, version: 2 },
        location.origin,
      ),
    message.requestId,
  );
  await expect(page.locator(".canvas-note-editor")).toHaveCount(0);
  await expect(page.locator(".canvas-note-preview")).toHaveText("Saved note");
  await expect(page.locator(".canvas-note-actions")).toHaveCount(0);
  await page.getByRole("button", { name: "Edit note", exact: true }).click();
  await expect(page.locator(".canvas-note-editor")).toHaveValue("Saved note");
  await expect(page.locator(".canvas-note-editor")).toBeEnabled();
});

test("web card URL actions copy, validate and persist an edited address", async ({
  page,
}) => {
  await page.route("https://example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "Original" }),
  );
  await page.route("https://new.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "Changed" }),
  );
  await render(page, [
    {
      id: "web",
      type: "link",
      url: "https://example.com/",
      x: 0,
      y: 0,
      width: 600,
      height: 300,
    },
  ]);
  await page.getByRole("button", { name: "Copy URL", exact: true }).click();
  expect(
    await page.evaluate(
      () => window.bridgeMessages.find((m) => m.type === "clipboardCopy").text,
    ),
  ).toBe("https://example.com/");
  await page.getByRole("button", { name: "Change URL", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Web page URL" })
    .fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Save URL", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Change URL" })).toContainText(
    "HTTP or HTTPS",
  );
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes[0].url),
  ).toBe("https://example.com/");
  await page
    .getByRole("textbox", { name: "Web page URL" })
    .fill("https://new.example/changed");
  await page.getByRole("button", { name: "Save URL", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".canvas-web-frame")).toHaveAttribute(
    "src",
    "https://new.example/changed",
  );
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes[0].url),
  ).toBe("https://new.example/changed");
});
test("note narrowing actions select heading/block references and can restore the entire note", async ({
  page,
}) => {
  await render(page, [
    file({
      _mediaKind: "markdown",
      _fileText: "# Heading\nBody ^block",
      _originalFileText: "# Heading\nBody ^block",
      _fileHtml: "<h1>Heading</h1><p>Body</p>",
      _subpathOptions: [
        { type: "heading", label: "Heading", subpath: "#Heading" },
        { type: "block", label: "block", subpath: "#^block" },
      ],
    }),
  ]);
  await page
    .getByRole("button", { name: "Narrow to heading", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Heading", exact: true })
    .selectOption("#Heading");
  await page
    .getByRole("button", { name: "Apply reference", exact: true })
    .click();
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes[0].subpath),
  ).toBe("#Heading");
  await page
    .getByRole("button", { name: "Narrow to block", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Block", exact: true })
    .selectOption("#^block");
  await page
    .getByRole("button", { name: "Apply reference", exact: true })
    .click();
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes[0].subpath),
  ).toBe("#^block");
  await page
    .getByRole("button", { name: "Show entire note", exact: true })
    .click();
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes[0].subpath),
  ).toBeUndefined();
});
test("kanban group values matching JavaScript prototype keys remain ordinary columns", async ({
  page,
}) => {
  const names = ["constructor", "toString", "__proto__"];
  await render(page, [
    file({
      file: "Board.base",
      _mediaKind: "base",
      _baseData: {
        views: [
          {
            name: "Board",
            type: "kanban",
            groupBy: { property: "status" },
            columns: [{ key: "file.name", name: "File" }],
            rows: names.map((name, index) => ({
              path: "/vault/" + index + ".md",
              groupValue: name,
              values: { "file.name": "Note " + index },
            })),
          },
        ],
      },
    }),
  ]);
  await expect(page.locator(".canvas-base-column h4")).toHaveText(names);
  await expect(page.locator(".canvas-base-item")).toHaveCount(3);
});
