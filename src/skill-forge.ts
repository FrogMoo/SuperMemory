/**
 * Skill forge (R45 / R48 / R50 / R52 / R54): public facade.
 *
 * Subdomain layout under `src/skill-forge/`:
 * - `types.ts`    — constants, frontmatter metadata keys, shared interfaces
 * - `naming.ts`   — kebab/hash naming, shell-identity detection, path slugs
 * - `markdown.ts` — frontmatter parse/render, workflow facts, facts-block merge
 * - `storage.ts`  — skill/capability root resolution, atomic I/O, archive, CRUD
 * - `detect.ts`   — repeated-task signal recording, detection, and sync
 *
 * @module supermemory/skill-forge
 */
export {
  SKILL_NAME_RE,
  SKILL_PREFIX,
  SKILL_DESCRIPTION_MAX,
  SKILL_MAX_PER_ROOT,
  SKILL_MIN_SESSIONS,
  SKILL_RECENCY_DAYS,
  SKILL_SIMILARITY_MAX,
  type SkillSourceKind,
  type SkillSource,
  type SkillDraft,
  type ParsedSkill,
  type SkillView,
  type SkillRootInfo,
  type SkillWriteResult,
  type WorkflowFacts,
  type ArchivedCapabilityDoc,
  type DetectTaskOptions,
  type TaskObservationResult,
  type ShellIdentity,
  type ArchivedSkill,
  type SkillArchiveRoot,
  type SkillArchiveResult,
  type CapabilityFacts,
  type CapabilitySkillInput,
  type ArchivedCapabilitySkill,
  type ManualSkillInput,
} from './skill-forge/types.ts'

export {
  shortHash,
  kebabCase,
  isSkillName,
  skillNameForTask,
  isReadableTaskSkillName,
  skillNameForCapability,
  workspaceSkillToken,
  capabilityDocFileName,
  capabilitySkillNames,
  clipDescription,
  skillRowKey,
  taskSignalKey,
  isToolFlowName,
  isToolOrderProse,
  isShellIdentity,
  isShellSkill,
  archiveDirForRoot,
} from './skill-forge/naming.ts'

export {
  parseTaskSamples,
  extractWorkflowFacts,
  workflowFacts,
  taskSkillDescription,
  renderTaskSkillBody,
  renderSkillBody,
  renderSkillMarkdown,
  parseSkillMarkdown,
  skillContentHash,
  FACTS_START,
  FACTS_END,
  renderFactsBlock,
  factsHashOf,
  splitFactsBlock,
  applyFactsBlock,
  bodyHashOf,
  renderCapabilityProse,
  buildCapabilitySkill,
  draftSkillFromManual,
} from './skill-forge/markdown.ts'

export {
  findProjectRoot,
  resolveSkillRoot,
  resolveCapabilityRoot,
  capabilityDocPath,
  findCapabilityDoc,
  readCapabilityDocBody,
  readSkillVersionAt,
  archivedCapabilityDocFiles,
  adoptCapabilityDocVersion,
  archiveCapabilityDoc,
  readSkillFiles,
  findSkillFile,
  persistSkillDraft,
  archiveShellSkills,
  discoverSkillRoots,
  listSkills,
  setSkillEnabled,
  updateSkillDescription,
  bumpSkillUse,
  upsertCapabilitySkill,
  readSkillBody,
  archiveCapabilitySkill,
} from './skill-forge/storage.ts'

export {
  signatureFromSignal,
  draftSkillFromTaskSignal,
  draftSkillFromCapability,
  signalSessionCount,
  detectRepeatedTransactions,
  syncRepeatedTransactions,
  recordTaskObservation,
  persistTaskSkillForSignature,
} from './skill-forge/detect.ts'
