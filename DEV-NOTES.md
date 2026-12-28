# SuperMemory 开发运维笔记（Dev Notes）

> 记录实现期间在真实宿主上验证过的加载机制、开发回路、关键决策与发布验证。
> - 最新项目架构与核心流程图：[docs/architecture.md](docs/architecture.md)
> - 历史轮次归档（R1–R58，§1–§70）：[docs/archive/DEV-NOTES-R1-R58.md](docs/archive/DEV-NOTES-R1-R58.md)

## 71. R59：会话命名独立化（核心服务 / 迁移对账 / 重命名恢复 UI / 文档与矩阵）（2026-11-27）

R43 的「中枢名字恒为 新会话」来自一个具体的宿主约束错误：在 `session/event` 监听器里同步
append/rename，被宿主的重入保护拒绝，而空 logger 把错误吞掉、镜像却已写成主题。R59 把命名拆成
**状态表 + 单写入口 + 延迟调度 + 观察者**，并补上迁移/对账/展示回落/面板操作与完整验收矩阵。

### 71.1 提交（本地，双推见 71.8）

| 提交 | 内容 |
|---|---|
| `c6e7841` | Phase 1a：`src/session-title/`（types/policy/state/host/defer/gate/observe）、`session_titles` 表 + domain v2（compatibleVersions [1]）、单写入口、延迟写、80 bytes、R59-1..10 |
| `f6caae0` | Phase 1b-1：`session-titles` v1 迁移（processed/pending、cold 不阻塞）、启动对账/首次活动重试、resolve 展示回落、分支 durable 80 bytes、旧 hub-titles pending 钩子退役、R59-11..15 |
| `4fc8c9e` | Phase 1b-2a：`autoTitle`（同 v2 加字段）、手动/外部 lock 保留自动标题、reset/rename/repair remote + 面板 UI、分支 host+dispatch+member 同串、R59-16..19 |
| 本轮 docs 提交 | `docs/session-title.md`（含 A–J 矩阵）+ 本 §71 + panel/continue 自动化补齐（R59-20..22） |

### 71.2 关键文件

- 服务：`src/session-title/{types,policy,state,host,defer,gate,observe,migrate,reconcile,resolve,member,durable,index}.ts`
- 接线：`src/index.ts`（observer + startupSessionTitles）、`src/panel.ts`（remote）、`src/client/*`（UI/locales）
- 复用：`src/hub-sessions.ts`（rail/管理台同源 resolver + 视图状态）、`src/hub-branches.ts`（分支行 titleState）
- 文档：`docs/session-title.md`（根因/状态机/80 bytes/defer/迁移/UI/domain/排障/A–J 矩阵）

### 71.3 行为要点

- 宿主标题唯一权威；`hub_sessions.title` 同串镜像；分支 `dispatches.title`/`members[].title` 同串。
- 状态机 provisional→named 只一次；named 自动 no-op；宿主中性重置可重写同一 desired；
  外部非中性 → user-locked；locked 自动 no-op；`autoTitle` 在手动/外部 lock 时保留，供 reset。
- 所有事件内写走 `deferTitleTask`（microtask + 重入 setTimeout 重试 ≤3）；claim 区分自写/外部改名。
- 80 UTF-8 bytes：code point 安全、前缀保留、`…` 计入预算；手动输入超限报错不截断。
- 迁移 `session-titles` v1：收养非中性宿主、修复中性宿主+镜像、cold pending 不阻塞收敛；
  旧 `hub-titles` pending 钩子退役，避免双写。
- 面板：中转行/分支行重命名；hub 当前卡 reset/repair；cold → `needsOpen`（不 resume、不写）。
- continue/resume：member 标题稳定；dispatch 新行 title 对齐稳定串（`syncDispatchTitle`），不自动改名。

### 71.4 测试（本轮实测）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；client 185,090 bytes（含新 UI/locales）。
- `pnpm smoke`：本轮（R59）串行链为**七套**，全绿——core **43** / mechanism **141** / webui **35** / client-sim OK /
  capability **20 组** / workspace-scope **6 组** / skill **27 组**（`smoke` 链现已扩到 17 套，见 §74.5）。
- R59 用例：1..22（状态机、defer、80B、迁移、对账、展示、durable、面板 remote、重载、continue、
  autoTitle、live repair/legacy 回落）；R59-9 为架构扫描（host.ts 外无宿主标题写）。

### 71.5 只读迁移验证（不写线上 store）

- 线上 store 复制到临时目录后跑最终代码 dry-run：3 个受影响中枢（`session-mwuqyqdd-wfvw5w` /
  `session-mwuqyr57-pf6x14` / `session-mwuqysn0-48ykb4`）宿主=新会话、镜像有主题 →
  desired 单前缀、80/78/79 bytes、cold=deferred / live=rename；快照 SHA 前后一致，线上 store SHA 未变。
- Phase 0 记录 2 个，1b-1 快照实测 3 个（含本轮中枢）；规则一致处理。

### 71.6 风险 / 边界

- domain version 2 写后，降级到 pre-R59（只接受 v1）会 `version-mismatch`；回滚前备份/迁移介质。
- `autoTitle` 加在同一 v2（未再升版）；旧行无该字段时 reset 从镜像/member/topic 回落，仍无则明确报错。
- 分支 rename/reset 会重写该分支全部 dispatch 的 `title`（保留 `task`）。
- cold 修复不直接 rename（无安全 API），依赖打开会话/首次 live 事件/下次启动。
- 真实 reload/重启无法在分支内执行；插件当前仍是旧代码，需中枢侧重载后按 71.7 验收。

