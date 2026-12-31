import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PrunerStore } from '../lib/store.js'
import { normalizeModelTopics, fallbackDigest } from '../lib/topics.js'
import { makeService, makeLlm, GOOD_TOPICS } from './helpers.mjs'

test('initial state lists every human and assistant segment with stable node keys', async () => {
  const env = await makeService()
  try {
    const state = await env.service.getState('session-1')
    assert.equal(state.messages.length, 8)
    assert.equal(state.stats.inContext, 8)
    assert.equal(state.stats.collapsed, 0)
    assert.equal(state.stats.hidden, 0)
    assert.equal(state.messages[0].nodeKeys[0], '13:input-messageu1')
    assert.deepEqual(state.messages[1].nodeKeys, ['14:assistant-step1:1', '9:turn-tail1'])
    assert.equal(state.messages[0].preview.includes('npm 账号'), true)
    assert.equal(Object.hasOwn(state.messages[0], 'text'), false)
  } finally { await env.cleanup() }
})

test('collapse is visual-only and reversible; the message stays in derived model history', async () => {
  const env = await makeService()
  try {
    let state = await env.service.messageAction('session-1', 'a1', 'collapse')
    assert.equal(state.messages.find((m) => m.id === 'a1').display, 'collapsed')
    assert.equal(state.messages.find((m) => m.id === 'a1').contextExcluded, false)
    assert.equal(env.session.appendCalls, 0, 'collapse must not change the log')
    assert.ok(env.session.deriveMessages().some((m) => m.content.some((b) => b.text?.includes('Windows Hello'))))
    state = await env.service.messageAction('session-1', 'a1', 'expand')
    assert.equal(state.messages.find((m) => m.id === 'a1').display, 'visible')
  } finally { await env.cleanup() }
})

test('hide replaces the surface node with an empty pruner system tombstone and keeps the raw log', async () => {
  const env = await makeService()
  try {
    const before = env.session.snapshotEvents()
    const state = await env.service.messageAction('session-1', 'a1', 'hide')
    const message = state.messages.find((m) => m.id === 'a1')
    assert.equal(message.display, 'hidden')
    assert.equal(message.prunedByUs, true)
    assert.equal(message.contextExcluded, true)
    assert.equal(state.stats.hidden, 1)
    assert.equal(state.stats.inContext, 7)
    const after = env.session.snapshotEvents()
    assert.equal(after.length, before.length + 1)
    assert.deepEqual(after.slice(0, before.length), before, 'the original log entries are untouched')
    const tombstone = after.at(-1)
    const originalAssistantSeq = before.find((event) => event.type === 'assistant/message'
      && event.data.message.id === 'a1').seq
    assert.equal(tombstone.type, 'system/message')
    assert.equal(tombstone.surfaceOp.op, 'replace')
    assert.deepEqual(tombstone.sourceEventSeqs, [originalAssistantSeq])
    assert.deepEqual(tombstone.data.message.content, [])
    assert.deepEqual(tombstone.data.message.source.sections, [])
    assert.equal(tombstone.data.message.source.prunedBy, 'less-context-buttons')
    assert.equal(tombstone.data.message.source.prunedMessageId, 'a1')
    assert.equal(env.session.surface.nodes.includes(originalAssistantSeq), false)
    assert.equal(env.session.deriveMessages().some((m) => m.content.some((b) => b.text?.includes('Windows Hello'))), false)
    assert.equal(env.session.deriveMessages().length, 7, 'an empty system node derives no model message')
  } finally { await env.cleanup() }
})

test('hide is durable from the session log alone and survives a fresh service with empty plugin state', async () => {
  const env = await makeService()
  try {
    await env.service.messageAction('session-1', 'a2', 'hide')
    const fresh = new PrunerStore({ file: `${env.directory}/missing-state.json` })
    const { ConversationPrunerService } = await import('../lib/service.js')
    const service = new ConversationPrunerService({
      sessions: env.sessions,
      sessionQuery: { observeSession: async (id) => ({ events: env.sessions.get(id).snapshotEvents(), header: env.sessions.get(id).header, [Symbol.dispose]() {} }) },
      store: fresh,
      now: () => 1_800_000_000_000,
    })
    await service.init()
    const state = await service.getState('session-1')
    const message = state.messages.find((m) => m.id === 'a2')
    assert.equal(message.display, 'hidden')
    assert.equal(message.prunedByUs, true)
    assert.equal(message.contextExcluded, true)
  } finally { await env.cleanup() }
})

