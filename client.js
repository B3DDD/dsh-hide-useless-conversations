/**
 * dsh-hide-useless-conversations — Client half.
 *
 * Two message-row actions, one session-header launcher, and a topic-based
 * pruning panel. The host remains authoritative for every state transition.
 */
window.__ModuleLoader__.load({
  id: 'dsh-hide-useless-conversations',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore,
    } = React

    const API = '/conversation-pruner/api'
    const EMPTY_ENTRY = Object.freeze({ status: 'idle', data: null, error: null, loading: false, fetchedAt: 0 })

    const PATHS = {
      scissors: ['M6.5 8.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M6.5 21.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M8.8 7.2 20 18.5', 'M8.8 16.8 20 5.5'],
      collapse: ['M4 7.5h16', 'M4 16.5h16', 'm8.5 4 3.5 3.5L15.5 4', 'm8.5 20 3.5-3.5 3.5 3.5'],
      expand: ['M4 7.5h16', 'M4 16.5h16', 'm8.5 7.2 3.5-3.5 3.5 3.5', 'm8.5 16.8 3.5 3.5 3.5-3.5'],
      eyeOff: ['M3 3l18 18', 'M10.6 10.7a2 2 0 0 0 2.7 2.7', 'M9.9 5.2A10.6 10.6 0 0 1 12 5c5.4 0 9 5.2 9.5 7-.3 1.1-1.3 2.8-2.9 4.3', 'M6.2 6.3C4.3 7.7 3 9.7 2.5 12c.6 2.3 4.2 7 9.5 7 1.4 0 2.7-.3 3.8-.8'],
      eye: ['M2.5 12C3.1 9.7 6.6 5 12 5s8.9 4.7 9.5 7c-.6 2.3-4.1 7-9.5 7S3.1 14.3 2.5 12Z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'],
      sparkle: ['m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z', 'm19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z', 'm5 15 .7 1.8L7.5 17.5l-1.8.7L5 20l-.7-1.8-1.8-.7 1.8-.7L5 15Z'],
      close: ['m6 6 12 12', 'M18 6 6 18'],
      info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 11v6', 'M12 7.5v.2'],
      plus: ['M12 5v14', 'M5 12h14'],
      trash: ['M4 7h16', 'M9 7V4h6v3', 'M6.5 7l.8 13h9.4l.8-13', 'M10 11v5', 'M14 11v5'],
      edit: ['M4 20h4L19 9l-4-4L4 16v4Z', 'm13.5 6.5 4 4'],
      refresh: ['M20 7v5h-5', 'M4 17v-5h5', 'M6.1 8.2A7.5 7.5 0 0 1 19.3 10', 'M17.9 15.8A7.5 7.5 0 0 1 4.7 14'],
      check: ['m5 12.5 4.2 4.2L19 7'],
      chevron: ['m8 10 4 4 4-4'],
      alert: ['M12 3 2.8 20h18.4L12 3Z', 'M12 9v5', 'M12 17v.2'],
    }

    function icon(name, size = 16, strokeWidth = 1.8) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, ...PATHS[name].map((d) => h('path', { key: d, d })))
    }

    // ---------------------------------------------------------------------
    // Host-backed session cache + tiny reactive UI store
    // ---------------------------------------------------------------------

    const entries = new Map()
    const entryListeners = new Set()
    const refreshTokens = new Map()
    const watchedCounts = new Map()
    let toastTimer = null

    let ui = { activeSessionId: null, open: false, panelSessionId: null, toast: null }
    const uiListeners = new Set()

    function emitEntries() {
      for (const listener of [...entryListeners]) listener()
    }

    function setEntry(id, patch) {
      if (!id) return
      const previous = entries.get(id) || EMPTY_ENTRY
      entries.set(id, { ...previous, ...patch })
      emitEntries()
    }

    function setUi(patch) {
      // useSyncExternalStore compares snapshots with Object.is; publish a new
      // immutable snapshot so open/close and toast updates actually render.
      ui = { ...ui, ...patch }
      for (const listener of [...uiListeners]) listener()
    }

    function subscribeEntries(listener) {
      entryListeners.add(listener)
      return () => { entryListeners.delete(listener) }
    }

    function subscribeUi(listener) {
      uiListeners.add(listener)
      return () => { uiListeners.delete(listener) }
    }

    function useEntry(id) {
      return useSyncExternalStore(
        subscribeEntries,
        () => (id ? (entries.get(id) || EMPTY_ENTRY) : EMPTY_ENTRY),
        () => EMPTY_ENTRY,
      )
    }

    function useUi() {
      return useSyncExternalStore(subscribeUi, () => ui, () => ui)
    }

    function showToast(text, tone = 'info') {
      if (toastTimer) clearTimeout(toastTimer)
      const toast = { id: Date.now() + Math.random(), text: String(text), tone }
      setUi({ toast })
      toastTimer = setTimeout(() => {
        if (ui.toast && ui.toast.id === toast.id) {
          toastTimer = null
          setUi({ toast: null })
        }
      }, 4200)
    }

    async function refresh(sessionId) {
      if (!sessionId) return
      const token = (refreshTokens.get(sessionId) || 0) + 1
      refreshTokens.set(sessionId, token)
      const existing = entries.get(sessionId)
      if (!existing || !existing.data) {
        setEntry(sessionId, { status: 'loading', loading: true, error: null })
      }
      try {
        const response = await fetch(`${API}/state?sessionId=${encodeURIComponent(sessionId)}`, {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload || !payload.ok) {
          throw new Error(payload?.error?.message || `读取隐藏无用对话状态失败（${response.status}）`)
        }
        if (refreshTokens.get(sessionId) !== token) return
        setEntry(sessionId, {
          status: 'ready', data: payload.state, error: null, loading: false, fetchedAt: Date.now(),
        })
      } catch (error) {
        if (refreshTokens.get(sessionId) !== token) return
        const current = entries.get(sessionId) || EMPTY_ENTRY
        if (current.data) {
          // Keep the last good snapshot; a transient poll failure should not blank the UI.
          setEntry(sessionId, { loading: false })
        } else {
          setEntry(sessionId, {
            status: 'error', loading: false, error: String(error?.message || error || '读取失败'),
          })
        }
      }
    }

    function acceptState(state) {
      if (!state || !state.sessionId) return
      refreshTokens.set(state.sessionId, (refreshTokens.get(state.sessionId) || 0) + 1)
      setEntry(state.sessionId, {
        status: 'ready', data: state, error: null, loading: false, fetchedAt: Date.now(),
      })
    }

    async function post(path, body) {
      const response = await fetch(`${API}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload || !payload.ok) {
        throw new Error(payload?.error?.message || `操作失败（${response.status}）`)
      }
      if (payload.state) acceptState(payload.state)
      return payload
    }

    function useSessionData(sessionId) {
      const entry = useEntry(sessionId)
      useEffect(() => {
        if (!sessionId) return undefined
        const before = watchedCounts.get(sessionId) || 0
        watchedCounts.set(sessionId, before + 1)
        if (before === 0) void refresh(sessionId)
        if (ui.activeSessionId !== sessionId) setUi({ activeSessionId: sessionId })
        return () => {
          const left = (watchedCounts.get(sessionId) || 1) - 1
          if (left > 0) {
            watchedCounts.set(sessionId, left)
            return
          }
          watchedCounts.delete(sessionId)
          if (ui.activeSessionId === sessionId) {
            const next = watchedCounts.keys().next().value || null
            setUi({ activeSessionId: next })
          }
        }
      }, [sessionId])
      return entry
    }

    function openPanel(sessionId) {
      if (!sessionId) return
      // A delayed click from a header that has just been replaced by another
      // Session must never open that Session's panel over the new one.
      if (ui.activeSessionId && ui.activeSessionId !== sessionId) return
      setUi({ open: true, panelSessionId: sessionId, activeSessionId: sessionId, toast: null })
    }

    function closePanel() {
      setUi({ open: false })
    }

    // ---------------------------------------------------------------------
    // Styles: only DSH theme aliases are used for semantic colors.
    // ---------------------------------------------------------------------

    const CSS = String.raw`
.cp-header-btn {
  display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 7px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 12px; line-height: 1; white-space: nowrap; cursor: pointer;
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.cp-header-btn:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
.cp-header-btn[data-active='true'] { color: var(--dsw-alias-brand-primary); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); }
.cp-count-badge {
  display: inline-flex; align-items: center; justify-content: center; min-width: 16px; height: 16px;
  padding: 0 4px; border-radius: 999px; box-sizing: border-box;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
  color: var(--dsw-alias-brand-primary); font-size: 10px; font-weight: 700; line-height: 1;
}

.cp-action-slot { display: inline-flex; align-items: center; gap: 2px; height: 28px; }
.cp-icon-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 6px;
  border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; transition: background 100ms ease, color 100ms ease, opacity 100ms ease;
}
.cp-icon-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.cp-icon-btn:disabled { opacity: .38; cursor: default; }
.cp-archived-tag {
  display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 5px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
  color: var(--dsw-alias-state-warn-primary); font-size: 10px; line-height: 1; white-space: nowrap;
}

.cp-modal-root {
  position: fixed; inset: 0; z-index: 120000; display: flex; align-items: center; justify-content: center;
  padding: 24px; box-sizing: border-box;
  background: color-mix(in srgb, #050912 48%, transparent); backdrop-filter: blur(3px);
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  color: var(--dsw-alias-label-primary);
}
.cp-modal-root *, .cp-modal-root *::before, .cp-modal-root *::after { box-sizing: border-box; }
.cp-modal {
  width: min(930px, calc(100vw - 32px)); max-height: min(800px, calc(100vh - 40px));
  display: flex; flex-direction: column; overflow: hidden; outline: none;
  background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l2); border-radius: 18px;
  box-shadow: 0 30px 90px rgba(0, 0, 0, .34), 0 2px 8px rgba(0, 0, 0, .10);
}
.cp-head {
  padding: 19px 24px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: linear-gradient(132deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-overlay)) 0%, var(--dsw-alias-bg-overlay) 52%);
}
.cp-head-row { display: flex; align-items: flex-start; gap: 16px; }
.cp-title-wrap { display: flex; align-items: flex-start; gap: 12px; min-width: 0; flex: 1; }
.cp-mark {
  width: 36px; height: 36px; flex: none; border-radius: 11px; display: flex; align-items: center; justify-content: center;
  color: var(--dsw-alias-bg-overlay); background: var(--dsw-alias-brand-primary);
  box-shadow: 0 5px 14px color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent);
}
.cp-head-copy { min-width: 0; }
.cp-eyebrow { font-size: 9.5px; letter-spacing: .15em; font-weight: 700; color: var(--dsw-alias-brand-primary); line-height: 1.3; margin-bottom: 2px; }
.cp-title { margin: 0; font-size: 20px; line-height: 1.25; font-weight: 700; letter-spacing: -.02em; }
.cp-subtitle { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.cp-close {
  flex: none; width: 30px; height: 30px; border-radius: 9px; border: 1px solid transparent;
  display: inline-flex; align-items: center; justify-content: center; background: transparent;
  color: var(--dsw-alias-label-secondary); cursor: pointer;
}
.cp-close:hover { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); }
.cp-stats { display: flex; align-items: stretch; gap: 8px; flex-wrap: wrap; margin-top: 13px; }
.cp-stat {
  display: flex; align-items: baseline; gap: 6px; padding: 5px 10px; border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 4.5%, transparent);
  font-size: 11.5px; color: var(--dsw-alias-label-secondary); line-height: 1.25;
}
.cp-stat strong { font-size: 14px; font-weight: 700; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.cp-stat[data-tone='hidden'] strong { color: var(--dsw-alias-state-error-primary); }
.cp-stat[data-tone='collapsed'] strong { color: var(--dsw-alias-state-warn-primary); }
.cp-stat[data-tone='context'] strong { color: var(--dsw-alias-brand-primary); }

.cp-body { padding: 16px 24px 22px; overflow-y: auto; overscroll-behavior: contain; }
.cp-body::-webkit-scrollbar { width: 10px; }
.cp-body::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent); border-radius: 999px; border: 3px solid transparent; background-clip: padding-box; }
.cp-banner {
  display: flex; align-items: flex-start; gap: 9px; padding: 9px 11px; margin-bottom: 12px;
  border-radius: 10px; border: 1px solid var(--dsw-alias-border-l1); font-size: 12px; line-height: 1.55;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary);
}
.cp-banner[data-tone='error'] { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, var(--dsw-alias-bg-overlay)); }
.cp-banner[data-tone='warn'] { color: var(--dsw-alias-state-warn-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-overlay)); }
.cp-banner-icon { flex: none; margin-top: 1px; }
.cp-banner-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.cp-banner-dismiss { flex: none; border: none; background: transparent; color: inherit; cursor: pointer; padding: 0 2px; opacity: .75; font-size: 15px; line-height: 1.2; }