### 71.7 人工验收（中枢重载后）

1. 重载插件并刷新 GUI；新建**不发言**中枢 → 「<工作区> · 新会话」。
2. 在该会话 shell 发首条消息 → 「<工作区> · <主题>」，只变一次；面板首条消息同样。
3. 面板重命名 → 宿主侧栏/镜像同步；自动事件/重载不覆盖；「恢复自动命名」写回 auto。
4. 派发一个分支并 continue：分支卡片/宿主/成员标题一致且不变；超 80 bytes 有明确错误。
5. 冷会话点「修复标题」→ 提示打开；打开后自动修复；旧「新会话」中枢迁移后正确。
6. 对照 `docs/session-title.md` 附录 A 矩阵逐项打勾。

### 71.8 双推

按 `docs/git-sync.md` / 固化能力 `git-sync-supermemory`：先 dry-run，再真实 push Gitee + GitHub，
逐端核验 main commit 一致；GitHub 端点失败时按能力文档 API 补推路径处理，不强推。结果以本轮报告为准。

---

## 72. R60：中枢权限放行会话历史只读工具（session_* 默认勾选 + 独立分组 + 只读徽标）（2026-11-27）

对应需求（用户裁决选项 2）：5 个 `session_*` 工具（宿主 `@deepseek-ai/dsh-tool-session-query`，全局注册、只读、按调用 agent 做工作区授权）此前落在「宿主内置 / 未归属」组且默认拒绝；本轮改为**默认放行 + 独立「会话历史（只读）」分组 + 只读徽标**。

### 72.1 实现（src/hub-policy.ts）

- `HUB_CATALOG_GROUPS.session = 'source:session'`；`inferHubToolSource` 在 `schedule_*` 之后、兜底之前新增 `session_*` 前缀规则（`kind:'session'`、`label:'会话历史（只读）'`、`inferred:true`）；动态与回退两条目录路径共用该函数，分组一致。
- `hubSourceRank`：`session` 排 4（调度之后、声明来源之前），既有组相对顺序不变；`HubCatalogSourceKind` 增加 `'session'`。
- 新增 `SESSION_HISTORY_TOOLS`（5 个显式名，依据=包源码 apply() 恰好注册这 5 个）+ `isSessionHistoryTool()`：**前缀管分组、名单管徽标与默认白名单**。
- `hubCapabilityNoteKey` 升级为 `hubCatalogNoteKey`（新增 `sessionReadonly` 返回值），4 个调用点同步；`DEFAULT_HUB_TOOLS` 在「只读查看」段并入 `...SESSION_HISTORY_TOOLS`（与 read/glob/grep 同列）。
- **未锁定、未进 HOST_SESSION_TOOLS**：存盘行可关闭、恢复默认即回；清理语义与普通运行时工具一致（运行时在→保留，不在→清，不误判失效）。

### 72.2 面板（src/client/panel-page.tsx / locales.ts）

- 组标签 `source:session` → 「会话历史（只读）」（中英）；新徽标 `noteKey==='sessionReadonly'` → 「只读」+ hover 说明（中英）；R39 规则注释补 `session_*`。

### 72.3 断言与闸门（实测）

- core-smoke：`ALLOWED_DEFAULT` +5；R39-1 假运行时加入 2 个 session 定义，组顺序插入 session 组，断言标签/推断/徽标/勾选跟随/可用/非失效；清理断言（在→保留、不在→清 3 项）；回退目录断言（组+徽标+默认启用+非合成）；默认谓词 5 项全放行，R36-1 的 hub guard 循环随之覆盖（不再返回 HUB_TOOL_NOT_IN_ALLOWLIST）。
- mechanism-smoke：R39-1 面板服务断言 session 组/徽标（存盘行决定勾选态）；新增 R60 块——无存盘行时五项默认勾选、可关闭、恢复默认回、清理不误判失效。
- capability-smoke：面板徽标/组标签接线 + 中英文案断言（zh/en 各 3 条）。
- 独立实证（/tmp 脚本，非仓库文件）：resolveRole=hub 下 5 工具全部 ALLOW；`brand_new_future_tool`/`bash` 仍 DENY `HUB_TOOL_NOT_IN_ALLOWLIST`；分支会话不受影响。
- 闸门：`pnpm typecheck` 双端 0 错；`pnpm build` exit 0（宿主 13 文件 991.46 kB + client 192.45 kB，wrap 185924 bytes）；`pnpm smoke` 本轮（R60）七套件全绿（core/mechanism 链式 exit 0 且 R60 断言 ok；webui 35 checks；client-sim SIM SMOKE OK；capability 20；workspace-scope 6；skill 27；现行链已 17 套，见 §74.5）。

### 72.4 假设与已知限制

- 徽标只给 5 个已验证只读的工具；未来新 `session_*` 工具仍进该组，但无徽标直至加入名单（前缀规则自动分组）。
- 默认放行≠锁定：用户可在面板关闭，guard 按行现读生效；恢复默认即回。
- 若宿主卸载该包，白名单项转失效并被「一键清理」移除——与普通运行时工具同一语义（设计行为）。
- 未重载插件、未 commit/push（由集成轮处理）。

