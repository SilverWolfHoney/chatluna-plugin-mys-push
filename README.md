# chatluna-mys-push

米游社官方公告 / 活动 / 资讯推送，支持 QQ 群、QQ 私聊和腾讯频道帖子。

- 数据源：米游社官方帖接口（`getNewsList`）
- 支持《崩坏：星穹铁道》《原神》《绝区零》《崩坏3》
- 每个游戏一个订阅项，分类可多选（公告 / 活动 / 资讯）
- 每个订阅项可独立配置推送目标（群 / 私聊 / 频道）
- 按帖子 ID 去重，每轮限量，超限留到下一轮

## 安装

0.3.0 面向 ChatLuna v2、Cordis 4 和 Node.js 24 及以上版本。以下市场命令安装已发布的版本。本地构建见文末。

```bash
chatluna add chatluna-plugin-mys-push
```

也可以在 ChatLuna 控制台的「市场」搜索 `chatluna-plugin-mys-push`。

## 分类说明

| 分类 | 说明 |
|---|---|
| **公告（notice）** | 版本更新、活动规则、概率公示、商店上新等 |
| **活动（activity）** | 社区活动、绘画征集、米游币兑换、激励计划等 |
| **资讯（info）** | PV、玩法说明、攻略、版本速览等 |

> 分类对应米游社官方帖子接口的 `type=1/2/3`。同一条内容可能同时出现在多个分类，插件按帖子 ID 去重，不会重复推送。

## 配置

每个游戏是一个列表，每项是一个订阅，分类可多选，下面再配推送目标：

```yaml
HSR:
  - categories: [notice, activity, info]
    enabled: true
    targets:
      groups:
        - id: '123456789'      # QQ 群号
      privates:
        - id: '123456'         # QQ 号
      channels:
        - id: 你的频道名或频道号
          channelName: 板块名
```

默认列表为空，需要手动添加。其他设置：

| 项 | 说明 |
|---|---|
| `intervalMinutes` | 轮询间隔，默认 15 分钟 |
| `maxPerRound` | 每轮最多推几条，默认 3，防刷屏；`0` 表示不限制 |
| `pushExisting` | 首次订阅是否补推历史，默认只推新内容 |
| `withImage` | 是否附带图片 |
| `template` | QQ 消息模板，变量：`{{title}} {{link}} {{category}} {{game}} {{date}} {{content}}`（`{{content}}` 会额外请求详情接口取正文，不需要就别写） |
| `channelCliPath` | `tencent-channel-cli` 路径，全局共用 |

## 推送内容

- QQ 群 / 私聊：标题 + 图片 + 链接（模板里写 `{{content}}` 才会带正文；内容超限发送失败会自动降级成不带正文）
- 频道帖子：标题 + Markdown 正文 + 图片 + 原文链接

正文来自帖子详情接口（`getPostFull`），取不到或转换失败时降级为「标题 + 图片 + 链接」。

频道长贴限制：

- 标题超过 30 字会截断
- Markdown 正文超过 10000 字时降级为「标题 + 图片 + 链接」（不发送正文）
- 图片最多 50 张

## 命令

| 命令 | 作用 |
|---|---|
| `mys-push.test` | 仅限匹配的 OneBot 会话，按游戏选出最新一条，冷却 15 秒 |
| `mys-push.test.all` | 需 3 级权限。对每个游戏和目标，从已订阅分类中选最新一条发送，全实例冷却 60 秒 |

## 依赖

- 群/私聊推送：需要 onebot 适配器在线
- 频道推送：需要安装并登录 `tencent-channel-cli`（`tencent-channel-cli login`）

## 从 0.2.x 升级

保留原来的游戏列表、分类、目标、模板和开关。单机器人、单实例可以沿用旧配置。新增两个可选字段。

- `botId` 指定默认 OneBot 账号，可以在 groups 或 privates 的单条目标上覆盖。只有一个 OneBot 时自动选用。多个账号未指定时，定时任务保留待发送记录并提示配置，不会转发给其他平台。
- `instanceId` 默认为 `default`，运行多个实例时给每个实例设置不同的固定名称。不同实例独立去重，同名实例不能同时打开同一个数据库。

```yaml
botId: '10001'
instanceId: default
GI:
  - categories: [notice, activity]
    targets:
      groups:
        - id: '123456789'
        - id: '987654321'
          botId: '10002'
```

### 状态和重试

- 默认实例首次创建 `data/mys-push.sqlite` 时读取同目录下的 `mys-push.json`，保留原文件。旧版只保存全局已读 ID，迁移时对当时启用的目标沿用这份记录，无法推断旧版漏发的对象。旧文件损坏会中止迁移，修复或备份移走后再启动。备份时先停止实例。
- 旧版没有分页进度，升级首轮只检查首页。新订阅默认跳过当前首页，开启 `pushExisting` 时补发当前首页，通常至多 20 条。建立进度后会按接口游标追赶后续积压。每个游戏和分类每轮共享抓取结果。
- 轮询启动延迟 5 秒，上一轮结束后再等待设定间隔。每轮限额按不同帖子计数，同一帖可投递到多个目标。各数据源轮换选取，未到限额的待发内容保留在 SQLite 中。
- 每个帖子与目标单独确认，目标包括类型、配置的机器人账号、目标 ID 和频道板块。失败后最早 1 分钟重试，逐次翻倍，上限 1 小时，在下一次符合条件的轮询执行。禁用或删除订阅会取消仅属于该订阅的待发任务。测试命令不会改动正常投递记录。
- 发送端确认和本地落库无法合并为同一个事务。若远端成功但回执丢失，或进程恰好在落库前退出，重试可能会重复发送。
- 频道支持配置 CLI 可执行文件或 Node.js 脚本入口。Windows 若无法解析全局 npm 命令，请把 `channelCliPath` 指向实际 JS 入口。

## 本地开发

```bash
npm ci
npm run build
npm test
npm pack
```

入口 `index.js` 转发到编译产物 `lib/index.js`。构建使用严格 TypeScript 检查。单元测试使用临时 SQLite、模拟 HTTP、机器人和 CLI，不产生真实推送。

本机已有安装依赖的 ChatLuna v2 源码时，可设置 `CHATLUNA_V2_DIR` 指向其根目录，运行 `npm run test:v2`。默认查找同级 `v2-mirror-cordis4`。该检查使用真实 Cordis 4 和 v2 Koishi 包装器，模拟宿主命令与机器人服务，验证加载和热重载。

## 致谢

- 米游社接口参考自 [RSSHub](https://github.com/DIYgod/RSSHub/tree/master/lib/routes/mihoyo)（MIT）
- 运行于 [ChatLuna v2](https://chatluna.chat/)，频道发帖依赖腾讯官方 `tencent-channel-cli`

## License

MIT