test('show after hiding restores transcript visibility but never re-enters model context', async () => {
  const env = await makeService()
  try {
    await env.service.messageAction('session-1', 'u2', 'hide')
    const state = await env.service.messageAction('session-1', 'u2', 'show')
    const message = state.messages.find((m) => m.id === 'u2')
    assert.equal(message.display, 'visible')
    assert.equal(message.revealed, true)
    assert.equal(message.contextExcluded, true)
    assert.equal(message.prunedByUs, true)
    assert.equal(env.session.deriveMessages().some((m) => m.content.some((b) => b.text?.includes('强制只走 IPv4'))), false)
  } finally { await env.cleanup() }
})

test('collapsing a restored message only collapses it and leaves its archived context state truthful', async () => {
  const env = await makeService()
  try {
    await env.service.messageAction('session-1', 'a2', 'hide')
    await env.service.messageAction('session-1', 'a2', 'show')
    let state = await env.service.messageAction('session-1', 'a2', 'collapse')
    let message = state.messages.find((m) => m.id === 'a2')
    assert.equal(message.display, 'collapsed')
    assert.equal(message.revealed, true)
    assert.equal(message.contextExcluded, true)
    state = await env.service.messageAction('session-1', 'a2', 'expand')
    message = state.messages.find((m) => m.id === 'a2')
    assert.equal(message.display, 'visible')
    assert.equal(message.revealed, true)
    assert.equal(message.contextExcluded, true)
  } finally { await env.cleanup() }
})

test('hide accepts only live sessions and reports a recoverable error', async () => {
  const env = await makeService()
  try {
    env.sessions.delete('session-1')
    await assert.rejects(
      () => env.service.messageAction('session-1', 'a1', 'hide'),
      (error) => error.code === 'SESSION_NOT_LIVE' && error.status === 409,
    )
  } finally { await env.cleanup() }
})

test('topic generation, main selection, restructuring, and bulk actions work together', async () => {
  const env = await makeService({ response: GOOD_TOPICS })
  try {
    const generated = await env.service.generateTopics('session-1', { force: true })
    assert.equal(generated.warning, null)
    let state = generated.state
    assert.equal(state.digest.method, 'llm')
    assert.equal(state.topics.length, 3)
    assert.deepEqual(state.topics.map((t) => t.title), ['npm Passkey 与 2FA', 'DNS 只在 IPv4 解析', 'npm 发布与检查清单'])
    assert.equal(state.mainTopicId, 't1')
    assert.equal(state.topics[0].isMain, true)
    assert.equal(state.stats.classified, 8)
    const assigned = state.messages.map((m) => m.topicId)
    assert.equal(new Set(assigned).size, 3)
    assert.ok(assigned.every((id) => ['t1', 't2', 't3'].includes(id)))

    state = await env.service.setMainTopic('session-1', 't3')
    assert.equal(state.mainTopicId, 't3')
    assert.equal(state.topics.find((t) => t.id === 't3').isMain, true)

    // Move two DNS messages into the release checklist topic.
    state = await env.service.assignMessages('session-1', ['u2', 'a2'], 't3')
    assert.equal(state.topics.find((t) => t.id === 't2').count, 0)
    assert.equal(state.topics.find((t) => t.id === 't3').count, 6)
    assert.ok(state.messages.filter((m) => ['u2', 'a2'].includes(m.id)).every((m) => m.topicId === 't3'))

    state = await env.service.createTopic('session-1', '发布前风险')
    const created = state.topics.find((t) => t.title === '发布前风险')
    assert.ok(created)
    state = await env.service.renameTopic('session-1', created.id, '发布风险复核')
    assert.equal(state.topics.find((t) => t.id === created.id).title, '发布风险复核')
    state = await env.service.deleteTopic('session-1', 't2')
    assert.deepEqual(state.topics.map((t) => t.id).sort(), ['t1', 't3', 't4'].sort())

    // Collapse the whole release topic: all six show as collapsed, all stay in context.
    state = await env.service.topicAction('session-1', 't3', 'collapse')
    assert.equal(state.topics.find((t) => t.id === 't3').count, 6)
    assert.equal(state.stats.collapsed, 6)
    assert.ok(state.messages.filter((m) => m.topicId === 't3').every((m) => m.display === 'collapsed' && !m.contextExcluded))
    assert.equal(env.session.appendCalls, 0)
    state = await env.service.topicAction('session-1', 't3', 'expand')
    assert.equal(state.stats.collapsed, 0)

    // Hide the whole topic in one batch append.
    const callsBefore = env.session.appendCalls
    state = await env.service.topicAction('session-1', 't3', 'hide')
    assert.equal(env.session.appendCalls, callsBefore + 1)
    assert.equal(state.topics.find((t) => t.id === 't3').hiddenCount, 6)
    assert.equal(state.stats.hidden, 6)
    const derivedText = env.session.deriveMessages().flatMap((m) => m.content.map((b) => b.text || '')).join('\n')
    assert.equal(derivedText.includes('Windows Hello'), true, 'the main/other topic stays in context')
    assert.equal(derivedText.includes('package.json'), false)
    assert.equal(derivedText.includes('AAAA'), false)

    // "Show" the topic restores rows but not context.
    state = await env.service.topicAction('session-1', 't3', 'show')
    assert.equal(state.stats.hidden, 0)
    assert.equal(state.stats.collapsed, 0)
    assert.ok(state.messages.filter((m) => m.topicId === 't3').every((m) => m.display === 'visible' && m.contextExcluded && m.revealed))
  } finally { await env.cleanup() }
})