### 72.5 发布轮（v1.5.0，2026-11-27）

- **版本**：1.4.1 → **1.5.0**。依据：R60 是行为新增（默认放行 5 个工具 + 新来源组 + 只读徽标），按 semver 走 minor；npm registry 现有最新为 1.4.1，1.5.0 未被占用。
- **文档同步**：CHANGELOG 新增 `[1.5.0]`；README 头部把「包名 / 版本 / 许可」从 1.3.5 + 专有许可一举修正为 `@frogmoo/dsh-supermemory` / 1.5.0 / MIT（该头部自 1.4.0 改名与 1.4.1 换许可后一直没同步）；README §5.1 与 INSTALL 方式 A 的安装示例版本范围 `^1.4.0` → `^1.5.0`。
- **闸门（真跑）**：`pnpm typecheck` 双工程 0 错 exit 0；`pnpm build` exit 0（宿主 13 文件 991.46 kB + client 192.45 kB，wrap 185,924 bytes）；`pnpm smoke` 当时（v1.5.0 发布轮）七套全绿（core 43 / mechanism 142 / webui 35 / client-sim OK / capability 20 组 / workspace-scope 6 组 / skill 27 组；现行链 17 套，见 §74.5）；`npm pack --dry-run` **20 条目 / 367.0 kB**，只含 `lib/` 14 文件 + package.json / cordis.patch.yml / README / LICENSE / CHANGELOG / INSTALL，无凭据/临时文件。
- **提交与 tag**：单条提交（R60 源码 + 测试 + 文档 + 版本号 + `lib/` 重建），中文提交信息写文件后 `git commit -F`；附注 tag `v1.5.0`。
- **推送**：按 [docs/git-sync.md](../docs/git-sync.md) / 固化能力 `git-sync-supermemory`，先 `pnpm git:sync --dry-run` 看计划、再真跑推 main；tag 单独推，逐端核验 main commit / tag 对象 SHA / tag 指向 commit。
- **Release**：GitHub **source-only**（git 面不可用时走 `scripts/github-api-release.mjs` 的 API 兜底），不上传自建 zip/tgz。
- **npm**：`npm publish --access public`（本机为 granular token，package:write + bypass 2FA）；registry / access 以 `publishConfig` 为准。
- 各远端最终 SHA、npm tarball / shasum / dist-tags、Release URL 属于**可变运行时事实**，不写进 tag 指向的提交（否则每次发布都要为写哈希再改一次版本）；以本轮发布报告与 SuperMemory 记忆为准。

## 73. R62：会话模型解析与持久化修复——插件创建/恢复/唤起的会话永不再"没有 provider/model"（2026-12-05）

### 73.1 真实症状与根因

用户侧看到的是：插件创建的中枢/分支会话第一轮就失败，日志里只有 UNKNOWN，没有任何模型路由。宿主
`dsh-agent-loop` 的 `Agent.preStep`（0.2.2-rc.5）在开游前做了这件事：

```js
const selection = this.model.current();
if (selection === void 0) throw new Error(`agent "${this.id}" has no provider/model: set AgentOptions.provider and AgentOptions.model or record a model selection`);
```

`AgentModel.current()` 的语义是 `recorded(pending ?? lastUsed) ?? 创建时的 options`，而 `select()` 才会
往会话里追加 durable 的 `model/selection`。于是旧链路有三个叠加的缺口：

1. **创建**：`createHubSession` / `createTopicSetSession` / `acquireBranch` 在"没有 `model_defaults` 行"
   时**不传 AgentOptions**（等于创建裸 agent）；`createTopicSetSession` 甚至从不读话题集默认模型。
2. **持久化**：即便创建时带了 options，那也只是**内存里的 fallback**——进程重启/宿主 GUI 自己 resume
   时没有人再传 options，会话就"没有模型"了（这正是 2026-11-29 那个插件中枢的真实成因）。
3. **恢复/唤起**：panel 发消息、memory_resume、reconcile 重派发、branch-restore 重新 attach、
   relay 回送中枢，全部直接 `followup()`，从不校验模型；失败被宿主推迟到 turn 里以 UNKNOWN 出现。

R41 的默认模型（`model_defaults`）与 R61 的思考强度/错误恢复都没有修这个缺口：R41 只处理"有默认行"
的情况，R61 只处理"用户裁决后换模型"的续跑。

### 73.2 统一解析入口（唯一优先级）

`src/model-resolve.ts` 是唯一入口：`resolveModelForSession`（优先级）与 `ensureAgentModel`（守卫 +
持久化）。顺序固定为：

| # | 来源 | 说明 |
| --- | --- | --- |
| 1 | `explicit` | 启动器显式选择 / `memory_set_model` / `memory_resume` 的 model（用户裁决） |
| 2 | `memberOverride` | 分支级持久覆盖（`/memory model branch`、面板）——用户决定，紧跟显式 |
| 3 | `topicSetDefault` | 话题集默认模型 |
| 4 | `workspace` | 工作区 kind 默认（hub / branch，表 `model_defaults`） |
| 5 | `hub` | 中枢 agent 的**当前** selection |
| 6 | `host` | 宿主默认：`ctx.agentDefaultModel.currentSelection()` |
| 7 | 无 | 调用方必须拒绝创建/唤醒，并给出可操作原因 |

