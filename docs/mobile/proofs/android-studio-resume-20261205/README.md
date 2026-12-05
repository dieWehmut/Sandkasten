# Android Studio acceptance resume at d086ec4

Run date 2026-12-05. The source revision is `d086ec4a1fcec8599359afaec41c117d6394b05a`, on branch `verify/resume-android-studio-acceptance`. All work was performed in the isolated worktree `.sandkasten/worktrees/resume-20261205/android-studio-acceptance`. The coordinating agent directed that further heavy runtime processes stop after host memory and swap exhaustion. Runtime outcomes are reported as SKIP where no meaningful test ran. A command that ran and failed is marked FAIL.

## Environment

Ubuntu 22.04.5 LTS on WSL2, kernel `6.18.33.2-microsoft-standard-WSL2`, x86_64. Java Temurin 21.0.13+9 and Node 24.22.1. Linux Android Studio is build `AI-262.10968.63.2622.16840690`, installation name `android-studio-rabbit2-patch1`. Linux SDK `/home/han/Android/Sdk` has ADB 37.0.1-15733141, emulator 37.2.13, build tools 36.0.0, platforms 36 and 36.1, and system images for APIs 30, 34, and 36. Linux AVDs are `sk-api30` and `medium_phone`.

Windows has a separate Android SDK at `C:\Users\han\AppData\Local\Android\Sdk`. Its emulator reports WHPX installed and usable and lists `Medium_Phone_API_37.0`, `Sandkasten_Windows_API37`, and `selbstlauf-qa`. An initial transient ADB listing showed physical Samsung serial `R5CW429EN7F` with Android 16 and model `SM-A545F`. It immediately disappeared and no subsequent ADB server reported a target.

Linux `/dev/kvm` exists as `root:kvm` mode `0660`, while user `han` is not in group `kvm`. `emulator -accel-check` denies KVM access and exits 11. Noninteractive sudo requires a password. A separate Linux software-emulator attempt from another task also failed to load `libxkbfile.so.1`. No group, system package, or global IDE setting was changed.

## Matrix

| Check | Result | Evidence and blocker |
| --- | --- | --- |
| Isolated source revision and static native wiring | PASS | App ID and version `dev.sandkasten.mobile`, versionName `1.0`, versionCode `1`, min SDK 24, compile/target SDK 36, Gradle 8.14.3, AGP 8.13.2. `MainActivity` registers Credentials and Appearance plugins. `CapacitorHttp.request` is used on native Android; the source does not explicitly select an underlying native HTTP implementation. Release cleartext traffic is disabled. Debug local fixtures allow loopback and `10.0.2.2`. |
| Instrumentation definitions | PASS | Seven tests are defined. NativeBridgeTest covers four themes, Keystore isolation and migration, bearer-header loopback HTTP, and 16,384-codepoint body transport. SavedDeviceReconnectTest covers saved-device restoration. CompactSearchWebViewTest has two WebView layout probes. Definitions were reviewed but did not execute. |
| Studio isolated CLI launch | PASS | `studio.sh inspect` started with `STUDIO_PROPERTIES` redirecting config, cache, logs, and plugins to this artifact directory. It returned the inspection argument contract. See `studio-cli.log` and `studio-isolated-idea.log`. |
| Studio project inspection | FAIL | The valid `studio.sh inspect <project> '' <output> -e -format json -v2` invocation exited 124 after 600 seconds with no inspection report. `studio-inspect.log` contains `WARN: Dist index is missing or corrupted; an OLD, DEPRECATED, SOON-TO-BE-REMOVED implementation will be used`. The isolated IDE log stops during startup. `studio-threads.log` is incomplete after resource exhaustion. |
| Native project JVM tests and Android lint | FAIL | First `./gradlew testDebugUnitTest lintDebug` failed evaluating `app/capacitor.build.gradle:10`: generated `capacitor-cordova-android-plugins/cordova.variables.gradle` was absent. `npm ci` completed with 175 packages. The normal `npm run build && npm run sync` was terminated at the coordinator's direction before reaching Gradle. No test or lint assertion ran. Dependency installation reported four vulnerabilities, including one critical, but dependency triage was outside this acceptance. |
| Linux emulator | SKIP | KVM access denied and noninteractive privilege unavailable. The installed Linux QEMU additionally requires `libxkbfile.so.1`. Heavy launch attempts were stopped under resource pressure. |
| Windows WHPX emulator | FAIL | `emulator.exe -avd Sandkasten_Windows_API37 -no-snapshot-load -no-boot-anim -gpu auto` found its API 37 image and attempted an ADB connection. It initialized WHPX and the API 37 image but did not produce an ADB target. No emulator target appeared. The process was terminated. Windows `adb.exe` invocations also failed to return a usable target through WSL interop, including `UtilAcceptVsock:273: accept4 failed 110`. See `windows-emulator.log`. |
| Physical device | SKIP | The initially visible Samsung disappeared before package queries. Subsequent `adb devices -l` returned only `List of devices attached`. |
| Connected instrumentation | SKIP | No authorized ADB target existed. No instrumentation result is inferred from previous runs. |
| Install and current app version | SKIP | No APK built or installed during this run. Historical `local-installed-apk.json` recorded API 36 / Android 16 and APK SHA-256 `db07d75c82e647e5f280a392f1ace11a70ad69aae3b86d64c71d7a6d6b160865` on an older build. This is not current installation evidence. |
| Remote run, input/args/files, bearer transport, polling, cancel, reconnect and output restoration | SKIP | Native fixtures for HTTP and saved-device recovery exist, but no current device ran them. No live Sandkasten API or real remote job was exercised. Historical acceptance records a prior successful job, compiler-error job, cancel job, and theme/restart checks at a previous revision. |
| Current GUI screenshots and app runtime logcat | SKIP | No application launched and no ADB screenshot endpoint existed. |
| Source fixes | SKIP | The static review found no concrete defect. Failed environment/setup attempts are not reported as product defects. |

## Commands and evidence

The exact environment and KVM denial are in `environment.log`. The setup failure is in `jvm-lint.log`. `studio-inspect.log`, `studio-isolated-idea.log`, and the isolation properties record the headless Studio attempt. `windows-emulator.log` records the WHPX attempt. `stopped-processes.txt` records the coordinator-directed termination.

The `historical-reference/` directory copies six pre-existing screenshots from the repository and lists their original paths. Those screenshots were not captured during this run and must not be used as current runtime evidence. No current screenshot was produced.
