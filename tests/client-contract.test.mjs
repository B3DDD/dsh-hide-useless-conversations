import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

test('client module registers both message actions, the header launcher, and the overlay', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  let definition
  const timers = []
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    document: {
      visibilityState: 'visible',
      createElement() { return { setAttribute() {}, remove() {}, textContent: '' } },
      head: { appendChild() {} },
    },
    setInterval(callback) { timers.push(callback); return timers.length },
    clearInterval() {},
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.equal(definition.id, manifest.name)
  const react = {}
  const plugin = definition.factory((name) => {
    assert.equal(name, 'react')
    return react
  })
  assert.deepEqual([...plugin.inject], ['slots'])

  const registrations = []
  const disposers = []
  const ctx = {
    effect(effect) {
      const dispose = effect()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    slots: {
      inject(name, callback) { assert.equal(typeof callback, 'function'); callback() },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(registrations.map(({ options }) => options.name).sort(), [
    'conversation.chat.assistant-actions',
    'conversation.chat.user-actions',
    'conversation.session.header.actions',
    'shell.overlay',
  ])
  for (const { options, component } of registrations) {
    assert.equal(typeof options.id, 'string')
    assert.equal(typeof component, 'function')
  }
  assert.equal(source.includes('隐藏无用对话'), true)
  assert.equal(source.includes('已隐藏此消息，并移出后续上下文'), true)
  assert.equal(source.includes('只恢复这一条的列表显示；不会把它放回后续上下文'), true)
  for (const dispose of disposers) dispose()
})