- 宿主服务用**可选 `ctx.get('agentDefaultModel')`** 读取（不新增 inject）：服务缺失/旧宿主/空
  `provider`/`model` 一律视为"没有宿主默认"，绝不伪造路由；`reasoningEffort` 原样保留。
- 完整 selection 的判定在 `asSelection()`：provider+model 都必须是非空字符串。
- `ensureAgentModel`：agent 无 `model` 接口（旧宿主）→ `ok:'unsupported'` 降级；已有**不同**选择 →
  `kept` 绝不覆盖；已有**相同**选择 → 仍 `select()`（已记录时 no-op；只在创建 options 里时正是把
  fallback 变成 durable 的一步）；没有选择 → 解析后 `select()` 并回读确认；解析不到 → `ok:false` +
  「该会话没有可用模型…请先在 SuperMemory 面板「设置 → 默认模型」…」；`select()` 抛错/回读仍空 →
  同样 `ok:false` 且带原因（异步错误可诊断）。
- `ModelUnavailableError`（code `MODEL_UNAVAILABLE`）让派发/续跑路径把它归类为 `model-route`
  确定性错误（阻塞问题），而不是 UNKNOWN。

### 73.3 接入的入口（全部）

| 入口 | 位置 | 行为 |
| --- | --- | --- |
| 新建中枢 | `src/panel.ts:1733` `createHubSession` | 解析 → 无则**拒绝创建**（不建裸会话）→ options + `guardCreatedModel` 持久化 |
| 新建话题集会话 | `src/panel.ts:1658` `createTopicSetSession` | 话题集默认也参与；同样拒绝裸创建并持久化 |
| 面板发消息 | `src/panel.ts:1506` `sendSessionMessage` | **先**取/恢复 agent → 守卫（role=hub/branch，带成员覆盖/话题集默认）→ 才构造消息与 followup；失败即拒绝 |
| 面板话题集回复 | `src/panel.ts:2005` `followupTopicSet` | 新分支必须有路由；resume 带路由；followup 前再守卫 |
| 派发/续接分支 | `src/dispatch.ts:1014` `acquireBranch` | live/held/resume 全路径 `ensureBranchAgent`（`dispatch.ts:167` 定义）；新分支无路由 → `ModelUnavailableError`；fork 同（`forkFromParent`） |
| 派发失败分类 | `src/dispatch.ts:773` `dispatchOne` | `ModelUnavailableError` → `model-route`/确定性/阻塞问题 + 可操作回执 |
| memory_resume | `src/resume.ts:488` | 续跑前守卫；不可解析 → 直接 error，**不建回执行、不 followup** |
| 重启对账重投 | `src/reconcile.ts:198` | 恢复分支后守卫；不可解析 → 行标 `failed/model-route` + 真实回执，不 followup |
| 启动重新 attach | `src/branch-restore.ts:254` | resume 后守卫；不可解析 → 记入 `failed`（保留会话、下次可修） |
| relay 回送中枢 | `src/observe.ts:657 / 779` | 中枢无模型 → **不 followup**，投递保持 pending（可重试），日志给原因 |
| 启动对账补投 relay | `src/reconcile.ts:315` | 同上（pending 行在 hub 重新上线时补投）：无模型 → 行保持 pending，不唤醒 turn |

R61 的显式 `options.model` / `applyBranchModelOverride` / 成员行 `reasoningEffort` 语义全部保留：
本轮的解析器把它们当作"显式/分支覆盖"放在最高优先级，不改变既有裁决路径。

### 73.4 旧会话懒修复（安全、幂等、不批量改库）

`src/hub-model-repair.ts:65` `repairPluginHubModels`，在启动链 hub 记录迁移之后执行一次
（`src/index.ts:547`）：

- 只遍历**插件自己的 hub 表**（`store.hubs`，即由面板/派发/话题集根创建的中枢）；
- 只修**当前 live**（`ctx.agents.get` 有 agent）的会话——冷会话不会被 resume 只为写一条事件；
- 只修 `model.current()` 为空的会话：已有 pending/lastUsed/用户显式选择的一律跳过；
- `select()` 对已记录的选择是 no-op，因此重复执行天然幂等（`R62-6` 断言第二次 repaired=0）；
- 每次最多 `HUB_MODEL_REPAIR_LIMIT=64` 行，每条修复写一行审计日志（id ← 路由/来源），失败只 warn；
- 真正的主力仍是**打开/发消息/恢复时的懒修复**（73.3），启动趟只是给已开着的会话一次机会。

### 73.5 文案修正（设置页不再暗示裸创建）

`src/client/locales.ts`：`settings.models.follow` → 「跟随宿主默认（最终回退）」；
`settings.models.hint` 说明"解析到的模型会写进会话、重启后仍有效；全都没有时提示先配置模型，而不是
创建一个没有模型的会话"；`settings.models.precedence` 补全为 显式 > 分支覆盖 > 话题集 > 分支默认 >
中枢当前 > 宿主默认（新建中枢：显式 > 中枢默认 > 中枢当前 > 宿主默认），并写明"全空不创建裸会话"。
`createSessionWithOptions` 的注释同步改成"options + durable selection"。

### 73.6 断言与闸门（本轮实测）

