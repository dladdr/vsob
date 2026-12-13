const { test, expect } = require("@playwright/test");
const card = (type = "text") => ({
  id: "a",
  type,
  text: "Current card",
  file: "old.md",
  _thirdParty: { keep: true },
  x: 0,
  y: 0,
  width: 240,
  height: 140,
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.acquireVsCodeApi = () => ({
      getState: () => null,
      setState() {},
      postMessage(message) {
        window.bridgeMessages.push(message);
        if (message.type === "updateCanvas")
          setTimeout(
            () =>
              window.postMessage(
                {
                  type: "saved",
                  requestId: message.requestId,
                  version: (message.baseVersion || 1) + 1,
                  model: { data: message.data, sourceData: message.data },
                },
                "*",
              ),
            0,
          );
      },
    });
  });
  await page.goto("/");
  await page.evaluate(() => window.CanvasApp.showTools());
  await expect(
    page.getByRole("button", { name: "Add files", exact: true }),
  ).toBeVisible();
});
async function render(page, node = card()) {
  await page.evaluate(
    (node) =>
      window.postMessage(
        {
          type: "render",
          version: 1,
          model: {
            data: { nodes: [node], edges: [] },
            sourceData: { nodes: [node], edges: [] },
          },
        },
        "*",
      ),
    node,
  );
  await expect(page.locator('.node[data-node-id="a"]')).toBeVisible();
}
async function request(page, action) {
  await expect
    .poll(() =>
      page.evaluate(
        (action) =>
          window.bridgeMessages.filter(
            (message) =>
              message.type === "workspaceRequest" && message.action === action,
          ).length,
        action,
      ),
    )
    .toBe(1);
  return page.evaluate(
    (action) =>
      window.bridgeMessages.find(
        (message) =>
          message.type === "workspaceRequest" && message.action === action,
      ),
    action,
  );
}
async function response(page, req, value) {
  await page.evaluate((message) => window.postMessage(message, "*"), {
    type: "workspaceResult",
    requestId: req.requestId,
    action: req.action,
    ok: true,
    ...value,
  });
}

test("file picker imports selected files using the host response and preserves existing card metadata", async ({
  page,
}) => {
  await render(page);
  await page.getByRole("button", { name: "Add files", exact: true }).click();
  const req = await request(page, "pickFiles");
  await response(page, req, {
    nodes: [{ ...card("file"), id: "picked", file: "new.md" }],
  });
  await expect(page.locator(".node")).toHaveCount(2);
  const data = await page.evaluate(() => window.CanvasApp.getData());
  expect(data.nodes.find((node) => node.id === "a")._thirdParty).toEqual({
    keep: true,
  });
  expect(data.nodes.some((node) => node.file === "new.md")).toBe(true);
});

test("replacing a file keeps its geometry and third-party underscore properties", async ({
  page,
}) => {
  await render(page, { ...card("file"), _fileText: "stale old preview" });
  await page.locator('.node[data-node-id="a"]').click();
  await page.getByRole("button", { name: "Replace file", exact: true }).click();
  const req = await request(page, "swapFile");
  await response(page, req, {
    nodeId: "a",
    nodes: [{ ...card("file"), file: "replacement.md" }],
  });
  await expect
    .poll(() => page.evaluate(() => window.CanvasApp.getData().nodes[0].file))
    .toBe("replacement.md");
  const node = await page.evaluate(() => window.CanvasApp.getData().nodes[0]);
  expect(node._thirdParty).toEqual({ keep: true });
  expect(node.x).toBe(0);
  expect(node.width).toBe(240);
});

test("web card creation validates and imports a URL through visible controls", async ({
  page,
}) => {
  await render(page);
  await page.getByRole("button", { name: "Add web page", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Web page URL" })
    .fill("https://example.com/docs");
  await page.getByRole("button", { name: "Add web card", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.CanvasApp.getData().nodes.some(
          (node) =>
            node.type === "link" && node.url === "https://example.com/docs",
        ),
      ),
    )
    .toBe(true);
});

test("read-only setting blocks import controls and drag-drop mutations", async ({
  page,
}) => {
  await render(page);
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { readOnly: true } },
      "*",
    ),
  );
  await expect(
    page.getByRole("button", { name: "Add files", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.setData("text/uri-list", "https://example.com");
    document.body.dispatchEvent(
      new DragEvent("drop", { bubbles: true, dataTransfer: transfer }),
    );
  });
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes.length),
  ).toBe(1);
});

test("conversion flushes current edits before asking the host to create a note", async ({
  page,
}) => {
  await render(page);
  await page.locator(".node").dblclick();
  await page.locator("textarea.node-text-editor").fill("Latest typing");
  await page.locator("textarea.node-text-editor").press("Control+Enter");
  await page.locator(".node").click();
  await page
    .getByRole("button", { name: "Convert to note", exact: true })
    .click();
  const req = await request(page, "createNote");
  const messages = await page.evaluate(() => window.bridgeMessages);
  const savedIndex = messages.findIndex(
    (message) => message.type === "updateCanvas",
  );
  expect(savedIndex).toBeGreaterThanOrEqual(0);
  expect(savedIndex).toBeLessThan(
    messages.findIndex((message) => message.requestId === req.requestId),
  );
  await response(page, req, {
    nodeId: "a",
    file: "new-note.md",
    text: "Latest typing",
  });
  await expect
    .poll(() => page.evaluate(() => window.CanvasApp.getData().nodes[0].type))
    .toBe("file");
});

test("group background picker and layout controls preserve third-party fields", async ({
  page,
}) => {
  await render(page, { ...card("group"), label: "Background group" });
  const box = await page.locator('.node[data-node-id="a"]').boundingBox();
  await page.mouse.click(box.x + 40, box.y + 4);
  await page
    .getByRole("button", { name: "Group background", exact: true })
    .click();
  await page.getByRole("button", { name: "Choose image", exact: true }).click();
  const req = await request(page, "pickBackground");
  await response(page, req, { background: "images/background.png" });
  await expect
    .poll(() =>
      page.evaluate(() => window.CanvasApp.getData().nodes[0].background),
    )
    .toBe("images/background.png");
  await page
    .getByRole("combobox", { name: "Background layout" })
    .selectOption("repeat");
  await expect
    .poll(() =>
      page.evaluate(() => window.CanvasApp.getData().nodes[0].backgroundStyle),
    )
    .toBe("repeat");
  expect(
    await page.evaluate(() => window.CanvasApp.getData().nodes[0]._thirdParty),
  ).toEqual({ keep: true });
  await page.getByRole("button", { name: "Remove image", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.CanvasApp.getData().nodes[0].background),
    )
    .toBeUndefined();
});
