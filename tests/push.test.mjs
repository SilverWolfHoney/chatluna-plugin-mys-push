import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Config, apply } from '../index.js'
import { Store } from '../lib/store.js'
import { routes } from '../lib/routes.js'
import { engine, singleFlight } from '../lib/engine.js'
import { sender } from '../lib/send.js'
import { channel } from '../lib/channel.js'
import { markdown, format, channelBody, reindexVideos } from '../lib/render.js'
import { api } from '../lib/api.js'
import { parseVideos, pickResolution } from '../lib/video.js'

const sub = (id, categories = ['notice']) => ({ categories, targets: { groups: [{ id }] } })
const post = (id) => ({
  id: String(id),
  createdAt: id,
  title: 'post' + id,
  link: 'https://example.org/' + id,
  images: []
})
const resolution = (definition, height, url) => ({
  url,
  definition,
  label: definition,
  width: Math.round((height * 16) / 9),
  height,
  bitrate: height * 1000,
  size: height * 10000,
  format: 'MP4',
  codec: 'h264'
})
const vod = (overrides = {}) => ({
  id: 'v1',
  duration: 47266,
  cover: 'https://example.org/cover.jpg',
  resolutions: [
    resolution('480P', 480, 'https://example.org/v-480.mp4'),
    resolution('720P', 720, 'https://example.org/v-720.mp4'),
    resolution('1080P', 1080, 'https://example.org/v-1080.mp4')
  ],
  ...overrides
})
const structured = (...vods) =>
  JSON.stringify([{ insert: 'text\n' }, ...vods.map((item) => ({ insert: { vod: item } }))])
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
  const client = { detail: async () => ({ html: '', videos: [] }) }
  const send = sender({ get: () => ({ bots }) }, cfg, client, new AbortController().signal, log)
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
    { template: '{{title}}', withVideo: false, HSR: [sub('A', ['notice', 'info']), sub('B')] }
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
  for (const value of [
    { html: '', videos: [] },
    { html: 'ok', videos: [] },
    { html: 'ok', videos: [] }
  ])
    assert.deepEqual(await client.detail(post(1)), value)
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
  await assert.rejects(
    publish(
      post(1),
      { id: '1', channelName: '2' },
      { html, videos: [] },
      { withImage: true, withVideo: true, videoQuality: '480P', withVideoCover: false }
    )
  )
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

test('解析视频帖 structured_content 并按清晰度选档', () => {
  const videos = parseVideos(
    structured(vod(), vod({ id: 'v2', resolutions: [resolution('720P', 720, 'https://example.org/two.mp4')] }))
  )
  assert.equal(videos.length, 2)
  assert.deepEqual(
    { id: videos[0].id, duration: videos[0].duration, cover: videos[0].cover },
    { id: 'v1', duration: 47266, cover: 'https://example.org/cover.jpg' }
  )
  assert.equal(videos[0].resolutions.length, 3)
  assert.equal(videos[0].resolutions[0].url, 'https://example.org/v-480.mp4')

  assert.equal(parseVideos(JSON.parse(structured(vod()))).length, 1)
  assert.deepEqual(parseVideos('{bad json'), [])
  assert.deepEqual(parseVideos(undefined), [])
  assert.deepEqual(parseVideos([{ insert: 'plain text' }]), [])
  assert.equal(parseVideos(structured(vod(), vod())).length, 1)

  const backup = vod({
    resolutions: [],
    backup_resolutions: [resolution('480P', 480, 'https://example.org/backup.mp4')]
  })
  assert.equal(parseVideos(structured(backup))[0].resolutions[0].url, 'https://example.org/backup.mp4')
  assert.equal(parseVideos(structured(vod({ resolutions: [{}, { url: '' }] }))).length, 0)

  const res = videos[0].resolutions
  assert.equal(pickResolution(res).url, 'https://example.org/v-480.mp4')
  assert.equal(pickResolution(res, 'lowest').url, 'https://example.org/v-480.mp4')
  assert.equal(pickResolution(res, 'highest').url, 'https://example.org/v-1080.mp4')
  assert.equal(pickResolution(res, '720P').url, 'https://example.org/v-720.mp4')
  assert.equal(pickResolution(res, '1080P').url, 'https://example.org/v-1080.mp4')
  const highOnly = videos[1].resolutions
  assert.equal(pickResolution(highOnly, '480P').url, 'https://example.org/two.mp4')
  const labeled = [resolution('360P', 0, 'https://example.org/labeled.mp4')]
  assert.equal(pickResolution(labeled, '720P').url, 'https://example.org/labeled.mp4')
  assert.equal(pickResolution([], '480P'), undefined)
})