- `scripts/mechanism-smoke.mjs`：**改写**把缺陷固化成预期的旧断言（原
  `after reset the host default applies (no forced model)` → 断言无 agentOptions）为
  **宿主默认同时落 options 与 `model/selection`**；新增 **R62-1…R62-6**：
  优先级六档（含空宿主默认=无、reasoningEffort 完整）、守卫语义（自愈/不覆盖/同路由补齐/不可解析/
  写入失败/无 model 接口降级）、创建入口（宿主默认/全空拒绝且不 create）、发送入口（live 自愈/
  拒绝时不 followup/用户模型不动）、分支链路（三链全空回退宿主；无宿主则可操作错误 + 不建分支 +
  行分类 model-route）、旧会话懒修复（只修 live 无记录、用户选择与冷会话不动、幂等）、relay 回送
  （中枢无模型不 followup 且保持 pending；有宿主默认可自愈后再投递）。
  顺带为需要新建会话的既有 fixture 补上 `agentDefaultModel` 假服务（R59-10 / F3 / R30-B4 / R19 并行组 /
  R24-2 / R25-2 / R23 stubCtx）。
- `src/panel.ts:452` `setPanelMessageFactory`：host-free 冒烟无法解析宿主消息工厂，这是发送路径守卫
  测试的唯一缝（生产不调用；测试结束复位）。
- 闸门（真实执行）：`pnpm typecheck` 双工程 **exit 0**；`pnpm build` **exit 0**（宿主 13 文件
  1.05 MB + client 200.93 kB，wrap 194,103 bytes）；`pnpm smoke` **exit 0**：core **43** /
  mechanism **148** / webui **35** / client-sim **SIM SMOKE OK** / capability **20 组** /
  workspace-scope **6 组** / model-recovery **11 组**。mechanism 的 R62 断言为 **R62-1…R62-7**
  （149 项）。

### 73.7 剩余风险与需要中枢执行的动作

- **必须先重载插件**才生效（本轮未重载、未提交）：`plugin_manager` 重载 dsh-supermemory，然后刷新 GUI。
- 重载后：既有"裸"中枢只要被打开/发消息/被派发，就会自动补模型；启动趟只能覆盖重载时仍 live 的会话。
- 若某个部署**既没有**工作区默认、**也没有**宿主默认：新建会话会被拒绝并提示配置（这是有意的——
  创建必然失败的会话没有意义）；用户可显式选模型或先设置默认。
- 宿主 GUI **自己** resume 一个从未被本插件补过模型、且宿主默认也为空的冷会话时，本插件无法介入
  （那条路径不经过插件）；一旦该会话被本插件的发送/续跑/回派路径处理，就会自愈并持久化。
- 本轮与并行的 R61（思考强度/错误恢复/成员覆盖）在同一工作树：R61 的 `reasoningEffort` 字段与
  `memory_resume` 裁决参数被本解析器当作最高优先级的显式输入保留；集成轮需按顺序 typecheck/build/smoke
  再重载。


## 74. v1.7.0 发布轮：话题集注入治理 D1–D7（2026-12-11）

> 决策文档：[docs/topicset-injection-governance-decision.md](docs/topicset-injection-governance-decision.md)（§10 实施记录）；
> 发布就绪与复验：[docs/topicset-release-readiness.md](docs/topicset-release-readiness.md)（§0 复验、§0.6 发布执行）。
> 结论先行：**D1–D7 全部落地，默认 `candidate-gated`**；`lib/` 已重建（13 个 `.js`），全量闸门 exit 0，随 `v1.7.0` 单条发布提交入库。

### 74.1 落地结构（新增 4 个源文件）

| 文件 | 职责 |
|---|---|
| `src/topicset-plan.ts` | 唯一候选来源：生成 → 通用词/流程令牌过滤 → 门控 → high/medium/none 分档 → 诊断 → 卡片渲染与 token 预算 |
| `src/topicset-turn.ts` | 每轮 plan 缓存 + 唯一一次状态写入，让 route 与 prestep 用**同一份** plan（同源同序的物理保证） |
| `src/topicset-doctor.ts` | `/memory doctor` 的只读体检：findings / 限制 / 建议人工动作，不写库 |
| `src/topicset-actions.ts` | 显式激活/取消等动作，与 `/memory switch` 共用 `switchTopicSet` |

接线：`src/route.ts`（提示、@ 精确匹配、漂移挂起、候选让位共享预算）、`src/prestep.ts`（话题卡进同一 token 池、分支清单上限、整卡不注入）、`src/dispatch.ts`（sticky 校验 active、自动路径不写 routing、显式 `topicSetId` 优先）、`src/topicset-match.ts`（统一分档与候选顺序）、`src/topicsets.ts`（deactivate / 归档语义）、`src/tools.ts`（`memory_recall` 的 `topicSets` 标注、`memory_topicsets activate|deactivate`）、`src/commands.ts`（`/memory doctor`、`/memory switch off`）、`src/index.ts`（3 个新配置键、topicTurn 装配）、`src/maintenance.ts` / `src/title.ts`（停止摘要追加原话、标题前缀清洗）。

### 74.2 三面显式名字解析（D5 复验修复的关键）

`resolveTopicName` 是唯一入口，`route` 的 @ 分支、`/memory switch`、`memory_topicsets activate` 共用：

