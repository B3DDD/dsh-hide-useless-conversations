import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const STATE_VERSION = 1
export const STATE_DIR = 'less-context-buttons'
export const LEGACY_STATE_DIR = 'conversation-pruner'

export function defaultStateFile(env = process.env, directory = STATE_DIR) {
  const home = env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'storages', directory, 'state.v1.json')
}

export function emptySessionState() {
  return {
    collapsed: [],
    revealed: [],
    uiHidden: [],
    topics: null,
  }
}

export function emptyState() {
  return {
    version: STATE_VERSION,
    meta: { updatedAt: 0, revision: 0 },
    sessions: {},
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringArray(value) {
  return Array.isArray(value) ? [...new Set(value.filter((item) => typeof item === 'string' && item.length > 0))] : []
}

function normalizeTopic(topic, index) {
  if (!isObject(topic)) return null
  const title = typeof topic.title === 'string' && topic.title.trim() !== ''
    ? topic.title.trim().slice(0, 48)
    : `主题 ${index + 1}`
  const summary = typeof topic.summary === 'string' ? topic.summary.trim().slice(0, 140) : ''
  const messageIds = stringArray(topic.messageIds)
  return {
    id: typeof topic.id === 'string' && topic.id !== '' ? topic.id : `t${index + 1}`,
    title,
    summary,
    messageIds,
  }
}

export function normalizeTopics(value) {
  if (!isObject(value) || !Array.isArray(value.topics) || value.topics.length === 0) return null
  const seenIds = new Set()
  const claimed = new Set()
  const topics = []
  for (const [index, raw] of value.topics.entries()) {
    const topic = normalizeTopic(raw, index)
    if (!topic) continue
    let id = topic.id
    while (seenIds.has(id)) id = `t${index + 1}-${seenIds.size + 1}`
    seenIds.add(id)
    // One segment belongs to one topic. Duplicate claims keep the first one.
    topic.id = id
    topic.messageIds = topic.messageIds.filter((messageId) => {
      if (claimed.has(messageId)) return false
      claimed.add(messageId)
      return true
    })
    topics.push(topic)
  }
  if (topics.length === 0) return null
  const ids = new Set(topics.map((topic) => topic.id))
  return {
    generatedAt: Number.isFinite(Number(value.generatedAt)) ? Number(value.generatedAt) : 0,
    generatedThroughSeq: Number.isFinite(Number(value.generatedThroughSeq)) ? Number(value.generatedThroughSeq) : -1,
    method: value.method === 'llm' ? 'llm' : 'local',
    model: typeof value.model === 'string' ? value.model : '',
    edited: value.edited === true,
    mainTopicId: ids.has(value.mainTopicId) ? value.mainTopicId : topics[0].id,
    topics,
  }
}

export function normalizeLoadedState(raw) {
  if (!isObject(raw) || raw.version !== STATE_VERSION) {
    return emptyState()
  }
  const state = emptyState()
  state.meta = {
    updatedAt: Number.isFinite(Number(raw.meta?.updatedAt)) ? Number(raw.meta.updatedAt) : 0,
    revision: Number.isFinite(Number(raw.meta?.revision)) ? Math.max(0, Math.trunc(Number(raw.meta.revision))) : 0,
  }
  if (isObject(raw.sessions)) {
    for (const [sessionId, rawSession] of Object.entries(raw.sessions)) {
      if (!isObject(rawSession)) continue
      state.sessions[sessionId] = {
        collapsed: stringArray(rawSession.collapsed),
        revealed: stringArray(rawSession.revealed),
        uiHidden: stringArray(rawSession.uiHidden),
        topics: normalizeTopics(rawSession.topics),
      }
    }
  }
  return state
}

export class PrunerStore {
  constructor(options = {}) {
    this.file = options.file || defaultStateFile(options.env)
    this.legacyFile = options.file
      ? null
      : options.legacyFile || defaultStateFile(options.env, LEGACY_STATE_DIR)
    this.now = options.now || (() => Date.now())
    this.state = emptyState()
    this.loaded = false
    this.loadError = null
    this._queue = Promise.resolve()
  }

  async load() {
    if (this.loaded) return this.state
    try {
      const text = await readFile(this.file, 'utf8')
      this.state = normalizeLoadedState(JSON.parse(text))
    } catch (error) {
      if (error?.code === 'ENOENT' && this.legacyFile) {
        try {
          const text = await readFile(this.legacyFile, 'utf8')
          this.state = normalizeLoadedState(JSON.parse(text))
          try {
            await this.#save(this.state)
          } catch {
            // Keep the loaded state in memory even when the new file cannot be written yet.
          }
        } catch (legacyError) {
          if (legacyError?.code !== 'ENOENT') this.loadError = String(legacyError?.message || legacyError)
          this.state = emptyState()
        }
      } else {
        if (error?.code !== 'ENOENT') this.loadError = String(error?.message || error)
        this.state = emptyState()
      }
    }
    this.loaded = true
    return this.state
  }

  async #save(state) {
    const temp = `${this.file}.${process.pid}.${this.now()}.tmp`
    try {
      await mkdir(path.dirname(this.file), { recursive: true })
      await writeFile(temp, JSON.stringify(state, null, 2), 'utf8')
      try {
        await rename(temp, this.file)
      } catch {
        try { await unlink(this.file) } catch { /* absent is fine */ }
        await rename(temp, this.file)
      }
      this.loadError = null
    } catch (error) {
      this.loadError = String(error?.message || error)
      try { await unlink(temp) } catch { /* best effort */ }
      throw error
    }
  }

  /**
   * Serialize clone → mutate → persist. Returns the mutator's result only after
   * both the file and the in-memory authoritative state are updated.
   */
  mutate(mutator) {
    const run = async () => {
      if (!this.loaded) await this.load()
      const draft = structuredClone(this.state)
      const result = await mutator(draft)
      draft.meta.updatedAt = this.now()
      draft.meta.revision = Number(this.state.meta.revision || 0) + 1
      await this.#save(draft)
      this.state = draft
      return result
    }
    const next = this._queue.then(run, run)
    this._queue = next.then(() => undefined, () => undefined)
    return next
  }

  session(sessionId) {
    return this.state.sessions[sessionId] || emptySessionState()
  }

  async updateSession(sessionId, mutator) {
    return this.mutate((draft) => {
      const current = draft.sessions[sessionId] || emptySessionState()
      const next = mutator(structuredClone(current))
      draft.sessions[sessionId] = next
      return next
    })
  }
}
