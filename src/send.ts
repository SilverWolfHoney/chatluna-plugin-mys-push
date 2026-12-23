import { h } from 'koishi'
import { channel } from './channel.js'
import { format, itemImages } from './render.js'
import type { Api } from './api.js'
import type { Log, Settings, Post, Source, Destination } from './routes.js'

export type Bot = {
  platform: string
  selfId: string
  status?: string | number
  online?: boolean
  sendMessage: (id: string, elements: h[]) => Promise<unknown>
}
export type Host = {
  baseDir?: string
  baseUrl?: string
  bots?: Bot[]
  get?: (
    name: string
  ) => { bots?: Bot[]; levelOf?: (subject: { platform: string; user: string }) => Promise<number> } | undefined
  logger: Log | ((name: string) => Log)
  effect?: (setup: () => () => Promise<void>) => unknown
  on?: (event: string, dispose: () => Promise<void>) => unknown
  command?: (
    name: string,
    description: string,
    config: { owner: string; authority: number }
  ) => { action: (run: (argv: { session?: Session }) => Promise<unknown>) => unknown }
}
export type Session = {
  platform: string
  selfId: string
  channelId: string
  userId: string
  isDirect?: boolean
  user?: { authority?: number }
  send: (elements: h[] | string) => Promise<unknown>
}

export function sender(ctx: Host, cfg: Settings, api: Api, signal: AbortSignal, log: Log) {
  const publish = channel(cfg.channelCliPath, signal, log)
  return async (post: Post, s: Source, t: Destination, session?: Session) => {
    signal.throwIfAborted()
    if (t.kind === 'channels') return publish(post, t, await api.detail(post), cfg.withImage)
    const channelId = t.kind === 'privates' ? 'private:' + t.id : t.id
    let bot: Bot | undefined
    if (!session) {
      const bots = ctx.get?.('satori')?.bots ?? ctx.bots ?? ctx.get?.('bot')?.bots ?? []
      const matches = bots.filter((b) => b.platform === 'onebot' && (!t.botId || String(b.selfId) === t.botId))
      if (matches.length > 1) throw Error('存在多个 OneBot，请设置 botId')
      bot = matches[0]
      if (!bot || bot.online === false || (bot.status != null && bot.status !== 1 && bot.status !== 'online'))
        throw Error('OneBot 未上线 ' + t.botId)
    }
    const html = cfg.template.includes('{{content}}') ? await api.detail(post) : ''
    const url = cfg.withImage ? itemImages(post)[0] : undefined
    async function deliver(content: string, image?: string) {
      signal.throwIfAborted()
      const elements = [h.text(format(cfg.template, post, s, content))]
      if (image) elements.push(h.image(image))
      const result = session ? await session.send(elements) : await bot!.sendMessage(channelId, elements)
      if (!Array.isArray(result) || !result.length) throw Error('适配器未返回消息 ID')
    }
    try {
      await deliver(html, url)
    } catch (error) {
      signal.throwIfAborted()
      if (!html && !url) throw error
      log.warn('发送失败，降级重试 ' + String(error).slice(0, 120))
      if (html && url) {
        try {
          await deliver('', url)
          return
        } catch {
          signal.throwIfAborted()
        }
      }
      await deliver('')
    }
  }
}
