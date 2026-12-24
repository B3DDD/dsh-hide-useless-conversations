import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createPrunerApi, API_PREFIX } from '../lib/http.js'
import { makeService } from './helpers.mjs'

async function invoke(handler, method, path, body) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from(payload === '' ? [] : [Buffer.from(payload)])
  req.method = method
  req.url = path
  let status = 0
  let headers = {}
  let text = ''
  const res = {
    writeHead(code, values) { status = code; headers = values },
    setHeader(name, value) { headers[name.toLowerCase()] = value },
    end(chunk) { if (chunk) text += chunk },
  }
  await handler(req, res)
  return { status, headers, text, json: text ? JSON.parse(text) : null }
}

test('HTTP API reads state and performs message actions', async () => {
  const env = await makeService()
  try {
    const handler = createPrunerApi(env.service, { logger: { error() {} } })
    const initial = await invoke(handler, 'GET', `${API_PREFIX}/state?sessionId=session-1`)
    assert.equal(initial.status, 200)
    assert.equal(initial.json.ok, true)
    assert.equal(initial.json.state.messages.length, 8)
    assert.equal(initial.headers['cache-control'], 'no-store')

    const collapsed = await invoke(handler, 'POST', `${API_PREFIX}/message`, {
      sessionId: 'session-1', messageId: 'a1', action: 'collapse',
    })
    assert.equal(collapsed.status, 200)
    assert.equal(collapsed.json.state.messages.find((m) => m.id === 'a1').display, 'collapsed')

    const expanded = await invoke(handler, 'POST', `${API_PREFIX}/message`, {
      sessionId: 'session-1', messageId: 'a1', action: 'expand',
    })
    assert.equal(expanded.json.state.messages.find((m) => m.id === 'a1').display, 'visible')
  } finally { await env.cleanup() }
})

test('HTTP API validates methods, JSON, and domain failures', async () => {
  const env = await makeService()
  try {
    const handler = createPrunerApi(env.service, { logger: { error() {} } })
    const wrongMethod = await invoke(handler, 'GET', `${API_PREFIX}/message`)
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.json.error.code, 'METHOD_NOT_ALLOWED')

    const missing = await invoke(handler, 'POST', `${API_PREFIX}/message`, {
      sessionId: 'session-1', messageId: 'not-there', action: 'collapse',
    })
    assert.equal(missing.status, 404)
    assert.equal(missing.json.ok, false)
    assert.equal(missing.json.error.code, 'MESSAGE_NOT_FOUND')

    const invalid = await invoke(handler, 'POST', `${API_PREFIX}/message`, {
      sessionId: 'session-1', messageId: 'a1', action: 'explode',
    })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.json.error.code, 'INVALID_ACTION')

    const noTopics = await invoke(handler, 'POST', `${API_PREFIX}/topic`, {
      sessionId: 'session-1', topicId: 't1', action: 'collapse',
    })
    assert.equal(noTopics.status, 409)
    assert.equal(noTopics.json.error.code, 'NO_TOPICS')

    const unknownRoute = await invoke(handler, 'GET', `${API_PREFIX}/nope`)
    assert.equal(unknownRoute.status, 404)
  } finally { await env.cleanup() }
})

test('HTTP topic routes generate, reshape, rename, and delete options', async () => {
  const env = await makeService({ response: JSON.stringify({ topics: [
    { title: 'Passkey 绑定', summary: 'npm 安全密钥', messageIds: ['m1', 'm2'] },
    { title: 'IPv4 DNS', summary: '解析路径', messageIds: ['m3', 'm4'] },
    { title: '发布检查', summary: '清单与包配置', messageIds: ['m5', 'm6', 'm7', 'm8'] },
  ] }) })
  try {
    const handler = createPrunerApi(env.service, { logger: { error() {} } })
    const generated = await invoke(handler, 'POST', `${API_PREFIX}/topics/generate`, {
      sessionId: 'session-1', force: true,
    })
    assert.equal(generated.status, 200)
    assert.equal(generated.json.state.topics.length, 3)
    assert.equal(generated.json.state.digest.method, 'llm')

    const main = await invoke(handler, 'POST', `${API_PREFIX}/topics/main`, {
      sessionId: 'session-1', topicId: 't3',
    })
    assert.equal(main.json.state.mainTopicId, 't3')

    const assigned = await invoke(handler, 'POST', `${API_PREFIX}/topics/assign`, {
      sessionId: 'session-1', messageIds: ['u2'], topicId: 't1',
    })
    assert.equal(assigned.json.state.messages.find((m) => m.id === 'u2').topicId, 't1')

    const created = await invoke(handler, 'POST', `${API_PREFIX}/topics/create`, {
      sessionId: 'session-1', title: '临时主题',
    })
    const id = created.json.state.topics.at(-1).id
    assert.equal(created.json.state.topics.at(-1).title, '临时主题')
    const renamed = await invoke(handler, 'POST', `${API_PREFIX}/topics/rename`, {
      sessionId: 'session-1', topicId: id, title: '发布风险',
    })
    assert.equal(renamed.json.state.topics.find((t) => t.id === id).title, '发布风险')
    const deleted = await invoke(handler, 'POST', `${API_PREFIX}/topics/delete`, {
      sessionId: 'session-1', topicId: id,
    })
    assert.equal(deleted.json.state.topics.some((t) => t.id === id), false)

    const topicAction = await invoke(handler, 'POST', `${API_PREFIX}/topic`, {
      sessionId: 'session-1', topicId: 't1', action: 'collapse',
    })
    assert.equal(topicAction.json.state.topics.find((t) => t.id === 't1').collapsedCount > 0, true)
  } finally { await env.cleanup() }
})
