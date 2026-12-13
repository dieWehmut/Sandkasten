# Four-surface verification

Sandkasten ships one WebUI payload through four surfaces: the public GitHub
Pages site, a locally served browser build, the Electron desktop app, and the
Android app. This page maps the automated checks that guard each surface to the
workflow or command that runs them and to the host each one needs. Commands are
the ones the repository actually defines; run them from the directory shown.

Source of truth: `.github/workflows/pages.yml`, `.github/workflows/verify.yml`,
`.github/workflows/mobile.yml`, `werkzeug/quality/test.sh`,
`apps/desktop/scripts/{e2e-ide,e2e-refinement,e2e-terminal}.mjs`,
`apps/mobile/scripts/native-e2e.mjs`, `apps/mobile/package.json`, and
`scripts/webui-browser-smoke.mjs`.

## Summary

| Surface | Automated checks | Where they run | Host requirements |
| --- | --- | --- | --- |
| **GitHub Pages (web)** | `npm test`, `npm run build`, `npm run test:browser`, `SANDKASTEN_BUILD_ALREADY_RUN=1 bash scripts/webui-build-test.sh --test`, `bash scripts/pages-artifact-test.sh --check _site`, then `node scripts/pages-postdeploy-smoke.mjs` against the public deployment URL | `.github/workflows/pages.yml` on every push to `main` and on `workflow_dispatch`; deploy job on `ubuntu-latest` | GitHub-hosted `ubuntu-latest`, Node.js 22.18.0 and npm, an installed Chrome/Edge for the smoke (the script never downloads a browser); Pages source set to **GitHub Actions**; optional repository variable `SANDKASTEN_API_BASE_URL`; API CORS for the Pages origin when the API is cross-origin |
| **Local browser build** (`apps/web/dist`) | `npm test`, `npm run typecheck`, `npm run build`, `npm run test:browser`, `bash scripts/webui-build-test.sh --test`, `bash scripts/pages-artifact-test.sh --test` | `.github/workflows/verify.yml` `unit` job on every pull request, push to `main`, and manual dispatch; otherwise a developer machine | Node.js 22.18.0 and npm; Chrome or Edge for `npm run test:browser`; bash with GNU `find` for the distribution scripts (Linux/WSL or Git Bash) |
| **Desktop app (Electron)** | `npm test`, `npm run verify`, `npm run e2e`, `npm run e2e:refinement`; `npm run smoke` and release checks remain local | `.github/workflows/verify.yml`: `unit` runs desktop unit tests, `machine` runs capability probes, and `desktop-e2e` builds the WebUI then runs both E2E suites under Xvfb on `ubuntu-latest` | Node.js 22.18.0, `Xvfb`, `xauth`, Python 3, `git`, and the WebUI development dependencies; the Linux refinement run intentionally skips checks that require Windows `cmd.exe`; WSL2 remains required for isolated-backend execution |
| **Android app** | `npm test`, `npm run build`, `npm run sync`; Gradle `:app:assembleDebug`, `:app:assembleDebugAndroidTest`, `:app:lintDebug`; AndroidJUnitRunner instrumented tests (8 expected, including 2 live); `npm run test:android-e2e` against a real API and runner | `.github/workflows/mobile.yml`: `android` job on `ubuntu-latest` and `native-acceptance` job on `ubuntu-24.04`; triggered by pull requests and pushes to `main` / `feat/android-mobile-remote` when the mobile path filter matches, and by `workflow_dispatch`. Otherwise local Android Studio or emulator | Node.js 22.18+, JDK 21, Android SDK 36 and Build Tools 36.0.0, `adb`; an emulator with hardware acceleration (KVM on Linux); native acceptance additionally needs Go, Rust, PostgreSQL and cgroup privileges |

`./werkzeug/quality/test.sh` (also `make test`) is a local all-in-one entry,
not a CI workflow. It runs the Go and Rust suites, WebUI `npm ci` / `npm test` /
`npm run build`, `scripts/webui-build-test.sh --test`,
`scripts/pages-artifact-test.sh --test`, `scripts/apps-layout-test.sh`, CLI
`node --test`, desktop `node --test`, and mobile `npm ci` / `npm test` /
`npm run build`, and the WebUI `npm run typecheck` gate. It does **not** run the
WebUI browser smoke, the desktop `verify`/smoke/e2e suites, or any
Gradle/Android test.

