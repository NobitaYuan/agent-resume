# Tests

## Desktop and Agent sessions

Run `pnpm desktop:build` and then `pnpm test:desktop` for offline coverage.
Set `AGENTRESUME_TEST_EXE` to the unpacked executable to exercise a particular
build. The suite uses temporary resume folders, simulated Codex App Server
and ACP peers, and the real MCP transport. The panel receives synthetic IPC
events. No signed-in account is required.

The desktop command collects `tests/desktop*.test.mjs` and
`tests/desktop*.e2e.mjs`. Keep live tests outside those patterns. The
[shared launcher](fixtures/desktop-project.mjs) normalizes the project path
for Windows and waits for the editor before replacing IPC handlers. Use
Node.js 22.22 or the version recorded in the current desktop test report.

For focused runs after a desktop build, use the same temporary profiles
as the full suite. To exercise the Windows package, set the environment
variable below. Omit it for the development build.

```powershell
node scripts/package-desktop.mjs --preview=p6-verified
$env:AGENTRESUME_TEST_EXE = (Resolve-Path 'build/release-p6-verified/win-unpacked/AgentResume.exe').Path
pnpm desktop:verify
node --test tests/desktop-first-turn.e2e.mjs tests/desktop-import-ui.e2e.mjs
node --test tests/desktop-document-reader.e2e.mjs
node --test tests/desktop-agent-attachments.test.mjs tests/desktop-recovery.test.mjs
```

The [PDF test](desktop-document-reader.e2e.mjs) checks the packaged worker,
Chinese text, a rasterized page, and an image returned through the MCP
transport to an offline ACP peer. It cannot measure OCR or model quality.
The [recovery tests](desktop-recovery.test.mjs) inject file errors and
interrupt a child process before and after file replacement. See the
[Windows verification notes](../docs/research/desktop-p4-p6.md) for the
coverage of materials, import, preview feedback and conversation recovery.

`pnpm desktop:verify` also compares the bundled `resources/client-licenses.json`
against Vite's desktop client inventory. A matching file can still contain
incomplete entries. The command reports the number without a license
identifier or text. Check these separately before distribution.

On Windows with both CLIs installed, `node --test tests/desktop-agent-signed-out.mjs`
checks the dashboard's model lookup with empty temporary CLI profiles. Set
`AGENTRESUME_TEST_EXE` as above to select the bundled Claude adapter.
The check does not send a prompt or start an interactive login. It runs
separately from the offline suite because it requires installed CLIs.

To rehearse an upgrade, set `AGENTRESUME_OLD_EXE` to the previous P3
package and `AGENTRESUME_TEST_EXE` to the current package. Run
`pnpm test:desktop-upgrade`. The [upgrade test](desktop-upgrade.mjs) creates a
temporary P3 profile, snapshots its database, opens it twice in the new app
and uses a separate restored database for rollback. Both executables must be
trusted local builds. Nothing is installed. The test does not open a live
Agent session or modify an existing app profile.

The [Codex session tests](desktop-codex.test.mjs) cover native thread recovery
with existing ACP-era IDs, concurrent chats, approvals, cancellation and late
writes. The [event tests](desktop-codex-events.test.mjs) check streamed output,
tool status and permission requests. The [settings tests](desktop-codex-settings.test.mjs)
check model capabilities, managed restrictions and turn overrides.
The [activity tests](desktop-codex-activity.test.mjs) check command previews
and exact shell input. The [history tests](desktop-codex-history.test.mjs)
check whether older turns can be matched uniquely across native history pages.
The [timeline test](desktop-codex-timeline.e2e.mjs) exercises grouped and live
commands, child agent rows, idle history updates, receipts, and generic fallback in Electron. Its screenshot
at `build/p3-codex-timeline.png` contains only synthetic data.
The [migration tests](desktop-agent-history.test.mjs) check legacy databases,
transaction rollback and thread ownership. The [thread UI test](desktop-agent-threads.e2e.mjs)
checks draft isolation, search, persisted selection, recovery and disconnect.
The [preview toolbar test](desktop-preview-toolbar.e2e.mjs) checks the paper
edges, scrolling, resizing, dialogs and restoring a collapsed preview.