1. 规范化：NFKC → 空白折叠 → 去前导 `@` → 拉丁小写；
2. **完整标题逐字相等**（`R30：记忆版本控制…` 这类带冒号标题可整段 @ 命中）；
3. **受边界约束的首词/短 ID**：名字后必须是空白 / **冒号** / 句读 / 括号等边界（`@R30` 命中唯一的「R30：…」；`@任务` 命中两个「任务…」集合 → 列候选、`activation=forbidden`、不写 routing）；
4. 普通消息 `@user: hello …` 仍在第一个冒号处截断，不会被吞长后误激活。

> 12-08 的实现把 `:`/`：` 当终止符，导致带冒号标题既不能整段 @ 也不能首词 @；且旧短名匹配会把「任务：甲 / 任务：乙 / 任务 在…」的歧义误判为唯一命中。复验已修，见 `topicset-plan-smoke` 第 12–13 节。

### 74.3 同一质量门（D4 复验修复）

`topicCandidatesAllowed` 是自动面与显式面共用的**唯一**质量门：empty / short / generic-only 查询在两面都返回零候选；具体查询在显式面可宽查（放宽分数，不放宽查询质量）。prestep 记忆卡的「相关话题集」行与分支清单改用 `autoTopicCandidateItems`，修掉「候选卡已 abstain、记忆卡仍附话题集」的同轮自相矛盾。

### 74.4 默认值与回退

```text
route.planProfile   = candidate-gated   # legacy | candidate-gated | unified
route.topicShadow   = true              # unified 灰度期只并行计算、只记 diff
route.topicMaxTokens= 480               # 单张话题卡上限，只收紧模块硬上限
route.driftTurns    = 3                 # 连续低相关轮数，达到即挂起
route.driftThreshold= 0.2               # 只被 legacy 读取，单位=归一化重合度
```

- `legacy` 可回退匹配与卡片形态，**但 D2（自动路径永不写 `activeTopicSetId`）不随 legacy 回退**——激活只来自显式 @、面板、`/memory switch`、`memory_topicsets activate`。
- `route.llmFallback` / `classifierProvider` / `classifierModel` **未实现**，开关不生效，别当已启用能力。
- 挂起 ≠ 删除：routing 计数与成员/episode/requirement 全部保留；显式入口恢复并清零计数。

### 74.5 冒烟与闸门（本轮实测）

- 新增 4 套：`topicset-plan-smoke`（59）/ `topicset-dispatch-smoke`（10）/ `topicset-doctor-smoke`（11）/ `topicset-integration-smoke`（11）；`smoke` 链 13 → **17** 套。
- `pnpm typecheck` / `pnpm build` / `pnpm smoke`（17 套）/ `pnpm smoke:badge`（7 组）全部 **exit 0**；连续两次 `pnpm build` 的 `lib/` 字节完全一致（确定性自检）。
- `npm pack --dry-run`：`1.7.0`、**19** 条目、`lib/` **13** 个 `.js`、无旧 hash chunk、无 `src/`/`scripts/`/`node_modules/`。

### 74.6 剩余风险与需要用户执行的动作

- **必须重载插件**才在宿主生效：`plugin_manager` 重载 `dsh-supermemory`，再刷新 GUI（本轮不重载）。
- 重载后抽检：`/memory doctor` 只读幂等、`/memory switch off` 能取消激活、候选卡不再改激活集、`@带冒号标题` 能显式激活。
- npm 发布停在 staged：需要用户提供 6 位 OTP 执行 `npm stage approve <id>`；OTP 不落盘、不回显。
- 存量治理（标题前缀 / 摘要原话 / 碎片化集合）仍是**只读报告 + 人工确认**，没有 apply。

---

## 75. v1.7.1 发布轮：发布包静态资源、i18n 占位符与仓库清理（2026-12-13）

> 结论先行：三处修复（发布包缺 `src/web/`、placeholder raw key、发布形态无断言）已落地；源码按子域拆分、历史一次性材料清理完成；`lib/` 重建为 **15** 个 `.js`，全量闸门 exit 0，随 `v1.7.1` 单条发布提交入库。
> 仍未做：真实 GUI 验证（需宿主重载后人工确认）。

### 75.1 缺陷与根因

1. **发布包缺 Web 管理台静态资源**：`src/webui.ts` 运行时按 `../src/web/` 读 `index.html`/`app.js`/`style.css`，但 `package.json` 的 `files` 白名单没有 `src/web`，`scripts/package-release.mjs` 的 zip staging 也没复制；registry 安装后管理台只剩降级页、静态资源 404。
2. **为什么一直没被发现**：`webui-smoke` 与人工验证读的都是 checkout 里的 `src/web/`，覆盖不到「只含发布文件的安装树」。发布形态必须被断言，而不是靠"本地能打开"。
3. **placeholder raw key**：R44 删除「增加记忆」表单时把 `memory.title.placeholder` / `memory.tags.placeholder` / `memory.new.placeholder` 当死键删掉，但记忆编辑器与能力编辑表单仍用 `t()` 取它们，界面直接显示 key 字面量。

### 75.2 修复

