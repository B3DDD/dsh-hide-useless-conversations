import { clip, oneLine } from './transcript.js'

const MAX_MODEL_MESSAGES = 450
const MAX_PROMPT_TEXT = 230
const MAX_TOPICS = 6

const SYSTEM_PROMPT = [
  '你是一个对话整理助手。用户要把一段长对话里的无用内容从后续上下文里拿出来：选一个主题作为主线，其余主题作为可收起的分支。',
  '请阅读按时间顺序给出的对话段落，把它们归纳成 2–6 个彼此区分明显的主题选项。',
  '要求：',
  '1. 每个段落只归入一个主题，不要遗漏，不要重复；只能使用给出的 m 编号。',
  '2. 每个主题的标题不超过 14 个汉字，准确概括讨论对象；概要不超过 42 个汉字，说明这段分支解决了什么或留下了什么结论。',
  '3. 主题按时间顺序排列。零散寒暄、无法归类的少量段落可放入“其他补充”。',
  '4. 只输出一个 JSON 对象，不要 Markdown 代码块、解释或前后缀。格式：',
  '{"topics":[{"title":"主题标题","summary":"主题概要","messageIds":["m1","m2"]}]}',
].join('\n')

function makeIdFactory() {
  let next = 1
  const used = new Set()
  return () => {
    let candidate = `t${next++}`
    while (used.has(candidate)) candidate = `t${next++}`
    used.add(candidate)
    return candidate
  }
}

function uniqueTitle(title, used) {
  let candidate = title || '未命名主题'
  let suffix = 2
  while (used.has(candidate)) candidate = `${title} ${suffix++}`
  used.add(candidate)
  return candidate
}

function splitBalanced(messages, count) {
  const chunks = []
  let start = 0
  for (let index = 0; index < count; index += 1) {
    const remaining = count - index
    const size = Math.ceil((messages.length - start) / remaining)
    chunks.push(messages.slice(start, start + size))
    start += size
  }
  return chunks
}

export function fallbackDigest(messages, options = {}) {
  const now = options.now ?? Date.now()
  const through = options.generatedThroughSeq ?? (messages.at(-1)?.seq ?? -1)
  if (messages.length === 0) {
    return {
      generatedAt: now,
      generatedThroughSeq: through,
      method: 'local',
      model: '',
      edited: false,
      mainTopicId: 't1',
      topics: [{ id: 't1', title: '全部对话', summary: '还没有可归类的段落', messageIds: [] }],
    }
  }
  const count = messages.length <= 2
    ? 1
    : Math.min(MAX_TOPICS, Math.max(2, Math.ceil(messages.length / 5)))
  const chunks = splitBalanced(messages, count)
  const topics = chunks.map((chunk, index) => {
    const first = chunk[0]
    const last = chunk[chunk.length - 1]
    const anchor = chunk.find((item) => item.role === 'user') || first
    const title = `主题 ${index + 1} · ${clip(oneLine(anchor.text), 14)}`
    const summary = `${chunk.length} 个段落：从“${clip(oneLine(first.text), 20)}”到“${clip(oneLine(last.text), 20)}”。`
    return {
      id: `t${index + 1}`,
      title,
      summary,
      messageIds: chunk.map((item) => item.id),
    }
  })
  return {
    generatedAt: now,
    generatedThroughSeq: through,
    method: 'local',
    model: '',
    edited: false,
    mainTopicId: 't1',
    topics,
  }
}

export function buildModelInput(messages) {
  const included = messages.slice(0, MAX_MODEL_MESSAGES)
  const aliasToId = new Map()
  const lines = []
  included.forEach((message, index) => {
    const alias = `m${index + 1}`
    aliasToId.set(alias, message.id)
    aliasToId.set(message.id, message.id)
    const who = message.role === 'user' ? '用户' : '助手'
    lines.push(`[${alias}] ${who}：${clip(oneLine(message.text), MAX_PROMPT_TEXT)}`)
  })
  const prompt = [
    `对话段落总数：${messages.length}。下面是需要归类的 ${included.length} 个段落：`,
    ...lines,
  ].join('\n')
  return {
    prompt,
    aliasToId,
    included,
    omitted: messages.slice(included.length),
  }
}

function parseJsonObject(text) {
  const source = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(source)
  } catch {
    const first = source.indexOf('{')
    const last = source.lastIndexOf('}')
    if (first >= 0 && last > first) {
      try { return JSON.parse(source.slice(first, last + 1)) } catch { /* fall through */ }
    }
  }
  throw new Error('模型没有返回可解析的主题 JSON')
}

function coerceRawMessageId(value, input) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return input.aliasToId.get(trimmed) || null
}

