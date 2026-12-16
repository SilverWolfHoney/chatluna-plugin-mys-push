import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { Schema, h } from 'koishi'

const GAMES = {
  HSR: {
    name: '崩坏：星穹铁道',
    host: 'https://api-takumi-static.mihoyo.com',
    app: '1963de8dc19e461c',
    link: 'https://sr.mihoyo.com/news/',
    linkType: 'simple',
    categories: {
      'news-all': '255',
      news: '256',
      notice: '257',
      activity: '258'
    }
  },
  GI: {
    name: '原神',
    host: 'https://api-takumi-static.mihoyo.com',
    app: '16471662a82d418a',
    link: 'https://ys.mihoyo.com/main/news/detail/',
    linkType: 'simple',
    categories: {
      'news-all': '719',
      news: '720',
      notice: '721',
      activity: '722'
    }
  },
  ZZZ: {
    name: '绝区零',
    host: 'https://api-takumi-static.mihoyo.com',
    app: '706fd13a87294881',
    link: 'https://zzz.mihoyo.com/news/',
    linkType: 'simple',
    categories: {
      'news-all': '273',
      news: '278',
      notice: '279',
      activity: '280'
    }
  },
  HI3: {
    name: '崩坏3',
    host: 'https://act-api-takumi-static.mihoyo.com',
    app: 'b9d5f96cd69047eb',
    link: 'https://bh3.mihoyo.com/news/',
    linkType: 'bh3',
    categories: {
      'news-all': '693',
      news: '694',
      notice: '695',
      activity: '696',
      info: '697'
    }
  }
}

const CATEGORIES = {
  HSR: [
    { id: 'news-all', label: '最新（聚合频道，含新闻/公告/活动）' },
    { id: 'news', label: '新闻（PV、专题页、EP、角色介绍）' },
    { id: 'notice', label: '公告（跃迁公示、商店上新、活动规则）' },
    { id: 'activity', label: '活动（激励计划、听歌领星琼等）' }
  ],
  GI: [
    { id: 'news-all', label: '最新（聚合频道，含新闻/公告/活动）' },
    { id: 'news', label: '新闻（PV、专题页、EP、角色介绍）' },
    { id: 'notice', label: '公告（活动规则、更新说明等）' },
    { id: 'activity', label: '活动（网页活动、联动等）' }
  ],
  ZZZ: [
    { id: 'news-all', label: '最新（聚合频道，含新闻/公告/活动）' },
    { id: 'news', label: '新闻（PV、专题页、角色介绍）' },
    { id: 'notice', label: '公告（版本、活动规则等）' },
    { id: 'activity', label: '活动（网页活动、联动等）' }
  ],
  HI3: [
    { id: 'news-all', label: '最新' },
    { id: 'news', label: '新闻' },
    { id: 'notice', label: '公告' },
    { id: 'activity', label: '活动' },
    { id: 'info', label: '资讯' }
  ]
}