test('详情接口解析视频节点并缓存', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return Response.json({
      retcode: 0,
      data: { post: { post: { content: '正文', structured_content: structured(vod()) } } }
    })
  })
  const client = api(new AbortController().signal, log)
  const detail = await client.detail(post(1))
  assert.equal(detail.html, '正文')
  assert.equal(detail.videos.length, 1)
  assert.equal(detail.videos[0].resolutions[1].definition, '720P')
  const again = await client.detail(post(1))
  assert.equal(again.videos[0].id, 'v1')
  assert.equal(calls, 1)
})

test('QQ 视频帖默认发 480P 视频且不附封面，发送后清理临时文件', async (t) => {
  const cfg = Config({ template: '{{title}}', HSR: [sub('A')] })
  const s = [...routes(cfg).values()][0]
  const videos = parseVideos(structured(vod()))
  const fetched = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetched.push(String(url))
    return new Response(new Uint8Array([0, 1, 2]), { status: 200 })
  })
  const captures = []
  const bot = {
    platform: 'onebot',
    selfId: '1',
    status: 1,
    sendMessage: async (id, elements) => {
      const video = elements.find((el) => el.type === 'video')
      const capture = { id, types: elements.map((el) => el.type) }
      if (video) {
        capture.src = video.attrs.src
        capture.exists = existsSync(fileURLToPath(video.attrs.src))
      }
      captures.push(capture)
      return ['1']
    }
  }
  const client = { detail: async () => ({ html: '', videos }) }
  const send = sender({ get: () => ({ bots: [bot] }) }, cfg, client, new AbortController().signal, log)
  const item = { ...post(1), cover: 'https://example.org/cover.jpg' }
  await send(item, s, { kind: 'groups', id: '123', botId: '1', channelName: '', key: 'k' })
  assert.deepEqual(fetched, ['https://example.org/v-480.mp4'])
  assert.equal(captures.length, 1)
  assert.deepEqual(captures[0].types, ['text', 'video'])
  assert.match(captures[0].src, /^file:\/\/.*video\.mp4$/)
  assert.equal(captures[0].exists, true)
  assert.equal(existsSync(fileURLToPath(captures[0].src)), false)
})

test('QQ 视频封面开关、关闭视频与视频下载失败降级', async (t) => {
  const videos = parseVideos(structured(vod()))
  const item = { ...post(1), cover: 'https://example.org/cover.jpg' }
  const dest = { kind: 'groups', id: '123', botId: '1', channelName: '', key: 'k' }
  let fail = false
  const fetched = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetched.push(String(url))
    return fail ? new Response(null, { status: 500 }) : new Response(new Uint8Array([1]), { status: 200 })
  })
  async function run(config, detail = async () => ({ html: '', videos })) {
    const cfg = Config({ template: '{{title}}', HSR: [sub('A')], ...config })
    const source = [...routes(cfg).values()][0]
    const captures = []
    const bot = {
      platform: 'onebot',
      selfId: '1',
      status: 1,
      sendMessage: async (id, elements) => {
        captures.push(elements.map((el) => el.type))
        return ['1']
      }
    }
    const send = sender({ get: () => ({ bots: [bot] }) }, cfg, { detail }, new AbortController().signal, log)
    await send(item, source, dest)
    return captures
  }
  assert.deepEqual(await run({}), [['text', 'video']])
  assert.deepEqual(await run({ withVideoCover: true }), [['text', 'img', 'video']])
  fetched.length = 0
  assert.deepEqual(
    await run({ withVideo: false }, async () => {
      throw Error('不应请求详情')
    }),
    [['text', 'img']]
  )
  assert.deepEqual(fetched, [])
  fail = true
  assert.deepEqual(await run({}), [['text']])
})

test('QQ 带视频发送失败时去掉视频降级重试', async (t) => {
  const cfg = Config({ template: '{{title}}', HSR: [sub('A')] })
  const s = [...routes(cfg).values()][0]
  const videos = parseVideos(structured(vod()))
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array([1]), { status: 200 }))
  const calls = []
  const bot = {
    platform: 'onebot',
    selfId: '1',
    status: 1,
    sendMessage: async (id, elements) => {
      const types = elements.map((el) => el.type)
      calls.push(types)
      if (types.includes('video')) throw Error('video rejected')
      return ['1']
    }
  }
  const send = sender(
    { get: () => ({ bots: [bot] }) },
    cfg,
    { detail: async () => ({ html: '', videos }) },
    new AbortController().signal,
    log
  )
  await send(
    { ...post(1), cover: 'https://example.org/cover.jpg' },
    s,
    { kind: 'groups', id: '123', botId: '1', channelName: '', key: 'k' }
  )
  assert.deepEqual(calls, [['text', 'video'], ['text']])
})

