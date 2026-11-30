# Validation results

Keep concise, dated results here when they establish sorting, export, or installation behavior. Link reproducible checks and state any remaining browser or editor acceptance separately.

Use `YYYY-MM-DD-<scope>.md` with the UTC date, source revision or content digest, platform, commands, outcome, and remaining action. Use only the sections needed to understand the result. Tests against synthetic pages may be shared; real browsing history, local identities, and restricted diagnostics belong in the ignored `protected/` folder.

Current GitHub duplicate/search validation is recorded in [2026-11-30-github-duplicate-search.md](2026-11-30-github-duplicate-search.md). Tab-picker validation remains in [2026-11-16-tab-picker.md](2026-11-16-tab-picker.md), earlier duplicate-review results in [2026-11-12-duplicate-review.md](2026-11-12-duplicate-review.md), and initial sorting/export/editor checks in [2026-09-15-tab-sorter.md](2026-09-15-tab-sorter.md). Run unit and protocol tests with `npm test`; actual-browser suites are `node tests/browser-smoke.mjs`, `node tests/duplicates-browser-smoke.mjs`, `node tests/tabs-browser-smoke.mjs`, and `node tests/github-search-browser-smoke.mjs` with Playwright and Chromium available.