function gameArraySchema(categories) {
  return Schema.array(
    Schema.object({
      category: Schema.union(categories.map((item) => Schema.const(item.id).description(item.label)))
        .default(categories[0].id)
        .description('分类'),
      enabled: Schema.boolean().default(true).description('是否启用'),
      targets: Schema.object({
        groups: Schema.array(
          Schema.object({
            id: Schema.string().required().description('QQ 群号'),
            enabled: Schema.boolean().default(true).description('是否启用')
          })
        )
          .default([])
          .description('推送到群聊'),
        privates: Schema.array(
          Schema.object({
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

export const name = 'mys-push'

export const Config = Schema.intersect([
  Schema.object({
    HSR: gameArraySchema(CATEGORIES.HSR).description('崩坏：星穹铁道'),
    GI: gameArraySchema(CATEGORIES.GI).description('原神'),
    ZZZ: gameArraySchema(CATEGORIES.ZZZ).description('绝区零'),
    HI3: gameArraySchema(CATEGORIES.HI3).description('崩坏3'),
    intervalMinutes: Schema.number()
      .default(15)
      .description('轮询间隔（分钟）')
      .min(1)
      .step(1),
    pushExisting: Schema.boolean()
      .default(false)
      .description('首次订阅某分类时是否推送历史条目（默认只推之后的新内容）'),
    maxPerRound: Schema.number()
      .default(3)
      .description('每轮最多推送几条（0 表示不限制）')
      .min(0)
      .max(10)
      .step(1),
    withImage: Schema.boolean().default(true).description('是否附带图片（封面 + 正文图）'),
    template: Schema.string()
      .default('【{{game}}·{{category}}】{{title}}\n{{intro}}\n{{link}}')
      .description('QQ 消息模板，变量：{{title}} {{intro}} {{link}} {{category}} {{game}} {{date}}')
  }).description('订阅设置'),
  Schema.object({
    channelCliPath: Schema.string()
      .default('tencent-channel-cli')
      .description('tencent-channel-cli 路径（需已登录）')
  }).description('频道设置')
])

const DEFAULTS = {
  HSR: [],
  GI: [],
  ZZZ: [],
  HI3: [],
  intervalMinutes: 15,
  pushExisting: false,
  maxPerRound: 3,
  withImage: true,
  template: '【{{game}}·{{category}}】{{title}}\n{{intro}}\n{{link}}',
  channelCliPath: 'tencent-channel-cli'
}

function htmlToMarkdown(html, offset = 0) {
  const images = []
  const markdown = String(html || '')
    .replace(/<img[^>]*src="([^"]+)"[^>]*>/gi, (_, src) => {
      images.push(src)
      return '[(0,' + (offset + images.length - 1) + ')](@img)'
    })
    .replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
      const label = String(text).replace(/<[^>]+>/g, '').trim() || href
      return '[' + label + '](' + href + ')'
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<strong[^>]*>|<\/strong>|<b[^>]*>|<\/b>/gi, '**')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { markdown, images }
}

function posterUrl(item) {
  try {
    const ext = JSON.parse(item.sExt || '{}')
    const groups = []
    if (Array.isArray(ext['news-poster'])) groups.push(ext['news-poster'])
    if (Array.isArray(ext['news-banner'])) groups.push(ext['news-banner'])
    const chanId = item.sChanId && item.sChanId[0]
    if (chanId) {
      for (const key of [String(chanId) + '_1', String(chanId) + '_0']) {
        if (Array.isArray(ext[key])) groups.push(ext[key])
      }
    }
    if (!groups.length) {
      for (const key of Object.keys(ext)) {
        if (Array.isArray(ext[key])) groups.push(ext[key])
      }
    }
    for (const group of groups) {
      for (const entry of group) {
        if (entry && entry.url) return entry.url
      }
    }
    return ''
  } catch {
    return ''
  }
}

function getBots(ctx) {
  try {
    if (Array.isArray(ctx.bots) && ctx.bots.length > 0) return ctx.bots
  } catch {}
  try {
    const service = ctx.get('bot')
    if (service && Array.isArray(service.bots)) return service.bots
  } catch {}
  return []
}

function cliEnv(cli) {
  const dir = path.dirname(cli)
  return Object.assign({}, process.env, {
    HOME: process.env.HOME || os.homedir(),
    PATH: (dir && dir !== '.' ? dir + ':' : '') + (process.env.PATH || '')
  })
}

function runCli(cli, args) {
  return new Promise((resolve, reject) => {
    execFile(
      cli,
      args,
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, env: cliEnv(cli) },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || stdout || error).slice(0, 300)))
        else resolve(stdout)
      }
    )
  })
}

