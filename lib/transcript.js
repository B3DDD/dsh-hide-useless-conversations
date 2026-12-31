/**
 * Pure Session-log interpretation for the pruner. It never owns state: every
 * answer is re-derived from the committed event list and the current surface.
 */

export const PRUNER_SOURCE = 'less-context-buttons'
const LEGACY_PRUNER_SOURCE = 'conversation-pruner'
const PRUNED_NODE_ROLE = 'system'

export function clip(value, max) {
  const text = String(value ?? '')
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

export function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') parts.push('[图片]')
    else if (block.type === 'file') parts.push(`[文件${block.attachment?.name ? `：${block.attachment.name}` : ''}]`)
  }
  return parts.join('\n').trim()
}

export function conversationContextKey(kind, id) {
  return `${kind.length}:${kind}${id}`
}

/** Fold only the positional surface membership; message projections do not move nodes. */
export function foldSurfaceNodes(events) {
  const nodes = []
  for (const event of events) {
    const op = event?.surfaceOp
    if (op === 'append') {
      nodes.push(event.seq)
      continue
    }
    if (op && typeof op === 'object' && op.op === 'replace') {
      const start = nodes.indexOf(op.startSeq)
      const end = nodes.indexOf(op.endSeq)
      if (start >= 0 && end >= start) nodes.splice(start, end - start + 1, event.seq)
    }
  }
  return nodes
}

/**
 * Read our own durable pruning tombstones. A tombstone is an empty system
 * message replacing exactly the target node; its source keeps the target id.
 */
export function collectPrunedMarkers(events) {
  const pruned = new Map()
  for (const event of events) {
    if (event?.type !== 'system/message') continue
    const op = event.surfaceOp
    if (!op || typeof op !== 'object' || op.op !== 'replace') continue
    const source = event.data?.message?.source
    const ours = source && (source.prunedBy === PRUNER_SOURCE || source.prunedBy === LEGACY_PRUNER_SOURCE)
    if (!ours || typeof source.prunedMessageId !== 'string') continue
    pruned.set(source.prunedMessageId, {
      tombstoneSeq: event.seq,
      originalSeq: Number.isSafeInteger(source.prunedOriginalSeq) ? source.prunedOriginalSeq : undefined,
      turn: event.data.turn,
      step: event.data.step,
    })
  }
  return pruned
}

/**
 * Extract the human-visible and assistant-visible segments from append-origin
 * events. Replacement tombstones are deliberately absent from the transcript.
 */
export function extractTranscript(events) {
  let turn = 0
  let step = 0
  const messages = []
  for (const event of events) {
    if (event.type === 'turn/start') {
      turn = event.data.turn
      continue
    }
    if (event.type === 'step/start') {
      turn = event.data.turn
      step = event.data.step
      continue
    }
    if (event.surfaceOp !== 'append') continue
    if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.kind !== 'user') continue
      const text = textOfContent(event.data.content)
      const id = String(event.data.id ?? '')
      if (!id || text === '') continue
      messages.push({
        id,
        seq: event.seq,
        role: 'user',
        time: event.time,
        turn,
        step,
        text,
      })
      continue
    }
    if (event.type === 'assistant/message') {
      const message = event.data?.message
      if (!message || message.role !== 'assistant') continue
      const text = textOfContent(message.content)
      if (text === '') continue
      messages.push({
        id: String(message.id ?? ''),
        seq: event.seq,
        role: 'assistant',
        time: event.time,
        turn: event.data.turn,
        step: event.data.step,
        text,
      })
    }
  }
  // The turn-tail action row belongs to the final assistant answer of a turn.
  const finalAssistantSeq = new Map()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    finalAssistantSeq.set(message.turn, Math.max(finalAssistantSeq.get(message.turn) ?? -1, message.seq))
  }
  for (const message of messages) {
    if (message.role === 'user') {
      message.nodeKeys = [conversationContextKey('input-message', message.id)]
      message.finalAssistant = false
    } else {
      message.nodeKeys = [conversationContextKey('assistant-step', `${message.turn}:${message.step}`)]
      message.finalAssistant = finalAssistantSeq.get(message.turn) === message.seq
      if (message.finalAssistant) message.nodeKeys.push(conversationContextKey('turn-tail', String(message.turn)))
    }
  }
  return messages
}

/**
 * Latest enclosing turn/step before a log position. Used only for the fields
 * on our empty system tombstone; it does not alter any conversation event.
 */
export function contextAtSeq(events, seq) {
  let turn = 0
  let step = 0
  for (const event of events) {
    if (event.seq > seq) break
    if (event.type === 'turn/start') turn = event.data.turn
    else if (event.type === 'step/start') {
      turn = event.data.turn
      step = event.data.step
    }
  }
  return { turn, step }
}

export function buildPruneInput(messageId, originalSeq, turn, step) {
  return [
    'system/message',
    {
      turn,
      step,
      message: {
        id: `prune-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`,
        role: PRUNED_NODE_ROLE,
        content: [],
        source: {
          kind: 'system-prompt',
          // The system-prompt projection ignores section-less empty arrays.
          sections: [],
          prunedBy: PRUNER_SOURCE,
          prunedMessageId: messageId,
          prunedOriginalSeq: originalSeq,
        },
      },
    },
    {
      surfaceOp: { op: 'replace', startSeq: originalSeq, endSeq: originalSeq },
      sourceEventSeqs: [originalSeq],
    },
  ]
}
