# Sandkasten Android 手机端

参照 Orchester 的四导航、六套暗色主题、圆角卡片、底部选择面板和单双栏布局，使用 Sandkasten 自己的品牌与远程代码运行协议。手机编辑源码和项目，在电脑服务上编译、运行、查看输出及停止任务。

## 使用

1. 启动电脑上的 Sandkasten API、Postgres 和 Rust 运行器。API 监听地址需允许手机访问，例如 `SANDKASTEN_API_HTTP_ADDR=0.0.0.0:8080`；访问令牌为电脑配置的 `SANDKASTEN_API_TOKEN`。
2. 手机在“控制台 → 连接电脑”输入电脑 IP、名称和访问令牌。未写协议的地址默认使用 HTTPS 和端口 8080，完整地址可包含反向代理路径。服务没有设置令牌时可以留空。对外连接应通过 HTTPS 反向代理提供；只有 debug APK 为模拟器与设备本机测试 fixture 保留受限的 HTTP 例外。
3. 在“项目”页选择运行设备，打开默认 Go/Python 示例或新建项目，从电脑返回的运行时目录中选择语言，编辑源码后保存。
4. 在“任务”工作栏点击“运行”。“输入、参数与文件”可设置入口文件、标准输入、JSON 字符串数组参数、运行超时及最多 32 个文本文件。Go 单文件项目使用默认入口或自定义 `.go` 文件路径。超时为 0 时使用电脑默认值。
5. “输出”显示编译/运行标准输出和错误输出、任务状态、退出码、信号、耗时和截断提示。运行中可停止；停止后继续补取运行器最后的输出。二进制输出不能转成 UTF-8 时保留 Base64 原文，HTML/SVG 作为文本显示。
6. 可连接多台电脑、打开最多 12 个设备/项目工作栏，在任务页或设置页切换单栏/双栏。每栏草稿独立，点击“保存项目”后可在重启后复用。关闭栏和删除本机记录不会取消电脑上的任务。

Android 使用 Keystore 的 AES-GCM 密钥加密保存令牌；设备地址、项目源码、工作栏、主题和布局偏好在本机保存。浏览器预览只在页面内存保留令牌。启动时重连保存的电脑，恢复工作栏与已知任务；每个任务的输出从电脑重新读取。API 没有全量任务列表接口，任务记录只包含该手机提交并保留的 ID。“从本机移除”删除对应电脑的本机凭据和任务记录，服务器令牌仍由电脑配置管理。

Android 主题在原生偏好写入成功后确认保存，启动时从原生偏好恢复，避免快速强退后读到旧 WebView 缓存。保存失败时设置页会提示重新选择。

离线启动时，已保存设备的工作栏和已选任务立即恢复显示；目录连接遇到临时网络故障、HTTP 408/429 或 5xx 时，按 1、2、4、8、16、30 秒间隔自动重试，之后保持最长 30 秒间隔。连接恢复后重新读取历史输出，不重放运行或停止请求。令牌失效、地址错误或本机凭据读取失败需要手动修正；更新令牌、移除设备或关闭应用会结束旧的重试。

## 构建与安装

要求 Node.js 22.18+、JDK 21、Android SDK 36 / Build Tools 36.0.0。

```bash
cd apps/mobile
npm ci
npm test
npm run typecheck
npm run build:android
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n dev.sandkasten.mobile/.MainActivity
```

设置 `ANDROID_HOME` 指向本机 SDK；本机需要时也设置 `JAVA_HOME` 指向 JDK 21。`npm run sync` 把 Web 构建产物复制到原生工程。普通构建不需要 Python/Pillow；只有重新生成品牌资源时才需运行 `python3 scripts/generate-brand-assets.py`。

### Release 构建、签名和产物

Release 构建默认不签名，输出 `android/app/build/outputs/apk/release/sandkasten-android-<versionName>-release-unsigned.apk`。文件名中的 `unsigned` 明确表示它不能作为已签名的商店或公开安装包交付；Android CI 只发布 debug APK 和 instrumented-test APK，不发布 release APK 或 GitHub Release。

需要本地或私有 CI 签名时，在仓库外保存 keystore，并通过环境变量或 Gradle 属性传入以下四个配置项。四个配置项必须同时提供，keystore 文件必须存在；配置不完整时 Gradle 会在构建前失败，错误信息只包含配置项名称。密码和 keystore 不要写入仓库、命令行日志或 artifact。

```sh
export SANDKASTEN_ANDROID_KEYSTORE_FILE=/absolute/path/to/release.keystore
export SANDKASTEN_ANDROID_KEYSTORE_PASSWORD='...'
export SANDKASTEN_ANDROID_KEY_ALIAS='...'
export SANDKASTEN_ANDROID_KEY_PASSWORD='...'
cd android
./gradlew --no-daemon :app:assembleRelease
```