## GitHub Pages (web)

`.github/workflows/pages.yml` is both the verification gate and the deploy for
the public site at <https://dieWehmut.github.io/Sandkasten/>. It runs on every
push to `main` and on manual dispatch; pull requests do not deploy it.

The workflow performs, in order:

```sh
cd apps/web
npm ci
npm test
npm run build
npm run test:browser
```

It then runs the distribution contract and stages the artifact:

```sh
# From the repository root
SANDKASTEN_BUILD_ALREADY_RUN=1 bash scripts/webui-build-test.sh --test

rm -rf _site
mkdir -p _site
cp -R apps/web/dist/. _site/
# The workflow writes _site/config.js from vars.SANDKASTEN_API_BASE_URL here.
bash scripts/pages-artifact-test.sh --check _site
```

Finally it uploads `_site` with `actions/upload-pages-artifact@v3` and deploys
with `actions/deploy-pages@v4`.

What the steps cover:

- `npm test` runs the WebUI's Vitest suite plus the Node test files
  (`test.mjs`, `tests/serve.test.mjs`, and the browser-smoke library tests).
- `npm run build` produces the four-file distribution
  (`index.html`, `app.js`, `styles.css`, `config.js`).
- `npm run test:browser` drives that distribution in a real Chrome or Edge at
  1440x900, 1024x768, and 390x844 against a mock API; it checks setup flow,
  layout overflow, compact sheets, themes, run success, resume polling, failure
  handling, and the no-endpoint editor-only mode (including the absence of
  `/v1` requests, request failures, console errors, and bilingual guidance). It
  never downloads a browser; set
  `SANDKASTEN_BROWSER_PATH` if auto-discovery fails.
- `scripts/webui-build-test.sh --test` checks that a clean build emits exactly
  the four regular files, that `index.html` loads `config.js` before `app.js`,
  that the tracked `apps/web/dist` files are present and fresh, and that the
  documented contract in `apps/web/README.md` is intact.
- `scripts/pages-artifact-test.sh --check _site` checks the staged artifact:
  exactly four regular files, no directories or symlinks, a single JSON-escaped
  `apiBaseUrl` assignment in `config.js`, and relative `config.js` → `app.js` /
  `styles.css` ordering for the `/Sandkasten/` project path.

After `actions/deploy-pages` succeeds, the same job runs
`scripts/pages-postdeploy-smoke.mjs` against the emitted `page_url`. The public
CDN can briefly retain the previous payload, so the check requests all four
runtime files with a deployment-specific cache-busting query and retries a
complete snapshot up to 12 times. Every attempt requires HTTP 200, non-empty
content, the HTML references above, a valid `config.js`, and byte equality with
the staged `_site` files. The final error names the asset, URL, and failure
instead of reporting a skip.

Host requirements: the GitHub-hosted `ubuntu-latest` image with Node.js
22.18.0, npm, and a preinstalled Chrome/Edge; GitHub Pages configured with
**GitHub Actions** as the source; `SANDKASTEN_API_BASE_URL` is optional (unset
means editor-only static mode). If the API has a different origin, it must
allow the Pages origin through CORS.

> The Pages workflow does not run `npm run typecheck`; that check exists in
> `verify.yml`. The two workflows start independently on a push to `main`, and
> the Pages deploy has no dependency on the Verify workflow. A branch rule that
> requires Verify before merge closes the gap for normal pull requests; the
> deploy job itself still has no `needs` link to Verify. See
> [What no gate covers](#what-no-gate-covers).

## Local browser build

The local browser surface is the committed `apps/web/dist` payload served
without GitHub Pages' config rewrite: `npm run serve` (default
`http://127.0.0.1:4173/`), any static file server, or the server installer,
which copies the same prebuilt four files. The default `config.js` keeps
`globalThis.SANDKASTEN_CONFIG ??= { apiBaseUrl: '' };`. In a normal browser this
is editor-only mode and does not request the page origin's API; the server
installer replaces that staged copy with an explicit current-origin endpoint.

The four-file artifact has no service worker. Static mode retains its editor
workspace in browser storage, but an initial load or reload still needs the
static host. Browser offline support is not part of this deployment contract.

Build and verify it with:

```sh
cd apps/web
npm ci
npm test
npm run typecheck
npm run build
npm run test:browser
npm run serve            # previews apps/web/dist on 127.0.0.1:4173

# From the repository root
bash scripts/webui-build-test.sh --test
bash scripts/pages-artifact-test.sh --test
```

