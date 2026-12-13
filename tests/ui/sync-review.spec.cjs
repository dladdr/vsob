const { test, expect } = require('@playwright/test');
const card = text => ({ id: 'a', type: 'text', text, x: 0, y: 0, width: 240, height: 140 });
const canvas = text => ({ nodes: [card(text)], edges: [] });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.acquireVsCodeApi = () => ({
      getState: () => JSON.parse(localStorage.getItem('webviewState') || 'null'),
      setState: state => localStorage.setItem('webviewState', JSON.stringify(state)),
      postMessage: message => window.bridgeMessages.push(message),
    });
  });
  await page.goto('/');
});

async function message(page, data) {
  await page.evaluate(data => new Promise(resolve => {
    function done(event) {
      if (event.data !== data && event.data.type !== data.type) return;
      window.removeEventListener('message', done);
      resolve();
    }
    window.addEventListener('message', done);
    window.postMessage(data, location.origin);
  }), data);
}
const render = (page, data, version) => message(page, { type: 'render', version, model: { data, sourceData: data } });
async function updates(page, count) {
  await expect.poll(() => page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas').length)).toBe(count);
  return page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas').at(-1));
}

test('a late save acknowledgement cannot wedge later local saves after a newer render', async ({ page }) => {
  await render(page, canvas('base'), 1);
  await page.locator('.node[data-node-id="a"]').dblclick();
  await page.locator('textarea').fill('first local');
  await page.locator('textarea').press('Control+Enter');
  const first = await updates(page, 1);
  const remote = canvas('first local');
  remote.nodes.push({ ...card('remote added'), id: 'b', x: 400 });
  await render(page, remote, 3);
  await message(page, { type: 'saved', version: 2, requestId: first.requestId, model: { data: first.data, sourceData: first.data } });
  await page.locator('.node[data-node-id="a"]').dblclick();
  await page.locator('textarea').fill('second local');
  await page.locator('textarea').press('Control+Enter');
  const second = await updates(page, 2);
  expect(second.data.nodes.find(n => n.id === 'a').text).toBe('second local');
  expect(second.data.nodes.some(n => n.id === 'b')).toBe(true);
  expect(second.baseVersion).toBe(3);
});

test('conflict recovery remains visible after later renders and survives viewport persistence and reload', async ({ page }) => {
  await render(page, canvas('base'), 1);
  await page.locator('.node').dblclick();
  await page.locator('textarea').fill('local draft');
  await render(page, canvas('remote text'), 2);
  await expect(page.getByRole('button', { name: 'Copy draft', exact: true })).toBeVisible();
  await page.locator('textarea').fill('continued local draft');
  await page.locator('textarea').press('Control+Enter');
  const latest = canvas('remote text');
  latest.nodes[0].color = '4';
  await render(page, latest, 3);
  await expect(page.getByRole('button', { name: 'Copy draft', exact: true })).toBeVisible();
  await page.mouse.move(900, 600);
  await page.mouse.wheel(45, 30);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('webviewState')).recoveryDraft?.nodes[0].text)).toBe('continued local draft');
  await page.reload();
  await render(page, latest, 3);
  await expect(page.getByRole('button', { name: 'Copy draft', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const copy = window.bridgeMessages.filter(m => m.type === 'clipboardCopy').at(-1);
    return copy && JSON.parse(copy.text).nodes[0].text;
  })).toBe('continued local draft');
});

test('invalid external JSON preserves the active draft while disabling stale saves', async ({ page }) => {
  await render(page, canvas('base'), 1);
  await page.locator('.node').dblclick();
  await page.locator('textarea').fill('draft before invalid JSON');
  await message(page, { type: 'render', version: 2, model: { error: 'Invalid JSON', raw: '{broken' } });
  await expect(page.locator('textarea')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy draft', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const copy = window.bridgeMessages.filter(m => m.type === 'clipboardCopy').at(-1);
    return copy && JSON.parse(copy.text).nodes[0].text;
  })).toBe('draft before invalid JSON');
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => window.bridgeMessages.some(m => m.type === 'updateCanvas'))).toBe(false);
});

test('active edge label edits retain incoming disjoint changes and remain attached to saved data', async ({ page }) => {
  const data = { nodes: [card('a'), { ...card('b'), id: 'b', x: 400 }], edges: [{ id: 'edge', fromNode: 'a', toNode: 'b', label: 'Original' }] };
  await render(page, data, 1);
  await page.locator('.edge-hit').click();
  await page.locator('#edge-toolbar [data-action="label"]').click();
  await page.locator('.edge-label-editor').fill('Local label');
  const remote = structuredClone(data);
  remote.edges[0].color = '4';
  remote.nodes.push({ ...card('external'), id: 'external', y: 300 });
  await render(page, remote, 2);
  await page.locator('.edge-label-editor').press('Enter');
  const update = await updates(page, 1);
  expect(update.data.edges[0]).toMatchObject({ label: 'Local label', color: '4' });
  expect(update.data.nodes.some(n => n.id === 'external')).toBe(true);
  await expect(page.locator('.node[data-node-id="external"]')).toBeVisible();
});

