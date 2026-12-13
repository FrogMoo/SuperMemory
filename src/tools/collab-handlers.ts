/**
 * Execution handlers for hub/branch collaboration tools:
 * `memory_resume`, `memory_raise_question`, and `memory_questions`.
 * @module supermemory/tools/collab-handlers
 */
import { questionsForHub, raiseQuestion, renderQuestionList, resolveQuestions } from '../questions.ts'
import { listInterruptedDispatches, renderInterruptedList, resumeDispatch, type ResumeDeps, type ResumeResult } from '../resume.ts'
import { workspaceKeyOf } from '../store.ts'
import type { ToolExec, ToolsDeps } from '../tools.ts'

export async function executeResume(
  deps: ToolsDeps,
  resumeNextAction: string,
  args: {
    dispatchIds?: string[]
    capabilities?: 'read' | 'read-write' | 'full' | 'minimal'
    provider?: string
    model?: string
    reasoningEffort?: string
    allowFailed?: boolean
    retrySameModel?: boolean
  },
  exec: ToolExec,
) {
  const { store } = deps
  try {
    const cwd = exec.agent?.session?.header?.cwd
    if (!cwd) {
      return { status: 'error' as const, items: [], results: [], total: 0, message: '无法确定当前工作区。' }
    }
    const ids = (args.dispatchIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean)
    const resumeDeps: ResumeDeps = { ctx: deps.ctx, store, logger: deps.logger }
    if (ids.length === 0) {
      const views = listInterruptedDispatches(store, { workspaceKey: workspaceKeyOf(cwd) })
      return {
        status: 'listed' as const,
        items: views.map((view) => ({
          dispatchId: view.dispatchId,
          ...(view.topicSetId ? { topicSetId: view.topicSetId } : {}),
          ...(view.topicSetTitle ? { topicSetTitle: view.topicSetTitle } : {}),
          task: view.task,
          branchSessionId: view.branchSessionId,
          branchTitle: view.branchTitle,
          hubSessionId: view.hubSessionId,
          status: view.status,
          interruptedAt: view.interruptedAt,
          ...(view.partial ? { partial: view.partial } : {}),
          ...(view.groupId ? { groupId: view.groupId } : {}),
          ...(view.resumeOf ? { resumeOf: view.resumeOf } : {}),
        })),
        results: [],
        total: views.length,
        message: renderInterruptedList(views),
      }
    }
    const results: ResumeResult[] = []
    const selection = args.provider && args.model
      ? {
          provider: String(args.provider),
          model: String(args.model),
          ...(args.reasoningEffort ? { reasoningEffort: String(args.reasoningEffort) } : {}),
        }
      : undefined
    if ((args.provider && !args.model) || (!args.provider && args.model)) {
      return { status: 'error' as const, items: [], results: [], total: 0, message: 'provider 与 model 必须成对提供。' }
    }
    for (const id of ids) {
      results.push(await resumeDispatch(resumeDeps, id, {
        exec,
        ...(args.capabilities ? { capabilities: args.capabilities } : {}),
        ...(selection ? { model: selection } : {}),
        ...(args.allowFailed ? { acceptFailure: true } : {}),
        ...(args.retrySameModel ? { retrySameModel: true } : {}),
      }))
    }
    const resumed = results.filter((row) => row.status === 'resumed').length
    const status: 'resumed' | 'partial' | 'error' = resumed === results.length
      ? 'resumed'
      : resumed > 0 ? 'partial' : 'error'
    const message = results.map((row, index) =>
      index + 1 + '. ' + (row.status === 'resumed' ? '✅' : '❌') + ' ' + row.dispatchId + '：' + row.message).join('\n')
    return {
      status, items: [], results, total: results.length, message,
      ...(resumed > 0 ? { nextAction: resumeNextAction } : {}),
    }
  } catch (error) {
    deps.logger.warn(`supermemory: memory_resume threw: ${String(error).slice(0, 200)}`)
    return { status: 'error' as const, items: [], results: [], total: 0, message: `续跑异常：${String(error).slice(0, 200)}` }
  }
}

export async function executeRaiseQuestion(
  deps: ToolsDeps,
  args: {
    title: string
    question: string
    options?: string[]
    severity?: 'low' | 'medium' | 'high'
    blocking?: boolean
    progress?: string
    defaultPlan?: string
  },
  exec: ToolExec,
) {
  const sessionId = String(exec.agent?.id ?? '')
  if (!sessionId) return { status: 'error' as const, message: '无法确定当前会话。' }
  try {
    return await raiseQuestion(deps.store, sessionId, args)
  } catch (error) {
    deps.logger.warn(`supermemory: memory_raise_question threw: ${String(error).slice(0, 200)}`)
    return { status: 'error' as const, message: `上交失败：${String(error).slice(0, 200)}` }
  }
}

export async function executeQuestions(
  deps: ToolsDeps,
  args: { status?: 'open' | 'resolved' | 'all'; resolve?: string[]; answer?: string },
  exec: ToolExec,
) {
  const { store } = deps
  const cwd = exec.agent?.session?.header?.cwd
  const sessionId = String(exec.agent?.id ?? '')
  if (!cwd) {
    return { status: 'error' as const, items: [], total: 0, blocking: 0, resolved: 0, message: '无法确定当前工作区。' }
  }
  const workspaceKey = workspaceKeyOf(cwd)
  const wanted = args.status === 'resolved' || args.status === 'all' ? args.status : 'open'
  const resolveIds = (args.resolve ?? []).map((id) => String(id ?? '').trim()).filter(Boolean)
  let resolved = 0
  if (resolveIds.length > 0) {
    const visible = new Set(
      questionsForHub(store, workspaceKey, sessionId || undefined, 'open').map((row) => row.id),
    )
    resolved = await resolveQuestions(store, resolveIds.filter((id) => visible.has(id)), args.answer)
  }
  const rows = questionsForHub(store, workspaceKey, sessionId || undefined, wanted)
  const items = rows.map(({ id, question }) => ({
    id,
    ...(question.dispatchId ? { dispatchId: question.dispatchId } : {}),
    ...(question.topicSetId ? { topicSetId: question.topicSetId } : {}),
    branchSessionId: question.branchSessionId,
    ...(question.branchTask ? { branchTask: question.branchTask } : {}),
    title: question.title,
    question: question.question,
    ...(question.options.length > 0 ? { options: question.options } : {}),
    severity: question.severity,
    blocking: question.blocking,
    ...(question.progress ? { progress: question.progress } : {}),
    ...(question.defaultPlan ? { defaultPlan: question.defaultPlan } : {}),
    status: question.status,
    createdAt: question.createdAt,
  }))
  const listText = renderQuestionList(rows)
  const message = resolved > 0 ? `已标记 ${resolved} 个问题为已解决。\n\n${listText}` : listText
  return {
    status: resolveIds.length > 0 ? 'resolved' as const : 'listed' as const,
    items,
    total: rows.length,
    blocking: rows.filter((row) => row.question.blocking).length,
    resolved,
    message,
  }
}
