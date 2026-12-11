# Controller Center

一个用于集中管理多台本地 Codex / Claude Code 节点的控制中心。节点上的 Agent 主动连接控制中心，按启动时必选的运行时，通过 `stdio` 驱动本地 `codex app-server`，或通过 Claude Agent SDK 驱动本机已安装的 `claude` CLI；Codex 与 Claude Code 的登录凭据始终留在节点本地。工作区文件默认不上传；文件预览和传输只处理管理员明确选择的文件，节点文件上传、下载可使用 WebRTC 直连或控制中心中转。

产品、可靠性和公网认证方案见 [产品设计](docs/product-design.md)、[可靠性设计](docs/reliability-design.md) 与 [公网认证及节点接入设计](docs/security-enrollment-design.md)。节点工具方案和验证记录见 [节点终端与文件管理设计](docs/node-tools-design.md)。Agent 可用参数、环境变量、优先级和组合示例见 [Agent 客户端命令与配置](docs/agent-cli.md)。代码按这些边界实施。

## 组成

代码位于同一 npm workspace，但三个应用可以分别构建和部署：

- `apps/control-plane`：节点注册、调度、状态持久化、审批和 SSE API。
- `apps/agent`：部署在受控节点，管理本地 Codex App Server 或 Claude Code CLI（每个 Agent 进程只选一种）。
- `apps/web`：独立 React Web 控制台，支持桌面和移动端浏览器。
- `packages/protocol`：控制中心与 Agent 共享的版本化协议，不包含业务运行代码。

```text
Mobile/Desktop Web -- REST + SSE --> Control Plane <-- outbound WSS -- Node Agent -- stdio --> Codex App Server
                                                                         └─ stdio (Claude Agent SDK) --> Claude Code CLI
```

控制中心与 Agent 使用自有 `control-protocol/v5`。Codex JSON-RPC 的版本差异、以及 Claude Code 与 Codex 的语义差异都只在 Agent 内处理；Agent 在 `agent.hello` 中上报 `runtime`（`codex` / `claude`）和 `machineId`，协议仍为 v5，未上报这些字段的旧 Agent 均按 Codex 处理、节点 ID 即机器 ID，现有 Codex 节点无需改动即可继续连接。同一数据目录可同时运行两种运行时，共用一次注册的机器凭证，在节点列表中各为一个节点；Codex 节点沿用机器 ID，Claude 节点 ID 由机器 ID 固定推算，Control Plane 据此校验凭证。Control Plane 保存该字段并在节点 API 返回，Web 在节点列表、会话栏、聊天标题、快速切换、消息中心筛选和节点接入页显示运行时。

Controller Center 与 Agent 各自维护版本号。仅 Web 或 Control Plane 变化时，现有 Agent 无需升级、重新打包或重启；只有协议兼容性或 Agent 运行代码变化时才发布新的 Agent。升级协议时必须先部署并重启 Control Plane，再更新 Agent；`4400 Protocol mismatch` 表示双方协议版本不兼容，不需要重新注册节点。

## 已实现能力

