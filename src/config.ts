import { Schema } from 'koishi'
export const GAMES = {
  HSR: { name: '崩坏：星穹铁道', gid: '6', short: 'sr' },
  GI: { name: '原神', gid: '2', short: 'ys' },
  ZZZ: { name: '绝区零', gid: '8', short: 'zzz' },
  HI3: { name: '崩坏3', gid: '1', short: 'bh3' }
}

export const CATEGORIES = [
  { id: 'notice', label: '公告', type: '1' },
  { id: 'activity', label: '活动', type: '2' },
  { id: 'info', label: '资讯', type: '3' }
]

function gameArraySchema() {
  return Schema.array(
    Schema.object({
      categories: Schema.array(Schema.union(CATEGORIES.map((item) => Schema.const(item.id).description(item.label))))
        .default([])
        .role('select')
        .description('分类（可多选）'),
      enabled: Schema.boolean().default(true).description('是否启用'),
      targets: Schema.object({
        groups: Schema.array(
          Schema.object({
            botId: Schema.string().description('可选，覆盖默认 OneBot 账号'),
            id: Schema.string().required().description('QQ 群号'),
            enabled: Schema.boolean().default(true).description('是否启用')
          })
        )
          .default([])
          .description('推送到群聊'),
        privates: Schema.array(
          Schema.object({
            botId: Schema.string().description('可选，覆盖默认 OneBot 账号'),
            id: Schema.string().required().description('QQ 号'),
            enabled: Schema.boolean().default(true).description('是否启用')
          })
        )
          .default([])
          .description('推送到私聊'),
        channels: Schema.array(
          Schema.object({
            id: Schema.string().required().description('频道名称或频道号'),
            channelName: Schema.string().required().description('板块名'),
            enabled: Schema.boolean().default(true).description('是否启用')
          })
        )
          .default([])
          .description('推送到频道帖子')
      }).description('推送目标')
    })
  ).default([])
}

export const name = 'chatluna-plugin-mys-push'

export const Config = Schema.intersect([
  Schema.object({
    HSR: gameArraySchema().description('崩坏：星穹铁道'),
    GI: gameArraySchema().description('原神'),
    ZZZ: gameArraySchema().description('绝区零'),
    HI3: gameArraySchema().description('崩坏3'),
    instanceId: Schema.string().max(32).default('default').description('实例名，多实例需不同'),
    botId: Schema.string().description('默认 OneBot 账号，多账号时指定'),
    intervalMinutes: Schema.number().default(15).description('轮询间隔（分钟）').min(1).step(1),
    pushExisting: Schema.boolean()
      .default(false)
      .description('首次订阅某分类时是否推送历史条目（默认只推之后的新内容）'),
    maxPerRound: Schema.number().default(3).description('每轮最多推送几条（0 表示不限制）').min(0).max(10).step(1),
    withImage: Schema.boolean().default(true).description('是否附带图片'),
    withVideo: Schema.boolean().default(true).description('是否附带视频（仅视频帖子）'),
    videoQuality: Schema.union([
      Schema.const('lowest').description('最低清晰度'),
      Schema.const('480P').description('480P'),
      Schema.const('720P').description('720P'),
      Schema.const('1080P').description('1080P'),
      Schema.const('highest').description('最高清晰度')
    ])
      .default('480P')
      .description('视频清晰度：选不高于该档位的最高可用档，lowest / highest 取两端'),
    withVideoCover: Schema.boolean()
      .default(false)
      .description('视频帖是否附带视频封面图（默认关闭，避免与视频自带封面重复）'),
    template: Schema.string()
      .default('【{{game}}·{{category}}】{{title}}\n{{link}}')
      .description('QQ 消息模板，变量：{{title}} {{link}} {{category}} {{game}} {{date}} {{content}}')
  }).description('订阅设置'),
  Schema.object({
    channelCliPath: Schema.string().default('tencent-channel-cli').description('tencent-channel-cli 路径（需已登录）')
  }).description('频道设置')
])
