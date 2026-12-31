const { test, expect } = require('@playwright/test');

const original = {
  nodes: [
    { id: 'g', type: 'group', x: 0, y: 0, width: 340, height: 280, label: 'Group' },
    { id: 'b', type: 'text', text: 'Other', x: 480, y: 40, width: 150, height: 90 },
    { id: 'a', type: 'text', text: 'Card [[Note]]', x: 40, y: 40, width: 190, height: 90 },
  ],
  edges: [{ id: 'ab', fromNode: 'a', toNode: 'b', label: 'Related' }],
};

async function deliver(page, type, version, data, request) {
  await page.evaluate(message => window.dispatchEvent(new MessageEvent('message', { data: message })), {
    type, version, model: { data, sourceData: data }, requestId: request?.requestId,
  });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let state;
    window.sent = [];
    window.forwarded = [];
    window.acquireVsCodeApi = () => ({
      getState: () => state, setState: value => { state = value; },
      postMessage: m => window.sent.push(structuredClone(m)),
    });
    // VS Code forwards shortcuts that reach the frame window, even when
    // preventDefault() has been called by another listener.
    window.addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && /^[syz]$/i.test(e.key)) window.forwarded.push(e.key);
    });
  });
  await page.goto('/');
  await deliver(page, 'render', 1, original);
  await page.evaluate(() => window.CanvasApp.setSettings({ snapping: false }));
});

const requests = (page, type) => page.evaluate(type => window.sent.filter(m => m.type === type), type);
async function request(page, type, count = 1) {
  await expect.poll(async () => (await requests(page, type)).length).toBe(count);
  return (await requests(page, type)).at(-1);
}
async function drag(page, selector, dx, dy, release = true) {
  const b = await page.locator(selector).boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 3 });
  if (release) await page.mouse.up();
}
const corner = '[data-node-id="g"].node .resize-handle-se';
const card = '[data-node-id="a"].node';

test('one shortcut undoes one group resize, restores handles and allows redo and save', async ({ page }) => {
  await drag(page, corner, 54, 60);
  await page.keyboard.press('Control+z');
  const resize = await request(page, 'updateCanvas');
  expect(resize.data.nodes[0]).toMatchObject({ width: 394, height: 340 });
  expect(resize.data.nodes.slice(1)).toEqual(original.nodes.slice(1));
  expect(await requests(page, 'history')).toEqual([]);
  await deliver(page, 'saved', 2, resize.data, resize);
  const undo = await request(page, 'history');
  expect(undo.direction).toBe('undo');
  await deliver(page, 'render', 3, original);
  await deliver(page, 'historyApplied', 3, original, undo);
  await expect(page.locator(corner)).toBeVisible();
  await expect(page.locator('.node-group')).toHaveCSS('width', '340px');
  await page.keyboard.press('Meta+Shift+z');
  const redo = await request(page, 'history', 2);
  expect(redo.direction).toBe('redo');
  await page.keyboard.press('Meta+s');
  expect(await requests(page, 'saveDocument')).toEqual([]);
  await deliver(page, 'historyApplied', 4, resize.data, redo);
  const save = await request(page, 'saveDocument');
  expect(save.data).toEqual(resize.data);
  expect(await page.evaluate(() => window.forwarded)).toEqual([]);
});

test('a slow preview echo cannot undo a later move back to the original position on Save', async ({ page }) => {
  await drag(page, card, 80, 0);
  const first = await request(page, 'updateCanvas');
  await drag(page, card, -80, 0);
  await page.keyboard.press('Control+s');
  // A document change or preview refresh can echo the first edit ahead of its acknowledgement.
  await deliver(page, 'render', 2, first.data);
  await deliver(page, 'saved', 2, first.data, first);
  const save = await request(page, 'saveDocument');
  expect(save.baseVersion).toBe(2);
  expect(save.data).toEqual(original);
  await deliver(page, 'saved', 3, save.data, save);
  await expect(page.locator(card)).toHaveCSS('left', '40px');
  expect(await page.evaluate(() => window.forwarded)).toEqual([]);
});

test('overlapping moves and a group resize stay separate despite delayed acknowledgements', async ({ page }) => {
  await drag(page, card, 40, 0);
  const first = await request(page, 'updateCanvas');
  await drag(page, card, 30, 0);
  await drag(page, corner, 30, 20);
  await page.keyboard.press('Control+z');
  await deliver(page, 'render', 2, first.data);
  await deliver(page, 'saved', 2, first.data, first);
  const second = await request(page, 'updateCanvas', 2);
  expect(second.data.nodes[2].x).toBe(110);
  expect(second.data.nodes[0].width).toBe(340);
  await deliver(page, 'saved', 3, second.data, second);
  const third = await request(page, 'updateCanvas', 3);
  expect(third.data.nodes[0].width).toBe(370);
  await deliver(page, 'saved', 4, third.data, third);
  const undo = await request(page, 'history');
  await deliver(page, 'historyApplied', 5, second.data, undo);
  expect(await page.evaluate(() => window.CanvasApp.getData())).toEqual(second.data);
});