test('频道视频帖上传本地视频并重排占位符，默认跳过封面', async (t) => {
  const dir = temp(t)
  const cli = join(dir, 'cli.cjs')
  const output = join(dir, 'args.json')
  writeFileSync(
    cli,
    `const a=process.argv.slice(2)
  if(a[0]==='feed'){require('fs').writeFileSync(${JSON.stringify(output)},JSON.stringify(a));console.log('{"success":true}')}
  else console.log(JSON.stringify({data:{created_guilds:[{guild_id:1}],channels:[{channel_id:2}]}}))`
  )
  const fetched = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetched.push(String(url))
    if (String(url).includes('bad')) return new Response('', { status: 500 })
    return new Response('data', { status: 200 })
  })
  const publish = channel(cli, new AbortController().signal, log)
  const videos = parseVideos(
    structured(
      vod({ id: 'v1' }),
      vod({ id: 'v2', resolutions: [resolution('480P', 480, 'https://example.org/v2-480.mp4')] }),
      vod({ id: 'v3', resolutions: [resolution('480P', 480, 'https://example.org/bad.mp4')] })
    )
  )
  const item = { ...post(1), title: 'video post', cover: 'https://example.org/cover.jpg' }
  const settings = { withImage: true, withVideo: true, videoQuality: '480P', withVideoCover: false }
  await publish(item, { id: '1', channelName: '2' }, { html: '<p>正文</p>', videos }, settings)
  const args = JSON.parse(readFileSync(output))
  const markdownArg = args[args.indexOf('--markdown-content') + 1]
  assert.equal(args.includes('--image'), false)
  assert.match(markdownArg, /正文/)
  assert.match(markdownArg, /\[video:0\]\n\[video:1\]\n\n\[查看原文\]/)
  assert.equal(markdownArg.includes('[video:2]'), false)
  assert.equal(markdownArg.includes('@img'), false)
  const videoArgs = args.map((arg, i) => (arg === '--video' ? args[i + 1] : undefined)).filter(Boolean)
  assert.equal(videoArgs.length, 2)
  assert.match(videoArgs[0], /video-0\.mp4$/)
  assert.match(videoArgs[1], /video-1\.mp4$/)
  for (const file of videoArgs) assert.equal(existsSync(file), false)
  assert.deepEqual(fetched, [
    'https://example.org/v-480.mp4',
    'https://example.org/v2-480.mp4',
    'https://example.org/bad.mp4'
  ])

  await publish(
    item,
    { id: '1', channelName: '2' },
    { html: '<p>正文</p>', videos: videos.slice(0, 1) },
    { ...settings, withVideoCover: true }
  )
  const args2 = JSON.parse(readFileSync(output))
  const markdownArg2 = args2[args2.indexOf('--markdown-content') + 1]
  assert.equal(args2.includes('--image'), true)
  assert.match(markdownArg2, /\[\(0,0\)\]\(@img\)/)
  assert.match(markdownArg2, /\[video:0\]/)
  assert.equal(args2.filter((arg) => arg === '--video').length, 1)

  await publish(
    item,
    { id: '1', channelName: '2' },
    { html: '<p>正文</p>', videos },
    { ...settings, withVideo: false }
  )
  const args3 = JSON.parse(readFileSync(output))
  const markdownArg3 = args3[args3.indexOf('--markdown-content') + 1]
  assert.equal(args3.includes('--video'), false)
  assert.equal(markdownArg3.includes('[video:'), false)
  assert.equal(args3.includes('--image'), true)
})

test('频道正文视频占位符、封面过滤与图片重排', () => {
  const item = {
    ...post(1),
    cover: 'https://example.org/cover.jpg',
    images: ['https://example.org/in-post.jpg']
  }
  const hidden = channelBody(item, '<p>正文</p>', true, 2)
  assert.equal(
    hidden.body,
    '[(0,0)](@img)\n正文\n\n[video:0]\n[video:1]\n\n[查看原文](https://example.org/1)'
  )
  assert.deepEqual(hidden.urls, ['https://example.org/in-post.jpg'])
  const shown = channelBody(item, '<p>正文</p>', true, 2, true)
  assert.deepEqual(shown.urls, ['https://example.org/cover.jpg', 'https://example.org/in-post.jpg'])
  assert.match(shown.body, /^\[\(0,0\)\]\(@img\)\n\[\(0,1\)\]\(@img\)\n正文/)
  const plain = channelBody(item, '<p>正文</p>', true, 0)
  assert.equal(plain.body.includes('[video:'), false)
  assert.deepEqual(plain.urls, ['https://example.org/cover.jpg', 'https://example.org/in-post.jpg'])
  const empty = channelBody(item, '', false, 1)
  assert.match(empty.body, /\[video:0\]\n\n\[查看原文\]/)
  assert.equal(empty.body.includes('@img'), false)
  assert.equal(reindexVideos('[video:0][video:1][video:2]', new Map([[0, 0], [2, 1]])), '[video:0][video:1]')
  assert.equal((channelBody(item, '', false, 9).body.match(/\[video:/g) || []).length, 5)
})
