import { createWriteStream } from 'node:fs'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import type { Video, VideoQuality, VideoResolution } from './routes.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

function delta(value: unknown): unknown[] {
  if (typeof value === 'string') {
    if (!value.trim()) return []
    try {
      value = JSON.parse(value)
    } catch {
      return []
    }
  }
  return Array.isArray(value) ? value : []
}

function resolutionsOf(vod: any): VideoResolution[] {
  const raw = Array.isArray(vod.resolutions) && vod.resolutions.length ? vod.resolutions : vod.backup_resolutions
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: VideoResolution[] = []
  for (const item of raw) {
    if (!item || typeof item.url !== 'string' || !item.url || seen.has(item.url)) continue
    seen.add(item.url)
    result.push({
      url: item.url,
      definition: typeof item.definition === 'string' ? item.definition : '',
      label: typeof item.label === 'string' ? item.label : '',
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      bitrate: Number(item.bitrate) || 0,
      size: Number(item.size) || 0,
      format: typeof item.format === 'string' ? item.format : '',
      codec: typeof item.codec === 'string' ? item.codec : ''
    })
  }
  return result
}

// 米游社详情接口把正文放在 content，视频节点放在 structured_content（Quill delta）的 insert.vod 中。
export function parseVideos(value: unknown): Video[] {
  const videos: Video[] = []
  const seen = new Set<string>()
  for (const block of delta(value)) {
    const vod = (block as any)?.insert?.vod
    if (!vod || typeof vod !== 'object') continue
    const resolutions = resolutionsOf(vod)
    if (!resolutions.length) continue
    const id = String(vod.id ?? '')
    const key = id || resolutions[0].url
    if (seen.has(key)) continue
    seen.add(key)
    videos.push({
      id,
      duration: Number(vod.duration) || 0,
      cover: typeof vod.cover === 'string' ? vod.cover : '',
      resolutions
    })
  }
  return videos
}

function heightOf(resolution: VideoResolution) {
  if (resolution.height > 0) return resolution.height
  const match = /(\d+)\s*[pP]/.exec(resolution.label || resolution.definition)
  return match ? Number(match[1]) : 0
}

// 按清晰度选择：指定档位时选不高于它的最高档，都比它高则退回最低档；lowest / highest 直接取两端。
export function pickResolution(resolutions: VideoResolution[], quality: VideoQuality = '480P') {
  const unique = resolutions.filter(
    (item, index) => item && item.url && resolutions.findIndex((x) => x?.url === item.url) === index
  )
  if (!unique.length) return undefined
  const sorted = [...unique].sort((a, b) => heightOf(a) - heightOf(b) || a.size - b.size)
  if (quality === 'lowest') return sorted[0]
  if (quality === 'highest') return sorted[sorted.length - 1]
  const target = Number(/(\d+)/.exec(String(quality))?.[1]) || 0
  const candidates = sorted.filter((item) => {
    const height = heightOf(item)
    return height > 0 && height <= target
  })
  return candidates.length ? candidates[candidates.length - 1] : sorted[0]
}

export async function downloadVideo(url: string, file: string, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://www.miyoushe.com/' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(180000)])
  })
  if (!response.ok) throw Error('HTTP ' + response.status)
  if (!response.body) throw Error('视频内容为空')
  await pipeline(
    Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>),
    createWriteStream(file),
    { signal }
  )
}
