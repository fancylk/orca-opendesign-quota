# OpenDesign Quota (Multi-Account)

一个支持**多账号**的 OpenDesign Cloud 额度与用量监控 Orca 插件，参考 [wxxb789/orca-opendesign-quota](https://github.com/wxxb789/orca-opendesign-quota) 的状态栏与轮询设计，并借鉴 Antigravity 的多账号管理体验。

## 特性

- **多账号统一管理**
  - 支持在右侧边栏面板中直接**添加 / 更新 / 删除**多个账号（凭证通过 Orca 加密密钥库 `secrets:own` 存储，绝不写入 `storage`、日志或缓存快照）。
  - 支持**置顶当前账号到状态栏**（`Use in bar`）与命令面板快捷切换（`OpenDesign Quota: Next Account`）。
  - **并发拉取与错误隔离**：某个账号 Cookie 过期或报错不影响其他账号展示，且保留旧缓存数据。
- **浏览器登录 + 会话自动续期（不再手工复制 Cookie）**
  - 面板右上角 / 命令面板的 `Browser Login` 会用 Orca 自带的 `agent-browser` 打开一个**独立的 Chrome 窗口**（专用 profile，不碰你日常的 Chrome），登录 OpenDesign Cloud 后插件自动抽取会话 Cookie、调用 `/api/v1/me` 校验并写入 `secrets:own`；窗口随即关闭。
  - **自动续期**：OpenDesign 的会话由 better-auth 管理，`/api/auth/get-session` 在 `updateAge` 之后会把过期时间往后推。插件在会话临近过期（48 小时内）时静默续期一次，正常情况下只要 Orca 在跑，Cookie 就不会因为「放置太久」自然过期（面板上的到期时间会持续往后跳）。
  - 面板展示会话到期时间，临近到期用 `Session expires soon` 徽标提醒；会话真的失效（例如 Orca 关闭超过 7 天、或服务端没开启续期）时，账号错误里会提示 `Browser Login`。
  - 自动发现的本地会话 Cookie（`opendesign-session.json`）也会做同样的续期（只读文件、不回写）；只要用现有的 Chrome 同步脚本刷新过最后一次，之后就不用再手工复制了。
- **双鉴权兼容（开箱即用）**
  - **Browser Session Cookie**（兼容 AgentUsageBar 的 `~/.config/agent-usage-bar/opendesign-session.json` 及裸 `Cookie:` 文本）。
  - **Control Key (`vela_ctrl_...`)**（兼容 AMR CLI `~/.amr/config.json`，含多 profile 配置）。
  - **多账号 JSON**（`{ "accounts": [...] }` 或数组格式）。
- **自动发现本地配置**
  - 默认自动扫描 `~/.config/agent-usage-bar/opendesign-session.json` 与 `~/.amr/config.json`（可在设置中关闭或自定义多行路径）。
  - 与手动托管账号按 `email + workspaceId` 自动去重。
- **状态栏与详情面板**
  - 状态栏精简展示当前账号主额度（例如 `OD 75% · 2`），支持切换「剩余%（Antigravity 风格）」或「已用%（OpenDesign Quota 风格）」，Tooltip 展示所有启用账号概览。
  - 详情面板展示 7 天 / 5 小时窗口额度、真实已用 credits（超额时标红显示）、重置倒计时（`RelativeTime`）、钱包余额与到期时间。
- **健壮轮询**
  - 启动优先复用未过期的本地缓存；失败时指数退避，429 遵守 `Retry-After`；手动全局刷新带 15 秒冷却保护；修改设置时自动中止过期请求并重跑。

## 命令

- `OpenDesign Quota: Refresh All Accounts`（`refresh`）
- `OpenDesign Quota: Open Details Panel`（`openPanel`）
- `OpenDesign Quota: Next Account`（`cycleAccount`）
- `OpenDesign Quota: Browser Login`（`browserLogin`，打开浏览器登录并自动提取 Cookie）

## 设置项

| Key | 默认值 | 说明 |
| --- | --- | --- |
| `pollIntervalSeconds` | `300` | 轮询间隔（60–3600 秒） |
| `apiBaseUrl` | `https://amr-api.open-design.ai` | 默认 API 地址（仅允许 HTTPS 或 loopback） |
| `statusBarDisplay` | `remaining` | 状态栏指标：`remaining`（剩余%）或 `used`（已用%） |
| `autoDiscoverLocal` | `true` | 是否自动发现本地会话/配置文件 |
| `sessionFilePaths` | `~/.config/agent-usage-bar/opendesign-session.json`<br>`~/.amr/config.json` | 每行一个路径，支持多文件与多 profile |
| `browserProfilePath` | `~/.opendesign-quota/browser-profile` | 浏览器登录使用的 Chrome profile 目录（独立于日常 Chrome，可自行改成别的路径） |

## 浏览器登录说明

- 依赖 `agent-browser`：Orca 内置一份（`Resources/agent-browser-<platform>-<arch>`），插件优先用它；独立运行时回退到 PATH 上的 `agent-browser`，可用环境变量 `OPEN_DESIGN_AGENT_BROWSER` 指定路径。本机另装一份：`npm i -g agent-browser && agent-browser install`。
- 登录走的是真实浏览器：Google / GitHub / Apple / 邮箱验证码都能用；插件只读取 `open-design.ai` / `amr-api.open-design.ai` 的 `__Secure-better-auth.session_token*` 与 `vela_auth_device`。
- 登录成功后插件会关闭这个独立窗口；之后靠「会话自动续期」维持，不需要一直开着浏览器。会话真的过期（Orca 停了超过 7 天）时再点一次 `Browser Login` 即可。
- 想复用日常 Chrome 里现成的登录态，可以先跑一次你自己的 Chrome Cookie 同步（例如 `~/.config/agent-usage-bar/sync-opendesign-session.py`），插件会读 `opendesign-session.json` 并对它自动续期；浏览器登录主要用于「已经没有可用 Cookie」的情况。
- Cookie 只写进 Orca 密钥库，不落日志、不写 `storage`、不写其他工具的会话文件；临时 profile 里由 Chrome 自己保存，插件不导出明文副本。
- 登录窗口默认最多等 4 分钟；超时会保留窗口，改好后再点一次 `Browser Login`。若 `agent-browser` 缺失，会直接提示安装命令。

## 权限说明

- `settings:own` — 读取/保存插件设置
- `storage:own` — 保存非敏感的账号元数据、当前选中账号与额度缓存快照
- `secrets:own` — 在 Orca 加密密钥库中保存手动添加账号的 Cookie / Control Key

## 开发与校验

```sh
orca plugin types .
npx tsc -p .
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
orca plugin inspect . --json
```
