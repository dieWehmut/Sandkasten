# Sandkasten 交付计划

首个交付目标是在博客文章里运行一段 Python，拿到可复查的任务编号、输出和失败原因。
服务器只负责排队、隔离执行和返回结果。GitHub Pages、本地浏览器、Windows 桌面和
Android 分别验证同一套任务协议。各端可以并行开发，公网演示以 P0 验收为前提。

## 2026-12-13 基线

| 观察点 | 已有证据 | 待验证 |
| --- | --- | --- |
| 服务端 | Go API、PostgreSQL 队列和 Rust 运行器已实现，注册表含 58 种运行时。安装器可选择语言，`cli` 模式仅安装后端 | 本轮只做安装预览。目标服务器的内核隔离、已装语言、鉴权和公网连通性仍待实测 |
| Web | `main` 的 `d1dfd6d` 通过了 [Verify](https://github.com/dieWehmut/Sandkasten/actions/runs/47768858773) 和 [Pages](https://github.com/dieWehmut/Sandkasten/actions/runs/47768858748) | 本轮读取的 [Pages 配置](https://diewehmut.github.io/Sandkasten/config.js) 中 `apiBaseUrl` 为空，默认只能编辑。博客配置指向 `https://run.diesw.tech`，本轮访问其 `/healthz` 得到 HTTP 530，尚无在线执行成功的验收记录 |
| Windows | Electron 已有本地工作区、终端、本机运行和 WSL2 隔离运行。[v0.1.0](https://github.com/dieWehmut/Sandkasten/releases/tag/v0.1.0) 已提供 Windows 安装包 | 旧安装包和 Linux 上的 Electron 测试无法证明当前主线的 Windows 安装、升级和真实终端输入可用 |
| Android | Capacitor 客户端已有远程任务和重连能力。[PR #111](https://github.com/dieWehmut/Sandkasten/pull/111) 的已保存设备管理仍待合并 | 12 月 7 日的两次验收各通过 7/8 项，失败位置不同，详见 P1 |

## P0 · 只部署 Linux 代码执行服务

### 最小环境

在独立的 Debian 或 Ubuntu x86_64 主机上准备 PostgreSQL、systemd 和支持 cgroup v2、
命名空间、seccomp 的内核。先用 Python 验证整条路径，随后再按博客示例增加运行时。
以下命令从仓库根目录执行，仅打印安装选择。

```bash
bash werkzeug/install.sh --mode cli --languages python --non-interactive --dry-run install
```

预期输出为 `mode=cli`、`languages=python`、`command=install`。第二阶段可将
`python` 换为 `core`，当前预设含 15 种运行时。实际安装按[部署手册](../handbuch/deployment.md)
在目标机上进行，移除 `--dry-run` 会修改主机。服务器无需浏览器、Electron 或 Android SDK。

### 上线条件

1. **收紧入口。** 安装前先在主机入站规则中封闭 API、gRPC 和数据库端口。安装器默认生成
   `0.0.0.0:8080`，非交互安装会跳过可选域名配置。确认 `/etc/sandkasten/api.env`
   中的监听地址后，仅通过反向代理对外提供 HTTPS。保留安装器生成的数据库配置。
2. **应用配置。** 以下是同机反向代理、单语言预验收的建议值。[活跃任务总量](../schnittstelle/internal/postgres/repository.go)
   包含排队、校验、编译和运行中的任务。两个上限都控制新任务的接收，需按实测资源调整。
   部署、升级或重新选语言后复查环境文件，确保自定义配置仍在。

   ```dotenv
   SANDKASTEN_INSTALL_MODE=cli
   SANDKASTEN_RUNTIME_LANGUAGES=python
   SANDKASTEN_API_HTTP_ADDR=127.0.0.1:8080
   SANDKASTEN_API_GRPC_ADDR=127.0.0.1:50051
   SANDKASTEN_API_CORS_ORIGINS=https://diewehmut.github.io
   SANDKASTEN_MAX_QUEUED_JOBS=2
   SANDKASTEN_MAX_ACTIVE_JOBS=4
   ```

3. **保护公开试跑。** 单独从服务端密钥配置注入 `SANDKASTEN_API_TOKEN`。当前 API
   在令牌为空时接受匿名请求。计划在 HTTPS 网关区分访客会话，按访客限制提交频率、并发和每日用量，
   只允许查询或取消自己的任务，由网关向内部 API 提供服务令牌。上线前验证未授权访问被拒绝，
   超额请求不创建新任务。参考 [OWASP 资源消耗限制](https://owasp.org/API-Security/editions/2023/en/0xa4-unrestricted-resource-consumption/)。
4. **检查隔离和恢复。** 验证 `sandkasten-api`、`sandkasten-laeufer` 与数据库状态。
   按[运行器安全说明](../handbuch/runner-security.md)验收断网、只读根目录、时间、内存、进程和输出上限。
   缺少隔离条件时必须拒绝任务。重启运行器，确认租约恢复和取消后的输出收集，
   再按[数据库手册](../handbuch/database-operations.md)在隔离环境演练备份恢复。

### 博客与项目 Pages 分别验收

| 入口 | 如何接入同一公开 HTTPS 网关 |
| --- | --- |
| [博客](https://github.com/dieWehmut/dieWehmut.github.io) | 核对 `.github/workflows/deploy.yml` 的 `VITE_CODE_RUNNER_API_URL` 和 `src/data/site/config.ts`，用 `src/data/docs/posts/testSandkasten.md` 的代码块验证 `src/utils/codeRunner.ts` |
| [Sandkasten Pages](https://diewehmut.github.io/Sandkasten/) | 在本仓库的 Actions 变量中设置 `SANDKASTEN_API_BASE_URL`，重新发布后核对 `config.js`。保留空值时验收纯编辑模式 |

两个页面共享来源 `https://diewehmut.github.io`。[CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS)
按来源匹配，不包含路径，也不能代替用户鉴权。若换用独立站域名，按浏览器实际来源更新允许列表。
所有静态文件和前端构建变量都只放公开配置。

1. 用真实浏览器验证预检、HTTPS、健康检查与 `GET /v1/runtimes`。确认 Python 可用，
   API 未连接时显示可恢复的错误，保留编辑内容。
2. 在博客运行 `print(input().upper())`，标准输入给出 `sandkasten`。核对
   `POST /v1/python/run` 发送 `source`、`stdin`、`wait: false` 并返回 `jobId`。
   用 `GET /v1/jobs/{jobId}` 轮询到终态，页面应显示 `SANDKASTEN`。在项目 Pages 重复该用例。
3. 分别验证语法错误、超时、断网后按原编号恢复查询，以及通过
   `POST /v1/jobs/{jobId}/cancel` 取消。浏览器停止轮询仅暂停查询。取消后需要等
   `outputReady=true` 再读取最终输出。对照 [API 契约](../handbuch/api.md)记录脱敏结果。
4. 若线上检查失败，暂停网关的新提交，恢复上一个验证通过的服务版本、配置和静态构建。
   分别核对博客入口与 Pages，恢复只读编辑体验后再排查后端。

## P1 · 四端并行验收

| 端 | 首轮可复现的演示 | 故障与恢复 |
| --- | --- | --- |
| GitHub Pages | 发布后核对四个静态文件及公开地址，用真实 API 跑过 P0 的示例 | 配置为空时仍能编辑，避免向静态站误发 API 请求。断线后恢复同一任务的轮询 |
| 本地 GUI | 在 `apps/web` 运行 `npm run serve`，验证浏览器工作区、多文件编辑、保存和结果预览 | 刷新后恢复本地工作区。保留纯编辑模式，测试远端失败时不丢源码 |
| Windows 桌面 | 在 `apps/desktop` 验证 `npm run package:win` 和 `npm run verify:installer`，在 Windows 安装后打开目录、保存、运行、调整终端大小并粘贴多行输入 | 区分本机非隔离执行、WSL2 隔离执行和远端 API。WSL 不可用时提示原因，不能自动切换到本机执行。重启及覆盖安装后复查工作区和终端 |
| Android | 在安装的 APK 上连接服务、提交含标准输入的任务，切换前后台并查看结果 | 断网重连、强制停止后恢复，更新令牌后验证持久化，移除设备后清除凭据及相关历史 |

**优先修复 Android 已保存设备流程。** 在 `savedDeviceControlsUpdateTokenAndRemoveDevice`
中，12 月 7 日本机测试到达移除步骤，预期历史记录键已删除、读取返回 `null`，实际读到字符串 `[]`。
同日 [PR #111 原生 CI](https://github.com/dieWehmut/Sandkasten/actions/runs/47767695755/job/146457863525)
在更早的令牌替换步骤仍读到旧值。分别确认保存成功的信号、异步写入顺序和移除后的存储契约，
保留两条断言的独立证据。更新到当前主线后重跑 8 项原生测试、真实 API 验收和
[Electron 窗口调整测试](https://github.com/dieWehmut/Sandkasten/actions/runs/47767695549/job/146457701775)。

## P2 · 可展示的发布记录

按[四端验证清单](maintenance/four-surface-verification.md)保存版本号、提交、安装包摘要、
运行环境、脱敏任务记录和各端通过数。演示从文章运行代码开始，接着展示 Windows 本地运行与远端执行的差异，
最后展示 Android 上提交的任务如何在断网后恢复。仅将实测通过的运行时、平台和恢复场景写进发布说明。