.cp-section { margin-top: 14px; }
.cp-section:first-of-type { margin-top: 0; }
.cp-section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 9px; }
.cp-section-title { margin: 0; font-size: 14px; font-weight: 700; line-height: 1.35; letter-spacing: -.01em; }
.cp-section-note { margin: 3px 0 0; font-size: 11.5px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.cp-section-tools { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; flex: none; }
.cp-toolbar-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 9px; }

.cp-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 28px; padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; font-weight: 550; line-height: 1;
  white-space: nowrap; cursor: pointer; transition: background 110ms ease, border-color 110ms ease, transform 80ms ease, opacity 110ms ease;
}
.cp-btn:hover { background: var(--dsw-alias-bg-layer-2); }
.cp-btn:active { transform: translateY(.5px); }
.cp-btn:disabled { opacity: .42; cursor: default; transform: none; }
.cp-btn[data-primary] { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-overlay); }
.cp-btn[data-primary]:hover { filter: brightness(1.06); background: var(--dsw-alias-brand-primary); }
.cp-btn[data-ghost] { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
.cp-btn[data-ghost]:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.cp-btn[data-danger] { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, var(--dsw-alias-border-l1)); }
.cp-btn[data-danger]:hover { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.cp-btn[data-soft] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 25%, transparent); color: var(--dsw-alias-brand-primary); }
.cp-btn[data-busy] { position: relative; }
.cp-spin { width: 13px; height: 13px; border-radius: 50%; border: 1.8px solid currentColor; border-right-color: transparent; animation: cp-spin .8s linear infinite; flex: none; }
@keyframes cp-spin { to { transform: rotate(360deg); } }

.cp-progress-box {
  display: flex; align-items: center; gap: 10px; padding: 10px 12px; margin-bottom: 9px; border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, var(--dsw-alias-bg-layer-1));
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-border-l1));
  font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-primary);
}
.cp-progress { flex: 1; min-width: 80px; height: 4px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent); }
.cp-progress > i { display: block; width: 38%; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary); animation: cp-indeterminate 1.25s ease-in-out infinite; }
@keyframes cp-indeterminate { 0% { transform: translateX(-110%); } 100% { transform: translateX(290%); } }

