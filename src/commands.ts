import type { Host, Session, sender } from './send.js'
import type { Api } from './api.js'
import type { Destination, Source, Post, Log } from './routes.js'
import { name } from './config.js'

export function commands(
  ctx: Host,
  sources: Map<string, Source>,
  api: Api,
  send: ReturnType<typeof sender>,
  signal: AbortSignal,
  log: Log
) {
  const cooldown = new Map<string, number>()
  let busy = false
  async function test(session: Session, all: boolean) {
    if (all) {
      const level =
        (await ctx.get?.('permissions')?.levelOf?.({ platform: session.platform, user: session.userId })) ??
        session.user?.authority
      if (!(typeof level === 'number' && level >= 3)) return '需要 3 级权限'
    }
    const channel = String(session.channelId)
    const direct = session.isDirect || channel.startsWith('private:')
    const id = direct ? session.userId || channel.slice(8) : channel
    const key = all ? 'all' : JSON.stringify([session.platform, session.selfId, channel])
    const now = Date.now()
    if (busy || (cooldown.get(key) ?? 0) > now) return '测试推送冷却中，请稍后再试'
    const jobs = new Map<string, { target: Destination; source: Source; post?: Post }>()
    busy = true
    try {
      for (const source of sources.values()) {
        const targets = [...source.targets.values()].filter(
          (t) =>
            all ||
            (session.platform === 'onebot' &&
              t.kind === (direct ? 'privates' : 'groups') &&
              t.id === id &&
              (!t.botId || t.botId === session.selfId))
        )
        if (!targets.length) continue
        signal.throwIfAborted()
        let post: Post | undefined
        try {
          post = (await api.page(source)).posts.sort((a, b) => b.createdAt - a.createdAt)[0]
        } catch (error) {
          log.warn('测试拉取失败 ' + String(error))
        }
        for (const target of targets) {
          const k = source.game + target.key
          const prev = jobs.get(k)
          if (!prev || (post && (!prev.post || post.createdAt > prev.post.createdAt)))
            jobs.set(k, { target, source, post })
        }
      }
      if (!jobs.size) return '没有匹配的推送目标'
      for (const [k, until] of cooldown) if (until <= now) cooldown.delete(k)
      cooldown.set(key, Date.now() + (all ? 60000 : 15000))
      let ok = 0
      for (const { post, target, source } of jobs.values()) {
        if (!post) continue
        signal.throwIfAborted()
        try {
          await send(post, source, target, all ? undefined : session)
          ok++
        } catch (error) {
          log.warn('测试发送失败 ' + String(error).slice(0, 160))
        }
      }
      return '已推送 ' + ok + '/' + jobs.size + ' 个游戏与目标组合'
    } finally {
      busy = false
    }
  }
  for (const all of [false, true]) {
    ctx
      .command?.(all ? 'mys-push.test.all' : 'mys-push.test', all ? '推送到所有配置目标' : '推送到当前会话', {
        owner: name,
        authority: all ? 3 : 1
      })
      .action(async ({ session }) => {
        if (!session || signal.aborted) return
        const message = await test(session, all)
        if (!signal.aborted) await session.send(message)
      })
  }
}
