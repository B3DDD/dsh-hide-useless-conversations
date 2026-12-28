/**
 * Optional verification against the actually installed DSH packages.
 * Run with the Desktop Electron executable in Node mode:
 *   ELECTRON_RUN_AS_NODE=1 <dsh-node> scripts/real-surface-check.mjs
 * It checks the tombstone shape with DSH's own surface fold, log validator,
 * and derived-message function — no mock implementation involved.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPruneInput, extractTranscript, foldSurfaceNodes } from '../lib/transcript.js'

const installDir = process.env.DSH_INSTALL_DIR
if (!installDir) throw new Error('DSH_INSTALL_DIR is not set; run through DSH Desktop Node mode')
const installedVersion = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
const packages = path.resolve(installDir, '..', '..', '@deepseek-ai')
const importPackage = async (name, entry = 'lib/index.js') =>
  import(pathToFileURL(path.join(packages, name, entry)).href)

const sessionPkg = await importPackage('dsh-session')
const storePkg = await importPackage('dsh-session-store')

const id = (prefix, n) => `${prefix}${n}`
const time = (n) => 1_800_000_000_000 + n * 1000
let seq = 0
const events = []
const push = (type, data, extra = {}) => {
  events.push({ type, seq: seq++, time: time(seq), data, ...extra })
}

for (const [turn, text] of [[1, '如何给 npm 绑定 Passkey'], [2, '如何只走 IPv4 解析 DNS']]) {
  push('turn/start', { turn })
  push('step/start', { turn, step: 1 })
  push('user/message', {
    id: id('u', turn), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' },
  }, { surfaceOp: 'append' })
  push('assistant/message', {
    turn, step: 1,
    message: {
      id: id('a', turn), role: 'assistant',
      content: [{ type: 'text', text: turn === 1 ? '用 Windows Hello 在安全密钥页面完成绑定。' : '删掉 AAAA 记录即可只走 IPv4。' }],
      source: { kind: 'model', provider: 'mock', model: 'mock-model' },
    },
    stream: [],
  }, { surfaceOp: 'append' })
  push('step/end', { turn, step: 1 })
  push('turn/end', { turn, reason: { kind: 'completed' } })
}

const validHeader = sessionPkg.buildSessionHeader(sessionPkg.SessionId('real-surface-check'))
assert.equal(typeof storePkg.validateSessionLog, 'function')
storePkg.validateSessionLog(validHeader, events, sessionPkg.SessionLogOffset(0))

const transcriptsBefore = extractTranscript(events)
assert.equal(transcriptsBefore.length, 4)
const assistant1 = transcriptsBefore.find((message) => message.id === 'a1')
const [type, data, opts] = buildPruneInput('a1', assistant1.seq, 1, 1)
events.push({ type, seq: seq++, time: time(seq), data, ...opts })

// DSH's own log validation and surface fold are authoritative here.
storePkg.validateSessionLog(validHeader, events, sessionPkg.SessionLogOffset(0))
const folded = storePkg.foldSurface(events)
assert.deepEqual(folded.nodes, foldSurfaceNodes(events))
assert.equal(folded.nodes.includes(assistant1.seq), false, 'the original assistant node must be shadowed')
const tombstone = events.at(-1)
assert.equal(folded.nodes.includes(tombstone.seq), true, 'the empty system tombstone must occupy the slot')
const derived = folded.nodes
  .map((nodeSeq) => sessionPkg.deriveEventMessage(events[nodeSeq], folded.projectedMessages))
  .filter(Boolean)
assert.equal(derived.length, 3)
assert.equal(derived.some((message) => message.id === 'a1'), false)
assert.equal(derived.some((message) => message.id === 'a2'), true)

// Simulate the system-prompt projection's rule for our empty-section tombstone:
// with `sections: []` and no reset it must leave committed prompt state alone.
const source = tombstone.data.message.source
assert.equal(source.kind, 'system-prompt')
assert.equal(Array.isArray(source.sections) && source.sections.length, 0)
assert.equal(source.reset, undefined)

console.log(JSON.stringify({
  verifiedWithInstalledDsh: true,
  packageDshVersion: installedVersion,
  surfaceNodesBefore: 4,
  derivedMessagesAfter: derived.length,
  shadowedMessage: 'a1',
  tombstoneSeq: tombstone.seq,
}, null, 2))
