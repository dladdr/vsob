const { test, expect } = require("@playwright/test");
const item = (id, x, y, width = 140, height = 100) => ({
  id,
  type: "text",
  text: id,
  x,
  y,
  width,
  height,
});
const card = (page, id) => page.locator(`.node[data-node-id="${id}"]`);
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.acquireVsCodeApi = () => ({
      getState: () => JSON.parse(localStorage.getItem("webviewState") || "{}"),
      setState: (s) => localStorage.setItem("webviewState", JSON.stringify(s)),
      postMessage: (m) => {
        window.bridgeMessages.push(m);
        if (m.type === "workspaceRequest")
          queueMicrotask(() =>
            window.postMessage(
              {
                type: "workspaceResult",
                requestId: m.requestId,
                ok: true,
                cancelled: true,
              },
              location.origin,
            ),
          );
      },
    });
  });
});
async function render(page, data) {
  await page.goto("/");
  const response = await page.request.post("/model", {
    data: JSON.stringify(data),
  });
  const model = await response.json();
  await page.evaluate(
    (model) => window.postMessage({ type: "render", model }, location.origin),
    model,
  );
  await expect(page.locator("#nodes>.node")).toHaveCount(data.nodes.length);
  await page.evaluate(() => window.CanvasApp.showTools());
  await expect(page.locator("#canvas-controls")).toBeVisible();
}
async function data(page) {
  return page.evaluate(() => window.CanvasApp.getData());
}
async function select(page, ids) {
  for (let i = 0; i < ids.length; i++)
    await card(page, ids[i]).click({ modifiers: i ? ["Shift"] : [] });
}
async function drag(page, id, dx, dy, modifiers = []) {
  const box = await card(page, id).boundingBox();
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + dx,
    box.y + box.height / 2 + dy,
    { steps: 8 },
  );
  await page.mouse.up();
  for (const key of modifiers) await page.keyboard.up(key);
}

test("select all, keyboard nudge, and Delete selected connection use actual keyboard input", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0), item("b", 300, 100)],
    edges: [{ id: "e", fromNode: "a", toNode: "b" }],
  });
  await page.keyboard.press("Control+a");
  await expect(page.locator(".node-selected")).toHaveCount(2);
  await page.keyboard.press("Shift+ArrowRight");
  expect((await data(page)).nodes.map((n) => n.x)).toEqual([10, 310]);
  await page
    .locator(".edge-hit")
    .click({ position: { x: 30, y: 0 }, force: true });
  await page.evaluate(() => window.CanvasApp.selectEdge("e"));
  await page.keyboard.press("Delete");
  expect((await data(page)).edges).toEqual([]);
});

test("Alt-drag duplicates while Shift-drag locks one axis", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0)] });
  await drag(page, "a", 170, 40, ["Alt"]);
  let current = await data(page);
  expect(current.nodes).toHaveLength(2);
  expect(current.nodes.find((n) => n.id === "a")).toMatchObject({ x: 0, y: 0 });
  const copied = current.nodes.find((n) => n.id !== "a");
  expect(copied).toMatchObject({ x: 170, y: 40 });
  await drag(page, copied.id, 75, 20, ["Shift"]);
  current = await data(page);
  expect(current.nodes.find((n) => n.id === copied.id)).toMatchObject({
    x: 245,
    y: 40,
  });
});

test("layout actions align, distribute, arrange grid, and serialize custom colors", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0), item("b", 300, 70), item("c", 600, 200)],
  });
  await page.keyboard.press("Control+a");
  await page.locator("#canvas-layout").selectOption("top");
  expect((await data(page)).nodes.map((n) => n.y)).toEqual([0, 0, 0]);
  await page.locator("#canvas-layout").selectOption("grid");
  const arranged = (await data(page)).nodes;
  expect(arranged[1].x).toBe(arranged[0].x + 170);
  expect(arranged[2].y).toBe(arranged[0].y + 130);
  await page.locator("#canvas-custom-color").fill("#1279ab");
  expect((await data(page)).nodes.every((n) => n.color === "#1279ab")).toBe(
    true,
  );
});

