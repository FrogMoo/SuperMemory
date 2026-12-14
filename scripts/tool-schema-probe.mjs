// Standalone diagnostic (NOT a package script): build each tool definition with
// the HOST's defineTool and validate the output schema exactly like
// ctx.tools.register does (assertSupportedJsonSchema), to surface which
// definition is invalid.
//
// The DSH installation is located at runtime — never hard-coded:
//   1. SM_DSH_ANCHOR / DSH_ANCHOR: explicit install root, app.asar path, or any
//      file/dir inside it. When set it is AUTHORITATIVE: if it cannot provide
//      @deepseek-ai/dsh-tools the probe fails instead of silently falling back.
//   2. the running Node executable's install (portable DSH bundles its node).
//   3. the nearest node_modules walking up from the working directory.
//   4. known DeepSeekHarness default roots (LOCALAPPDATA/ProgramFiles plus the
//      historical D:\00 - software location on this workstation).
//   5. an install still packed as `app.asar` is re-entered through its own
//      executable (ELECTRON_RUN_AS_NODE=1), because plain Node cannot read
//      inside an asar archive. If that is impossible the probe fails readably.
// A missing/unreadable installation is a hard, readable failure (exit 1): this
// probe must never print a false pass.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const PACKAGE_NAME = '@deepseek-ai/dsh-tools'
const tried = []

function isFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