| 位置 | 改动 |
|---|---|
| `package.json` | `files` 增加 `src/web` |
| `scripts/package-release.mjs` | `WEB_ASSETS` + `stageWebAssets()`；前置检查/zip staging/`.tgz` 结构校验都要求三个静态文件；新增 `--verify-web` |
| `src/webui.ts` | 导出 `resolveStaticDir(from)` / `serveStatic(...)`，支持注入模块 URL；运行时行为不变，缺资产 404 + `src/web` 提示 |
| `scripts/webui-smoke.mjs` | +5 项 release-shape：`files` 覆盖 / `npm pack` 实条目 / zip staging / 只含发布文件的包根能服务资源 / 缺资产 404 |
| `src/client/locales.ts` | 补回三个 placeholder 中英文案 |
| `scripts/core-smoke.mjs` | +1 项 i18n 完整性：字面量 `t('key')` 在 zh/en 齐全非空且键集对称；placeholder 可读性断言 |

### 75.3 仓库清理与拆分

- 拆分：`capability.ts` → `capability/*`、`panel.ts` → `panel/*`、`skill-forge.ts` → `skill-forge/*`、`tools.ts` → `tools/*`、`client/panel-page.tsx` → `client/panel/*`；facade 保留原入口。
- 公开导出对拍：HEAD 的 `capability/panel/skill-forge/tools` 导出集合在新模块中 **0 缺失**；`src/` 净减约 250 行（重复实现/失效注释）。
- 删除：`IMPLEMENTATION-REPORT.md` / `R20-REPORT.md` / `可行性分析与实现方案.md` / `memory-cleanup-20261122/` / `release/` 下 4 个历史 zip；`DEV-NOTES` R1–R58 归档至 `docs/archive/DEV-NOTES-R1-R58.md`。
- 新增 `docs/architecture.md`；README / INSTALL / `docs/architecture.md` 版本与目录同步到 1.7.1。

### 75.4 闸门（本轮实测）

- `pnpm typecheck` exit 0；`pnpm build` exit 0（宿主 14 文件 1.26 MB / `lib/supermemory.js` 388.37 kB，client 203.99 kB，wrap 197,539 bytes，`lib/` 共 15 个 `.js`，连续两次字节一致）。
- `pnpm smoke` exit 0（17 套）：core 44 / mechanism 149 / collections 7 / metadata 8 / retrieval 12 组 / prestep 7 组 / branch 21 组 / plan 59 / dispatch 10 / doctor 11 / integration 11 / webui 40 / client-sim OK / capability 20 组 / workspace-scope 6 组 / skill 27 组 / model-recovery 11 组。
- `pnpm smoke:badge` exit 0（7 组）。
- `npm pack --dry-run`：1.7.1、**24** 条目（含 `src/web` 3 个）、486.3 kB / 解包 1,667,239 B；无 `node_modules`/`release`/`.obsidian`/`.git`/`.dsh`/`.supermemory-export.md`。

### 75.5 剩余风险与需用户执行的动作

- 需在 DSH 中重载插件后再验收：管理台 `/memory ui` 的 app.js/style.css 能加载（本次从 registry 安装形态修复）、记忆编辑器 placeholder 正常显示。
- 发布链：双推 / 附注 tag / GitHub source-only Release / npm stage + OTP 的最终结果以本轮发布汇报为准；OTP 由账号持有人提供，不落盘。

---

## 76. v1.9.0 发布轮：DSH 0.3.0-rc.2 适配收尾（2026-12-16）

> 结论先行：DSH 0.3.0-rc.2 适配进入发布：上一轮 10 项审查问题全部修复，真实验证又发现并修复 2 个缺陷（`src/web/app.js` 管理台多余 `.join`、重启恢复保留分支未传 recorded capability）；新增 `tsconfig.dsh03.json` + `_dsh_src` 的 0.3.0-rc.2 真实类型包，`lib/` 重建，全量闸门 exit 0；随 `v1.9.0` 单条发布提交入库。

### 76.1 改动

- 能力档位（`src/capabilities.ts`）：静态 deny 覆盖 DSH 0.3 工具名，永不 deny PTC `run_code`；清单探测 `registrations.getAll` → `names()` → `getAll` → `definitions`，PTC 根下回退静态 deny，`inventory` 诊断字段。
- 能力注册（`src/capability.ts`）：Cordis 4.x `ctx.tools` 每次读取新 Proxy → 作用域宿主按插件 `ctx` 共享；0.2.x 两参 `register(def, { when })` 走结构视图。
- 派发/恢复（`src/dispatch.ts`、`src/panel/sessions.ts`、`src/panel/settings.ts`）：`compositionSetup` 安装 `installModelSelection` + 预设挂载 + 能力档位；`agentPresets` 支持 `defaultId/composedPreset/resolve`；`applyCapabilities` 使用 `agent.ctx.tools`；中枢目录读 `registrations.getAll` + 实时 agent/preset 作用域；清理失效权限时 `acquireScope` 默认预设作用域。
- 结构化宿主读取（`src/services.ts`）：`liveSessionOf` / `promptRegistryOf`；`src/index.ts`、`src/maintenance.ts`、`src/resume.ts`、`src/reconcile.ts` 接入；`engines.dsh` 收紧为 `>=0.2.0 <0.4.0-0`。
- 分支能力保留：`branchCapabilityProfile`（`src/branch-meta.ts`）；启动恢复 `src/branch-restore.ts`、面板冷会话恢复、`src/reconcile.ts` 死分支恢复均经 `compositionSetup(..., capabilities)` 重新施加记录/默认档位。
- 修复：`src/web/app.js` 管理台中枢会话页签多余 `.join('')`。
- 类型基线：`tsconfig.dsh03.json` + `_dsh_src` 下 19 个 0.3.0-rc.2 包（含 `.tgz` 与 cordis 4.2.0）；`pnpm typecheck:03` 闸门入 `package.json`。
- 文档：CHANGELOG [1.9.0]、README / INSTALL / docs/architecture.md / docs/release.md 同步；`package.json` `files` 仍不含 `_dsh_src/` / `tsconfig*`（`npm pack --dry-run` 24 条目）。