test("group selection creates a containing group and group ports support connections", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0), item("b", 240, 50)] });
  await page.keyboard.press("Control+a");
  await page.locator('[data-action="group"]').click();
  const current = await data(page),
    group = current.nodes.find((n) => n.type === "group");
  expect(group).toMatchObject({ x: -30, y: -50, width: 440, height: 230 });
  expect(current.nodes[0].id).toBe(group.id);
  await expect(card(page, group.id).locator(".connection-port")).toHaveCount(4);
});

test("resize snaps to other edges, Space bypasses and Shift preserves aspect ratio", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0, 100, 100), item("b", 300, 300, 100, 100)],
  });
  await card(page, "a").click();
  const box = await card(page, "a").boundingBox();
  await page.mouse.move(box.x + box.width, box.y + box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + 297, box.y + 297, { steps: 6 });
  await expect(page.locator("#snap-guides line")).not.toHaveCount(0);
  await page.mouse.up();
  expect((await data(page)).nodes.find((n) => n.id === "a")).toMatchObject({
    width: 300,
    height: 300,
  });
  await expect(page.locator("#snap-guides>*")).toHaveCount(0);
  const resized = await card(page, "a").boundingBox();
  await page.keyboard.down("Shift");
  await page.mouse.move(resized.x + resized.width, resized.y + resized.height);
  await page.mouse.down();
  await page.mouse.move(resized.x + 350, resized.y + 320, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const a = (await data(page)).nodes.find((n) => n.id === "a");
  expect(a.width).toBe(a.height);
});

test("grid snapping and temporary bypass affect real dragging", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0)] });
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { grid: true, gridSize: 20 } },
      location.origin,
    ),
  );
  await drag(page, "a", 33, 47);
  expect((await data(page)).nodes[0]).toMatchObject({ x: 40, y: 40 });
  const b = await card(page, "a").boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.keyboard.down("Space");
  await page.mouse.move(b.x + b.width / 2 + 13, b.y + b.height / 2 + 17, {
    steps: 5,
  });
  await page.mouse.up();
  await page.keyboard.up("Space");
  expect((await data(page)).nodes[0]).toMatchObject({ x: 53, y: 57 });
});

test("read-only blocks keyboard, paste, card editing, dragging and programmatic mutations but allows navigation", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0)] });
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { readOnly: true } },
      location.origin,
    ),
  );
  await drag(page, "a", 100, 100);
  await page.keyboard.press("Delete");
  await card(page, "a").dblclick();
  await expect(page.locator(".node-text-editor")).toHaveCount(0);
  await page.evaluate(() => {
    window.postMessage(
      { type: "clipboardContent", text: "blocked" },
      location.origin,
    );
    window.CanvasApp.mutate((d) => (d.nodes = []));
  });
  expect((await data(page)).nodes).toHaveLength(1);
  expect((await data(page)).nodes[0]).toMatchObject({ x: 0, y: 0 });
  const before = await page.locator("#stage").getAttribute("style");
  await page.locator('[data-action="zoom-in"]').click();
  expect(await page.locator("#stage").getAttribute("style")).not.toBe(before);
  await expect(page.locator('[data-action="group"]')).toBeDisabled();
});

test("fit selection, reset, group navigation and Help controls work", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      item("a", 0, 0),
      {
        id: "group",
        type: "group",
        label: "Far group",
        x: 1000,
        y: 800,
        width: 300,
        height: 200,
      },
    ],
  });
  await card(page, "a").click();
  await page.keyboard.press("Shift+Digit2");
  const fitted = await page.evaluate(() => window.CanvasApp.getViewport());
  expect(fitted.scale).toBeGreaterThan(1);
  await page.locator('[data-action="reset"]').click();
  expect(await page.evaluate(() => window.CanvasApp.getViewport().scale)).toBe(
    1,
  );
  await page.locator("#canvas-jump-group").selectOption("group");
  expect(await page.evaluate(() => window.CanvasApp.getSelectedIds())).toEqual([
    "group",
  ]);
  await page.locator('[data-action="help"]').click();
  await expect(page.locator("#canvas-help")).toBeVisible();
  await expect(page.locator("#canvas-help")).toContainText("Shift-resize");
});

