import { closeAndConfirmTab } from './tab-close.js';

const SCAN_KEY = 'duplicateScan';
const SCAN_LIFETIME_MS = 15 * 60 * 1000;

function stableWebUrl(tab) {
  if (!tab || tab.pendingUrl || tab.status === 'loading' || typeof tab.url !== 'string') return null;
  try {
    const parsed = new URL(tab.url);
    return ['http:', 'https:'].includes(parsed.protocol) ? tab.url : null;
  } catch {
    return null;
  }
}

function protectionReason(tab, groups) {
  if (tab.pinned) return 'Pinned tab';
  if (Number.isInteger(tab.splitViewId) && tab.splitViewId >= 0) return 'Split-view tab';
  if (Number.isInteger(tab.groupId) && tab.groupId >= 0) {
    const group = groups.get(tab.groupId);
    if (!group) return 'Group details unavailable';
    if (group.shared) return 'Shared-group tab';
  }
  return '';
}

function normalWindows(windows) {
  return windows.filter(window => window.type === 'normal' && !window.incognito).sort((a, b) => a.id - b.id);
}

function groupId(tab) {
  return tab.groupId ?? -1;
}

function githubThread(url) {
  const parsed = new URL(url);
  if (parsed.origin !== 'https://github.com' || parsed.username || parsed.password) return null;
  const path = parsed.pathname.match(/^(\/[^/]+\/[^/]+\/(?:issues|pull)\/[1-9]\d*)\/?$/);
  const comment = parsed.hash.match(/^#issuecomment-([1-9]\d*)$/);
  if (!path || (parsed.hash && !comment)) return null;
  const beforeHash = parsed.href.split('#', 1)[0];
  const query = beforeHash.includes('?') ? beforeHash.slice(beforeHash.indexOf('?')) : '';
  return { url: `${parsed.origin}${path[1]}${query}`, commentId: comment?.[1] || null };
}

function preferredCopy(tabs, preferred, preferredTabId) {
  return tabs.find(tab => tab.reason) ||
    tabs.find(tab => tab.id === preferredTabId && tab.windowId === preferred?.id) ||
    tabs.find(tab => tab.active && tab.windowId === preferred?.id) ||
    tabs.find(tab => tab.active) || tabs[0];
}

/** Exact URLs, plus plain GitHub issue/PR pages and their issuecomment links. */
export function findDuplicateGroups(windows, groups = [], preferredWindowId, preferredTabId) {
  const eligibleWindows = normalWindows(windows);
  const preferred = eligibleWindows.find(window => window.id === preferredWindowId) || eligibleWindows.find(window => window.focused);
  const groupMap = new Map(groups.map(group => [group.id, group]));
  const byUrl = new Map();
  eligibleWindows.forEach((window, index) => {
    for (const tab of [...(window.tabs || [])].sort((a, b) => a.index - b.index || a.id - b.id)) {
      const url = stableWebUrl(tab);
      if (!url) continue;
      const thread = githubThread(url);
      const entry = {
        id: tab.id, title: tab.title || url, url,
        windowId: window.id, windowLabel: `Window ${index + 1}`, index: tab.index,
        groupId: groupId(tab), active: Boolean(tab.active), reason: protectionReason(tab, groupMap),
      };
      const key = thread ? `github:${thread.url}` : `exact:${url}`;
      if (!byUrl.has(key)) byUrl.set(key, { url: thread?.url || url, matchType: thread ? 'github-thread' : 'exact', tabs: [] });
      byUrl.get(key).tabs.push(entry);
    }
  });
  const duplicates = [];
  for (const { url, matchType, tabs } of byUrl.values()) {
    if (tabs.length < 2) continue;
    const protectedTabs = tabs.filter(tab => tab.reason);
    let keeperPool = tabs;
    let githubReason = '';
    if (matchType === 'github-thread') {
      const comments = tabs.map(tab => ({ tab, commentId: githubThread(tab.url).commentId }));
      const plain = comments.filter(item => item.commentId === null);
      if (plain.length) {
        keeperPool = plain.map(item => item.tab);
        githubReason = 'Plain GitHub issue/PR page';
      } else {
        const highest = comments.reduce((max, item) => BigInt(item.commentId) > max ? BigInt(item.commentId) : max, 0n);
        keeperPool = comments.filter(item => BigInt(item.commentId) === highest).map(item => item.tab);
        githubReason = 'Highest comment ID in the open links';
      }
    }
    const keeper = preferredCopy(keeperPool, preferred, preferredTabId);
    if (!keeper.reason) {
      keeper.reason = githubReason || (keeper.id === preferredTabId && keeper.windowId === preferred?.id ? 'Original active tab' :
        keeper.active && keeper.windowId === preferred?.id ? 'Active tab in this window' :
        keeper.active ? 'Active tab' : 'First tab');
    }
    duplicates.push({
      url, matchType, keeper,
      protectedTabs: protectedTabs.filter(tab => tab !== keeper),
      candidates: tabs.filter(tab => tab !== keeper && !protectedTabs.includes(tab)),
    });
  }
  return duplicates.sort((a, b) => a.url.localeCompare(b.url, 'en'));
}

function sameReviewedTab(current, reviewed) {
  return current && stableWebUrl(current) === reviewed.url &&
    current.windowId === reviewed.windowId && groupId(current) === reviewed.groupId;
}

/** Close only reviewed candidates, after immediate revalidation of each candidate and its original keeper. */
export function createDuplicateController(api) {
  let operation = null;

  async function readState() {
    const [windows, groups] = await Promise.all([
      api.windows.getAll({ populate: true, windowTypes: ['normal'] }),
      api.tabGroups.query({}),
    ]);
    return { windows, groups };
  }

  function begin(next) {
    if (operation) throw new Error(`A duplicate ${operation === 'close' ? 'close operation' : 'scan'} is already running. Wait for it to finish.`);
    operation = next;
  }

  async function scan(preferredWindowId, preferredTabId) {
    begin('scan');
    try {
      const { windows, groups: tabGroups } = await readState();
      const groups = findDuplicateGroups(windows, tabGroups, preferredWindowId, preferredTabId);
      const scanId = crypto.randomUUID();
      await api.storage.session.set({ [SCAN_KEY]: { scanId, createdAt: Date.now(), groups } });
      return { scanId, groups };
    } finally {
      operation = null;
    }
  }

  async function close(scanId, tabIds) {
    begin('close');
    try {
      if (!Array.isArray(tabIds) || !tabIds.length || tabIds.some(id => !Number.isInteger(id) || id < 0) || new Set(tabIds).size !== tabIds.length) {
        throw new Error('Select one or more unique duplicate tabs to close.');
      }
      const saved = (await api.storage.session.get(SCAN_KEY))[SCAN_KEY];
      if (!saved || typeof scanId !== 'string' || saved.scanId !== scanId ||
          !Number.isFinite(saved.createdAt) || saved.createdAt > Date.now() || Date.now() - saved.createdAt >= SCAN_LIFETIME_MS ||
          !Array.isArray(saved.groups)) {
        throw new Error('This duplicate review has expired or was replaced. Refresh the list before closing tabs.');
      }
      const offered = new Map(saved.groups.flatMap(group => group.candidates.map(candidate => [candidate.id, { candidate, keeper: group.keeper }])));
      if (tabIds.some(id => !offered.has(id))) {
        throw new Error('The selection contains a tab that was not offered for closing. Refresh the list.');
      }
      // Consume the review before side effects so worker restarts and retries cannot replay it.
      await api.storage.session.remove(SCAN_KEY);
      const result = { closed: [], skipped: [], failed: [] };
      const changedKeepers = new Set();
      // Closing an active tab can activate its neighbor; remove originally inactive selections first.
      const orderedIds = [...tabIds].sort((a, b) => Number(offered.get(a).candidate.active) - Number(offered.get(b).candidate.active));
      for (const id of orderedIds) {
        const { candidate, keeper } = offered.get(id);
        if (changedKeepers.has(keeper.id)) {
          result.skipped.push({ id, reason: 'The kept copy changed or closed. Refresh the list.' });
          continue;
        }
        let current;
        let groupMap;
        try {
          const state = await readState();
          const tabs = normalWindows(state.windows).flatMap(window => (window.tabs || []).map(tab => ({ ...tab, windowId: window.id })));
          const kept = tabs.find(tab => tab.id === keeper.id);
          if (!sameReviewedTab(kept, keeper)) {
            changedKeepers.add(keeper.id);
            result.skipped.push({ id, reason: 'The kept copy changed or closed. Refresh the list.' });
            continue;
          }
          current = tabs.find(tab => tab.id === id);
          groupMap = new Map(state.groups.map(group => [group.id, group]));
        } catch {
          result.failed.push({ id, reason: 'Chrome could not refresh the tab state. Refresh the list and try again.' });
          continue;
        }
        if (!sameReviewedTab(current, candidate)) {
          result.skipped.push({ id, reason: 'This tab changed, moved, or closed since the review.' });
          continue;
        }
        const protectedReason = protectionReason(current, groupMap);
        if (protectedReason) {
          result.skipped.push({ id, reason: `${protectedReason}; this tab was kept.` });
          continue;
        }
        if (current.active && !candidate.active) {
          result.skipped.push({ id, reason: 'This tab became active after the review and was kept.' });
          continue;
        }
        const removal = await closeAndConfirmTab(api, id);
        if (removal.closed) result.closed.push(id);
        else result.failed.push({ id, reason: removal.reason });
      }
      return result;
    } finally {
      operation = null;
    }
  }

  return { scan, close };
}
