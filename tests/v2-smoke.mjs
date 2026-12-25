import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const base = path.resolve(process.env.CHATLUNA_V2_DIR || '../v2-mirror-cordis4')
const req = createRequire(base + '/package.json')
const { buildSync } = req('esbuild')
const code = buildSync({
  absWorkingDir: base,
  entryPoints: ['packages/runtime/koishi/src/wrap.ts'],
  alias: { '@chatluna/utils/object': './packages/core/utils/src/object.ts' },
  platform: 'node',
  format: 'esm',
  bundle: true,
  packages: 'external',
  write: false
}).outputFiles[0].text
const url = pathToFileURL(base + '/wrap-smoke.mjs').href
registerHooks({
  resolve(s, c, next) {
    if (s === url) return { url, shortCircuit: true }
    if (s === 'koishi') return next(s, { ...c, parentURL: url })
    return next(s, c)
  },
  load(u, c, next) {
    if (u === url) return { source: code, format: 'module', shortCircuit: true }
    return next(u, c)
  }
})
const { wrapKoishiPlugin } = await import(url)
const { Context } = await import(pathToFileURL(req.resolve('cordis')))
const ctx = new Context()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mys-v2-'))
const commands = []
const sent = []
const originalFetch = globalThis.fetch
const root = path.resolve(process.env.MYS_PLUGIN_DIR || '.')
globalThis.fetch = async () =>
  Response.json({ retcode: 0, data: { list: [{ post: { post_id: '42', subject: 'hello', created_at: 1 } }] } })
try {
  await ctx.plugin((await import(pathToFileURL(req.resolve('@cordisjs/plugin-logger')))).default)
  ctx.provide('koishi', {})
  ctx.provide('satori', {
    bots: [
      {
        platform: 'onebot',
        selfId: '1000',
        status: 1,
        async sendMessage(id, elements) {
          sent.push([id, elements[0].attrs.content])
          return ['42']
        }
      }
    ]
  })
  ctx.reflect.accessor('baseDir', { get: () => dir })
  ctx.reflect.accessor('command', {
    get: () => (n, d, c) => {
      commands.push([n, c])
      return { action() {} }
    }
  })
  const mod = await import(pathToFileURL(path.join(root, 'index.js')))
  const plugin = wrapKoishiPlugin(mod, req(path.join(root, 'package.json')))
  const fiber = await ctx.plugin(plugin, {
    pushExisting: true,
    template: '{{title}}',
    HSR: ['1', '2'].map((id) => ({ categories: ['notice'], targets: { groups: [{ id }] } }))
  })
  if (!fs.readdirSync(dir + '/data').some((name) => name.endsWith('.sqlite'))) throw Error('missing store')
  if (commands.length !== 2) throw Error('no commands')
  const deadline = Date.now() + 8000
  while (sent.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
  if (
    JSON.stringify(sent) !==
    JSON.stringify([
      ['1', 'hello'],
      ['2', 'hello']
    ])
  )
    throw Error('unexpected deliveries ' + JSON.stringify(sent))
  await fiber.dispose()
  const second = await ctx.plugin(plugin, {})
  if (commands.length !== 4) throw Error('failed to reload')
  await second.dispose()
  console.log('ChatLuna v2 wrapper + Cordis 4 two-target delivery + reload OK')
} finally {
  globalThis.fetch = originalFetch
  await ctx.fiber.dispose()
  fs.rmSync(dir, { recursive: true, force: true })
}