test("PNG export produces real pixels, exact host payload, viewport dimensions and privacy differences", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      { ...item("a", 0, 0, 250, 120), text: "A private piece of text" },
      { ...item("b", 330, 220), color: "4" },
    ],
    edges: [
      { id: "e", fromNode: "a", toNode: "b", label: "Private connection" },
    ],
  });
  const images = await page.evaluate(async () => {
    const normal = await window.CanvasApp.exportPNG({
      area: "all",
      resolution: 1,
      privacy: false,
      logo: true,
    });
    const privacy = await window.CanvasApp.exportPNG({
      area: "all",
      resolution: 1,
      privacy: true,
      logo: false,
    });
    const viewport = await window.CanvasApp.exportPNG({
      area: "viewport",
      resolution: 2,
      privacy: true,
    });
    const bitmap = await createImageBitmap(
      await (await fetch(viewport)).blob(),
    );
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    const pixels = canvas
      .getContext("2d")
      .getImageData(0, 0, bitmap.width, bitmap.height).data;
    return {
      normal,
      privacy,
      width: bitmap.width,
      height: bitmap.height,
      view: window.CanvasApp.getViewport(),
      distinct: new Set(Array.from(pixels).filter((_, i) => i % 4 !== 3)).size,
      messages: window.bridgeMessages.filter((m) => m.action === "exportPNG"),
    };
  });
  expect(images.normal).toMatch(/^data:image\/png;base64,iVBOR/);
  expect(images.normal).not.toBe(images.privacy);
  expect(images.width).toBe(images.view.width * 2);
  expect(images.height).toBe(images.view.height * 2);
  expect(images.distinct).toBeGreaterThan(5);
  expect(images.messages).toHaveLength(3);
  expect(images.messages[0].data).toBe(images.normal);
});

test("multi-selection resize scales every selected card and keeps geometry integral", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0, 100, 100), item("b", 200, 0, 100, 100)],
  });
  await page.keyboard.press("Control+a");
  const box = await card(page, "b").boundingBox();
  await page.mouse.move(box.x + box.width, box.y + box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 150, box.y + box.height + 50, {
    steps: 8,
  });
  await page.mouse.up();
  const current = (await data(page)).nodes;
  expect(
    current.map((n) => ({ x: n.x, width: n.width, height: n.height })),
  ).toEqual([
    { x: 0, width: 150, height: 150 },
    { x: 300, width: 150, height: 150 },
  ]);
  expect(
    current.every((n) =>
      ["x", "y", "width", "height"].every((k) => Number.isInteger(n[k])),
    ),
  ).toBe(true);
});

test("connection endpoint drag reconnects, follow navigates, and dropping on canvas disconnects", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0), item("b", 320, 0), item("c", 320, 250)],
    edges: [{ id: "e", fromNode: "a", toNode: "b" }],
  });
  await page.evaluate(() => window.CanvasApp.selectEdge("e"));
  const endpoint = page.getByRole("button", { name: "Reconnect to endpoint" });
  await expect(endpoint).toBeVisible();
  let box = await endpoint.boundingBox(),
    target = await card(page, "c").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 5, target.y + target.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  expect((await data(page)).edges[0]).toMatchObject({
    toNode: "c",
    toSide: "left",
  });
  const before = await page.evaluate(() => window.CanvasApp.getViewport());
  await page.getByRole("button", { name: "Follow end", exact: true }).click();
  expect(await page.evaluate(() => window.CanvasApp.getViewport())).not.toEqual(
    before,
  );
  await page.getByRole("button", { name: "Close canvas tools" }).click();
  await page.evaluate(() => {
    window.CanvasApp.fit();
    window.CanvasApp.selectEdge("e");
  });
  box = await page
    .getByRole("button", { name: "Reconnect to endpoint" })
    .boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(950, 300, { steps: 8 });
  await page.mouse.up();
  expect((await data(page)).edges).toEqual([]);
});

