import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Config, apply } from '../index.js'
import { Store } from '../lib/store.js'
import { routes } from '../lib/routes.js'
import { engine, singleFlight } from '../lib/engine.js'
import { sender } from '../lib/send.js'
import { channel } from '../lib/channel.js'
import { markdown, format } from '../lib/render.js'
import { api } from '../lib/api.js'

const sub = (id, categories = ['notice']) => ({ categories, targets: { groups: [{ id }] } })
const post = (id) => ({
  id: String(id),
  createdAt: id,
  title: 'post' + id,
  link: 'https://example.org/' + id,
  images: []
})
const page = (...ids) => ({ posts: ids.map(post), next: '' })
const log = { info() {}, warn() {} }
const cleanup = new Map()
function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'mys-test-'))
  cleanup.set(path, [])
  t.after(() => {
    for (const close of cleanup.get(path)) close()
    cleanup.delete(path)
    rmSync(path, { recursive: true, force: true })
  })
  return path
}
function setup(t, config = {}, dir = temp(t)) {
  const cfg = Config({ HSR: [sub('A'), sub('B')], ...config })
  const sources = routes(cfg)
  const sent = []
  const client = { page: async () => page(1) }
  let store
  const run = {
    cfg,
    sources,
    client,
    sent,
    send: async (p, s, d) => sent.push(p.id + d.id),
    open() {
      store = new Store(dir, 'default', sources)
      run.store = store
      Object.assign(
        run,
        engine(cfg, sources, store, client, (...args) => run.send(...args), new AbortController().signal, log)
      )
    },
    close() {
      store?.close()
      store = null
    }
  }
  run.open()
  cleanup.get(dir).push(run.close)
  return run
}

test('旧配置按分类合并，跨分类去重，每个目标均收到，轮次按帖子限额', async (t) => {
  const r = setup(t, { HSR: [sub('A', ['notice', 'info']), sub('B'), sub('A')], maxPerRound: 1 })
  assert.equal(r.cfg.intervalMinutes, 15)
  let requests = 0
  await r.poll()
  assert.deepEqual(r.sent, [])
  r.client.page = async () => {
    requests++
    return page(3, 2, 1)
  }
  await r.poll()
  assert.equal(requests, 2)
  assert.deepEqual(r.sent, ['2A', '2B'])
  r.close()
  r.open()
  r.client.page = async () => {
    throw Error('offline')
  }
  await r.poll()
  assert.deepEqual(r.sent, ['2A', '2B', '3A', '3B'])
})

test('部分失败仅重试失败目标，重启保留队列与退避时间', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const r = setup(t, { pushExisting: true })
  r.send = async (p, s, d) => {
    r.sent.push(d.id)
    if (d.id === 'B') throw Error('offline')
  }
  await r.poll()
  r.close()
  r.open()
  await r.poll()
  assert.deepEqual(r.sent, ['A', 'B'])
  assert.equal(r.store.pending(Infinity)[0].attempts, 1)
  t.mock.timers.tick(60000)
  r.send = async (p, s, d) => r.sent.push(d.id)
  await r.poll()
  assert.deepEqual(r.sent, ['A', 'B', 'B'])
  assert.equal(r.store.pending(Infinity).length, 0)
})

test('分页失败不推进进度，恢复后从旧到新补发', async (t) => {
  const r = setup(t, { HSR: [sub('A')], maxPerRound: 0 })
  await r.poll()
  let fail = true
  r.client.page = async (s, c) => {
    if (!c) return { ...page(4, 3), next: 'next' }
    if (fail) throw Error('timeout')
    return page(2, 1)
  }
  await r.poll()
  assert.deepEqual(r.sent, [])
  fail = false
  await r.poll()
  assert.deepEqual(r.sent, ['2A', '3A', '4A'])
})