test('topic generation falls back to deterministic local segmentation when the model fails', async () => {
  const env = await makeService({ response: 'THROW:upstream unavailable' })
  try {
    const result = await env.service.generateTopics('session-1', { force: true })
    assert.equal(result.state.digest.method, 'local')
    assert.ok(result.warning.includes('本地分段'))
    assert.ok(result.state.topics.length >= 2)
    const ids = result.state.topics.flatMap((t) => t.messageIds)
    assert.equal(ids.length, 8)
    assert.equal(new Set(ids).size, 8)
    assert.equal(result.state.topics[0].isMain, true)
  } finally { await env.cleanup() }
})

test('a failed regeneration keeps an existing hand-curated topic set intact', async () => {
  const env = await makeService({ response: GOOD_TOPICS })
  try {
    let state = (await env.service.generateTopics('session-1', { force: true })).state
    state = await env.service.setMainTopic('session-1', 't2')
    state = await env.service.renameTopic('session-1', 't2', '我的手动主轴')
    state = await env.service.assignMessages('session-1', ['a1'], 't2')
    const before = state.topics
    env.state.llm = makeLlm('THROW:upstream unavailable')
    const result = await env.service.generateTopics('session-1', { force: true })
    assert.ok(result.warning.includes('保留原有主题'))
    assert.deepEqual(result.state.topics, before)
    assert.equal(result.state.digest.method, 'llm')
    assert.equal(result.state.mainTopicId, 't2')
    assert.equal(result.state.messages.find((m) => m.id === 'a1').topicId, 't2')
  } finally { await env.cleanup() }
})

test('normalizer repairs invalid, duplicate, and missing model assignments', () => {
  const messages = Array.from({ length: 4 }, (_, i) => ({ id: `x${i + 1}`, seq: i, text: `msg ${i + 1}`, role: i % 2 === 0 ? 'user' : 'assistant' }))
  const text = JSON.stringify({ topics: [
    { title: 'A', summary: 'a', messageIds: ['m1', 'm1', 'bogus'] },
    { title: 'A', summary: 'b', messageIds: ['m2'] },
  ] })
  const digest = normalizeModelTopics(text, messages, { now: 5, model: 'mock/mock' })
  assert.equal(digest.topics.length, 2)
  assert.notEqual(digest.topics[0].title, digest.topics[1].title)
  const ids = digest.topics.flatMap((t) => t.messageIds).sort()
  assert.deepEqual(ids, ['x1', 'x2', 'x3', 'x4'])
})

test('topic and message state survive a store reload', async () => {
  const env = await makeService({ response: GOOD_TOPICS })
  try {
    await env.service.generateTopics('session-1', { force: true })
    await env.service.messageAction('session-1', 'a1', 'collapse')
    await env.service.setMainTopic('session-1', 't2')
    const reloaded = new PrunerStore({ file: env.store.file })
    await reloaded.load()
    const saved = reloaded.session('session-1')
    assert.deepEqual(saved.collapsed, ['a1'])
    assert.equal(saved.topics.mainTopicId, 't2')
    assert.equal(saved.topics.topics.length, 3)
    const raw = JSON.parse(await readFile(env.store.file, 'utf8'))
    assert.equal(raw.version, 1)
    assert.equal(raw.sessions['session-1'].revealed.length, 0)
  } finally { await env.cleanup() }
})