test("drag-created group uses drawn dimensions; auto-size grows a clipped Markdown card", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      {
        ...item("a", 0, 0, 200, 60),
        text: Array.from({ length: 14 }, (_, i) => "- Long item " + i).join(
          "\n",
        ),
      },
    ],
  });
  await card(page, "a").click();
  await page.locator('[data-action="autosize"]').click();
  expect((await data(page)).nodes[0].height).toBeGreaterThan(200);
  await page.locator('[data-action="draw-group"]').click();
  await page.mouse.move(600, 250);
  await page.mouse.down();
  await page.mouse.move(900, 500, { steps: 8 });
  await page.mouse.up();
  const group = (await data(page)).nodes.find((n) => n.type === "group");
  expect(group.width).toBe(300);
  expect(group.height).toBe(250);
  await expect(page.locator(".canvas-group-draft")).toHaveCount(0);
});

test("Space/right drag pan, Shift-wheel maps horizontally, and settings expose persistence and label visibility", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0)] });
  let before = await page.evaluate(() => window.CanvasApp.getViewport());
  await page.keyboard.down("Space");
  await page.mouse.move(700, 300);
  await page.mouse.down();
  await page.mouse.move(750, 330, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  let after = await page.evaluate(() => window.CanvasApp.getViewport());
  expect(after.panX - before.panX).toBe(50);
  expect(after.panY - before.panY).toBe(30);
  before = after;
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 80);
  await page.keyboard.up("Shift");
  await expect
    .poll(() => page.evaluate(() => window.CanvasApp.getViewport().panX))
    .toBe(before.panX - 80);
  expect(await page.evaluate(() => window.CanvasApp.getViewport().panY)).toBe(
    before.panY,
  );
  await page.locator('[data-action="settings"]').click();
  await page.locator('#canvas-settings [name="showLabels"]').uncheck();
  await expect(page.locator("body")).toHaveClass(/canvas-hide-labels/);
  expect(
    await page.evaluate(
      () =>
        window.bridgeMessages.filter((m) => m.type === "updateSettings").at(-1)
          .settings.showLabels,
    ),
  ).toBe(false);
  await page.locator("#canvas-settings button").click();
});

test("nonstandard palette choices save portable hex colors on cards and connections", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0), item("b", 320, 100)],
    edges: [{ id: "e", fromNode: "a", toNode: "b" }],
  });
  await card(page, "a").click();
  await page.locator('#node-toolbar [data-action="color"]').click();
  await page.locator('#color-picker [data-color="7"]').click();
  expect((await data(page)).nodes.find((n) => n.id === "a").color).toBe(
    "#027aff",
  );
  await page.evaluate(() => window.CanvasApp.selectEdge("e"));
  await page.locator('#edge-toolbar [data-action="color"]').click();
  await page.locator('#edge-color-picker [data-color="8"]').click();
  expect((await data(page)).edges[0].color).toBe("#fa99cd");
});

test("keyboard nudge carries contained cards and nested groups exactly once", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      {
        id: "outer",
        type: "group",
        x: 0,
        y: 0,
        width: 500,
        height: 400,
        label: "Outer",
      },
      {
        id: "inner",
        type: "group",
        x: 40,
        y: 40,
        width: 250,
        height: 200,
        label: "Inner",
      },
      item("child", 80, 80),
    ],
  });
  await card(page, "outer").locator(".group-label").click();
  expect(await page.evaluate(() => window.CanvasApp.getSelectedIds())).toEqual([
    "outer",
  ]);
  await page.keyboard.press("Shift+ArrowRight");
  expect((await data(page)).nodes.map((n) => n.x)).toEqual([10, 50, 90]);
});

