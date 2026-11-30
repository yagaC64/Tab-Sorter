# GitHub comment cleanup and open-tab search validation

Version 1.3.0 groups plain GitHub issue/PR pages with their issue-comment links and adds title/link search before duplicate cleanup. All 87 automated checks and four isolated Chromium suites passed. Existing exact-address matching and protected-tab behavior remain covered.

## Candidate

- Based on main `5edf8e8015db186b40d8fa8a4b62c0a7f8017353`.
- Production source SHA-256: `250c9a425db7d1e1781098f57414599c617e8ee7634d55602f6d667ca113542e` (sorted relative paths plus file contents, each separated by NUL bytes, covering `extension/`, the two native Python files, and the installer launcher).
- Environment: macOS 27.0.1 arm64, Node 26.13.1, Python 3.15.2, Playwright 1.63.0, Chrome for Testing 153.0.8010.12.
- Manifest changes are limited to version 1.3.0. Extension identity, permissions, native helper, and installer are unchanged.

## Evidence

| Check | Result |
| --- | --- |
| `npm test` | 75 JavaScript and 12 native-helper checks passed: 11 core, 14 worker, 25 duplicate, 17 tab-manager, 8 search, and 12 Python |
| `node tests/github-search-browser-smoke.mjs` | Plain issue/PR pages retained; highest numeric comment retained without a plain page; protected comments kept; exact query/anchor/repository/file boundaries preserved |
| Search and navigation in the same suite | GitHub results above other sites; full URLs and multiple keywords; cross-window focus; no new tabs, navigation, reordering, or changed duplicate selections; stale comment link rejected; literal titles and empty results handled |
| Actual closure in the same suite | Exactly five chosen extras closed across two windows; exact surviving IDs and relative order matched expectations; plain/latest keepers and protected/nonmatching tabs remained |
| `node tests/duplicates-browser-smoke.mjs` | Existing default/individual/all selection, exact matching, stale navigation, protected copies, review replacement, keeper loss, and safe rendering passed |
| `node tests/tabs-browser-smoke.mjs` | Existing picker order, selection, focus, protection, whole-window closure, and narrow layout passed |
| `node tests/browser-smoke.mjs` | Existing sorting, grouping, pins/fixed sites, automatic sorting, snapshots, preferences, and missing-helper recovery passed |
| Static and visual checks | JavaScript syntax, manifest/package consistency, whitespace, and 390px/1080px layouts passed |

The pre-feature duplicate implementation failed all eight new duplicate regressions while its original 17 tests passed. Focused negative controls independently exercised same-thread full-URL revalidation, inactive-first close ordering, and stale search-target rejection. Search and duplicate cards use consistent window labels even when the current window is not the lowest-ID window.

Browser runs used disposable profiles and synthetic pages. [Desktop workflow](assets/2026-11-30-github-link-search.png) and [narrow layout](assets/2026-11-30-github-link-search-narrow.png) show the tested interface. Each suite establishes a bounded execution, not a long-term reliability measurement.

## Operational boundary

The GitHub exception is limited to HTTPS `github.com` issue/PR pages and `#issuecomment-N` links. It chooses the highest numeric comment ID locally when no plain page exists; it does not read comment creation/edit timestamps or account/page data. Unsupported anchors and subpages retain exact matching. Selected tabs and keepers retain their full reviewed URLs for stale checks.

Installed-profile acceptance for version 1.3.0 is NOT RUN. Reload Tab Sorter on Chrome's Extensions page in each installed profile, then reopen the popup. No reinstall, helper update, or additional permission is required. Personal browser tabs were not used for testing.