.cp-empty {
  display: flex; align-items: flex-start; gap: 14px; padding: 18px; border-radius: 13px;
  border: 1px dashed var(--dsw-alias-border-l2);
  background: linear-gradient(140deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 64%);
}
.cp-empty-icon {
  flex: none; width: 34px; height: 34px; border-radius: 10px; display: flex; align-items: center; justify-content: center;
  color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, transparent);
}
.cp-empty-title { margin: 1px 0 0; font-size: 14px; font-weight: 700; }
.cp-empty-text { margin: 4px 0 12px; font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-secondary); max-width: 590px; }

.cp-stale { display: inline-flex; align-items: center; gap: 4px; color: var(--dsw-alias-state-warn-primary); font-size: 11.5px; line-height: 1.5; }
.cp-topic-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.cp-topic {
  position: relative; display: flex; flex-direction: column; min-width: 0; padding: 11px 12px 10px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1);
  transition: border-color 110ms ease, box-shadow 110ms ease, background 110ms ease;
}
.cp-topic:hover { border-color: var(--dsw-alias-border-l2); }
.cp-topic[data-main='true'] {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 42%, var(--dsw-alias-border-l1));
  background: linear-gradient(145deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, var(--dsw-alias-bg-layer-1)) 0%, var(--dsw-alias-bg-layer-1) 68%);
}
.cp-topic[data-filtered='true'] { box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); border-color: var(--dsw-alias-brand-primary); }
.cp-topic-top { display: flex; align-items: center; gap: 6px; min-height: 21px; }
.cp-main-toggle {
  display: inline-flex; align-items: center; gap: 5px; padding: 1px 4px 1px 0; border: none; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 10.5px; font-weight: 600; line-height: 1; cursor: default;
}
.cp-radio { width: 13px; height: 13px; border-radius: 50%; border: 1.5px solid var(--dsw-alias-border-l2); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.cp-radio[data-on='true'] { border-color: var(--dsw-alias-brand-primary); }
.cp-radio[data-on='true']::after { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-brand-primary); }
.cp-topic-top-spacer { flex: 1; }
.cp-card-icon-btn { width: 22px; height: 22px; padding: 3px; border: none; border-radius: 5px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.cp-card-icon-btn:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent); color: var(--dsw-alias-label-primary); }
.cp-card-icon-btn[data-danger]:hover { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); }
.cp-topic-title-btn {
  display: block; width: 100%; margin: 5px 0 0; padding: 0; border: none; background: transparent; text-align: left;
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 14.5px; font-weight: 680; line-height: 1.4;
  letter-spacing: -.01em; cursor: pointer;
}
.cp-topic-title-btn:hover { color: var(--dsw-alias-brand-primary); }
.cp-topic-summary { margin: 4px 0 7px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; min-height: 18px; overflow-wrap: anywhere; }
.cp-topic-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; font-size: 10.5px; line-height: 1.4; color: var(--dsw-alias-label-secondary); margin-bottom: 8px; }
.cp-topic-actions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: auto; }
.cp-topic-actions .cp-btn { height: 25px; padding: 0 8px; font-size: 11px; border-radius: 7px; }
.cp-main-pill { display: inline-flex; align-items: center; gap: 4px; height: 25px; padding: 0 8px; border-radius: 7px; font-size: 11px; font-weight: 650; color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, transparent); }
.cp-chip { display: inline-flex; align-items: center; gap: 3px; height: 19px; padding: 0 6px; border-radius: 5px; font-size: 10px; line-height: 1; font-weight: 550; background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.cp-chip[data-tone='main'] { color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.cp-chip[data-tone='collapsed'] { color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); }
.cp-chip[data-tone='hidden'] { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.cp-inline-form { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; padding: 8px 9px; border-radius: 10px; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
.cp-input {
  height: 28px; min-width: 0; flex: 1; padding: 0 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px;
  background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; outline: none;
}
.cp-input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 17%, transparent); }
.cp-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: .75; }

.cp-seg-head { margin-top: 20px; padding-top: 15px; border-top: 1px solid var(--dsw-alias-border-l1); }
.cp-filters { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-bottom: 8px; }
.cp-filter {
  display: inline-flex; align-items: center; gap: 4px; height: 25px; max-width: 190px; padding: 0 8px;
  border: 1px solid transparent; border-radius: 7px; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11.5px; cursor: pointer; white-space: nowrap;
}
.cp-filter:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.cp-filter[aria-pressed='true'] { color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent); font-weight: 600; }
.cp-filter > span { overflow: hidden; text-overflow: ellipsis; }
.cp-filter-count { opacity: .7; font-variant-numeric: tabular-nums; font-size: 10.5px; }
.cp-bulk {
  display: flex; align-items: center; gap: 7px; flex-wrap: wrap; padding: 7px 9px; margin-bottom: 6px;
  border-radius: 10px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay);
  font-size: 11.5px; color: var(--dsw-alias-label-secondary);
  position: sticky; top: 0; z-index: 5; box-shadow: 0 4px 14px color-mix(in srgb, #000 9%, transparent);
}
.cp-bulk[data-active='true'] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 27%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-overlay)); color: var(--dsw-alias-label-primary); }
.cp-bulk strong { color: var(--dsw-alias-brand-primary); font-variant-numeric: tabular-nums; }
.cp-select {
  height: 28px; max-width: 190px; padding: 0 24px 0 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px;
  background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); font: inherit; font-size: 11.5px; outline: none; cursor: pointer;
}
.cp-select:focus { border-color: var(--dsw-alias-brand-primary); }
.cp-select:disabled { opacity: .5; cursor: default; }
.cp-spacer { flex: 1; }
.cp-seg-list { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; overflow: hidden; background: var(--dsw-alias-bg-overlay); }
.cp-seg {
  display: grid; grid-template-columns: 18px 27px minmax(0, 1fr) 158px; gap: 9px; align-items: start;
  padding: 10px 11px; border-bottom: 1px solid var(--dsw-alias-border-l1); transition: background 90ms ease;
}
.cp-seg:last-child { border-bottom: none; }
.cp-seg:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary) 3.5%, transparent); }
.cp-seg[data-display='hidden'] .cp-seg-text { color: var(--dsw-alias-label-secondary); }
.cp-seg-check { width: 15px; height: 15px; margin: 3px 0 0; accent-color: var(--dsw-alias-brand-primary); cursor: pointer; }
.cp-seg-check-slot { display: flex; justify-content: center; width: 15px; height: 18px; }
.cp-avatar {
  width: 27px; height: 27px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center;
  font-size: 10px; font-weight: 700; letter-spacing: .01em; flex: none;
}
.cp-avatar[data-role='user'] { color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.cp-avatar[data-role='assistant'] { color: var(--dsw-alias-label-secondary); background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent); }
.cp-seg-main { min-width: 0; }
.cp-seg-side { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-width: 0; }
.cp-seg-text {
  margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--dsw-alias-label-primary);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;
}
.cp-seg-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 4px; font-size: 10.5px; line-height: 1.4; color: var(--dsw-alias-label-secondary); }
.cp-seg-select { width: 100%; max-width: none; margin-top: 1px; }
.cp-seg-state-btn { height: 24px; padding: 0 7px; font-size: 10.5px; border-radius: 6px; align-self: flex-start; }
.cp-seg-empty { padding: 24px 14px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.cp-loading { padding: 34px 4px; display: flex; align-items: center; justify-content: center; gap: 9px; color: var(--dsw-alias-label-secondary); font-size: 12.5px; }

.cp-footnote {
  display: flex; align-items: flex-start; gap: 7px; margin-top: 13px; padding-top: 11px;
  border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary);
  font-size: 11px; line-height: 1.65;
}
.cp-footnote-icon { flex: none; margin-top: 2px; opacity: .8; }
.cp-footnote strong { color: var(--dsw-alias-label-primary); font-weight: 650; }

