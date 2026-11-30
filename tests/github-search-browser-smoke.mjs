// Uses disposable Chromium and synthetic pages; never attaches to personal Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'tab-sorter-github-search-'));
const browser = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
  headless: true, channel: 'chromium',
  args: [`--disable-extensions-except=${path.join(root, 'extension')}`, `--load-extension=${path.join(root, 'extension')}`],
});
const errors = [];
browser.on('page', page => page.on('pageerror', error => errors.push(error.message)));
async function waitUntil(probe, description) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}
try {
  await browser.route('https://**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title><p>Synthetic tab search fixture</p>' }));
  const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  const extensionId = worker.url().split('/')[2];
  const tabs = () => worker.evaluate(() => chrome.tabs.query({}));
  async function fixture(url, title, pinned = false) {
    const page = await browser.newPage(); await page.goto(url);
    await page.evaluate(title => { document.title = title; }, title);
    await waitUntil(async () => (await tabs()).some(tab => tab.title === title && tab.status === 'complete'), title);
    const tab = (await tabs()).find(tab => tab.title === title);
    if (pinned) await worker.evaluate(id => chrome.tabs.update(id, { pinned: true }), tab.id);
    return { ...tab, page };
  }
  const base = 'https://github.com/example/project/issues/1203';
  const plain = await fixture(base, 'Issue 1203 · plain page');
  const older = await fixture(`${base}#issuecomment-7132602325`, 'Issue 1203 · older comment');
  const newer = await fixture(`${base}#issuecomment-7281717894`, 'Issue 1203 · newer comment');
  const pinned = await fixture(`${base}#issuecomment-7000000000`, 'Issue 1203 · protected comment', true);
  const query = await fixture(`${base}?view=all#issuecomment-7132602325`, 'Issue 1203 · separate query');
  const anchor = await fixture(`${base}#event-42`, 'Issue 1203 · separate event');
  const otherRepo = await fixture('https://github.com/example/other/issues/1203', 'Issue 1203 · another repo');
  const noPlain = 'https://github.com/example/project/issues/1204';
  const latest = await fixture(`${noPlain}#issuecomment-9007199254740993`, 'Issue 1204 · latest comment');
  const oldOnly = await fixture(`${noPlain}#issuecomment-9007199254740992`, 'Issue 1204 · older comment');
  const prBase = 'https://github.com/example/project/pull/1205';
  const prPlain = await fixture(prBase, 'PR 1205 · plain page');
  const prComment = await fixture(`${prBase}#issuecomment-99`, 'PR 1205 · comment');
  const prFiles = await fixture(`${prBase}/files#r99`, 'PR 1205 · files');
  const other = await fixture('https://example.com/notes/1203#first', 'Notes 1203 · first section');
  const otherFragment = await fixture('https://example.com/notes/1203#second', 'Notes 1203 · second section');
  const exactKeep = await fixture('https://example.com/exact', 'Exact web copy · keep', true);
  const exactExtra = await fixture(exactKeep.url, 'Exact web copy · extra');
  const literalTitle = '<b>Notes</b> · 1203';
  const literal = await fixture('https://example.com/literal/1203', literalTitle);
  const secondWindow = await worker.evaluate(async id => {
    const window = await chrome.windows.create({ tabId: id, focused: false });
    await chrome.tabs.create({ windowId: window.id, url: 'about:blank', active: true });
    return window.id;
  }, older.id);
  const review = await browser.newPage();
  await review.goto(`chrome-extension://${extensionId}/duplicates.html?windowId=${plain.windowId}&tabId=${newer.id}`);
  const ready = async () => {
    await review.waitForFunction(() => document.querySelector('#duplicate-groups').getAttribute('aria-busy') === 'false');
    await review.waitForFunction(() => document.querySelector('#link-search-results').getAttribute('aria-busy') === 'false');
  };
  await ready();
  const choices = review.locator('input[data-tab-id]');
  const selected = () => choices.evaluateAll(inputs => inputs.filter(input => input.checked).map(input => Number(input.dataset.tabId)).sort((a, b) => a - b));
  const expectedExtras = [older.id, newer.id, oldOnly.id, prComment.id, exactExtra.id].sort((a, b) => a - b);
  assert.deepEqual(await selected(), expectedExtras, 'Plain issue/PR keepers and latest-comment fallback coexist with exact matching');
  const issueCard = review.locator('.duplicate-card').filter({ has: review.locator('.duplicate-heading > .duplicate-url', { hasText: base }) });
  assert.equal(await issueCard.count(), 1);
  assert.equal(await issueCard.locator('.duplicate-row').first().locator('.duplicate-tab-url').textContent(), base);
  assert.equal(await issueCard.locator('.keep-badge').count(), 2, 'Plain keeper and pinned comment both stay');
  assert.equal(await review.locator('.duplicate-card').filter({ hasText: noPlain }).locator('.duplicate-row').first().locator('.duplicate-tab-url').textContent(), latest.url);
  const search = review.getByLabel('Search open tab titles or links');
  const searchIds = kind => review.locator(`#link-search-${kind} .go-to-tab`).evaluateAll(buttons => buttons.map(button => Number(button.dataset.tabId)));
  const scanId = () => worker.evaluate(async () => (await chrome.storage.session.get('duplicateScan')).duplicateScan.scanId);
  const beforeSearchScan = await scanId();
  await search.fill('1203');
  assert.deepEqual((await searchIds('github')).sort((a, b) => a - b), [plain.id, older.id, newer.id, pinned.id, query.id, anchor.id, otherRepo.id].sort((a, b) => a - b));
  assert.deepEqual((await searchIds('other')).sort((a, b) => a - b), [other.id, otherFragment.id, literal.id].sort((a, b) => a - b));
  assert.deepEqual(await review.locator('#link-search-results > div').evaluateAll(sections => sections.map(section => section.id)), ['link-search-github', 'link-search-other']);
  assert.equal(await review.locator('#link-search-results b').count(), 0, 'Result titles render literally');
  assert.deepEqual(await selected(), expectedExtras, 'Searching does not change selected extras');
  await search.fill('1203 OLDER');
  assert.deepEqual(await searchIds('github'), [older.id], 'Case-insensitive multi-keyword title and link search');
  const beforeGo = await tabs();
  await review.locator(`.go-to-tab[data-tab-id="${older.id}"]`).click();
  await waitUntil(async () => (await tabs()).some(tab => tab.id === older.id && tab.active), 'selected GitHub tab activated');
  assert.equal(await worker.evaluate(id => chrome.windows.get(id).then(win => win.focused), secondWindow), true);
  const afterGo = await tabs();
  assert.deepEqual(afterGo.map(tab => [tab.id, tab.windowId, tab.index, tab.url]), beforeGo.map(tab => [tab.id, tab.windowId, tab.index, tab.url]), 'Go does not create, close, navigate, move, or reorder tabs');
  await review.bringToFront();
  assert.deepEqual(await selected(), expectedExtras);
  await search.fill('1203');
  await review.getByRole('button', { name: 'Refresh results', exact: true }).click();
  await ready();
  assert.equal(await scanId(), beforeSearchScan, 'Refreshing search does not replace the duplicate review');
  assert.deepEqual(await selected(), expectedExtras);
  await review.locator(`.go-to-tab[data-tab-id="${other.id}"]`).click();
  await waitUntil(async () => (await tabs()).some(tab => tab.id === other.id && tab.active), 'non-GitHub tab activated');
  await review.bringToFront();

  // Even a new comment on the same issue is a changed search result.
  await newer.page.goto(`${base}#issuecomment-9999999999`);
  await review.bringToFront();
  await review.locator(`.go-to-tab[data-tab-id="${newer.id}"]`).click();
  await review.waitForFunction(() => !document.querySelector('#link-search-error').hidden);
  assert.match(await review.locator('#link-search-error').textContent(), /changed/);
  assert.equal((await tabs()).find(tab => tab.id === newer.id).active, false, 'Changed target was not activated');
  await newer.page.goto(newer.url);
  await review.bringToFront();
  await search.fill('definitely-no-matching-tabs');
  assert.match(await review.locator('#link-search-summary').textContent(), /^0 matching tabs/);
  await search.fill('1203');
  await review.getByRole('button', { name: 'Refresh results', exact: true }).click(); await ready();
  await mkdir(path.join(root, 'output/playwright'), { recursive: true });
  await review.setViewportSize({ width: 1080, height: 900 });
  await review.screenshot({ path: path.join(root, 'output/playwright/github-link-search.png'), fullPage: true });
  await review.setViewportSize({ width: 390, height: 844 });
  assert.equal(await review.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Narrow search layout fits');
  await review.screenshot({ path: path.join(root, 'output/playwright/github-link-search-narrow.png'), fullPage: true });
  await review.setViewportSize({ width: 1080, height: 900 });
  await search.fill('');

  // Rescan after inspection; only then apply the reviewed selection.
  await review.getByRole('button', { name: 'Scan again', exact: true }).click(); await ready();
  assert.deepEqual(await selected(), expectedExtras);
  const beforeClose = await tabs();
  await review.getByRole('button', { name: 'Close 5 selected tabs', exact: true }).click();
  await review.waitForFunction(() => document.querySelector('#result-summary').textContent.startsWith('Closed '));
  assert.match(await review.locator('#result-summary').textContent(), /Closed 5\. Skipped 0\. Could not close 0\./);
  const survivors = await tabs();
  assert.deepEqual(survivors.map(tab => tab.id).sort((a, b) => a - b), beforeClose.filter(tab => !expectedExtras.includes(tab.id)).map(tab => tab.id).sort((a, b) => a - b));
  for (const win of new Set(beforeClose.map(tab => tab.windowId))) {
    assert.deepEqual(survivors.filter(tab => tab.windowId === win).map(tab => tab.id), beforeClose.filter(tab => tab.windowId === win && !expectedExtras.includes(tab.id)).map(tab => tab.id));
  }
  for (const id of [plain.id, latest.id, pinned.id, prPlain.id, prFiles.id, query.id, anchor.id, otherRepo.id, other.id, otherFragment.id, exactKeep.id]) assert.ok(survivors.some(tab => tab.id === id));
  assert.deepEqual(errors, []);
  console.log('PASS: GitHub plain and newest-comment keepers, protected copies, query/anchor/repo/file boundaries, exact matching, GitHub-first title/link search across windows, focus without mutation, unchanged selections, stale target refusal, literal text, empty results, responsive layout, and five confirmed closures with exact survivors.');
} finally {
  await browser.close();
  await rm(temporary, { recursive: true, force: true });
}
