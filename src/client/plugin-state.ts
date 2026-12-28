/**
 * Reactive client-side plugin-active flag (React-free so headless smokes and
 * components share one source of truth).
 *
 * DSH boots client bundles once at renderer startup; disabling the host plugin
 * (either via `config.enabled = false` or via Plugin Manager) stops the host
 * fiber without necessarily tearing down the already-booted browser module.
 * Every rendered surface (sidebar badges, header button, new-session listener,
 * chat cards) checks this flag in addition to slot disposal so turning the
 * plugin off hides every UI surface cleanly and immediately.
 * @module supermemory/client/plugin-state
 */

type ActiveListener = (active: boolean) => void

let pluginActive = true
const activeListeners = new Set<ActiveListener>()

/** Whether the host SuperMemory plugin is currently active. */
export function isPluginActive(): boolean {
  return pluginActive
}

/** Update the active state and notify all subscribers when it changes. */
export function setPluginActive(next: boolean): void {
  const value = Boolean(next)
  if (pluginActive === value) return
  pluginActive = value
  for (const listener of [...activeListeners]) {
    try {
      listener(value)
    } catch { /* one broken subscriber must not block the others */ }
  }
}

/** Subscribe to active-state transitions; returns the unsubscribe disposer. */
export function subscribePluginActive(listener: ActiveListener): () => void {
  activeListeners.add(listener)
  return () => { activeListeners.delete(listener) }
}