`npm test` covers the Vitest suite, the preview server tests, and the
browser-smoke helper tests. `npm run typecheck` runs `tsc --noEmit` over the
whole project, including tests and the Vite config; `npm run build` alone uses
Vite/esbuild and does not type-check. `npm run test:browser` is the same
real-browser smoke the Pages workflow runs. `npm run serve` serves only the
four distribution files, rejects path traversal, and disables caching.

The two shell checks are the repository contracts: `webui-build-test.sh
--test` rebuilds and checks the committed `apps/web/dist` payload and its
documented contract; `pages-artifact-test.sh --test` validates the Pages
workflow contract and synthetic artifact cases (use `--check <dir>` to check a
real staged directory).

`verify.yml` also runs the repository contracts in its `unit` job:
`bash scripts/apps-layout-test.sh`, `bash scripts/pages-artifact-test.sh
--test`, and `bash scripts/repository-path-test.sh`.

`werkzeug/quality/test.sh` runs `npm ci`, `npm test`, `npm run typecheck`,
`npm run build`, `webui-build-test.sh --test`, and
`pages-artifact-test.sh --test`, but it does not run `npm run test:browser`.

## Desktop app (Electron)

The Electron app loads `apps/web/dist` from disk and adds a real workspace,
local and isolated execution, a native menu/title row, a tray, and a PTY-backed
terminal. Build the WebUI first so the app has a distribution to load.

```sh
cd apps/web
npm ci
npm run build

cd ../desktop
npm ci
npm test
npm run verify           # add -- --json for machine-readable output
npm run smoke
npm run e2e
npm run e2e:refinement
```

What each check does:

- `npm test` runs `node --test tests/*.test.mjs` over the desktop shell:
  workspace path guards, local and isolated runners, IPC and preload contracts,
  menus, tray and update probe, title row/window policy, terminal host,
  packaging, and the CI workflow contract.
- `npm run verify` is the machine-capability probe. It discovers every
  installed terminal profile and runs a one-shot marker through it; it detects
  local runtimes and executes fixtures for `python`, `javascript`, `bash`, and
  `c` when their toolchains are installed; and it probes the WSL2 isolated
  backend. A missing toolchain or backend is reported as `unavailable`, while
  an installed but broken one fails the check.
- `npm run smoke` launches Electron headlessly against the verified
  `apps/web/dist` and asserts that the Vue shell mounted.
- `npm run e2e` launches the real Electron app against a temporary workspace
  (development build, or a packaged executable via
  `SANDKASTEN_E2E_EXECUTABLE=tmp/desktop-dist/win-unpacked/Sandkasten.exe`).
  It drives the explorer, editor, save, file/folder creation, local run, both
  themes, title row and native menus, source control, remote explorer, tray
  update, close-to-tray, and (when WSL2 is available) an isolated run. It needs
  Python 3 on `PATH`, `git`, and `playwright-core` installed under
  `apps/web/node_modules`; it writes `tmp/desktop-ide-light.png` and
  `tmp/desktop-ide-dark.png`.
- `npm run e2e:refinement` drives setup-guide scrolling at 1440x900 and
  1000x720, the empty-editor welcome actions, and the real terminal suite in
  `apps/desktop/scripts/e2e-terminal.mjs`.

Release checks, also local only:

```sh
npm run package:dir       # unpacked build under tmp/desktop-dist
npm run package:win       # NSIS installer (x64 + arm64)
npm run verify:installer  # inspect the installer payload with 7za
```

`verify:installer` checks the built NSIS payload for entries the bundled
nsis7z plugin would silently skip. The desktop app's packaged flow is
documented against the Windows `win-unpacked` output; `package:win` is a
Windows build.

CI placement: `.github/workflows/verify.yml` runs `npm ci && npm test` in the
`unit` job and `npm ci && npm run verify` in the `machine` job. After the unit
job passes, `desktop-e2e` installs the WebUI and desktop dependency trees once
each, builds the WebUI, and runs `npm run e2e` followed by
`npm run e2e:refinement` in independent `xvfb-run` displays on
`ubuntu-latest`. Each command has a 10-minute process timeout and the job has a
25-minute timeout. IDE/refinement logs, Xvfb errors, JSON reports, and
screenshots are uploaded even when a step fails. The Linux refinement report
marks Windows Command Prompt checks as skipped while its remaining Electron
checks must pass. `npm run smoke` and all packaging commands remain local.