test('save and a native flush during a resize wait for the final geometry even on focus loss', async ({ page }) => {
  await drag(page, corner, 20, 30, false);
  await page.keyboard.press('Control+s');
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {data:{type:'flushRequest',requestId:90}})));
  expect(await requests(page, 'flushComplete')).toHaveLength(0);
  expect(await requests(page, 'saveDocument')).toHaveLength(0);
  await page.mouse.move(550, 500);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const save = await request(page, 'saveDocument');
  expect(save.data.nodes[0].width).toBeGreaterThan(380);
  await deliver(page, 'saved', 2, save.data, save);
  expect((await request(page, 'flushComplete')).requestId).toBe(90);
  await page.mouse.up();
  expect(await requests(page, 'updateCanvas')).toHaveLength(0);
});

test('Save during a click without movement is delivered on release', async ({ page }) => {
  await drag(page, card, 0, 0, false);
  await page.keyboard.press('Control+s');
  await page.mouse.up();
  expect((await request(page, 'saveDocument')).data).toEqual(original);
});

test('loading the latest revision keeps a separate baseline for the next gesture', async ({ page }) => {
  await page.evaluate(() => window.CanvasApp.mutate(d => { d.nodes[0].width = 400; }));
  const latest = structuredClone(original);
  latest.nodes[0].width = 350;
  await deliver(page, 'render', 2, latest);
  await page.getByText('Load latest').click();
  await drag(page, corner, 30, 0);
  const update = await request(page, 'updateCanvas');
  expect(update.data.nodes[0].width).toBe(380);
});

test('a cancelled connection cannot lose a deferred Save and a prior ack cannot cancel a connection', async ({ page }) => {
  await drag(page, card, 15, 0);
  const move = await request(page, 'updateCanvas');
  await drag(page, card + ' .connection-port-bottom', 0, 150, false);
  await deliver(page, 'saved', 2, move.data, move);
  await expect(page.locator('.edge-temp-group')).toHaveCount(1);
  await page.keyboard.press('Control+s');
  await page.mouse.move(880, 550);
  await page.mouse.up();
  expect((await request(page, 'saveDocument')).data).toEqual(move.data);
});

test('undo and repeated Save on a blank document do not insert empty collections', async ({ page }) => {
  await deliver(page, 'render', 2, {});
  await page.keyboard.press('Meta+z');
  expect(await requests(page, 'updateCanvas')).toHaveLength(0);
  const undo = await request(page, 'history');
  await deliver(page, 'historyApplied', 2, {}, undo);
  await page.keyboard.press('Control+s');
  expect((await request(page, 'saveDocument')).data).toEqual({});
});

test('a geometry acknowledgement leaves live previews intact and saves a newer move with its new revision', async ({ page }) => {
  await page.evaluate(() => { window.liveCard = window.CanvasApp.getNodeElement('a'); });
  await drag(page, card, 10, 0);
  const first = await request(page, 'updateCanvas');
  await drag(page, card, 40, 0);
  await page.keyboard.press('Control+s');
  await page.evaluate(requestId => window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'saved', geometryOnly: true, version: 2, requestId },
  })), first.requestId);
  const save = await request(page, 'saveDocument');
  expect(save.baseVersion).toBe(2);
  expect(save.data.nodes[2].x).toBe(90);
  expect(save.data.edges).toEqual(original.edges);
  expect(await page.evaluate(() => window.liveCard.isConnected)).toBe(true);
});

test('a keyboard edit and immediate resize have distinct undo steps', async ({ page }) => {
  await page.evaluate(() => window.CanvasApp.select(['g']));
  await page.keyboard.press('ArrowRight');
  await drag(page, corner, 20, 20);
  const nudge = await request(page, 'updateCanvas');
  expect(nudge.data.nodes[0]).toMatchObject({ x: 1, width: 340 });
  await deliver(page, 'saved', 2, nudge.data, nudge);
  const resize = await request(page, 'updateCanvas', 2);
  expect(resize.data.nodes[0]).toMatchObject({ x: 1, width: 360 });
  expect(resize.data.nodes[2].x).toBe(41);
});

test('duplicating a group moves only the copied group and copied descendants', async ({ page }) => {
  await page.keyboard.down('Alt');
  await drag(page, '.group-label', 100, 40);
  await page.keyboard.up('Alt');
  const { data } = await request(page, 'updateCanvas');
  expect(data.nodes.slice(0, 3)).toEqual(original.nodes);
  expect(data.nodes.slice(3)).toMatchObject([{ type: 'group', x: 100, y: 40 }, { type: 'text', x: 140, y: 80 }]);
  expect(data.edges).toEqual(original.edges);
});

test('moving over a web card cannot swallow the release of a canvas gesture', async ({ page }) => {
  const data = structuredClone(original);
  data.nodes[1] = { ...data.nodes[1], type: 'link', url: 'https://example.org/', width: 280, height: 240 };
  await page.route('https://example.org/**', route => route.fulfill({ body: '<p>Web preview</p>', contentType: 'text/html' }));
  await deliver(page, 'render', 2, data);
  const frame = page.locator('iframe.canvas-web-frame');
  await expect(frame).toBeVisible();
  await drag(page, card, 30, 0, false);
  await expect(frame).toHaveCSS('pointer-events', 'none');
  const b = await frame.boundingBox();
  await page.mouse.move(b.x + 80, b.y + 80);
  await page.mouse.up();
  const move = await request(page, 'updateCanvas');
  expect(move.data.nodes[2].x).toBeGreaterThan(400);
  await expect(frame).not.toHaveCSS('pointer-events', 'none');
});
