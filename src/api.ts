import { GAMES } from './config.js'
import { parseVideos } from './video.js'
import type { Log, Post, PostDetail, Source } from './routes.js'

const API_BASE = 'https://bbs-api-static.miyoushe.com/painter/wapi/getNewsList'
const DETAIL_API = 'https://bbs-api.miyoushe.com/post/wapi/getPostFull?post_id='
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

type RawPost = {
  post_id?: string | number
  subject?: string
  cover?: string
  images?: unknown[]
  created_at?: number
  content?: string
  structured_content?: unknown
}
type Payload = { list?: { post?: RawPost }[]; post?: { post?: RawPost }; last_id?: string | number; is_last?: boolean }

export function api(signal: AbortSignal, log: Log) {
  const details = new Map<string, PostDetail>()
  async function request(url: string, referer = 'https://www.miyoushe.com/'): Promise<Payload> {
    const response = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: referer, Accept: 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
    })
    if (!response.ok) throw Error('HTTP ' + response.status)
    const result = await response.json()
    if (result?.retcode !== 0 || !result.data) throw Error(result?.message || '米游社返回异常')
    return result.data
  }
  async function page(source: Source, cursor = '') {
    const game = GAMES[source.game]
    const params = new URLSearchParams({
      client_type: '4',
      gids: game.gid,
      type: source.type,
      page_size: '20',
      last_id: cursor
    })
    const data = await request(API_BASE + '?' + params)
    if (!Array.isArray(data.list)) throw Error('缺少帖子列表')
    const posts: Post[] = []
    for (const { post } of data.list) {
      if (!post?.post_id) throw Error('无效帖子 ID')
      const id = String(post.post_id)
      posts.push({
        id,
        title: post.subject || '',
        createdAt: Number(post.created_at) || 0,
        cover: post.cover || '',
        images: (post.images ?? []).filter((x): x is string => typeof x === 'string'),
        link: 'https://www.miyoushe.com/' + game.short + '/article/' + id
      })
    }
    const next =
      data.is_last || !posts.length || data.last_id === 0 || data.last_id === '0'
        ? ''
        : String(data.last_id ?? (posts.length === 20 ? Number(cursor) + posts.length : ''))
    return { posts, next }
  }
  async function detail(post: Post): Promise<PostDetail> {
    if (details.has(post.id)) return details.get(post.id)!
    try {
      const data = await request(DETAIL_API + encodeURIComponent(post.id), post.link)
      const raw = data.post?.post
      const html = typeof raw?.content === 'string' ? raw.content : ''
      const videos = parseVideos(raw?.structured_content)
      if (typeof raw?.content !== 'string') return { html: '', videos }
      const result: PostDetail = { html, videos }
      if (details.size >= 64) details.delete(details.keys().next().value!)
      details.set(post.id, result)
      return result
    } catch (error) {
      signal.throwIfAborted()
      log.warn('获取正文失败 ' + post.id + ' ' + String(error))
      return { html: '', videos: [] }
    }
  }
  return { page, detail }
}
export type Api = ReturnType<typeof api>
