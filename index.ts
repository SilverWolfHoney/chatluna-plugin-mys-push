import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { Schema, h } from 'koishi'

const GAMES = {
  HSR: { name: '崩坏：星穹铁道', gid: '6', short: 'sr' },
  GI: { name: '原神', gid: '2', short: 'ys' },
  ZZZ: { name: '绝区零', gid: '8', short: 'zzz' },
  HI3: { name: '崩坏3', gid: '1', short: 'bh3' }
}

const CATEGORIES = [
  { id: 'notice', label: '公告', type: '1' },
  { id: 'activity', label: '活动', type: '2' },
  { id: 'info', label: '资讯', type: '3' }
]

const CATEGORY_TYPES = {}
for (const item of CATEGORIES) CATEGORY_TYPES[item.id] = item.type

const API_BASE = 'https://bbs-api-static.miyoushe.com/painter/wapi/getNewsList'

function gameArraySchema() {
  return Schema.array(
    Schema.object({
      categories: Schema.array(
        Schema.union(
          CATEGORIES.map((item) => Schema.const(item.id).description(item.label))
        )
      )
        .default([])
        .role('select')
        .description('分类（可多选）'),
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

export const name = 'chatluna-plugin-mys-push'

export const Config = Schema.intersect([
  Schema.object({
    HSR: gameArraySchema().description('崩坏：星穹铁道'),
    GI: gameArraySchema().description('原神'),
    ZZZ: gameArraySchema().description('绝区零'),
    HI3: gameArraySchema().description('崩坏3'),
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
    withImage: Schema.boolean().default(true).description('是否附带图片'),
    template: Schema.string()
      .default('【{{game}}·{{category}}】{{title}}\n{{link}}')
      .description('QQ 消息模板，变量：{{title}} {{link}} {{category}} {{game}} {{date}}')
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
  template: '【{{game}}·{{category}}】{{title}}\n{{link}}',
  channelCliPath: 'tencent-channel-cli'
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

function formatTime(seconds) {
  if (!seconds) return ''
  const date = new Date(Number(seconds) * 1000)
  if (isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  )
}

function itemImages(item) {
  const urls = []
  if (item.cover) urls.push(item.cover)
  for (const url of item.images || []) {
    if (url && urls.indexOf(url) < 0) urls.push(url)
  }
  return urls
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
    const type = CATEGORY_TYPES[category]
    if (!type) throw new Error('未知分类: ' + category)
    const url =
      API_BASE +
      '?client_type=4&gids=' +
      game.gid +
      '&type=' +
      type +
      '&page_size=20&last_id='
    const response = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const data = await response.json()
    if (!data || data.retcode !== 0) throw new Error('接口返回异常: ' + ((data && data.message) || 'unknown'))
    const list = (data.data && data.data.list) || []
    return list
      .map((row) => {
        const post = (row && row.post) || {}
        return {
          id: String(post.post_id || ''),
          title: post.subject || '',
          cover: post.cover || '',
          images: Array.isArray(post.images) ? post.images : [],
          createdAt: Number(post.created_at) || 0,
          link: 'https://www.miyoushe.com/' + game.short + '/article/' + post.post_id
        }
      })
      .filter((item) => item.id)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  const buildText = (item, gameId, category) => {
    const game = GAMES[gameId] || GAMES.HSR
    const label = (CATEGORIES.find((c) => c.id === category) || {}).label || ''
    return String(cfg.template || '{{title}}')
      .replace(/\\n/g, '\n')
      .replaceAll('{{title}}', item.title || '')
      .replaceAll('{{intro}}', '')
      .replaceAll('{{link}}', item.link || '')
      .replaceAll('{{category}}', label)
      .replaceAll('{{game}}', game.name)
      .replaceAll('{{date}}', formatTime(item.createdAt))
  }

  const buildElements = (item, gameId, category) => {
    const elements = [h('text', { content: buildText(item, gameId, category) })]
    if (cfg.withImage) {
      const images = itemImages(item)
      if (images.length) elements.push(h('image', { url: images[0] }))
    }
    return elements
  }

  const pushToChannel = async (item, ch, gameId, category) => {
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

      const urls = cfg.withImage ? itemImages(item) : []
      let body = ''
      for (let index = 0; index < urls.length; index++) {
        body += '[(0,' + index + ')](@img)\n'
      }
      body += '\n[查看原文](' + item.link + ')'

      const files = []
      for (let index = 0; index < urls.length; index++) {
        try {
          const response = await fetch(urls[index], {
            headers: { Referer: 'https://www.miyoushe.com/' },
            signal: AbortSignal.timeout(20000)
          })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const buffer = Buffer.from(await response.arrayBuffer())
          const file = path.join(os.tmpdir(), 'mys-push-' + item.id + '-' + index + '.jpg')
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
        item.title,
        '--markdown-content',
        body.slice(0, 9000),
        '--json'
      ]
      for (const file of files) args.splice(args.length - 1, 0, '--image', file)
      await runCli(cli, args)
      logger.info('频道帖子发布成功: ' + item.title)
      for (const file of files) {
        try {
          fs.unlinkSync(file)
        } catch {}
      }
    } catch (error) {
      logger.warn('频道帖子发布失败: ' + String(error).slice(0, 200))
    }
  }

  const pushToTargets = async (item, gameId, category, targets) => {
    const elements = buildElements(item, gameId, category)
    const bots = getBots(ctx)
    const bot = bots.find((b) => b.platform === 'onebot') || bots[0]
    const t = targets || {}

    for (const group of t.groups || []) {
      if (!group || group.enabled === false || !group.id) continue
      try {
        if (!bot) throw new Error('没有可用的 bot')
        await bot.sendMessage(String(group.id), elements)
        logger.info('群 ' + group.id + ' 推送成功: ' + item.title)
      } catch (error) {
        logger.warn('群 ' + group.id + ' 推送失败: ' + String(error).slice(0, 200))
      }
    }

    for (const priv of t.privates || []) {
      if (!priv || priv.enabled === false || !priv.id) continue
      try {
        if (!bot) throw new Error('没有可用的 bot')
        await bot.sendMessage('private:' + priv.id, elements)
        logger.info('私聊 ' + priv.id + ' 推送成功: ' + item.title)
      } catch (error) {
        logger.warn('私聊 ' + priv.id + ' 推送失败: ' + String(error).slice(0, 200))
      }
    }

    for (const channel of t.channels || []) {
      if (!channel || channel.enabled === false || !channel.id || !channel.channelName) continue
      await pushToChannel(item, { guildName: channel.id, channelName: channel.channelName }, gameId, category)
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
        const categories = Array.isArray(sub.categories) ? sub.categories : []
        for (const category of categories) {
          if (!category || !CATEGORY_TYPES[category]) continue
          const key = gameId + ':' + category
          let list
          try {
            list = await fetchList(gameId, category)
          } catch (error) {
            logger.warn('拉取 ' + key + ' 失败: ' + String(error).slice(0, 150))
            continue
          }
          if (!baselines.has(key) && !cfg.pushExisting) {
            for (const item of list) seen.add(item.id)
            baselines.add(key)
            updated = true
            logger.info('已建立基线（' + key + '），' + list.length + ' 条历史内容不推送')
            continue
          }
          // 按时间正序（最旧在前）消费，避免新内容不断插队导致旧内容永远推不到
          const fresh = list
            .filter((item) => !seen.has(item.id))
            .reverse()
          for (const item of fresh) {
            // 达到每轮上限就停，剩余的留给下一轮，不标记已读（避免丢内容）
            if (pushedThisRound >= maxPerRound) break
            await pushToTargets(item, gameId, category, sub.targets)
            seen.add(item.id)
            pushedThisRound++
            updated = true
          }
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
          return count > 0 && Array.isArray(item.categories) && item.categories.length > 0
        })
        if (found) pending.push({ gameId, categories: found.categories, targets: found.targets })
      }
      if (!pending.length) {
        session.send('没有配置推送目标')
        return
      }
      ;(async () => {
        let ok = 0
        for (const task of pending) {
          try {
            const list = await fetchList(task.gameId, task.categories[0])
            if (!list.length) continue
            await pushToTargets(list[0], task.gameId, task.categories[0], task.targets)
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
          if (!Array.isArray(sub.categories) || !sub.categories.length) continue
          const t = sub.targets || {}
          const matched = isPrivate
            ? (t.privates || []).some((p) => p && p.enabled !== false && String(p.id) === targetId)
            : (t.groups || []).some((g) => g && g.enabled !== false && String(g.id) === targetId)
          if (matched) tasks.push({ gameId, categories: sub.categories, targets: sub.targets })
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
            const list = await fetchList(task.gameId, task.categories[0])
            if (!list.length) continue
            await session.send(buildElements(list[0], task.gameId, task.categories[0]))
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
