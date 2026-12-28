import { parse, HTMLElement } from 'node-html-parser'
import { GAMES } from './config.js'
import type { Source, Post } from './routes.js'

function formatTime(seconds: number) {
  if (!seconds) return ''
  const date = new Date(Number(seconds) * 1000)
  if (isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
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

export function itemImages(item: Post) {
  const urls: string[] = []
  if (item.cover) urls.push(item.cover)
  for (const url of item.images || []) {
    if (url && urls.indexOf(url) < 0) urls.push(url)
  }
  return urls
}

export function markdown(html: string, withImage: boolean) {
  const urls: string[] = []
  const root = parse(html)
  root.querySelectorAll('script,style').forEach((node) => node.remove())
  function render(node: HTMLElement): string {
    const tag = node.rawTagName?.toLowerCase()
    if (tag === 'img') {
      const url = node.getAttribute('src')
      if (!withImage || !url || urls.length >= 50) return ''
      urls.push(url)
      return '[(0,' + (urls.length - 1) + ')](@img)'
    }
    if (tag === 'br') return '\n'
    const text = node.childNodes.map((child) => (child instanceof HTMLElement ? render(child) : child.text)).join('')
    if (tag === 'p' || tag === 'div') return text + '\n\n'
    if (tag === 'li') return '- ' + text + '\n'
    if (tag === 'b' || tag === 'strong') return '**' + text + '**'
    if (tag === 'a' && node.getAttribute('href')) return '[' + text + '](' + node.getAttribute('href') + ')'
    return text
  }
  return {
    body: render(root)
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    urls
  }
}

export function format(template: string, item: Post, s: Source, html: string) {
  const fields: Record<string, string> = {
    title: item.title,
    intro: '',
    content: html ? markdown(html, false).body : '',
    game: GAMES[s.game].name,
    category: s.label,
    date: formatTime(item.createdAt),
    link: item.link
  }
  return template.replace(/\\n/g, '\n').replace(/{{(\w+)}}/g, (token, key) => fields[key] ?? token)
}

export function channelBody(item: Post, html: string, withImage: boolean, videoCount = 0, videoCover = false) {
  const parsed = markdown(html, withImage)
  const link = '[查看原文](' + item.link + ')'
  const videos = Math.max(0, Math.min(videoCount, 5))
  // 视频帖的 cover 是视频封面；默认随视频一起发送时不再作为图片重复发送。
  const fallback = withImage
    ? itemImages(item)
        .filter((url) => !(videos && !videoCover && url === item.cover))
        .slice(0, 50)
    : []
  const prefix = fallback.map((_, i) => '[(0,' + i + ')](@img)\n').join('')
  const videoBlock = videos
    ? Array.from({ length: videos }, (_, i) => '[video:' + i + ']').join('\n') + '\n\n'
    : ''
  const body = (parsed.urls.length ? '' : prefix) + parsed.body + '\n\n' + videoBlock + link
  if (!parsed.body || body.length > 10000) return { body: prefix + videoBlock + link, urls: fallback }
  return { body, urls: parsed.urls.length ? parsed.urls : fallback }
}

export function reindex(body: string, indices: Map<number, number>) {
  return body.replace(/\[\(0,(\d+)\)\]\(@img\)/g, (_, n) =>
    indices.has(+n) ? '[(0,' + indices.get(+n) + ')](@img)' : ''
  )
}

export function reindexVideos(body: string, indices: Map<number, number>) {
  return body
    .replace(/\[video:(\d+)\]/g, (_, n) => (indices.has(+n) ? '[video:' + indices.get(+n) + ']' : ''))
    .replace(/\n{3,}/g, '\n\n')
}
