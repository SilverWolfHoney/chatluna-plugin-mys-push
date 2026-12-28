import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, delimiter, basename, resolve } from 'node:path'
import { channelBody, reindex, reindexVideos } from './render.js'
import { downloadVideo, pickResolution } from './video.js'
import type { Post, Destination, Log, PostDetail, Settings } from './routes.js'

const execute = promisify(execFile)
function executable(cli: string) {
  if (/\.[cm]?js$/i.test(cli)) return [process.execPath, resolve(cli)]
  if (process.platform === 'win32' && !/\.exe$/i.test(cli)) {
    const name = basename(cli).replace(/\.cmd$/i, '')
    const paths = dirname(cli) === '.' ? (process.env.PATH ?? '').split(delimiter) : [dirname(cli)]
    for (const dir of paths) {
      const exe = join(dir, name + '.exe')
      if (existsSync(exe)) return [exe]
      const pkg = join(dir, 'node_modules', name, 'package.json')
      if (!existsSync(pkg)) continue
      const { bin } = JSON.parse(readFileSync(pkg, 'utf8'))
      const entry = typeof bin === 'string' ? bin : bin?.[name]
      if (entry) return [process.execPath, resolve(dirname(pkg), entry)]
    }
  }
  return [cli]
}
type Guild = { guild_id: string | number; guild_number?: string | number; name?: string }
type Board = { channel_id: string | number; channel_name?: string; name?: string }
type Result = {
  data?: { created_guilds?: Guild[]; joined_guilds?: Guild[]; managed_guilds?: Guild[]; channels?: Board[] }
  success?: boolean
  code?: number | string
  error?: unknown
}
export function channel(cli: string, signal: AbortSignal, log: Log) {
  const cache = new Map<string, { until: number; ids: string[] }>()
  async function run(args: string[]): Promise<Result> {
    signal.throwIfAborted()
    const [file, ...prefix] = executable(cli)
    const dir = dirname(cli)
    const env = { ...process.env, PATH: (dir === '.' ? '' : dir + delimiter) + (process.env.PATH ?? '') }
    const { stdout } = await execute(file, [...prefix, ...args, '--json'], {
      signal,
      timeout: 120000,
      windowsHide: true,
      env,
      maxBuffer: 4194304
    })
    const result: Result = JSON.parse(stdout)
    if (!result || result.error || result.success === false || (result.code != null && Number(result.code) !== 0))
      throw Error('频道 CLI 返回失败 ' + JSON.stringify(result).slice(0, 160))
    return result
  }
  async function lookup(t: Destination) {
    const hit = cache.get(t.key)
    if (hit && hit.until > Date.now()) return hit.ids
    const { data } = await run(['manage', 'get-my-join-guild-info'])
    const all = [...(data?.created_guilds ?? []), ...(data?.joined_guilds ?? []), ...(data?.managed_guilds ?? [])]
    const guild = all.find((g) => g.name === t.id || String(g.guild_number) === t.id || String(g.guild_id) === t.id)
    if (!guild) throw Error('未找到频道 ' + t.id)
    const guildArgs = ['--guild-id', String(guild.guild_id)]
    const result = await run(['manage', 'get-guild-channel-list', ...guildArgs])
    const board = result.data?.channels?.find(
      (c) => (c.channel_name || c.name) === t.channelName || String(c.channel_id) === t.channelName
    )
    if (!board) throw Error('未找到板块 ' + t.channelName)
    const ids = [...guildArgs, '--channel-id', String(board.channel_id)]
    cache.set(t.key, { ids, until: Date.now() + 600000 })
    return ids
  }
  return async (
    item: Post,
    t: Destination,
    detail: PostDetail,
    settings: Pick<Settings, 'withImage' | 'withVideo' | 'videoQuality' | 'withVideoCover'>
  ) => {
    const ids = await lookup(t)
    const videos = settings.withVideo ? detail.videos.slice(0, 5) : []
    const { body, urls } = channelBody(
      item,
      detail.html,
      settings.withImage,
      videos.length,
      settings.withVideoCover
    )
    const dir = await mkdtemp(join(tmpdir(), 'mys-push-'))
    const indices = new Map<number, number>()
    const files: string[] = []
    try {
      for (const [index, url] of urls.entries()) {
        signal.throwIfAborted()
        try {
          const response = await fetch(url, {
            headers: { Referer: 'https://www.miyoushe.com/' },
            signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
          })
          if (!response.ok) throw Error('HTTP ' + response.status)
          const file = join(dir, index + '.jpg')
          await writeFile(file, new Uint8Array(await response.arrayBuffer()), { signal })
          indices.set(index, indices.size)
          files.push('--image', file)
        } catch (error) {
          signal.throwIfAborted()
          log.warn('图片下载失败 ' + index + ' ' + String(error))
        }
      }
      const videoIndices = new Map<number, number>()
      for (const [index, video] of videos.entries()) {
        signal.throwIfAborted()
        const resolution = pickResolution(video.resolutions, settings.videoQuality)
        if (!resolution) {
          log.warn('没有可用的视频清晰度 ' + index)
          continue
        }
        try {
          const file = join(dir, 'video-' + index + '.mp4')
          await downloadVideo(resolution.url, file, signal)
          videoIndices.set(index, videoIndices.size)
          files.push('--video', file)
        } catch (error) {
          signal.throwIfAborted()
          log.warn('视频下载失败 ' + index + ' ' + String(error))
        }
      }
      const chars = Array.from(item.title)
      const title = chars.length > 30 ? chars.slice(0, 29).join('') + '…' : item.title
      await run([
        'feed',
        'publish-feed',
        ...ids,
        '--title',
        title,
        '--markdown-content',
        reindexVideos(reindex(body, indices), videoIndices),
        ...files
      ])
    } catch (error) {
      cache.delete(t.key)
      throw error
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((e) => log.warn('临时目录清理失败 ' + String(e)))
    }
  }
}
