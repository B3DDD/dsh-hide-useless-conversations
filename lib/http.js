import { PrunerError } from './service.js'

export const API_PREFIX = '/less-context-buttons/api'
const MAX_BODY_BYTES = 128_000

class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': String(Buffer.byteLength(text)),
  })
  res.end(text)
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } })
}

function readJson(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > maxBytes) {
        fail(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求内容过大'))
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'INVALID_REQUEST', '请求 JSON 必须是对象'))
          return
        }
        resolve(parsed)
      } catch {
        reject(new HttpError(400, 'INVALID_REQUEST', '请求 JSON 无法解析'))
      }
    })
    req.on('error', () => fail(new HttpError(400, 'INVALID_REQUEST', '请求读取失败')))
  })
}

function methodNotAllowed(res, allowed) {
  res.setHeader('allow', allowed.join(', '))
  sendError(res, 405, 'METHOD_NOT_ALLOWED', `仅支持 ${allowed.join(', ')}`)
}

/**
 * Same-origin JSON API. Authentication is inherited from DSH's Web server;
 * this handler never opts out to anonymous access.
 */
export function createPrunerApi(service, options = {}) {
  const logger = options.logger || console
  return async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const pathname = url.pathname.replace(/\/+$/, '') || '/'
      if (!pathname.startsWith(API_PREFIX)) return sendError(res, 404, 'NOT_FOUND', '接口不存在')
      const sub = pathname.slice(API_PREFIX.length) || '/'
      const method = String(req.method || 'GET').toUpperCase()

      if (sub === '/state') {
        if (method !== 'GET') return methodNotAllowed(res, ['GET'])
        const state = await service.getState(url.searchParams.get('sessionId'))
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/message') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.messageAction(body.sessionId, body.messageId, body.action)
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/topic') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.topicAction(body.sessionId, body.topicId, body.action)
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/topics/generate') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const result = await service.generateTopics(body.sessionId, { force: body.force === true })
        return sendJson(res, 200, { ok: true, state: result.state, warning: result.warning ?? null, reused: result.reused === true })
      }

      if (sub === '/topics/main') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.setMainTopic(body.sessionId, body.topicId)
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/topics/assign') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.assignMessages(body.sessionId, body.messageIds, body.topicId)
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/topics/create') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.createTopic(body.sessionId, body.title)
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/topics/rename') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.renameTopic(body.sessionId, body.topicId, body.title)
        return sendJson(res, 200, { ok: true, state })
      }

      if (sub === '/topics/delete') {
        if (method !== 'POST') return methodNotAllowed(res, ['POST'])
        const body = await readJson(req)
        const state = await service.deleteTopic(body.sessionId, body.topicId)
        return sendJson(res, 200, { ok: true, state })
      }

      return sendError(res, 404, 'NOT_FOUND', '接口不存在')
    } catch (error) {
      if (error instanceof HttpError) return sendError(res, error.status, error.code, error.message)
      if (error instanceof PrunerError) return sendError(res, error.status, error.code, error.message)
      try { logger.error?.('[less-context-buttons] API error:', error) } catch { /* logging is best effort */ }
      return sendError(res, 500, 'INTERNAL_ERROR', '隐藏无用对话操作失败，请稍后重试。')
    }
  }
}

export const __test__ = { HttpError, readJson, sendJson }
