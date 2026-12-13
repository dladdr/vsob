const { test, expect } = require('@playwright/test');

const item = (id, x, y, width = 100, height = 100) => ({ id, type: 'text', text: id, x, y, width, height });
const node = (page, id) => page.locator(`.node[data-node-id="${id}"]`);

test.beforeEach(async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.acquireVsCodeApi = () => ({
      getState: () => JSON.parse(localStorage.getItem('webviewState') || 'null'),
      setState: state => localStorage.setItem('webviewState', JSON.stringify(state)),
      postMessage: message => window.bridgeMessages.push(message),
    });
  });
  page.uiErrors = errors;
});

test.afterEach(async ({ page }) => {
  expect(page.uiErrors, 'no runtime errors in the production webview').toEqual([]);
});

async function render(page, data, { navigate = true } = {}) {
  const response = await page.request.post('/model', {
    data: typeof data === 'string' ? data : JSON.stringify(data),
    headers: { 'Content-Type': 'text/plain' },
  });
  expect(response.ok()).toBeTruthy();
  const model = await response.json();
  if (navigate) {
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => window.bridgeMessages.some(m => m.type === 'ready'))).toBe(true);
  }
  await page.evaluate(model => new Promise(resolve => {
    function received(event) {
      if (event.data.type !== 'render') return;
      window.removeEventListener('message', received);
      resolve();
    }
    window.addEventListener('message', received);
    window.postMessage({ type: 'render', model }, location.origin);
  }), model);
  await expect(page.locator('#nodes > .node, #groups > .node')).toHaveCount(model.data?.nodes?.length || 0);
}

async function drag(page, id, dx, dy) {
  const box = await node(page, id).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 10 });
}

async function savedCanvas(page) {
  await expect.poll(() => page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas').length)).toBeGreaterThan(0);
  return page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas').at(-1).data);
}

test('blank file opens, creates and edits a node through actual input', async ({ page }) => {
  await render(page, ' \n');
  await expect(page.locator('#status')).toHaveText('Double-click to create a node');
  await page.mouse.dblclick(450, 350);
  const editor = page.locator('textarea.node-text-editor');
  await expect(editor).toBeFocused();
  await editor.fill('Created on a blank canvas');
  await editor.press('Control+Enter');
  await expect(page.locator('#nodes')).toContainText('Created on a blank canvas');
  const data = await savedCanvas(page);
  expect(data.nodes).toHaveLength(1);
  expect(data.nodes[0].text).toBe('Created on a blank canvas');
  expect(data.nodes[0]).not.toHaveProperty('_fileHtml');
});

test('malformed JSON displays an error rather than an editable empty canvas', async ({ page }) => {
  await render(page, '{broken');
  await expect(page.locator('#status')).toHaveText('Invalid JSON');
  await page.mouse.dblclick(450, 350);
  await expect(page.locator('textarea')).toHaveCount(0);
});

test('actual drag snaps edges of multiple items, renders purple guides and saves snapped coordinates', async ({ page }, testInfo) => {
  await render(page, { nodes: [item('moving', 0, 0), item('one', 300, 300), item('two', 600, 300)] });
  await expect(page.locator('#snap-guides > *')).toHaveCount(0);
  await drag(page, 'moving', 20, 297);
  const lines = page.locator('#snap-guides line');
  const circles = page.locator('#snap-guides circle');
  await expect(lines).toHaveCount(3); // top edge, center, bottom edge
  await expect(circles).toHaveCount(15); // every corner plus every center
  await expect(lines.first()).toHaveCSS('stroke', 'rgb(168, 130, 255)');
  await expect(page.locator('#snap-guides')).toHaveCSS('pointer-events', 'none');
  const ys = await lines.evaluateAll(els => els.map(el => Number(el.getAttribute('y1'))).sort((a, b) => a - b));
  expect(ys).toEqual([300, 350, 400]);
  // Check rendered circle positions against real DOM corners, including CSS transforms.
  const rendered = await page.evaluate(() => {
    const svg = document.getElementById('snap-guides');
    const points = [...svg.querySelectorAll('circle')].map(circle => {
      const p = new DOMPoint(Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy'))).matrixTransform(svg.getScreenCTM());
      return { x: p.x, y: p.y };
    });
    return ['moving', 'one', 'two'].map(id => {
      const r = document.querySelector(`[data-node-id="${id}"].node`).getBoundingClientRect();
      return { corners: [[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]], points };
    });
  });
  for (const { corners, points } of rendered) {
    for (const [x, y] of corners) expect(points.some(p => Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1)).toBe(true);
  }
  // Compare the rendered geometry, excluding platform-dependent font rasterization
  // and hover controls. The production layout and guide styling remain intact.
  await expect(page).toHaveScreenshot('multi-item-snap-guides.png', {
    animations: 'disabled',
    maxDiffPixels: 40,
    stylePath: require.resolve('./screenshot.css'),
  });
  await page.screenshot({ path: testInfo.outputPath('multi-item-guides.png') });
  await testInfo.attach('multi-item-guides', { path: testInfo.outputPath('multi-item-guides.png'), contentType: 'image/png' });
  await page.mouse.up();
  await expect(page.locator('#snap-guides > *')).toHaveCount(0);
  const saved = await savedCanvas(page);
  expect(saved.nodes.find(n => n.id === 'moving')).toMatchObject({ x: 20, y: 300 });
});

test('independent targets snap both axes and mark opposite edges simultaneously', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('vertical', 300, 20), item('horizontal', 600, 300)] });
  await drag(page, 'moving', 297, 296);
  await expect(page.locator('#snap-guides line')).toHaveCount(6);
  await expect(node(page, 'moving')).toHaveCSS('left', '300px');
  await expect(node(page, 'moving')).toHaveCSS('top', '300px');
  await page.mouse.up();
});

