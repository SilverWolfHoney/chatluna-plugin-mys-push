import type { Api } from './api.js'
import type { Store } from './store.js'
import type { Source, Settings, Log, Destination, Post } from './routes.js'

export type Send = (post: Post, source: Source, target: Destination) => Promise<void>

export function engine(
  cfg: Settings,
  sources: Map<string, Source>,
  store: Store,
  api: Api,
  send: Send,
  signal: AbortSignal,
  log: Log
) {
  async function collect(s: Source) {
    const heads = [...s.targets.keys()]
      .map((d) => ({
        ids: store.getHead(s.key, d) ?? [],
        watermark: store.watermark(s.key, d)
      }))
      .filter((h) => h.ids.length)
    const first = await api.page(s)
    const posts = new Map(first.posts.map((p) => [p.id, p]))
    let next = first.next
    const cursors = new Set<string>()
    // Stop when each initialized destination overlaps its previous window.
    // Never advance the checkpoint after a partial or cyclic response.
    let window = first.posts
    while (
      next &&
      heads.some(
        ({ ids, watermark }) => !posts.has(ids[0]) && (!watermark || window.some((p) => p.createdAt >= watermark))
      )
    ) {
      if (cursors.has(next)) throw Error('分页游标重复 ' + next)
      cursors.add(next)
      const page = await api.page(s, next)
      window = page.posts
      for (const post of page.posts) posts.set(post.id, post)
      next = page.next
    }
    signal.throwIfAborted()
    store.record(s, [...posts.values()], first.posts, cfg.pushExisting)
  }
  async function dispatch() {
    const queues = new Map<string, Set<string>>()
    const ready = store.pending(Date.now())
    for (const job of ready) {
      if (!queues.has(job.source)) queues.set(job.source, new Set())
      queues.get(job.source)!.add(job.id)
    }
    const order = [...sources.keys()]
    const start = order.indexOf(store.get('lastSource') ?? '') + 1
    const rotation = order.slice(start).concat(order.slice(0, start))
    const selected = new Set<string>()
    // One slot covers the same post at every destination, even across categories.
    while (queues.size && (!cfg.maxPerRound || selected.size < cfg.maxPerRound)) {
      for (const key of rotation) {
        const queue = queues.get(key)
        if (!queue) continue
        const id = queue.values().next().value!
        queue.delete(id)
        if (!queue.size) queues.delete(key)
        if (selected.has(id)) continue
        selected.add(id)
        store.set('lastSource', key)
        if (selected.size === cfg.maxPerRound) break
      }
    }
    for (const job of ready) {
      if (!selected.has(job.id)) continue
      const s = sources.get(job.source)!
      const t = s.targets.get(job.dest)!
      signal.throwIfAborted()
      try {
        await send(JSON.parse(job.body), s, t)
      } catch (error) {
        signal.throwIfAborted()
        store.failure(job, error)
        log.warn('投递失败，将重试 ' + job.id + ' ' + job.dest + ' ' + String(error).slice(0, 200))
        continue
      }
      store.success(job)
      log.info('已送达 ' + job.id + ' ' + job.dest)
    }
  }
  async function poll() {
    for (const s of sources.values()) {
      signal.throwIfAborted()
      try {
        await collect(s)
      } catch (error) {
        signal.throwIfAborted()
        log.warn('同步失败 ' + s.key + ' ' + String(error))
      }
    }
    await dispatch()
  }
  return { poll, dispatch }
}

export function singleFlight(work: () => Promise<void>) {
  let running: Promise<void> | undefined
  return () =>
    (running ??= work().finally(() => {
      running = undefined
    }))
}
