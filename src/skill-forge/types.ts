/**
 * Skill forge shared constants and type definitions.
 * @module supermemory/skill-forge/types
 */
import type { TaskSignature } from '../task-signature.ts'

/** Kebab-case contract enforced by the host skill registry. */
export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Every generated skill carries this prefix (panel/list filter, safe namespace). */
export const SKILL_PREFIX = 'sm-'

/** DSH session catalog description bound (dsh-tool-skill catalogDescriptionMaxLength). */
export const SKILL_DESCRIPTION_MAX = 500

/** Changelog bound (newest first), same spirit as capabilities. */
export const SKILL_CHANGELOG_MAX = 20

/**
 * Per-root growth cap for AUTO-generated skills (manual register bypasses it).
 * R48 tightened it from 12 to 8: the catalog is routing attention, and a busy
 * workspace must earn each entry with a repeated TASK, not a sliding window.
 */
export const SKILL_MAX_PER_ROOT = 8

/** Same task must recur in at least this many distinct sessions/dispatches. */
export const SKILL_MIN_SESSIONS = 2

/** Only recent task signatures auto-create/auto-update (time decay). */
export const SKILL_RECENCY_DAYS = 30

/** A draft this similar (name tokens) to an existing skill is a near-duplicate. */
export const SKILL_SIMILARITY_MAX = 0.85

/**
 * Where this skill record came from.
 * - task: repeated TASK (R48, the only auto path);
 * - capability: repeated executable capability (sm-cap-*);
 * - manual: memory_toolize register (never touched by automation);
 * - sequence: legacy R45 tool-sequence shells (readable for cleanup only).
 */
export type SkillSourceKind = 'task' | 'capability' | 'manual' | 'sequence'

export interface SkillSource {
  kind: SkillSourceKind
  /** Durable signal / capability key the draft was derived from. */
  key?: string
  /** Human-readable task label, e.g. `修复 skill-forge`. */
  label: string
  /** How many times the TASK was observed. */
  occurrences: number
  /** How many distinct sessions/dispatches the task was observed in. */
  sessions?: number
}

/** One human-editable skill draft (rendered to SKILL.md). */
export interface SkillDraft {
  name: string
  title: string
  /** Catalog routing description: short, specific, "when to use". */
  description: string
  /** Optional extra routing guidance (frontmatter whenToUse). */
  whenToUse?: string
  tags: string[]
  /** Markdown body WITHOUT YAML frontmatter. */
  body: string
  source: SkillSource
  /** Stable task signature key (`fix/skill-forge`); absent for manual/capability. */
  taskKey?: string
  /** Facts rendered into the body (kept for assertions / manual register). */
  facts?: {
    commands: string[]
    files: string[]
    patterns: string[]
    taskTexts?: string[]
    commandCounts?: Array<{ command: string; count: number }>
    fileCounts?: Array<{ file: string; count: number }>
  }
}

/** Frontmatter + body parsed back from one SKILL.md. */
export interface ParsedSkill {
  name: string
  description: string
  whenToUse?: string
  enabled: boolean
  version: number
  updatedAt: number
  source?: string
  occurrences: number
  /** Task signature this file was generated from (R48 merge/dedupe key). */
  taskKey?: string
  /** Hash of the generated body we last wrote (detects human edits). */
  renderedHash?: string
  /** R50: hash of the prose (facts block excluded) and of the facts block. */
  bodyHash?: string
  factsHash?: string
  changelog: string[]
  body: string
}

/** One row the panel renders. */
export interface SkillView {
  name: string
  title: string
  description: string
  whenToUse?: string
  version: number
  useCount: number
  enabled: boolean
  status: 'active' | 'retired'
  path: string
  source?: string
  occurrences: number
  updatedAt: number
  changelog: string[]
}

export interface SkillRootInfo {
  root: string
  /** project = <git root>/.dsh/skills (rank 100, workspace-scoped). */
  scope: 'project' | 'user'
  /** user scope is shared by every workspace → names carry a workspace token. */
  shared: boolean
  /** R52: workspace token when the capability root is under <DSH_HOME>/capabilities. */
  token?: string
  note: string
}

export interface SkillWriteResult {
  status: 'created' | 'updated' | 'unchanged' | 'preserved' | 'error'
  name: string
  version: number
  path?: string
  message: string
}