test('center guides connect actual centers of differently sized items', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('vertical', 250, 20, 200, 100), item('horizontal', 600, 300, 100, 200)] });
  await drag(page, 'moving', 297, 347);
  await expect(page.locator('#snap-guides line')).toHaveCount(2);
  await expect(page.locator('#snap-guides circle')).toHaveCount(3);
  const points = await page.locator('#snap-guides circle').evaluateAll(els => els.map(e => [Number(e.getAttribute('cx')), Number(e.getAttribute('cy'))]));
  expect(points).toEqual(expect.arrayContaining([[350, 400], [350, 70], [650, 400]]));
  await page.mouse.up();
});

test('disabling snapping clears live guides and permits unsnapped dragging', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('target', 300, 300)] });
  await drag(page, 'moving', 20, 297);
  await expect(page.locator('#snap-guides line')).toHaveCount(3);
  await page.evaluate(() => window.postMessage({ type: 'snappingChanged', enabled: false }, location.origin));
  await expect(page.locator('#snap-guides > *')).toHaveCount(0);
  await page.mouse.up();
  await drag(page, 'moving', 1, 3);
  await expect(node(page, 'moving')).toHaveCSS('top', '303px');
  await expect(page.locator('#snap-guides > *')).toHaveCount(0);
  await page.mouse.up();
});

test('guides disappear when dragged beyond the snap range and on window blur', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('target', 300, 300)] });
  await drag(page, 'moving', 20, 297);
  await expect(page.locator('#snap-guides line')).toHaveCount(3);
  await page.mouse.move(230, 550);
  await expect(page.locator('#snap-guides > *')).toHaveCount(0);
  await page.mouse.move(230, 507);
  await expect(page.locator('#snap-guides line')).toHaveCount(3);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('#snap-guides > *')).toHaveCount(0);
  await page.mouse.up();
});

test('pan and zoom survive an edit/save roundtrip, changed bounds, and webview recreation', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('target', 300, 300)] });
  await page.mouse.move(700, 200);
  await page.mouse.wheel(60, -30);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -20);
  await page.keyboard.up('Control');
  await expect.poll(() => page.locator('#stage').evaluate(el => el.style.transform)).not.toContain('scale(1)');
  const transform = await page.locator('#stage').evaluate(el => el.style.transform);
  await drag(page, 'moving', 35, 40);
  await page.mouse.up();
  const saved = await savedCanvas(page);
  // Acknowledge the real emitted edit, as the extension does after document changes.
  await render(page, saved, { navigate: false });
  expect(await page.locator('#stage').evaluate(el => el.style.transform)).toBe(transform);
  await render(page, { nodes: [item('new-bounds', -500, -600)] }, { navigate: false });
  expect(await page.locator('#stage').evaluate(el => el.style.transform)).toBe(transform);
  await page.reload();
  await render(page, saved, { navigate: false });
  expect(await page.locator('#stage').evaluate(el => el.style.transform)).toBe(transform);
});

