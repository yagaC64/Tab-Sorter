import test from 'node:test';
import assert from 'node:assert/strict';
import { collectSearchTabs, findTabMatches, activateSearchTab } from '../extension/tab-search.js';

const tab = (id, url, extra = {}) => ({ id, url, title: `Tab ${id}`, status: 'complete', index: id, ...extra });
const window = (id, tabs, extra = {}) => ({ id, tabs, type: 'normal', incognito: false, ...extra });

test('search lists current window first and preserves strip order without touching input arrays', () => {
  const windows = [window(3, [tab(1, 'https://example.com')], { focused: true }), window(2, [tab(3, 'https://example.com/3'), tab(2, 'https://example.com/2')])];
  const before = structuredClone(windows);
  const result = collectSearchTabs(windows, 'own-id', 2);
  assert.deepEqual(result.map(item => item.id), [2, 3, 1]);
  assert.deepEqual(result.map(item => item.windowLabel), ['Window 1', 'Window 1', 'Window 2']);
  assert.deepEqual(collectSearchTabs(windows, 'own-id').map(item => item.id), [1, 2, 3]);
  assert.deepEqual(windows, before);
});

test('search omits incognito, popup, own pages, missing addresses, and navigating tabs', () => {
  const windows = [window(1, [
    tab(1, 'https://example.com/1'), tab(2, 'https://example.com/2', { status: 'loading' }),
    tab(3, 'https://example.com/3', { pendingUrl: 'https://example.com/4' }), tab(4, ''), tab(5, 'invalid'),
    tab(6, 'chrome-extension://own-id/duplicates.html'), tab(7, 'https://example.com/7', { incognito: true }),
    tab(8, 'about:blank'), tab(9, 'file:///local/example.md'), tab(10, 'chrome://settings/'),
  ]), window(2, [tab(11, 'https://example.com/11')], { incognito: true }), window(3, [tab(12, 'https://example.com/12')], { type: 'popup' })];
  assert.deepEqual(collectSearchTabs(windows, 'own-id').map(item => item.id), [1, 8, 9, 10]);
});

test('current-window-first search retains the same stable window labels as duplicate review', () => {
  const result = collectSearchTabs([window(8, [tab(8, 'https://example.com/8')]), window(2, [tab(2, 'https://example.com/2')])], 'own-id', 8);
  assert.deepEqual(result.map(item => [item.id, item.windowLabel]), [[8, 'Window 2'], [2, 'Window 1']]);
});

test('keyword search groups exact GitHub hosts first and retains full distinct comment links', () => {
  const first = 'https://github.com/example/app/issues/1203#issuecomment-7281717894';
  const second = 'https://github.com/example/app/issues/1203#issuecomment-7132602325';
  const tabs = collectSearchTabs([window(1, [
    tab(1, 'https://example.com/1203', { title: 'APP notes' }),
    tab(2, first), tab(3, second), tab(4, 'https://github.com.evil.example/1203', { title: 'App mirror' }),
    tab(5, 'https://gist.github.com/1203', { title: 'App gist' }),
    tab(6, 'https://github.com/example/app/issues/1230'),
  ])], 'own-id');
  const matches = findTabMatches(tabs, ' APP 1203 ');
  assert.deepEqual(matches.github.map(item => item.id), [2, 3]);
  assert.deepEqual(matches.github.map(item => item.url), [first, second]);
  assert.deepEqual(matches.other.map(item => item.id), [1, 4, 5]);
  assert.deepEqual(findTabMatches(tabs, '  '), { github: [], other: [] });
  assert.deepEqual(findTabMatches(tabs, 'missing'), { github: [], other: [] });
  assert.equal(findTabMatches(tabs, '7132602325').github[0].id, 3);
});

function focusFixture(change = {}) {
  const reviewed = { id: 8, windowId: 3, url: 'https://github.com/example/app/issues/1203#issuecomment-91' };
  const current = { ...reviewed, status: 'complete', ...change };
  const calls = [];
  const api = {
    tabs: {
      get: async id => { calls.push(['get', id]); return current; },
      update: async (...args) => { calls.push(['tab', ...args]); },
    },
    windows: { update: async (...args) => { calls.push(['window', ...args]); } },
  };
  return { api, reviewed, calls };
}

test('Go to tab activates the existing reviewed tab and window without navigation or creation', async () => {
  const { api, reviewed, calls } = focusFixture();
  await activateSearchTab(api, reviewed);
  assert.deepEqual(calls, [['get', 8], ['tab', 8, { active: true }], ['window', 3, { focused: true }]]);
});

test('changed comment hash, moved, loading, incognito, and disappeared results never activate', async () => {
  const variants = [
    { url: 'https://github.com/example/app/issues/1203#issuecomment-92' },
    { windowId: 9 }, { status: 'loading' }, { pendingUrl: 'https://example.com' }, { url: '' }, { incognito: true },
  ];
  for (const change of variants) {
    const { api, reviewed, calls } = focusFixture(change);
    await assert.rejects(activateSearchTab(api, reviewed), /changed, moved, or started loading/);
    assert.deepEqual(calls, [['get', 8]]);
  }
  const { api, reviewed, calls } = focusFixture();
  api.tabs.get = async () => { throw new Error('No tab with id: 8.'); };
  await assert.rejects(activateSearchTab(api, reviewed), /No tab/);
  assert.deepEqual(calls, []);
});

test('starting close or refresh while a result is being checked cancels focus before activation', async () => {
  const { api, reviewed, calls } = focusFixture();
  let enabled = true;
  const get = api.tabs.get;
  api.tabs.get = async id => { const result = await get(id); enabled = false; return result; };
  await assert.rejects(activateSearchTab(api, reviewed, () => enabled), /interrupted/);
  assert.deepEqual(calls, [['get', 8]]);
});

test('selection cancellation and API failures do not continue into later focus operations', async () => {
  const blocked = focusFixture();
  await assert.rejects(activateSearchTab(blocked.api, blocked.reviewed, () => false), /interrupted/);
  assert.deepEqual(blocked.calls, []);
  const failed = focusFixture();
  failed.api.tabs.update = async () => { throw new Error('Tab closed'); };
  await assert.rejects(activateSearchTab(failed.api, failed.reviewed), /Tab closed/);
  assert.deepEqual(failed.calls, [['get', 8]]);
  const interrupted = focusFixture();
  let enabled = true;
  interrupted.api.tabs.update = async (...args) => { interrupted.calls.push(['tab', ...args]); enabled = false; };
  await assert.rejects(activateSearchTab(interrupted.api, interrupted.reviewed, () => enabled), /interrupted/);
  assert.deepEqual(interrupted.calls, [['get', 8], ['tab', 8, { active: true }]]);
});