### 76.2 闸门（2026-12-16）

- `pnpm typecheck` exit 0；`pnpm typecheck:03` exit 0；`pnpm build` exit 0（`lib/` 14 个 Host chunk + `lib/client.js`，wrap 343,438 bytes）。
- `pnpm smoke` exit 0（17 套）；`pnpm smoke:badge` exit 0（7 组）；`node scripts/memory-organize-smoke.mjs` 8 checks passed；`node scripts/tool-schema-probe.mjs` 真实宿主（DSH 0.3.0-rc.2）4/4 passed。
- `npm pack --dry-run --json`：24 文件 / 535,403 B（解包 1,890,302 B），含 `src/web` 三文件，无 `_dsh_src`、`tsconfig*`、`node_modules`。

### 76.3 发布链结果

- 单条发布提交 + 附注 tag `v1.9.0`；`pnpm git:sync` 双推（GitHub + Gitee）；GitHub source-only Release（`assets` 为空）；npm：`npm stage publish` / 用户 OTP + `npm stage approve`（OTP 不落盘）——最终 SHA / stage id / 审批状态以本轮发布汇报为准。

---

## 77. v1.10.0 发布轮：DSH 0.4.0-alpha.1 / 0.4.0-rc.1 兼容适配（2026-12-28）

> 结论先行：DSH 0.4 双基线（alpha.1 / rc.1）兼容适配、会话永久删除生命周期清理、插件启停客户端联动、原生新会话默认模型全部落地；`lib/` 重建为 14 个 Host chunk + `lib/client.js`，全量闸门 exit 0；随 `v1.10.0` 单条发布提交入库。

### 77.1 改动

- 宿主 0.4 兼容：`engines.dsh >=0.2.0 <0.5.0-0`；fork 走 `readonlyView().fork()` + `createFromData()`（0.2/0.3 保留回退）；`WebServer` 路由 `auth: 'anonymous'` + 插件自身 `?k=` 令牌门禁；`sessionPersistenceOf` 结构化读取，移除与宿主 0.4 类型基线冲突的模块声明；`@deepseek-ai/dsh-llm/types` paths；工具目录更新（`cordis_inspect`、`session_send_message`、`load_workspace_dependencies`、`plugin_manager` 档位）。
- 工作区身份：共享主目录的多个 Workspace 按 `workspaceId` 区分；分支归属 `explicit workspaceId > resolveBySession(parent) > resolveByPath`；面板/新会话入口/右侧栏镜像 0.4 `WorkspaceSnapshot` 与 `recentWorkspace`。
- 生命周期：新增 `src/owned-handles.ts`、`src/session-cleanup.ts`（`workspace/session-stop` 取消并释放句柄、`workspace/session-deleted` 清理运行态并保留持久知识、删除中枢保活分支台账）；`dispatches.partialSummary`（optional）保存失败/中断分支的已完成部分；`followupTopicSet` 不再设 `parentSession` 防级联删除；解绑分支不产生永久 pending outbox。
- 客户端：新增 `src/client/plugin-state.ts`；宿主 `ping` 探测驱动所有 UI 面动态启停；全局新建会话直接打开标签页并支持回退；原生新会话默认模型接 `agent/created` 与 `markPluginCreatedSession`。
- 测试：`mechanism-smoke` 新增 DSH 0.4 alpha.1/rc.1 系列回归；`client-sim-smoke` 新增真实 0.4 宿主形态、启停、新会话、默认模型回归；`core-smoke` / `webui-live-check` 同步。
- 文档：`package.json` 1.10.0，CHANGELOG `[1.10.0]`，README / INSTALL / `docs/architecture.md` / `docs/release.md` 同步；`docs/supermemory-promo.html` 是本地演示页（未跟踪、仍标 v1.9.0），不纳入本次源码发布。

### 77.2 闸门（2026-12-28 实测）

- `pnpm typecheck` exit 0；`pnpm typecheck:03` exit 0；`pnpm build` exit 0（14 Host chunk + `lib/client.js`，wrap 362,331 bytes）；`pnpm smoke` exit 0（17 套串行）；`pnpm smoke:badge` exit 0（7 组）。
- `npm pack --dry-run --json` 在发布前校验（结果以本轮发布汇报为准）。

### 77.3 发布链

- 单条发布提交 + 附注 tag `v1.10.0`；`pnpm git:sync` 双推（GitHub 首位 + Gitee）；GitHub source-only Release（`assets` 为空）；npm 走 `npm stage publish --access public`，审批由账号持有人以 2FA/OTP 完成（OTP 不落盘）。最终 SHA / stage id / 审批状态以本轮发布汇报为准。
