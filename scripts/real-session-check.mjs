/**
 * Read a stored DSH v4 session log (zstd JSONL) and inspect how the pruner's
 * pure transcript parser understands it. This is a diagnostic, not a mutation.
 *
 *   node scripts/real-session-check.mjs <session.v4.jsonl.zstd>
 */
import fs from 'node:fs'
import zlib from 'node:zlib'
import { extractTranscript, foldSurfaceNodes, collectPrunedMarkers } from '../lib/transcript.js'

const file = process.argv[2]
if (!file) throw new Error('usage: node scripts/real-session-check.mjs <session.v4.jsonl.zstd>')
const lines = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8').split(/\r?\n/).filter(Boolean)
const records = lines.map((line) => JSON.parse(line))
const header = records[0]
if (header.type !== 'session') throw new Error('not a DSH session log')
const events = records.slice(1).filter((record) => typeof record.seq === 'number')
const transcript = extractTranscript(events)
const nodes = foldSurfaceNodes(events)
const pruned = collectPrunedMarkers(events)
const counts = {}
for (const event of events) counts[event.type] = (counts[event.type] || 0) + 1
const incomplete = transcript.filter((message) => !message.id || !Number.isInteger(message.seq))
console.log(JSON.stringify({
  format: header.version,
  sessionId: header.id,
  events: events.length,
  eventTypes: counts,
  surfaceNodes: nodes.length,
  transcriptMessages: transcript.length,
  roles: transcript.reduce((acc, message) => {
    acc[message.role] = (acc[message.role] || 0) + 1
    return acc
  }, {}),
  finalAssistant: transcript.filter((message) => message.finalAssistant).length,
  prunedMarkers: pruned.size,
  incomplete: incomplete.length,
  first: transcript.slice(0, 2).map((message) => ({
    id: message.id, role: message.role, turn: message.turn, step: message.step,
    finalAssistant: message.finalAssistant, nodeKeys: message.nodeKeys,
    preview: message.text.slice(0, 100),
  })),
  last: transcript.slice(-2).map((message) => ({
    id: message.id, role: message.role, turn: message.turn, step: message.step,
    finalAssistant: message.finalAssistant, nodeKeys: message.nodeKeys,
    preview: message.text.slice(0, 100),
  })),
}, null, 2))
