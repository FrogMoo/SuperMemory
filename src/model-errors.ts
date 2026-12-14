/**
 * R61: real branch errors — extraction, classification and the user decision.
 *
 * Before this module a failed branch reached the hub as "分支终态 error" with no
 * provider/model, code, message or retryability. A quota/billing error (or an
 * unsupported model route) is DETERMINISTIC: retrying, silently switching the
 * model, or dispatching the rest of a parallel group can never fix it and may
 * multiply the damage. The rules here are pure so the smoke can drive them
 * without a host:
 *
 * - extract: turn/end.reason { kind, error { code, message } } or a thrown
 *   Error/string, with credentials redacted;
 * - classify: quota / billing / auth / model-route / context are deterministic
 *   and need a user decision; rate-limit / timeout / network / 5xx are
 *   retryable but are NEVER retried automatically by this plugin;
 * - describe: one honest multi-line block for the hub relay;
 * - question: a blocking question with source branch, task, progress,
 *   defaultPlan and actionable options.
 * @module supermemory/model-errors
 */

/** Error families this plugin distinguishes (finite: the panel localizes them). */
export const BRANCH_ERROR_CATEGORIES = [
  'quota',
  'billing',
  'auth',
  'model-route',
  'context',
  'rate-limit',
  'timeout',
  'network',
  'server',
  'aborted',
  'max-tokens',
  'unknown',
] as const

export type BranchErrorCategory = (typeof BRANCH_ERROR_CATEGORIES)[number]

/** Where the failure happened (the five known stages are finite; custom strings pass through). */
export const BRANCH_ERROR_STAGES = [
  'branch-acquire',
  'branch-wake',
  'branch-turn',
  'group-member',
  'group-blocked',
] as const

export type BranchErrorStage = (typeof BRANCH_ERROR_STAGES)[number] | (string & {})

/**
 * Stable keys for a host-SYNTHESIZED failure reason (when the provider shipped no
 * message). The panel localizes `branch.failure.reason.<key>`; client code never
 * regex-guesses the host prose, and an unknown key falls back to `reason`.
 */
export const BRANCH_FAILURE_REASON_KEYS = [
  'resumeWakeFailed',
  'aborted',
  'silent',
  'branchDied',
  'maxTokens',
  'branchError',
  'interrupted',
  'interruptedNoReason',
  'failed',
  'failedNoReason',
] as const

export type BranchFailureReasonKey = (typeof BRANCH_FAILURE_REASON_KEYS)[number]

/** The model route used by the failed turn. */
export interface BranchRoute {
  provider?: string
  model?: string
  reasoningEffort?: string
}

/** Normalized failure facts (all display strings are already redacted/clipped). */
export interface BranchErrorInfo {
  stage: BranchErrorStage
  category: BranchErrorCategory
  /** Adapter/provider error code (e.g. INVALID_REQUEST) when known. */
  code?: string
  /** User-facing message (credentials redacted, ≤1200 chars). */
  message: string
  /** Raw reason text, redacted (≤2000 chars), for evidence. */
  raw?: string
  /** HTTP status parsed from "400: {...}" style messages. */
  httpStatus?: number
  provider?: string
  model?: string
  reasoningEffort?: string
  /** Whether a retry MIGHT succeed; this plugin still never retries by itself. */
  retryable: boolean
  /** Deterministic: retrying/changing nothing cannot help → ask the user. */
  deterministic: boolean
  /** ask-user = blocking question; report = relay only. */
  action: 'ask-user' | 'report'
  /** Turn number when the reason came from turn/end. */
  turn?: number
}

const CATEGORY_LABELS: Readonly<Record<BranchErrorCategory, string>> = Object.freeze({
  quota: '额度/配额用尽',
  billing: '计费/订阅不可用',
  auth: '鉴权失败',
  'model-route': '模型路由不可用',
  context: '上下文/令牌超限',
  'rate-limit': '限流（可恢复）',
  timeout: '请求超时（可恢复）',
  network: '网络错误（可恢复）',
  server: '服务端 5xx（可恢复）',
  aborted: '被中止',
  'max-tokens': '输出达到上限',
  unknown: '未知失败',
})

const STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'branch-acquire': '分支创建前',
  'branch-wake': '分支唤醒时',
  'branch-turn': '分支执行中',
  'group-member': '并行组成员',
  'group-blocked': '并行组后续成员（已停止派发）',
})

/** True when this category needs a user/model decision (never auto-retry). */
export function isDeterministicCategory(category: unknown): boolean {
  return category === 'quota' || category === 'billing' || category === 'auth'
    || category === 'model-route' || category === 'context'
}

/**
 * R61: should a parallel group STOP dispatching after this member?
 * Only a deterministic model/quota/auth/context failure qualifies; a retryable
 * transient error is reported but must not abort the remaining members.
 */
export function groupStopBlock(record: {
  status?: string
  errorCategory?: string
  errorMessage?: string
}): { category: string; message: string } | undefined {
  if (record.status !== 'failed') return undefined
  if (!isDeterministicCategory(record.errorCategory)) return undefined
  return { category: String(record.errorCategory), message: String(record.errorMessage ?? '') }
}

/** Human label for one category. */
export function categoryLabel(category: BranchErrorCategory): string {
  return CATEGORY_LABELS[category] ?? category
}

/** Human label for one stage. */
export function stageLabel(stage: BranchErrorStage): string {
  return STAGE_LABELS[stage] ?? stage
}

/** Remove credentials that adapters sometimes echo back in an error message. */
export function redactSensitive(text: string): string {
  return String(text ?? '')
    // sk-… / sk-proj-… style API keys
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***')
    // Bearer tokens
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    // key=value / key: value pairs for common credential names
    .replace(/((?:api[_-]?key|access[_-]?token|secret|password|authorization)\s*[:=]\s*)[^\s,;]+/gi, '$1***')
}

function clipText(text: string, max: number): string {
  const value = String(text ?? '').trim()
  return value.length <= max ? value : value.slice(0, max - 1) + '…'
}

function stringField(source: unknown, key: string): string | undefined {
  if (!source || typeof source !== 'object') return undefined
  const value = (source as Record<string, unknown>)[key]
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number') return String(value)
  return undefined
}

/** The extracted reason fields, before classification. */
export interface ExtractedReason {
  kind?: string
  code?: string
  message: string
  retryableHint?: boolean
  httpStatus?: number
  turn?: number
  raw: string
}

/**
 * Extract the real failure from a turn/end reason (or any thrown value).
 *
 * Real shape observed in this workspace's branch logs:
 *   { kind: 'error', error: { message: '400: {"message":"…","type":"…"}',
 *     code: 'INVALID_REQUEST' } }
 * A status-prefixed JSON message is unpacked so the hub sees the provider's
 * own sentence, not the HTTP envelope.
 */
export function extractBranchError(reason: unknown): ExtractedReason {
  if (reason === undefined || reason === null) {
    return { message: '（未记录失败原因）', raw: '' }
  }
  if (typeof reason === 'string') {
    return unpackMessage(reason, { raw: redactSensitive(reason) })
  }
  if (reason instanceof Error) {
    const extracted = unpackMessage(reason.message, {
      raw: redactSensitive(reason.stack || reason.message),
      ...(typeof (reason as { code?: unknown }).code === 'string' ? { code: String((reason as { code?: unknown }).code) } : {}),
    })
    return extracted
  }
  if (typeof reason !== 'object') {
    return { message: redactSensitive(String(reason)), raw: redactSensitive(String(reason)) }
  }
  const record = reason as Record<string, unknown>
  const kind = stringField(record, 'kind')
  const turn = typeof record.turn === 'number' ? record.turn : undefined
  const nested = record.error && typeof record.error === 'object' ? record.error as Record<string, unknown> : undefined
  const directMessage = stringField(record, 'message')
  const nestedMessage = nested ? stringField(nested, 'message') : undefined
  const code = nested ? stringField(nested, 'code') : stringField(record, 'code')
  const retryable = typeof record.retryable === 'boolean'
    ? record.retryable
    : typeof nested?.retryable === 'boolean' ? Boolean(nested.retryable) : undefined
  const message = nestedMessage ?? directMessage
    ?? (nested ? safeStringify(nested) : safeStringify(record))
  return unpackMessage(message, {
    ...(kind ? { kind } : {}),
    ...(code ? { code } : {}),
    ...(retryable !== undefined ? { retryableHint: retryable } : {}),
    ...(turn !== undefined ? { turn } : {}),
    raw: redactSensitive(safeStringify(reason)),
  })
}

function safeStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    return typeof text === 'string' ? text : String(value)
  } catch {
    return String(value)
  }
}

function unpackMessage(message: string, base: Omit<ExtractedReason, 'message'>): ExtractedReason {
  const raw = redactSensitive(String(message ?? ''))
  const match = /^\s*(\d{3})\s*:\s*(\{[\s\S]*\})\s*$/.exec(raw)
  if (!match) {
    return { ...base, message: clipText(raw, 1200), raw: base.raw || raw }
  }
  const httpStatus = Number(match[1])
  try {
    const body = JSON.parse(match[2]) as Record<string, unknown>
    const nestedMessage = stringField(body, 'message') ?? stringField(body, 'error_description') ?? raw
    const nestedCode = stringField(body, 'type') ?? stringField(body, 'code')
    return {
      ...base,
      ...(base.code ? {} : nestedCode ? { code: nestedCode } : {}),
      httpStatus: Number.isFinite(httpStatus) ? httpStatus : undefined,
      message: clipText(redactSensitive(nestedMessage), 1200),
      raw,
    }
  } catch {
    return { ...base, httpStatus: Number.isFinite(httpStatus) ? httpStatus : undefined, message: clipText(raw, 1200), raw }
  }
}

/** Lower-cased haystack combining message, code, kind and raw evidence. */
function haystack(input: Pick<ExtractedReason, 'message' | 'code' | 'kind' | 'raw'>): string {
  return [input.message, input.code ?? '', input.kind ?? '', input.raw ?? ''].join(' ').toLowerCase()
}

const QUOTA_RE = /(\bquota\b|\bbilling\b|insufficient|\bcredits?\b|\bbalance\b|subscription|no active .*plan|payment|\b402\b|额度|配额|余额|欠费|套餐|订阅|计费|付费)/
const AUTH_RE = /(invalid.*(api[_-]?key|token|credential)|unauthori[sz]ed|forbidden|\b401\b|\b403\b|permission denied|鉴权|密钥|无权)/
const MODEL_ROUTE_RE = /(model.*(not found|does not exist|not exist|unsupported|not supported|unknown|invalid)|no such model|invalid model|模型.*(不存在|不支持|未知|无效)|provider.*(not found|unknown)|route.*(not found|unsupported))/
const CONTEXT_RE = /(context (length|window)|maximum context|too many tokens|token limit|prompt is too long|上下文.*(超|上限)|超出.*上下文)/
const RATE_RE = /(\b429\b|rate.?limit|too many requests|throttl|限流|频率过高|请求过于频繁)/
const TIMEOUT_RE = /(timeout|timed out|etimedout|deadline exceeded|超时)/
const NETWORK_RE = /(econnreset|econnrefused|enotfound|eai_again|socket hang up|network error|fetch failed|connection (reset|refused|closed)|epipe|网络错误|连接.*(重置|拒绝|关闭))/
const SERVER_RE = /(\b5\d{2}\b|internal server error|service unavailable|bad gateway|gateway timeout|upstream error|服务端错误)/
const ABORT_RE = /(abort|cancel|被中止|已取消)/

/**
 * Classify one extracted failure.
 *
 * Deterministic families (quota/billing/auth/model-route/context) produce a
 * blocking user question; retryable families are reported with retryability
 * but this plugin never retries them automatically.
 */