完整配置时输出 `sandkasten-android-<versionName>-release.apk`。发布者仍需在可信环境中完成 zipalign、APK 签名验证、安装测试、版本管理和自己的发布流程；当前工作流不会代为签名或发布。验证实际产物：

```sh
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose \
  app/build/outputs/apk/release/sandkasten-android-<versionName>-release.apk
```

`versionName` 与 `package.json` 的版本保持一致，`versionCode` 仍需发布者在每次公开分发前按 Android 要求递增。当前仓库不包含签名密钥、发布凭据或已签名的 release APK。

## 本机验证

既有 [Studio 验收证据](../../docs/mobile/acceptance.md) 来自 WSL/Linux 版 Android Studio：IDE 完成 Build/Run，安装包上的原生四测由 ADB AndroidJUnitRunner 执行。Windows 版 Android Studio 的 IDE 测试结果单独记录。

Windows 验证时，在 Windows 仓库的 `apps\mobile` 目录运行 `npm ci`、`npm run build` 和 `npm run sync`，然后用 Windows 版 Android Studio 打开该仓库的 `apps\mobile\android`。Gradle JDK 选择 JDK 21，SDK 指向 Windows SDK（通常为 `%LOCALAPPDATA%\Android\Sdk`），安装 Android SDK 36 / Build Tools 36.0.0 并等待同步完成。工程 `compileSdk` / `targetSdk` 为 36；运行设备可选 API 36 或更高，本机现有 Windows API 37 模拟器可用于此项验证。

选择 `app` 配置和对应模拟器，使用 IDE 的 Build 与 Run 按钮构建、安装并启动。安装后可在四个导航页检查主题、项目、运行输出、系统返回及重启恢复。

要让原生测试结果显示在 IDE 中，选择仓库中的[共享配置](android/.run/Sandkasten%20NativeBridgeTest.run.xml) `Sandkasten NativeBridgeTest` 和模拟器，点击 Run，在 Run 面板查看四个测试的测试树和控制台结果。本轮 Windows Studio 在 API 37 模拟器上四项全部通过，结果与截图见[独立验收](../../docs/mobile/acceptance.md#windows-studio-独立验收)。

配置尚未显示时，在 Project 面板打开 `app/src/androidTest/java/dev/sandkasten/mobile/NativeBridgeTest.java`，点击类名左侧绿色运行箭头运行 `NativeBridgeTest`。也可通过 Run → Edit Configurations → 新建 `Android Instrumented Tests`，Module 选择 app 对应模块，Test 选择 Class，填写 `dev.sandkasten.mobile.NativeBridgeTest`。

另有共享配置 `Sandkasten SavedDeviceReconnectTest`，验证保存设备启动时目录服务暂不可用、工作栏立即恢复、网络恢复后自动补取输出，且不重放任务请求。`Sandkasten CompactSearchWebViewTest` 则把提交的 WebUI 生产包提供给安装版 WebView，验证 compact Search sheet 的快捷键/按钮打开、输入聚焦、Escape 与系统返回关闭。原有桥接测试四项加上两项回归共六项；命令行和 CI 运行完整测试包时会一起执行。测试使用模拟器内或 Android test APK 内的独立 HTTP fixture，保留并恢复应用已有的本机设备与项目数据。

Vitest 使用隔离 HTTP/凭据 fixture 覆盖请求契约、多设备与草稿隔离、异步重连、取消输出补取和本机恢复。原生测试使用安装版 WebView 验证 Keystore 加密、凭据重建、HTTP bearer 请求、主题与系统返回。以下命令用于 WSL/Linux 的原生命令行验证：

```bash
cd apps/mobile
npm run build
npm run sync
cd android
./gradlew --no-daemon :app:assembleDebug :app:assembleRelease :app:assembleDebugAndroidTest :app:lintDebug :app:lintRelease
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w dev.sandkasten.mobile.test/androidx.test.runner.AndroidJUnitRunner
```

安装版端到端脚本要求启动 Android 模拟器和真实 API + Rust 运行器，通过 WebView 调试端口操作实际应用，使用原生 HTTP 桥接执行代码、上传文本文件、触发编译错误、停止运行进程，验证六主题/四导航和强退后恢复；保留 JSON 与 Android 屏幕截图。脚本不清除应用数据，会新增验收项目与任务。

```bash
cd apps/mobile
MOBILE_E2E_ADDRESS=http://10.0.2.2:8080 \
MOBILE_E2E_TOKEN=your-test-token \
MOBILE_E2E_DEVICE=emulator-5554 \
  npm run test:android-e2e
```

应用 ID 为 `dev.sandkasten.mobile`，debug APK 由 [Android CI](../../.github/workflows/mobile.yml) 构建并保留为工作流安装产物；release 构建拒绝 cleartext 和 mixed content。本轮本机结果和截图见 [验收记录](../../docs/mobile/acceptance.md)。debug 包用于开发验收；这里没有声称完成商店发布、release 签名或物理手机验证。
