import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { h } from 'koishi'
import { channel } from './channel.js'
import { format, itemImages } from './render.js'
import { downloadVideo, pickResolution } from './video.js'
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
    if (t.kind === 'channels') return publish(post, t, await api.detail(post), cfg)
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
    const detail =
      cfg.withVideo || cfg.template.includes('{{content}}') ? await api.detail(post) : { html: '', videos: [] }
    const html = cfg.template.includes('{{content}}') ? detail.html : ''
    const images = cfg.withImage ? itemImages(post) : []
    // 视频帖的 cover 是视频封面；默认附带视频时不再重复发送封面图，可用 withVideoCover 打开。
    const image =
      cfg.withVideo && detail.videos.length && !cfg.withVideoCover
        ? images.find((url) => url !== post.cover)
        : images[0]
    let dir: string | undefined
    let video: string | undefined
    try {
      const first = cfg.withVideo ? detail.videos[0] : undefined
      const resolution = first ? pickResolution(first.resolutions, cfg.videoQuality) : undefined
      if (resolution) {
        try {
          dir = await mkdtemp(join(tmpdir(), 'mys-push-'))
          const file = join(dir, 'video.mp4')
          await downloadVideo(resolution.url, file, signal)
          video = pathToFileURL(file).href
        } catch (error) {
          signal.throwIfAborted()
          log.warn('视频下载失败，将不附带视频 ' + String(error).slice(0, 160))
          if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
          dir = undefined
          video = undefined
        }
      }
      async function deliver(content: string, img?: string, videoUrl?: string) {
        signal.throwIfAborted()
        const elements = [h.text(format(cfg.template, post, s, content))]
        if (img) elements.push(h.image(img))
        if (videoUrl) elements.push(h.video(videoUrl))
        const result = session ? await session.send(elements) : await bot!.sendMessage(channelId, elements)
        if (!Array.isArray(result) || !result.length) throw Error('适配器未返回消息 ID')
      }
      try {
        await deliver(html, image, video)
      } catch (error) {
        signal.throwIfAborted()
        if (!html && !image && !video) throw error
        log.warn('发送失败，降级重试 ' + String(error).slice(0, 120))
        if (video) {
          try {
            await deliver(html, image)
            return
          } catch (retryError) {
            signal.throwIfAborted()
            if (!html && !image) throw retryError
          }
        }
        if (html && image) {
          try {
            await deliver('', image)
            return
          } catch {
            signal.throwIfAborted()
          }
        }
        await deliver('')
      }
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch((e) => log.warn('临时目录清理失败 ' + String(e)))
    }
  }
}
