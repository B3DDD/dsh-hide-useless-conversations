import {
  buildPruneInput,
  clip,
  collectPrunedMarkers,
  contextAtSeq,
  extractTranscript,
  foldSurfaceNodes,
  oneLine,
} from './transcript.js'
import { fallbackDigest, generateWithModel } from './topics.js'

const GENERATE_TIMEOUT_MS = 45_000

export class PrunerError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'PrunerError'
    this.code = code
    this.status = status
  }
}

function requireSessionId(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 240) {
    throw new PrunerError('INVALID_SESSION', 'sessionId 必须是非空字符串')
  }
  return value
}

function requireMessageId(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 500) {
    throw new PrunerError('INVALID_MESSAGE', 'messageId 必须是非空字符串')
  }
  return value
}

function disposeObservation(observation) {
  if (!observation) return
  try {
    if (typeof observation[Symbol.dispose] === 'function') observation[Symbol.dispose]()
    else if (typeof observation.dispose === 'function') observation.dispose()
  } catch { /* lease cleanup is best effort */ }
}

function addUnique(list, value) {
  if (!list.includes(value)) list.push(value)
}

function removeValue(list, value) {
  const index = list.indexOf(value)
  if (index >= 0) list.splice(index, 1)
}

export class ConversationPrunerService {
  constructor(options) {
    this.sessions = options.sessions
    this.sessionQuery = options.sessionQuery
    this.store = options.store
    this.getLlm = options.getLlm || (() => undefined)
    this.getDefaultModel = options.getDefaultModel || (() => undefined)
    this.now = options.now || (() => Date.now())
    this.generating = new Map()
  }

  async init() {
    await this.store.load()
  }

