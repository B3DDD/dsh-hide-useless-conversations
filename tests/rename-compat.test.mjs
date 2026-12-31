import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrunerStore, defaultStateFile } from '../lib/store.js'
import { PRUNER_SOURCE, collectPrunedMarkers } from '../lib/transcript.js'

test('collectPrunedMarkers recognizes markers written under the previous plugin name', () => {
  const legacy = {
    type: 'system/message',
    seq: 7,
    surfaceOp: { op: 'replace', startSeq: 3, endSeq: 3 },
    sourceEventSeqs: [3],
    data: {
      turn: 2,
      step: 1,
      message: {
        id: 'prune-x',
        role: 'system',
        content: [],
        source: {
          kind: 'system-prompt',
          sections: [],
          prunedBy: 'conversation-pruner',
          prunedMessageId: 'a1',
          prunedOriginalSeq: 3,
        },
      },
    },
  }
  const pruned = collectPrunedMarkers([legacy])
  assert.equal(PRUNER_SOURCE, 'less-context-buttons')
  assert.equal(pruned.get('a1').tombstoneSeq, 7)
  assert.equal(pruned.get('a1').originalSeq, 3)
})

test('PrunerStore moves state from the previous storage directory to the new one', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'less-context-buttons-'))
  try {
    const legacyFile = path.join(home, 'storages', 'conversation-pruner', 'state.v1.json')
    await mkdir(path.dirname(legacyFile), { recursive: true })
    const legacy = {
      version: 1,
      meta: { updatedAt: 1, revision: 1 },
      sessions: {
        s1: { collapsed: ['m1'], revealed: [], uiHidden: [], topics: null },
      },
    }
    await writeFile(legacyFile, JSON.stringify(legacy), 'utf8')
    const store = new PrunerStore({ env: { DSH_HOME: home } })
    const state = await store.load()
    assert.deepEqual(state.sessions.s1.collapsed, ['m1'])
    assert.equal(store.loadError, null)

    const newFile = defaultStateFile({ DSH_HOME: home })
    assert.equal(newFile, path.join(home, 'storages', 'less-context-buttons', 'state.v1.json'))
    const migrated = JSON.parse(await readFile(newFile, 'utf8'))
    assert.deepEqual(migrated.sessions.s1.collapsed, ['m1'])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