export function classifyBranchError(input: {
  stage: BranchErrorStage
  extracted: ExtractedReason
  route?: BranchRoute
}): BranchErrorInfo {
  const extracted = input.extracted
  const text = haystack(extracted)
  let category: BranchErrorCategory = 'unknown'
  if (QUOTA_RE.test(text)) category = 'quota'
  else if (AUTH_RE.test(text)) category = 'auth'
  else if (MODEL_ROUTE_RE.test(text)) category = 'model-route'
  else if (CONTEXT_RE.test(text)) category = 'context'
  else if (RATE_RE.test(text)) category = 'rate-limit'
  else if (TIMEOUT_RE.test(text)) category = 'timeout'
  else if (NETWORK_RE.test(text)) category = 'network'
  else if (SERVER_RE.test(text)) category = 'server'
  else if (ABORT_RE.test(text)) category = 'aborted'
  else if (extracted.kind === 'max-tokens') category = 'max-tokens'

  const deterministic = category === 'quota' || category === 'auth'
    || category === 'model-route' || category === 'context'
  const retryable = category === 'rate-limit' || category === 'timeout'
    || category === 'network' || category === 'server'
  return {
    stage: input.stage,
    category,
    ...(extracted.code ? { code: extracted.code } : {}),
    message: extracted.message,
    ...(extracted.raw ? { raw: extracted.raw } : {}),
    ...(extracted.httpStatus !== undefined ? { httpStatus: extracted.httpStatus } : {}),
    ...(input.route?.provider ? { provider: input.route.provider } : {}),
    ...(input.route?.model ? { model: input.route.model } : {}),
    ...(input.route?.reasoningEffort ? { reasoningEffort: input.route.reasoningEffort } : {}),
    retryable,
    deterministic,
    action: deterministic ? 'ask-user' : 'report',
    ...(extracted.turn !== undefined ? { turn: extracted.turn } : {}),
  }
}

/** The route used by the failed turn: last request/header, else model/selection. */
export function routeFromEvents(events: ReadonlyArray<{ type: string; data: unknown }>): BranchRoute | undefined {
  let route: BranchRoute | undefined
  for (const event of events) {
    if (event.type === 'model/selection') {
      const data = event.data as BranchRoute | undefined
      if (data?.provider && data.model) route = {
        provider: data.provider,
        model: data.model,
        ...(data.reasoningEffort ? { reasoningEffort: data.reasoningEffort } : {}),
      }
    } else if (event.type === 'request/header') {
      const header = (event.data as { header?: { config?: BranchRoute } } | undefined)?.header
      const config = header?.config
      if (config?.provider && config.model) route = {
        provider: config.provider,
        model: config.model,
        ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
      }
    }
  }
  return route
}

/** Provider/model/effort display ("unknown" is explicit, never invented). */
export function routeText(info: BranchErrorInfo): string {
  if (info.provider && info.model) {
    return info.provider + '/' + info.model + (info.reasoningEffort ? '（思考强度 ' + info.reasoningEffort + '）' : '')
  }
  return '（日志未记录模型路由）'
}

/** The honest failure block embedded in the hub relay. */
export function describeBranchError(info: BranchErrorInfo): string {
  const lines: string[] = []
  lines.push('真实错误（阶段：' + stageLabel(info.stage) + (info.turn !== undefined ? '，第 ' + info.turn + ' 轮' : '') + '）')
  lines.push('- 模型：' + routeText(info))
  lines.push('- 错误类型：' + categoryLabel(info.category) + (info.code ? '（code ' + info.code + '）' : '') + (info.httpStatus ? ' · HTTP ' + info.httpStatus : ''))
  lines.push('- 错误消息：' + clipText(info.message, 1200))
  lines.push('- 可重试：' + (info.retryable
    ? '是（瞬时错误；本插件仍不会自动重试）'
    : info.deterministic ? '否（确定性错误，原样重试不会恢复）' : '否/未知（不做自动重试）'))
  lines.push('- 已执行动作：' + (info.deterministic
    ? '未自动重试、未自动换模型、未继续派发后续成员；已生成阻塞问题，等待中枢汇总后询问用户。'
    : '未自动重试；已把错误回执送到中枢。'))
  // R61: spell out the ONLY supported follow-ups so the hub does not guess.
  lines.push('- 后续入口：' + (info.deterministic
    ? '用户裁决后用 memory_resume 带 dispatchId + provider/model（可选 reasoningEffort）继续原分支；确定性错误不接受 retrySameModel。'
    : '如需重试，用 memory_resume 带 dispatchId + allowFailed=true + retrySameModel=true（或改模型）。'))
  return lines.join('\n')
}