## Android app

The Android client is a Capacitor app in `apps/mobile` (`dev.sandkasten.mobile`)
with a Vue WebView and a native bridge. Local build and test:

```sh
cd apps/mobile
npm ci
npm test
npm run typecheck
npm run build
npm run sync
npm run build:android   # build + sync + :app:assembleDebug
```

Or run the Gradle and device steps explicitly:

```sh
cd android
./gradlew --no-daemon :app:assembleDebug :app:assembleDebugAndroidTest :app:lintDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
bash ../scripts/live-gateway.sh start
adb reverse tcp:18082 tcp:18082
adb shell am instrument -w -e gateway http://127.0.0.1:18082 \
  -e token "$(cat /tmp/orchester-sandkasten-android.token)" \
  dev.sandkasten.mobile.test/androidx.test.runner.AndroidJUnitRunner
```

The [mobile guide](../../apps/mobile/README.md) includes the Linux prerequisites,
Windows host commands, service restart and cleanup. The two live tests require
both runner arguments. For `npm run test:android`, pass them after `--` as
`-Pandroid.testInstrumentationRunnerArguments.gateway=...` and
`-Pandroid.testInstrumentationRunnerArguments.token=...` using a disposable credential.
Run on an isolated emulator and check the JUnit summary.
`npm run build:android` is the shortcut for build + sync + debug APK.

The installed-app end-to-end check is `npm run test:android-e2e`, which runs
`apps/mobile/scripts/native-e2e.mjs`:

```sh
cd apps/mobile
MOBILE_E2E_DEVICE=emulator-5554 \
MOBILE_E2E_ADDRESS=http://10.0.2.2:8080 \
MOBILE_E2E_TOKEN=your-test-token \
npm run test:android-e2e
```

The script attaches to the installed app's WebView over the Chrome DevTools
protocol, then drives the real UI against a real API and Rust runner: it creates
Python and Go projects, runs with stdin/args/uploaded files, asserts a real
compiler error, stops a running process, switches six themes, checks single- and
two-column layouts, force-stops and relaunches the app, and verifies Keystore
reconnect plus output restoration. It writes `results.json` and screenshots
under `MOBILE_E2E_OUTPUT` (default
`.sandkasten/mobile-native-e2e` when run from `apps/mobile`, which resolves to
`<repo>/.sandkasten/mobile-native-e2e`). It does not clear
app data and will add acceptance projects and jobs.

CI placement in `.github/workflows/mobile.yml`:

- `android` (`ubuntu-latest`): Node.js 22.18.0, Temurin JDK 21, Android SDK
  `platform-tools`, `platforms;android-36`, `build-tools;36.0.0`; then
  `npm ci`, `npm test`, `npm run build`, `npm run sync`, and Gradle
  `:app:assembleDebug :app:assembleDebugAndroidTest :app:lintDebug`. It uploads
  the debug APK, the instrumented-test APK, and lint reports.
- `native-acceptance` (`ubuntu-24.04`, `needs: android`): starts a PostgreSQL 18
  service, builds the Go API and Rust runner, enables `/dev/kvm`, boots an API
  36 `google_apis` x86_64 Pixel 6 emulator, and runs
  `.github/scripts/mobile-native-acceptance.sh`. That script installs both APKs, forwards loopback port 18080 with `adb reverse`,
  runs the AndroidJUnitRunner suite (the workflow expects `OK (8 tests)`), runs
  `npm run test:android-e2e`, and cross-checks the recorded job IDs against the
  API.

The workflow is path-filtered to `apps/mobile/**`, `schnittstelle/**`,
`laeufer/**`, `speicher/schema.sql`, `.github/workflows/mobile.yml`, and
`.github/scripts/mobile-native-acceptance.sh`, so unrelated pull requests do
not run it. `workflow_dispatch` can always start it.

## Known host limits

### The refinement terminal checks depend on Command Prompt