test('group label conflicts preserve continued typing and Load latest closes the stale editor', async ({ page }) => {
  const data = { nodes: [{ id: 'group', type: 'group', x: 0, y: 0, width: 300, height: 200, label: 'Original' }], edges: [] };
  await render(page, data, 1);
  await page.locator('.group-label').dblclick();
  await page.locator('.group-label-editor').fill('Local label');
  const remote = structuredClone(data);
  remote.nodes[0].label = 'Remote label';
  await render(page, remote, 2);
  await expect(page.getByRole('button', { name: 'Copy draft', exact: true })).toBeVisible();
  await page.locator('.group-label-editor').fill('Continued label');
  await page.locator('.group-label-editor').press('Enter');
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.bridgeMessages.filter(m => m.type === 'clipboardCopy').at(-1).text).nodes[0].label)).toBe('Continued label');
  await page.getByRole('button', { name: 'Load latest', exact: true }).click();
  await expect(page.locator('.group-label-editor')).toHaveCount(0);
  await expect(page.locator('.group-label')).toHaveText('Remote label');
});

test('finishing a pristine editor cannot revert an accepted external text change', async ({ page }) => {
  await render(page, canvas('base'), 1);
  await page.locator('.node').dblclick();
  await render(page, canvas('remote update'), 2);
  await expect(page.locator('textarea')).toHaveValue('remote update');
  await page.locator('textarea').press('Control+Enter');
  await expect(page.locator('.node')).toContainText('remote update');
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'updateCanvas').some(m => m.data.nodes[0].text !== 'remote update'))).toBe(false);
});

test('pasted nodes retain raw fields whose names also serve preview enrichment', async ({ page }) => {
  await render(page, { nodes: [], edges: [] }, 1);
  const imported = { ...card('pasted'), _fileHtml: 'third-party data', _filePath: 'custom original', _thirdParty: true };
  await message(page, { type: 'clipboardContent', text: JSON.stringify({ nodes: [imported], edges: [] }) });
  const update = await updates(page, 1);
  expect(update.data.nodes[0]).toMatchObject({ _fileHtml: 'third-party data', _filePath: 'custom original', _thirdParty: true });
  expect(update.data.nodes[0].id).not.toBe(imported.id);
  await message(page, { type: 'render', version: 2, model: { error: 'Invalid JSON', raw: '{broken' } });
  await page.reload();
  await render(page, { nodes: [], edges: [] }, 3);
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const copied = window.bridgeMessages.filter(m => m.type === 'clipboardCopy').at(-1);
    return copied && JSON.parse(copied.text).nodes[0]._fileHtml;
  })).toBe('third-party data');
});

test('accepted external deletion closes the removed card editor before more text can be lost', async ({ page }) => {
  await render(page, canvas('base'), 1);
  await page.locator('.node').dblclick();
  await render(page, { nodes: [], edges: [] }, 2);
  await expect(page.locator('textarea')).toHaveCount(0);
  await expect(page.locator('.node')).toHaveCount(0);
  await page.waitForTimeout(450);
  expect(await page.evaluate(() => window.bridgeMessages.some(m => m.type === 'updateCanvas'))).toBe(false);
});

test('Cmd-click opens an enriched Markdown file through real hit testing', async ({ page }) => {
  const raw = { ...card('preview'), type: 'file', file: 'note.md' };
  await message(page, { type: 'render', version: 1, model: {
    sourceData: { nodes: [raw], edges: [] },
    data: { nodes: [{ ...raw, _filePath: '/workspace/note.md', _fileText: 'Preview note' }], edges: [] },
  } });
  await page.locator('.node').click({ modifiers: ['Meta'] });
  await expect.poll(() => page.evaluate(() => window.bridgeMessages.filter(m => m.type === 'openFile').map(m => m.path))).toEqual(['/workspace/note.md']);
});

test('a recovered draft matching the saved canvas clears without a false conflict', async ({ page }) => {
  const saved=canvas('Already saved');
  await page.evaluate(saved=>localStorage.setItem('webviewState',JSON.stringify({recoveryDraft:saved})),saved);
  await render(page,saved,1);
  await expect(page.locator('.node')).toContainText('Already saved');
  await expect(page.getByRole('button',{name:'Load latest'})).toHaveCount(0);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('webviewState')).recoveryDraft)).toBeNull();
});

test('save failures show the host reason without blaming external changes and preserve the draft', async ({ page }) => {
  const original=canvas('Unchanged source');
  await render(page,original,1);
  await page.evaluate(()=>window.CanvasApp.mutate(data=>data.nodes[0].x=80));
  const request=await updates(page,1);
  await message(page,{type:'saveRejected',requestId:request.requestId,version:1,reason:'Document save failed',model:{data:original,sourceData:original}});
  await expect(page.locator('#status')).toContainText('Unable to save canvas (Document save failed)');
  await expect(page.locator('#status')).not.toContainText('changed elsewhere');
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('webviewState')).recoveryDraft.nodes[0].x)).toBe(80);
  await render(page,original,2);
  await expect(page.locator('#status')).toContainText('Unable to save canvas (Document save failed)');
});