test("layout alignment carries nested group contents without moving them twice", async ({
  page,
}) => {
  await render(page, {
    nodes: [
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
        width: 250,
        height: 200,
      },
      item("child", 80, 80),
      item("reference", 700, 0),
    ],
  });
  await card(page, "outer").locator(".group-label").click();
  await card(page, "reference").click({ modifiers: ["Shift"] });
  await page.locator("#canvas-layout").selectOption("right");
  const positions = Object.fromEntries(
    (await data(page)).nodes.map((n) => [n.id, n.x]),
  );
  expect(positions).toEqual({
    outer: 340,
    inner: 380,
    child: 420,
    reference: 700,
  });
});

test("configured reference modifier opens links without triggering duplicate drag", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      { ...item("a", 0, 0, 260, 100), text: "[Example](https://example.com)" },
    ],
  });
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { modifierKey: "alt" } },
      location.origin,
    ),
  );
  await card(page, "a")
    .locator("a")
    .click({ modifiers: ["Alt"] });
  await card(page, "a")
    .locator("a")
    .dispatchEvent("click", { ctrlKey: true, bubbles: true });
  expect(
    await page.evaluate(() =>
      window.bridgeMessages
        .filter((m) => m.type === "openExternal")
        .map((m) => m.href),
    ),
  ).toEqual(["https://example.com"]);
  expect((await data(page)).nodes).toHaveLength(1);
});

test("enabling read-only on a pristine canvas with omitted arrays needs no recovery conflict", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0)] });
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { readOnly: true } },
      location.origin,
    ),
  );
  await expect(page.locator("body")).toHaveClass(/canvas-read-only/);
  await expect(page.locator("#status")).not.toContainText("draft");
  expect(
    await page.evaluate(() => window.CanvasApp.getState().recoveryDraft),
  ).toBeUndefined();
});

test("PNG export includes local group background pixels for cover, ratio and repeat, and preserves them in privacy mode", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      {
        id: "group",
        type: "group",
        x: 0,
        y: 0,
        width: 200,
        height: 150,
        label: "Private",
        backgroundStyle: "cover",
      },
    ],
  });
  const samples = await page.evaluate(async () => {
    window.CanvasWorkspace.perform = async () => ({ saved: "test.png" });
    const texture = document.createElement("canvas");
    texture.width = 40;
    texture.height = 20;
    const paint = texture.getContext("2d");
    paint.fillStyle = "#e71129";
    paint.fillRect(0, 0, 40, 20);
    const uri = texture.toDataURL("image/png"),
      element = window.CanvasApp.getNodeElement("group");
    async function pixel(url, x, y) {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const c = document.createElement("canvas");
      c.width = bitmap.width;
      c.height = bitmap.height;
      c.getContext("2d").drawImage(bitmap, 0, 0);
      return [...c.getContext("2d").getImageData(x, y, 1, 1).data];
    }
    const result = {};
    for (const style of ["cover", "ratio", "repeat"]) {
      window.CanvasApp.updateNode("group", { backgroundStyle: style });
      const current = window.CanvasApp.getNodeElement("group");
      current.style.backgroundImage = `url(${uri})`;
      current.style.backgroundSize =
        style === "ratio" ? "contain" : style === "repeat" ? "auto" : "cover";
      current.style.backgroundRepeat =
        style === "repeat" ? "repeat" : "no-repeat";
      const normal = await window.CanvasApp.exportPNG({
        area: "all",
        resolution: 1,
        privacy: false,
      });
      const privacy = await window.CanvasApp.exportPNG({
        area: "all",
        resolution: 1,
        privacy: true,
      });
      result[style] = {
        center: await pixel(normal, 140, 115),
        corner: await pixel(normal, 45, 45),
        privacy: await pixel(privacy, 140, 115),
      };
    }
    return result;
  });
  for (const style of ["cover", "ratio", "repeat"]) {
    expect(samples[style].center).toEqual([231, 17, 41, 255]);
    expect(samples[style].privacy).toEqual([231, 17, 41, 255]);
  }
  expect(samples.cover.corner).toEqual([231, 17, 41, 255]);
  expect(samples.repeat.corner).toEqual([231, 17, 41, 255]);
  expect(samples.ratio.corner).not.toEqual([231, 17, 41, 255]);
});