/** Durable dispatch fields for the error (all optional in the schema). */
export function branchErrorPatch(info: BranchErrorInfo, now = Date.now()): {
  errorStage: string
  errorCategory: string
  errorCode?: string
  errorMessage: string
  errorRetryable: boolean
  errorProvider?: string
  errorModel?: string
  errorAt: number
} {
  return {
    errorStage: String(info.stage),
    errorCategory: info.category,
    ...(info.code ? { errorCode: info.code } : {}),
    errorMessage: clipText(info.message, 2000),
    errorRetryable: info.retryable,
    ...(info.provider ? { errorProvider: info.provider } : {}),
    ...(info.model ? { errorModel: info.model } : {}),
    errorAt: now,
  }
}

/** One-line failure summary for relayText's "结果：分支未成功完成（…）". */
export function failureSummary(info: BranchErrorInfo): string {
  const route = info.provider && info.model ? ' · ' + info.provider + '/' + info.model : ''
  return categoryLabel(info.category) + (info.code ? ' · ' + info.code : '') + route + ' · 阶段 ' + stageLabel(info.stage)
}

/** Inputs for the blocking question (already clipped by questions.ts). */
export interface BranchErrorQuestion {
  title: string
  question: string
  options: string[]
  progress: string
  defaultPlan: string
  severity: 'high'
  blocking: boolean
}

/**
 * Build the blocking decision for one deterministic model failure.
 *
 * Options are intentionally limited to what the mechanism can actually do:
 * change the model (then continue the SAME branch through memory_resume), retry
 * the same model only when the error is retryable, or stop. A deterministic
 * quota/auth/model-route error does not offer "retry same model".
 */
export function branchErrorQuestion(input: {
  info: BranchErrorInfo
  dispatchId: string
  branchSessionId?: string
  task: string
  partial?: string
  canContinue: boolean
}): BranchErrorQuestion {
  const { info } = input
  const route = routeText(info)
  const options: string[] = []
  if (info.deterministic) {
    options.push(input.canContinue ? '修改模型后继续（memory_resume 带 provider/model/reasoningEffort）' : '修改模型后重新派发（memory_dispatch）')
  } else {
    if (input.canContinue) options.push('原模型重试（仅可重试错误；memory_resume allowFailed=true）')
    options.push(input.canContinue ? '修改模型后继续（memory_resume）' : '修改模型后重新派发（memory_dispatch）')
  }
  options.push('停止（保留现场，不重试）')
  const lines = [
    '分支 ' + (input.branchSessionId || '（未创建）') + ' 在「' + stageLabel(info.stage) + '」失败，属于' + categoryLabel(info.category) + '。',
    '模型：' + route,
    '错误码：' + (info.code || '—') + (info.httpStatus ? ' · HTTP ' + info.httpStatus : ''),
    '错误消息：' + clipText(info.message, 900),
    '可重试：' + (info.retryable ? '是（但仍不会自动重试）' : '否（确定性错误）'),
    '影响：' + (info.deterministic ? '不会自动重试/换模型/继续派发后续成员，等待用户裁决。' : '不会自动重试。'),
    '分支任务：' + clipText(input.task, 200),
  ]
  return {
    title: clipText('模型错误需裁决：' + categoryLabel(info.category) + '（' + input.dispatchId + '）', 80),
    question: lines.join('\n'),
    options,
    progress: clipText(input.partial || '（分支没有可保留的完成内容）', 1200),
    defaultPlan: input.canContinue
      ? '保持失败现场不重试；若改用其他模型，用 memory_resume 带 dispatchId + provider/model/reasoningEffort 继续原分支（会携带原任务、已完成部分与错误上下文），避免重复已完成副作用。'
      : '保持失败现场不重试；若改用其他模型，用 memory_dispatch 重新派发（分支从未创建，无法续跑）。',
    severity: 'high',
    blocking: true,
  }
}