export function apply(ctx, config) {
  const cfg = Object.assign({}, DEFAULTS, config || {})

  const logger = typeof ctx.logger === 'function' ? ctx.logger('mys-push') : ctx.logger
  const baseDir = ctx.baseDir || process.cwd()
  const storeFile = path.join(baseDir, 'data', 'mys-push.json')

  const loadStore = () => {
    try {
      return JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    } catch {
      return { seen: [], baselines: [] }
    }
  }
  const saveStore = (value) => {
    try {
      fs.mkdirSync(path.dirname(storeFile), { recursive: true })
      fs.writeFileSync(storeFile, JSON.stringify(value))
    } catch {}
  }

  const fetchList = async (gameId, category) => {
    const game = GAMES[gameId]
    if (!game) throw new Error('未知游戏: ' + gameId)
    const chanId = game.categories[category]
    if (!chanId) throw new Error('未知分类: ' + category)
    const url =
      game.host + '/content_v2_user/app/' + game.app + '/getContentList?iPage=1&iPageSize=20&sLangKey=zh-cn&isPreview=0&iChanId=' + chanId
    const response = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const data = await response.json()
    if (!data || data.retcode !== 0) throw new Error('接口返回异常: ' + ((data && data.message) || 'unknown'))
    const list = (data.data && data.data.list) || []
    return list.sort((a, b) => {
      const ta = new Date(String(a.dtStartTime || '').replace(/-/g, '/')).getTime()
      const tb = new Date(String(b.dtStartTime || '').replace(/-/g, '/')).getTime()
      return (isNaN(tb) ? 0 : tb) - (isNaN(ta) ? 0 : ta)
    })
  }

  const buildText = (item, gameId) => {
    const game = GAMES[gameId] || GAMES.HSR
    const link =
      game.linkType === 'bh3'
        ? game.link + String((item.sChanId && item.sChanId[0]) || '') + '/' + item.iInfoId
        : game.link + item.iInfoId
    return String(cfg.template || '{{title}}')
      .replace(/\\n/g, '\n')
      .replaceAll('{{title}}', item.sTitle || '')
      .replaceAll('{{intro}}', item.sIntro || '')
      .replaceAll('{{link}}', link)
      .replaceAll('{{category}}', item.sCategoryName || '')
      .replaceAll('{{game}}', game.name)
      .replaceAll('{{date}}', item.dtStartTime || '')
  }

  const buildElements = (item, gameId) => {
    const elements = [h('text', { content: buildText(item, gameId) })]
    const poster = posterUrl(item)
    if (cfg.withImage && poster) {
      elements.push(h('image', { url: poster }))
    }
    return elements
  }

  const pushToChannel = async (item, ch, gameId) => {
    const cli = cfg.channelCliPath || 'tencent-channel-cli'
    try {
      const raw = JSON.parse(await runCli(cli, ['manage', 'get-my-join-guild-info', '--json']))
      const data = raw.data || {}
      const all = [
        ...(data.created_guilds || []),
        ...(data.joined_guilds || []),
        ...(data.managed_guilds || [])
      ]
      const guild = all.find(
        (g) =>
          g.name === ch.guildName ||
          g.guild_number === ch.guildName ||
          String(g.guild_id) === ch.guildName
      )
      if (!guild) throw new Error('未找到频道 ' + ch.guildName)

      const raw2 = JSON.parse(
        await runCli(cli, ['manage', 'get-guild-channel-list', '--guild-id', String(guild.guild_id), '--json'])
      )
      const channels = (raw2.data && raw2.data.channels) || []
      const channel = channels.find(
        (c) =>
          (c.channel_name || c.name) === ch.channelName ||
          String(c.channel_id) === ch.channelName
      )
      if (!channel) throw new Error('未找到板块 ' + ch.channelName)

      const cover = cfg.withImage ? posterUrl(item) : ''
      const parsed = htmlToMarkdown(item.sContent || '', 0)
      const intro = String(item.sIntro || '').trim()
      let body = parsed.markdown || intro
      const urls = parsed.images.slice()
      // 正文有图就只用正文图；正文没图才补封面，避免同一张图出现两次
      if (cover && urls.length === 0) {
        body = '[(0,0)](@img)\n\n' + body
        urls.push(cover)
      }

      const files = []
      for (let index = 0; index < urls.length; index++) {
        try {
          const response = await fetch(urls[index], {
            headers: { Referer: 'https://sr.mihoyo.com/' },
            signal: AbortSignal.timeout(20000)
          })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const buffer = Buffer.from(await response.arrayBuffer())
          const file = path.join(os.tmpdir(), 'mys-push-' + item.iInfoId + '-' + index + '.jpg')
          fs.writeFileSync(file, buffer)
          files.push(file)
        } catch (error) {
          logger.warn('图片下载失败(' + index + '): ' + String(error).slice(0, 120))
        }
      }

      const args = [
        'feed',
        'publish-feed',
        '--guild-id',
        String(guild.guild_id),
        '--channel-id',
        String(channel.channel_id),
        '--title',
        item.sTitle,
        '--markdown-content',
        body.slice(0, 9000),
        '--json'
      ]
      for (const file of files) args.splice(args.length - 1, 0, '--image', file)
      await runCli(cli, args)
      logger.info('频道帖子发布成功: ' + item.sTitle)
      for (const file of files) {
        try {
          fs.unlinkSync(file)
        } catch {}
      }
    } catch (error) {
      logger.warn('频道帖子发布失败: ' + String(error).slice(0, 200))
    }
  }

  const pushToTargets = async (item, gameId, targets) => {
    const elements = buildElements(item, gameId)
    const bots = getBots(ctx)
    const bot = bots.find((b) => b.platform === 'onebot') || bots[0]
    const t = targets || {}

    for (const group of t.groups || []) {
      if (!group || group.enabled === false || !group.id) continue
      try {
        if (!bot) throw new Error('没有可用的 bot')
        await bot.sendMessage(String(group.id), elements)
        logger.info('群 ' + group.id + ' 推送成功: ' + item.sTitle)
      } catch (error) {
        logger.warn('群 ' + group.id + ' 推送失败: ' + String(error).slice(0, 200))
      }
    }

    for (const priv of t.privates || []) {
      if (!priv || priv.enabled === false || !priv.id) continue
      try {
        if (!bot) throw new Error('没有可用的 bot')
        await bot.sendMessage('private:' + priv.id, elements)
        logger.info('私聊 ' + priv.id + ' 推送成功: ' + item.sTitle)
      } catch (error) {
        logger.warn('私聊 ' + priv.id + ' 推送失败: ' + String(error).slice(0, 200))
      }
    }

    for (const channel of t.channels || []) {
      if (!channel || channel.enabled === false || !channel.id || !channel.channelName) continue
      await pushToChannel(item, { guildName: channel.id, channelName: channel.channelName }, gameId)
    }
  }

  const check = async () => {
    const store = loadStore()
    const seen = new Set(store.seen || [])
    const baselines = new Set(store.baselines || [])
    let updated = false
    let pushedThisRound = 0
    const rawMax = cfg.maxPerRound === undefined || cfg.maxPerRound === null ? 3 : Number(cfg.maxPerRound)
    const maxPerRound = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : Infinity

    for (const gameId of Object.keys(GAMES)) {
      const subs = Array.isArray(cfg[gameId]) ? cfg[gameId] : []
      for (const sub of subs) {
        if (!sub || sub.enabled === false) continue
        const category = sub.category
        if (!category || !GAMES[gameId].categories[category]) continue
        const key = gameId + ':' + category
        let list
        try {
          list = await fetchList(gameId, category)
        } catch (error) {
          logger.warn('拉取 ' + key + ' 失败: ' + String(error).slice(0, 150))
          continue
        }
        if (!baselines.has(key) && !cfg.pushExisting) {
          for (const item of list) seen.add(item.iInfoId)
          baselines.add(key)
          updated = true
          logger.info('已建立基线（' + key + '），' + list.length + ' 条历史内容不推送')
          continue
        }
        // 按时间正序（最旧在前）消费，避免新内容不断插队导致旧内容永远推不到
        const fresh = list
          .filter((item) => !seen.has(item.iInfoId))
          .reverse()
        for (const item of fresh) {
          // 达到每轮上限就停，剩余的留给下一轮，不标记已读（避免丢内容）
          if (pushedThisRound >= maxPerRound) break
          await pushToTargets(item, gameId, sub.targets)
          seen.add(item.iInfoId)
          pushedThisRound++
          updated = true
        }
      }
    }

    if (updated || store.seen === undefined) {
      store.seen = Array.from(seen).slice(-2000)
      store.baselines = Array.from(baselines)
      saveStore(store)
    }
  }

  logger.info('mys-push 插件已加载')
  setTimeout(() => {
    check().catch((error) => logger.warn('首次检查失败: ' + String(error).slice(0, 200)))
  }, 5000)
  const timer = setInterval(() => {
    check().catch((error) => logger.warn('轮询失败: ' + String(error).slice(0, 200)))
  }, Math.max(1, cfg.intervalMinutes || 15) * 60000)
  if (typeof ctx.on === 'function') {
    ctx.on('dispose', () => clearInterval(timer))
  }

  ctx.on('internal/session', (session) => {
    if (session.type !== 'message-created') return
    const text = String(session.content || '').trim()
    if (text === 'mys-push.test.all' || text === '/mys-push.test.all') {
      const pending = []
      for (const gameId of Object.keys(GAMES)) {
        const found = (cfg[gameId] || []).find((item) => {
          if (!item || item.enabled === false) return false
          const t = item.targets || {}
          const count = (t.groups || []).length + (t.privates || []).length + (t.channels || []).length
          return count > 0
        })
        if (found) pending.push({ gameId, sub: found })
      }
      if (!pending.length) {
        session.send('没有配置推送目标')
        return
      }
      ;(async () => {
        let ok = 0
        for (const task of pending) {
          try {
            const list = await fetchList(task.gameId, task.sub.category)
            if (!list.length) continue
            await pushToTargets(list[0], task.gameId, task.sub.targets)
            ok++
          } catch (error) {
            logger.warn('测试推送 ' + task.gameId + ' 失败: ' + String(error).slice(0, 150))
          }
        }
        session.send('已推送 ' + ok + '/' + pending.length + ' 个游戏的最新内容')
      })().catch((error) => session.send('测试失败: ' + String(error).slice(0, 150)))
      return
    }

    if (text === 'mys-push.test' || text === '/mys-push.test') {
      const channel = String(session.channelId || '')
      const isPrivate = channel.startsWith('private:')
      const targetId = isPrivate ? channel.slice('private:'.length) : channel

      const tasks = []
      for (const gameId of Object.keys(GAMES)) {
        for (const sub of cfg[gameId] || []) {
          if (!sub || sub.enabled === false) continue
          const t = sub.targets || {}
          const matched = isPrivate
            ? (t.privates || []).some((p) => p && p.enabled !== false && String(p.id) === targetId)
            : (t.groups || []).some((g) => g && g.enabled !== false && String(g.id) === targetId)
          if (matched) tasks.push({ gameId, sub })
        }
      }

      if (!tasks.length) {
        session.send('当前会话没有配置订阅目标')
        return
      }

      ;(async () => {
        let ok = 0
        for (const task of tasks) {
          try {
            const list = await fetchList(task.gameId, task.sub.category)
            if (!list.length) continue
            await session.send(buildElements(list[0], task.gameId))
            ok++
          } catch (error) {
            logger.warn('测试发送 ' + task.gameId + ' 失败: ' + String(error).slice(0, 150))
          }
        }
        session.send('已推送 ' + ok + ' 条到当前会话')
      })().catch((error) => session.send('测试失败: ' + String(error).slice(0, 150)))
    }
  })
}
