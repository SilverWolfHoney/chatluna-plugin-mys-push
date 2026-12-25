import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Config, name } from './config.js'
import { routes, type Settings } from './routes.js'
import { api } from './api.js'
import { sender, type Host } from './send.js'
import { Store } from './store.js'
import { engine, singleFlight } from './engine.js'
import { commands } from './commands.js'

export { Config, name }
export const inject = { required: ['koishi'], optional: ['satori', 'permissions'] }

export function apply(ctx: Host, config: Partial<Settings> = {}) {
  const cfg = Config(config) as Settings
  const log = typeof ctx.logger === 'function' ? ctx.logger('mys-push') : ctx.logger
  const base = ctx.baseDir || (ctx.baseUrl ? fileURLToPath(new URL('.', ctx.baseUrl)) : process.cwd())
  const sources = routes(cfg)
  const controller = new AbortController()
  const { signal } = controller
  const client = api(signal, log)
  const send = sender(ctx, cfg, client, signal, log)
  const store = new Store(join(base, 'data'), cfg.instanceId || 'default', sources)
  const runner = engine(cfg, sources, store, client, send, signal, log)
  const poll = singleFlight(runner.poll)
  let timer: NodeJS.Timeout
  let active: Promise<void> | undefined
  function tick() {
    if (signal.aborted) return
    active = poll()
      .catch((error) => {
        if (!signal.aborted) log.warn('轮询失败 ' + String(error))
      })
      .finally(() => {
        if (!signal.aborted) timer = setTimeout(tick, cfg.intervalMinutes * 60000)
      })
  }
  async function dispose() {
    if (signal.aborted) return
    controller.abort()
    clearTimeout(timer)
    await active
    store.close()
  }
  try {
    if (ctx.effect) ctx.effect(() => dispose)
    else ctx.on?.('dispose', dispose)
    commands(ctx, sources, client, send, signal, log)
    timer = setTimeout(tick, 5000)
    log.info('mys-push 已加载，数据源 ' + sources.size)
  } catch (error) {
    void dispose()
    throw error
  }
}
