# chatluna-mys-push

米游社官方公告 / 新闻推送，支持 QQ 群、QQ 私聊和腾讯频道帖子。

- 支持《崩坏：星穹铁道》《原神》《绝区零》《崩坏3》
- 按游戏 + 分类订阅，每轮限量，按条目 ID 去重
- 每个分类可独立配置推送目标（群 / 私聊 / 频道），互不影响
- 频道帖子用长贴 + Markdown：标题、正文段落、正文图、封面图、可点链接都会保留

## 安装

```bash
chatluna add chatluna-plugin-mys-push
```

也可以在 ChatLuna 控制台的「市场」搜索 `chatluna-plugin-mys-push`。

## 分类说明（订阅前先看）

| 分类 | 说明 |
|---|---|
| **最新（news-all）** | 聚合频道，包含新闻、公告、活动的全部内容。想一次全收就只开这个。 |
| **新闻（news）** | 版本 PV、专题展示页、EP、角色/剧情介绍等资讯。 |
| **公告（notice）** | 跃迁概率公示、商店上新、活动规则、维护/更新公告等。 |
| **活动（activity）** | 激励计划、听歌领星琼、线上/线下活动等。 |

> 同一条内容可能同时出现在「最新」和具体分类里，插件按条目 ID 去重不会重复推；但全开会占用每轮名额，建议只开「最新」或按需选一个分类。
>
> 崩坏3 多一个「资讯（info）」分类，原神/绝区零的分类名称略有不同，以插件内下拉框为准。

## 配置

每个游戏是一个列表，每项是一个订阅分类，分类下再配推送目标：

```yaml
HSR:
  - category: news-all        # 分类
    enabled: true
    targets:
      groups:
        - id: '123456789'     # QQ 群号
      privates:
        - id: '123456'        # QQ 号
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
| `withImage` | 是否附带图片（封面 + 正文图） |
| `template` | QQ 消息模板，变量：`{{title}} {{intro}} {{link}} {{category}} {{game}} {{date}}` |
| `channelCliPath` | `tencent-channel-cli` 路径，全局共用 |

## 命令

| 命令 | 作用 |
|---|---|
| `mys-push.test` | 找出当前群/私聊里配置了目标的所有订阅，逐个推一条到当前会话 |
| `mys-push.test.all` | 每个游戏的最新一条，推送到所有配置目标 |

## 依赖

- 群/私聊推送：需要 onebot 适配器在线
- 频道推送：需要安装并登录 `tencent-channel-cli`（`tencent-channel-cli login`）

## 致谢

- 米游社接口与各游戏频道 ID 参考自 [RSSHub](https://github.com/DIYgod/RSSHub/tree/master/lib/routes/mihoyo)（MIT）
- 运行于 [ChatLuna v2](https://chatluna.chat/)，频道发帖依赖腾讯官方 `tencent-channel-cli`

## License

MIT