To check Codex command execution independently of chat, run
`node tests/desktop-codex-command.mjs` after building. It starts the same
local `codex app-server` process as the desktop app and checks for a random
marker in a temporary file via `command/exec` in a read-only sandbox. It opens
no thread, sends no model request and does not exercise the resume MCP.

Live chat tests are opt-in. They use a separate desktop profile and your
signed-in CLI. Codex uses App Server directly. Claude Code uses ACP. Both
can create native sessions. In Windows PowerShell, build and select the app,
then run the checks you need.

```powershell
pnpm desktop:pack
$env:AGENTRESUME_TEST_EXE = (Resolve-Path 'build/release/win-unpacked/AgentResume.exe').Path
pnpm test:desktop-agent-live --connect codex
pnpm test:desktop-agent-live --settings codex
```

Replace `codex` with `claude` to test Claude Code. Neither mode sends a prompt.
`--connect` checks MCP readiness and reconnection after restarting an empty
chat. `--settings` switches available effort and speed choices and restores
the previous values without changing permissions. Codex sends user-selected
overrides on the next `turn/start`, so this checks the picker and session state
only.

Each of the following tests sends one editing request using synthetic files
and can consume model quota.

```powershell
pnpm test:desktop-agent-live --foreground codex
pnpm test:desktop-agent-live --live codex
```

To verify a Codex migration, also set `AGENTRESUME_TEST_LEGACY_EXE` to an
older AgentResume executable using Codex ACP. In `--live codex` the old
build performs the edit and the current build reopens the same temporary
profile. The test compares the local and native thread IDs across restarts.

`--foreground` checks the active preview. `--live` switches to another resume
while the first is being edited. Both check manual edits, the saved document,
version history and reconnection without duplicate messages or writes.
For a separate migration check using a previous build, see
[P3 verification](../docs/research/desktop-p3.md).

## Ordered list numbering

With `pnpm dev` running, use `pnpm test:list-numbering` (or set
`PREVIEW_TEST_URL` for another local address). This uses isolated browser storage
to verify continuation across plain paragraphs, restarting, undo/redo, reload,
PDF markers, nested/custom-start lists, soft line breaks, and the mobile menu.

## Existing Node tests

```sh
pnpm test:ai
```

This includes the numeric-content import regression tests in
`resume-import-content.test.ts` and the existing AI/import tests.

## Resume persistence and font generation

`resume-persistence.test.ts` covers migration under storage quota pressure,
partial document/index failures, retry after freeing space, debounce, and clearing
pending writes. It runs as part of `pnpm test:ai`.

Use a fresh Vite dev server for browser tests that import the store directly;
HMR can otherwise leave the app and the test importing different module URLs.
Each test uses isolated browser storage:

```sh
pnpm dev
node --test tests/resume-persistence.browser.mjs
node scripts/benchmark-resume-persistence.mjs
```

Set `PREVIEW_TEST_URL` to override the server address. The benchmark compares the
previous full-store JSON write with incremental writes in real Chromium
localStorage: 24 default resumes, 100 title edits, five alternating trials. It
flushes every edit to measure serialization/storage cost without counting the
additional benefit of debounce. It does not measure page-load or rendering time.

Font generation regression tests build tiny real fonts, change their character
sets and glyph widths, and verify the regenerated WOFF2 files:

```sh
python -m pip install fonttools brotli
python -m unittest discover -s tests -p 'resume_fonts_test.py'
```

The font generator deliberately regenerates slices from their inputs. A hash of
an old output file is not sufficient to validate an updated font or character set.

## OrcaRouter provider

`tests/orcarouter-auth.test.ts` and `tests/orcarouter-catalog.test.ts` are part of
`pnpm test:ai` and run with fake credentials only: they cover the API-key and PKCE
credential adapters, the authorize/exchange contract, catalog parsing and the
per-capability model filters.

`tests/ai-client.test.ts` verifies the shared 401 reauthentication boundary,
including cancellation and late responses after a credential change. Credit,
permission and service failures do not invalidate a credential.

