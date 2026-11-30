function stableUrl(tab) {
  if (!tab || tab.incognito || tab.pendingUrl || tab.status === 'loading' || typeof tab.url !== 'string' || !tab.url) return null;
  try { new URL(tab.url); return tab.url; } catch { return null; }
}

/** Keep search independent of duplicate reviews and their closing selections. */
export function collectSearchTabs(windows, extensionId, preferredWindowId) {
  const normal = windows.filter(window => window.type === 'normal' && !window.incognito);
  const labels = new Map([...normal].sort((a, b) => a.id - b.id).map((window, index) => [window.id, `Window ${index + 1}`]));
  const preferred = normal.find(window => window.id === preferredWindowId) || normal.find(window => window.focused);
  normal.sort((a, b) => Number(b.id === preferred?.id) - Number(a.id === preferred?.id) || a.id - b.id);
  return normal.flatMap(window => [...(window.tabs || [])]
    .sort((a, b) => a.index - b.index || a.id - b.id)
    .flatMap(tab => {
      const url = stableUrl(tab);
      if (!url) return [];
      const parsed = new URL(url);
      if (parsed.protocol === 'chrome-extension:' && parsed.hostname === extensionId) return [];
      return [{
        id: tab.id, title: tab.title || url, url, windowId: window.id,
        windowLabel: labels.get(window.id), index: tab.index,
        github: ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname === 'github.com',
      }];
    }));
}

export function findTabMatches(tabs, query) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return { github: [], other: [] };
  const matches = tabs.filter(tab => {
    const text = `${tab.title} ${tab.url}`.toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  });
  return { github: matches.filter(tab => tab.github), other: matches.filter(tab => !tab.github) };
}

/** Activate the same reviewed tab; never open a replacement or navigate a changed tab. */
export async function activateSearchTab(api, reviewed, canActivate = () => true) {
  const checkAvailable = () => {
    if (!canActivate()) throw new Error('Tab selection was interrupted. Refresh results and try again.');
  };
  checkAvailable();
  const current = await api.tabs.get(reviewed.id);
  checkAvailable();
  if (stableUrl(current) !== reviewed.url || current.windowId !== reviewed.windowId) {
    throw new Error('This tab changed, moved, or started loading. Refresh results to locate it.');
  }
  await api.tabs.update(reviewed.id, { active: true });
  checkAvailable();
  await api.windows.update(reviewed.windowId, { focused: true });
}