test('低限额下轮换数据源，避免后面的游戏饿死', async (t) => {
  const r = setup(t, { pushExisting: true, maxPerRound: 1, HSR: [sub('A')], GI: [sub('B')] })
  r.client.page = async (s) => (s.game === 'GI' ? page(4) : page(3, 2, 1))
  await r.poll()
  await r.poll()
  assert.deepEqual(r.sent, ['1A', '4B'])
})

test('迁移旧版全局已读，不修改原文件，同名实例互斥', async (t) => {
  const dir = temp(t)
  const legacy = join(dir, 'mys-push.json')
  const raw = JSON.stringify({ baselines: ['HSR:notice'], seen: ['1'] })
  writeFileSync(legacy, raw)
  const r = setup(t, {}, dir)
  assert.throws(() => new Store(dir, 'default', r.sources), /instanceId/)
  const other = new Store(dir, 'two', r.sources)
  other.close()
  r.client.page = async () => page(2, 1)
  await r.poll()
  assert.deepEqual(r.sent, ['2A', '2B'])
  assert.equal(readFileSync(legacy, 'utf8'), raw)
})

test('取消订阅后不会向已移除的目标补发', async (t) => {
  const dir = temp(t)
  const r = setup(t, { pushExisting: true }, dir)
  r.send = async () => {
    throw Error('offline')
  }
  await r.poll()
  r.close()
  const next = setup(t, { HSR: [sub('B')] }, dir)
  assert.equal(next.store.pending(Infinity).length, 1)
})

test('轮询并发合并，结束后释放锁', async () => {
  let calls = 0
  const once = singleFlight(async () => {
    calls++
  })
  await Promise.all([once(), once()])
  assert.equal(calls, 1)
  await once()
  assert.equal(calls, 2)
})

test('v2 数字在线状态、多机器人选择、私聊路由与空回执', async () => {
  const cfg = Config({ HSR: [sub('A')] })
  const s = [...routes(cfg).values()][0]
  const sent = []
  const bots = ['onebot', 'onebot', 'qq'].map((platform, i) => ({
    platform,
    selfId: String(i),
    status: 1,
    sendMessage: async (id) => {
      sent.push([i, id])
      return ['1']
    }
  }))
  const send = sender({ get: () => ({ bots }) }, cfg, {}, new AbortController().signal, log)
  const dest = { kind: 'privates', id: '123' }
  await assert.rejects(send(post(1), s, dest), /botId/)
  await send(post(1), s, { ...dest, botId: '1' })
  assert.deepEqual(sent, [[1, 'private:123']])
  await assert.rejects(send(post(1), s, { ...dest, botId: '2' }))
  bots[0].sendMessage = async () => []
  await assert.rejects(send(post(1), s, { ...dest, botId: '0' }))
})

test('命令权限、冷却、逐目标最新分类、准确成功数和卸载清理', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const commands = {},
    sent = [],
    replies = []
  let dispose,
    requests = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests++
    const id = Number(new URL(url).searchParams.get('type'))
    return Response.json({
      retcode: 0,
      data: { list: [{ post: { post_id: id, subject: 'post' + id, created_at: id } }] }
    })
  })
  const bot = {
    platform: 'onebot',
    selfId: '1',
    status: 1,
    sendMessage: async (id, els) => {
      sent.push([id, els[0].attrs.content])
      return id === 'A' ? ['1'] : []
    }
  }
  apply(
    {
      baseDir: temp(t),
      logger: log,
      get: (key) => (key === 'satori' ? { bots: [bot] } : undefined),
      effect: (f) => {
        dispose = f()
      },
      command: (n, d, c) => ({
        action: (fn) => {
          commands[n] = { fn, c }
        }
      })
    },
    { template: '{{title}}', HSR: [sub('A', ['notice', 'info']), sub('B')] }
  )
  const { fn, c } = commands['mys-push.test.all']
  assert.equal(c.authority, 3)
  const session = { platform: 'onebot', user: { authority: 1 }, send: async (v) => replies.push(v) }
  await fn({ session })
  assert.equal(requests, 0)
  session.user.authority = 3
  await fn({ session })
  await fn({ session })
  assert.deepEqual(sent, [
    ['A', 'post3'],
    ['B', 'post1']
  ])
  assert.match(replies[1], /1\/2/)
  assert.match(replies[2], /冷却/)
  await dispose()
  t.mock.timers.tick(60000)
  assert.equal(requests, 2)
})

