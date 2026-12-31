import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { foldSurfaceNodes } from '../lib/transcript.js'
import { ConversationPrunerService } from '../lib/service.js'
import { PrunerStore } from '../lib/store.js'

export function userEvent(id, seq, time, text) {
  return {
    type: 'user/message',
    seq,
    time,
    surfaceOp: 'append',
    data: { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } },
  }
}

export function assistantEvent(id, seq, time, turn, step, text) {
  return {
    type: 'assistant/message',
    seq,
    time,
    surfaceOp: 'append',
    data: {
      turn,
      step,
      message: {
        id,
        role: 'assistant',
        content: [{ type: 'text', text }],
        source: { kind: 'model', provider: 'mock', model: 'mock-model' },
      },
      stream: [],
    },
  }
}

export function makeConversation() {
  const events = []
  let seq = 0
  const push = (event) => {
    events.push({ ...event, seq: seq++, time: 1_700_000_000_000 + seq * 1000 })
  }
  const topics = [
    ['u1', 'a1', '帮我把 npm 账号启用 Passkey 二次验证，需要哪些步骤？', '可以在 npm 2FA 页面选择 Security key，然后用 Windows Hello 完成绑定。'],
    ['u2', 'a2', 'DNS 解析一直走到 IPv6，怎么强制只走 IPv4？', '把 AAAA 记录删掉或在客户端设置优先 IPv4，稍后我帮你改配置。'],
    ['u3', 'a3', '顺便问一下，这个项目要发布到 npm 该改哪些字段？', '确认 package.json 的 name、version、files 和 publishConfig 即可。'],
    ['u4', 'a4', '最后帮我写一段发布前的检查清单。', '检查测试、README、版本号、打包文件列表与 dist-tag，再执行 npm publish。'],
  ]
  topics.forEach(([u, a, userText, assistantText], index) => {
    const turn = index + 1
    push({ type: 'turn/start', data: { turn } })
    push({ type: 'step/start', data: { turn, step: 1 } })
    push(userEvent(u, 0, 0, userText))
    push(assistantEvent(a, 0, 0, turn, 1, assistantText))
    push({ type: 'step/end', data: { turn, step: 1 } })
    push({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  })
  return events
}

/**
 * A small session double that mirrors the two surface rules the pruner relies
 * on: replace splices the current surface, and empty system messages derive no
 * model message. Real-session verification happens again through the installed
 * plugin in the running DSH.
 */
export class MockSession {
  constructor(id, events) {
    this.id = id
    this.header = { id, version: 4, createdAt: 0, isSeeded: false }
    this._events = [...events]
    this._nodes = foldSurfaceNodes(this._events)
    this.appendCalls = 0
  }

  get seq() { return this._events.length }
  get surface() { return { nodes: [...this._nodes], replaceGeneration: 0, contentGeneration: 0, systemNodes: [] } }
  snapshotEvents() { return [...this._events] }
  eventAt(seq) { return this._events[seq] }

  append(inputs) {
    this.appendCalls += 1
    const batch = Array.isArray(inputs[0]) ? inputs : [inputs]
    const committed = []
    for (const [type, data, opts = {}] of batch) {
      const seq = this._events.length
      const event = { type, seq, time: 1_700_000_100_000 + seq * 1000, data: structuredClone(data) }
      if (opts.surfaceOp !== undefined) event.surfaceOp = structuredClone(opts.surfaceOp)
      if (opts.sourceEventSeqs !== undefined) event.sourceEventSeqs = [...opts.sourceEventSeqs]
      if (event.surfaceOp === 'append') {
        this._nodes.push(seq)
      } else if (event.surfaceOp?.op === 'replace') {
        const start = this._nodes.indexOf(event.surfaceOp.startSeq)
        const end = this._nodes.indexOf(event.surfaceOp.endSeq)
        if (start < 0 || end < start) throw new Error('invalid mock replacement range')
        const shadowed = this._nodes.slice(start, end + 1)
        if (type === 'assistant/message') throw new Error('assistant/message cannot carry sourceEventSeqs')
        for (const target of shadowed) {
          if (!event.sourceEventSeqs?.includes(target)) throw new Error('replacement must cite every shadowed node')
        }
        this._nodes.splice(start, end - start + 1, seq)
      }
      this._events.push(event)
      committed.push(event)
    }
    return committed
  }

  deriveEventMessage(event) {
    if (event.type === 'system/message') {
      return event.data.message.content.length === 0 ? null : event.data.message
    }
    if (event.type === 'user/message') return event.data
    if (event.type === 'assistant/message') {
      return event.data.message.content.length === 0 ? null : event.data.message
    }
    return null
  }

  deriveMessages() {
    return this._nodes.map((seq) => this.deriveEventMessage(this._events[seq])).filter(Boolean)
  }
}

export function makeLlm(responseText, calls = { count: 0 }) {
  return {
    prepareCall: async (config) => {
      calls.count += 1
      return {
        config: { provider: config.provider, model: config.model },
        stream: async function* () {
          const text = typeof responseText === 'function' ? responseText() : responseText
          if (typeof text === 'string' && text.startsWith('THROW:')) throw new Error(text.slice(6))
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
}

export async function makeService(options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'less-context-buttons-'))
  const session = new MockSession('session-1', makeConversation())
  const sessionMap = new Map([[session.id, session]])
  const sessions = {
    get: (id) => sessionMap.get(id),
    delete: (id) => sessionMap.delete(id),
    flush: async () => true,
  }
  const sessionQuery = {
    observeSession: async (id) => {
      const live = sessionMap.get(id)
      if (!live) throw new Error('not found')
      return {
        events: live.snapshotEvents(),
        header: live.header,
        [Symbol.dispose]() {},
      }
    },
  }
  const store = new PrunerStore({ file: path.join(directory, 'state.json'), now: () => 1_800_000_000_000 })
  const state = {
    selection: options.selection ?? { provider: 'mock', model: 'mock-model' },
    llm: options.llm === undefined ? makeLlm(options.response ?? '{"topics":[]}') : options.llm,
  }
  const service = new ConversationPrunerService({
    sessions,
    sessionQuery,
    store,
    getLlm: () => state.llm,
    getDefaultModel: () => ({ currentSelection: () => state.selection }),
    now: () => 1_800_000_000_000,
  })
  await service.init()
  return {
    service, store, session, sessions, state, directory,
    cleanup: async () => { await rm(directory, { recursive: true, force: true }) },
  }
}

export const GOOD_TOPICS = JSON.stringify({
  topics: [
    {
      title: 'npm Passkey 与 2FA',
      summary: '用 Windows Hello 给 npm 发布账号绑定安全密钥。',
      messageIds: ['m1', 'm2'],
    },
    {
      title: 'DNS 只在 IPv4 解析',
      summary: '排查并调整 IPv6 解析路径。',
      messageIds: ['m3', 'm4'],
    },
    {
      title: 'npm 发布与检查清单',
      summary: '确认 package.json 并用清单做发布前检查。',
      messageIds: ['m5', 'm6', 'm7', 'm8'],
    },
  ],
})