export function createTabSearch(container, api = chrome) {
  const document = container.ownerDocument;
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const heading = element('h2', '', 'Find an open tab');
  heading.id = 'link-search-heading';
  container.setAttribute('aria-labelledby', heading.id);
  container.classList.add('link-search');
  const hint = element('p', 'hint', 'Search titles or links before clearing extras. GitHub matches appear first; other sites are below. Going to a tab leaves your closing selections unchanged.');
  const label = element('label', '', 'Search open tab titles or links');
  label.htmlFor = 'link-search-query';
  const query = element('input'); query.id = 'link-search-query'; query.type = 'search';
  query.placeholder = 'e.g. 1203, repo name, or a keyword'; query.autocomplete = 'off';
  const toolbar = element('div', 'link-search-toolbar');
  const refreshButton = element('button', 'secondary', 'Refresh results');
  refreshButton.id = 'link-search-refresh'; refreshButton.type = 'button';
  toolbar.append(query, refreshButton);
  const summary = element('p', 'link-search-summary'); summary.id = 'link-search-summary';
  summary.setAttribute('role', 'status'); summary.setAttribute('aria-live', 'polite');
  const results = element('div', 'link-search-results'); results.id = 'link-search-results';
  const error = element('p', 'link-search-error'); error.id = 'link-search-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  container.replaceChildren(heading, hint, label, toolbar, summary, results, error);

  let tabs = [];
  let busy = false;
  let loading = false;
  let focusing = false;
  let refreshId = 0;
  let focusGeneration = 0;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function updateControls() {
    const disabled = busy || loading || focusing;
    query.disabled = disabled;
    refreshButton.disabled = disabled;
    for (const button of results.querySelectorAll('button')) button.disabled = disabled;
    results.setAttribute('aria-busy', String(loading));
  }

  function resultRow(tab) {
    const row = element('div', 'link-search-row');
    const info = element('div', 'link-search-info');
    const title = element('span', 'link-search-title', tab.title);
    const url = element('span', 'link-search-url', tab.url);
    const meta = element('span', 'link-search-meta', `${tab.windowLabel} · Tab ${tab.index + 1}`);
    info.append(title, url, meta);
    const go = element('button', 'secondary go-to-tab', 'Go to tab'); go.type = 'button';
    go.dataset.tabId = String(tab.id);
    go.setAttribute('aria-label', `Go to tab: ${tab.title} — ${tab.windowLabel}, Tab ${tab.index + 1}`);
    go.onclick = async () => {
      if (busy || loading || focusing) return;
      focusing = true; showError(); updateControls();
      const generation = focusGeneration;
      try {
        await activateSearchTab(api, tab, () => !busy && !loading && generation === focusGeneration);
        summary.textContent = 'Switched to the selected tab. Scan duplicates again after inspecting it before closing extras.';
      } catch (reason) {
        showError(reason?.message?.startsWith('This tab ') || reason?.message?.startsWith('Tab selection ')
          ? reason.message : 'Could not go to this tab. It may have changed or closed. Refresh results and try again.');
      } finally {
        focusing = false; updateControls();
      }
    };
    row.append(info, go);
    return row;
  }

  function render() {
    results.replaceChildren();
    if (!query.value.trim()) {
      summary.textContent = 'Enter a keyword or link fragment to find an open tab.';
      updateControls();
      return;
    }
    const matches = findTabMatches(tabs, query.value);
    const count = matches.github.length + matches.other.length;
    summary.textContent = `${count} matching ${count === 1 ? 'tab' : 'tabs'}. Search does not change the duplicate selection below.`;
    for (const [kind, name] of [['github', 'GitHub matches'], ['other', 'Other sites']]) {
      const section = element('div', 'link-search-group'); section.id = `link-search-${kind}`;
      const heading = element('h3', '', `${name} (${matches[kind].length})`);
      heading.id = `link-search-${kind}-heading`; section.setAttribute('aria-labelledby', heading.id);
      section.append(heading);
      for (const tab of matches[kind]) section.append(resultRow(tab));
      if (!matches[kind].length) section.append(element('p', 'hint', `No ${kind === 'github' ? 'GitHub' : 'other-site'} matches.`));
      results.append(section);
    }
    updateControls();
  }

  async function refresh() {
    const request = ++refreshId;
    focusGeneration++;
    loading = true; showError(); updateControls();
    summary.textContent = 'Reading open tabs…';
    try {
      const [windows, current] = await Promise.all([
        api.windows.getAll({ populate: true, windowTypes: ['normal'] }),
        api.windows.getCurrent(),
      ]);
      if (request !== refreshId) return;
      tabs = collectSearchTabs(windows, api.runtime.id, current.id);
      render();
    } catch {
      if (request !== refreshId) return;
      tabs = []; results.replaceChildren();
      summary.textContent = 'The search list could not be refreshed.';
      showError('Chrome could not read the open tabs. Refresh results and try again.');
    } finally {
      if (request === refreshId) { loading = false; updateControls(); }
    }
  }

  query.oninput = () => { showError(); render(); };
  refreshButton.onclick = () => { if (!busy && !loading && !focusing) void refresh(); };
  render();
  return {
    refresh,
    setBusy(value) {
      if (value && !busy) focusGeneration++;
      busy = Boolean(value);
      updateControls();
    },
  };
}