The sign-in flow follows the [official PKCE documentation](https://docs.orcarouter.ai/getting-started/sign-in-with-orcarouter).
It navigates in the current tab and returns to `/auth/orcarouter/callback` on the
same origin. The verifier and state live only in that tab's session storage and
are consumed once, with a ten-minute limit. Hosted callbacks require HTTPS;
HTTP is accepted only for loopback development. No out-of-band code entry is used.
The browser exchanges through `/api/orcarouter/exchange`; only the server contacts
the configured OrcaRouter auth origin. The upstream POST response lacks CORS
headers, so a browser-direct exchange cannot read it even when preflight succeeds.
The server accepts bounded JSON, rejects cross-site requests, disables caching and
redirects, and never accepts an upstream URL from the request. Server deployments
with a custom auth origin must set `ORCA_AUTH_BASE_URL` to match the browser's
`VITE_ORCA_AUTH_BASE_URL`.
`orcarouter-exchange.test.ts` covers this server boundary with fake credentials.

`tests/orcarouter-live.test.ts` is part of the same command but skips itself unless
`ORCAROUTER_API_KEY` is set, and then talks to `https://api.orcarouter.ai/v1`. It
checks that the live catalog is namespaced, that the multimodal filter is a strict
subset of the text list, that a request through the server's own OrcaRouter path
succeeds, and that a rejected key is reported as an authentication error. Live
counts are printed by the suite itself rather than asserted, so the catalog can
grow without breaking the tests.

With a local production server running, use `pnpm test:orca-browser` to check
real callback URL/state/PKCE contracts, first-time OAuth credential storage, text-only discovery, model selection,
PDF capability persistence, reloads, failed/empty catalogs, upstream error display,
and reauthentication after connection or catalog rejection in Chromium and WebKit.
Replacing the key restores task assignments. Missing or mismatched state, denied/expired grants and replayed callbacks
are rejected before any exchange. Install the browsers with `pnpm exec playwright install chromium webkit`.
Set `TEST_BASE_URL` to target another local port. The suite uses isolated browser
storage and intercepted API responses; it does not authorize a real account.

## Mobile workbench regression

With a production server running (`pnpm build && pnpm start`), install both
browsers and run:

```sh
pnpm exec playwright install chromium webkit
pnpm test:mobile
```

Use production mode to avoid the development-only React Grab overlay intercepting
touch input. Set `TEST_BASE_URL` to use another server address. The suite checks tab switching,
short and narrow viewports, simulated 34px bottom insets, editing, desktop layout,
and releasing the page scroll lock when leaving the workbench in Chromium and
WebKit. Viewport resizing approximates available-space changes; physical iOS
keyboard and Safari toolbar behavior still require a device check.

## Body font size browser regression

Requires Node.js 20.19+ (or a supported newer release), the project's pnpm
dependencies, and a Playwright Chromium browser:

```sh
pnpm install --frozen-lockfile
pnpm install:playwright
```

On Linux CI, install browser system dependencies with
`pnpm exec playwright install --with-deps chromium`.

Start the **development** server in one terminal, then run the test in another:

```sh
pnpm dev --host 127.0.0.1 --port 3000 --strictPort
```

```sh
pnpm test:font-size
```

The test uses Vite module imports to exercise existing export and import functions,
so a production/preview server cannot replace the development server. Set
`TEST_BASE_URL` if the development server uses a different address. Optionally set
`TEST_BROWSER_CHANNEL` to `msedge` or `chrome` to use an installed browser instead
of Playwright's bundled Chromium. For example, in PowerShell:

```powershell
$env:TEST_BROWSER_CHANNEL = 'msedge'
pnpm test:font-size
```

Each run creates an isolated browser context and synthetic resume data; it does
not modify resumes in an existing browser session. Screenshots are written under
`node_modules/.cache/font-size/` and should not be committed. The test requires
the local application to load; font and image assets referenced by its sample
resume may require network access.

Coverage includes mouse selection, partial and mixed sizes, default/reset,
formatting preservation, cross-list selections, undo/redo, persistence, global
size inheritance, unchanged section headings, English labels, narrow toolbars,
all nine templates and six body editor entry points. JSON export is downloaded
and passed back through the store's import function. The test also checks a local
long-page PDF download and captures the browser-print document without opening a
print dialog.

The PDF check validates download generation, not visual correctness of every PDF
page. The external PDF service is not contacted. Review screenshots and actual
export layout separately when changing typography or pagination.
