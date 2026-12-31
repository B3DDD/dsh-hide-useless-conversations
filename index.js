import { createPrunerApi, API_PREFIX } from './lib/http.js'
import { ConversationPrunerService } from './lib/service.js'
import { PrunerStore } from './lib/store.js'

export const name = 'less-context-buttons'
export const inject = ['sessions', 'sessionQuery']

/**
 * @param {any} ctx
 * @param {{stateFile?: string}} [config]
 */
export function apply(ctx, config = {}) {
  const store = new PrunerStore({ file: config?.stateFile || undefined })
  const service = new ConversationPrunerService({
    sessions: ctx.sessions,
    sessionQuery: ctx.sessionQuery,
    store,
    getLlm: () => ctx.get('llm'),
    getDefaultModel: () => ctx.get('agentDefaultModel'),
  })
  service.init().catch((error) => {
    try { ctx.logger?.warn?.('[less-context-buttons] state load failed:', error) } catch { /* best effort */ }
  })

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () => webCtx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: createPrunerApi(service, { logger: ctx.logger }),
      }),
      'less-context-buttons: same-origin JSON API',
    )
  })
}
