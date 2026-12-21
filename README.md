# chatluna-mys-push

米游社官方公告 / 活动 / 资讯推送，支持 QQ 群、QQ 私聊和腾讯频道帖子。

- 数据源：米游社官方帖接口（`getNewsList`）
- 支持《崩坏：星穹铁道》《原神》《绝区零》《崩坏3》
- 每个游戏一个订阅项，分类可多选（公告 / 活动 / 资讯）
- 每个订阅项可独立配置推送目标（群 / 私聊 / 频道）
- 按帖子 ID 去重，每轮限量，超限留到下一轮

## 安装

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
| `mys-push.test` | 找出当前群/私聊里配置了目标的所有订阅，逐个推一条到当前会话 |
| `mys-push.test.all` | 每个游戏的最新一条，推送到所有配置目标 |

## 依赖

- 群/私聊推送：需要 onebot 适配器在线
- 频道推送：需要安装并登录 `tencent-channel-cli`（`tencent-channel-cli login`）

## 致谢

- 米游社接口参考自 [RSSHub](https://github.com/DIYgod/RSSHub/tree/master/lib/routes/mihoyo)（MIT）
- 运行于 [ChatLuna v2](https://chatluna.chat/)，频道发帖依赖腾讯官方 `tencent-channel-cli`

## License

MIT