test("justify fills the full selected bounds in the chosen dimension", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 20, 180, 100), item("b", 300, 200, 100, 200)],
  });
  await page.keyboard.press("Control+a");
  await page.locator("#canvas-layout").selectOption("justify-x");
  let nodes = (await data(page)).nodes;
  expect(nodes.map((n) => ({ x: n.x, width: n.width }))).toEqual([
    { x: 0, width: 400 },
    { x: 0, width: 400 },
  ]);
  expect(nodes.map((n) => n.y)).toEqual([20, 200]);
  await page.locator("#canvas-layout").selectOption("justify-y");
  nodes = (await data(page)).nodes;
  expect(nodes.map((n) => ({ y: n.y, height: n.height }))).toEqual([
    { y: 20, height: 380 },
    { y: 20, height: 380 },
  ]);
});

test("Escape finishes text and connection label edits, and Remove label removes both label aliases", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0), item("b", 320, 0)],
    edges: [{ id: "e", fromNode: "a", toNode: "b", text: "Legacy label" }],
  });
  await card(page, "a").dblclick();
  await page.locator(".node-text-editor").fill("Keep this draft");
  await page.locator(".node-text-editor").press("Escape");
  expect((await data(page)).nodes.find((n) => n.id === "a").text).toBe(
    "Keep this draft",
  );
  await expect(page.locator(".node-text-editor")).toHaveCount(0);
  await page.evaluate(() => {
    window.CanvasApp.selectEdge("e");
    window.CanvasApp.editEdge();
  });
  await page.locator(".edge-label-editor").fill("Keep label");
  await page.locator(".edge-label-editor").press("Escape");
  expect((await data(page)).edges[0].label).toBe("Keep label");
  await page.getByRole("button", { name: "Remove label", exact: true }).click();
  expect((await data(page)).edges[0]).not.toHaveProperty("label");
  expect((await data(page)).edges[0]).not.toHaveProperty("text");
});

test("Ctrl and Cmd plus Y redo after pending edits flush and respect read-only", async ({
  page,
}) => {
  await render(page, { nodes: [item("a", 0, 0)] });
  await page.keyboard.press("Control+y");
  await page.keyboard.press("Meta+y");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.bridgeMessages
          .filter((m) => m.type === "history")
          .map((m) => m.direction),
      ),
    )
    .toEqual(["redo", "redo"]);
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { readOnly: true } },
      location.origin,
    ),
  );
  await expect(page.locator("body")).toHaveClass(/canvas-read-only/);
  await page.keyboard.press("Control+y");
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.filter((m) => m.type === "history"),
    ),
  ).toHaveLength(2);
});

test("selecting a card persists front order after deselection; read-only selection keeps the file unchanged", async ({
  page,
}) => {
  await render(page, {
    nodes: [item("a", 0, 0, 200, 200), item("b", 100, 100, 200, 200)],
  });
  let box = await card(page, "a").boundingBox();
  await page.mouse.click(box.x + 30, box.y + 30);
  expect((await data(page)).nodes.map((n) => n.id)).toEqual(["b", "a"]);
  await page.mouse.click(850, 350);
  expect(
    await page.evaluate(() => {
      const r = window.CanvasApp.getNodeElement("a").getBoundingClientRect();
      return document.elementFromPoint(r.x + 150, r.y + 150).closest(".node")
        .dataset.nodeId;
    }),
  ).toBe("a");
  await render(page, {
    nodes: [item("a", 0, 0, 200, 200), item("b", 100, 100, 200, 200)],
  });
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { readOnly: true } },
      location.origin,
    ),
  );
  box = await card(page, "a").boundingBox();
  await page.mouse.click(box.x + 30, box.y + 30);
  expect((await data(page)).nodes.map((n) => n.id)).toEqual(["a", "b"]);
});