export function normalizeModelTopics(text, messages, options = {}) {
  const input = buildModelInput(messages)
  const parsed = parseJsonObject(text)
  const rawTopics = Array.isArray(parsed?.topics) ? parsed.topics : []
  const validIds = new Set(input.included.map((item) => item.id))
  const claimed = new Set()
  const rawNormalized = []
  for (const raw of rawTopics) {
    if (!raw || typeof raw !== 'object') continue
    const ids = []
    if (Array.isArray(raw.messageIds)) {
      for (const candidate of raw.messageIds) {
        const id = coerceRawMessageId(candidate, input)
        if (!id || !validIds.has(id) || claimed.has(id)) continue
        claimed.add(id)
        ids.push(id)
      }
    }
    if (ids.length === 0) continue
    rawNormalized.push({
      title: clip(oneLine(raw.title) || `主题 ${rawNormalized.length + 1}`, 30),
      summary: clip(oneLine(raw.summary), 90),
      messageIds: ids,
    })
  }
  if (rawNormalized.length === 0) throw new Error('模型没有给出有效的主题归类')

  // Fold excess topics into the last accepted one to keep the option panel calm.
  while (rawNormalized.length > MAX_TOPICS) {
    const extra = rawNormalized.pop()
    rawNormalized[rawNormalized.length - 1].messageIds.push(...extra.messageIds)
  }
  // Every included message must be present in exactly one topic.
  const missingIncluded = input.included.map((item) => item.id).filter((id) => !claimed.has(id))
  if (missingIncluded.length > 0) {
    rawNormalized[rawNormalized.length - 1].messageIds.push(...missingIncluded)
    for (const id of missingIncluded) claimed.add(id)
  }
  if (input.omitted.length > 0) {
    if (rawNormalized.length < MAX_TOPICS) {
      rawNormalized.push({
        title: '其他补充',
        summary: '更早或较长的其余段落',
        messageIds: input.omitted.map((item) => item.id),
      })
    } else {
      rawNormalized[rawNormalized.length - 1].messageIds.push(...input.omitted.map((item) => item.id))
    }
  }

  const newId = makeIdFactory()
  const usedTitles = new Set()
  const topics = rawNormalized.map((topic) => ({
    id: newId(),
    title: uniqueTitle(topic.title, usedTitles),
    summary: topic.summary || '由 AI 从对话历史中归纳',
    messageIds: topic.messageIds,
  }))
  return {
    generatedAt: options.now ?? Date.now(),
    generatedThroughSeq: options.generatedThroughSeq ?? (messages.at(-1)?.seq ?? -1),
    method: 'llm',
    model: options.model || '',
    edited: false,
    mainTopicId: topics[0].id,
    topics,
  }
}

/**
 * Ask the selected model for topic options. The caller owns the abort signal
 * and the timeout; a bad response throws and the service decides whether to
 * fall back to local segmentation.
 */
export async function generateWithModel({ llm, selection, messages, signal, now = Date.now() }) {
  const input = buildModelInput(messages)
  const call = await llm.prepareCall({
    provider: selection.provider,
    model: selection.model,
    maxTokens: 2200,
  }, signal, (controls, modelInfo) => {
    const effort = modelInfo?.reasoning?.efforts?.[0]?.id
    return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
  })
  const stream = call.stream({
    ...call.config,
    messages: [{ role: 'user', content: [{ type: 'text', text: input.prompt }] }],
    system: SYSTEM_PROMPT,
    signal,
  })
  let text = ''
  let finish
  let iterator
  try {
    iterator = stream?.[Symbol.asyncIterator]?.()
    if (!iterator) throw new Error('模型没有返回流式响应')
    for (;;) {
      const next = await iterator.next()
      if (next.done) break
      const chunk = next.value
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
        if (text.length > 48_000) throw new Error('模型输出超出长度限制')
      } else if (chunk?.type === 'finish') {
        finish = chunk.reason
      }
    }
  } finally {
    if (iterator && typeof iterator.return === 'function') {
      try { await iterator.return() } catch { /* stream already settled */ }
    }
  }
  if (finish?.kind === 'aborted' || finish?.kind === 'error') {
    throw new Error(signal?.aborted ? '生成主题超时或被取消' : `模型调用失败：${finish.failure?.message || finish.kind}`)
  }
  if (finish?.kind === 'tool-calls') throw new Error('模型返回了工具调用而不是主题 JSON')
  if (text.trim() === '') throw new Error('模型返回了空内容')
  return normalizeModelTopics(text, messages, {
    now,
    model: `${selection.provider}/${selection.model}`,
    generatedThroughSeq: messages.at(-1)?.seq ?? -1,
  })
}

export const __test__ = { SYSTEM_PROMPT, parseJsonObject, MAX_MODEL_MESSAGES }
