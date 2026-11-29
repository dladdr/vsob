const { test, expect } = require("@playwright/test");

test("rich-preview enrichment stays out of saved JSON while colliding user fields survive", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.acquireVsCodeApi = () => ({
      getState: () => null,
      setState() {},
      postMessage: (message) => window.bridgeMessages.push(message),
    });
  });
  await page.goto("/");
  const raw = {
    id: "a",
    type: "text",
    text: "[[Note]]",
    x: 0,
    y: 0,
    width: 240,
    height: 140,
    _baseData: { thirdParty: true },
  };
  await page.evaluate(
    (raw) =>
      window.postMessage(
        {
          type: "render",
          model: {
            sourceData: { nodes: [raw], edges: [] },
            data: {
              nodes: [
                {
                  ...raw,
                  _contentHtml: "<p>Private loaded preview</p>",
                  _originalFileText: "Loaded note contents",
                  _mediaKind: "markdown",
                  _baseData: { runtime: true },
                },
              ],
              edges: [],
            },
          },
        },
        location.origin,
      ),
    raw,
  );
  await expect(page.locator(".node")).toContainText("Private loaded preview");
  const box = await page.locator(".node").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 17,
    box.y + box.height / 2 + 20,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.bridgeMessages.filter((m) => m.type === "updateCanvas").length,
      ),
    )
    .toBeGreaterThan(0);
  const saved = await page.evaluate(
    () =>
      window.bridgeMessages.filter((m) => m.type === "updateCanvas").at(-1).data
        .nodes[0],
  );
  expect(saved._baseData).toEqual({ thirdParty: true });
  expect(saved).not.toHaveProperty("_contentHtml");
  expect(saved).not.toHaveProperty("_originalFileText");
  expect(saved).not.toHaveProperty("_mediaKind");
  expect(saved.text).toBe("[[Note]]");
});