test("native graph paste supports prototype-shaped IDs and rejects malformed graphs without changing the document", async ({
  page,
}) => {
  await render(page, { nodes: [item("existing", 0, 0)] });
  const clipboard = {
    nodes: [item("__proto__", 0, 0), item("target", 200, 0)],
    edges: [{ id: "e", fromNode: "__proto__", toNode: "target" }],
  };
  await page.evaluate(
    (text) =>
      window.postMessage({ type: "clipboardContent", text }, location.origin),
    JSON.stringify(clipboard),
  );
  await expect(page.locator("#nodes>.node")).toHaveCount(3);
  let current = await data(page);
  expect(current.edges).toHaveLength(1);
  expect(current.nodes.some((n) => n.id === current.edges[0].fromNode)).toBe(
    true,
  );
  const before = JSON.stringify(current);
  for (const malformed of [
    { nodes: [item("bad", 0, 0)], edges: {} },
    {
      nodes: [item("bad", 0, 0)],
      edges: [{ id: "bad", fromNode: "bad", toNode: "missing" }],
    },
    { nodes: [item("same", 0, 0), item("same", 200, 0)], edges: [] },
  ]) {
    await page.evaluate(
      (text) =>
        window.postMessage({ type: "clipboardContent", text }, location.origin),
      JSON.stringify(malformed),
    );
  }
  await expect(page.locator("#status")).toHaveText(
    "Invalid canvas clipboard data",
  );
  expect(JSON.stringify(await data(page))).toBe(before);
});

test("connection drag snaps to the padded boundary of groups and read-only cancels pending creation", async ({
  page,
}) => {
  await render(page, {
    nodes: [
      item("a", 0, 0),
      {
        id: "g",
        type: "group",
        x: 320,
        y: 100,
        width: 300,
        height: 250,
        label: "Target group",
      },
    ],
  });
  await card(page, "a").click();
  let port = await card(page, "a")
      .locator(".connection-port-right")
      .boundingBox(),
    group = await card(page, "g").boundingBox();
  await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
  await page.mouse.down();
  await page.mouse.move(group.x - 5, group.y + group.height / 2, { steps: 8 });
  await page.mouse.up();
  expect((await data(page)).edges[0]).toMatchObject({
    fromNode: "a",
    toNode: "g",
  });
  await expect(page.locator("#connect-context-menu")).toHaveCount(0);
  await card(page, "a").click();
  port = await card(page, "a").locator(".connection-port-bottom").boundingBox();
  await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
  await page.mouse.down();
  await page.mouse.move(950, 550, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator("#connect-context-menu")).toBeVisible();
  await page.evaluate(() =>
    window.postMessage(
      { type: "settingsChanged", settings: { readOnly: true } },
      location.origin,
    ),
  );
  await expect(page.locator("#connect-context-menu")).toHaveCount(0);
  await expect(page.locator(".edge-temp-group")).toHaveCount(0);
  expect((await data(page)).nodes).toHaveLength(2);
});

test("export preview shows size before saving and actual logo appears at bottom left", async ({
  page,
}) => {
  await render(page, {
    nodes: [{ ...item("a", 0, 0, 300, 180), text: "Private text" }],
  });
  await page.locator('[data-action="export"]').click();
  await expect(page.locator('#canvas-export [role="status"]')).toContainText(
    "Estimated PNG size:",
  );
  await expect(page.locator("#canvas-export [data-export]")).toBeEnabled();
  expect(
    await page.evaluate(() =>
      window.bridgeMessages.filter((m) => m.action === "exportPNG"),
    ),
  ).toHaveLength(0);
  const result = await page.evaluate(async () => {
    const image = await window.CanvasApp.exportPNG({
      area: "all",
      resolution: 1,
      privacy: true,
      logo: true,
      previewOnly: true,
    });
    const bitmap = await createImageBitmap(await (await fetch(image)).blob());
    const c = document.createElement("canvas");
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext("2d").drawImage(bitmap, 0, 0);
    const pixels = c
      .getContext("2d")
      .getImageData(16, bitmap.height - 56, 40, 40).data;
    let purple = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (
        pixels[i] > pixels[i + 1] * 1.1 &&
        pixels[i + 2] > pixels[i + 1] * 1.15
      )
        purple++;
    return purple;
  });
  expect(result).toBeGreaterThan(100);
});

