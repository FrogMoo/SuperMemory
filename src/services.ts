/**
 * Local event and service declarations.
 *
 * The host packages that own `session/event`, `ctx.sessions`,
 * `ctx.sessionPersistence`, `ctx.commands` and `ctx.systemPrompt`
 * (`@deepseek-ai/dsh-session`, `-session-persistence`, `-commands`,
 * `-system-prompt`) are host-internal: they are not published and not part of
 * this workspace's type sources, so their Context/Events augmentations are not
 * visible here. These structural declarations cover exactly the surface this
 * plugin consumes; they are compile-time only and never shadow the host.
 * @module supermemory/services
 */
import type { SessionEventLike, SessionLike } from './events.ts'

export type { SessionEventLike, SessionLike }

/** The fields of a live Session this plugin reads without host type imports. */
export interface LiveSessionView {
  readonly seq?: number
  readonly header?: { cwd?: string }
}

/**
 * Read a live session from `ctx.sessions` structurally. Works under both type
 * baselines: DSH 0.3 declares `sessions: SessionStore` (typed getter wants a
 * branded SessionId), the 0.2.2 vendored baseline does not declare it at all.
 */
export function liveSessionOf(ctx: unknown, sessionId: string): LiveSessionView | undefined {
  try {
    const sessions = (ctx as { sessions?: { get?: (id: string) => unknown } } | undefined)?.sessions
    if (typeof sessions?.get !== 'function') return undefined
    return sessions.get(sessionId) as LiveSessionView | undefined
  } catch {
    return undefined
  }
}

/** Structural slice of a durable session-log persistence handle (DSH 0.2 / 0.3 / 0.4). */
export interface SessionPersistenceHandleLike {
  header?: { cwd?: string }
  read(offset?: number, length?: number): Promise<{ events: SessionEventLike[] }>
  close(): Promise<void>
}

/** Structural slice of `ctx.sessionPersistence` across host baselines. */
export interface SessionPersistenceLike {
  open(id: string, access: 'read' | 'write'): Promise<SessionPersistenceHandleLike>
}

/**
 * Read `ctx.sessionPersistence` structurally. Works under every host baseline:
 * DSH 0.4+ pulls `@deepseek-ai/dsh-session-persistence`'s `SessionPersistence`
 * (branded `SessionId`) into `Context`, while the vendored 0.2.2 baseline does
 * not declare it at all.
 */
export function sessionPersistenceOf(ctx: unknown): SessionPersistenceLike | undefined {
  try {
    const host = ctx as { get?: (key: string) => unknown; sessionPersistence?: SessionPersistenceLike } | undefined
    const persistence = (typeof host?.get === 'function' ? host.get('sessionPersistence') : undefined) as SessionPersistenceLike | undefined
      ?? host?.sessionPersistence
    return typeof persistence?.open === 'function' ? persistence : undefined
  } catch {
    return undefined
  }
}

/** Structural slice of the prompt-section registry (both host baselines). */
export interface PromptSectionRegistryLike {
  section(section: {
    name: string
    order: number
    text: string | ((context: unknown) => string)
  }): () => void
}

/** Read `ctx.systemPrompt` structurally (see {@link liveSessionOf}). */
export function promptRegistryOf(ctx: unknown): PromptSectionRegistryLike | undefined {
  try {
    return (ctx as { systemPrompt?: PromptSectionRegistryLike } | undefined)?.systemPrompt
  } catch {
    return undefined
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'session/event'(session: SessionLike, event: SessionEventLike): void
  }

  interface Context {
    // `sessions` is declared by the real host types (`@deepseek-ai/dsh-session`
    // augments Context with SessionStore; 0.2.2's baseline does not carry it).
    // Declaring it here again breaks `tsc` against the 0.3 baseline with TS2717
    // (a subsequent property declaration must match the real SessionStore), so
    // this module no longer re-declares it: the 0.3 typecheck resolves the host
    // type, and on the 0.2.2 baseline the few direct reads (dispatch/resume/
    // maintenance) are guarded individually.
    // `sessionPersistence` is declared by @deepseek-ai/dsh-session-persistence
    // in real host type baselines (pulled in by @deepseek-ai/dsh-workspace from
    // DSH 0.4.0-rc.1); declaring a structural subset here triggers TS2717.
    // Call sites read it structurally through `sessionPersistenceOf(ctx)`.
    /**
     * Log-backed session titles (`@deepseek-ai/dsh-session-title`). Host-internal
     * and OPTIONAL: read it with `ctx.get('sessionTitle')` so a profile without the
     * seam degrades to the log-append fallback instead of leaving the fiber pending.
     * `rename` appends a `session/title` event with `source: { kind: 'user' }`.
     */
    sessionTitle?: {
      get(session: unknown): { title: string; eventSeq?: number; updatedAt?: number } | undefined
      rename(session: unknown, title: string): unknown
    }
    /** Slash-command runtime. */
    commands: {
      register(definition: {
        name: string
        description: string
        input?: { hint: string; attachments?: boolean }
        handler: (invocation: {
          agent?: { id?: string; session?: { header?: { cwd?: string } } }
          rawInput: string
          attachments: readonly unknown[]
          signal: AbortSignal
        }) => { kind: 'success'; text?: string } | { kind: 'error'; text: string } | Promise<{ kind: 'success'; text?: string } | { kind: 'error'; text: string }>
      }): () => void
    }
    // `systemPrompt` is declared by @deepseek-ai/dsh-system-prompt in both host
    // baselines' real packages but not by the vendored 0.2.2 Context; the plugin
    // reads it through `promptRegistryOf(ctx)` (structural, compiles under both).
    /** User-question service (validation + scoped answerer waterfall). */
    userQuestions: {
      ask(request: {
        questions: Array<{
          id: string
          question: string
          header?: string
          detail?: string
          options?: Array<{ label: string; description?: string }>
          multiSelect?: boolean
        }>
        agent?: unknown
        signal?: AbortSignal
      }): Promise<{ answers: Array<{ id: string; selected: string[]; custom?: string }> }>
    }
    // `workspaceRegistry` is declared by @deepseek-ai/dsh-workspace in host
    // type baselines; declaring a structural subset here triggers TS2717 when
    // host workspace types are pulled into the program (DSH 0.4+). `workspace.ts`
    // reads it structurally through `ctx.get('workspaceRegistry')`.
    /**
     * Host HTTP server — the Web GUI's own carrier (dsh-host-webserver).
     * Optional: absent in headless/CLI profiles, so read it with ctx.get().
     */
    webServer?: {
      readonly port: number
      readonly protocol: string
      register(route: {
        kind: 'exact' | 'prefix'
        path: string
        auth?: 'anonymous' | 'required' | 'deny'
        handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void | Promise<void>
      }): () => void
    }
  }
}
