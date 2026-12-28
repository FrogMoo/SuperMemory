# CHANGELOG

本仓库采用[语义化版本](https://semver.org/lang/zh-CN/)。首个正式 Release 之前的所有开发轮次（R1–R31，2026-11-16 → 2026-11-23）合并计入 `v1.0.0`。

## [1.10.0] - 2026-12-28

发布轮（minor）：**DSH 0.4.0-alpha.1 / 0.4.0-rc.1 兼容适配**，同时修复会话永久删除时的句柄释放与运行态清理、插件禁用后的客户端 UI 残留、原生新会话的默认模型与标签页打开行为。**包名、15 个模型可见工具、`sm_cap_*` 命名、存储域 `supermemory` v2 与 domain version 均不变，无 schema 迁移、无数据迁移。** 上一发布 `v1.9.0`（commit `6f846ab`）保持不变。

### DSH 0.4 兼容适配

- **`engines.dsh` 扩展**：`>=0.2.0 <0.5.0-0`（支持 0.2.x / 0.3.x / 0.4.x，含 `0.4.0-alpha.1` / `0.4.0-rc.1`；上界 `-0` 排除 0.5.0 预发布），仍保留对 0.2/0.3 的兼容路径。
- **分支 fork**（`src/dispatch.ts`）：DSH 0.4+ 改为 `parent.session.readonlyView().fork(childId, { at: openTurnStartSeq - 1, meta })` + `ctx.agents.createFromData()`（不再向 `ctx.agents.create()` 传已移除的 `seed` / `inheritedEventCount` / `isSeeded`）；空闲父分支（`openTurnStartSeq === null` 且已有已结束回合）以 `session.seq` 或 `persistedEventCount` 作为边界；`cut <= 0` 时跳过并告警，不调用负数 seq；`createFromData` 传 `mode: 'create'`（0.3 兼容，0.4 忽略）；0.2 宿主保留原持久化日志播种回退路径。
- **Workspace 身份**（`src/workspace.ts`、`src/panel/sessions.ts`、`src/client/*`）：DSH 0.4 的多个 Workspace 可共享同一主目录，路径不再是唯一身份；分支归属按 `explicit workspaceId` → `resolveBySession(parentSessionId)` → `resolveByPath` 顺序判定，显式 ID 找不到或父工作区 attach 失败时不再回退到路径猜测；`unarchiveLegacyBranches` 扫描 `findByMainDirectory()` 的全部 Workspace；面板工作区选择/记忆持久化按 `workspaceId`（兼容旧 `id`/路径），`resolveWorkspaceSelection` / `resolveSelectedWorkspaceKey` / `recentWorkspaceOf` 镜像 DSH 0.4 `WorkspaceSnapshot`（无 `activeId`）。
- **Web 管理台路由**（`src/webui.ts`）：DSH 0.4 `WebServer` 的 route 默认 `auth: 'required'`，插件自己的 `/supermemory?k=` / `x-sm-key` 门禁会被宿主提前拒绝；改为以 `auth: 'anonymous'` 注册，仍由插件自己的每启动令牌 gate 校验。
- **结构化的宿主服务读取**（`src/services.ts`、`src/observe.ts`、`src/reconcile.ts`、`src/resume.ts`、`src/maintenance.ts`、`src/dispatch.ts`）：新增 `sessionPersistenceOf(ctx)` / `SessionPersistenceHandleLike` 结构读取，避免 DSH 0.4 类型基线中的 `SessionPersistence` / `workspaceRegistry` 声明与插件模块扩展冲突（TS2717）；移除 `workspaceRegistry` / `sessionPersistence` 的重复本地声明。
- **类型基线**（`src/source.ts`、`tsconfig.json`）：`@deepseek-ai/dsh-llm` 的模块扩展改挂 `@deepseek-ai/dsh-llm/types`，tsconfig 增加对应 paths 映射，兼容 0.2.2 与 0.4 的 `MessageSourceMap` 位置。
- **工具目录与能力档位**（`src/hub-policy.ts`、`src/capabilities.ts`）：`cordis_inspect` 取代 `cordis_inspect_list` / `cordis_inspect_query`；`workflow`、`ralph` 退役；`HUB_EXECUTION_TOOLS` 增加 `session_send_message`、`load_workspace_dependencies`；`minimal` / `read` / `read-write` 拒绝 `plugin_manager`，`read` 另拒 `session_send_message`、`load_workspace_dependencies`，`minimal` 补齐 `cordis_inspect` 与只读会话历史五工具；`inferHubToolSource` 仅把经核实的只读 `session_*` 会话历史族归入「会话历史（只读）」，写类 `session_send_message` 归宿主内置/未归属并标风险。

### 会话生命周期与清理（DSH 0.4.0-rc.1）

- **句柄追踪与释放**（新增 `src/owned-handles.ts`、`src/session-cleanup.ts`）：插件创建/恢复的中枢、话题集会话与面板聊天句柄统一登记，`workspace/session-stop` 先取消运行中 Agent 并 dispose，确保宿主可以获取持久化写锁完成永久删除；`agent/disposed` 安全移除已释放的句柄引用。
- **永久删除级联清理**：监听 `workspace/session-deleted`（兼容 `{ sessionIds }` 与 `{ sessionId }` 载荷），清理 `hubs`、`sessionTitles`、`routing`、`hotcache`、`topicsets.members`、`dispatches`、`outbox`、`questions`、`signals` 与待修复标题标记；**保留** `memories`、`episodes`、`requirements`、能力与话题集定义等持久知识。删除中枢但分支仍存活时保留分支派发台账、解除 `hubSessionId` 关联；已解绑分支不再写入永不投递的 outbox，`releasableBranches` 不受孤儿 outbox 阻塞。
- **失败/中断分支的部分成果**（`src/schema.ts`、`src/observe.ts`、`src/panel/sessions.ts`）：`dispatches.partialSummary`（optional）在分支失败或中断时持久化有界已完成输出，即使没有 outbox / episode 行，分支详情也能显示「已完成部分」；`getBranchDetail` 优先读取该字段并回退到原 outbox/episode 来源。
- **跟进分支不级联删除**（`src/panel/sessions.ts`）：`followupTopicSet` 新建分支保持 `origin: 'side'`，但不再设置 `parentSession`，避免被 DSH 0.4 的 `collectDeletionSet` 随旧根会话永久删除；分支归属优先使用父会话所在 Workspace。

### 客户端与默认模型

- **插件启停联动**（新增 `src/client/plugin-state.ts`、`src/client/index.ts`、`src/panel/descriptors.ts`）：宿主新增轻量 `ping` 面板方法；浏览器端按宿主连通性（3s 活跃 / 5s 非活跃探测 + 传输失败快速重探）整体挂载/卸载所有客户端 UI 面（侧栏入口、面板、会话徽标、新会话拦截、聊天卡片、右侧栏标签与页头按钮）；禁用期间清零徽标缓存、隐藏各组件；重新启用后自动恢复；客户端 fiber 释放时卸载 remote 与全部 slot/service 句柄。
- **全局「新建会话」**（`src/client/open-dispatch.ts`、`src/client/new-session.tsx`）：仅拦截全局新建会话控件（锚定可访问名并剥离快捷键提示，跳过工作区/会话列表与会话视图内部、各 Workspace 的「在…中新建会话」及聊天卡片）；创建中枢后直接 `openSession(id)` 打开新对话标签页，失败时回退到 SuperMemory 面板并展示回执；防重复点击并让新中枢徽标失效缓存。
- **原生新会话的默认模型**（`src/model-resolve.ts`、`src/index.ts`、`src/panel/sessions.ts`）：`attachDefaultModelOnCreate` 监听 `agent/created`（`source: 'startup'`），对非分支/非 side 的顶层对话标签页应用 SuperMemory 工作区默认模型，已有 `model/selection` 记录或显式选择不同于宿主默认的模型保持不动；插件自己创建中的会话通过 `markPluginCreatedSession` 跳过，`ensureAgentModel` 新增 `force` 供新建会话显式落选择。
- **新会话入口与 UI 细节**：`openSession` 现在返回布尔值，缺失 `uiWorkspace` 时返回 `false` 触发面板回退；面板工作区选择器回显精确 `workspaceId`；新会话/工作区持久化读写 `sm-panel-ws-id`（兼容旧 `sm-panel-ws`）；`src/client/chat-card.tsx`、`session-badge.tsx`、`right-sidebar.tsx` 在插件非活跃时返回空并取消无效请求。

### 测试与文档

- `scripts/mechanism-smoke.mjs`：新增 DSH 0.4.0-alpha.1 兼容回归（fork/`createFromData`/`auth: 'anonymous'`/Workspace 身份/工具目录）与 DSH 0.4.0-rc.1 审计修复回归（session-stop 释放句柄、session-deleted 清理并保留持久知识、解绑 outbox、部分成果保存、`followupTopicSet` 不级联、空闲/运行中父分支 fork）等。
- `scripts/client-sim-smoke.mjs`：新增真实 DSH 0.4 宿主形态（`remote:supermemoryPanel`、无 `activeId` 的 `WorkspaceSnapshot`、共享目录 `workspaceId`）与客户端启停、新会话打开标签页、默认模型应用/保留、插件状态订阅等回归。
- `scripts/core-smoke.mjs` / `scripts/webui-live-check.mjs`：同步 `engines.dsh` 与新的宿主形态断言。
- 文档：README / INSTALL / `docs/architecture.md` / `docs/release.md` 同步 1.10.0、`engines.dsh >=0.2.0 <0.5.0-0` 与升级说明；`docs/release.md` 明确 0.4.x 包含在兼容口径内。

### 发布方式

- 单条发布提交 + 附注 tag `v1.10.0`；`pnpm git:sync` 双推（GitHub 首位 + Gitee）的 `main` 与 tag 一致。
- GitHub：**source-only** Release（`assets` 为空，不上传自建 zip/tgz）。
- npm：`npm stage publish --access public` 后由账号持有人以 2FA/OTP 执行 `npm stage approve <id>`；OTP 不落盘、不回显。

## [1.9.0] - 2026-12-16

发布轮（minor）：DSH **0.3.0-rc.2** 适配收尾——上一轮 10 项审查问题全部修复，并在真实验证（插件重载 + 多次完整重启、能力档位限制、`installModelSelection`、restore 探针）中再发现并修复 2 个缺陷；新增 DSH 0.3.0-rc.2 类型基线（`tsconfig.dsh03.json` + `_dsh_src/` vendored 类型包）。**包名、15 个模型可见工具、`sm_cap_*` 命名、存储域 `supermemory` v2 与 domain version 均不变，无 schema 迁移、无数据迁移。** 上一发布 `v1.8.0`（commit `156c2db`）保持不变。

### DSH 0.3.0-rc.2 适配与修复

- **能力档位收紧**（`src/capabilities.ts`）：`minimal` / `read` / `read-write` 的静态 deny 列表覆盖 DSH 0.3 的实际工具名（`pwsh`、`str_replace_editor`、`terminal_send`、`terminal_list`、`interrupt_agent`、`list_subagent_models`、`team_task_*`、`goal` 工具、`schedule_*`、`document_*` 等），不再把旧的 `office_*` 当作能力清单；`deny` 永不列表 PTC 程序入口 `run_code`（`tools.restrict()` 不允许限制 PTC 入口本身）。
- **工具清单探测**（`src/capabilities.ts`）：`applyCapabilities` 按 `registrations.getAll` → `names()` → `getAll` → `definitions` 顺序探测宿主清单（前两者是 v0.3 的 TypeScript-private 成员，best-effort 使用，缺失/改名时回退）；在 PTC 根下 `getAll(agent)` 只剩 `[run_code]` 时回退到静态 deny；结果附带 `inventory` 诊断字段。`refusedNames` 兼容 `known inherited tools` 提示文本。
- **能力注册宿主按插件 ctx 共享**（`src/capability.ts`）：Cordis 4.x 每次读 `ctx.tools` 都返回新的 traceable Proxy，原 WeakMap 按 `toolsService` 索引会每次 miss，导致多次注册产生多个 include 层；改为按插件 `ctx` 索引，共享一个作用域 ToolSource；0.2.x 回退路径的 2 参 `register(def, { when })` 改走本地结构视图，同时兼容两套宿主类型基线。
- **派发与恢复**（`src/dispatch.ts`、`src/panel/sessions.ts`、`src/panel/settings.ts`）：
  - `compositionSetup` 依次安装宿主 `installModelSelection` 模型选择监听、挂载预设、施加能力档位；处理 DSH 0.3 的 `agentPresets`（`defaultId`、`composedPreset`、`resolve`）——创建/恢复的会话在没有记录预设时回落到宿主默认预设，`agentPreset` 写入前经 `resolve` 校验（未知/损坏回退默认，仍无则不写）。
  - `applyCapabilities` 取 `agent.ctx.tools` 作用域上下文（0.3 的 `tools.restrict()` 在未作用域 `ctx.tools` 上会抛错；旧 mock 回退 `ctx.tools`）。
  - 中枢工具目录读取 `ctx.tools.registrations.getAll()` + 实时 agent 的 preset 作用域；「清理失效中枢权限」会临时 `acquireScope` 默认预设作用域，使 `web_search`/`pwsh`/`document_*` 等 preset 挂载工具不再被误判失效。
  - `ctx.sessions` / `ctx.systemPrompt` 改为结构化读取（`src/services.ts` 的 `liveSessionOf` / `promptRegistryOf`），移除与 0.3 `SessionStore` 冲突的模块级声明；`agentOptions` 的 `reasoningEffort` 品牌类型按既有约定 `as never`。
- **会话创建预设**（`src/panel/sessions.ts`）：`createSessionWithOptions` / `followupTopicSet` 的 `ctx.agents.create` 携带 `setup: compositionSetup(...)`（此前不传 setup，新会话不挂预设、模型选择监听缺失）。

### 修复：重启恢复与冷恢复的能力档位保留

- 新增 `src/branch-meta.ts` 的 `branchCapabilityProfile(store, branchSessionId)`：从派发台账最新行读取能力档位，成员记录为回落，无记录返回 `undefined`（保持旧的不受限行为）。
- `src/branch-restore.ts`：启动恢复分支时把记录的档位经 `compositionSetup(..., capabilities)` 重新施加（`pnpm smoke` 的 mechanism-smoke R7-5 覆盖）。
- 面板冷会话恢复（`src/panel/sessions.ts` 的 `sendSessionMessage` / `followupTopicSet`）与 `src/reconcile.ts` 对死分支的恢复同样携带记录/默认档位（旧派发行空档位按 `DEFAULT_CAPABILITY` 授予，避免恢复后变成不受限）。
- **真实验证发现的缺陷 2**：`src/web/app.js` 管理台中枢会话页签多余的 `.join('')` 已移除（此前页面渲染异常）。

### 工具与中枢目录

- `src/hub-policy.ts`：`HUB_EXECUTION_TOOLS` 更新为 0.3 工具名（`pwsh`、`str_replace_editor`、`terminal_send`、`document_*`）；`HOST_SESSION_TOOLS` / 证据表补 `interrupt_agent`、`list_subagent_models`、`web_search`、`web_fetch`、`create_goal`/`get_goal`/`update_goal`、`team_task_create/list/get/update`。
- `src/index.ts` / `src/maintenance.ts` / `src/resume.ts`：结构化读取 `ctx.systemPrompt` 与 `ctx.sessions`（见上）。

### 类型基线与发布包

- 新增 `tsconfig.dsh03.json`，把 `_dsh_src` 里 vendored 的 DSH 0.3.0-rc.2 包（19 个 `.d.ts` 基线 + 对应 `.tgz`，含 cordis 4.2.0）路径映射到 `@deepseek-ai/*`；`pnpm typecheck:03` 用这套真实类型基线编译。
- `_dsh_src/` 新类型包随仓库入库（与既有 0.2.2-rc.3 快照同一口径、同一离线解析用途）；`package.json` 的 `files` 白名单不含 `_dsh_src` 与 `tsconfig*`，`npm pack --dry-run` 24 条目，发布包内无大文件。
- 文档：README / INSTALL 同步 1.9.0、`engines.dsh` `>=0.2.0 <0.4.0-0`、`typecheck:03` 闸门与升级说明；`docs/release.md` 补 0.3 类型基线与闸门口径；`docs/architecture.md` 同步 v1.9.0。

### 闸门（本轮实测，2026-12-16）

- `pnpm typecheck` exit 0（宿主 + client 双工程 0 错）；`pnpm typecheck:03` exit 0（DSH 0.3.0-rc.2 类型基线 0 错）。
- `pnpm build` exit 0（`lib/` 14 个 Host chunk + `lib/client.js`，wrap 343,438 bytes；`lib/panel--Wdqq_73.js` 等新 hash chunk，旧 chunk 已删除）。
- `pnpm smoke` exit 0（17 套串行全绿）；`pnpm smoke:badge` exit 0（7 组）；`node scripts/memory-organize-smoke.mjs` 8 checks passed；`node scripts/tool-schema-probe.mjs` 在真实宿主（DSH 0.3.0-rc.2）4/4 passed。
- `npm pack --dry-run --json`：24 文件 / 535,403 B（解包 1,890,302 B），含 `src/web` 3 文件，无 `_dsh_src`、`tsconfig*`、`node_modules`。
- 真实验证（测试机）：插件重载 + 多次完整重启、管理台 10 页签、read 档能力限制、`installModelSelection` 模型切换提示、完整重启后只读探针分支的 restore 能力探针均 PASS。

## [1.8.0] - 2026-12-14

发布轮（minor）：主面板 UX 重做、分支详情与失败恢复链路、DSH 0.3 能力工具注册与工作区隔离守卫，schema 新增一个 optional 字段。**包名、15 个模型可见工具、`sm_cap_*` 命名、存储域 `supermemory` v2 与 domain version 均不变，无 schema 迁移、无数据迁移。** 上一发布 `v1.7.1`（commit `a33abc5`，用户手动 npm 发布）保持不变。

### 面板 UX 重做

- `src/client/panel-page.tsx` + `src/client/panel/*` 交互与视觉重做：侧栏 + 内容区、统一面包屑与返回栈、列表/卡片布局切换与筛选、空态与错误提示；主面板仍为 6 个页签（中枢会话 / 话题集 / 分支会话 / 记忆 / 固化能力 / 设置）。
- UX 重做不改变模型工具面与存储结构：模型可见工具仍为 15 个；宿主 RPC 的增量见下一节。

### 分支详情与失败诊断 / 忽略 / 换模型续跑

- 新增 `src/client/panel/branch-detail.ts`（主面板与右侧侧栏共用）：从分支列表下钻到单个分支详情，汇总标题/状态/在线、话题集与中枢归属、模型与能力档位、用途指纹、失败诊断与恢复、未决提问、标题+折叠式「派发记录」，并通过「浏览完整内容」直接以 DSH 原生会话形式打开。
- 新增宿主方法 `getBranchDetail` / `resumeBranch` / `ignoreBranchFailure`（`src/panel/sessions.ts`，`src/panel/descriptors.ts` 同步）：
  - 失败详情给出 stage / category / code / turnEndReason、可读原因、已完成进度、是否可续跑与处置建议；
  - 确定性模型/额度/鉴权/路由错误标记 `needsModelChange`，面板要求先选可用模型再「换模型续跑」（`resumeDispatch` 携带 provider/model/reasoningEffort，`acceptFailure: true`）；瞬时/可恢复错误可直接续跑；
  - 「忽略失败」写入 `dispatches.failureIgnoredAt`，分支回到 `idle` 并恢复可复用/可续派；只结清**与这些失败派发关联的 blocking 提问**（`Question.dispatchId` 属于被忽略的派发），同分支其他派发的问题与非阻塞提问保持未决；运作中/排队中的派发不算失败、不会被结清；派发历史保留，不删除。
- 分支详情与失败目标的读取按工作区过滤，跨工作区派发记录不计入。

### DSH 0.3：能力工具注册与工作区隔离守卫

- `src/capability.ts`：`sm_cap_*` 优先通过 **`tools.include({ get, getAll })` 作用域 ToolSource** 注册——按调用 Agent 过滤，每个 Agent 只看到自己工作区的能力，中枢仍看不到执行面；增删能力时同步刷新 include 表并正确 dispose。
- DSH 0.2.x 回退到 `tools.register(def, { when })`；两条路径共用同一组门禁：`capabilityVisibleToCaller`（中枢不可见/不可执行）与 `capabilityWhenGate`（scope 包含 + 工作区归属）。
- `src/role-guard.ts` 增加纵深防御：即使调用经 PTC 或陈旧工具 schema 到达，跨工作区 / scope 外的 `sm_cap_*` 也先在工具闸门以 `CAPABILITY_WORKSPACE_DENIED` 拒绝；闸门自身异常时降级到执行层的同一组复核。
- `engines.dsh` 调整为 `>=0.2.0 <0.4.0`：同时声明对 DSH 0.2.x 与 0.3.x 的支持，不改变包对宿主的能力假设。

### 修复：能力注销句柄与工作区判定

- **0.2.x 注销漏句柄**：`src/capability/executor.ts` 的活句柄跟踪同时维护 rowId 层（0.3 作用域注册）与 tool name 层（0.2 全局注册）。停用/删除/改名按 rowId 注销而未命中时回退到该 row 的同名句柄，避免能力已停止但 `sm_cap_*` 仍可见；name 层回退不会误触其他 row 级句柄。
- **工作区判定收紧**：拿不到调用方 cwd 且能力绑定了工作区或 `scope` 时直接拒绝执行（此前会放行）；`callerCwdOf` 兼容 `session.header.cwd` / `session.cwd` / `agent.cwd`，执行前统一取行 `workspaceKey` 与注册参数中的有效工作区。

### schema：`dispatches.failureIgnoredAt`（optional）

- `src/schema.ts` 新增 `failureIgnoredAt: z.number().int().optional()`。存储域仍为 `supermemory` **v2**（`compatibleVersions: [1]`、19 张表），旧记录读作 `undefined`，**不需要 domain migration，也不需要数据迁移**。

### 兼容性与文档

- 面板不再提供话题集激活入口：激活/取消只走 `@话题集名`、`/memory switch`、`/memory switch off`、`memory_topicsets activate|deactivate`；v1.7.0 文档中「面板激活」的说法在本版作废。
- README / INSTALL / `docs/architecture.md` 同步版本号、引擎范围、分支详情/失败恢复与能力注册说明；包名、`exports`、`cordis.patch.yml`、存储域与工具名均未变。

### 闸门

- 集成轮实测（2026-12-13）：`pnpm typecheck` exit 0；`pnpm build` exit 0，`lib/` 重建后哈希与工作树一致；`pnpm smoke` exit 0（17 个冒烟脚本全部通过）；`pnpm smoke:badge`、`node scripts/memory-organize-smoke.mjs` 全部通过；`node scripts/tool-schema-probe.mjs` 在真实宿主（DSH 0.3.0-rc.1）4/4 通过、坏锚点 exit 1 且报错可读；`npm pack --dry-run --json` 24 个文件（15 个 lib chunk + `src/web` 3 个资源），14 个 Host chunk 逐个 import 成功。
- 发布前复跑（2026-12-14）：`pnpm typecheck` exit 0；`pnpm build` exit 0（`lib/` 15 个 `.js`，client wrap 343,438 bytes，14 个 Host chunk）；`pnpm smoke` exit 0（17 套串行、458 条 `ok`）；`pnpm smoke:badge` 7 组与 `node scripts/memory-organize-smoke.mjs` 8 组全部通过；`npm pack --dry-run --json` 24 条目 / 532,037 B，含 `src/web/index.html`、`src/web/app.js`、`src/web/style.css`，14 个 Host chunk import 失败数 0。

## [1.7.1] - 2026-12-13

发布轮（补丁）：修复**发布包静默丢掉 Web 管理台静态资源**与**编辑器 placeholder 回退成 raw key**，并完成源码按子域拆分与仓库一次性材料清理。**包名、工具名、存储域与 domain version（`supermemory` v2）均不变，无 schema 迁移、无数据迁移，公开导出与 HEAD 对拍 0 缺失。**

### 修复：发布包静默丢掉 Web 管理台静态资源

- 症状：从 npm registry（以及手动 zip 包）安装后，`/memory ui` 管理台只有降级页，`/app.js`、`/style.css` 404。根因是 `package.json` 的 `files` 白名单没有 `src/web/`，而 `src/webui.ts` 运行时按 `../src/web/` 读这三个文件；手动 zip 的 staging 也没有复制它们。仓库内冒烟读的是 checkout 里的文件，所以「发布形态缺资产」此前没有任何断言覆盖。
- `package.json`：`files` 增加 `src/web`（npm tarball 现含 `index.html` / `app.js` / `style.css`）。
- `scripts/package-release.mjs`：新增 `WEB_ASSETS` / `stageWebAssets()`，手动 zip staging 复制三个静态文件，并计入前置检查与 `.tgz` 结构校验；新增 `--verify-web`（只做 staging 自检，不构建、不落盘）。
- `src/webui.ts`：`resolveStaticDir(from)` / `serveStatic(...)` 导出并支持注入模块 URL，便于对「只含发布文件的安装树」做回归；运行时 HTTP 面不变，缺资产仍是 404 并附 `src/web` 提示（不会静默 200）。
- `scripts/webui-smoke.mjs`：新增 5 项 release-shape 回归——`files` 白名单覆盖、`npm pack --dry-run` 实际条目、`package-release --verify-web` staging、只含发布文件的临时包根能解析并服务三个资源、缺资产时 404。

### 修复：编辑器 placeholder 回退成 raw key

- `src/client/locales.ts`：补回 `memory.title.placeholder` / `memory.tags.placeholder` / `memory.new.placeholder` 的中英文案（R44 删除「增加记忆」表单时一并删掉，但记忆编辑器与能力编辑表单仍在用）。
- `scripts/core-smoke.mjs`：新增 i18n 完整性回归——扫描 `src/client/**` 中的字面量 `t('key')`，断言 zh/en 均存在、非空、键集对称；三个 placeholder 另有中英文可读性断言（不接受与 key 相同的回退）。

### 仓库清理与源码结构

- 源码按子域拆分，公开入口保持 facade（行为不变）：
  - `src/capability.ts` → `src/capability/{records,proposals,migration,executor,index-doc}.ts`；
  - `src/panel.ts` → `src/panel/{types,descriptors,memories,settings,capabilities,sessions}.ts`；
  - `src/skill-forge.ts` → `src/skill-forge/{types,naming,detect,markdown,storage}.ts`；
  - `src/tools.ts` → `src/tools/{memory,topicset,collab,capability}-handlers.ts`；
  - `src/client/panel-page.tsx` → `src/client/panel/{types,primitives,styles,chat-and-settings,hub-tab,sets-tab,memories-tab}.ts(x)`。
- 拆分同时清掉旧 monolith 里不再被引用的重复实现与失效注释（`src/` 净减约 250 行）；公开导出集合与 HEAD 对拍 **0 缺失**。
- 删除历史一次性材料：`IMPLEMENTATION-REPORT.md`、`R20-REPORT.md`、`可行性分析与实现方案.md`、`memory-cleanup-20261122/`（报告 + decisions.json + 4 个一次性脚本）、`release/` 下 4 个历史 zip（本地资产本就不入库）；`DEV-NOTES.md` 的 R1–R58 正文归档到 `docs/archive/DEV-NOTES-R1-R58.md`，根文件只保留 R59 起的近期记录。
- 新增 `docs/architecture.md`（分层架构、19 表存储模型、子域目录、核心流程图）；README / INSTALL 同步目录结构、版本与安装说明（手动 zip 必须含 `src/web/`）。
- `lib/` 重建：宿主 **14** 个 `.js` 1.26 MB（`lib/supermemory.js` 388.37 kB）+ client 203.99 kB（wrap 197,539 bytes），`lib/` 共 **15** 个 `.js`（新增 `panel-*` / `webui-*` chunk，无旧 hash 残留）。

### 闸门（本轮实测，2026-12-13）

- `pnpm typecheck` **exit 0**（宿主 + client 双工程 0 错）。
- `pnpm build` **exit 0**（连续两次构建产物字节一致，确定性验证）；体量见上。
- `pnpm smoke` **exit 0**（17 套串行）：core **44** / mechanism **149** / collections **7** / metadata **8** / retrieval **12 组** / prestep **7 组** / branch **21 组** / topicset-plan **59** / topicset-dispatch **10** / topicset-doctor **11** / topicset-integration **11** / webui **40**（+5 release-shape）/ client-sim **OK** / capability **20 组** / workspace-scope **6 组** / skill **27 组** / model-recovery **11 组**。
- `pnpm smoke:badge` **exit 0**（7 组）。
- `npm pack --dry-run` **exit 0**：version **1.7.1**、**24 条目**（新增 `src/web` 3 个）、包 **486.3 kB** / 解包 **1,667,239 B**；**不含** `node_modules/`、`release/`、`.obsidian/`、`.git`、`.dsh/`、`.supermemory-export.md`。
- **未做**：真实 GUI 验证（需用户在 DSH 中重载插件后确认管理台与面板、记忆编辑器 placeholder）；本轮不重载、不修改用户 profile。

### 发布方式

- 单条发布提交 + 附注 tag `v1.7.1`；Gitea（`origin` fetch 侧）+ GitHub 双远程的 `main` 与 tag 一致。
- GitHub：**source-only** Release（`assets` 为空，不上传自建 zip/tgz）。
- npm：`npm stage publish --access public` → 由账号持有人提供 6 位 OTP 后 `npm stage approve`（OTP 不落盘、不回显）。

## [1.7.0] - 2026-12-11

发布轮（话题集注入治理 D1–D7）：落地统一话题候选决策层、显式激活语义、漂移挂起、注入 abstain、精确 @ 匹配、共享 token 预算与只读 doctor。**包名、工具名、存储域与 domain version（`supermemory` v1）均不变，无 schema 迁移、无数据迁移**；默认行为收紧但保留 `route.legacy` 回滚（D2 硬约束除外，见「兼容性」）。

### D1：统一话题决策层（plan / route / prestep / recall / dispatch）

- 新增 `src/topicset-plan.ts`：候选生成 → 通用词/流程令牌过滤 → 相关度门控 → 分档（high/medium/none）→ 诊断 → 卡片与预算，是唯一候选来源；新增 `src/topicset-turn.ts`：每轮把 route 与 prestep 绑定到同一份 plan 与唯一一次状态写入，消除「同轮两个入口算出两套候选」。
- route 提示、召回卡话题行、分支清单卡、dispatch 匹配四处入口改调同一决策模块，「同源同序」成为可取断言的回归条件而不是口头约定；各入口策略差异保留（提示卡不切换、派发才建集、medium 才确认）。
- 候选卡与记忆/分支/能力卡共用 `allocateSharedBudget` 同一 token 池；不足最小可读预算时**整卡不注入**，不再截半张卡。

### D2：自动路径永不改变激活集

- 移除所有自动路径（sticky 继承 / high 复用 / 自动新建 / `forceNewTopicSet` / `kind:'verify'`）对 `routing.activeTopicSetId` 的写入；dispatch 只记录派发归属（派发行、成员），回执明确「未改变激活集」。
- 激活只来自显式意图：`@话题集名`、面板激活、`/memory switch <名称>`、`memory_topicsets activate`。
- **硬约束：本条不随 `route.legacy` 回退**——回滚只回退匹配与卡片形态，不恢复「自动归属」。

### D3：漂移挂起与显式取消/恢复

- `driftCount` 连续低相关达到 `route.driftTurns`（默认 3）后**保持挂起**：不再注入激活卡、dispatch 不再隐式继承；一轮「看起来相关」不会自动解除（旧行为是停一轮又回来）。
- 挂起 ≠ 删除：`activeTopicSetId`、成员、episode、requirement 全部保留，历史归属可追溯。
- 新增取消激活入口：`/memory switch off` 与 `memory_topicsets deactivate`（没有专用 UI 按钮）；显式 `@`、面板激活、`/memory switch`、`memory_topicsets activate` 会清零计数并恢复。归档目标与跨工作区目标一律拒绝（面板/管理台同样拒绝），归档集不再被派发隐式继承。

### D4：低相关一律 abstain（含显式查询质量门）

- 自动注入面：通用词、空查询、单信号一律 abstain；摘要单独命中不构成索引信号；HIGH 必须至少两个独立索引证据，单标题命中即使叠加 active/recent 也不得判 HIGH。
- 显式 `memory_recall` 的**具体查询**仍可宽查（单信号/低分返回候选），回执与工具描述明确标注「显式查询候选，不代表激活/归属」。
- **复验修复（D4-R2）**：`empty / short / generic-only` 查询在显式面同样返回**零候选**，与自动 plan 共用 `topicCandidatesAllowed` 一处判定；记忆卡「相关话题集」行与分支清单改走 `autoTopicCandidateItems`，修掉「候选卡已 abstain、记忆卡仍附话题集」的同轮不一致。

### D5：显式 @ 精确匹配（两级解析）

- 规范化（NFKC / 空白折叠 / 去前导 @ / 拉丁小写）后两级匹配：① 完整标题逐字相等；② 受边界约束的首词/短 ID（名字后必须是空白、**冒号**、句读、括号等边界）。不再双向子串匹配，`@R3` 不会命中 `R30`。
- 多命中只列候选、`activation=forbidden`、不写 routing；零命中不切换。
- **复验修复（D5-R1）**：冒号曾被当成终止符，导致「`R30：…`」「`任务：…`」「`背景：…`」这类带冒号标题既不能用完整标题 @、也不能用首词 @ 命中，且 `@任务` 把两个集合的歧义误判为唯一。现两级解析把冒号计入边界；`route` / `/memory switch` / `memory_topicsets activate` 共用 `resolveTopicName`，三面语义一致；普通消息 `@user: hello …` 仍在第一个冒号处截断，不会被吞长后误激活。

### D6：候选卡与分支清单的共享预算

- 候选 ≤3 条、激活卡成员 ≤6 行只是上限；话题卡与记忆/分支/能力进入同一 `allocateSharedBudget` 池，不足最小可读预算整卡不注入（不截半张卡）。
- route 不再独立追加卡片：由 prestep 在收齐全部需求后统一重渲染；R56/R57 的 label 与 `source.kind` 注册语义未改，relay 链路未改。

### D7：只读 doctor 与存量治理边界

- 新增 `src/topicset-doctor.ts` 与 `/memory doctor`：只读扫描当前工作区，输出 findings / 限制 / 建议人工动作（可疑自动标题前缀、摘要尾部像用户原话的片段、重复/碎片化候选簇、被 routing 指向但已归档的集）；**不写库、不 merge、不改名、不归档、不动 routing，连续两次输出稳定**。
- 停止自动追加用户原话进话题集摘要；自动标题创建前扩展 `stripLeadingDescription` 标签集（`任务：`/`R\d+：` 等），从源头减少索引污染。存量治理仍需人工确认后使用 `/memory merge`、面板改名/归档等显式动作。

### 新增配置与入口

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `route.planProfile` | `candidate-gated` | `legacy` / `candidate-gated` / `unified`；三档共用同一决策层 |
| `route.topicShadow` | `true` | `unified` 灰度期只并行计算并记录 diff，不改变注入与派发结果 |
| `route.topicMaxTokens` | 480 | 单张话题卡 token 上限（只收紧模块硬上限） |
| `route.driftTurns` | 3 | 连续低相关轮数，达到即挂起 |
| `route.driftThreshold` | 0.2 | **只被 legacy 路径读取**，单位是归一化重合度（0~1） |

新增入口：`/memory doctor`（只读）、`/memory switch off`（取消激活）、`memory_topicsets activate|deactivate`。

### 兼容性

1. `route.planProfile` 默认 `candidate-gated`（注入更严、可能更少）；`unified` 与其共用同一决策层，灰度期默认只做 shadow。
2. `route.driftThreshold` 语义与默认值变更（**命中 token 数 → 归一化重合度 0~1**，默认 1 → 0.2），且**只被 legacy 路径读取**；旧注释里的「命中 token 数」不再成立。
3. **D2 硬约束**：任何自动路径都不再写 `activeTopicSetId`，激活只来自显式 @、面板激活、`/memory switch`、`memory_topicsets activate`；**此项不随 `route.legacy` 回退**。
4. `route.llmFallback` / `classifierProvider` / `classifierModel` **未实现**，开关不生效（保留键只为旧配置可加载）。不要把它当成已启用能力。
5. `/memory doctor` 只读、幂等、不写库；存量治理仍需人工确认后使用 `/memory merge` / 面板改名 / 归档。
6. 取消激活没有专用 UI 按钮，走 `/memory switch off` 或 `memory_topicsets deactivate`。
7. 工具名、参数（仅新增可选参数）、包名、`exports`、`cordis.patch.yml`、存储域 `supermemory` v1 与 domain version 全部不变；新增 schema 字段全部 optional，旧记录照常读取，零迁移。

### 新增冒烟

- `scripts/topicset-plan-smoke.mjs`（**59** 项）：候选门控/分档/诊断/卡片预算/两级 @ 解析/短查询零候选。
- `scripts/topicset-dispatch-smoke.mjs`（**10** 项）：D2/D3/D4 派发回归——自动路径不改 routing、sticky 下 forceNew/verify 生效、归档集不被继承。
- `scripts/topicset-doctor-smoke.mjs`（**11** 项）：doctor 只读、幂等、无正文外泄。
- `scripts/topicset-integration-smoke.mjs`（**11** 项）：三面同源同序、D4 门控一致、真实 store 只读回放。
- `package.json` 新增 `smoke:topicset`（4 套串行）；`smoke` 链由 13 套扩到 **17** 套。

### 闸门（本轮实测，2026-12-11）

- `pnpm typecheck` **exit 0**（`tsc -p tsconfig.json && tsc -p tsconfig.client.json`，0 错）。
- `pnpm build` **exit 0**：宿主 **12** 文件 1.30 MB（`lib/supermemory.js` 764.15 kB）+ client 200.93 kB（wrap 194,103 bytes）；`lib/` 共 **13** 个 `.js`，无旧 hash chunk 残留；连续两次 build 字节完全一致（确定性验证）。
- `pnpm smoke` **exit 0**（17 套串行）：core **43** / mechanism **149** / collections **7** / metadata **8** / retrieval **12 组** / prestep **7 组** / branch **21 组** / topicset-plan **59** / topicset-dispatch **10** / topicset-doctor **11** / topicset-integration **11** / webui **35** / client-sim **OK** / capability **20 组** / workspace-scope **6 组** / skill **27 组** / model-recovery **11 组**。
- `pnpm smoke:badge` **exit 0**（7 组）。
- `npm pack --dry-run` **exit 0**：版本 **1.7.0**、**19 条目**、包 **470,041 B** / 解包 **1,624,596 B**（`lib/` 13 文件 + package.json / cordis.patch.yml / README / LICENSE / CHANGELOG / INSTALL），**不含** `src/`、`scripts/`、`node_modules/`、`release/`、`.obsidian/`、`.git`、`.dsh/`。

> **打包形态变化（1.6.0 → 1.7.0）**：`retrieval-vocab` 不再单独成 chunk（并入 `lib/supermemory.js`），`lib/` 文件数仍 **13**，`npm pack` 条目仍 **19**；1.6.0 记录的「14 文件 / 20 条目」是 R63 之前的形态。包内 chunk 文件名带内容哈希，版本间 hash 变化属正常，判据是**文件数 13 / 条目 19 且无旧 hash 残留**。

### 发布方式

- 单条发布提交 + 附注 tag `v1.7.0`；Gitea（`origin` fetch 侧）+ GitHub 双远程 `main` 与 tag 一致。
- GitHub：**source-only** Release（只保留自动生成的 Source code zip/tar.gz，`assets` 为空，不上传自建资产）。
- npm：`npm stage publish --access public` 后由用户提供 6 位 OTP 执行 `npm stage approve`（bypass-2FA granular token 直接 `npm publish` 会被 403 `E_STAGE_REQUIRED` 拦下）。

## [1.6.0] - 2026-12-06

发布轮（R61–R63）：合并 1.5.0 之后三轮未发布的改动——**分支真实错误与思考强度（R61）**、**会话模型解析与持久化修复（R62）**、**记忆质量 / 精准检索 / 分支生命周期（R63）**。工具名、包名、存储域与 domain version 均不变。

### R61：分支真实错误、错误闸门与思考强度

- 新增 `src/model-errors.ts`：从 `turn/end.reason` 或创建/唤醒异常中提取 provider/model、code、stage、message 并做凭证脱敏；区分确定性错误（quota / billing / auth / model-route / context → 必须用户裁决）与可重试错误（rate-limit / timeout / network / 5xx → 只记录，**绝不自动重试**）。
- 分支失败不再只回送「failed」：relay 错误卡与并行组汇总都带真实错误；同时生成一条 blocking 问题（来源分支、任务、已完成的进度、defaultPlan、可操作选项）。
- 错误闸门：存在未裁决的模型类阻塞问题时 `memory_dispatch` 拒绝新派发；并行组只在确定性模型错误时停止后续成员，限流等可重试错误不连坐。
- `memory_resume` 支持 `allowFailed=true` + `provider` / `model`（可选 `reasoningEffort`）：确定性错误必须换模型，可重试错误才允许原模型重试；续跑沿用原分支并携带原任务、已完成部分与真实错误上下文。
- 思考强度（reasoningEffort）进入持久化选择：成员覆盖、`memory_set_model`、面板默认模型与精确模型档位目录校验；分支行持久化 `reasoningEffort`，重启/续跑不丢档位。
- 新增 `scripts/model-recovery-smoke.mjs`（R61-1…R61-11）：提取/分类/问题/relay/档位/续跑策略/端到端/启动前失败/组停止/裁决续跑/面板。

### R62：会话模型解析与持久化修复

- 新增 `src/model-resolve.ts`（唯一解析入口）：显式 > 分支成员覆盖 > 话题集默认 > 工作区默认 > 中枢当前 > 宿主默认 > 无；`ensureAgentModel` 绝不覆盖已有不同选择，已有相同选择也 `select()` 把创建 options 落成持久选择，不可解析/写入失败给出可操作原因。
- `ModelUnavailableError`（`MODEL_UNAVAILABLE`）在派发/续跑路径归类为 `model-route` 确定性错误并生成阻塞问题，不再以 UNKNOWN 出现。
- 覆盖所有创建/恢复/唤起入口：新建中枢、新建话题集会话、面板发消息、话题集回复、`acquireBranch`（live/held/resume/fork）、`memory_resume`、重启对账重投、启动重新 attach、relay 回送中枢与启动补投；全空时**拒绝创建裸会话**并提示先配置模型。
- 新增 `src/hub-model-repair.ts`：启动时对**当前 live** 的插件自有中枢做一次懒修复（只补无记录者、最多 64 条、幂等、失败只 warn）；冷会话由发送/续跑守卫按需修复。
- 面板文案：默认模型改为「跟随宿主默认（最终回退）」，补全优先级说明与「全空不创建裸会话」（`scripts/mechanism-smoke.mjs` R62-1…R62-7）。

### R63：记忆质量、精准检索与分支生命周期

- **元数据质量**：新增 `src/metadata-quality.ts`（`deriveTitle` / `normalizeTags` / `mergeTags` / `contentChanged` / 关键词切段），全部按 Unicode 码点裁剪、标签大小写不敏感去重、标题仅尾空格变化不升版；集合标题类目化提供 dry-run。
- **分层检索**：新增 `src/retrieval-plan.ts` + `src/retrieval-vocab.ts`（L0 归一化 → L1 BM25+IDF 与词数/索引/分数三道门 → L2 条件 rerank → L3 跨轮与近重复去重 → L4 token 预算 → L5 结构化诊断），自动注入与 `memory_recall` 共用同一计划；`recall.profile` 三档（`legacy` 回滚 / `balanced` 默认 / `strict`），没有足够相关的记忆时明确 abstain，不再为凑数注入。
- **条件 rerank**：`src/rerank-model.ts` 接现有 `llm-json` 适配器；默认关闭，开启后先 shadow，只允许 topK 白名单内重排/否决、绝不新增候选；超时/失败保持规则顺序；默认只发 id/标题/标签/集合，正文需显式 `sendBody`。
- **prestep 修复**：话题集严格按 `workspaceKey` 过滤（修复跨工作区泄漏 R8）；记忆/分支/能力共享同一 token 预算（记忆优先）；能力卡按查询相关性排序；跨轮/近重复去重；用户原文与工具输出分权。
- **集合写入**：`collectionWritePolicy(profile)` 统一 recall / remember / 维护 / 面板 / 管理台的集合归属与写入策略；boost 只重排不扩张；单通用标签不再推动集合复用。
- **分支生命周期**：新增 `src/branch-purpose.ts` + `src/branch-handoff.ts`；稳定用途指纹（任务类型、文件范围、成果，CJK bigram 分词），两级判定（硬门槛 → 主题相似度 × 任务连续性）；高连续性直接复用、同主题不同职责新建并附有界前序结论摘要、灰色区间一律新建 + 摘要、用途不明确一律新建；忙碌 / 最近失败或中断 / 能力档位不一致 / 显式封存均不参与 `auto`；复用次数只观测、永不封存；回执新增 `action` / `reused` / `dimensions`，工具新增 `purpose` 参数。
- **侧栏徽标**：新增 `src/client/badge-cache.ts`；正证据不过期、失效只标脏（stale-while-revalidate）、读取失败保留上一次正确徽标、`none` 带 TTL 且单飞重校验（独立回归 `scripts/badge-smoke.mjs`，7 组断言；需 `--experimental-transform-types`，故不并入聚合 smoke 链，提供 `pnpm smoke:badge`）。
- 中枢角色文案不再教「空闲优先 / 用满 N 次封存」，改为「同一用途 + 直接后续 + 无次数上限」。
- 新增冒烟：`memory-retrieval-smoke`（12 组）、`memory-prestep-smoke`（7 组）、`branch-reuse-smoke`（21 组）、`memory-metadata-smoke`（8 组）、`badge-smoke`（7 组）；`package.json` 的 `smoke` 链与独立脚本同步。

### 兼容性

- 工具名、包名、`cordis.patch.yml`、存储域与 domain version（`supermemory` v1）均不变；新增 schema 字段全部 optional（旧记录照常读取，零迁移）。
- 默认检索档位由旧行为切到 `balanced`（可能更少但更准的注入）；需要完全回滚旧行为时设 `recall.profile: 'legacy'`（可配合 `recall.shadow: true` 只记录差异）。rerank 默认关闭。
- 配置新增项均有默认值，旧配置文件无需改动。

### 闸门（本轮实测）

- `pnpm typecheck` **exit 0**（宿主 + client 双工程，0 错）。
- `pnpm build` **exit 0**（宿主 13 文件 1.18 MB + client 200.93 kB；wrap-client 194,103 bytes）。
- `pnpm smoke` **exit 0**：core **43** / mechanism **149** / collections **7** / metadata **8** / retrieval **12 组** / prestep **7 组** / branch **21 组** / webui **35** / client-sim **OK** / capability **20 组** / workspace-scope **6 组** / skill **27 组** / model-recovery **11 组**；`pnpm smoke:badge` **7 组**。
- `npm pack --dry-run`：版本 **1.6.0**、**20 条目**、包 **428.1 kB** / 解包 **1.5 MB**（`lib/` 14 文件 + package.json / cordis.patch.yml / README / LICENSE / CHANGELOG / INSTALL），**不含** `src/`、`scripts/`、`node_modules/`、`release/`、`.obsidian/`、`.git`。

### 发布方式

- GitHub：单条发布提交 + 附注 tag `v1.6.0` + **source-only** Release（不上传自建资产）。
- npm：`npm stage publish --access public` 后由用户提供 6 位 OTP 执行 `npm stage approve`（bypass-2FA granular token 直接 `npm publish` 会被 403 `E_STAGE_REQUIRED` 拦下）。

## [1.5.0] - 2026-11-27

发布轮（R60）：**中枢权限默认放行宿主的会话历史只读族 `session_*`**（`session_search` / `session_event_search` / `session_trace` / `session_event_trace` / `session_event_read`），并在面板里给它们独立的来源组「会话历史（只读）」与「只读」徽标。这五个工具此前落在「宿主内置 / 未归属」组、默认拒绝——用户想在中枢里查历史会话，得先手工勾选五个看不出归属的工具。

### 变更（R60：session_* 默认勾选 + 独立分组 + 只读徽标）

- `src/hub-policy.ts`：新增 `SESSION_HISTORY_TOOLS`（5 个显式名；依据是宿主 `@deepseek-ai/dsh-tool-session-query` 的 `apply()` 恰好注册这五个、全部只读、按调用 agent 的工作区授权）与 `isSessionHistoryTool()`；`DEFAULT_HUB_TOOLS` 在「只读查看」段并入该族（与 `read` / `glob` / `grep` 同列）。
- 分组：`HUB_CATALOG_GROUPS.session = 'source:session'`（label「会话历史（只读）」）；`inferHubToolSource` 在 `schedule_*` 之后、兜底之前新增 `session_*` 前缀规则，动态与回退两条目录路径分组一致；`hubSourceRank` 把 session 排在调度之后、声明来源之前（既有组相对顺序不变）。
- 徽标：`hubCapabilityNoteKey` 升级为 `hubCatalogNoteKey`，新增 `sessionReadonly` 返回值（面板「只读」徽标 + hover 说明），4 个调用点同步。
- 面板：`src/client/panel-page.tsx` 接线 `source:session` 组标签与 `sessionReadonly` 徽标；`src/client/locales.ts` 补中文 / 英文文案。
- **默认放行 ≠ 锁定**：五项未进 `HOST_SESSION_TOOLS`、未加锁——存盘行可关闭、恢复默认即回；清理语义与普通运行时工具一致（运行时在→保留，不在→清，不误判失效）。
- `lib/` 重建：宿主 13 文件 991.46 kB + client 192.45 kB（wrap 185,924 bytes）。

### 测试（R60 新增断言）

- core-smoke：默认白名单 +5；R39-1 假运行时加入 2 个 session 定义，断言新组 / 标签 / 推断 / 徽标 / 勾选跟随 / 可用 / 非失效；清理断言（在→保留、不在→清）；回退目录断言（组 + 徽标 + 默认启用 + 非合成）；默认谓词五项全放行。
- mechanism-smoke：R39-1 面板服务断言 session 组 / 徽标（存盘行决定勾选态）；新增 R60 块——无存盘行时五项默认勾选、可关闭、恢复默认回、清理不误判失效。
- capability-smoke：面板徽标 / 组标签接线 + 中文 / 英文文案断言。
- 独立实证（临时脚本，非仓库文件）：hub 角色下五项全部 ALLOW；`brand_new_future_tool` 与 `bash` 仍 DENY `HUB_TOOL_NOT_IN_ALLOWLIST`（默认拒绝未削弱）；分支会话不受白名单约束。

### 闸门（本轮实测）

- `pnpm typecheck` **exit 0**（宿主 + client 双工程，0 错）。
- `pnpm build` **exit 0**（宿主 13 文件 991.46 kB + client 192.45 kB；wrapper id = `@frogmoo/dsh-supermemory`）。
- `pnpm smoke` **exit 0**：core **43** / mechanism **142** / webui **35** / client-sim **OK** / capability **20 组** / workspace-scope **6 组** / skill **27 组断言**。
- `npm pack --dry-run`：版本 **1.5.0**、**20 条目** / **367.0 kB**（`lib/` 14 文件 + package.json / cordis.patch.yml / README / LICENSE / CHANGELOG / INSTALL），**不含** `src/`、`scripts/`、`node_modules/`、`release/`、`.dsh/`、`.git`。

### 发布方式

- GitHub：单条提交 + 附注 tag `v1.5.0` + **source-only** Release（不上传自建资产，仅 GitHub 自动生成的源码归档）。
- npm：`npm publish --access public` 把 `@frogmoo/dsh-supermemory@1.5.0` 推到公共 registry（registry / access 以 `publishConfig` 为准，dist-tag `latest`）。

## [1.4.1] - 2026-11-26

发布轮（R59b）：**许可证改为 MIT**（此前是自定义专有「保留所有权利」声明），并把版本抬到 **1.4.1** 作为 **npm 首发版本**。

### 变更（许可与首发版本）

- `LICENSE`：整篇替换为标准 **MIT 全文**，署名沿用原文 `Copyright (c) 2026 Zry (GitHub: FrogMoo)`（未丢署名）。
- `package.json`：`license` 由 `UNLICENSED` 改为 **`MIT`**；`version` 1.4.0 → **1.4.1**；其余字段（`name` / `publishConfig` / `files` / `scripts` / `dsh` / `engines`）一律不变。
- **版本策略**：v1.4.0 的提交、附注 tag 与 GitHub Release 已经推到远端且指向「专有许可」的那次提交，按约定**不移动、不删除、不重建**；许可变更与 npm 首发改由 1.4.1 承载。npm registry 上此前没有任何版本（v1.4.0 的 publish 曾被 2FA 403 拦下），因此 **1.4.1 就是 npm 上的首个版本**。
- 文档：README / INSTALL / `docs/release.md` 里「1.4.0 起可用 npm」的说明补注「npm 首发 1.4.1」；CHANGELOG 历史条目保持原样（当时确实是专有许可）。
- 未改动：包名、文件清单、发布资产名约定（`dsh-supermemory-<版本>.zip/.tgz`）、存储域 `supermemory`、工具/远程协议。

### 测试（R59b 新增断言）

- core-smoke：`pkg.license === 'MIT'`，且 `LICENSE` 文本以 `MIT License` 开头。

### 闸门（本轮实测）

- `pnpm build` **exit 0**（lib 产物与 1.4.0 逐字节相同：包名未变，wrapper id 仍为 `@frogmoo/dsh-supermemory`）。
- `pnpm typecheck` **exit 0**（宿主 + client 双工程，0 错）。
- `pnpm smoke` **exit 0**：core **43** / mechanism **120** / webui **35** / client-sim **OK** / capability **20 组** / workspace-scope **6 组** / skill **27 组断言**。
- `npm pack --dry-run`：版本 **1.4.1**、license **MIT**、**20 条目**（`lib/` 14 文件 + package.json / cordis.patch.yml / README / LICENSE / CHANGELOG / INSTALL），**不含** `src/`、`scripts/`、`node_modules/`、`release/`。

### 发布方式

- GitHub：提交 + 附注 tag `v1.4.1` + **source-only** Release（不上传自建资产，仅 GitHub 自动生成的源码归档）。
- npm：由仓库维护者在自己的终端执行 `npm publish --access public`（需 2FA OTP）；本仓库不代为发布。

## [1.4.0] - 2026-11-26

发布轮（R59）：**包身份迁移到可发布的 scoped 名 `@frogmoo/dsh-supermemory`（1.4.0）**，为发布到公共 npm registry 做准备——只有 registry 来源在 DSH 插件页才会出现「版本 → 重新检查 / 可更新到 x」。功能、工具协议、存储域（`supermemory` v1）均未变。

### 变更（包身份与发布面）

- `package.json`：name `dsh-supermemory` → `@frogmoo/dsh-supermemory`；去掉 `private`；新增 `publishConfig`（`access: public` + `registry: https://registry.npmjs.org/`，只影响发布、不改安装源）；version 1.3.5 → 1.4.0。
  - 版本策略：破坏面仅是「安装来源标识」——profile 依赖键、`dsh.profile.bundles` 选择项、客户端模块 id 都随包名变化；用户可见功能 / 存储 / 工具协议不变，故按 **minor** 而不是 major 升。
- `cordis.patch.yml`：`insert.name` 改为 scoped 包名（loader 行 id 仍是短 slug `supermemory`）。DSH 的 bundle 选择按**包名**记录，安装器会把它写进 `dsh.profile.bundles`。
- `scripts/wrap-client.mjs`：客户端 bundle 的 `__ModuleLoader__.load({id})` 改为**从 package.json 读取包名**（宿主 clientModules 以清单名生成 `window.__DSH_BOOT__` 与 `/plugins/<id>/client.js`，写死会随改名失效；已装 scoped 插件 `@michengai/dsh-skills-manager` 即此形态）。
- `src/builtin-capabilities.ts`：仓库根推导同时接受新旧两个包名；`src/task-signature.ts` 的上下文词表补 scoped 名。
- `scripts/install-into-dsh.mjs`：使用新的依赖键与 bundles 项，并**自动迁移**旧草稿名（`dsh-supermemory`）的依赖项与激活项（避免同一插件挂两次 / 旧行解析不到新 patch）。
- `scripts/package-release.mjs`：npm 会把 scoped 名归一成 `frogmoo-dsh-supermemory-<v>.tgz`，脚本在本地改名回既有资产约定 `dsh-supermemory-<v>.tgz`（**Release 资产名保持不变**）。
- 公开发布包脱敏：内置能力描述与整理计划文本里的内网 Gitee 主机名改为占位；内置能力 `git-sync-supermemory` v6 → v7，让已装实例升版时把知识面里的主机名一并替换。
- `files` 收敛为 `lib` / `cordis.patch.yml` / `CHANGELOG.md` / `INSTALL.md`：**npm 包不再分发 `src/`**（运行时只需 `lib/`；LICENSE、README 由 npm 自动包含）。
- 清理悬挂条目：仓库没有 `locale/` 目录（语言包在 `src/client/locales.ts` 内随客户端 bundle 发布），因此从 `files` 删掉 `locale`、从 `exports` 删掉 `./locale/*.json` —— 这两处自始就解析不到文件，留着只会误导发布面。（若无 `locale` 目录，`exports` 子路径在安装后也必然 404。）
- 新增脚本：`prepublishOnly: pnpm run build`（仅 `npm publish` 触发，`pnpm pack` 不触发）与 `publish:npm: npm publish --access public`。
- 文档：README §5、INSTALL 方式 A、`docs/release.md` §6.5 写清 **npm 包名 `@frogmoo/dsh-supermemory` 与 GitHub 仓库名 `FrogMoo/SuperMemory` 是两回事**，并给出发布前置（登录 / 2FA / token）、干跑与发布后校验。

### 测试（R59 新增断言）

- core-smoke R58 段：包名 = `@frogmoo/dsh-supermemory`、无 `private`、`publishConfig` 精确、`cordis.patch.yml` 的 `insert.name` = 包名、行 id 仍为 `supermemory`。
- client-sim：客户端 bundle 的 registration id = `@frogmoo/dsh-supermemory`。

### 闸门（本轮实测）

- `pnpm build` exit 0（宿主 13 文件 931.55 kB；client 181.81 kB；wrapper id = scoped）。
- `pnpm typecheck` exit 0（宿主 + client 双工程，0 错）。
- `pnpm smoke` exit 0：core **43** / mechanism **120** / webui **35** / client-sim **OK** / capability **20 组** / workspace-scope **6 组** / skill **27 组**。
- `pnpm pack`（DSH 自带 pnpm 11.28.5）exit 0：**20 条目 / ≈349 kB**（首次打包 346,729 B；写入本节后 348,887 B），含 `package.json`、`cordis.patch.yml`、README、LICENSE、CHANGELOG、INSTALL 与 `lib/` 14 个文件；**不含** `node_modules/`、`src/`、`scripts/`、`release/`、`.dsh/`、`.git`。
- 敏感串扫描（解包后全量 grep）：内网主机名 0、内网 IPv4 0、凭据赋值 0、token 前缀 0、私钥 0、用户主目录路径 0；回环地址 4 处（webui 服务器代码）与 1 处 GitHub noreply 邮箱（CHANGELOG 提交身份）为可公开内容。
- 临时目录安装：`pnpm add <tgz>`（pnpm 11.28.5，`nodeLinker=hoisted`、`autoInstallPeers=false`）exit 0，3.8 s，装出 `@frogmoo/dsh-supermemory@1.4.0`；`import.meta.resolve` 解析 `.` 与 `./client` 成功，`cordis.patch.yml` 可读；保存形态 `file:<tgz 绝对路径>`。

### 升级说明（重要）

- 仍以旧草稿名安装（`link:` 或 `github:`）的机器：**先 `pnpm install:dsh` 再重启 DSH**——它会迁移依赖键与 bundles 项；直接重启会让 scoped 行名在旧 profile 里解析不到，插件整包不加载。
- 想获得插件页的「检查更新」：改用 npm 包名 `@frogmoo/dsh-supermemory` 安装（Git / 本地目录 / tgz 来源在 DSH 0.2.2 都没有版本检查入口）。

## [1.3.5] - 2026-11-26

发布轮（R57）：**上下文注入卡的折叠标题（宿主「上下文注入 <label>」的 label）按内容区分**。R56 改的是卡片内容首行；宿主的 label 仍取消息 `source.kind`（一律 `supermemory`），所以 GUI 里所有注入卡的折叠标题只有「上下文注入 supermemory」一种（分支卡再叠加旧 summary「SuperMemory 中枢分支概览」）。本轮让每类注入用**自己的注册 label 作 `source.kind`**：卡片标题即 `上下文注入 supermemory-相关记忆 / 相关话题 / 相关分支会话 / 相关能力 …`，与内容首行同一注册项（同 kind 同源）。全量闸门（typecheck 双工程 + build + 七套冒烟）通过。

### 变更（R57：卡片标题按内容区分）

- **根因（宿主行为，已用 DSH 0.2.2 产物核实）**：`dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts:60` 的 `contextProducer(source)` 在 default 分支把 `label` 直接取为 `source.kind`（宿主注释：「keep an unknown producer visible by its durable kind」）；`src/client/chat/ContextInjectionRow.tsx:57` 的标题前缀是固定文案「上下文注入」（locale `message.contextInjection`；role `recall` 时为「跨会话召回」），`:69` 渲染 `producer.label`，`:70-73` 只在 `form='notice'` 时追加 `source.summary`。宿主产物里 `supermemory` 字面量为 **0**——没有特判，卡片标题能否区分完全取决于 `source.kind`，**不需要改 DSH asar**。
- **注册表新增 label 访问函数**：`src/injection-titles.ts` 增 `injectionLabel(kind)`、`INJECTION_LABEL_PATTERN`，`injectionTitles()` 每行带 `label`；`injectionTitle(kind)` 保持 `'[' + label + ']'`。模块注释写清「卡片标题（label）/ 内容首行」两层命名与宿主证据。
- **新增 `injectionSource(kind, form?)`**（`src/source.ts`）：注入 source 的 `kind` 一律取 `injectionLabel(kind)`；九个 label 同时合并进 `MessageSourceMap` 类型（宿主「未知 producer 按 durable kind 显示」的合并扩展点，类型与运行时一致）。
- **接线**：`src/prestep.ts`（相关记忆 `memory`、过程内补充 `memoryRepeat`、分支卡 `branch`、能力索引 `capability`）与 `src/route.ts`（相关话题 `topic`、相关话题候选 `topicCandidate`）全部改走 `injectionSource`；两个文件不再出现 `kind: 'supermemory'` 作为卡片 label。
- **分支卡去掉旧 summary**：原 `form: 'notice'` + `summary: 'SuperMemory 中枢分支概览'` 会在标题后再追加一段；label 已命名卡片，改为纯 label source（GUI 标题即「上下文注入 supermemory-相关分支会话」）。能力索引卡同理。
- **不动的部分**：relay/派发/续跑等消息传输头，以及 relay/派发消息的 `source.kind`（`observe.ts` 用 kind `supermemory` + `deliveryId` 确认投递；这些卡由插件自己的客户端卡片渲染，不走宿主注入行）；中枢角色提示与插件提示是 systemPrompt（没有卡片行），中断公告是 relay 卡——三者仍由注册表统一持有名字。
- **历史消息不回写**：升级前写入的 `source.kind='supermemory'` 保持原样显示「上下文注入 supermemory」。

### 测试（R57 新增断言）

- **R57-1** 九类注入的卡片 label 精确匹配注册表裸名、彼此唯一、无方括号；内容首行 = `[label]`（同一注册项）。
- **R57-2** `injectionSource(kind).kind === injectionLabel(kind)`；分支卡 source 只带 label（无 form/summary，宿主不会再追加 summary 段）；label 卡不会被 `isDispatchInput` 认成派发输入。
- **R57-3** 注入**调用参数**断言：`prestep.ts` 传 memory/memoryRepeat/branch/capability、`route.ts` 传 topic/topicCandidate；两文件不得手写 `kind: 'supermemory'` 且都经 `injectionSource` 构造；prestep 不再声明 notice form。
- **R57-4** 旧卡片标题段 `SuperMemory 中枢分支概览` 在 `src/` 与 `lib/` 为 0；构建产物携带新 label。
- 既有断言更新：R56-4 的构建产物断言改查 **label** 字面量（方括号标题在运行时拼接，bundle 里的持久字面量是 label）；client-sim 增加 label-kind context 行仍委托宿主渲染的用例。

### 变更（版本）

- 版本 1.3.4 → 1.3.5（patch：卡片标题/呈现变化，无行为变更与存储结构变更；存储域 `supermemory` version 1 不变）。
- 升级后需**完全退出并重启 DSH Desktop**（不是禁用/启用插件、也不是刷新窗口）才能看到新卡片标题。

## [1.3.4] - 2026-11-26

发布轮（R56）：统一**上下文注入卡标题**命名并固化成约定。四类注入卡改名，全部标题改由注册表 `src/injection-titles.ts` 产出——渲染处不再手写标题字符串，新增注入卡必须「登记 → 渲染 → 测试 → 文档」。全量闸门（typecheck 双工程 + build + 七套冒烟）通过。

### 变更（R56：注入卡标题统一）

- **四张卡改名**（用户要求）：话题集注入 `[SuperMemory 话题集]` → `[supermemory-相关话题]`；相关记忆注入 `[SuperMemory 相关记忆]` → `[supermemory-相关记忆]`；关联分支注入 `[supermemory 关联分支]` → `[supermemory-相关分支会话]`；可用能力注入 `[SuperMemory 可用能力]` → `[supermemory-相关能力]`。
- **同族/同规则卡一并收口**：话题候选 `[SuperMemory 话题提示]` → `[supermemory-相关话题候选]`（相关话题族子卡）；过程内补充 `[SuperMemory 相关记忆 · 过程内补充]` → `[supermemory-相关记忆补充]`；中枢角色提示 `[SuperMemory 中枢会话]` → `[supermemory-hub-role]`；插件记忆使用约定 `[SuperMemory 记忆]` → `[supermemory-plugin-prompt]`；中断任务公告 `[SuperMemory] 检测到…` → `[supermemory-notice] 检测到…`。
- **注册表**（新增 `src/injection-titles.ts`）：`INJECTION_TITLES`（9 个 kind 的裸名）、`injectionTitle(kind)`（带方括号标题）、`injectionTitles()`（注册表快照）、`INJECTION_TITLE_PATTERN`（约定正则）。约定写进模块注释：① 所有注入卡以 `supermemory-` 开头；② 相关内容类用 `supermemory-相关<主题>`；③ 功能性卡用 `supermemory-<功能>`（小写 kebab、ASCII）；④ 禁止在渲染处手写标题字符串；⑤ 新增卡必须先登记，再渲染、测试、写文档。
- **relay 前缀例外（明确不改）**：`[supermemory-relay <branch>]`、`[supermemory-group-relay <group>]`、`[supermemory-dispatch <id>]`、`[supermemory-resume <id>]`、`[supermemory-questions]`、`[supermemory-panel-reply]`、`[supermemory-topic-set]` 是会话间**消息头**（携带 id，relay/派发管线解析），不属于上下文注入卡；改名会破坏回送，保持原样。
- **接线（全部改走注册表）**：`src/route.ts`（相关话题 / 相关话题候选）、`src/recall.ts`（相关记忆）、`src/inrequest.ts`（相关记忆补充）、`src/hub-branches.ts`（相关分支会话）、`src/capability.ts`（相关能力）、`src/hub-role-text.ts`（中枢角色提示 + 卡名引用）、`src/index.ts`（插件提示 + 卡名引用）、`src/resume.ts`（中断公告）。

### 测试（R56 新增断言）

- **R56-1** 四张注入卡标题精确匹配（含方括号）+ 话题候选归入相关话题族。
- **R56-2** 注册表内所有标题匹配 `^\[supermemory-(相关.+|[a-z][a-z-]*)\]$`、互不重复、裸名不带方括号。
- **R56-3** 渲染路径断言：六类卡（相关话题 / 相关记忆 / 相关记忆补充 / 相关分支会话 / 相关能力 / 相关话题候选）+ 中枢角色提示 + 中断公告的首行都是注册标题；极小预算降级态仍保留注册标题且不破预算。
- **R56-4** 旧标题归零：递归扫描 `src/`（ts/tsx）无旧标题字面量；渲染处禁止手写 `[supermemory-` 卡片标题（仅允许 relay 等 7 类传输前缀白名单）；八个渲染文件必须 import 注册表并使用 `injectionTitle`；构建产物 `lib/*.js` 同样无旧标题且带新标题。
- 既有断言更新：`core-smoke` 关联分支卡头、`mechanism-smoke` 话题提示卡头与过程内补充卡可区分性；R47 注入预算/裁剪断言全部仍绿。

### 变更（版本）

- 版本 1.3.3 → 1.3.4（patch：标题/文案变更，无行为变更与存储结构变更；存储域 `supermemory` version 1 不变）。
- 升级后需**完全退出并重启 DSH Desktop**（不是禁用/启用插件、也不是刷新窗口）才能看到新标题。

## [1.3.3] - 2026-11-26

发布轮（R55）：把「中枢 = 判断与派发、分支 = 执行」从软提示升级为**结构性边界**。中枢现在可以**只读**检查固化能力的知识面（`sm_cap_doc`，默认允许且锁定），但**不能执行** `sm_cap_*`：中枢调用返回专用错误码 `HUB_CAPABILITY_EXEC_DENIED` 并提示派发分支，执行面同时从中枢可见工具列表中隐藏。全量闸门（typecheck 双工程 + build + 七套冒烟）通过。

### 新增（R55：中枢只读检查）

- **`sm_cap_doc` 纳入中枢默认允许 + 锁定**：加入 `LOCKED_HUB_TOOLS` 与 `DEFAULT_HUB_TOOLS`，与 `memory_dispatch`/`memory_recall` 同级——即使工作区已存的白名单行没有该项，守卫也按内置锁定项放行（`isHubAllowedTool` 先判锁定项），面板不可取消。
- **一次性合并迁移**：`mergeLockedHubPolicies` 在启动时把锁定项合并进每个 `hub_policies` 存储行（写回 `updatedAt`），meta 行 `hub-policy-locked` 记录版本/行数；已经有标记时二次启动零写入，`ignoreMarker` 可强制重扫，重扫同样幂等。合并只改「存储行是否如实」，不是权限变更（守卫本来就放行锁定项）。
- **角色限制**：`sm_cap_doc` 仅中枢/分支可读；普通会话（非中枢/非分支）调用返回 `CAPABILITY_DOC_ROLE_DENIED`（工具仍在注册面上，错误是明确解释，不是 `UNKNOWN_TOOL`）。

### 收紧（R55：中枢执行禁令）

- **专用错误码 `HUB_CAPABILITY_EXEC_DENIED`**：中枢调用 `sm_cap_*`（含历史 `sm_composite_*` 前缀）被拒绝，提示「中枢不能执行固化能力；请用 memory_dispatch 派发到分支，任务里写明能力名、是否先预演、写操作需 confirm=true」。该判定在角色守卫里**先于**泛化白名单拒绝，模型得到的是可纠正的指令，而不是「去面板勾选」的错误暗示。
- **工具面收敛**：能力执行工具的注册 `when` 条件叠加 `capabilityVisibleToCaller`——中枢的 step 工具列表里**不再出现** `sm_cap_*`（宿主 `ToolRegistrationOptions.when` 会同时排除声明与分发）；分支/普通会话、以及无 agent 的宿主侧调用不受影响。`sm_cap_doc` 始终注册，保证中枢的只读检查可用。调用期守卫仍然保留为第二层（隐藏失败时照样拒绝）。
- **分支执行不变**：scope/工作区闸门、默认预演、`writeConfirm` 需 `confirm=true`、超时/输出裁剪、统计口径全部沿用 R50，无行为变更。

### 路由与文案

- `HUB_ROLE_TEXT` 抽出为独立模块 `src/hub-role-text.ts`（可测试），新增「能力检查（R55）」步骤：先用 `memory_toolize` 看 units（名称/徽标/何时用/入口是否待验证），需要细节时用 `sm_cap_doc` 读正文判断适用性；确认执行时不要自己调 `sm_cap_*`，用 `memory_dispatch` 派发到分支并在任务文本里带能力名 + 是否先预演 + `confirm=true`，分支回报后中枢汇总。
- `CAPABILITY_ROUTING_RULES` 增加 ⑤ 职责边界；能力索引卡 footer 增加「中枢只读，执行需派发分支」；`sm_cap_doc` 工具描述写清错误码与角色限制。
- 面板「中枢权限」页签：`sm_cap_doc` 显示「锁定」+「只读路由，锁定」徽标，`sm_cap_*` 显示「中枢不可执行」徽标（含提示：勾选也不会让中枢获得执行权）；目录项新增 `noteKey: capabilityDoc | capabilityExecDenied`（动态目录与内置回退目录一致）。

### 测试（R55 新增断言）

- R55-1：hub 调 `sm_cap_doc` 通过、普通 shell 会话 `CAPABILITY_DOC_ROLE_DENIED`、hub 调 `sm_cap_*`/`sm_composite_*` 返回 `HUB_CAPABILITY_EXEC_DENIED`（含派发/confirm 文案）、branch 读取与执行均通过；`sm_cap_doc` 读取链路 `loadCount+1`（连续两次 1→2）。
- R55-2：能力注册的 `when` 闸门对 hub 返回 false、branch/无 agent 返回 true；branch 执行默认预演成功；`sm_cap_doc` 仍注册且不带执行面闸门（源码接线断言）。
- R55-3：`HUB_ROLE_TEXT` 含「能力检查」与派发/预演/confirm 指令；索引卡含「中枢只读，执行需派发分支」；面板源码渲染两个徽标、locale 含中文文案。
- R55-4（mechanism）：旧存储行一次性合并 + meta 标记 + 二次幂等 + 强制重扫零改动；面板服务把 `sm_cap_doc` 标为 locked/capabilityDoc/enabled，把 `sm_cap_*` 标为 capabilityExecDenied/默认未启用；保存与清理都不能移除锁定项；内置回退目录同样锁定。

### 变更

- 版本 1.3.2 → 1.3.3（patch：R55 行为/界面变更；存储域 `supermemory` version 1 不变，无破坏性存储变更）。
- 角色守卫版本 3 → 4（`role-guard` meta 标记会随之刷新）。

### 已知限制

- 工具面隐藏依赖宿主的 `ToolRegistrationOptions.when`（DSH 0.2.x 支持）；不支持条件注册的旧宿主上，能力工具仍会出现在列表里，但**调用期守卫同样返回 `HUB_CAPABILITY_EXEC_DENIED`**，边界不丢失。
- 中枢通过 PTC `run_code` 直接调用宿主/Node API 不受工具白名单约束（既有已知限制，见 DEV-NOTES §42/§43）；R55 只约束 `sm_cap_*` 工具面。
- 升级后仍需**完全退出并重启 DSH Desktop**（不是禁用/启用插件、也不是刷新窗口），一次性合并与守卫版本才生效。

## [1.3.2] - 2026-11-26

修复轮（R54）：修掉 R52 只读验收发现的 3 个 P2（版本元数据回退、健康统计口径矛盾、注入卡提示语用机器名），并为每一项补上回归断言。全量闸门（typecheck 双工程 + build + 七套冒烟）通过。

### 修复（R54：R52 验收 P2）

- **P2-1 知识面版本回退（按 P1 处理）**。根因：R52 的迁移是「先归档、后生成」，当旧 `sm-<name>/SKILL.md` 在更早的启动里已被归档、而 `.dsh/capabilities/<name>.md` 尚不存在时，重渲染只看能力记录的 `version`（6），生成的 live 文件就是 `sm-version: 6`、changelog 只剩 `v6`，而归档文件仍是 `v8` —— 同一能力出现两份版本账本且回退 2 版。修法：新增版本对账 `reconcileCapabilityVersions`，在启动迁移里取 `max(记录版本, live 文件 sm-version, 归档文件 sm-version)`；需要恢复时按该版本重写 live 文件（正文/事实块逐字节保留）并把 `v8: R52 迁移到 .dsh/capabilities，保留归档版本（源自归档 …）` 写入文件 changelog 与记录 changelog，然后写回记录与文件；`upsertCapabilitySkill` 的版本规则改为「不低于文件与记录二者」，`syncCapabilitySkill` 把文件版本回写记录，从而保证后续单调。重复启动 versionsReconciled=0、文件与记录不变（幂等）。
- **P2-2 健康统计口径矛盾**。根因：旧版把 `successCount/failCount/consecutiveFailures/lastStatus` 放在 `usage` 对象里，迁到统一记录时只保留了分子，没有补齐 `runCount` 分母，于是面板出现「runCount=0 / loadsToRuns=0，但 successCount=13、failCount=9、consecutiveFailures=2、lastStatus=failed」。修法（选择**保留历史**而不是清空）：迁移时把旧成功率折算进分母 —— `runCount = max(runCount, success + fail)`，连续性失败不超过 `failCount`，`lastStatus` 强制与最近一次结果一致（失败 streak > 0 → failed；streak 归零且成功过 → completed），并写回记录；`capabilityHealthOf` 的读投影同样先对账，因此面板在迁移落盘前也不会自相矛盾。面板会新增一条中性说明「历史统计已校正（R54）」。
- **P2-3 注入卡提示语用机器名**。根因：`renderCapabilityIndex` 直接照抄调用方给的 `whenToUse`，当该句以机器名 `git-sync-supermemory` 作主语时，卡片与面板里的人类标题（「git 同步/提交/推送（SuperMemory 仓库）」）相互矛盾。修法：新增 `capabilityIndexHint`，卡片「何时用」**优先用 title** 重建句子（保留 scope 前缀）；调用方给的句子只有在已经包含该 title 时才沿用；没有 title 时退回 `description`/老 `whenToUse`（与原行为一致）。prestep 同时把 `scope` 传给渲染器。

### 测试（R54 新增断言）

- R54-1：live v6 + 归档 v8 → 结果 8、文件 changelog 追加迁移行、归档 v7 历史保留、记录版本写回；`record=6 / file=8` → 结果 8 且 changelog 追加；二次对账 `changed=false`。
- R54-2：legacy 统计（0 运行 / 13 成功 / 9 失败 / streak 2 / failed）→ `runCount=22`、`loadsToRuns=5.5`、`successRate=13/22`、`lastStatus=failed`；streak 归零后 lastStatus=completed；迁移写回且二次迁移 0 改动。
- R54-3：卡片含人类标题、不含「机器名」主语；无 title 退 description；prestep 传 scope 的接线断言。

### 变更

- 版本 1.3.1 → 1.3.2（patch：仅修复与测试，存储域 `supermemory` version 1 不变，无破坏性迁移）。
- 版本账本的语义明确为「记录与知识面共用的单调账本」：内置定义的版本另行记录在 `builtinVersion`，因此 `memory_toolize refresh-builtin` 的升级判断不会被恢复出来的知识面版本（如 v8 > 内置 v6）挡住。

### 已知限制

- 三项修复都在插件启动迁移里执行：**升级后仍需完全退出并重启 DSH Desktop**（不是禁用/启用插件、也不是刷新窗口）。
- 恢复只读取两类归档：`.dsh/capabilities-archive/<name>.md` 与 `.dsh/skills-archive/sm-<name>/SKILL.md`；更早的手工备份不在扫描范围内，需要人工放回。

## [1.3.1] - 2026-11-26

发布轮（R53）：发布 R52「能力知识面移出公用 skill 目录 + 按需读取 + 索引注入 + 面板正文编辑器」，并修掉 R51 遗留的发布脚本 Windows `cmd.exe` 转义缺陷。全量闸门（typecheck 双工程 + build + 七套冒烟）通过。

### 新增（R52：能力知识面独立存放）

- **知识面路径迁移**：固化能力正文从 `<skills 根>/sm-<name>/SKILL.md` 迁到 `<仓库根>/.dsh/capabilities/<name>.md`（无 git 根时 `<DSH_HOME>/capabilities/<workspace-token>/<name>.md`）。`.dsh/capabilities` 不在任何宿主 skill provider 的扫描根内，文件名也不是 `SKILL.md`，因此**公用 `available_skills` 不再出现任何 `sm-*` 能力**；第三方便携 skill（ego-browser/office 等）原样保留。
- **幂等迁移 + 可回滚**：启动时 `migrateCapabilityDocs()` 只处理 frontmatter 带 `sm-source: capability` 的旧文件：先复制到新路径，再把旧目录整体移到 `<skills 根>-archive/sm-<name>` 并写 manifest（原名/来源/时间/原因，可回滚）；二次启动 moved=0、archived=0。人工/第三方/task skill 字节不动。
- **`sm_cap_doc` 按需读取**：入参 `name`（逻辑名 / `sm_cap_*` / `sm-*` 均可）与可选 `section`（只取某个二级小节）；返回正文、事实块、`entry/scope/dryRunArg/writeConfirm/whenToUse`、二级标题与 `loadCount`。只返回 enabled 且未退役的能力（可执行能力还要求 `runnable=true`）；不存在/停用/文件缺失/解析失败都是结构化错误，不返回半截正文。每次成功加载 `loadCount+1`，接入转化率统计。
- **中枢/分支注入「可用能力」索引**：pre-step 只对 hub/branch 会话注入（普通 shell 会话不注入），每行 `- <name> [可执行|仅知识|入口待验证]：<何时用>`，默认最多 8 条、1600 字符，超预算按行降级并写「… 省略 N 条」；`recall.capabilityIndex.enabled` / `maxItems`（硬上限 8）/ `maxChars` 可配置，关闭后不注入。
- **固化能力面板正文编辑器**：列表行可展开编辑知识面正文（`editTool(id,{body})` → `updateCapabilitySkillBody`），保存时按事实块规则保留 `<!-- sm:facts:start --> … <!-- sm:facts:end -->`、版本 +1，路径展示指向 `.dsh/capabilities/<name>.md`。
- **提示与文案**：`HUB_ROLE_TEXT`、`CAPABILITY_ROUTING_RULES`、README、INSTALL 与 locales 中「用宿主 skill 工具加载能力」的说法统一改为 `sm_cap_doc`。

### 修复（R53：发布脚本）

- `scripts/github-api-release.mjs`：`git rev-parse <tag>^{commit}` 在 Windows 下经 `execSync` 走 `cmd.exe` 时，`^` 被当成 cmd 转义符吃掉（命令变成 `rev-parse <tag>{commit}`，报 ambiguous argument）。改为 `execFileSync('git', [...参数数组])`（不经过 shell），commit-ish 与 tag 目标统一用 `^{commit}` 解析；新增 `--self-check --tag <vX.Y.Z>` 离线自检（tag 对象类型、`^{commit}` 与 `~0` 两式结果一致、tag 目标与当前 HEAD 的关系、祖先关系），不触网、不读令牌。
- `docs/git-sync.md` 新增 §12：GitHub 前端（github.com）被阻断、`HEAD/GET /releases/latest/download/...` 不可用时的替代核验流程——改用 `api.github.com` 的 `releases/latest` 与 `releases/assets/<id>`（`Accept: application/octet-stream`）取资产 digest/大小，下载后本地 sha256 复核。

### 变更

- 版本 1.3.0 → 1.3.1（patch：R52 行为/界面变更 + 发布脚本修复；存储域 `supermemory` version 1 不变，无破坏性迁移）。

### 已知限制

- 迁移只在插件启动时执行：升级后必须**完全退出并重启 DSH Desktop**（不是禁用/启用插件、也不是刷新窗口）。
- 历史上手工改过 frontmatter、不再是 `sm-source: capability` 的旧 `sm-*` 知识面会被迁移跳过，仍留在 `.dsh/skills`；需要人工在面板保存正文或手动迁移。
- 索引卡只给名称与「何时用」，模型要多一次 `sm_cap_doc` 调用才看到正文。

## [1.3.0] - 2026-11-26

发布轮：R50「单一能力（知识面 SKILL.md + 执行面 sm_cap_<name>）」、R49「关闭组合工具自动入口」与 R51「历史工具序列壳子不再被重新收编」合并发布。自本版起组合工具机制彻底删除，模型可见工具只剩 `sm_cap_*`。全量闸门（typecheck 双工程 + build + 七套冒烟）通过。

### 新增（R51：壳子防护）

- **归档先于迁移**：`migrateCapabilities` 先调用 `archiveShellSkills`（把 `sm-source: sequence`、`sm-flow-*`/`sm-tool-*` 名字、或「当任务需要按…的顺序反复处理同类改动」描述的 SKILL.md 整目录移到 `<skills 根>-archive/<name>` 并写 manifest），再决定任何一行是否成为单元；`cleanupToolize` 在 boot 与 `memory_toolize cleanup` 中同样先归档、再调用 `retireShellUnits`。
- **壳子识别不再只看 `sm-source`**：R50 的迁移会把每个旧行的知识面改写为 `sm-source: capability`，原检测因此失效；R51 以「名字形状 + 工具顺序描述 + 正文模板」共同判定，改写后的壳子仍被识别。
- **已收编壳子幂等退役**：`retireShellUnits()` 把已入行的知识型壳子行置为 `status='retired'`（保留行与归档目录，可回滚）；迁移与重建永不复活 retired 行，`syncCapabilitySkill` 也拒绝为壳子生成知识面。
- **单一记录去重**：知识行与可执行能力指向同一 SKILL.md 时（R50 的行扫描 + 文件扫描双路径产物），知识副本退役，只保留能力记录。
- **单元目录净化**：`memory_toolize` 与面板的能力列表过滤壳子；`memory_toolize cleanup` 新增 `retiredUnits/retiredUnitNames` 计数。
- **回归**：capability-smoke R51-1/R51-2（boot 先归档再迁移、R50 改写后仍识别、人工知识与能力保留、二次启动幂等、迁移自身先归档、无目录壳子可退役）；skill-smoke R51-S1（三种壳子形状、R50 改写面、人工/任务级不误伤、二次归档 0）。

### 变更（行为，R50）

- 单一能力模型：tool_memory 记录 kind: capability | knowledge | proposal。旧 kind='composite' + spec.kind='capability' 惰性迁移为 capability 并改名 sm_composite_<x> → sm_cap_<x>；旧 kind='skill' 行转 knowledge（entry 为空）；旧工具序列行退役（不再注册，仅审计）。迁移幂等，启动时自动执行。
- 执行面契约：每个可执行能力只注册一个工具 sm_cap_<name>，入参只有 dry_run / confirm（固定入口，不接受任意参数透传）；scope 外拒绝；默认预演（dryRunArg）；writeConfirm 必须 confirm=true；超时 120s、输出 8k 截断；执行后累计 runCount/success/fail/consecutiveFailures/lastStatus，连续失败提示更新事实块/文档。
- 知识面事实源：SKILL.md 为正文事实源；自动维护只替换 <!-- sm:facts:start --> … <!-- sm:facts:end --> 事实块（入口、scope、预演参数、验证命令、涉及文件、失败坑），块外人工散文一律保留；无标记手工 skill 首次只追加事实块；bodyHash/factsHash 入库，检测到人工编辑时走 preserved（只刷事实块、升版并在 changelog 记录）。
- 自动提案只产知识：重复任务（≥3 次、≥2 会话、30 天窗口、相似度≥0.85 丢弃）写 kind='proposal' 待接受草稿（pending 上限 20、30 天过期，不占每根 8 个自动上限）；接受时才创建能力并占用额度。高置信入口规则（规范化命令 ≥3 样本、≥2 会话、全部 exit 0、非交互、允许命令家族、无占位符/临时路径、scope=仓库根）只写 entryDraft（verified:false，永不自动执行），人工在面板「启用执行」后才 runnable=true 并注册工具。
- 面板合并：能力列表与 skill 列表合并为单一列表（可执行/仅知识/自动/入口待验证徽标；执行次数、加载次数、转化率、成功率、最后状态；预演执行/启停/启用执行/查看知识面/改描述/删除归档）；提案单独可见可接受/拒绝。
- 统计与转化率：skill 工具加载 sm-* 计 loadCount，执行面计 runCount；面板与 memory_toolize 输出 loadsToRuns 转化率与成功率。
- memory_toolize：accept 只接提案；register 给 entry 产可执行能力、不给则仅知识；enabled 同时启停两个面；cleanup 退役历史序列行/清空 pending/清理宽泛信号/归档壳子 skill；返回保留 capabilities/skills 旧字段并新增统一 units、提案与退役计数。

### 工程（R50）

- 新增 src/capability.ts（迁移、统一记录、执行面、事实块同步、提案、高置信入口、重建/健康度）；删除 src/composite.ts。
- 新增事实块合并与能力知识面生成（src/skill-forge.ts：bodyHash/factsHash、sm-body-hash/sm-facts-hash frontmatter、upsertCapabilitySkill、归档而非删除）。
- 宿主/客户端 descriptor 同步（acceptProposal/declineProposal、runTool 客户端接线）；Web 管理台能力页合并为提案/能力/历史序列三段。
- 冒烟：capability-smoke 重写为 R50-1..9（迁移、sm_cap_ 注册与 dry_run/confirm 闸门、scope 外拒绝、事实块与人工编辑、统计/转化率、内置、提案与 entryDraft、上限/过期、归档删除）；skill-smoke 增补 R50-S12/S14/S15 与 R50-1..3；workspace-scope 重写为 R50 W1–W6；webui/mechanism 断言跟随统一能力。
- 兼容性：存储域 version 1 不变；旧行惰性迁移、可回滚（知识面归档在 <skills 根>-archive，manifest 记录原名/时间/原因）；旧 sm_composite_* 名称只在读取历史记录时映射，绝不回注册。

### 修复（R49：组合工具自动入口）

- **重载后仍自动注册组合工具（根因）**：v1.2.0 的 `maintenance.autoToolize` 默认 true，运行期把 `run_code>run_code` 之类的工具序列攒成了 pending 提议；v1.2.1 虽把自动注册默认关掉，但 `attachProposals` 仍会在每个用户回合的 pre-step 用 `ctx.userQuestions.ask` 询问「要固化为组合工具吗」，而**选项 0 就是「固化为组合工具」**。宿主在本环境瞬时结算该问题（实测 4 ms、会话日志里没有任何 user-question 事件），于是 2026-11-25T16:07:58Z 一条 2706 次的陈旧 pending 被自动接受：注册并持久化 `sm_composite_run_code_run_code`，同时向对话注入「已固化」通知；而 `recordTurnSequences` 每次跨越都把 `proposalStatus` 重写成 `pending`，所以提议每轮又回来（实测 3 条 run_code 序列、2708 次）。`rebuildComposites` 每次启动又会把这类持久行原样注册回来——这才是「重载也还在」的机制。修法：删除 `attachProposals` 的提问/固化路径；阈值跨越、启动扫尾、过程内重复三条自动路径一律只观察、不注册。
- **宽泛工具序列过滤**：新增 `proposalVerdict` / `isBroadSequence`（`src/toolize.ts`）——任一步骤是 `run_code`、`bash`、`read`、`edit`、`write`、`glob`、`grep`、`todo_write`、`skill`、`wait_agent`、`send_message` 等通用工具，或属于 `memory_*` / `sm_composite_*` / `job_*` 等通用族，整条序列不生成候选、不落 signal、不进 pending；显式 accept 同样拒绝。
- **存量清理幂等**：`retireAutoSequenceComposites` 只停用「来源是自动序列形状（`/seq/`）+ 序列宽泛 + 非 capability + 未标 `origin:'manual'`」的行，人工能力（如 `sm_composite_git_sync_supermemory`）与显式 accept 的行不动；`clearSequenceSignals` 一次清空 pending 与全部宽泛序列信号。启动时**先清理再 rebuild**，重载即净化。

### 变更（R49）

- `memory_toolize cleanup` 扩展为一次性清理组合工具壳子 + 无价值 pending + 归档 skill，返回分别计数 `archivedSkills` / `retiredComposites` / `clearedProposals`（以及 `prunedSignals` / `pendingBefore` / `pendingAfter` / `retired`），并保留 R48 的 `archived` / `archivedCount` / `archiveRoots`，向后兼容。
- `maintenance.autoComposite` / `autoToolize` 语义收窄为「是否允许留下待接受提议」，任何取值都不能再注册组合工具（默认 false 时序列管线不写任何东西）；`toolizeCooldownMs` / `toolizeMax` 停用但保留键，避免旧配置报错。

### 工程（R49）

- mechanism 冒烟 B1/B2 改写为 R49 语义（空检测试与启动清理）；skill-smoke 新增 R49-1..R49-6：宽泛过滤、阈值跨越不注册（开关开/关）、显式 accept（origin=manual 幂等）、清理只动自动壳子、三计数与向后兼容字段、pending 清空后不复发。
- 对当前 `~/.dsh/storages/supermemory.json` 快照执行同一清理逻辑（重载时由 boot 路径自动执行）：停用 4 个自动组合工具（`sm_composite_run_code_run_code`、`sm_composite_memory_recall_memory_rec`、`sm_composite_memory_topicsets_memory_`、`sm_composite_sm_composite_git_sync_su`），清空 2 条 pending、清除 526 条宽泛序列信号；二次执行 0/0/0；`sm_composite_git_sync_supermemory` 人工能力保持 active（useCount 19）。

### 兼容性

- 存储域 `supermemory` version 1 不变；`tool_memory.entry` 里的 spec 新增可选 `origin`（旧行缺省按形状判定），无强制迁移。
- 语义变化（有意）：工具序列组合工具不再有任何自动来源；模型可见执行面只有 `sm_cap_*`；历史壳子只归档不删除，可按 manifest 回滚。
- 面板安装：`.tgz` 直链（含稳定别名）或 Git 仓库地址；Release 页面 URL 与 `.zip` 资产仍不被安装器接受。

### 已知限制

- 正在运行的 v1.2.1 实例在重载前仍会继续写 signal（修复只对新实例生效）；重载后 boot 清理会把存量一次清掉。
- 当前进程可能仍残留旧 `sm_composite_*` 工具注册（R49 前注册的），必须完全退出并重启 DSH Desktop（不是仅禁用/启用插件）后才只剩 `sm_cap_*`。
- `recordTurnSequences` 里 `ctx` / `deps` 参数保留仅为签名兼容，自动路径已不再使用注入的宿主注册器。

### 发布（v1.3.0）

- 资产：`dsh-supermemory-1.3.0.zip`（手动安装）、`dsh-supermemory-1.3.0.tgz`（npm-pack 结构，面板安装器可直接消费）、稳定别名 `dsh-supermemory.tgz`（`.../releases/latest/download/dsh-supermemory.tgz`）。
- 三资产同时上传 GitHub Release 与 Gitea Release，附 sha256；安装自检：临时空目录 `pnpm add <tgz>` 后版本 1.3.0、`lib/supermemory.js` 存在。


## [1.2.1] - 2026-11-25

发布轮：R48「任务级 skill 识别 + 旧工具序列壳子清理」与发布资产补齐。自本版起每个 Release 同时提供版本 tgz 与稳定别名 tgz，DSH 插件面板可用固定 URL 直接安装。全量闸门（typecheck + 七套冒烟）通过。

### 新增

- **任务级 skill（R48）**：自动固化不再以「连续用过哪些工具」为主体特征，改以任务签名（`src/task-signature.ts`）识别「做过的事」——动词 + 主对象（如 `fix/skill-forge`、`release/package`），文件/命令证据只作佐证，工具序列完全不参与 key 与命名。名称 `sm-<动词>-<对象>`（保留 `sm-` 命名空间），描述写「何时用 + 真实步骤/坑/验证」，正文六节；frontmatter 新增 `sm-task-key`，同一任务改名/合并可找回原文件。同一任务需跨会话（默认 ≥2 个会话/派发、≥3 次、30 天窗口）才自动生成，每个根上限 8 条。
- **存量壳子清理**：新增 `archiveShellSkills()` 与 `memory_toolize cleanup` / `pnpm skill:cleanup [--dry-run]`；只归档 `sm-source: sequence` 且命名/描述符合工具序列壳子的 skill，目录整体移到 `<skills 根>-archive/<name>` 并写 `manifest.json`，可回滚、幂等，人工/manual skill 不动。插件启动时也会自动扫一次。
- **发布资产**：`release/dsh-supermemory-1.2.1.tgz`（npm-pack 结构，面板安装器可直接消费）与稳定别名 `dsh-supermemory.tgz`，对应固定 URL `.../releases/latest/download/dsh-supermemory.tgz`；版本化 zip 仍供手动安装。

### 变更

- 一次请求内的工具重复不再直接生成 skill（改由回合末维护按任务记录、跨会话计数），避免同一轮双重计数与单会话误生成。
- 新增配置 `maintenance.skillMinSessions`（默认 2）与 `maintenance.skillRecencyDays`（默认 30）；`maintenance.autoSkill` 的说明同步更新。
- `signals` 表新增可选 `sessions` / `dispatches` 字段（旧行读作缺省，存储域 version 仍为 1）。

### 同时包含（v1.2.0 之后合入）

- R44–R47 集成（面板页签结构 / skill 主路径与组合工具降级 / 注入截断修复 / 发布资产脚本与文档），详见 `DEV-NOTES.md` §55–§59；从 v1.2.0 升级即同时获得，本节不重复细节。

### 工程

- 七套冒烟；`scripts/skill-smoke.mjs` 扩充任务签名、合并、壳子不生成、清理幂等断言；新增 `scripts/skill-cleanup.mjs` CLI。
- 发布流程：版本 zip + 版本 tgz + 稳定别名 tgz 三资产；提交与 tag 双推 GitHub/Gitee，Release 上传后核验名称/大小/摘要。

### 兼容性

- 宿主要求 DSH `>=0.2.0 <0.3.0` 不变；存储域 `supermemory` version 1 不变，无强制迁移。
- 面板安装：`.tgz` 直链（含稳定别名）或 Git 仓库地址；Release 页面 URL 与 `.zip` 资产仍不被安装器接受。

### 已知限制

- 任务文本过短或只有泛化指令时宁可不出 skill（自动生成量会下降，有意为之）；同一任务不同措辞可能落到不同 key，靠命名相似度丢弃近似项。
- 分支会话不能重载插件；重载与 GUI 验收由中枢/用户执行。

[1.3.0]: https://github.com/FrogMoo/SuperMemory/releases/tag/v1.3.0
[1.2.1]: https://github.com/FrogMoo/SuperMemory/releases/tag/v1.2.1

## [1.2.0] - 2026-11-25

v1.1.0 之后的能力轮次（R43）：分支卡片点击不再误跳「新建会话」、中枢/分支会话名称说清主题。全量闸门（typecheck + 六套冒烟）通过。

### 新增

- **中枢会话名称默认就有意义**：`hubSessionTitle` 改为「<工作区名> · <主题/首条消息摘要>」（60 字预算；无主题 → 「<工作区名> · 新会话」；无 cwd 时退化为主题直述）；shell 路径新增 `attachHubTitleFromFirstMessage`（监听 user 消息给插件中枢补名——只认 user 消息、只升中性名、每会话每进程一次、人名不覆盖）；存量迁移候选扩展到中性名，冷会话带 live header.cwd 工作区回退；面板/管理台列表对中性宿主名展示记录主题。
- **分支任务标题预算 48 → 60 字**（`TITLE_BRANCH_TASK_CHARS`，宿主标题/成员标题/面板行三处同值；话题集 root 会话仍走「<话题集标题> · <任务>」）。

### 修复

- **分支卡片点击不再跳「新建」**：根因是 shell「新建会话」入口的 document 级 capture 监听按可及名匹配，而中枢会话名常年是裸「新会话」、聊天卡片头部文本「来自 <来源会话> 的执行请求」命中拦截正则。修法两处（纯插件侧）：capture 里跳过 `[data-supermemory-card]`（卡片自带标记）；卡片头部 onClick 先 stopPropagation 再切换展开（挡住祖先气泡处理器）。

### 工程

- 六套冒烟规模：core 34 / mechanism 113（新增 R43-1 命名形状/中性名判定/截断差异/shell 补名断言，client-sim 增可驱动与构建产物护栏）/ webui 35 / client-sim OK / capability 12 / workspace-scope 9。

### 兼容性

- 宿主要求 DSH `>=0.2.0 <0.3.0`（`engines.dsh` 不变）。
- 存储域 `supermemory` version 1 不变；无新表新字段，无需迁移。

### 已知限制

- 「新建会话」拦截按可及名匹配：会话区内若出现其它文本含「新建会话」等词的按钮/链接（如用户消息里的链接），理论上仍可能被误拦（本次报告的卡片案例已修）。
- 分支会话无法重载插件（BRANCH_RELOAD_DENIED）；重载与 GUI 验收由中枢/用户执行。

[1.2.0]: https://github.com/FrogMoo/SuperMemory/releases/tag/v1.2.0
## [1.1.0] - 2026-11-24

v1.0.1 之后的能力轮次合集（R32–R42）：中枢-分支协同规则硬化进插件运行时、中枢权限白名单与设置页收敛、默认模型持久化、会话名称直述体系、中断 relay 重复投递修复。全量闸门（typecheck + 六套冒烟）通过。

### 新增

- **中枢-分支协同规则硬化**（R32/R33/R35）：三条规则从提示词落进运行时——分支内调用插件重载入口被拒（BRANCH_RELOAD_DENIED）；分支→中枢 relay 与中枢→分支派发/续跑的卡片双向通路（来源标题/任务/话题集/能力字段补全）；角色判定收敛至唯一权威 `src/role.ts` `resolveRole`（branch 优先 → hub 正标记 → other），guard 改全量捕获 + 失败显式告警与 meta 标记。
- **中枢权限白名单**（R36/R37/R39）：默认拒绝；面板原「中枢权限」页签为动态目录（按工具来源分组、搜索/折叠、白名单勾选、6 项锁定、失效条目一键清理、宿主合成项）。
- **工具合成项**（R40）：会话级/宿主保留工具进入目录，修掉「已失效」误判。
- **设置页 = 权限 + 默认模型单一入口**（R41）：原「中枢权限」页签并入「设置」；新增默认模型卡片（中枢/分支两个下拉，按工作区持久化，新表 `model_defaults`；「恢复默认」回到跟随链路）。新建中枢会话无显式模型时读中枢默认；新派发分支模型解析顺序为 话题集默认 > 分支会话默认 > 中枢当前模型 > 宿主默认（既有 per-member / per-topic-set 覆盖优先级不变）。
- **会话名称直述体系**（R41/R42）：去掉前置描述/品牌前缀/令牌前缀，直接描述工作内容——中枢标题取首条用户消息描述（不再生成「SuperMemory 中枢 · id4」）；分支标题为任务本身（不再拼「<话题集> · <任务>」）；一次性迁移存量标题（hub-title-migration v2/v3：人工改名不覆盖、durable 记录 dispatches.title 与 member 标题三面同步清理、冷会话面板兜底）；配套工具 `scripts/cleanup-legacy-titles.mjs`（默认 dry-run、--apply 才写、走域层正规写路径）。
- **GitHub API 补推增强**：`scripts/github-api-release.mjs` 支持文件重命名与非 ASCII 路径，提交内容改取 blob。

### 修复

- **中断 relay 重复投递**（用户实测「中断任务被多次送回中枢」，R42）：`observe.deliver()` 新增持久守卫（relayed/confirmed 行不再重投、不再抹确认态）；同批巡检「同分支+同任务」只投一份回执（twin 行落 ledger 带 `suppressedOf`，永不重投）；reconcile 失败回执键统一为 `dlv-<dispatchId>`（分支已死的派发只投一次、同分支多派发不再互吞）；中断公告改持久增量（`dispatches.interruptNoticedAt`，每条最多公告一次，重载/清单刷新只补新增）。
- **侧栏单选唯一高亮**（R41）：纯函数 `isRailCurrent`（src/rail-selection.ts）——聊天视图只认 view.id、其它视图只认 sessionId，任何状态最多命中一行。
- **前缀剥离规则补强**（R42）：轮次令牌（R32/r7/R41-B/第 3 轮/Round 3）分隔符或单空格均剥；描述标签（项目：/背景：/仓库：等）仍须分隔符，«需求分析：…» 不误伤。

### 工程

- 提交作者身份统一为 FogFrost <88362780+FrogMoo@users.noreply.github.com>（GitHub noreply 格式，提交在 GitHub 侧关联 FrogMoo 账号）。
- 六套冒烟规模：core 34 / mechanism 112 / webui 35 / client-sim OK / capability 12 / workspace-scope 9。

### 兼容性

- 宿主要求 DSH `>=0.2.0 <0.3.0`（`engines.dsh` 不变）。
- 存储域 `supermemory` version 1 不变；新表 `model_defaults` 无行即空表；`dispatches.interruptNoticedAt` 与 `outbox.suppressedOf` 为可选字段，旧介质读作缺省，自动兼容无需迁移。

### 已知限制

- 分支会话无法重载插件（BRANCH_RELOAD_DENIED）；重载与 GUI 验收由中枢/用户执行。
- DSH shell 输入框直接发首条消息不触发面板侧中枢标题升级（仅面板发消息会）。
- 会话标题句首「R31 的需求」这类文本会被剥成「的需求」（Rnn+空格规则的既定取舍）。

[1.1.0]: https://github.com/FrogMoo/SuperMemory/releases/tag/v1.1.0
## [1.0.1] - 2026-11-23

补全发布元数据的维护版：新增专有 LICENSE 文件、登记 v1.0.0 发布轮记录，重新打包发布。无功能与行为变更，v1.0.0 用户可按 INSTALL.md「升级」一节平滑升级（亦可停留在 v1.0.0，两者功能等价）。

### 新增

- **LICENSE 文件**：专有许可（All Rights Reserved，`package.json` 增 `license: "UNLICENSED"`）——允许个人自用、阅读源码与提 issue/PR，不允许再分发或基于本软件提供商业服务。了结 v1.0.0「已知限制：仓库暂无 LICENSE 文件」。

### 工程

- `DEV-NOTES.md` §41：v1.0.0 发布轮实测记录（三端一致性、双远程各自账号推送、GitHub API 补推路径）归档。
- 发布包重新打包：`release/dsh-supermemory-1.0.1.zip`（预构建产物 + 生产依赖，随仓库跟踪）。

### 兼容性

- 与 v1.0.0 完全兼容：宿主要求 DSH `>=0.2.0 <0.3.0`；存储域 `supermemory` version 1 不变，无需迁移。

### 已知限制

- 全新空中枢会话在产生首条消息前不显示徽标（宿主 blank 行门控，与既有行为一致）。

## [1.0.0] - 2026-11-23

首个正式 Release：DSH 跨会话记忆插件「话题集记忆 + 派发归档 + 过程内再召回 + 组合工具自动固化」能力集齐，全量闸门（typecheck + 6 套冒烟）通过。

### 新增

- **结论性记忆**：三层结构（标题 + 标签 + 正文）；`memory_remember` / `memory_recall` / `memory_history` 三个模型工具；两级检索（先记忆集合、再精选条目）；按工作区隔离（`workspaceKey`）。
- **记忆版本控制**：同一 key 内容变化时就地更新并升版，旧版本整体归档（只增不减）；`memory_history` 按 key/id 溯源全部版本；旧介质惰性迁移补 v1，不丢数据。
- **记忆集合两级模型**：集合（标题/标签/梗概）→ 条目；归属按相似度分档（高/中复用、低新建），有模型时由模型判定；面板、管理台、自动抽取三条写路径同一套判定。
- **话题集**：中枢/分支会话分组（标题/梗概/标签/成员/默认模型）；recall 命中记忆时一并给出相关话题集；`memory_topicsets` / `memory_new_topicset` / `memory_set_model`。
- **中枢/分支协同**：`memory_dispatch` 异步派发（单发/并行组），结果经 relay 按 `hubSessionId` 回送；分支问题上交（`memory_raise_question`）+ 中枢统一提问（`memory_questions`）；`memory_resume` 续跑中断任务；中断保留分支会话，恢复后由用户决定续跑。
- **过程内再召回**：pre-step 注入卡片，同一请求内可注入多张（去重 + 条数/字符预算），避免模型「失忆」。
- **固化能力（组合工具）**：`memory_toolize` 注册/维护能力；重复流程自动固化为组合工具；内置 `git-sync` 能力（v5）；使用计数与健康度（成败分列、连续失败）；执行门禁与 PATH 兜底。
- **可视化管理**：DSH 内面板（话题集/记忆两级页/固化能力/中枢会话/派发卡）+ 独立 Web 管理台（`/memory ui`，令牌链接）。
- **模型工具面**：共 14 个 `memory_*` 工具；`/memory` 命令族 16 个子命令。
- **会话标识**：中枢会话固定标题前缀「SuperMemory 中枢 · 」；分支/中枢徽标常显（侧边栏 trailing 槽位）；分支会话标题/标签自动生成。
- **维护循环**：回合末自动抽取事实与需求、toolize 记录与回收、记忆整理（正文哈希 + 标记守卫、默认 dry-run）、标题补正、一次性标题迁移（用户手改不覆盖）。

### 工程

- 宿主半边 `lib/supermemory.js` + 浏览器半边 `lib/client.js`（ESM/CJS，产物随仓库跟踪）。
- 6 套冒烟：core / mechanism / webui / client-sim / capability / workspace-scope。
- 一键安装为 DSH profile bundle：`pnpm install:dsh`（官方 bundle 形态，插件页可见可禁用）。
- 发布包 `release/dsh-supermemory-<版本>.zip`：预构建产物 + 生产依赖，解压后一条命令挂载，无需构建、无需外网。
- Git 双远程推送（GitHub + 内网 Gitee），`pnpm git:sync` 一键同步。

### 兼容性

- 宿主要求 DSH `>=0.2.0 <0.3.0`（`engines.dsh`）。
- 存储域 `supermemory` version 1；旧介质自动惰性迁移（记忆版本、扁平记忆、标题补正）。

### 已知限制

- 仓库暂无 LICENSE 文件。
- 全新空中枢会话在产生首条消息前不显示徽标（宿主 blank 行门控，与既有行为一致）。

[1.0.1]: https://github.com/FrogMoo/SuperMemory/releases/tag/v1.0.1
[1.0.0]: https://github.com/FrogMoo/SuperMemory/releases/tag/v1.0.0