test('front-order save acknowledgements preserve selection and external deletion filters removed IDs',async({page})=>{
  const original={nodes:[item('a',0,0),item('b',320,0)],edges:[]};await render(page,original);
  await page.evaluate(data=>window.postMessage({type:'render',version:1,model:{data,sourceData:data}},location.origin),original);
  await card(page,'a').click();
  await expect.poll(()=>page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='updateCanvas').length)).toBeGreaterThan(0);
  const save=await page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='updateCanvas').at(-1));
  await page.evaluate(message=>window.postMessage(message,location.origin),{type:'saved',version:2,requestId:save.requestId,model:{data:save.data,sourceData:save.data}});
  await expect(card(page,'a')).toHaveClass(/node-selected/);expect(await page.evaluate(()=>window.CanvasApp.getSelectedIds())).toEqual(['a']);
  await card(page,'b').click({modifiers:['Shift']});
  const external={...save.data,nodes:save.data.nodes.filter(n=>n.id==='a')};
  await page.evaluate(data=>window.postMessage({type:'render',version:3,model:{data,sourceData:data}},location.origin),external);
  await expect(page.locator('.node-selected')).toHaveCount(1);expect(await page.evaluate(()=>window.CanvasApp.getSelectedIds())).toEqual(['a']);
});

test('model refresh preserves a selected connection and clears it when removed',async({page})=>{
  const original={nodes:[item('a',0,0),item('b',320,0)],edges:[{id:'e',fromNode:'a',toNode:'b'}]};await render(page,original);
  await page.evaluate(()=>window.CanvasApp.selectEdge('e'));
  await page.evaluate(data=>window.postMessage({type:'render',model:{data,sourceData:data}},location.origin),original);
  await expect(page.locator('.edge-selected')).toHaveCount(1);expect(await page.evaluate(()=>window.CanvasApp.getSelectedEdge())).toBe('e');
  const external={...original,edges:[]};await page.evaluate(data=>window.postMessage({type:'render',model:{data,sourceData:data}},location.origin),external);
  await expect(page.locator('.edge-selected')).toHaveCount(0);expect(await page.evaluate(()=>window.CanvasApp.getSelectedEdge())).toBeNull();
});

test('a cold double-click on a background card preserves the pressed DOM and starts editing',async({page})=>{
  await render(page,{nodes:[item('a',0,0,240,180),item('b',100,100,240,180)]});
  await card(page,'a').dblclick({position:{x:30,y:30}});
  await expect(page.locator('.node-text-editor')).toBeFocused();
  await page.locator('.node-text-editor').fill('Cold double-click draft');await page.locator('.node-text-editor').press('Escape');
  expect((await data(page)).nodes.find(n=>n.id==='a').text).toBe('Cold double-click draft');
});

test('selecting a group leaves its contained cards visible and reachable',async({page})=>{
  await render(page,{nodes:[{id:'group',type:'group',label:'Group',x:0,y:0,width:400,height:300,color:'6'},item('child',60,80)]});
  await card(page,'group').locator('.group-label').click();
  expect(await page.evaluate(()=>{const r=window.CanvasApp.getNodeElement('child').getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2).closest('.node').dataset.nodeId;})).toBe('child');
  await card(page,'child').click();expect(await page.evaluate(()=>window.CanvasApp.getSelectedIds())).toEqual(['child']);
});

test('Shift-clicking the last selected card clears the toolbar',async({page})=>{
  await render(page,{nodes:[item('a',0,0)]});await card(page,'a').click();await expect(page.locator('#node-toolbar')).toBeVisible();
  await card(page,'a').click({modifiers:['Shift']});await expect(page.locator('.node-selected')).toHaveCount(0);await expect(page.locator('#node-toolbar')).toBeHidden();
});
