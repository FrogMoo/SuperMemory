/**
 * Pure naming, hashing, description clamping, and shell-identity checks for
 * skills and capability knowledge faces.
 * @module supermemory/skill-forge/naming
 */
import { looksLikeToolFlowName, type TaskSignature } from '../task-signature.ts'
import {
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_RE,
  SKILL_PREFIX,
  type ParsedSkill,
  type ShellIdentity,
} from './types.ts'

/** Short deterministic hash (FNV-1a, base36) for stable names. */
export function shortHash(text: string, length = 6): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(Math.max(1, Math.min(8, length)), '0').slice(0, length)
}

/** Lower-case ASCII slug; empty when the source has no ASCII letters/digits. */
export function kebabCase(text: string, max = 40): string {
  const slug = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (slug.length <= max) return slug
  const cut = slug.slice(0, max)
  const boundary = cut.lastIndexOf('-')
  return (boundary > 0 ? cut.slice(0, boundary) : cut).replace(/-+$/g, '')
}

/** Clamp a name to the host's 64-ish practical bound without splitting a word. */
export function clampName(name: string, max = 64): string {
  if (name.length <= max) return name
  const cut = name.slice(0, max)
  const boundary = cut.lastIndexOf('-')
  return (boundary > 0 ? cut.slice(0, boundary) : cut).replace(/-+$/g, '')
}

/** True when the name satisfies the host's kebab-case contract. */
export function isSkillName(name: string): boolean {
  return SKILL_NAME_RE.test(name) && name.startsWith(SKILL_PREFIX)
}

/** `sm-<verb>-<object>` — stable for one repeated TASK (never a tool flow). */
export function skillNameForTask(signature: TaskSignature, sharedToken?: string): string {
  const base = 'sm-' + (sharedToken ? sharedToken + '-' : '') + signature.nameBase
  return clampName(kebabCase(base, 64), 64)
}

/**
 * Readability gate: a task skill name must talk about an OBJECT, not a tool
 * flow. Legacy shells (`sm-flow-bash-bash-…`) and names built only from tool
 * words are rejected outright.
 */
export function isReadableTaskSkillName(name: string): boolean {
  if (!isSkillName(name)) return false
  if (looksLikeToolFlowName(name)) return false
  const body = name.replace(/^sm-/, '').replace(/^ws[a-z0-9]{5}-/, '')
  const segments = body.split('-').filter(Boolean)
  return segments.length >= 2 && segments.some((segment) => segment.length >= 3)
}

/** `sm-cap-<capability-name>` — stable for one capability registration. */
export function skillNameForCapability(name: string, sharedToken?: string): string {
  const slug = kebabCase(name, 32) || 'capability'
  return clampName('sm-' + (sharedToken ? sharedToken + '-cap-' : 'cap-') + slug)
}

/** Name token that keeps the shared user-level skill dir workspace-isolated. */
export function workspaceSkillToken(workspaceKey: string): string {
  return 'ws' + shortHash(workspaceKey, 5)
}

/** File name of one capability's knowledge face (never SKILL.md). */
export function capabilityDocFileName(name: string): string {
  const slug = kebabCase(String(name ?? '').replace(/^sm_cap_|^sm_composite_|^sm-/, ''), 60) || 'capability'
  return slug + '.md'
}

/** `git-sync-supermemory` → skill `sm-git-sync-supermemory`, tool `sm_cap_git_sync_supermemory`. */
export function capabilitySkillNames(name: string): { skillName: string; toolName: string } {
  const slug = kebabCase(String(name ?? '').replace(/^sm_cap_|^sm_composite_|^sm-/, ''), 40) || 'capability'
  return { skillName: 'sm-' + slug, toolName: 'sm_cap_' + slug.replace(/-/g, '_') }
}

/** Description clamp shared by the catalog and the panel. */
export function clipDescription(text: string, max = SKILL_DESCRIPTION_MAX): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return flat.slice(0, Math.max(1, max - 1)).replace(/[\s,，;；]\S*$/, '') + '…'
}

/** Durable row key for one generated skill. */
export function skillRowKey(workspaceKey: string, name: string): string {
  return 'ws/' + workspaceKey + '/skill/' + name
}

/** Durable signal key for one task signature. */
export function taskSignalKey(workspaceKey: string, signatureKey: string): string {
  return 'ws/' + workspaceKey + '/task/' + signatureKey
}

/** Format one changelog entry line. */
export function versionLine(version: number, note: string): string {
  return 'v' + version + ': ' + note
}

/**
 * R51: names minted from a tool ORDER (R45 legacy): sm-flow-*, sm-tool-*,
 * sm-ws<token>-flow-*. Accepts the logical form without the sm- prefix too,
 * because capability records normalise names that way.
 */
export function isToolFlowName(name: string | undefined): boolean {
  return /^(?:sm-)?(?:ws[a-z0-9]{4,10}-)?(?:flow|tool)(?:-|$)/.test(String(name ?? '').trim().toLowerCase())
}

/** R51: the R45 shell prose signature (tool order, no business object). */
export function isToolOrderProse(text: string | undefined): boolean {
  const value = String(text ?? '')
  return /当任务需要按/.test(value) && /的顺序反复处理同类改动/.test(value)
}

/**
 * R51 shell identity — survives R50's knowledge-face rewrite.
 *
 * R50's migration refreshed EVERY migrated row's SKILL.md, overwriting
 * `sm-source: sequence` with `sm-source: capability`; the old detector (source
 * only) then treated the shell as a fresh knowledge unit. Detection therefore
 * also keys on the generated name and the tool-order prose, both of which the
 * rewrite preserves.
 */
export function isShellIdentity(identity: ShellIdentity): boolean {
  if (String(identity.source ?? '') === 'sequence') return true
  if (isToolFlowName(identity.name)) return true
  if (isToolOrderProse(identity.description)) return true
  return isToolOrderProse(identity.body)
}

/**
 * Legacy shell detection (R48 cleanup, hardened in R51): an auto-generated
 * skill whose NAME or DESCRIPTION is just a tool order. Human/manual skills are
 * only reclassified when the NAME itself is a tool order — a body quote of the
 * shell template never archives a human file.
 */
export function isShellSkill(parsed: ParsedSkill): boolean {
  if (parsed.source === 'manual' && !isToolFlowName(parsed.name) && !isToolOrderProse(parsed.description)) return false
  return isShellIdentity({ name: parsed.name, description: parsed.description, source: parsed.source, body: parsed.body })
}

/** Archive directory is a SIBLING of the skill root: <root>-archive. */
export function archiveDirForRoot(root: string): string {
  return root + '-archive'
}