.cp-toast {
  position: fixed; left: 50%; bottom: 28px; z-index: 120010; transform: translateX(-50%);
  max-width: min(620px, calc(100vw - 32px)); padding: 9px 14px; border-radius: 10px;
  background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-overlay);
  box-shadow: 0 10px 30px rgba(0, 0, 0, .24); font-size: 12px; line-height: 1.55; text-align: center;
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  animation: cp-toast-in 160ms ease-out;
}
.cp-toast[data-tone='error'] { background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-bg-overlay); }
.cp-toast[data-tone='success'] { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-overlay); }
@keyframes cp-toast-in { from { opacity: 0; transform: translate(-50%, 7px); } to { opacity: 1; transform: translate(-50%, 0); } }

.cp-modal-root button:focus-visible, .cp-modal-root select:focus-visible, .cp-modal-root input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset: 1px;
}
@media (max-width: 720px) {
  .cp-modal-root { padding: 10px; }
  .cp-modal { width: calc(100vw - 20px); max-height: calc(100vh - 20px); border-radius: 14px; }
  .cp-head { padding: 15px 16px 12px; }
  .cp-body { padding: 13px 15px 17px; }
  .cp-topic-grid { grid-template-columns: 1fr; }
  .cp-seg { grid-template-columns: 18px 27px minmax(0, 1fr); padding: 9px; }
  .cp-seg-side { grid-column: 3 / 4; }
  .cp-subtitle { font-size: 12px; }
  .cp-stats { gap: 5px; }
  .cp-stat { padding: 4px 8px; }
}
`

    // ---------------------------------------------------------------------
    // Row visibility bridge
    // ---------------------------------------------------------------------

    function hideCssFor(state) {
      if (!state || !Array.isArray(state.messages)) return ''
      const keys = new Set()
      for (const message of state.messages) {
        if (!message.uiHidden && !message.collapsed) continue
        for (const key of message.nodeKeys || []) keys.add(key)
      }
      if (keys.size === 0) return ''
      return `${[...keys].map((key) => `[data-chat-node-key=${JSON.stringify(key)}]`).join(',\n')}{display:none!important}`
    }

    // ---------------------------------------------------------------------
    // Message-row actions (inside the existing copy / branch icon row)
    // ---------------------------------------------------------------------

    function MessageActionSlot({ sessionId, messageId }) {
      const entry = useSessionData(sessionId)
      const [busy, setBusy] = useState('')
      const message = entry.data?.messages?.find((item) => item.id === messageId)
      const ready = message !== undefined
      const collapsed = message?.collapsed === true
      const revealedExcluded = message?.contextExcluded === true && message?.display !== 'hidden'

      async function run(action) {
        if (busy || !ready) return
        if (action === 'hide' && !message.contextExcluded) {
          const ok = window.confirm(
            '隐藏这条消息，并把它移出后续模型上下文？\n\n原始日志仍保留，但之后只能“恢复显示”，不能自动回到上下文。',
          )
          if (!ok) return
        }
        setBusy(action)
        try {
          await post('/message', { sessionId, messageId, action })
          if (action === 'collapse') {
            showToast(message.contextExcluded
              ? '已从列表收起；它本来就不在后续上下文中。'
              : '已折叠此消息；它仍保留在后续上下文中。', 'success')
          }
          else if (action === 'expand') showToast('已展开此消息。', 'success')
          else if (action === 'hide') {
            showToast(message.contextExcluded
              ? '已隐藏此消息；它本来就不在后续上下文中。原始日志仍保留。'
              : '已隐藏此消息，并移出后续上下文；原始日志仍保留。', 'success')
          }
          else if (action === 'show') showToast('已恢复显示；它仍不会进入后续上下文。', 'info')
        } catch (error) {
          showToast(String(error?.message || error || '操作失败'), 'error')
        } finally {
          setBusy('')
        }
      }

      return h('span', { className: 'cp-action-slot', 'data-cp-message-id': messageId },
        revealedExcluded && h('span', {
          className: 'cp-archived-tag',
          title: '这条消息目前不在后续模型上下文中（可能被隐藏、压缩，或只是恢复显示）',
        }, '不在上下文'),
        h('button', {
          type: 'button',
          className: 'cp-icon-btn',
          title: collapsed
            ? '展开此消息'
            : message?.contextExcluded
              ? '收起此消息（它本来就不在后续上下文中）'
              : '折叠此消息（只收起界面，仍保留在上下文）',
          'aria-label': collapsed ? '展开此消息' : '折叠此消息',
          disabled: !ready || busy !== '',
          'data-action-ongoing': busy === 'collapse' || busy === 'expand' || undefined,
          onClick: () => run(collapsed ? 'expand' : 'collapse'),
        }, icon(collapsed ? 'expand' : 'collapse', 16)),
        !revealedExcluded && h('button', {
          type: 'button',
          className: 'cp-icon-btn',
          title: '隐藏此消息并移出后续上下文（日志保留；只能恢复显示，不能自动回到上下文）',
          'aria-label': '隐藏此消息',
          disabled: !ready || busy !== '',
          'data-action-ongoing': busy === 'hide' || undefined,
          onClick: () => run('hide'),
        }, icon('eyeOff', 16)),
      )
    }

    function HeaderLauncher({ sessionId }) {
      const entry = useSessionData(sessionId)
      const stats = entry.data?.stats
      const excluded = stats?.excluded || 0
      const collapsedCount = stats?.collapsed || 0
      const count = excluded || collapsedCount
      const hint = stats
        ? `隐藏无用对话：${excluded} 条不在上下文，${collapsedCount} 条已折叠`
        : '隐藏无用对话：把无用对话从上下文里拿出来'
      return h('button', {
        type: 'button',
        className: 'cp-header-btn',
        'data-active': excluded > 0 || collapsedCount > 0 || undefined,
        title: hint,
        'aria-label': '打开隐藏无用对话面板',
        onClick: () => openPanel(sessionId),
      }, icon('scissors', 13, 1.9), h('span', null, '隐藏无用对话'),
      count > 0 && h('span', { className: 'cp-count-badge' }, count > 99 ? '99+' : String(count)))
    }

    // ---------------------------------------------------------------------
    // Topic panel
    // ---------------------------------------------------------------------

    function TopicCard({ topic, index, busy, filtered, onFilter, onMain, onAction, onRename, onDelete }) {
      const [renaming, setRenaming] = useState(false)
      const [title, setTitle] = useState(topic.title)
      useEffect(() => { setTitle(topic.title) }, [topic.title])
      const allHidden = topic.count > 0 && topic.hiddenCount === topic.count
      const collapsedEnough = topic.collapsedCount > 0
      const disabled = busy !== ''

      function submitRename(event) {
        event.preventDefault()
        const next = title.trim()
        if (!next) {
          showToast('主题标题不能为空。', 'error')
          return
        }
        onRename(topic, next)
        setRenaming(false)
      }

      return h('article', {
        className: 'cp-topic',
        'data-main': topic.isMain ? 'true' : undefined,
        'data-filtered': filtered ? 'true' : undefined,
        'aria-label': `主题：${topic.title}`,
      },
      h('div', { className: 'cp-topic-top' },
        h('span', { className: 'cp-main-toggle' },
          h('span', { className: 'cp-radio', 'data-on': topic.isMain ? 'true' : undefined }),
        h('span', null, topic.isMain ? '主干内容' : '分支内容')),
        h('span', { className: 'cp-topic-top-spacer' }),
        !topic.isMain && h('span', { className: 'cp-chip' }, '分支'),
        h('button', {
          type: 'button', className: 'cp-card-icon-btn', title: '重命名主题', 'aria-label': `重命名主题 ${topic.title}`,
          disabled, onClick: () => { setTitle(topic.title); setRenaming((value) => !value) },
        }, icon('edit', 13)),
        h('button', {
          type: 'button', className: 'cp-card-icon-btn', 'data-danger': true,
          title: '删除主题（段落回到未归类，不删除内容）', 'aria-label': `删除主题 ${topic.title}`,
          disabled, onClick: () => onDelete(topic),
        }, icon('trash', 13)),
      ),
      renaming
        ? h('form', { className: 'cp-inline-form', onSubmit: submitRename },
          h('input', {
            className: 'cp-input', value: title, maxLength: 48, autoFocus: true,
            'aria-label': '新的主题标题', placeholder: '主题标题',
            onChange: (event) => setTitle(event.target.value),
          }),
          h('button', { className: 'cp-btn', type: 'submit', 'data-primary': true }, '保存'),
          h('button', { className: 'cp-btn', type: 'button', 'data-ghost': true, onClick: () => { setRenaming(false); setTitle(topic.title) } }, '取消'))
        : h('button', {
          type: 'button', className: 'cp-topic-title-btn', title: '点击只看这个主题的对话段落',
          onClick: () => onFilter(topic.id),
        }, topic.title),
      h('p', { className: 'cp-topic-summary' }, topic.summary || h('span', { style: { opacity: .65 } }, '还没有概要，可把这个主题用作自定义归类。')),
      h('div', { className: 'cp-topic-meta' },
        h('span', null, `${topic.count} 个段落`),
        h('span', null, `在上下文 ${topic.inContextCount}`),
        topic.collapsedCount > 0 && h('span', { className: 'cp-chip', 'data-tone': 'collapsed' }, `已折叠 ${topic.collapsedCount}`),
        topic.hiddenCount > 0 && h('span', { className: 'cp-chip', 'data-tone': 'hidden' }, `已隐藏 ${topic.hiddenCount}`),
      ),
      h('div', { className: 'cp-topic-actions' },
        !topic.isMain && h('button', {
          type: 'button', className: 'cp-btn', 'data-primary': true, disabled: disabled || topic.count === 0,
          title: '把这一项设为唯一主干；其他主题自动成为分支',
          onClick: () => onMain(topic),
        }, '设为主干'),
        topic.isMain && h('span', { className: 'cp-main-pill' }, icon('check', 12, 2.2), '当前主干'),
        !collapsedEnough
          ? h('button', {
            type: 'button', className: 'cp-btn', disabled: disabled || topic.count === 0 || allHidden,
            title: topic.inContextCount > 0
              ? '折叠此主题的所有段落：只从界面收起，仍在上下文中的会继续进入后续上下文'
              : '收起这些段落的列表显示（它们本来就不在后续上下文中）',
            onClick: () => onAction(topic, 'collapse', 'collapse'),
          }, icon('collapse', 12), '折叠')
          : h('button', {
            type: 'button', className: 'cp-btn', disabled: disabled || topic.count === 0,
            title: '展开此主题中被折叠的段落',
            onClick: () => onAction(topic, 'expand', 'expand'),
          }, icon('expand', 12), '展开'),
        !allHidden
          ? h('button', {
            type: 'button', className: 'cp-btn', 'data-danger': true, disabled: disabled || topic.count === 0,
            title: '隐藏并移出上下文：把仍在后续上下文的段落移出，并从聊天流收起；日志保留，但只能恢复显示，不能自动回到上下文',
            onClick: () => onAction(topic, 'hide', 'hide'),
          }, icon('eyeOff', 12), '隐藏')
          : null,
        topic.hiddenCount > 0 && h('button', {
          type: 'button', className: 'cp-btn', 'data-soft': true, disabled: disabled,
          title: '恢复这些段落的列表显示并展开已折叠的段落；已移出上下文的仍不会回到后续模型上下文',
          onClick: () => onAction(topic, 'show', 'show'),
        }, icon('eye', 12), '恢复显示'),
      ))
    }

    function TopicPanel({ sessionId, entry }) {
      const data = entry?.data || null
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState(null)
      const [filter, setFilter] = useState('all')
      const [selected, setSelected] = useState(() => new Set())
      const [targetTopic, setTargetTopic] = useState('')
      const [newTopicOpen, setNewTopicOpen] = useState(false)
      const [newTitle, setNewTitle] = useState('')

      useEffect(() => {
        setFilter('all')
        setSelected(new Set())
        setTargetTopic('')
        setError('')
        setNotice(null)
        setNewTopicOpen(false)
        setNewTitle('')
      }, [sessionId])

      useEffect(() => {
        if (!data) return
        const existing = new Set(data.messages.map((message) => message.id))
        setSelected((previous) => {
          const next = new Set([...previous].filter((id) => existing.has(id)))
          return next.size === previous.size ? previous : next
        })
        if (filter !== 'all' && filter !== 'unassigned' && !data.topics.some((topic) => topic.id === filter)) {
          setFilter('all')
        }
      }, [data, filter])

      const runAction = useCallback(async (key, operation, successText) => {
        if (busy) return undefined
        setBusy(key)
        setError('')
        try {
          const result = await operation()
          if (successText) showToast(typeof successText === 'function' ? successText(result) : successText, 'success')
          return result
        } catch (cause) {
          const message = String(cause?.message || cause || '操作失败')
          setError(message)
          showToast(message, 'error')
          return undefined
        } finally {
          setBusy('')
        }
      }, [busy])

      if (!data) {
        if (entry?.status === 'error') {
          return h(Fragment, null,
            h('div', { className: 'cp-head' }, panelHead()),
            h('div', { className: 'cp-body' },
              h('div', { className: 'cp-banner', 'data-tone': 'error', role: 'alert' },
                h('span', { className: 'cp-banner-icon' }, icon('alert', 16)),
                h('span', { className: 'cp-banner-text' }, entry.error || '读取对话状态失败。'),
                h('button', { type: 'button', className: 'cp-banner-dismiss', 'aria-label': '关闭', onClick: closePanel }, '×')),
              h('button', { type: 'button', className: 'cp-btn', 'data-primary': true, onClick: () => refresh(sessionId) }, '重试'),
            ))
        }
        return h(Fragment, null,
          h('div', { className: 'cp-head' }, panelHead()),
          h('div', { className: 'cp-body' }, h('div', { className: 'cp-loading' }, h('span', { className: 'cp-spin' }), '正在读取这段对话，找出可隐藏的内容…')))
      }

      const messages = data.messages || []
      const topics = data.topics || []
      const stats = data.stats
      const topicMap = new Map(topics.map((topic) => [topic.id, topic]))
      const unassignedCount = messages.filter((message) => !message.topicId).length
      const filteredMessages = messages.filter((message) => {
        if (filter === 'all') return true
        if (filter === 'unassigned') return !message.topicId
        return message.topicId === filter
      })
      const visibleSelected = filteredMessages.filter((message) => selected.has(message.id)).length
      const allFilteredSelected = filteredMessages.length > 0 && visibleSelected === filteredMessages.length
      const ordinalById = new Map(messages.map((item, index) => [item.id, index + 1]))
      const generating = busy === 'generate' || data.generating === true
      const digest = data.digest
      const methodText = digest
        ? digest.method === 'llm'
          ? `由 ${digest.model || '当前模型'} 归纳${digest.edited ? ' · 已手动调整' : ''}`
          : `本地分段（未调用模型）${digest.edited ? ' · 已手动调整' : ''}`
        : ''

      function panelHead() {
        return h('div', { className: 'cp-head-row' },
          h('div', { className: 'cp-title-wrap' },
            h('div', { className: 'cp-mark' }, icon('scissors', 20, 1.9)),
            h('div', { className: 'cp-head-copy' },
              h('div', { className: 'cp-eyebrow' }, 'HIDE USELESS CONVERSATIONS'),
              h('h2', { className: 'cp-title', id: 'cp-panel-title' }, '隐藏无用对话'),
              h('p', { className: 'cp-subtitle' }, '把无用的对话从上下文里拿出来，把注意力留给主线。'))),
          h('button', { type: 'button', className: 'cp-close', 'aria-label': '关闭隐藏无用对话面板', onClick: closePanel }, icon('close', 17)))
      }

      function toggleSelected(id) {
        setSelected((previous) => {
          const next = new Set(previous)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }

      function toggleAllFiltered() {
        setSelected((previous) => {
          const next = new Set(previous)
          if (allFilteredSelected) for (const message of filteredMessages) next.delete(message.id)
          else for (const message of filteredMessages) next.add(message.id)
          return next
        })
      }

      async function generateTopics() {
        if (busy) return
        if (data?.digest) {
          const ok = window.confirm(
            `重新整理会覆盖现有的 ${data.topics.length} 个主题与所有手动归类。\n\n对话内容以及折叠、隐藏状态不会被改动。继续吗？`,
          )
          if (!ok) return
        }
        setBusy('generate')
        setError('')
        setNotice(null)
        try {
          const result = await post('/topics/generate', { sessionId, force: true })
          if (result.warning) {
            setNotice({ tone: 'warn', text: result.warning })
          } else {
            setNotice(null)
            showToast(`已把历史归纳为 ${result.state.topics.length} 个主题选项。`, 'success')
          }
          if (!result.warning || !data?.digest) {
            setFilter('all')
            setSelected(new Set())
            setTargetTopic('')
          }
        } catch (cause) {
          const message = String(cause?.message || cause || '生成主题失败')
          setError(message)
          showToast(message, 'error')
        } finally {
          setBusy('')
        }
      }

      function topicAction(topic, action) {
        if (action === 'hide') {
          const ok = window.confirm(
            `隐藏主题「${topic.title}」？\n\n将把其中 ${topic.inContextCount} 个仍在上下文的段落移出后续模型上下文，并让这 ${topic.count} 个段落从聊天流收起。\n原始日志仍保留；之后只能“恢复显示”，不能自动回到上下文。`,
          )
          if (!ok) return
        }
        const successText = (result) => {
          const nextState = result?.state || result
          const current = nextState?.topics?.find((item) => item.id === topic.id) || topic
          if (action === 'collapse') {
            return current.inContextCount > 0
              ? `已折叠「${topic.title}」的 ${current.collapsedCount} 个段落；仍在上下文的 ${current.inContextCount} 个会继续进入后续上下文。`
              : `已从列表收起「${topic.title}」的 ${current.collapsedCount} 个段落；它们本来就不在后续上下文中。`
          }
          if (action === 'expand') return `已展开「${topic.title}」的段落。`
          if (action === 'hide') {
            return topic.inContextCount > 0
              ? `已隐藏「${topic.title}」的 ${current.hiddenCount} 个段落；其中仍在上下文的 ${topic.inContextCount} 个已移出后续上下文，日志仍保留。`
              : `已隐藏「${topic.title}」的 ${current.hiddenCount} 个段落；它们本来就不在后续上下文中，日志仍保留。`
          }
          return `已恢复显示并展开「${topic.title}」的段落；已移出上下文的仍不会回到后续上下文。`
        }
        return runAction(`${action}:${topic.id}`, () => post('/topic', { sessionId, topicId: topic.id, action }), successText)
      }

      function setMain(topic) {
        return runAction(`main:${topic.id}`, () => post('/topics/main', { sessionId, topicId: topic.id }), `已将「${topic.title}」设为唯一主干，其余主题为分支。`)
      }

      function deleteTopic(topic) {
        if (busy) return
        const yes = window.confirm(`删除主题「${topic.title}」？\n\n其中的段落会回到“未归类”，不会删除任何对话内容。`)
        if (!yes) return
        return runAction(`delete:${topic.id}`, () => post('/topics/delete', { sessionId, topicId: topic.id }), `已删除主题「${topic.title}」；段落保留为未归类。`)
      }

      function renameTopic(topic, title) {
        const clean = title.trim()
        if (!clean) { showToast('主题标题不能为空。', 'error'); return }
        return runAction(`rename:${topic.id}`, () => post('/topics/rename', { sessionId, topicId: topic.id, title: clean }), '已重命名主题。')
      }

      async function createTopic(event) {
        event.preventDefault()
        const title = newTitle.trim()
        if (!title) { showToast('请先输入新主题的名称。', 'error'); return }
        const result = await runAction('create', () => post('/topics/create', { sessionId, title }), `已新建主题「${title}」。`)
        if (result !== undefined) {
          setNewTitle('')
          setNewTopicOpen(false)
        }
        return result
      }

      function assign(ids, topicId, quiet = false) {
        if (!ids.length) return
        const label = topicId ? `已将 ${ids.length} 个段落归入「${topicMap.get(topicId)?.title || '主题'}」。` : `已将 ${ids.length} 个段落移出主题，回到未归类。`
        return runAction('assign', () => post('/topics/assign', { sessionId, messageIds: ids, topicId: topicId || null }), quiet ? null : label)
      }

      function restoreMessage(message) {
        const action = message.display === 'collapsed' ? 'expand' : 'show'
        const text = action === 'expand'
          ? '已展开此消息。'
          : '已恢复显示；它仍不会进入后续上下文。'
        return runAction(`${action}:${message.id}`, () => post('/message', { sessionId, messageId: message.id, action }), text)
      }

      function bulkAssign() {
        if (!selected.size) return
        if (targetTopic === '') {
          showToast('请先选择要归入的主题。', 'error')
          return
        }
        const ids = [...selected]
        const topicId = targetTopic === '__none__' ? null : targetTopic
        Promise.resolve(assign(ids, topicId)).then((result) => {
          if (result !== undefined) {
            setSelected(new Set())
            if (topicId) setFilter(topicId)
          }
        })
      }

      const filterButton = (value, label, count) => h('button', {
        type: 'button', className: 'cp-filter', 'aria-pressed': filter === value,
        title: label, onClick: () => setFilter(value),
      }, h('span', null, label), h('span', { className: 'cp-filter-count' }, String(count)))

      return h(Fragment, null,
        h('div', { className: 'cp-head' },
          panelHead(),
          h('div', { className: 'cp-stats', 'aria-label': '隐藏无用对话统计' },
            h('span', { className: 'cp-stat' }, h('strong', null, stats.messages), '对话段落'),
            h('span', { className: 'cp-stat', 'data-tone': 'context' }, h('strong', null, stats.inContext), '仍在上下文'),
            h('span', { className: 'cp-stat', 'data-tone': 'collapsed' }, h('strong', null, stats.collapsed), '已折叠'),
            h('span', { className: 'cp-stat', 'data-tone': 'hidden' }, h('strong', null, stats.excluded), '不在上下文'),
          )),
        h('div', { className: 'cp-body' },
          error && h('div', { className: 'cp-banner', 'data-tone': 'error', role: 'alert' },
            h('span', { className: 'cp-banner-icon' }, icon('alert', 16)),
            h('span', { className: 'cp-banner-text' }, error),
            h('button', { type: 'button', className: 'cp-banner-dismiss', 'aria-label': '关闭错误提示', onClick: () => setError('') }, '×')),
          notice && h('div', { className: 'cp-banner', 'data-tone': 'warn', role: 'status' },
            h('span', { className: 'cp-banner-icon' }, icon('info', 16)),
            h('span', { className: 'cp-banner-text' }, notice.text),
            h('button', { type: 'button', className: 'cp-banner-dismiss', 'aria-label': '关闭提示', onClick: () => setNotice(null) }, '×')),
          data.loadError && h('div', { className: 'cp-banner', 'data-tone': 'warn', role: 'status' },
            h('span', { className: 'cp-banner-icon' }, icon('info', 16)),
            h('span', { className: 'cp-banner-text' }, `读取本地剪枝记录时遇到问题，已按空白状态继续（${data.loadError}）。隐藏状态仍可从对话日志恢复。`)),

          h('section', { className: 'cp-section', 'aria-labelledby': 'cp-topics-heading' },
            h('div', { className: 'cp-section-head' },
              h('div', null,
                h('h3', { className: 'cp-section-title', id: 'cp-topics-heading' }, '主题选项'),
                h('p', { className: 'cp-section-note' }, digest
                  ? `${methodText} · ${digest.stale ? '有新增内容，可重新整理' : '默认第一个为主干，可随时更改'}`
                  : '把对话历史归纳成几个可管理的主题，再决定主线与分支。')),
              h('div', { className: 'cp-section-tools' },
                digest && h('button', {
                  type: 'button', className: 'cp-btn', disabled: busy !== '',
                  title: '用当前模型重新归纳全部对话段落（会替换现有主题与归类）',
                  onClick: generateTopics,
                }, generating ? h('span', { className: 'cp-spin' }) : icon('refresh', 13), generating ? '整理中…' : '重新整理'),
                digest && h('button', {
                  type: 'button', className: 'cp-btn', disabled: busy !== '', onClick: () => setNewTopicOpen((value) => !value),
                }, icon('plus', 13), '新建主题'))),

            generating && h('div', { className: 'cp-progress-box', role: 'status', 'aria-live': 'polite' },
              h('span', { className: 'cp-spin' }),
              h('span', null, `正在阅读 ${stats.messages} 个对话段落的摘要并归纳主题…（可关闭面板，稍后回来看结果）`),
              h('span', { className: 'cp-progress' }, h('i'))),

            !digest && h('div', { className: 'cp-empty' },
              h('div', { className: 'cp-empty-icon' }, icon('sparkle', 18)),
              h('div', null,
                h('p', { className: 'cp-empty-title' }, '先给这段历史分个层'),
                h('p', { className: 'cp-empty-text' }, 'AI 会阅读这里每段对话的摘要（超长对话最多取前 450 段、每段约 230 字），归纳成几个主题选项，并默认把第一个作为主干。之后你可以更改主干、调整每个段落的归类，再一键折叠或隐藏分支。原始日志不会被改写。'),
                h('button', {
                  type: 'button', className: 'cp-btn', 'data-primary': true, disabled: busy !== '' || stats.messages === 0,
                  title: stats.messages === 0 ? '这段对话还没有可归纳的用户或助手消息' : '用当前默认 DSH 模型归纳主题',
                  onClick: generateTopics,
                }, generating ? h('span', { className: 'cp-spin' }) : icon('sparkle', 13), generating ? '正在归纳…' : '生成主题选项'))),

            digest && topics.length > 0 && h('div', { className: 'cp-topic-grid' },
              topics.map((topic, index) => h(TopicCard, {
                key: topic.id, topic, index, busy, filtered: filter === topic.id,
                onFilter: (id) => setFilter((current) => current === id ? 'all' : id),
                onMain: setMain,
                onAction: topicAction,
                onRename: renameTopic,
                onDelete: deleteTopic,
              }))),

            digest && newTopicOpen && h('form', { className: 'cp-inline-form', onSubmit: createTopic },
              h('input', {
                className: 'cp-input', value: newTitle, maxLength: 48, autoFocus: true,
                placeholder: '新主题名称，例如：发布前风险复核', 'aria-label': '新主题名称',
                onChange: (event) => setNewTitle(event.target.value),
              }),
              h('button', { className: 'cp-btn', 'data-primary': true, type: 'submit', disabled: busy !== '' }, '添加主题'),
              h('button', { className: 'cp-btn', 'data-ghost': true, type: 'button', onClick: () => { setNewTopicOpen(false); setNewTitle('') } }, '取消')),

            digest && topics.length > 0 && h('p', { className: 'cp-section-note', style: { marginTop: '8px' } },
              '点击主题标题可筛选下方段落；折叠只收起界面且仍进入上下文，隐藏会同时移出后续上下文。'),
          ),

          h('section', { className: 'cp-section', 'aria-labelledby': 'cp-segments-heading' },
            h('div', { className: 'cp-section-head cp-seg-head' },
              h('div', null,
                h('h3', { className: 'cp-section-title', id: 'cp-segments-heading' }, '对话段落'),
                h('p', { className: 'cp-section-note' }, digest
                  ? `共 ${messages.length} 段 · 已归类 ${stats.classified} 段 · 未归类 ${unassignedCount} 段`
                  : `共 ${messages.length} 段 · 生成主题后可勾选并调整归类`)),
              h('div', { className: 'cp-section-tools' },
                digest && h('button', { type: 'button', className: 'cp-btn', 'data-ghost': true, disabled: filteredMessages.length === 0, onClick: toggleAllFiltered },
                  allFilteredSelected ? '取消全选当前' : '全选当前'))),
            h('div', { className: 'cp-filters', role: 'group', 'aria-label': '按主题筛选对话段落' },
              filterButton('all', '全部', messages.length),
              digest && filterButton('unassigned', '未归类', unassignedCount),
              topics.map((topic) => filterButton(topic.id, topic.title, topic.count))),
            digest && h('div', { className: 'cp-bulk', 'data-active': selected.size > 0 || undefined },
              h('span', null, '已选 ', h('strong', null, selected.size), ' 段'),
              h('select', {
                className: 'cp-select', value: targetTopic, 'aria-label': '批量归类的目标主题',
                disabled: busy !== '' || topics.length === 0,
                onChange: (event) => setTargetTopic(event.target.value),
              }, h('option', { value: '' }, '选择目标主题…'), topics.map((topic) => h('option', { key: topic.id, value: topic.id }, topic.title)),
              h('option', { value: '__none__' }, '移出主题（未归类）')),
              h('button', { type: 'button', className: 'cp-btn', 'data-primary': true, disabled: busy !== '' || selected.size === 0 || targetTopic === '', onClick: bulkAssign }, '归类所选'),
              h('button', { type: 'button', className: 'cp-btn', disabled: busy !== '' || selected.size === 0, onClick: () => {
                if (!selected.size) return
                Promise.resolve(assign([...selected], null)).then((result) => {
                  if (result !== undefined) setSelected(new Set())
                })
              } }, '移出主题'),
              h('span', { className: 'cp-spacer' }),
              h('button', { type: 'button', className: 'cp-btn', 'data-ghost': true, disabled: busy !== '' || selected.size === 0, onClick: () => setSelected(new Set()) }, '清空选择')),
            digest && topics.length === 0 && h('div', { className: 'cp-banner', 'data-tone': 'warn' },
              h('span', { className: 'cp-banner-icon' }, icon('info', 16)),
              h('span', { className: 'cp-banner-text' }, '还没有主题选项。点击上方「重新整理」生成。')),
            h('div', { className: 'cp-seg-list' },
              filteredMessages.length === 0
                ? h('div', { className: 'cp-seg-empty' }, messages.length === 0 ? '这段对话还没有可管理的用户或助手消息。' : '当前筛选下没有对话段落。')
                : filteredMessages.map((message) => {
                  const topic = message.topicId ? topicMap.get(message.topicId) : null
                  const display = message.display
                  const ordinal = ordinalById.get(message.id) || message.seq + 1
                  return h('div', {
                    key: message.id, className: 'cp-seg', 'data-display': display,
                    'data-role': message.role,
                  },
                  h('span', { className: 'cp-seg-check-slot' }, digest && h('input', {
                    type: 'checkbox', className: 'cp-seg-check', checked: selected.has(message.id),
                    'aria-label': `选择第 ${ordinal} 条对话段落`, disabled: busy !== '',
                    onChange: () => toggleSelected(message.id),
                  })),
                  h('span', { className: 'cp-avatar', 'data-role': message.role, 'aria-hidden': true }, message.role === 'user' ? '你' : 'AI'),
                  h('div', { className: 'cp-seg-main' },
                    h('p', { className: 'cp-seg-text', title: message.preview }, message.preview),
                    h('div', { className: 'cp-seg-meta' },
                      h('span', { title: `日志位置 #${message.seq}` }, `#${ordinal}`),
                      display === 'hidden' && h('span', { className: 'cp-chip', 'data-tone': 'hidden' }, '已隐藏'),
                      display === 'collapsed' && h('span', { className: 'cp-chip', 'data-tone': 'collapsed' }, '已折叠'),
                      message.contextExcluded && h('span', { className: 'cp-chip', 'data-tone': 'hidden' }, '不在上下文'),
                      !message.contextExcluded && h('span', { className: 'cp-chip' }, '在上下文'),
                      topic && h('span', { className: 'cp-chip', 'data-tone': topic.isMain ? 'main' : undefined }, topic.isMain ? '主干' : '分支'),
                      digest && !topic && h('span', { className: 'cp-chip' }, '未归类'),
                    )),
                  h('div', { className: 'cp-seg-side' },
                    digest && h('select', {
                      className: 'cp-select cp-seg-select', value: message.topicId || '',
                      'aria-label': `第 ${ordinal} 条对话段落所属主题`,
                      disabled: busy !== '' || topics.length === 0,
                      onChange: (event) => { const value = event.target.value; void assign([message.id], value || null, true).then((result) => { if (result) showToast(value ? `已归入「${topicMap.get(value)?.title || '主题'}」。` : '已移出主题，回到未归类。', 'success') }) },
                    }, h('option', { value: '' }, '未归类'), topics.map((item) => h('option', { key: item.id, value: item.id }, item.title))),
                    message.display === 'collapsed' && h('button', {
                      type: 'button', className: 'cp-btn cp-seg-state-btn', disabled: busy !== '',
                      title: message.contextExcluded
                        ? '只展开这一条；它目前不在后续上下文中'
                        : '只展开这一条消息；它本来就在上下文中',
                      onClick: () => restoreMessage(message),
                    }, icon('expand', 12), '展开'),
                    message.display === 'hidden' && h('button', {
                      type: 'button', className: 'cp-btn cp-seg-state-btn', 'data-soft': true, disabled: busy !== '',
                      title: '只恢复这一条的列表显示；不会把它放回后续上下文',
                      onClick: () => restoreMessage(message),
                    }, icon('eye', 12), '恢复显示')),
                  )
                })),
          ),

          h('div', { className: 'cp-footnote' },
            h('span', { className: 'cp-footnote-icon' }, icon('info', 14)),
            h('span', null,
              h('strong', null, '折叠'), '：只从界面收起，仍进入后续上下文，随时可展开。',
              h('strong', null, '隐藏'), '：同时从界面与后续上下文移出；原始日志完整保留，但不会自动回到上下文。隐藏后的「仅恢复显示」只用于回看。')),
        ))
    }

    function OverlayHost() {
      const currentUi = useUi()
      const panelIsCurrent = currentUi.open && currentUi.panelSessionId === currentUi.activeSessionId
      const visibilitySessionId = panelIsCurrent ? currentUi.panelSessionId : currentUi.activeSessionId
      const visibilityEntry = useEntry(visibilitySessionId)
      const panelEntry = useEntry(currentUi.panelSessionId)
      const modalRef = useRef(null)
      const previousFocusRef = useRef(null)
      const hideCss = useMemo(() => hideCssFor(visibilityEntry.data), [visibilityEntry.data])

      useEffect(() => {
        if (!currentUi.open || !panelIsCurrent) return undefined
        previousFocusRef.current = document.activeElement
        try { modalRef.current?.focus({ preventScroll: true }) } catch { /* older browsers */ }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            closePanel()
            return
          }
          if (event.key === 'Tab' && modalRef.current) {
            const root = modalRef.current
            const focusable = [...root.querySelectorAll(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            )].filter((element) => element.getClientRects().length > 0)
            if (focusable.length === 0) {
              event.preventDefault()
              return
            }
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
              event.preventDefault()
              last.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first.focus()
            } else if (!root.contains(document.activeElement)) {
              event.preventDefault()
              first.focus()
            }
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => {
          window.removeEventListener('keydown', onKeyDown, true)
          const previous = previousFocusRef.current
          previousFocusRef.current = null
          if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
            try { previous.focus({ preventScroll: true }) } catch { /* launcher may be gone */ }
          }
        }
      }, [currentUi.open, panelIsCurrent])

      useEffect(() => {
        if (currentUi.open && currentUi.panelSessionId !== currentUi.activeSessionId) {
          closePanel()
        }
      }, [currentUi.open, currentUi.activeSessionId, currentUi.panelSessionId])

      return h(Fragment, null,
        h('style', { 'data-cp-visibility': 'true' }, hideCss),
        panelIsCurrent && h('div', {
          className: 'cp-modal-root',
          onMouseDown: (event) => { if (event.target === event.currentTarget) closePanel() },
        }, h('div', {
          className: 'cp-modal', ref: modalRef, tabIndex: -1, role: 'dialog',
          'aria-modal': 'true', 'aria-labelledby': 'cp-panel-title',
        }, h(TopicPanel, { sessionId: currentUi.panelSessionId, entry: panelEntry }))),
        currentUi.toast && h('div', {
          className: 'cp-toast', 'data-tone': currentUi.toast.tone,
          role: currentUi.toast.tone === 'error' ? 'alert' : 'status', 'aria-live': 'polite',
        }, currentUi.toast.text),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-cp', 'base')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'conversation-pruner: styles')

        ctx.effect(() => {
          const timer = setInterval(() => {
            if (document.visibilityState !== 'visible') return
            for (const id of watchedCounts.keys()) void refresh(id)
          }, 3000)
          return () => {
            clearInterval(timer)
            if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
          }
        }, 'conversation-pruner: live refresh')

        ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
          name: 'conversation.chat.user-actions', id: 'conversation-pruner-message-actions', order: 12,
        }, (props) => h(MessageActionSlot, { sessionId: props.sessionId, messageId: props.messageId })))

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions', id: 'conversation-pruner-message-actions', order: 12,
        }, (props) => h(MessageActionSlot, { sessionId: props.sessionId, messageId: props.messageId })))

        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions', id: 'conversation-pruner-launcher', order: 70,
        }, (props) => h(HeaderLauncher, { sessionId: props.sessionId })))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'conversation-pruner-overlay', order: 80,
        }, OverlayHost))
      },
    }
  },
})