test('Shift-selected items drag together while snapping preserves their relative positions', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('friend', 200, 100), item('target', 700, 600)] });
  await node(page, 'moving').click();
  await node(page, 'friend').click({ modifiers: ['Shift'] });
  await expect(page.locator('.node-selected')).toHaveCount(2);
  await drag(page, 'moving', 497, 497);
  await expect(node(page, 'moving')).toHaveCSS('left', '500px');
  await expect(node(page, 'friend')).toHaveCSS('left', '700px');
  await expect(node(page, 'friend')).toHaveCSS('top', '600px');
  await expect(page.locator('#snap-guides line')).not.toHaveCount(0);
  await page.mouse.up();
  const saved = await savedCanvas(page);
  expect(saved.nodes.find(n => n.id === 'moving')).toMatchObject({ x: 500, y: 500 });
  expect(saved.nodes.find(n => n.id === 'friend')).toMatchObject({ x: 700, y: 600 });
});

test('snapping works through a zoomed viewport using real pointer coordinates', async ({ page }) => {
  await render(page, { nodes: [item('moving', 0, 0), item('target', 300, 300)] });
  await page.mouse.move(500, 400);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -20);
  await page.keyboard.up('Control');
  await expect.poll(() => page.locator('#stage').evaluate(el => el.style.transform)).not.toContain('scale(1)');
  const zoom = await page.locator('#stage').evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  await drag(page, 'moving', 20 * zoom, 297 * zoom);
  await expect(node(page, 'moving')).toHaveCSS('top', '300px');
  await expect(page.locator('#snap-guides line')).toHaveCount(3);
  // Guide dots stay six screen pixels wide despite the zoom.
  const radius = await page.locator('#snap-guides circle').first().getAttribute('r');
  expect(Number(radius) * zoom).toBeCloseTo(3);
  await page.mouse.up();
});

test('moves preserve root and underscore extension properties, including enrichment collisions', async ({ page }) => {
  const data = { _plugin: { enabled: true }, nodes: [{ ...item('a', 0, 0), _thirdParty: 3, _fileHtml: 'original' }], edges: [] };
  await render(page, data);
  await drag(page, 'a', 30, 20);
  await page.mouse.up();
  const saved = await savedCanvas(page);
  expect(saved._plugin).toEqual(data._plugin);
  expect(saved.nodes[0]._thirdParty).toBe(3);
  expect(saved.nodes[0]._fileHtml).toBe('original');
});

test('invalid replacement cancels pending edits and cannot create or save stale nodes', async ({ page }) => {
  await render(page, { nodes: [item('a', 0, 0)] });
  await node(page, 'a').dblclick();
  await page.locator('textarea').fill('pending');
  await render(page, '{broken', { navigate: false });
  await page.mouse.dblclick(500, 500);
  await expect(page.locator('textarea')).toHaveCount(0);
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas'))).toHaveLength(0);
});

test('standalone headings and fenced code render as Markdown', async ({ page }) => {
  await render(page, { nodes: [{ ...item('a', 0, 0, 300, 200), text: '# Heading\n\n```js\nconst x = 1;\n```' }] });
  await expect(node(page, 'a').locator('h1')).toHaveText('Heading');
  await expect(node(page, 'a').locator('pre')).toContainText('const x = 1');
});

test('Ctrl and Cmd clicks open real inline links and URL cards', async ({ page }) => {
  await render(page, { nodes: [{ ...item('a', 0, 0, 240, 100), text: '[Example](https://example.com)' }, { ...item('b', 300, 0), type: 'link', url: 'https://obsidian.md' }] });
  await node(page, 'a').locator('a').click({ modifiers: ['Meta'] });
  // macOS reserves native Ctrl-click for the context menu; exercise the Windows/Linux click branch directly too.
  await node(page, 'a').locator('a').dispatchEvent('click', { ctrlKey: true, bubbles: true });
  await node(page, 'b').getByRole('button', { name: 'obsidian.md' }).click({ modifiers: ['Meta'] });
  await expect.poll(() => page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'openExternal').map(m => m.href))).toEqual(['https://example.com', 'https://example.com', 'https://obsidian.md']);
});

