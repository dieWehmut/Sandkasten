# 公开工作台与博客运行接口

这里的示例把一个专用的、匿名访问的代码运行服务放在单独的 HTTPS 站点中。浏览器直接向站点提交源码。服务端通过回环接口连接 API。公开站点只代理语言列表、一次运行、单个结果和健康检查。

## 先准备独立服务

- 在支持 cgroup v2、挂载和进程命名空间的 Linux 主机上按[项目部署说明](../../README.md)准备 API、运行器、专用数据库和只读工具链根目录。给运行器单独的 cgroup 委托。若使用 systemd 的 `DelegateSubgroup=supervisor`，先确认系统支持该设置。API、数据库、运行器通信端口只绑定回环接口。
- 本例 HTTP API 在 `127.0.0.1:18091`，运行器使用独立的 `127.0.0.1:18092`。服务端使用独立、可轮换的调用凭据。API 的 CORS 来源只填实际的工作台与博客来源，含协议和主机名，省去路径。业务表与管理账户不能与公开运行器共用。
- 工具链根目录只装运行所需的软件与库。检查动态加载器、语言包、完整编译器子程序、R 的基础包、可用的 C.UTF-8 locale 和私有的设备挂载点。可以用 `werkzeug/rootfs/prepare-rootfs.sh --source / --target /opt/sandkasten/rootfs` 从宿主工具链生成 root 所有、`0755` 的只读 guest rootfs，并预建 `/workspace`、`/tmp`、`/proc`、`/dev`、`/.sandkasten-empty`。在真实主机跑隔离测试以及各语言的简单输入输出。预检、内核或资源限制失败时保持服务关闭。
- 匿名站点的访问者可以提交代码。来源检查仅限制浏览器跨站读取。仍需配置工作进程、内存、时长、输出、并发、每地址请求量和全站请求量。不要通过公共运行器提交密钥、个人资料或私有代码。掌握某个任务 ID 的人可能读到相应输出。
- 新建服务时可以在专用数据库中审查并单独执行 [retain-public-jobs.sql](retain-public-jobs.sql)。在新的插入发生时，它尝试清理完成时间超过一小时的任务，并保留最近 512 个已完成任务以内的数据。运行中的任务不会被清理。没有后续提交时不会触发清理，不能承诺固定时刻删除。该脚本会删除历史记录，勿在共享或存档数据库上运行。

## 构建工作台

在仓库根目录使用 Node.js 22.18 或更高版本。部署目录须为新路径，脚本拒绝覆盖既有文件。

```sh
npm ci --prefix apps/web
npm run build:hosted --prefix apps/web
node --test einsatz/public-runner/stage-web.test.mjs
node einsatz/public-runner/stage-web.mjs ./web-release
```

脚本生成 HTML、同源的 `config.js`、两个带 SHA-256 查询参数的静态资源和两份预压缩副本。保留默认的 `apps/web/dist` 给本机应用或 Pages 使用。发布时校验源文件和服务器上的哈希，在各资源就位后最后替换 HTML。公开的配置只包含 `location.origin`。博客和 GitHub Pages 的 API 地址单独配置为工作台的 HTTPS 来源。

## 设置站点

1. 在 [site.conf.example](site.conf.example) 中替换 `code.example.org` 和 `blog.example.org`。使用专用证书和目录。核对环境中的语言列表，确认 `/opt/sandkasten/webui` 只含部署文件。
2. 在 Nginx 的 HTTP 配置上下文中引入此站点配置。检查 `http_realip` 和 `http_gzip_static` 支持。若使用 Cloudflare，核对其[公开地址范围](https://www.cloudflare.com/ips/)，同时更新两处列表并将回源模式设为 [Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/)。直接接入的主机无需信任代理地址，可移除真实 IP 相关项并使 HTTP 始终跳转到 HTTPS。
3. 把 [public-proxy.inc](public-proxy.inc) 安装到 `/etc/sandkasten/`。在同目录创建仅管理员可读的 `web-auth.inc`，用 `proxy_set_header Authorization` 覆盖上游凭据。不要将这个文件放入静态目录、源代码、构建日志或截图。用 `nginx -t` 验证配置后再重新加载。
4. 以真实博客来源测试预检、提交和结果查询。确认响应不包含凭据，不缓存用户输出。用另一个未授权的测试来源确认预检受限。再从电脑与手机浏览器运行一个短程序，检查状态栏、执行结果、布局和刷新。
5. 如需回退，先让公开运行路径返回维护提示，保留本机回环接口用于检修。更换版本时逐个验证运行器和 API，最后切换静态入口。不要改动其他虚拟主机的认证与转发规则。

## 可选：Go 标准库编译缓存

每个 Go 任务原本在空的私有 `GOCACHE` 中重新编译标准库，在双核主机上首次等待较长。可以在只读工具链根目录放置一个与运行器 Go 版本一致的预编译种子，缩短编译时间。种子只包含标准库的构建缓存；不要在不同任务间共享可写缓存。

1. 用运行器所用的同一个 Go 工具链离线生成种子。脚本只写新目录，拒绝覆盖既有路径，并检查文件类型、缓存条目和 96 MiB 上限。

   ```sh
   einsatz/public-runner/prepare-go-stdlib.sh /usr/local/go /var/tmp/go-stdlib-seed
   ```

2. 把 `/var/tmp/go-stdlib-seed/cache` 安装为只读工具链根目录下的 `/usr/local/runtime/go-stdlib`（root 所有，文件和目录不可被任务用户写入），把 [go-with-stdlib.sh](go-with-stdlib.sh) 安装为 `/usr/local/runtime/go`（0555）。保留原 `/usr/local/go/bin/go` 不变。
3. 让运行器环境的 `LAEUFER_RUNTIME_PATH` 以 `/usr/local/runtime` 开头，例如 `/usr/local/runtime:/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin`，否则任务仍直接调用原 `go`。这可以在服务的环境文件（如 `/etc/sandkasten/laeufer.env`）中设置；重启运行器后检查进程环境和一次实际任务。
4. 包装脚本只对参数为 `build -mod=vendor -trimpath`、`GOCACHE` 为任务私有目录且缓存为空、工具链版本与种子一致的任务，先把种子复制为该任务自己的可写副本，再执行原 `go`。种子缺失、版本不符、缓存非空或执行其他命令时照常调用原 `go`。复制不保留原权限位，任务无法写回种子，任务之间也不共享缓存文件。用 `python3 einsatz/public-runner/go-stdlib.test.py`（需将 Go 加入 `PATH`）验证复用、回退和文件隔离，再用一个实际的 Go 任务核对耗时。

访问 `GET /healthz` 和 `GET /v1/runtimes` 可检查可用性。运行请求使用 `POST /v1/{language}/run` 与 `GET /v1/jobs/{jobId}`。完整任务查询、文件系统、手机控制与运维入口均不通过该站点开放。
