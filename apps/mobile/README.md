# Sandkasten Android 手机端

## Android 1.0.3 配对

在电脑上启动 [Windows 手机服务](https://github.com/dieWehmut/Orchester/tree/main/werkzeug/mobile/lan)，打开 Sandkasten 的「设置 → 手机配对」或[电脑本机的配对页](http://127.0.0.1:18082/pairing)。选择手机可访问的电脑地址，点击显示二维码。在手机上进入「设置 → 电脑配对 → 扫码配对」，核对地址后确认连接。也可输入地址并点击眼睛图标核对访问令牌。手机浏览器访问电脑局域网地址的根路径只能查看服务状态。请只在可信网络上使用。

二维码过期后必须重新扫码。访问令牌本身在服务轮换令牌前仍有效。

参照 Orchester 的四导航、六套暗色主题、圆角卡片、底部选择面板和单双栏布局，使用 Sandkasten 自己的品牌与远程代码运行协议。手机编辑源码和项目，在电脑服务上编译、运行、查看输出及停止任务。

## 使用

1. 生产环境启动电脑上的 Sandkasten API、Postgres 和 Rust 运行器。保持 API 回环监听，通过带认证的 HTTPS 反向代理提供访问。访问令牌为电脑配置的 `SANDKASTEN_API_TOKEN`。
2. 手机在“控制台 → 连接电脑”输入电脑地址、名称和访问令牌。未写协议时默认使用 HTTPS 和端口 8080，完整 HTTPS 地址可包含反向代理路径。下面的局域网 HTTP 验收支持 `lan` 和 `debug` APK。
3. 在“项目”页选择运行设备，打开默认 Go/Python 示例或新建项目，从电脑返回的运行时目录中选择语言，编辑源码后保存。
4. 在“任务”工作栏点击“运行”。“输入、参数与文件”可设置入口文件、标准输入、JSON 字符串数组参数、运行超时及最多 32 个文本文件。Go 单文件项目使用默认入口或自定义 `.go` 文件路径。超时为 0 时使用电脑默认值。
5. “输出”显示编译/运行标准输出和错误输出、任务状态、退出码、信号、耗时和截断提示。运行中可停止；停止后继续补取运行器最后的输出。二进制输出不能转成 UTF-8 时保留 Base64 原文，HTML/SVG 作为文本显示。
6. 可连接多台电脑、打开最多 12 个设备/项目工作栏，在任务页或设置页切换单栏/双栏。每栏草稿独立，点击“保存项目”后可在重启后复用。关闭栏和删除本机记录不会取消电脑上的任务。

Android 使用 Keystore 的 AES-GCM 密钥加密保存令牌；设备地址、项目源码、工作栏、主题和布局偏好在本机保存。浏览器预览只在页面内存保留令牌。启动时重连保存的电脑，恢复工作栏与已知任务；每个任务的输出从电脑重新读取。API 没有全量任务列表接口，任务记录只包含该手机提交并保留的 ID。“从本机移除”删除对应电脑的本机凭据和任务记录，服务器令牌仍由电脑配置管理。

Android 主题在原生偏好写入成功后确认保存，启动时从原生偏好恢复，避免快速强退后读到旧 WebView 缓存。保存失败时设置页会提示重新选择。

离线启动时，已保存设备的工作栏和已选任务立即恢复显示；目录连接遇到临时网络故障、HTTP 408/429 或 5xx 时，按 1、2、4、8、16、30 秒间隔自动重试，之后保持最长 30 秒间隔。连接恢复后重新读取历史输出，不重放运行或停止请求。令牌失效、地址错误或本机凭据读取失败需要手动修正；更新令牌、移除设备或关闭应用会结束旧的重试。

已连接的电脑提供 Python 时，控制台会显示“验证执行”。点击后手机提交 `print(input().upper())`，
每次用新的随机短码做标准输入。返回的最终输出与预期一致才会显示“验证通过”。点击“查看任务”
可检查任务 ID、状态、耗时和输出，运行中也能停止。验证任务沿用该设备的历史记录，不覆盖已有项目。
点击设备旁的齿轮可更新令牌。成功返回控制台表示凭据已写入，移除时会等凭据和历史键都清理完毕。

## 发现电脑与检查更新

`lan` 和 `debug` 安装包打开“电脑设备”时会查找响应 Sandkasten 发现请求的电脑。电脑端需要有对应的 UDP 48777 发现服务。通过 Tailscale 子网路由时，在地址栏输入电脑的局域网 IPv4，点击“刷新设备”。如果没有收到回复，仍可手填完整地址，如 `http://10.1.2.3:18082`。直接连接 HTTP 请使用下文允许的私网地址。

刷新不会提交表单或发送令牌。点选电脑会清空输入框里的旧令牌并填入地址。核对地址后输入对应令牌，点击“连接并保存”。已保存的设备在下次启动时自动重连。

在“设置 → GitHub Releases → 检查更新”查找新版本。更新器读取 `dieWehmut/Sandkasten` 的正式发布，标签格式为 `android-v1.0.1`，附件为 `Sandkasten-Android.apk` 和 `Sandkasten-Android.apk.sha256`。下载后会检查 SHA-256、包名、版本和签名，安装由 Android 提示确认。

## 用 WSL 的 Python 网关验收安装版

在仓库根目录运行以下命令。需要 Linux Node.js 22.18+、Python 3、`bwrap`、`prlimit`、`setsid`、
`curl` 和可用的非特权命名空间。可通过 `NODE_BIN` 指定 Linux Node 绝对路径。启动前先检查隔离环境，
检查失败会退出。无需 Docker、数据库或安装系统服务。

```bash
bash apps/mobile/scripts/live-gateway.sh start
bash apps/mobile/scripts/live-gateway.sh status
bash apps/mobile/scripts/live-gateway.sh check
```

这个测试服务绑定 `127.0.0.1:18082`，通过桌面运行器在独立的只读项目中执行 Python，并隔离网络。
仅供可信环境测试。一次执行一个任务，请将 `check` 与模拟器测试串行运行。每个请求至多 64 KiB，
入口和附加文件使用单层英文文件名，支持标准输入、参数与 UTF-8 文本文件，超时上限 30 秒。
最近 32 个任务留在内存。服务状态和日志在 `.sandkasten/android-live/`。
`restart` 会停止正在运行的任务、清空本次服务的内存历史并生成新的测试令牌，之后要重新读取令牌。
`stop` 关闭服务并移除临时令牌文件。重连测试期间保持服务运行。

需要独立的回环端口时，在仓库根目录直接运行 `SANDKASTEN_LAN_BACKEND_PORT=28082 node apps/mobile/scripts/live-gateway.mjs`。此时将电脑的 18082 入口转发到 `127.0.0.1:28082`。脚本仍共用原令牌文件，请避免同时启动两个实例。`live-gateway.sh` 的检查使用默认端口。

### 手机通过可信局域网连接

1. Windows 主控在 `0.0.0.0:18082` 提供仅限本机和同子网的入口，保留认证与限速，转发到 WSL 的 `127.0.0.1:18082`，后端 Host 保持回环地址。不要转发 WebView 调试或管理接口。
2. 手机接入同一可信网络，安装已签名的 `lan` 或 `debug` APK。在“控制台 → 连接电脑”输入完整地址，例如 `http://10.1.2.3:18082`，把示例 IP 换成电脑的实际局域网 IPv4，填入本次网关的临时令牌。HTTP 会明文传输令牌、代码和输出，测试结束后请移除设备并关闭临时入口。
3. 点击“验证执行”，确认“验证通过”并查看随机短码。再从“项目”打开 Python 示例，执行 `import time; print("START", flush=True); time.sleep(25)`，超时设为 30000 毫秒。看到 `START` 后停止，重新打开应用查看同一任务的取消状态和最终输出。

调试 HTTP 仅接受四段十进制私网 IPv4（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`）、`127.0.0.1` 或 `localhost`，不附加路径、账号、查询或片段，不跟随重定向。`release` 只支持 HTTPS。

### Windows ADB 验收

已在 WSL 构建时可直接使用对应的两个 APK。也可在 Windows 的 `apps/mobile` 执行 `npm run build` 和 `npm run sync`，再到 `apps/mobile/android` 执行 `.\gradlew.bat --max-workers=1 :app:assembleDebug :app:assembleDebugAndroidTest`。
在 `apps/mobile/android` 运行下列 PowerShell 命令，替换序列号、WSL 发行版和电脑 IP。LAN 模式无需 `adb reverse`。要单独验证 USB 回环，可将 `$gateway` 改为 `http://127.0.0.1:18082`。
只使用专用模拟器与测试令牌，避免开启命令追踪。
令牌文件权限为 `600`，使用启动服务的 WSL 账号读取。传给 `am instrument` 时值会短暂出现在进程参数中。

```powershell
$serial = 'emulator-5554'
$distro = 'Ubuntu-22.04'
$gateway = 'http://10.1.2.3:18082'
adb -s $serial install -r app/build/outputs/apk/debug/app-debug.apk
adb -s $serial install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
if ($gateway -eq 'http://127.0.0.1:18082') { adb -s $serial reverse tcp:18082 tcp:18082 }
$token = (wsl.exe -d $distro -- cat /tmp/orchester-sandkasten-android.token).Trim()
try {
  if ($token -cnotmatch '^[a-f0-9]{64}$') { throw 'Check WSL test token' }
  adb -s $serial shell am instrument -w -e class dev.sandkasten.mobile.LiveControlTest -e gateway $gateway -e token $token dev.sandkasten.mobile.test/androidx.test.runner.AndroidJUnitRunner
} finally {
  Remove-Variable token
}
```

`LiveControlTest` 应报告 `OK (2 tests)`。去掉 `-e class dev.sandkasten.mobile.LiveControlTest`，
保留 `gateway` 和 `token`，整套应报告 `OK (20 tests)`。缺少参数、服务离线或凭据无效都会失败。
以 JUnit 报告为准，单看进程退出码可能漏掉失败。测试结束后关闭 Windows 临时入口，在 WSL 执行 `bash apps/mobile/scripts/live-gateway.sh stop`。使用了回环映射时再执行 `adb -s $serial reverse --remove tcp:18082`。

- 第一项从控制台验证执行，再通过工作栏运行含标准输入的程序。切换前后台、重建 Activity 后按原 ID
  停止，再次重建后检查取消状态及最终输出。Python 网关还会核对请求计数，预期两次提交和一次停止。
- 第二项让已保存的测试凭据过期，验证 401、更新后的持久化和重建后的输出，再检查移除后的密文和历史键。
  两项都会备份并还原使用的本机记录和已有凭据密文。Activity 重建与强制停止进程分开验收。
- CI 将同一套测试通过 `adb reverse` 接到 18080 上的 Go API 和 Rust 运行器。
  下方独立的 `test:android-e2e` 还需要 Go 编译器，覆盖强退恢复等场景。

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

构建 `lan` 时，先在 `apps/mobile` 执行 `npm run build` 和 `npm run sync`，再进入 `android` 执行 `./gradlew :app:testLanUnitTest :app:assembleLan`。产物 `app/build/outputs/apk/lan/app-lan-unsigned.apk` 不可调试，需签名后安装。覆盖更新时请沿用已安装版本的签名。

## 本机验证

既有 [Studio 验收证据](../../docs/mobile/acceptance.md) 来自 WSL/Linux 版 Android Studio：IDE 完成 Build/Run，安装包上的原生四测由 ADB AndroidJUnitRunner 执行。Windows 版 Android Studio 的 IDE 测试结果单独记录。

Windows 验证时，在 Windows 仓库的 `apps\mobile` 目录运行 `npm ci`、`npm run build` 和 `npm run sync`，然后用 Windows 版 Android Studio 打开该仓库的 `apps\mobile\android`。Gradle JDK 选择 JDK 21，SDK 指向 Windows SDK（通常为 `%LOCALAPPDATA%\Android\Sdk`），安装 Android SDK 36 / Build Tools 36.0.0 并等待同步完成。工程 `compileSdk` / `targetSdk` 为 36；运行设备可选 API 36 或更高，本机现有 Windows API 37 模拟器可用于此项验证。

选择 `app` 配置和对应模拟器，使用 IDE 的 Build 与 Run 按钮构建、安装并启动。安装后可在四个导航页检查主题、项目、运行输出、系统返回及重启恢复。

要让原生测试结果显示在 IDE 中，选择仓库中的[共享配置](android/.run/Sandkasten%20NativeBridgeTest.run.xml) `Sandkasten NativeBridgeTest` 和模拟器，点击 Run，在 Run 面板查看四个测试的测试树和控制台结果。本轮 Windows Studio 在 API 37 模拟器上四项全部通过，结果与截图见[独立验收](../../docs/mobile/acceptance.md#windows-studio-独立验收)。

配置尚未显示时，在 Project 面板打开 `app/src/androidTest/java/dev/sandkasten/mobile/NativeBridgeTest.java`，点击类名左侧绿色运行箭头运行 `NativeBridgeTest`。也可通过 Run → Edit Configurations → 新建 `Android Instrumented Tests`，Module 选择 app 对应模块，Test 选择 Class，填写 `dev.sandkasten.mobile.NativeBridgeTest`。

另有共享配置 `Sandkasten SavedDeviceReconnectTest`，验证保存设备启动时目录服务暂不可用、工作栏立即恢复、网络恢复后自动补取输出，且不重放任务请求。`Sandkasten CompactSearchWebViewTest` 则把提交的 WebUI 生产包提供给安装版 WebView，验证 compact Search sheet 的快捷键/按钮打开、输入聚焦、Escape 与系统返回关闭。桥接测试四项加上这两项回归共六项，再加上连接电脑的两项 LiveControlTest，共八项。

Vitest 使用隔离 HTTP/凭据 fixture 覆盖请求契约、多设备与草稿隔离、异步重连、取消输出补取和本机恢复。原生测试使用安装版 WebView 验证 Keystore 加密、凭据重建、HTTP bearer 请求、主题与系统返回。以下命令用于 WSL/Linux 的原生命令行验证：

```bash
cd apps/mobile
npm run build
npm run sync
cd android
./gradlew --no-daemon :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease :app:assembleDebugAndroidTest :app:lintDebug :app:lintRelease
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r -t app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
# 先按上文在同一台 Linux 主机上启动测试服务
adb reverse tcp:18082 tcp:18082
adb shell am instrument -w -e gateway http://127.0.0.1:18082 \
  -e token "$(cat /tmp/orchester-sandkasten-android.token)" \
  dev.sandkasten.mobile.test/androidx.test.runner.AndroidJUnitRunner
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

## 模拟器联调记录

2026-12-13 在 Windows Android SDK 的 API 37 模拟器安装 debug APK 与测试 APK，使用 `adb reverse` 连接 WSL 的本机测试服务。完整 instrumentation 通过 8 项，包含执行校验、随机标准输入、读回 Python 输出、停止长任务、重建 Activity 和凭据失效后的重新连接。服务计数确认重连没有重发运行或停止请求。另用 `live-gateway.sh check` 检查隔离、超时、并发限制和取消。本次使用桌面运行器，未覆盖生产 Go API、Postgres 或实体手机网络。
