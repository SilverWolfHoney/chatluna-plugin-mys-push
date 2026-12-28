# chatluna-plugin-mys-push

[![npm version](https://img.shields.io/npm/v/chatluna-plugin-mys-push)](https://www.npmjs.com/package/chatluna-plugin-mys-push)
[![test](https://github.com/SilverWolfHoney/chatluna-plugin-mys-push/actions/workflows/test.yml/badge.svg)](https://github.com/SilverWolfHoney/chatluna-plugin-mys-push/actions/workflows/test.yml)

米游社官方公告、活动与资讯推送插件 —— 把《崩坏：星穹铁道》《原神》《绝区零》《崩坏3》的最新官方消息，自动推送到你的 QQ 群、QQ 私聊或腾讯频道。

## 功能

- **多游戏、多分类**：4 款游戏，公告 / 活动 / 资讯 3 类内容自由订阅。
- **多目标**：QQ 群、QQ 私聊、腾讯频道帖子；同一游戏可配置多个订阅，各自选择分类与目标。
- **自动去重**：按帖子 ID 去重，同一内容出现在多个分类也只推一次。
- **防刷屏**：可设置轮询间隔与每轮推送条数，超出的内容留到下一轮。
- **可靠投递**：每个目标独立确认送达，失败自动重试，重启不丢待发队列。
- **图文 / 视频**：QQ 支持自定义消息模板、配图与视频；频道自动排版为 Markdown 帖子并嵌入图片、视频。
- **测试命令**：随时向当前会话或全部目标试推一条。

## 支持的游戏与分类

| 游戏 | 配置键 |
| --- | --- |
| 崩坏：星穹铁道 | `HSR` |
| 原神 | `GI` |
| 绝区零 | `ZZZ` |
| 崩坏3 | `HI3` |

| 分类 | 配置值 | 内容 |
| --- | --- | --- |
| 公告 | `notice` | 版本更新、活动规则、概率公示、商店上新等 |
| 活动 | `activity` | 社区活动、绘画征集、米游币兑换、激励计划等 |
| 资讯 | `info` | PV、玩法说明、攻略、版本速览等 |

> 分类对应米游社官方帖子接口的 `type=1/2/3`。同一条内容可能同时出现在多个分类，插件按帖子 ID 去重，不会重复推送。

## 环境要求

- [ChatLuna v2](https://chatluna.chat/)（Cordis 4）
- Node.js 24 或更高
- 推送到 QQ 群 / 私聊：一个在线的 OneBot 适配器
- 推送到腾讯频道：安装并登录 `tencent-channel-cli`（`tencent-channel-cli login`）

> 0.3 起仅支持 ChatLuna v2。仍在使用 ChatLuna v1 的用户请继续使用 0.2.3。

## 安装

```bash
chatluna add chatluna-plugin-mys-push
```

也可以在 ChatLuna 控制台的「市场」搜索 `chatluna-plugin-mys-push`。

## 快速开始

在 ChatLuna 控制台的插件配置中，为想订阅的游戏添加一条订阅。下面的配置会把《崩坏：星穹铁道》的「公告」和「活动」推送到 QQ 群 `123456789`：

```yaml
HSR:
  - categories: [notice, activity]
    targets:
      groups:
        - id: '123456789'
```

保存后稍等片刻即可生效（首次轮询在启动约 5 秒后，之后每隔 `intervalMinutes` 分钟一次）。有新内容时会自动推送；想立即验证，可以发送测试命令 `mys-push.test`。

## 配置说明

每个游戏键（`HSR` / `GI` / `ZZZ` / `HI3`）下是一个**订阅列表**，每项订阅的结构如下：

| 订阅字段 | 说明 |
| --- | --- |
| `categories` | 要订阅的分类，可多选：`notice` / `activity` / `info` |
| `enabled` | 是否启用这条订阅，默认 `true` |
| `targets` | 推送目标，可同时配置 `groups` / `privates` / `channels` |

推送目标：

| 目标 | 字段 | 说明 |
| --- | --- | --- |
| QQ 群 | `groups[].id` | QQ 群号 |
| QQ 私聊 | `privates[].id` | QQ 号 |
| 腾讯频道 | `channels[].id`、`channels[].channelName` | 频道名或频道号、板块名或板块 ID |

每条目标都可以加 `enabled: false` 临时停用；`groups` / `privates` 目标还可以用 `botId` 指定单独使用的 OneBot 账号。

完整示例：

```yaml
botId: '10001'          # 可选：默认 OneBot 账号
instanceId: default     # 可选：实例名，多实例时需各不相同

HSR:
  - categories: [notice, activity, info]
    enabled: true
    targets:
      groups:
        - id: '123456789'
        - id: '987654321'
          botId: '10002'    # 这条目标改用另一个 OneBot 账号
      privates:
        - id: '123456'
      channels:
        - id: 你的频道名或频道号
          channelName: 板块名

GI: []
ZZZ: []
HI3: []
```

### 全局设置

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `intervalMinutes` | `15` | 轮询间隔（分钟），最小 1 |
| `maxPerRound` | `3` | 每轮最多推送的帖子数，`0` 表示不限制（上限 10）；按不同帖子计数，同一帖推送到多个目标只算一条 |
| `pushExisting` | `false` | 首次订阅某分类时是否推送当前已有内容；默认只推之后的新内容 |
| `withImage` | `true` | 是否附带图片 |
| `withVideo` | `true` | 视频帖是否附带视频（QQ 群 / 私聊与腾讯频道都生效） |
| `videoQuality` | `480P` | 视频清晰度：`lowest` / `480P` / `720P` / `1080P` / `highest`。按档位选不高于它的最高可用档，默认 480P 更省流量、上传更稳 |
| `withVideoCover` | `false` | 视频帖是否附带视频封面图。默认关闭，避免与视频自带封面重复 |
| `template` | `【{{game}}·{{category}}】{{title}}\n{{link}}` | QQ 群 / 私聊消息模板，变量见下表 |
| `channelCliPath` | `tencent-channel-cli` | 频道 CLI 路径或 Node.js 脚本入口 |
| `botId` | 自动 | 默认 OneBot 账号。只有一个 OneBot 时可省略；有多个时必须指定 |
| `instanceId` | `default` | 实例名。同时运行多个本插件实例时需设置不同值 |

**模板变量**

| 变量 | 内容 |
| --- | --- |
| `{{title}}` | 帖子标题 |
| `{{link}}` | 原文链接 |
| `{{category}}` | 分类（公告 / 活动 / 资讯） |
| `{{game}}` | 游戏名 |
| `{{date}}` | 发布时间（本地时间） |
| `{{content}}` | 帖子正文（纯文本）；模板里写了它才会额外请求详情接口 |

模板支持用 `\n` 换行。默认模板的推送效果：

```text
【崩坏：星穹铁道·公告】4.8版本游戏优化及已知问题说明（12/23更新）
https://www.miyoushe.com/sr/article/80480043
```

## 推送效果

- **QQ 群 / 私聊**：按 `template` 渲染的文字，附带首张图片（`withImage` 开启且有图时）；视频帖（`withVideo` 开启）额外发送帖子中的第一个视频，清晰度由 `videoQuality` 决定。默认不发视频封面（`withVideoCover: true` 可打开）。模板包含 `{{content}}` 时会带正文。消息发送失败会自动降级：带视频发送失败先去视频重试，再去正文、去图片，尽量保证文字送达。视频会先下载到临时目录再交给 OneBot 发送，完成后自动清理。
- **腾讯频道**：自动生成一篇 Markdown 帖子，包含标题、正文、图片、视频与原文链接。标题超过 30 字会截断；正文超过 10000 字或获取失败时降级为「图片 + 视频 + 链接」；图片最多 50 张，视频最多 5 个。视频通过 `tencent-channel-cli` 上传本地文件，并在正文中用 `[video:N]` 占位符嵌入（需要 CLI 可用的 ffmpeg 提取视频封面）；默认不发视频封面（`withVideoCover: true` 可打开）。

## 命令

| 命令 | 说明 |
| --- | --- |
| `mys-push.test` | 向当前会话发送测试推送：只对把当前群 / 私聊配置为目标的 OneBot 会话生效，每个游戏取已订阅分类里最新的一条。冷却 15 秒 |
| `mys-push.test.all` | 向所有配置目标发送测试推送：每个游戏 × 目标取已订阅分类里最新的一条。需要 3 级权限，全实例冷却 60 秒 |

> 测试命令不会写入正常投递记录。

## 常见问题

**为什么首次订阅后没有推历史内容？**
默认只推送订阅之后的新内容。想补推当前已有的内容，把 `pushExisting` 设为 `true`（首次补发当前首页，通常至多 20 条）。

**有多个 OneBot 账号怎么办？**
设置顶层 `botId` 作为默认账号，或在单条群 / 私聊目标上单独设置 `botId`。多个 OneBot 且未指定时会保留待发记录并提示配置，不会改发给其它平台。

**提示「实例已运行，请为每个 mys-push 实例设置不同的 instanceId」？**
同一个 `instanceId` 不能同时打开同一份数据库。同时运行多个插件实例时，请为每个实例设置不同的 `instanceId`；不同实例的去重记录相互独立。

**频道发帖失败？**
确认已执行 `tencent-channel-cli login`，并且 `channelCliPath` 指向可用的命令。Windows 下如果无法解析全局 npm 命令，请把它指向实际的 JS 入口。

**为什么偶尔会收到重复推送？**
发送成功与本地记录无法合并为同一个事务：极端情况下（远端已成功但没收到回执，或进程恰好在记录前退出）重试会再发一次。这是为了保证不丢消息的取舍。

**视频帖没带视频 / 视频不够清晰？**
默认发送 480P 视频，可把 `videoQuality` 调到 `720P` / `1080P` / `highest`。如果视频地址过期、下载失败或 QQ 发送失败，会自动降级为不带视频的文字 / 图片消息，不会阻塞推送；`withVideo: false` 可完全关闭视频，只发图文。腾讯频道的视频上传失败会按原机制重试。

**能推送到别的平台吗？**
QQ 群 / 私聊目前只使用 `platform` 为 `onebot` 的适配器；腾讯频道通过官方 CLI 发布。

## 本地开发

```bash
npm ci
npm run build
npm test
npm pack
```

- `npm test`：严格 TypeScript 编译 + 单元测试（使用临时 SQLite，模拟 HTTP / 机器人 / 频道 CLI，不会真实推送）。
- `npm run test:v2`：可选的 ChatLuna v2 集成冒烟测试。需要本地 ChatLuna v2 源码，用环境变量 `CHATLUNA_V2_DIR` 指向其根目录（默认查找同级 `v2-mirror-cordis4`）。
- CI 在 Ubuntu / Windows + Node.js 24 上运行 `npm test` 与 `npm pack --dry-run`。

## 致谢

- 米游社接口参考自 [RSSHub](https://github.com/DIYgod/RSSHub/tree/master/lib/routes/mihoyo)（MIT）
- 运行于 [ChatLuna v2](https://chatluna.chat/)，频道发帖依赖腾讯官方 `tencent-channel-cli`

## License

MIT