test('HTML、模板字面量和禁图', () => {
  assert.deepEqual(markdown("<p><b>A&amp;B</b><img src='a'></p>", false), { body: '**A&B**', urls: [] })
  assert.equal(format('{{title}}', { ...post(1), title: '$&{{game}}' }, { game: 'GI' }, ''), '$&{{game}}')
})

test('详情请求失败不会永久缓存空结果', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () =>
    ++calls === 1
      ? new Response(null, { status: 500 })
      : Response.json({ retcode: 0, data: { post: { post: { content: 'ok' } } } })
  )
  const client = api(new AbortController().signal, log)
  for (const value of ['', 'ok', 'ok']) assert.equal(await client.detail(post(1)), value)
  assert.equal(calls, 2)
})

test('模拟 CLI 发布失败，检查图片重新编号、缓存过滤和临时文件清理', async (t) => {
  const dir = temp(t)
  const cli = join(dir, 'cli.cjs')
  const output = join(dir, 'args.json')
  writeFileSync(
    cli,
    `const a=process.argv.slice(2)
  if(a[0]==='feed'){require('fs').writeFileSync(${JSON.stringify(output)},JSON.stringify(a));console.log('{"success":false}')}
  else console.log(JSON.stringify({data:{created_guilds:[{guild_id:1}],channels:[{channel_id:2}]}}))`
  )
  t.mock.method(globalThis, 'fetch', async (url) => new Response('image', { status: url === 'bad' ? 500 : 200 }))
  const publish = channel(cli, new AbortController().signal, log)
  const html = '<img src="bad">B<img src="ok">'
  await assert.rejects(publish(post(1), { id: '1', channelName: '2' }, html, true))
  const args = JSON.parse(readFileSync(output))
  assert.match(args[args.indexOf('--markdown-content') + 1], /^B\[\(0,0\)/)
  assert.equal(existsSync(args[args.indexOf('--image') + 1]), false)
})

test('首次空列表也建立基线，下一条不能被吞掉', async (t) => {
  const r = setup(t)
  r.client.page = async () => page()
  await r.poll()
  r.client.page = async () => page(2)
  await r.poll()
  assert.deepEqual(r.sent, ['2A', '2B'])
})

test('置顶旧帖不会阻断翻页，末页更早的历史不补发', async (t) => {
  const r = setup(t, { HSR: [sub('A')], maxPerRound: 0 })
  r.client.page = async () => page(1, 10, 9)
  await r.poll()
  r.client.page = async (s, c) => (c ? page(11, 10, 9, 8) : { ...page(1, 13, 12), next: '20' })
  await r.poll()
  assert.deepEqual(r.sent, ['11A', '12A', '13A'])
})

test('新增分类建立基线不影响已订阅分类的新帖', async (t) => {
  const dir = temp(t)
  const r = setup(t, { HSR: [sub('A', ['info'])] }, dir)
  await r.poll()
  r.close()
  const next = setup(t, { HSR: [sub('A', ['notice', 'info'])] }, dir)
  next.client.page = async () => page(2, 1)
  await next.poll()
  assert.deepEqual(next.sent, ['2A'])
})

test('卸载中止运行中的请求并释放同名实例', async (t) => {
  const baseDir = temp(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let dispose, signal
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    signal = options.signal
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const host = {
    baseDir,
    logger: log,
    effect: (setup) => {
      dispose = setup()
    }
  }
  apply(host, { HSR: [sub('A')] })
  t.mock.timers.tick(5000)
  await dispose()
  assert.ok(signal.aborted)
  apply(host, {})
  await dispose()
})