test('plain text, URL and native canvas clipboard payloads create cards', async ({ page }) => {
  await render(page, {});
  for (const text of ['Plain text', 'https://example.com', JSON.stringify({ nodes: [item('native', 0, 0)], edges: [] })]) {
    await page.evaluate(text => window.postMessage({ type: 'clipboardContent', text }, location.origin), text);
  }
  await expect(page.locator('#nodes > .node')).toHaveCount(3);
  const saved = await savedCanvas(page);
  expect(saved.nodes.map(n => n.type)).toEqual(['text', 'link', 'text']);
});

test('moving outer groups carries nested groups; deleting groups removes their connections', async ({ page }) => {
  const group = { id: 'outer', type: 'group', x: 0, y: 0, width: 500, height: 400, label: 'Outer' };
  await render(page, { nodes: [group, { ...group, id: 'inner', x: 40, y: 40, width: 250, height: 200 }, item('child', 80, 100)], edges: [{ id: 'e', fromNode: 'outer', toNode: 'child' }] });
  const box = await node(page, 'outer').boundingBox();
  await page.mouse.move(box.x + 100, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 75, { steps: 6 });
  await page.mouse.up();
  const saved = await savedCanvas(page);
  expect(saved.nodes.find(n => n.id === 'inner')).toMatchObject({ x: 100, y: 110 });
  const moved = await node(page, 'outer').boundingBox();
  await page.mouse.click(moved.x + 100, moved.y + 5);
  await expect(node(page, 'outer')).toHaveClass(/node-selected/);
  await page.keyboard.press('Delete');
  await expect(page.locator('.edge-group')).toHaveCount(0);
  await expect.poll(async () => (await page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas').at(-1).data)).edges.length).toBe(0);
});

test('incoming external additions and disjoint fields survive active typing', async ({ page }) => {
  await render(page, { nodes: [item('a', 0, 0, 200, 100)] });
  await node(page, 'a').dblclick();
  await page.locator('textarea').fill('Local draft');
  await page.evaluate(data => window.postMessage({ type: 'render', model: { data, sourceData: data } }, location.origin), { nodes: [{ ...item('a', 0, 0, 200, 100), color: '4' }, item('external', 300, 300)] });
  await page.locator('textarea').press('Control+Enter');
  const saved = await savedCanvas(page);
  expect(saved.nodes.find(n => n.id === 'a')).toMatchObject({ text: 'Local draft', color: '4' });
  expect(saved.nodes.find(n => n.id === 'external')).toBeTruthy();
});

test('same-field external conflicts preserve draft and offer explicit recovery', async ({ page }) => {
  await render(page, { nodes: [item('a', 0, 0, 200, 100)] });
  await node(page, 'a').dblclick();
  await page.locator('textarea').fill('Local draft');
  await page.evaluate(data => window.postMessage({ type: 'render', model: { data, sourceData: data } }, location.origin), { nodes: [{ ...item('a', 0, 0, 200, 100), text: 'Remote draft' }] });
  await expect(page.locator('#status')).toContainText('Your draft is preserved');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('webviewState')).recoveryDraft.nodes[0].text)).toBe('Local draft');
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas'))).toHaveLength(0);
});

test('selected long cards scroll without panning the viewport', async ({ page }) => {
  await render(page, { nodes: [{ ...item('a', 0, 0, 300, 150), text: Array.from({ length: 40 }, (_, i) => '- [ ] Item ' + i).join('\n') }] });
  await node(page, 'a').click();
  const before = await page.locator('#stage').getAttribute('style');
  await node(page, 'a').hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => node(page, 'a').locator('.node-preview').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.locator('#stage').getAttribute('style')).toBe(before);
});

test('imported cross-type draw order is preserved while group interiors pass clicks through', async ({ page }) => {
  const card = item('card', 0, 0, 200, 150);
  const group = { id: 'group', type: 'group', label: 'Overlay', x: 0, y: 0, width: 200, height: 150 };
  await render(page, { nodes: [card, group] });
  const hit = () => page.evaluate(() => {
    const box = document.querySelector('[data-node-id="card"]').getBoundingClientRect();
    return document.elementFromPoint(box.x + 80, box.y + 80).closest('.node').dataset.nodeId;
  });
  expect(await hit()).toBe('card');
  expect(await node(page,'group').evaluate(el => Number(el.style.zIndex))).toBeGreaterThan(await node(page,'card').evaluate(el => Number(el.style.zIndex)));
  await render(page, { nodes: [group, card] }, { navigate: false });
  expect(await hit()).toBe('card');
});