- Web 使用随机管理员 Token 登录，服务端建立 HttpOnly 会话；管理员原始 Token 不进入前端构建、Local Storage 或 URL。
- Web 可生成 10 分钟有效的节点注册 Token；有效期内可在列表查看、复制和确认注册状态，到期自动删除；Agent 首次注册后使用与固定节点 ID 绑定的独立长期凭证。
- “设置 → 节点接入”按系统和架构展示已准备的 Agent 安装包，选择后可下载，并查看 Agent 版本、文件大小与 SHA-256；当前下载目录提供 v0.3.27 Linux x64/glibc 与 macOS ARM64 包（两者均待实机验证），并保留 v0.3.26 用于回退；安装包不能跨系统使用。普通下载接口沿用管理员登录态，也支持复制一小时有效的安装包专用下载链接；验证范围见[本轮实机反馈](docs/node-tools-design.md#1019-linux-与-macos-实机反馈及提交前检查)。
- Agent 注册、心跳、断线检测和自动重连；凭据被拒绝（未注册、已撤销或节点已删除）时停止重连并以退出码 78 退出。旧共享 Token 仅在显式设置 `AGENT_SHARED_TOKEN` 时兼容。
- Agent 启动参数必须写明运行时 `codex` 或 `claude`（例如 `./agent.sh start claude`），没有默认值；未写、写错或同时写两个时拒绝启动，且不创建节点状态。Claude 运行时的行为与限制见 [Agent 客户端命令与配置](docs/agent-cli.md#5-claude-code-运行时)。
- Agent 可在启动时显式传入 `--yolo`，以关闭 Codex 审批和沙箱（Claude 运行时对应 `bypassPermissions`）；节点会把当前权限模式上报给中心，Web 在节点名称旁持续显示“全权限”。
- Agent 统一读取 Linux/macOS CLI 常用的代理环境变量；可通过 `--codex-proxy-only` 让控制中心注册、控制通道和附件下载强制直连，同时只让 Codex 子进程继承系统代理。
- Agent 启动目录自动成为不可修改的默认工作空间；还可通过启动配置或 Web 设置为节点登记多个本地路径。
- Web 添加工作空间时由对应 Agent 验证目录存在、可读写并返回规范路径；每次创建会话或新任务前再次验证。
- 每个会话固定绑定一个工作空间；Agent 更换启动目录后，新目录成为默认，仍被会话使用的旧默认目录作为历史工作空间保留。
- 节点默认使用主机名，也可以在 Web 中设置持久化显示名称。
- 节点栏的额度按钮按需查询该节点登录账号的套餐额度：Codex 通过 app-server `account/rateLimits/read`，按窗口时长（5 小时、每周等）命名，不假设 primary/secondary 的含义；Claude 通过 Agent SDK 的 `/usage` 数据（实验接口），优先展示服务端下发的额度行。只有点击时才查询，没有后台轮询或自动重试：打开弹窗先显示数据库里的上次结果，需要重新查询时标明“刷新中”并保留旧数据，查询完成后替换；成功结果 15 分钟内再次打开直接复用，手动刷新在成功后 1 分钟、失败后 10 秒内不可用（失败后 10 秒内重新打开也只显示失败），同节点并发请求合并为一次。最后有效数据与查询时间存入 Control Plane 数据库，离线节点可查看并标明数据时间；API Key 或云厂商登录显示“没有套餐额度”。需要 Agent v0.3.25 及以上。
- Codex（ChatGPT 登录）节点的额度弹窗列出额度重置券：可用张数及每张的获得时间、到期时间与状态，按到期先后排列。可自行选择一张点“使用”，确认框默认焦点为“不使用”，回车或 Esc 只会取消；确认后经 app-server `account/rateLimitResetCredit/consume` 兑换，并立即重新查询一次额度（不受刷新冷却限制）。每次尝试的 ID 即幂等号：超时、断线或控制中心重启导致结果未知时，对同一张券重试会沿用原请求，不会重复扣券；同一节点同时只允许一个重置操作。每次重置的券、时间与结果存入 Control Plane 数据库并在弹窗显示。Claude 没有对应接口。需要 Agent v0.3.26 及以上。
- 节点、工作区、Conversation/Thread 和 Run/Turn 管理；历史会话支持搜索、重命名、置顶、筛选和删除。
- 多节点、多对话；单个节点默认最多并行 5 个顶层任务。工作区已有任务时由用户确认是否仍要并发，确认后不再强制排队。
- 新会话在首次发送时原子创建，使用持久化幂等号避免双击、刷新和重试产生重复会话。
- Agent 通过 `model/list` 发布本机可用模型及思考强度，结果按 Codex 版本在本机缓存 24 小时，Web 可按会话选择。
- 对话输入区支持独立的 Fast 开关，按会话保存，从下一轮生效；正在执行或压缩上下文时不可切换。启用取决于节点 Agent 的 `fast_mode_v1` 能力及 Codex 模型目录，额度消耗更高；关闭时显式恢复普通服务档位，重试保留原任务的选择。协议仍为 v5，旧 Agent 可继续使用，未支持的节点禁用 Fast。
- 每条可见回复可展示近 3 秒的估算输出速度与完成后的平均速度（`≈ tok/s`），使用 Agent 的单调时钟记录首段至末段文字流，不计输入 Token、首次输出前的等待和其他消息之间的工具、审批耗时。实时采样按 25 毫秒合并，只使用最近 3 秒内至少跨越 250 毫秒的有效区间；暂停后样本不足时重新等待，不沿用暂停前的速率。首个分块的 Token 不计入速度分子；仅收到完整回复、旧历史或旧 Agent 没有计时数据时不补算。Token 数按文字估算，受网络分块影响，不代表计费用量或服务端纯生成速度；Codex 的实际累计输出与推理 Token 用量单独保留，可在会话总用量提示中查看。
- 只持久化用户消息、Codex 回复和简洁进度；命令输出、Diff、推理增量和原始事件不会发送到中心。
- 命令执行与文件修改的最小必要确认信息，以及 `request_user_input` 表单。
- 任务追加指令、中止当前轮次和失败状态；中止后可在同一历史会话继续发起新轮次。
- 主内容区消息中心按会话汇总，每个会话只有一条最新任务状态和回复摘要；桌面端保留全局节点菜单，隐藏当前节点的会话栏。完成、失败或等待操作仅在对应会话不可见时形成未读，返回并实际查看会话后自动清除。
- 会话栏操作菜单可对未打开且已读的会话“标记未读”，同步显示会话红点、节点未读会话数和消息中心徽标；会话列表按置顶、未读、时间排序，消息中心未读优先。消息中心支持会话名称/节点名称搜索、节点与状态筛选、全部标为已读，以及失败任务幂等重新执行。消息中心可“选择”后勾选多条“删除所选”，或“全部清除”：只从消息中心移除记录并标为已读，不删除会话；进行中和等待操作的任务不能清除，被清除的会话再有新的运行或通知时重新出现。
- 已读、标记未读和全部已读成功后，直接使用响应里的权威状态与全量计数更新红点；列表排序随后通过 SSE 合并校准。已读刷新约 100ms，采用更早的待执行时间，旧查询不能覆盖已确认操作；不增加轮询或逐节点请求。
- 桌面主界面使用 `Ctrl/Cmd + Shift + ←/→` 按侧栏顺序切换节点，使用 `Ctrl/Cmd + Shift + ↑/↓` 切换当前节点列表中的会话。编辑文本、输入法组字或打开弹窗时保留原有按键行为。
- 全局快速切换支持按节点名称或会话名称搜索所有节点和跨节点历史会话；空关键词不加载历史会话，有关键词时最多返回 10 条会话结果。桌面端可使用 `Ctrl/Cmd + K`，移动端底部工具栏按“节点、消息、搜索、设置”排列，节点入口直接显示在线数/总数。移动端“节点”页直接显示当前会话，节点列表和历史会话分别从左侧抽屉打开（会话顶栏的“节点”“历史”按钮，再次点底部“节点”也可开关节点抽屉）；“消息”页只放消息中心，从中打开任务会切回“节点”页，两页各自保留状态。手机的返回键或返回手势逐层关闭：先关弹窗和菜单，再关设置、快速切换等浮层，再关侧栏（节点、历史、会话文件）和消息中心的选择模式；从“消息”打开的会话返回“消息”，“消息”页返回“节点”页。没有可关闭的内容时，第一次返回只提示“再按一次返回将离开控制中心”，2 秒内再按一次才离开页面。桌面浏览器的返回行为不变。桌面端会话区顶部显示会话名称、状态、节点和工作空间，并提供“终端”按钮。
- 状态提示只用页面已有的数据，不增加服务端请求或轮询，统一为黄色“注意”、红色“危险”。上下文占用按模型窗口占比统一分级，不区分运行时：60% 起标黄“偏高”，80% 起标红“将满”并推荐压缩。等待审批或输入时，运行卡片、会话列表和消息中心使用琥珀色呼吸提示。节点栏中，Agent 低于本次 Web 构建所带版本时显示“↑”可升级；额度按钮依据本浏览器最近一次打开额度弹窗的结果，任一窗口达到 75% 标黄、90% 标红（已重置的窗口不计）；页面打开期间 10 分钟内重连 3 次及以上的节点标为“不稳定”；离线节点悬停显示最后在线时间。
- 会话列表使用服务端名称搜索与游标分页，每页 50 条，浏览器最多缓存 300 条；更早会话继续通过名称搜索访问，不会下载或检索消息正文、代码和附件内容。
- 消息中心汇总和排序后最多展示 200 个会话，未读计数统计完整数据，摘要最多 120 个字符；已读提醒保留 30 天、自动未读保留 90 天，手动未读保留至已读。标记更早会话可恢复提醒入口，任务时间与会话历史保留。
- 默认模型和思考强度按 Codex、Claude 分别设置（Claude 初始为 Opus 5.5 + xhigh），节点不支持偏好模型时回退本机默认；设置页展示构建版本号。
- 文件上传、拖拽和粘贴图片；分片续传、SHA-256 校验和 Agent 本地缓存。
- Agent 本地 SQLite inbox/outbox、命令去重、消息补发和重连状态协调。
- 浏览器 SSE 使用持久游标重放并按资源精准刷新；正常连接时每 60 秒权威同步，断线时每 10 秒兜底轮询，页面恢复可见时立即同步。
- 回复流式刷新时同步渲染 Markdown 和 KaTeX，兼容 `$...$`、`$$...$$`、`\(...\)` 与 `\[...\]`。
- 对话中的本地绝对路径和相对路径由当前会话绑定的 Agent 只读打开，并在独立标签页预览；支持 Markdown、沙箱 HTML、CSV、TSV、常见图片、PDF、JSON、常见脚本/配置文件和其他文本文件，外部 URI 不会请求 Agent。
- 每个会话持久保存成功打开过的文件路径，并在可折叠的右侧文件栏按最后查看时间倒序展示；重复打开自动去重，点击时重新读取最新内容，删除只移除查看记录。
- 长对话默认读取最近 60 条消息，可按游标加载更早消息；历史阅读窗口最多保留 500 条，并提供“返回最新消息”，同时使用动态高度虚拟列表，避免长时间挂机或连续翻页导致前端内存无限增长。
- 已就绪且没有运行中任务的会话可在输入框附近手动压缩上下文；操作需要二次确认，压缩状态可跨刷新和短暂断线恢复，聊天记录不会被删除。
- Codex App Server 错误会归类为上下文超限、额度/限流、登录失效、服务或响应流中断、沙箱、安全策略、无效请求等稳定业务类型，同时保留简短上游诊断信息。
- 控制中心 SQLite WAL 持久化与审计数据。
- 手机端分层导航、底部输入区、安全区适配和全宽审批卡片。

## 环境要求

- Node.js 24.x 为构建基线；Agent 安装包运行时支持 Node.js 24 及以上，较新主版本提示兼容状态并实际检测原生模块。
- Agent 节点已按所选运行时安装并登录 `codex` CLI 或 Claude Code（`claude`）；登录用户须与 Agent 运行用户一致。
- 控制中心到 Agent 不需要入站网络；Agent 只需能访问中心的 WSS 地址。

当前已使用 `codex-cli 0.154.0` 完成联调验证。Agent 同时兼容旧版 `on-request` / `workspace-write` 枚举和新版官方文档中的命名。

## 本地启动

安装和构建：

```bash
npm install
npm run build
```

完整构建会同时生成 `artifacts/controller-center-agent-v<版本>-<系统架构>.tar.gz`。只需重新构建 Agent 安装包时可执行：

```bash
npm run package:agent
```

新包通过构建检查并成功生成后，会自动清理同一输出目录中更早版本的安装包和源码归档，只保留当前 Agent 版本和上一个版本（便于回退）的各系统/架构包；构建失败时保留原包。也可执行 `npm run clean:agent-packages` 清理已有历史包。设置 `AGENT_PACKAGE_OUTPUT_DIR` 时只处理指定目录。

终端一，启动控制中心：

```bash
AGENT_SHARED_TOKEN=local-agent-token npm run dev:server
```

首次启动会在 `data/secrets/admin-token` 随机生成管理员 Token。另开终端查询：

```bash
npm run admin -- admin-token show
```

终端二，启动节点 Agent：

```bash
CONTROL_CENTER_URL=ws://127.0.0.1:8787/agent/connect \
AGENT_TOKEN=local-agent-token \
AGENT_NAME=local-dev \
npm run dev:agent -- codex --yolo --codex-proxy-only
```

运行时参数 `codex` 必填，改为 `claude` 即驱动本机 Claude Code。`--yolo` 是显式的全权限开关：它会关闭 Codex 的审批与沙箱隔离；不传时仍使用默认的 `workspaceWrite` 安全模式。`--codex-proxy-only` 是进程级网络策略；不传时 Agent 与 Codex 都遵循系统代理环境变量，传入后 Agent 自身强制直连而 Codex 仍继承代理。Agent 启动命令所在目录就是默认工作空间（通过 npm 启动时使用 npm 保留的原始调用目录，而不是 workspace 包目录）。`AGENT_WORKSPACES` 仅用于追加由部署配置维护的工作空间；若其中包含启动目录，该项会被识别为默认项。

终端三，启动 Web：

```bash
npm run dev:web
```

打开 `http://127.0.0.1:5174` 并使用上面的管理员 Token 登录。开发服务器会把同源 `/api`、`/agent/connect`、`/agent/enroll` 和附件下载代理到本机控制中心。如果开发版使用与控制面配置不同的 Origin，启动时通过 `CONTROL_PROXY_ORIGIN=https://control.example.com` 让开发代理重写 Origin，无需放宽生产控制面的 CORS 白名单。

当共享控制面按 HTTPS 生产域名签发 `Secure` 会话 Cookie 时，5174 开发代理会把它转换为仅供本地 HTTP 使用的 `cc_dev_session` HttpOnly Cookie，并在转发请求时映射回控制面所需名称。因此 `http://localhost:5174` 与 `http://127.0.0.1:5174` 都可登录，且不会影响 `https://c.llmdev.cn` 上的生产 Cookie。

### 生产环境与发布

生产域名 `c.llmdev.cn` 指向公网入口。公网入口通过 SSH 隧道访问应用主机，后者运行 Web 和 Control Plane。

- 公网 Nginx 在 443 终止 TLS，经隧道的 `127.0.0.1:18080` 访问应用。80 端口提供 ACME HTTP-01 验证及 HTTPS 跳转。`certbot.timer` 负责续期，续期后重新加载 Nginx。
- 应用 Nginx 只监听 `127.0.0.1:8080`，从 `/var/www/controller-center-web/current` 提供 Web 静态文件，并将 API、SSE、WebSocket 和文件请求转发给 Control Plane。隧道专用账号只允许转发到该应用端口。
- Control Plane 由 `controller-center-control-plane` systemd 服务管理，监听 `127.0.0.1:8787`。日志写入 `/var/log/controller-center/control-plane.log`，按周轮转。`PUBLIC_ORIGIN` 和 `CORS_ORIGIN` 默认使用生产域名，`TRUST_PROXY` 默认为 `true`，主机级覆盖写在 `/etc/controller-center/control-plane.env`。
- 应用主机的 `data/` 保存 SQLite、密钥、附件和备份，`artifacts/` 保存 Agent 安装包。生产服务使用 Ubuntu 24.04 和 Node.js 26。

真实机器名称、IP、SSH 账号和部署路径保存在开发机仓库根目录的 `.deploy-local/inventory.md`。从 `deploy/production.env.example` 创建 `.deploy-local/production.env`，填入应用主机的 SSH 目标和绝对部署路径。发布脚本优先采用显式传入的 `CONTROLLER_CENTER_DEPLOY_HOST` 和 `CONTROLLER_CENTER_REMOTE_ROOT`，其余值读取本地文件。Git 和 rsync 均排除 `.deploy-local/`，凭据由各主机管理。

在开发机发布时，当前工作区（含未提交改动）经 rsync 同步到应用主机，再在主机上安装依赖、编译并重启相关组件。同步会保留 `data/`、`node_modules` 和编译产物。依赖只在 `package-lock.json` 变化时重装，且只安装服务端所需的 workspace。

```bash
npm run deploy:remote -- control-plane   # 只更新 Control Plane
npm run deploy:remote -- web             # 更新 Web 和应用 Nginx 配置
npm run deploy:remote -- all             # 两者都更新（默认）
npm run deploy:remote -- sync            # 只同步代码并安装依赖
```

Agent 安装包在开发机用 Node.js 24 构建（`npm run package:agent`），`artifacts/*.tar.gz` 会随每次发布镜像到主机。Control Plane 重启后才会提供新版本下载。应用主机上的 `npm run deploy:control-plane:production`、`npm run deploy:web:production` 是上述命令在主机侧执行的步骤，也可登录主机直接运行。Web 发布只保留当前与上一个 release。

首次配置公网入口和隧道时，按以下步骤安装主机配置。

1. 在应用主机按 `deploy/ssh/controller-center-backend.conf.example` 配置隧道专用账号，将 `tunnel-user` 替换为实际账号，验证 `sshd -t` 后加载配置。从单机部署迁移时，在公网入口切换完成后停用应用主机上旧的公网 Nginx 配置 `controller-center-web.conf`。
2. 按 `deploy/edge-tunnel.env.example` 创建 `.deploy-local/edge-tunnel.env`，填写实际隧道 SSH 目标并安装到公网入口的 `/etc/controller-center/edge-tunnel.env`。边缘主机使用 `/etc/controller-center/backend-tunnel-key` 认证，应用主机公钥须按 `controller-center-backend` 别名写入 `/etc/controller-center/backend-known-hosts`。将 `deploy/systemd/controller-center-edge-tunnel.service` 安装到 `/etc/systemd/system/`，执行 `systemctl daemon-reload` 和 `systemctl enable --now controller-center-edge-tunnel`。
3. 在公网入口使用 `/var/www/controller-center-acme` 作为 HTTP-01 验证目录。证书签发到 `/etc/letsencrypt/live/c.llmdev.cn/` 后，安装 `deploy/nginx/controller-center-edge.conf` 并在 `nginx -t` 通过后加载。将 `deploy/letsencrypt/reload-controller-center-nginx` 安装为 `/etc/letsencrypt/renewal-hooks/deploy/` 下的可执行钩子。

本机开发服务（5174）可以直接代理到生产控制面，共享节点、会话与登录：

```bash
CONTROL_PROXY_URL=https://c.llmdev.cn CONTROL_PROXY_ORIGIN=https://c.llmdev.cn npm run dev:web
```

生产控制中心不要直接执行 `node apps/control-plane/dist/index.js`，统一由 systemd 管理。

若临时通过域名反向代理 Vite 开发服务，可用逗号分隔的 `WEB_ALLOWED_HOSTS` 配置 Host 白名单，默认允许 `c.llmdev.cn`。生产 Web 由应用 Nginx 提供构建后的静态文件。

## 独立部署

### 控制中心和 Web

复制环境变量模板并启动两个独立容器：

```bash
cp deploy/control.env.example deploy/.env
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d --build
```

`control-plane` 和 `web` 是两个容器，可部署到不同主机。分开部署时，设置：

- `PUBLIC_CONTROL_API_URL`：默认留空并使用 Web 容器的同源反向代理；只有 API 单独使用其他域名时才填写。
- `WEB_ORIGIN`：Web 的完整 Origin，用于 CORS。
- `AGENT_SHARED_TOKEN`：默认不设置，旧共享 Token 接入关闭；只在迁移尚未注册的旧 Agent 时临时设置。新节点不共享长期令牌。

默认部署只映射 Web 端口，Nginx 同时转发 API、SSE、节点注册、Agent WebSocket 和附件下载，因此访问者不需要单独映射控制中心端口。公网部署必须在外层 Nginx 启用 TLS，并把 `WEB_ORIGIN` 设为实际的 `https://` Origin。

管理员 Token 在首次启动时随机生成到持久化数据卷，不会写入 Web 镜像。可在服务器本机查询、轮换或撤销全部登录会话：

```bash
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec control-plane \
  node apps/control-plane/dist/admin-cli.js admin-token show
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec control-plane \
  node apps/control-plane/dist/admin-cli.js admin-token rotate
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec control-plane \
  node apps/control-plane/dist/admin-cli.js sessions revoke-all
```

成功登录后使用 HttpOnly、SameSite=Strict 的服务端会话；空闲有效期 7 天，最长有效期 30 天。轮换管理员 Token 会立即撤销全部现有会话。

### Agent

Agent 需要直接访问本机 Codex、Git 和工作区，因此推荐作为宿主机服务运行，而不是放入容器。登录 Web 后进入“设置 → 节点接入”，可选择并下载匹配系统/CPU 架构/libc 的客户端安装包；该包已经包含编译结果、生产依赖和 PTY 原生模块，无需在节点上执行 `npm install` 或 TypeScript 编译。

```bash
cc_agent_archive=controller-center-agent-linux-x64-glibc.tar.gz
tar -xzf "$cc_agent_archive"
sudo mv controller-center-agent /opt/controller-center-agent
/opt/controller-center-agent/agent.sh login
```

也可以在仓库执行 `npm run package:agent` 后，从 `artifacts/` 取得同一压缩包。服务部署参考：

- `deploy/systemd/controller-center-agent.service`
- `deploy/agent.env.example`

Agent 的运行用户必须对配置的工作区具有适当权限，并且该用户需要完成所选运行时（Codex 或 Claude Code）的本地登录。`AGENT_DATA_DIR` 不设置时默认使用 `~/.controller-center-agent`，它保存稳定节点身份而不决定默认工作空间；默认工作空间仍由启动目录决定。
systemd 的 `WorkingDirectory` 决定该节点的默认工作空间；独立包中的示例默认为 `/opt/controller-center-agent`，正式部署时应改成希望交给 Codex 使用的工作目录。
仓库中的 systemd 示例通过 `agent.sh start` 启动，其中的 `<codex|claude>` 占位符须换成该节点的运行时。需要审批时把 `--yolo` 换为 `--safe`；控制中心流量也应使用代理时把 `--codex-proxy-only` 换为 `--all-proxy`。
客户端运行与注册支持的完整参数列表见 [Agent 客户端命令与配置](docs/agent-cli.md)。

从 v0.3.33 起，通过安装包内的 `agent.sh start` 启动后，可从节点列表顶部的「节点维护」更新 Agent、重启、检查和更新当前运行时的 CLI。节点维护可批量选择在线且有可用更新包的节点。旧节点首次切换时保留原工作目录与 `AGENT_DATA_DIR`。

独立客户端和发布压缩包提供快捷脚本，默认连接本项目的公开控制中心，并以全权限、控制链路直连模式启动：

```bash
./agent.sh login
./agent.sh start codex   # 或 ./agent.sh start claude，简写 ./agent.sh claude
./agent.sh status
```

从 Agent v0.3.23 起 `start` 必须选择运行时，没有默认值；Codex 节点升级时把原来的 `./agent.sh start` 改为 `./agent.sh start codex`（systemd 在 `ExecStart` 中写 `codex`）即保持原有行为。可用 `./agent.sh start codex --safe` 恢复审批与沙箱，或用 `./agent.sh start codex --all-proxy` 让控制中心连接也按系统代理规则访问。

新节点首次接入：先在 Web 的“设置 → 节点接入”生成注册 Token，再在节点执行以下命令。命令只要求控制中心域名，Token 会通过不回显的交互输入读取；公网地址必须为 HTTPS。

```bash
AGENT_DATA_DIR=/var/lib/controller-center-agent \
npm run agent:enroll -- --server https://control.example.com --codex-proxy-only
```

注册命令是独立进程，因此若注册也需要绕过系统代理，必须同样传入 `--codex-proxy-only`。注册成功后，中心地址与该节点的独立凭证保存到 `AGENT_DATA_DIR/connection.json`（权限 `0600`），之后启动 Agent 不再需要配置域名或 Token。自动化环境可临时使用 `CONTROLLER_CENTER_ENROLLMENT_TOKEN` 环境变量，避免把 Token 写入命令行参数和 shell 历史。

## 常用配置

控制中心：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CONTROL_PORT` | `8787` | API 与 Agent WSS 端口 |
| `CONTROL_DATA_DIR` | `<启动命令所在目录>/data` | SQLite 数据与附件目录；建议生产环境显式配置绝对路径 |
| `AGENT_SHARED_TOKEN` | 空（关闭） | 旧 Agent 迁移用共享令牌；未设置时不接受任何共享 Token 接入，迁移期需设为高强度随机值 |
| `ADMIN_TOKEN` | 空 | 仅在管理员 Token 文件尚不存在时作为首次引导值；通常留空自动生成 |
| `ADMIN_TOKEN_FILE` | `<CONTROL_DATA_DIR>/secrets/admin-token` | 本机可查询的管理员原始 Token 文件，权限 `0600` |
| `ENROLLMENT_DISPLAY_KEY_FILE` | `<CONTROL_DATA_DIR>/secrets/enrollment-display-key` | 注册 Token 临时展示内容的本机加密密钥，权限 `0600` |
| `AGENT_ARTIFACT_DIR` | `<启动命令所在目录>/artifacts` | 供已登录管理员下载的 Agent 安装包目录；文件名必须与当前 Agent 版本一致 |
| `PUBLIC_ORIGIN` | 与 `CORS_ORIGIN` 相同 | 浏览器访问的公开 Origin；HTTPS 时启用 Secure 会话 Cookie |
| `TRUST_PROXY` | `false` | 控制面仅位于可信反向代理之后时设为 `true`，用于正确识别登录限流来源 IP |
| `CORS_ORIGIN` | `http://localhost:5173` | 允许的 Web Origin，逗号分隔；节点工具 WebSocket 要求明确列出的 Origin |
| `NODE_FILES_QUOTA_BYTES` | `8589934592` | 节点文件专用暂存总配额（8 GiB），创建任务时预留 |
| `NODE_FILES_DISK_RESERVE_BYTES` | `536870912` | 文件暂存必须保留的磁盘余量（512 MiB） |
| `NODE_TERMINAL_LIMIT` | `8` | 单节点同时打开的 PTY 上限，Agent 也可设置 |
| `NODE_FILE_CONCURRENCY` | `2` | 单节点正在传输/校验的文件任务上限，Agent 也可设置 |
| `NODE_FILES_STUN_URLS` | Cloudflare、Twilio、Google 三个地址 | 逗号分隔的 STUN 候选地址；未设置使用默认列表，显式留空只交换主机候选，首版不使用 TURN |

Agent：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CONTROL_CENTER_URL` | 注册记录或 `ws://127.0.0.1:8787/agent/connect` | 显式覆盖中心 Agent 通道；注册后通常无需设置 |
| `AGENT_TOKEN` | 注册凭证或 `dev-agent-token` | 仅未注册节点使用的旧共享 Token；本机已有独立注册凭证时自动忽略 |
| `AGENT_NAME` | 当前主机名 | 首次注册时报告的节点名称；可在 Web 中设置显示名称 |
| `AGENT_DATA_DIR` | `~/.controller-center-agent` | 本地身份与可靠队列 |
| `AGENT_WORKSPACES` | 空数组 | 可选的附加工作空间 JSON 数组；不能覆盖由进程当前目录决定的默认工作空间 |
| `MAX_CONCURRENT_RUNS` | `5` | 单个节点的最大活动任务总数；超过后排队 |
| `AGENT_NETWORK_ACCESS` | `false` | Codex workspace sandbox 默认网络权限 |
| `CODEX_BIN` | `codex` | Codex CLI 路径 |
| `CLAUDE_BIN` | `claude`（按 `PATH` 查找） | Claude Code CLI 路径，仅 Claude 运行时使用 |
| `HTTP_PROXY` / `HTTPS_PROXY` | 空 | 系统 HTTP(S) 代理；支持大写和小写变量 |
| `ALL_PROXY` | 空 | 未配置协议专用代理时的后备代理；当前支持 HTTP(S) 代理地址 |
| `NO_PROXY` | 空 | 默认模式下不使用代理的地址；支持大写和小写变量 |

Agent 日常运行须写明运行时 `codex` / `claude`，并支持 `--yolo` 和 `--codex-proxy-only`；首次注册支持 `--server`、`--token` 和 `--codex-proxy-only`。详细说明、安全注意事项及环境变量优先级见 [Agent 客户端命令与配置](docs/agent-cli.md)。

## API 概览

- `GET /api/nodes`
- `PATCH /api/nodes/:id`
- `POST /api/nodes/:id/access/revoke`（撤销节点独立凭证并断开连接）
- `DELETE /api/nodes/:id`（删除离线节点及其全部会话、审批、命令记录和凭证；在线节点需先撤销接入或停止 Agent）
- `GET/POST /api/nodes/:id/workspaces`
- `PATCH/DELETE /api/nodes/:nodeId/workspaces/:workspaceId`
- `POST /api/nodes/:nodeId/workspaces/:workspaceId/validate`
- `GET/POST /api/conversations`
- `PATCH /api/conversations/:id`（重命名、置顶）
- `POST /api/conversations/start`（首次发送时幂等创建会话和首轮任务）
- `GET /api/conversations/:id?messageLimit=60&beforeMessage=<cursor>`（最近消息与向前分页）
- `DELETE /api/conversations/:id`
- `GET /api/conversations/:id/workspace-file-history`（按最后查看时间读取当前会话的全部文件历史）
- `DELETE /api/conversations/:id/workspace-file-history/:fileId`（仅删除文件查看记录）
- `POST /api/conversations/:id/workspace-files`（从会话绑定的 Agent 创建短时只读文件预览）
- `GET /api/workspace-files/:id`（登录后读取短时预览元数据）
- `GET /api/workspace-files/:id/content`（登录后读取短时预览内容）
- `POST /api/conversations/:id/runs`
- `POST /api/runs/:id/steer`
- `POST /api/runs/:id/interrupt`
- `POST /api/runs/:id/retry`（失败或中止任务幂等重新执行）
- `GET /api/approvals?status=pending`
- `POST /api/approvals/:id/resolve`
- `GET/PATCH /api/settings`
- `GET /api/agent-package`（当前 Agent 各平台安装包版本、大小和 SHA-256）
- `GET /api/agent-package/download?target=linux-x64-glibc`（登录后下载指定目标安装包）
- `POST /api/agent-package/download-link`（登录后生成所选安装包的一小时下载链接，可跨设备使用 wget/curl）
- `GET/POST /api/enrollment-tokens`（管理员创建与查看注册状态）
- `DELETE /api/enrollment-tokens/:id`（撤销尚未使用的注册 Token）
- `GET /api/task-center`（每个会话一条，返回全量未读会话数、`nodeUnreadCounts` 和 `revision`）
- `POST /api/conversations/:id/unread`（会话级标记未读；正在查看时返回 409，重复标记不增加记录）
- `POST /api/conversations/:id/read`（同时清除自动和手动未读）
- `POST /api/notifications/read-all`
- 上述已读/未读写接口成功返回 JSON：`changed`、`conversationId`（全部已读为 `null`）、`unread`、`unreadAt`、`manualUnreadAt`、全量 `unreadCount`/`nodeUnreadCounts` 和 `revision`；幂等重复操作也返回当前权威状态。会话列表查询同样返回 `revision`。
- `POST /api/ui/presence`
- `POST/PUT /api/attachments...`（创建、分片上传、完成校验）
- `GET /api/stream?after=<revision>`（可重放 SSE）
- `GET /readyz`

## 节点终端与文件管理

选择在线节点后，可通过“新开终端”和“节点文件”打开独立标签页。两者优先打开当前会话的工作空间，新会话使用已选的工作空间，无工作空间时打开默认目录。文件目录失效时会提示并回退到默认目录。桌面端会话标题栏的“终端”按钮同样按工作空间打开。终端按工作空间打开需要 Agent v0.3.27 及以上（`terminal_workspace_v1`），旧 Agent 在默认目录打开并提示升级。终端为真实 PTY，可使用 Vim/tmux 等程序，关闭或断线后结束。右键粘贴剪贴板文本，`Shift + 右键` 打开浏览器菜单。文件管理提供目录浏览、批量上传和下载，单文件最大 1 GiB，整批同名覆盖一次确认。

2026-10-08 已实现 WebRTC 直连上传/下载、开页检测和独立的传输方式选择，并更新生产 Web 与 Control Plane；节点 Agent 独立升级。Agent v0.3.17 起声明 `node_files_direct_v1`，旧 Agent 继续中转。可用时默认直连，已选直连任务失败后须用户确认才创建中转新任务并从头传输。直连下载在网页流式保存；初始选择中转仍交给 Chrome 原生下载。STUN 默认候选为 `stun:stun.cloudflare.com:3478`、`stun:global.stun.twilio.com:3478`、`stun:stun.l.google.com:19302`；可通过 `NODE_FILES_STUN_URLS` 覆盖，显式留空关闭 STUN。文件页显示可展开的诊断详情，失败时展开，并向浏览器控制台输出地址错误和连接阶段；单个 STUN 错误不直接判定整个直连不可用。v0.3.22 客户端新增会话 Fast 档位和估算输出速度，修正密集分块与暂停恢复的速度采样，保留发送排队修复及 Node 24 及以上运行支持；用户已于 2026-10-26 反馈该版本 Linux 与 macOS 包实测未发现异常；测试直连仍以两端实际设备和网络结果为准。完整生命周期、验证边界与生产发布记录见 [节点工具设计](docs/node-tools-design.md)。

已实现的终端与中转文件工具需要对应 Web、Control Plane 以及 Agent v0.3.14 或更新版本；缺少工具 capability 的旧 Agent 继续支持原有聊天，工具入口显示升级提示。后续仅缺少直连能力的 Agent 保留中转入口。

## 安全边界

- Web 管理员可以登记 Agent 运行用户有权访问的任意本地目录；这等同于授予后续 Codex 会话在该目录中工作的能力。
- 管理员 Token 原文仅保存在控制中心本机权限为 `0600` 的文件；数据库只保存哈希，浏览器登录后只持有 HttpOnly Cookie。
- 节点注册 Token 在 10 分钟有效期内可由已登录管理员查看和复制，但仍只能成功使用一次；数据库保存校验哈希及由本机独立密钥加密的临时展示内容，到期自动删除整条记录。节点长期凭证与固定节点 ID 绑定。
- Agent 在保存和实际执行前都验证路径，并始终使用规范绝对路径；目录权限边界由 Agent 的操作系统用户决定。
- 对话文件预览只由明确点击触发：相对路径从会话工作空间或当前已打开文件目录解析，绝对路径可位于工作空间外，因此其读取边界同样是 Agent 运行用户的操作系统权限。仅普通文件可读，拒绝 `/proc`、`/sys`、`/dev` 和设备路径，单文件限制为 8 MiB。
- 预览文件内容只在控制面内存中保留 5 分钟并使用随机 ID，不写入 SQLite；成功打开后只持久保存会话、规范路径、类型、大小和查看时间。删除文件历史只删除这条元数据，不会请求 Agent 删除实际文件。每个会话限流且每个 Agent 限制并发读取。HTML 在无脚本、无同源权限的 iframe sandbox 中渲染，SVG 不直接渲染。
- 默认工作空间只能由 Agent 的进程启动目录决定，不能通过 Web 改名、迁移、停用或删除。
- Agent 默认使用 `workspaceWrite` sandbox 并关闭网络访问；只有在本机启动命令显式传入 `--yolo` 时才切换为无审批、无沙箱的全权限模式，Web 会持续标识该状态。
- 默认情况下 Agent 自身网络与 Codex 都遵循代理环境变量及 `NO_PROXY`；显式传入 `--codex-proxy-only` 后，Agent 自身连接强制直连，代理变量只由 Codex 子进程继承。
- 节点终端和文件管理使用 Agent 的系统用户权限，管理员登录后即可操作；Codex 的审批和 sandbox 配置只约束 Codex 任务，不约束节点工具。
- OpenAI/ChatGPT 凭据始终由节点本地的 Codex 管理。
- Git commit、push 和其他远端写操作仍须在任务中得到明确授权。