/** Reserved frontmatter keys (host ignores unknown metadata keys). */
export const META = {
  version: 'sm-version',
  updatedAt: 'sm-updated-at',
  source: 'sm-source',
  occurrences: 'sm-occurrences',
  taskKey: 'sm-task-key',
  renderedHash: 'sm-rendered-hash',
  changelog: 'sm-changelog',
  enabled: 'sm-enabled',
  // R50 统一能力：事实块哈希与散文哈希（行级也镜像，用于检测人工编辑）。
  bodyHash: 'sm-body-hash',
  factsHash: 'sm-facts-hash',
} as const

/** Rich facts used by the body, all derived from recorded samples. */
export interface WorkflowFacts {
  commands: string[]
  files: string[]
  patterns: string[]
  taskTexts: string[]
  commandCounts: Array<{ command: string; count: number }>
  fileCounts: Array<{ file: string; count: number }>
  commandFamilies: string[]
}

export interface ArchivedCapabilityDoc {
  root: string
  name: string
  from: string
  archivePath: string
  archivedAt: number
  reason: string
}

/** Options shared by detection and the boot/runtime sweep. */
export interface DetectTaskOptions {
  threshold: number
  capabilityThreshold?: number
  /** Distinct sessions/dispatches required (default SKILL_MIN_SESSIONS). */
  minSessions?: number
  /** Recency window; stale signatures never auto-create or auto-update. */
  recencyDays?: number
  now?: number
  sharedToken?: string
  /** Existing skill files under the target root (near-duplicate rejection). */
  root?: string
}

export interface TaskObservationResult {
  signature: TaskSignature
  key: string
  count: number
  sessions: number
  /** True when threshold + cross-session requirements are both met. */
  crossed: boolean
}

/** R51: any identity shape that can identify a tool-order shell. */
export interface ShellIdentity {
  name?: string | undefined
  description?: string | undefined
  source?: string | undefined
  /** SKILL.md body (catches capability faces rewritten by R50). */
  body?: string | undefined
}

export interface ArchivedSkill {
  root: string
  name: string
  from: string
  archivePath: string
  version: number
  description: string
  archivedAt: number
  reason: string
}

export interface SkillArchiveRoot {
  root: string
  scanned: number
  archived: number
  skippedManual: number
  skippedOther: number
}

export interface SkillArchiveResult {
  archived: ArchivedSkill[]
  roots: SkillArchiveRoot[]
  totalScanned: number
  totalArchived: number
  dryRun: boolean
}

/** One capability's fact block content (all fields optional; absent = 待补充). */
export interface CapabilityFacts {
  /** 入口命令（可执行能力）。 */
  entry?: string
  /** 适用范围目录。 */
  scope?: string
  /** 预演参数。 */
  dryRunArg?: string
  /** 真实执行是否写远端/改状态。 */
  writeConfirm?: boolean
  /** 验证命令（来自真实样本或能力文档）。 */
  verify?: string[]
  /** 涉及文件（文档/技能文件/样本里真实出现的文件）。 */
  files?: string[]
  /** 失败坑（来自 changelog/健康信号/真实样本）。 */
  pitfalls?: string[]
  /** 历史命令（知识草稿来自重复任务时）。 */
  commands?: string[]
}

/** Draft/definition shape consumed by the unified capability knowledge face. */
export interface CapabilitySkillInput {
  /** Logical capability name, e.g. git-sync-supermemory. */
  name: string
  title: string
  description: string
  entry?: string
  entryDraft?: string
  scope?: string
  doc?: string
  dryRunArg?: string
  writeConfirm?: boolean
  runnable?: boolean
  taskKey?: string
  tags?: string[]
  source?: string
  version?: number
  routeNote?: string
  /** Extra facts from real samples (commands/files/verification/pitfalls). */
  facts?: CapabilityFacts
}

/** One archived capability skill directory. */
export interface ArchivedCapabilitySkill {
  root: string
  name: string
  from: string
  archivePath: string
  archivedAt: number
  reason: string
}

/** Register input for a manual skill (memory_toolize register without entry). */
export interface ManualSkillInput {
  name: string
  title?: string
  description: string
  whenToUse?: string
  body?: string
  tags?: string[]
}
