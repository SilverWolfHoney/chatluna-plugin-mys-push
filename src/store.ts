import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Source, Post } from './routes.js'

export type Job = { id: string; dest: string; source: string; body: string; attempts: number }
export class Store {
  private db!: DatabaseSync
  private lock: DatabaseSync
  constructor(dir: string, instance: string, sources: Map<string, Source>) {
    mkdirSync(dir, { recursive: true })
    const suffix = instance === 'default' ? '' : '-' + Buffer.from(instance).toString('hex')
    const file = join(dir, 'mys-push' + suffix + '.sqlite')
    // A separate SQLite lock is released automatically even on process termination.
    this.lock = new DatabaseSync(file + '.lock')
    try {
      this.lock.exec('BEGIN EXCLUSIVE')
    } catch {
      this.lock.close()
      throw Error('实例已运行，请为每个 mys-push 实例设置不同的 instanceId')
    }
    try {
      this.db = new DatabaseSync(file)
      this.transaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT);
          CREATE TABLE IF NOT EXISTS heads(source TEXT,dest TEXT,ids TEXT,watermark INTEGER,PRIMARY KEY(source,dest));
          CREATE TABLE IF NOT EXISTS baseline(source TEXT,dest TEXT,id TEXT,PRIMARY KEY(source,dest,id));
          CREATE TABLE IF NOT EXISTS matches(id TEXT,dest TEXT,source TEXT,PRIMARY KEY(id,dest,source));
          CREATE TABLE IF NOT EXISTS deliveries(
            id TEXT,dest TEXT,source TEXT,body TEXT,attempts INTEGER DEFAULT 0,
            due INTEGER NOT NULL,error TEXT,PRIMARY KEY(id,dest));
          CREATE INDEX IF NOT EXISTS pending ON deliveries(due) WHERE body IS NOT NULL;
        `)
        if (this.get('version') === undefined) {
          const legacy = join(dir, 'mys-push.json')
          if (instance === 'default' && existsSync(legacy)) {
            const data = JSON.parse(readFileSync(legacy, 'utf8'))
            if (!Array.isArray(data.seen) || !Array.isArray(data.baselines))
              throw Error('旧版 mys-push.json 无效，已停止迁移')
            const insert = this.insert
            for (const s of sources.values())
              for (const dest of s.targets.keys()) {
                for (const id of data.seen) insert.run(String(id), dest, s.key, null, 0)
                if (data.baselines.includes(s.key)) this.setHead(s.key, dest, [], 0)
              }
          }
          this.set('version', '1')
        }
        if (this.get('version') !== '1') throw Error('不支持的数据库版本')
        // Unsubscribed targets must never receive queued messages.
        for (const row of this.pending(Infinity)) {
          if (sources.get(row.source)?.targets.has(row.dest)) continue
          const matches = this.db.prepare('SELECT source FROM matches WHERE id=? AND dest=?').all(row.id, row.dest)
          const replacement = matches.map((m) => sources.get(String(m.source))).find((s) => s?.targets.has(row.dest))
          if (replacement)
            this.db
              .prepare('UPDATE deliveries SET source=? WHERE id=? AND dest=?')
              .run(replacement.key, row.id, row.dest)
          else this.db.prepare('DELETE FROM deliveries WHERE id=? AND dest=?').run(row.id, row.dest)
        }
        for (const row of this.db.prepare('SELECT source,dest FROM heads').all()) {
          if (!sources.get(String(row.source))?.targets.has(String(row.dest))) {
            this.db.prepare('DELETE FROM matches WHERE source=? AND dest=?').run(row.source, row.dest)
            this.db.prepare('DELETE FROM heads WHERE source=? AND dest=?').run(row.source, row.dest)
            this.db.prepare('DELETE FROM baseline WHERE source=? AND dest=?').run(row.source, row.dest)
          }
        }
      })
    } catch (error) {
      this.db?.close()
      this.lock.close()
      throw error
    }
  }
  private transaction(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private get insert() {
    return this.db.prepare('INSERT OR IGNORE INTO deliveries(id,dest,source,body,due) VALUES(?,?,?,?,?)')
  }
  get(key: string) {
    return this.db.prepare('SELECT v FROM meta WHERE k=?').get(key)?.v as string | undefined
  }
  set(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key, value)
  }
  getHead(source: string, dest: string): string[] | undefined {
    const row = this.db.prepare('SELECT ids FROM heads WHERE source=? AND dest=?').get(source, dest)
    if (row) return JSON.parse(String(row.ids))
  }
  watermark(source: string, dest: string) {
    return Number(
      this.db.prepare('SELECT watermark FROM heads WHERE source=? AND dest=?').get(source, dest)?.watermark ?? 0
    )
  }
  private setHead(source: string, dest: string, ids: string[], watermark: number) {
    this.db.prepare('INSERT OR REPLACE INTO heads VALUES(?,?,?,?)').run(source, dest, JSON.stringify(ids), watermark)
  }
  record(s: Source, posts: Post[], first: Post[], existing: boolean) {
    this.transaction(() => {
      const insert = this.insert
      const match = this.db.prepare(
        'INSERT OR IGNORE INTO matches SELECT id,dest,? FROM deliveries WHERE id=? AND dest=? AND body IS NOT NULL'
      )
      for (const dest of s.targets.keys()) {
        const initialized = this.getHead(s.key, dest) !== undefined
        if (!first.length && initialized) continue
        if (!initialized && !existing) {
          const skip = this.db.prepare('INSERT OR IGNORE INTO baseline VALUES(?,?,?)')
          for (const post of first) skip.run(s.key, dest, post.id)
        }
        const excluded = new Set(
          this.db
            .prepare('SELECT id FROM baseline WHERE source=? AND dest=?')
            .all(s.key, dest)
            .map((row) => row.id)
        )
        const watermark = this.watermark(s.key, dest)
        // Keep newly listed posts even when the feed is out of timestamp order.
        // Only the overlapping tail of a catch-up page predates our checkpoint.
        const visible = new Set(first.map((p) => p.id))
        const candidates = initialized
          ? posts.filter((p) => visible.has(p.id) || !p.createdAt || p.createdAt >= watermark)
          : first
        for (const post of candidates.toSorted((a, b) => a.createdAt - b.createdAt)) {
          if (excluded.has(post.id)) continue
          insert.run(post.id, dest, s.key, JSON.stringify(post), Date.now())
          match.run(s.key, post.id, dest)
        }
        this.setHead(
          s.key,
          dest,
          first.toSorted((a, b) => b.createdAt - a.createdAt).map((p) => p.id),
          Math.max(watermark, ...first.map((p) => p.createdAt))
        )
      }
    })
  }
  pending(now: number) {
    return this.db
      .prepare(
        'SELECT id,dest,source,body,attempts FROM deliveries WHERE body IS NOT NULL AND due<=? ORDER BY due,rowid'
      )
      .all(now) as Job[]
  }
  success(job: Job) {
    this.transaction(() => {
      this.db.prepare('UPDATE deliveries SET body=NULL,error=NULL WHERE id=? AND dest=?').run(job.id, job.dest)
      this.db.prepare('DELETE FROM matches WHERE id=? AND dest=?').run(job.id, job.dest)
    })
  }
  failure(job: Job, error: unknown) {
    const delay = Math.min(3600000, 60000 * 2 ** Math.min(job.attempts, 6))
    this.db
      .prepare('UPDATE deliveries SET attempts=attempts+1,due=?,error=? WHERE id=? AND dest=?')
      .run(Date.now() + delay, String(error).slice(0, 300), job.id, job.dest)
  }
  close() {
    this.db.close()
    this.lock.close()
  }
}