`apps/desktop/scripts/e2e-terminal.mjs`, called by `npm run e2e:refinement`,
selects a profile matching `/command prompt|\bcmd\b/i`, asserts the shell banner
contains `Microsoft Windows`, uses `cmd.exe` syntax (`set NAME=value`,
`%NAME%`, `^_` escaping), and relies on ConPTY behavior. A Windows host without
Command Prompt fails the terminal checks. On Linux or macOS without a Command
Prompt profile, the terminal portion reports `skipped` and the remaining
refinement checks still run. The refinement suite is not part of any workflow.
Run the full interactive checks on Windows with Command Prompt installed. The
IDE suite in `npm run e2e` has no Command Prompt requirement and selects
`python` or `python3` by platform.

### The isolated backend needs WSL2

`apps/desktop/src/isolated-runner.mjs` is WSL2-only. It probes `Ubuntu-22.04`,
`Ubuntu`, and `Debian` in that order and needs a distro that ships `unshare` and
can create the user, network, and PID namespaces. Where WSL2 is absent,
`npm run verify` reports `Isolated backend: unavailable` rather than failing, which is
exactly what happens on the `ubuntu-latest` GitHub runner: the machine job never
exercises an isolated run. `npm run e2e` also runs its isolated case only when
`window.sandkastenDesktop.isolated.detect()` reports `available`.

### Emulator acceleration

The native Android acceptance job explicitly enables KVM
(`/dev/kvm`, `disable-linux-hw-accel: false`) and boots an x86_64 API 36
emulator. Without KVM on Linux (or WHPX/HAXM-equivalent acceleration on
Windows), the emulator is too slow for the 18-minute test step or fails to
boot. `native-e2e.mjs` also asserts that the selected serial starts with
`emulator-`, so a physical phone cannot be used for this script even though the
app itself runs on one.

### Other host limits

- `npm run test:browser` requires an installed Chrome or Edge; it never
  downloads a browser. Use `SANDKASTEN_BROWSER_PATH` to point at a binary.
- The distribution shell checks use GNU `find -printf` and bash arrays, so run
  them under Linux, WSL, or Git Bash rather than stock macOS `find`.

## What no gate covers

These are real gaps, not aspirations:

- **Windows-only desktop and packaging paths are not covered by CI.** Verify's
  `desktop-e2e` job launches the real Electron app on Ubuntu under Xvfb, but
  the refinement terminal section intentionally skips when Windows Command
  Prompt is unavailable. PowerShell, `cmd.exe`, Git Bash, and WSL terminal
  profiles, `npm run smoke`, package generation, installer verification, and
  release publishing remain outside CI. A Windows job is still required to
  close those gaps.
- **`werkzeug/quality/test.sh` is not run by CI.** It is a local convenience
  gate. It also omits the WebUI browser smoke, desktop
  `verify`/smoke/e2e, and every Gradle/Android test.
- **The browser smoke uses a mock API.** `scripts/webui-browser-smoke.mjs`
  starts `createMockAppServer`; it does not exercise a live Sandkasten API,
  real CORS, or the deployed Pages configuration. Real API integration is
  covered by the Android native acceptance run, not by the web browser smoke.
  The smoke is Chromium-only (Chrome or Edge); no Firefox or Safari run exists.
- **The WebUI freshness check is platform-local.** It rebuilds on the CI
  platform and compares that result with the committed payload; no gate proves
  that another platform emits byte-identical `apps/web/dist` files.
- **Pages deploy is not chained to Verify.** `pages.yml` and `verify.yml` both
  trigger on a push to `main`, independently. `pages.yml` does not run
  `npm run typecheck`, the desktop, CLI, or machine checks; because Vite/esbuild
  strips types, the Pages job alone can deploy a bundle with type errors. A
  repository rule requiring Verify before merge closes that for normal pull
  requests, but the deploy job itself has no dependency on it. The post-deploy
  smoke verifies the deployed HTML and four runtime files, including cache
  convergence with the staged payload. It does not issue live API requests or
  prove the configured API/CORS behavior.
- **The mobile workflow is path-filtered.** A pull request that does not touch
  the paths listed above gets no Android checks at all.
- **Android native acceptance covers one emulator profile.** API 36,
  `google_apis`, x86_64, Pixel 6 only; no physical device and no other API
  levels or ABIs.
- **`npm run verify` exercises only four local runtime fixtures.** It runs
  `python`, `javascript`, `bash`, and `c` when their toolchains exist; the other
  languages the desktop local runner advertises are detected but not executed
  by that check.
- **No CI job executes an isolated run.** The Ubuntu runner reports the
  isolated backend as unavailable; the only automated execution of it is the
  conditional branch in the local `npm run e2e`.