function isDir(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

/** Candidate package dirs for a path and every ancestor (an anchor may be deep inside). */
function candidatePackageDirs(start) {
  const out = []
  let dir = resolve(start)
  for (let depth = 0; depth < 12; depth += 1) {
    out.push(join(dir, 'node_modules', '@deepseek-ai', 'dsh-tools'))
    out.push(join(dir, '@deepseek-ai', 'dsh-tools'))
    // DeepSeekHarness layout: <install>\resources\app.asar\dsh\node_modules,
    // so an install-root or app.asar anchor also resolves.
    out.push(join(dir, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-tools'))
    out.push(join(dir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-tools'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}

/** Read one candidate package dir; undefined when it is not the expected package. */
function readPackageDir(dir) {
  const packageFile = join(dir, 'package.json')
  if (!isFile(packageFile)) {
    // A packed app.asar is invisible to plain Node; remember that so the caller
    // can re-enter through the install's own executable instead of failing.
    const packed = packedAsarOf(dir)
    const inAsar = Boolean(packed) && typeof process.versions.electron !== 'string'
    tried.push({
      path: dir,
      reason: inAsar
        ? 'inside app.asar (plain Node cannot read it; run via the DSH executable or an extracted install)'
        : 'missing package.json',
    })
    return undefined
  }
  try {
    const meta = JSON.parse(readFileSync(packageFile, 'utf8'))
    if (meta.name !== PACKAGE_NAME) {
      tried.push({ path: packageFile, reason: 'package name is ' + String(meta.name) })
      return undefined
    }
    const main = typeof meta.main === 'string' && meta.main ? meta.main : 'lib/index.js'
    const entry = join(dir, main)
    if (!isFile(entry)) {
      tried.push({ path: entry, reason: 'package main is missing' })
      return undefined
    }
    return { dir, entry, version: String(meta.version ?? '?') }
  } catch (error) {
    tried.push({ path: packageFile, reason: 'unreadable: ' + String(error?.message ?? error) })
    return undefined
  }
}

/** Known install roots of this workstation (best-effort; missing dirs are fine). */
function defaultRoots() {
  const roots = []
  const localAppData = process.env.LOCALAPPDATA
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']
  if (localAppData) roots.push(join(localAppData, 'Programs', 'DeepSeekHarness', 'resources', 'app.asar', 'dsh'))
  if (programFiles) roots.push(join(programFiles, 'DeepSeekHarness', 'resources', 'app.asar', 'dsh'))
  if (programFilesX86) roots.push(join(programFilesX86, 'DeepSeekHarness', 'resources', 'app.asar', 'dsh'))
  roots.push('D:\\00 - software\\DeepSeekHarness\\resources\\app.asar\\dsh')
  roots.push('/Applications/DeepSeekHarness.app/Contents/Resources/app.asar/dsh')
  return roots
}

/** Locate the host package: explicit env anchor wins, otherwise auto-discovery. */
function locatePackage() {
  const anchor = [process.env.SM_DSH_ANCHOR, process.env.DSH_ANCHOR]
    .map((value) => String(value ?? '').trim())
    .find(Boolean)
  if (anchor) {
    const start = isDir(anchor) ? anchor : dirname(anchor)
    for (const dir of candidatePackageDirs(start)) {
      const found = readPackageDir(dir)
      if (found) return found
    }
    return { error: 'SM_DSH_ANCHOR/DSH_ANCHOR 指向的安装里没有可用的 ' + PACKAGE_NAME + '（锚点 ' + anchor + '，从 ' + start + ' 向上查找）' }
  }
  const roots = [dirname(process.execPath), process.cwd(), ...defaultRoots()]
  const seen = new Set()
  for (const root of roots) {
    if (!root) continue
    for (const dir of candidatePackageDirs(root)) {
      const key = dir.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const found = readPackageDir(dir)
      if (found) return found
    }
  }
  return { error: '找不到可用的 DSH 安装（' + PACKAGE_NAME + '）' }
}

function reportLookupFailure(message) {
  console.error('tool-schema-probe: ' + message)
  console.error('已尝试（最多显示 20 条）：')
  for (const item of tried.slice(0, 20)) {
    console.error('  - ' + item.path + ' :: ' + item.reason)
  }
  if (tried.length > 20) console.error('  … 另有 ' + (tried.length - 20) + ' 条')
  console.error('修复：把 DSH 安装根、app.asar 或其中任意路径设给 SM_DSH_ANCHOR 后重跑。')
  process.exit(1)
}

/** The `app.asar` path an install root points into, or undefined. */
function packedAsarOf(root) {
  const marker = String(root).toLowerCase().indexOf('.asar')
  if (marker < 0) return undefined
  const asarPath = String(root).slice(0, marker + '.asar'.length)
  try { return statSync(asarPath).isFile() ? asarPath : undefined } catch { return undefined }
}

/** Executables of an install root, preferring the DeepSeekHarness launcher. */
function listExecutables(dir) {
  try {
    return readdirSync(dir)
      .filter((name) => /\.exe$/i.test(name))
      .sort((a, b) => Number(/deepseek|harness/i.test(b)) - Number(/deepseek|harness/i.test(a)))
  } catch {
    return []
  }
}

/**
 * Re-enter this script through the install's own executable.
 *
 * Plain Node cannot read inside an `app.asar` archive (Electron patches `fs`),
 * so an install that is still packed can only be probed from its own runtime:
 * `ELECTRON_RUN_AS_NODE=1 <install>.exe <script>` runs the script with an
 * asar-aware fs. Returns only when no packed install is found.
 */
function reexecThroughInstall() {
  if (process.env.SM_DSH_PROBE_REEXEC) return
  if (typeof process.versions.electron === 'string') return
  const candidates = []
  const explicitExe = String(process.env.SM_DSH_EXE ?? '').trim()
  if (explicitExe) candidates.push(explicitExe)
  for (const root of defaultRoots()) {
    const asarPath = packedAsarOf(root)
    if (!asarPath) continue
    const installRoot = dirname(dirname(asarPath))
    for (const name of listExecutables(installRoot)) candidates.push(join(installRoot, name))
  }
  const exe = candidates.find(isFile)
  if (!exe) return
  console.log('tool-schema-probe: 安装仍是 app.asar 包，改用安装自身的可执行文件读取宿主模块（ELECTRON_RUN_AS_NODE=1）：' + exe)
  const child = spawnSync(exe, [process.argv[1], ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SM_DSH_PROBE_REEXEC: '1' },
  })
  process.exit(child.status ?? 1)
}

const explicitAnchor = [process.env.SM_DSH_ANCHOR, process.env.DSH_ANCHOR]
  .map((value) => String(value ?? '').trim())
  .find(Boolean)
const located = locatePackage()
if (!located || located.error) {
  // The explicit anchor is authoritative (a bad anchor must fail, not silently
  // fall back), but a packed app.asar is unreadable to plain Node wherever it
  // was found — including under an anchor — so re-enter through the install's
  // own executable before declaring the host missing.
  const sawPackedAsar = tried.some((item) => /inside app\.asar/.test(item.reason))
  if (!explicitAnchor || sawPackedAsar) reexecThroughInstall()
  reportLookupFailure(String(located?.error ?? '定位失败'))
}

let tools
try {
  tools = await import(pathToFileURL(located.entry).href)
} catch (error) {
  reportLookupFailure('已定位 ' + located.dir + '，但加载失败：' + String(error?.message ?? error))
}

if (typeof tools.defineTool !== 'function' || typeof tools.assertSupportedJsonSchema !== 'function') {
  reportLookupFailure('已加载 ' + located.entry + '，但它没有导出 defineTool/assertSupportedJsonSchema（宿主版本不兼容）')
}

console.log('host: ' + PACKAGE_NAME + '@' + located.version + ' (' + located.dir + ')')
console.log('defineTool:', typeof tools.defineTool, '| assertSupportedJsonSchema:', typeof tools.assertSupportedJsonSchema)

const cases = {
  memory_remember: () => tools.defineTool({
    name: 'memory_remember',
    description: 'x',
    parameters: {
      text: { type: 'string', required: true, description: 't' },
      key: { type: 'string', description: 'k' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['stored', 'updated', 'conflict', 'duplicate'], required: true },
          memoryId: { type: 'string' },
          message: { type: 'string', required: true },
          conflict: {
            type: 'object',
            properties: {
              memoryId: { type: 'string', required: true },
              text: { type: 'string', required: true },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
      render: () => [{ type: 'text', text: '' }],
    },
    execute: async () => ({}),
  }),
  memory_topicsets: () => tools.defineTool({
    name: 'memory_topicsets',
    description: 'x',
    parameters: { topicSetId: { type: 'string', description: 'id' } },
    output: {
      schema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                branches: { type: 'integer', required: true },
                model: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          total: { type: 'integer', required: true },
        },
        additionalProperties: false,
      },
      render: () => [{ type: 'text', text: '' }],
    },
    execute: async () => ({}),
  }),
  memory_dispatch: () => tools.defineTool({
    name: 'memory_dispatch',
    description: 'x',
    parameters: {
      task: { type: 'string', required: true, description: 't' },
      topicSetId: { type: 'string', description: 'id' },
      mode: { type: 'string', enum: ['auto', 'continue', 'fork', 'new'], description: 'm' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['dispatched', 'error'], required: true },
          dispatchId: { type: 'string' },
          branchSessionId: { type: 'string' },
          topicSetId: { type: 'string' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: () => [{ type: 'text', text: '' }],
    },
    execute: async () => ({}),
  }),
  memory_set_model: () => tools.defineTool({
    name: 'memory_set_model',
    description: 'x',
    parameters: {
      topicSetId: { type: 'string', description: 'id' },
      branchSessionId: { type: 'string', description: 'id' },
      provider: { type: 'string', description: 'p' },
      model: { type: 'string', description: 'm' },
      reasoningEffort: { type: 'string', description: 'e' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['applied', 'catalog', 'error'], required: true },
          applied: { type: 'string' },
          live: { type: 'boolean' },
          catalog: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                provider: { type: 'string', required: true },
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
          },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: () => [{ type: 'text', text: '' }],
    },
    execute: async () => ({}),
  }),
}

let failures = 0
for (const [name, build] of Object.entries(cases)) {
  try {
    const definition = build()
    tools.assertSupportedJsonSchema(definition.output.schema)
    console.log(`OK   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${name} :: ${String(error?.message ?? error).slice(0, 300)}`)
  }
}

if (failures > 0) {
  console.error('tool-schema-probe: ' + failures + ' 个输出 schema 校验失败')
  process.exit(1)
}
console.log('tool-schema-probe: all ' + Object.keys(cases).length + ' definitions passed')
