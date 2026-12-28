import { GAMES, CATEGORIES } from './config.js'

export type Game = keyof typeof GAMES
export type VideoQuality = 'lowest' | '480P' | '720P' | '1080P' | 'highest'
type Address = { id: string; enabled?: boolean; botId?: string; channelName?: string }
type Subscription = {
  enabled?: boolean
  categories?: string[]
  targets?: Partial<Record<'groups' | 'privates' | 'channels', Address[]>>
}
export type Settings = Partial<Record<Game, Subscription[]>> & {
  intervalMinutes: number
  pushExisting: boolean
  maxPerRound: number
  withImage: boolean
  withVideo: boolean
  videoQuality: VideoQuality
  withVideoCover: boolean
  template: string
  channelCliPath: string
  instanceId: string
  botId?: string
}
export type Destination = {
  kind: 'groups' | 'privates' | 'channels'
  id: string
  botId: string
  channelName: string
  key: string
}
export type Source = {
  key: string
  game: Game
  category: string
  type: string
  label: string
  targets: Map<string, Destination>
}
export type Post = { id: string; title: string; createdAt: number; cover: string; images: string[]; link: string }
export type VideoResolution = {
  url: string
  definition: string
  label: string
  width: number
  height: number
  bitrate: number
  size: number
  format: string
  codec: string
}
export type Video = { id: string; duration: number; cover: string; resolutions: VideoResolution[] }
export type PostDetail = { html: string; videos: Video[] }
export type Log = { info: (message: string) => void; warn: (message: string) => void }

export function routes(cfg: Settings) {
  const sources = new Map<string, Source>()
  for (const game of Object.keys(GAMES) as Game[]) {
    for (const sub of cfg[game] ?? []) {
      if (sub.enabled === false) continue
      for (const category of sub.categories ?? []) {
        const cat = CATEGORIES.find((c) => c.id === category)
        if (!cat) continue
        const key = game + ':' + category
        const source: Source = sources.get(key) ?? {
          key,
          game,
          category,
          type: cat.type,
          label: cat.label,
          targets: new Map()
        }
        for (const kind of ['groups', 'privates', 'channels'] as const) {
          for (const t of sub.targets?.[kind] ?? []) {
            const id = String(t.id ?? '').trim()
            const channelName = kind === 'channels' ? String(t.channelName ?? '').trim() : ''
            if (!id || t.enabled === false || (kind === 'channels' && !channelName)) continue
            const botId = kind === 'channels' ? '' : String(t.botId || cfg.botId || '').trim()
            const dest = JSON.stringify([kind, botId, id, channelName])
            source.targets.set(dest, { kind, id, channelName, botId, key: dest })
          }
        }
        if (source.targets.size) sources.set(key, source)
      }
    }
  }
  return sources
}