  async #readSnapshot(sessionId) {
    try {
      const observation = await this.sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
      try {
        return {
          events: [...observation.events],
          header: observation.header,
        }
      } finally {
        disposeObservation(observation)
      }
    } catch (error) {
      const live = this.sessions.get(sessionId)
      if (live) return { events: [...live.snapshotEvents()], header: live.header }
      throw error
    }
  }

  #liveSession(sessionId) {
    const live = this.sessions.get(sessionId)
    if (!live) throw new PrunerError('SESSION_NOT_LIVE', '这段对话尚未在当前 DSH 中载入，请先打开它再修剪。', 409)
    return live
  }

  async #loadedSessionState(sessionId) {
    await this.store.load()
    return this.store.session(sessionId)
  }

  async getState(rawSessionId) {
    const sessionId = requireSessionId(rawSessionId)
    await this.store.load()
    let snapshot
    try {
      snapshot = await this.#readSnapshot(sessionId)
    } catch {
      throw new PrunerError('SESSION_NOT_FOUND', '找不到这段对话，可能已被移除。', 404)
    }
    const { events } = snapshot
    const surfaceNodes = foldSurfaceNodes(events)
    const surfaceSet = new Set(surfaceNodes)
    const transcript = extractTranscript(events)
    const pruned = collectPrunedMarkers(events)
    const saved = this.store.session(sessionId)
    const collapsedSet = new Set(saved.collapsed)
    const revealedSet = new Set(saved.revealed)
    const uiHiddenSet = new Set(saved.uiHidden)
    const topicState = saved.topics
    const lookup = new Map()
    if (topicState) {
      for (const topic of topicState.topics) {
        for (const messageId of topic.messageIds) if (!lookup.has(messageId)) lookup.set(messageId, topic.id)
      }
    }

    const messages = transcript.map((message) => {
      const tombstone = pruned.get(message.id)
      const prunedByUs = tombstone !== undefined
      const contextExcluded = !surfaceSet.has(message.seq)
      const collapsed = collapsedSet.has(message.id)
      const revealed = revealedSet.has(message.id)
      const uiHidden = prunedByUs ? !revealed : uiHiddenSet.has(message.id)
      const display = uiHidden ? 'hidden' : collapsed ? 'collapsed' : 'visible'
      return {
        id: message.id,
        seq: message.seq,
        role: message.role,
        time: message.time,
        turn: message.turn,
        step: message.step,
        preview: clip(oneLine(message.text), 220),
        nodeKeys: message.nodeKeys,
        finalAssistant: message.finalAssistant,
        collapsed,
        uiHidden,
        revealed,
        prunedByUs,
        contextExcluded,
        display,
        topicId: lookup.get(message.id) || null,
      }
    })
    const byId = new Map(messages.map((message) => [message.id, message]))
    const topics = topicState
      ? topicState.topics.map((topic) => {
        const members = topic.messageIds.map((id) => byId.get(id)).filter(Boolean)
        const hiddenCount = members.filter((item) => item.display === 'hidden').length
        const collapsedCount = members.filter((item) => item.display === 'collapsed').length
        const inContextCount = members.filter((item) => !item.contextExcluded).length
        const state = members.length === 0
          ? 'empty'
          : hiddenCount === members.length
            ? 'hidden'
            : hiddenCount > 0 || collapsedCount > 0
              ? 'mixed'
              : 'visible'
        return {
          id: topic.id,
          title: topic.title,
          summary: topic.summary,
          messageIds: [...topic.messageIds],
          count: members.length,
          hiddenCount,
          collapsedCount,
          inContextCount,
          isMain: topic.id === topicState.mainTopicId,
          state,
        }
      })
      : []
    const latestSeq = events.at(-1)?.seq ?? -1
    return {
      sessionId,
      live: Boolean(this.sessions.get(sessionId)),
      latestSeq,
      generating: this.generating.has(sessionId),
      stats: {
        messages: messages.length,
        inContext: messages.filter((message) => !message.contextExcluded).length,
        collapsed: messages.filter((message) => message.display === 'collapsed').length,
        hidden: messages.filter((message) => message.display === 'hidden').length,
        excluded: messages.filter((message) => message.contextExcluded).length,
        topics: topics.length,
        classified: messages.filter((message) => message.topicId !== null).length,
      },
      messages,
      topics,
      mainTopicId: topicState?.mainTopicId ?? null,
      digest: topicState
        ? {
          generatedAt: topicState.generatedAt,
          generatedThroughSeq: topicState.generatedThroughSeq,
          method: topicState.method,
          model: topicState.model,
          edited: topicState.edited,
          stale: latestSeq > topicState.generatedThroughSeq,
        }
        : null,
      loadError: this.store.loadError,
    }
  }

  async #mutate(sessionId, mutator) {
    return this.store.updateSession(sessionId, (session) => {
      const next = mutator(session)
      next.collapsed = [...new Set(next.collapsed)]
      next.revealed = [...new Set(next.revealed)]
      next.uiHidden = [...new Set(next.uiHidden)]
      return next
    })
  }

  async #transcriptFor(sessionId) {
    const snapshot = await this.#readSnapshot(sessionId)
    return { snapshot, transcript: extractTranscript(snapshot.events) }
  }

  async #requireMessage(sessionId, rawMessageId) {
    const messageId = requireMessageId(rawMessageId)
    const { snapshot, transcript } = await this.#transcriptFor(sessionId)
    const message = transcript.find((item) => item.id === messageId)
    if (!message) throw new PrunerError('MESSAGE_NOT_FOUND', '找不到这条可管理的对话消息。', 404)
    return { message, snapshot, transcript }
  }

  async messageAction(rawSessionId, rawMessageId, action) {
    const sessionId = requireSessionId(rawSessionId)
    await this.store.load()
    if (action === 'collapse' || action === 'expand') {
      await this.#requireMessage(sessionId, rawMessageId)
      const messageId = requireMessageId(rawMessageId)
      await this.#mutate(sessionId, (session) => {
        if (action === 'collapse') {
          addUnique(session.collapsed, messageId)
        } else {
          removeValue(session.collapsed, messageId)
        }
        return session
      })
      return this.getState(sessionId)
    }
    if (action === 'hide') {
      this.#liveSession(sessionId)
      const { message, snapshot } = await this.#requireMessage(sessionId, rawMessageId)
      await this.#hideMessages(sessionId, [message.id], snapshot, [message])
      return this.getState(sessionId)
    }
    if (action === 'show') {
      const { message } = await this.#requireMessage(sessionId, rawMessageId)
      const snapshot = await this.#readSnapshot(sessionId)
      const pruned = collectPrunedMarkers(snapshot.events)
      await this.#mutate(sessionId, (session) => {
        removeValue(session.collapsed, message.id)
        if (pruned.has(message.id)) addUnique(session.revealed, message.id)
        removeValue(session.uiHidden, message.id)
        return session
      })
      return this.getState(sessionId)
    }
    throw new PrunerError('INVALID_ACTION', '未知的消息操作。')
  }

  async #hideMessages(sessionId, messageIds, snapshot, transcriptArg) {
    const live = this.#liveSession(sessionId)
    const transcript = transcriptArg || extractTranscript(snapshot.events)
    const byId = new Map(transcript.map((message) => [message.id, message]))
    const pruned = collectPrunedMarkers(snapshot.events)
    const surfaceSet = new Set(live.surface.nodes)
    const inputs = []
    const prunedNow = new Set()
    for (const messageId of messageIds) {
      const message = byId.get(messageId)
      if (!message) continue
      if (!pruned.has(messageId) && surfaceSet.has(message.seq)) {
        const { turn, step } = contextAtSeq(snapshot.events, message.seq)
        inputs.push(buildPruneInput(messageId, message.seq, turn, step))
        prunedNow.add(messageId)
      }
    }
    if (inputs.length > 0) {
      live.append(inputs)
      await this.sessions.flush(live)
    }
    await this.#mutate(sessionId, (session) => {
      for (const messageId of messageIds) {
        if (!byId.has(messageId)) continue
        removeValue(session.collapsed, messageId)
        if (pruned.has(messageId) || prunedNow.has(messageId)) {
          removeValue(session.revealed, messageId)
          removeValue(session.uiHidden, messageId)
        } else {
          // Already excluded by an earlier regular compaction: keep that
          // context decision and simply hide the row from the transcript.
          removeValue(session.revealed, messageId)
          addUnique(session.uiHidden, messageId)
        }
      }
      return session
    })
  }

  async #topicContext(rawSessionId, rawTopicId) {
    const sessionId = requireSessionId(rawSessionId)
    await this.store.load()
    const saved = this.store.session(sessionId)
    const topicState = saved.topics
    if (!topicState) throw new PrunerError('NO_TOPICS', '还没有主题选项，请先生成主题。', 409)
    const topicId = typeof rawTopicId === 'string' ? rawTopicId : ''
    const topic = topicState.topics.find((item) => item.id === topicId)
    if (!topic) throw new PrunerError('TOPIC_NOT_FOUND', '找不到这个主题选项。', 404)
    return { sessionId, topic, saved }
  }

  async topicAction(rawSessionId, rawTopicId, action) {
    const { sessionId, topic } = await this.#topicContext(rawSessionId, rawTopicId)
    if (action === 'collapse' || action === 'expand') {
      await this.#mutate(sessionId, (session) => {
        if (!session.topics) return session
        for (const messageId of topic.messageIds) {
          if (action === 'collapse') addUnique(session.collapsed, messageId)
          else removeValue(session.collapsed, messageId)
        }
        session.topics.edited = true
        return session
      })
      return this.getState(sessionId)
    }
    if (action === 'hide') {
      const { snapshot, transcript } = await this.#transcriptFor(sessionId)
      await this.#hideMessages(sessionId, topic.messageIds, snapshot, transcript)
      return this.getState(sessionId)
    }
    if (action === 'show') {
      const snapshot = await this.#readSnapshot(sessionId)
      const pruned = collectPrunedMarkers(snapshot.events)
      await this.#mutate(sessionId, (session) => {
        for (const messageId of topic.messageIds) {
          removeValue(session.collapsed, messageId)
          if (pruned.has(messageId)) addUnique(session.revealed, messageId)
          removeValue(session.uiHidden, messageId)
        }
        if (session.topics) session.topics.edited = true
        return session
      })
      return this.getState(sessionId)
    }
    throw new PrunerError('INVALID_ACTION', '未知的主题操作。')
  }

  async generateTopics(rawSessionId, options = {}) {
    const sessionId = requireSessionId(rawSessionId)
    await this.store.load()
    const existing = this.store.session(sessionId).topics
    if (existing && options.force !== true) return { state: await this.getState(sessionId), warning: null, reused: true }
    if (this.generating.has(sessionId)) {
      await this.generating.get(sessionId).catch(() => {})
      return { state: await this.getState(sessionId), warning: null, reused: true }
    }
    const task = this.#generate(sessionId)
    this.generating.set(sessionId, task)
    try {
      const result = await task
      return { ...result, reused: false }
    } finally {
      this.generating.delete(sessionId)
    }
  }

  async #generate(sessionId) {
    const { snapshot, transcript } = await this.#transcriptFor(sessionId)
    if (transcript.length === 0) throw new PrunerError('NO_MESSAGES', '这段对话里还没有可归纳的用户或助手消息。', 409)
    const through = snapshot.events.at(-1)?.seq ?? -1
    let selection
    try { selection = this.getDefaultModel()?.currentSelection?.() } catch { selection = undefined }
    const llm = this.getLlm()
    const hadDigest = Boolean(this.store.session(sessionId).topics)
    let digest = null
    let warning = null
    if (llm && typeof llm.prepareCall === 'function' && selection && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), GENERATE_TIMEOUT_MS)
      try {
        digest = await generateWithModel({
          llm,
          selection,
          messages: transcript,
          signal: controller.signal,
          now: this.now(),
        })
      } catch (error) {
        warning = `AI 主题整理未完成（${clip(oneLine(error?.message || error), 80)}）`
      } finally {
        clearTimeout(timer)
      }
    } else {
      warning = '当前没有可用的默认 DSH 模型'
    }
    if (digest === null) {
      if (hadDigest) {
        // Never replace a working, possibly hand-curated topic set with a
        // mechanical time-chunk fallback. The old digest remains intact.
        return {
          state: await this.getState(sessionId),
          warning: `${warning}；已保留原有主题与手动归类。`,
        }
      }
      digest = fallbackDigest(transcript, { now: this.now(), generatedThroughSeq: through })
      warning = `${warning}，首次整理已改用本地分段；可稍后重试模型归纳。`
    }
    await this.#mutate(sessionId, (session) => {
      session.topics = digest
      return session
    })
    return { state: await this.getState(sessionId), warning }
  }

  async #requireTopics(rawSessionId) {
    const sessionId = requireSessionId(rawSessionId)
    await this.store.load()
    const saved = this.store.session(sessionId)
    if (!saved.topics) throw new PrunerError('NO_TOPICS', '还没有主题选项，请先生成主题。', 409)
    return { sessionId, saved }
  }

  async setMainTopic(rawSessionId, rawTopicId) {
    const { sessionId, saved } = await this.#requireTopics(rawSessionId)
    if (!saved.topics.topics.some((topic) => topic.id === rawTopicId)) {
      throw new PrunerError('TOPIC_NOT_FOUND', '找不到这个主题选项。', 404)
    }
    await this.#mutate(sessionId, (session) => {
      session.topics.mainTopicId = rawTopicId
      session.topics.edited = true
      return session
    })
    return this.getState(sessionId)
  }

  async assignMessages(rawSessionId, rawMessageIds, rawTopicId) {
    const { sessionId, saved } = await this.#requireTopics(rawSessionId)
    if (!Array.isArray(rawMessageIds) || rawMessageIds.length === 0 || rawMessageIds.length > 500) {
      throw new PrunerError('INVALID_REQUEST', 'messageIds 必须是 1–500 个消息 id 的数组。')
    }
    const ids = [...new Set(rawMessageIds.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 500))]
    if (ids.length === 0) throw new PrunerError('INVALID_REQUEST', '没有有效的消息 id。')
    const { transcript } = await this.#transcriptFor(sessionId)
    const known = new Set(transcript.map((message) => message.id))
    if (ids.some((id) => !known.has(id))) throw new PrunerError('MESSAGE_NOT_FOUND', '归类列表中包含不存在的消息。', 404)
    const topicId = rawTopicId === null || rawTopicId === undefined || rawTopicId === '' ? null : String(rawTopicId)
    if (topicId !== null && !saved.topics.topics.some((topic) => topic.id === topicId)) {
      throw new PrunerError('TOPIC_NOT_FOUND', '找不到目标主题。', 404)
    }
    await this.#mutate(sessionId, (session) => {
      for (const topic of session.topics.topics) {
        topic.messageIds = topic.messageIds.filter((id) => !ids.includes(id))
      }
      if (topicId !== null) {
        const target = session.topics.topics.find((topic) => topic.id === topicId)
        target.messageIds.push(...ids)
      }
      session.topics.edited = true
      return session
    })
    return this.getState(sessionId)
  }

  async createTopic(rawSessionId, rawTitle) {
    const { sessionId, saved } = await this.#requireTopics(rawSessionId)
    const max = saved.topics.topics.reduce((value, topic) => {
      const match = /^t(\d+)$/.exec(topic.id)
      return match ? Math.max(value, Number(match[1])) : value
    }, 0)
    let id = `t${max + 1}`
    const used = new Set(saved.topics.topics.map((topic) => topic.id))
    while (used.has(id)) id = `t${Number(id.slice(1)) + 1}`
    const title = typeof rawTitle === 'string' && rawTitle.trim() !== ''
      ? clip(rawTitle.trim(), 48)
      : `新主题 ${saved.topics.topics.length + 1}`
    await this.#mutate(sessionId, (session) => {
      session.topics.topics.push({ id, title, summary: '', messageIds: [] })
      session.topics.edited = true
      return session
    })
    return this.getState(sessionId)
  }

  async renameTopic(rawSessionId, rawTopicId, rawTitle) {
    const { sessionId, topic } = await this.#topicContext(rawSessionId, rawTopicId)
    const title = typeof rawTitle === 'string' ? clip(rawTitle.trim(), 48) : ''
    if (title === '') throw new PrunerError('INVALID_REQUEST', '主题标题不能为空。')
    await this.#mutate(sessionId, (session) => {
      const target = session.topics.topics.find((item) => item.id === topic.id)
      target.title = title
      session.topics.edited = true
      return session
    })
    return this.getState(sessionId)
  }

  async deleteTopic(rawSessionId, rawTopicId) {
    const { sessionId, topic } = await this.#topicContext(rawSessionId, rawTopicId)
    await this.#mutate(sessionId, (session) => {
      session.topics.topics = session.topics.topics.filter((item) => item.id !== topic.id)
      if (session.topics.topics.length === 0) {
        session.topics = null
      } else {
        if (!session.topics.topics.some((item) => item.id === session.topics.mainTopicId)) {
          session.topics.mainTopicId = session.topics.topics[0].id
        }
        session.topics.edited = true
      }
      return session
    })
    return this.getState(sessionId)
  }
}
