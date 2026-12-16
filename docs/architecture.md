# SuperMemory 项目架构与核心流程图

> 适用版本：`@frogmoo/dsh-supermemory` **v1.9.0**（本轮发布；DSH `>=0.2.0 <0.4.0-0`，Node 22+ ESM 宿主 + Web CJS 客户端）。

---

## 1. 总体分层架构

SuperMemory 运行在 DSH（DeepSeek Harness）插件容器中，分为**客户端 UI 层**、**宿主装配与交互层**、**核心领域引擎层**、**持久化与文件系统层**四层。

```mermaid
flowchart TB
  subgraph Host["DSH 宿主运行时"]
    Cordis["Cordis 容器<br/>sessions / tools / agents / commands /<br/>systemPrompt / userQuestions / workspaceRegistry"]
    Storage["storageDomain: supermemory<br/>version 2 (compatibleVersions: [1]) · 19 张表"]
    FS["工作区文件系统<br/>.dsh/capabilities/*.md · .supermemory-export.md"]
  end

  subgraph Client["浏览器半边 (src/client/ → lib/client.js)"]
    PanelUI["DSH 主面板<br/>panel-page.tsx + panel/*<br/>(中枢/话题集/分支/分支详情/记忆/能力/设置)"]
    Sidebar["侧边栏组件<br/>session-badge / new-session / chat-card"]
    WebUI["独立 Web 管理台<br/>src/web/{index.html, app.js, style.css}"]
  end

  subgraph Entry["宿主装配与接口层 (src/ → lib/supermemory.js)"]
    Index["src/index.ts<br/>Schema Config + apply() 装配"]
    Tools["src/tools.ts + src/tools/*<br/>15 个模型可见工具"]
    Commands["src/commands.ts<br/>/memory 命令族 (17 子命令)"]
    PanelSvc["src/panel.ts + src/panel/*<br/>typert 远程面板服务"]
    WebSvc["src/webui.ts<br/>本地 HTTP + Bearer 令牌 API"]
    Guard["role-guard.ts + hub-policy.ts<br/>中枢/分支角色与工具白名单闸门"]
  end

  subgraph Engines["核心领域引擎层"]
    Mem["记忆引擎<br/>memory-versions / memory-collections /<br/>recall / retrieval / rerank-model /<br/>memory-split / memory-organize"]
    Topic["话题集与上下文注入<br/>topicsets / topicset-plan / topicset-turn /<br/>route / prestep / inrequest / topicset-doctor"]
    Collab["中枢/分支协同<br/>dispatch / branch-purpose / branch-handoff /<br/>group / observe / relay-text / resume /<br/>reconcile / questions / branch-restore"]
    Cap["统一能力与技能沉淀<br/>capability/* / skill-forge/* /<br/>toolize / builtin-capabilities"]
    Title["会话命名与模型解析<br/>session-title/* / model /<br/>model-resolve / hub-model-repair"]
    Maint["后台维护循环<br/>maintenance / extract / requirements / filemap"]
  end

  PanelUI <-->|typert Remote RPC| PanelSvc
  Sidebar <-->|typert Remote RPC| PanelSvc
  WebUI <-->|HTTP JSON API| WebSvc

  Index --> Tools & Commands & PanelSvc & WebSvc & Guard
  Tools & Commands & PanelSvc & WebSvc --> Mem & Topic & Collab & Cap & Title
  Index --> Maint
  Cordis <--> Index
  Mem & Topic & Collab & Cap & Title & Maint --> Storage
  Cap --> FS
```

---

## 2. 子域目录结构

核心大文件已按子域拆分，顶层文件保持稳定公共门面（Facade / Barrel），便于阅读、独立测试与后续演进：

| 模块目录 / 门面 | 职责与内部子模块 |
|---|---|
| `src/session-title/` | R59 会话命名独立服务：`types` / `policy` / `state` / `host`（唯一宿主写入口）/ `defer`（异步延迟写）/ `gate` / `observe` / `migrate` / `reconcile` / `resolve` / `member` / `durable` / `index` |
| `src/skill-forge.ts` + `src/skill-forge/` | 知识面文件（Markdown + frontmatter + 事实块）读写与任务检测：`types` / `naming` / `markdown` / `storage` / `detect` |
| `src/capability.ts` + `src/capability/` | 统一能力双面（知识面 `.dsh/capabilities/*.md` + 执行面 `sm_cap_*`）：`records`（健康度/规范化）/ `migration`（R50–R54 迁移与内置播种）/ `index-doc`（索引卡与 `sm_cap_doc`）/ `executor`（执行与安全门禁）/ `proposals`（任务提案）。执行面注册在 DSH 0.3.x 走 `tools.include` 作用域 ToolSource（按 Agent 工作区过滤，中枢不可见），0.2.x 回退 `tools.register(def, { when })` |
| `src/panel.ts` + `src/panel/` | DSH 面板远程服务（typert）：`types` / `descriptors`（协议契约）/ `memories`（记忆集合与版本）/ `settings`（默认模型与中枢权限）/ `capabilities`（能力管理与执行）/ `sessions`（中枢/分支/话题集会话操作、分支详情 `getBranchDetail` 与失败恢复 `resumeBranch` / `ignoreBranchFailure`） |
| `src/tools.ts` + `src/tools/` | 15 个模型可见工具声明与子域处理：`memory-handlers` / `topicset-handlers` / `collab-handlers` / `capability-handlers` |
| `src/client/panel-page.tsx` + `src/client/panel/` | DSH 主面板前端：`types` / `styles` / `primitives` / `hub-tab` / `sets-tab` / `memories-tab` / `chat-and-settings` / `branch-detail`（分支详情：失败诊断、忽略失败、换模型续跑、未决提问、最近派发） |

---

## 3. 存储域模型（`storageDomain: supermemory` v2）

定义位于 `src/schema.ts`（`version: 2, compatibleVersions: [1]`），持久化至 `~/.dsh/storages/supermemory.json`。所有业务表均携带 `workspaceKey` 实现工作区隔离（决策 D4）；会话级表以 `sessionId` 为主键。

| 分类 | 表名（共 19 张） | 核心职责 |
|---|---|---|
| 记忆与检索 | `memories` / `memory_collections` / `memory_versions` | 两级记忆（集合 → 结论条目）与全量历史版本快照 |
| 话题集 | `topicsets` / `episodes` / `requirements` / `routing` | 话题集定义、阶段摘要、未完成需求、会话路由与漂移计数 |
| 中枢/分支协同 | `hub_sessions` / `dispatches` / `questions` / `outbox` | 中枢登记、派发台账与用途指纹、分支问题队列、待补投消息 |
| 会话命名与配置 | `session_titles` / `hub_policies` / `model_defaults` | R59 命名状态机（v2 新增）、中枢工具白名单、工作区默认模型 |
| 统一能力与维护 | `tool_memory` / `signals` / `filemap` / `hotcache` / `meta` | 能力与提案记录、任务信号、工作区文件地图、维护游标、迁移标记 |

> v1.8.0 新增的唯一字段是 `dispatches.failureIgnoredAt`（optional，面板「忽略失败」的时间戳）；旧记录读作 `undefined`，域仍为 v2（`compatibleVersions: [1]`），**不需要 domain migration，也不需要数据迁移**。

---

## 4. 核心业务流程图

### 4.1 话题集路由与每轮上下文注入（v1.7.0 D1–D7）

`topicset-turn.ts` 确保同一轮内 `route` 与 `prestep` 消费**同一份** `TopicSetPlan`；自动路径永不改写 `activeTopicSetId`（仅显式 `@`、`/memory switch`、面板或 `memory_topicsets activate` 可激活）。

```mermaid
flowchart LR
  UserMsg["用户输入消息"] --> Turn["topicset-turn.ts<br/>每轮唯一 Plan 缓存"]
  Turn --> Plan["topicset-plan.ts<br/>1. 通用词/流程令牌过滤<br/>2. 质量门 topicCandidatesAllowed<br/>3. high / medium / none 分档"]

  Plan --> Route["route.ts (turn 前)<br/>• @显式名 → resolveTopicName 激活<br/>• 连续低相关 ≥ driftTurns → 漂移挂起<br/>• 候选命中 → [supermemory-相关话题候选]"]
  Plan --> PreStep["prestep.ts (step 前)<br/>共享 token 预算池"]

  PreStep --> Cards["统一注册表注入卡 (injection-titles.ts)<br/>1. [supermemory-相关话题]<br/>2. [supermemory-相关记忆] (两级召回 + rerank)<br/>3. [supermemory-相关分支会话]<br/>4. [supermemory-相关能力] (≤8 条精简索引)"]

  Cards --> LLM["模型执行 Step"]
  LLM -->|每 N 次工具调用 / 工具报错| InReq["inrequest.ts + activity.ts<br/>过程内再召回 [supermemory-相关记忆补充]"]
  InReq --> LLM
```

### 4.2 中枢派发、分支复用与 Relay 回传

```mermaid
flowchart TD
  Hub["中枢会话调用 memory_dispatch<br/>(task + purpose + mode + capabilities)"] --> Reuse{"branch-purpose.ts<br/>分支获取决策<br/>(branch-handoff.ts 交接摘要)"}
  Reuse -->|mode=auto 且高连续性<br/>同一用途+健康+同档位+未封存| ReuseLive["复用已有空闲分支"]
  Reuse -->|同主题不同职责 / 灰区 / 无候选| NewBranch["新建分支<br/>(必要时附有界交接摘要)"]
  Reuse -->|mode=continue| Queue["显式续接指定分支"]
  Reuse -->|mode=fork| Fork["显式前缀继承派生"]

  ReuseLive & NewBranch & Queue & Fork --> ModelGuard["model-resolve.ts<br/>ensureAgentModel 持久化模型路由"]
  ModelGuard --> CapScope["capabilities.ts<br/>挂载分支能力档位 (read / read-write / full / minimal)"]
  CapScope --> Run["分支异步执行<br/>(中枢立即收口，结束本轮等待 relay)"]

  Run -->|遇需用户裁决的分歧| RaiseQ["memory_raise_question<br/>落库 questions 表，不中断继续工作"]
  Run -->|分支回合结束| Observe["observe.ts 监听结算<br/>写回 dispatches 终态"]
  Observe -->|并行组未全齐| GroupWait["group.ts 等待同组其它分支"]
  Observe -->|单发完成 或 并行组齐| Relay["relay-text.ts 构造回执<br/>投递回原 hubSessionId"]
  Relay -->|中枢离线/重启| Outbox["reconcile.ts 启动对账补投 /<br/>memory_resume 续跑中断任务"]
```

### 4.3 记忆写入、两级集合检索与版本控制

```mermaid
flowchart LR
  subgraph Write["写入与版本化 (memory_remember / 面板 / 维护抽取)"]
    W1["输入结论 + title + tags"] --> Split["memory-split.ts<br/>有模型时原子拆分 (≤5 条)"]
    Split --> ColMatch["memory-collections.ts<br/>标题×4 / 标签×3 / 正文×1 相似度分档<br/>高/中复用集合 · 低新建集合 (R63 统一策略)"]
    ColMatch --> Ver["memory-versions.ts<br/>同 key 就地升版 vN→vN+1<br/>旧快照归档至 memory_versions"]
  end

  subgraph Read["两级检索与去偏 (memory_recall / prestep)"]
    Q["用户查询"] --> L0["L0 清洗 (retrieval.ts)<br/>剥注入信封/流程令牌/通用词<br/>坏查询直接 abstain"]
    L0 --> BM25["CJK bigram 词法 +<br/>标题×4 / 标签×3 / 正文×1 + 时间衰减<br/>(集合 boost 仅重排不扩张)"]
    BM25 --> Rerank["rerank-model.ts<br/>可选 LLM JSON 精排 (支持 0 否决)"]
    Rerank --> Budget["clip.ts 共享预算裁剪<br/>整条裁剪 + 句界省略 + 去重"]
  end
```

### 4.4 统一能力（双面架构）与权限边界（R50–R55 / R60）

```mermaid
flowchart TD
  Signal["维护循环检测重复任务信号<br/>(≥3 次、≥2 会话、30 天)"] --> Proposal["生成 pending 知识提案<br/>(不自动注册工具；高置信入口仅落 entryDraft)"]
  Proposal -->|人工接受| Knowledge["知识面落盘<br/>.dsh/capabilities/&lt;name&gt;.md<br/>(人工散文保留 + 事实块自动刷新)"]
  Knowledge -->|人工点击「启用执行」验证入口| ExecFace["执行面注册为 sm_cap_&lt;name&gt;<br/>(0.3 tools.include 作用域 / 0.2 register when)<br/>(默认预演；writeConfirm 需 confirm=true)"]

  subgraph Boundary["运行时权限闸门 (role-guard.ts + hub-policy.ts)"]
    HubRole["中枢会话 (hub)"] -->|默认允许且锁定| CapDoc["sm_cap_doc 只读检查知识面"]
    HubRole -->|默认放行可配置| SessionRO["session_* 会话历史只读族 (R60)"]
    HubRole -->|结构性拒绝 + 工具面隐藏| Denied["sm_cap_* → HUB_CAPABILITY_EXEC_DENIED<br/>实操工具 → HUB_TOOL_NOT_IN_ALLOWLIST"]
    BranchRole["分支会话 (branch)"] -->|受工作区门禁与档位约束| RunCap["允许执行 sm_cap_* 与实操工具"]
    PlainRole["普通会话"] -->|拒绝| PlainDenied["sm_cap_doc 拒绝"]
  end
```

执行面注册有两条真实路径（`src/capability.ts`，共用同一份工具定义与门禁）：

- **DSH 0.3.x**：`tools.include({ get, getAll })` 为每个宿主 tools 服务维护一个作用域 `ToolSource`；`getAll(scope)` / `get(name, scope)` 按调用 Agent 过滤——每个 Agent 只看见自己工作区的能力，中枢永远看不见 `sm_cap_*`。能力增删/启停时重建 include 表并 dispose 旧句柄。
- **DSH 0.2.x（及旧测试桩）**：回退 `tools.register(def, { when })`，`when` 即同一门禁。
- 门禁是两个独立条件：`capabilityVisibleToCaller`（解析角色，hub 一律不可见/不可执行）与 `capabilityWhenGate`（`scope` 包含调用方 cwd，且行的 `workspaceKey` 与调用方工作区一致）；执行时 `executor.ts` 再复核一次（取不到调用方 cwd 且能力绑定了工作区/`scope` 时拒绝，scope 外 / 跨工作区直接失败，且不计运行统计）。
- `role-guard.ts` 的 `CAPABILITY_WORKSPACE_DENIED` 是第三道纵深防御：PTC / 陈旧 schema 绕过可见性后，跨工作区或 scope 外的执行调用仍在工具闸门被拒绝。

### 4.5 插件启动装配与模型解析优先级（R59 / R62）

```mermaid
flowchart LR
  Start["apply(ctx, config)"] --> Store["1. openStoreWithRetry<br/>打开 storageDomain v2 (19 表)"]
  Store --> Attach["2. 挂载子系统<br/>tools / commands / panel / webui /<br/>role-guard / prestep / route /<br/>observe / maintenance / session-title"]
  Attach --> Migrate["3. 幂等启动迁移与恢复<br/>• 能力壳子归档 + 统一能力迁移 + 内置播种<br/>• 记忆集合惰性迁移 + 整理<br/>• 中枢记录迁移 + R59 标题迁移对账<br/>• R62 活跃中枢模型懒修复<br/>• 分支会话恢复 + 断连派发对账"]
  Migrate --> Ready["插件就绪"]
```

**会话模型统一解析优先级（`src/model-resolve.ts`，R61/R62）**：

1. `explicit`（启动器显式选择 / `memory_set_model` / `memory_resume` 裁决）
2. `memberOverride`（分支级持久覆盖，含 `reasoningEffort`）
3. `topicSetDefault`（话题集默认模型）
4. `workspace`（工作区默认模型 `model_defaults`：hub / branch）
5. `hub`（中枢 agent 当前 selection）
6. `host`（宿主默认 `ctx.agentDefaultModel.currentSelection()`）
7. 全空 → 拒绝裸创建/裸唤醒，返回可操作配置提示（`MODEL_UNAVAILABLE`）

### 4.6 分支详情与失败恢复（v1.8.0）

```mermaid
flowchart TD
  List["面板 / 右侧栏分支列表<br/>listAllBranches / listRunningBranches 按工作区过滤"] --> Detail["getBranchDetail<br/>标题/状态/在线 · 话题集/中枢 · 模型/档位/用途<br/>失败诊断与恢复 · 未决提问 · 折叠式派发记录 · 原生 DSH 会话"]
  Detail --> Fail{"最近派发存在未解决失败?"}
  Fail -->|否| Idle["正常分支详情"]
  Fail -->|是| Diag["BranchFailureDetail<br/>stage / category / code / turnEndReason<br/>reason · partial 进度 · retryable · needsModelChange · suggestions"]
  Diag -->|确定性模型/额度/鉴权/路由错误| Pick["选择其他可用模型"] --> ResumeModel["resumeBranch<br/>acceptFailure + provider/model/reasoningEffort"]
  Diag -->|瞬时/可恢复| Retry["resumeBranch<br/>retrySameModel"]
  Diag -->|不再需要该任务| Ignore["ignoreBranchFailure<br/>写 dispatches.failureIgnoredAt<br/>只结清失败派发关联的 blocking 提问"]
  ResumeModel & Retry --> Wake["memory_resume 续跑原分支<br/>结果 relay 回送原 hubSessionId"]
  Ignore --> Free["分支回到 idle，可被后续派发复用（历史保留）"]
```

**要点**：失败详情由 `src/panel/sessions.ts` 的 `getBranchDetail` 组装（读取按工作区过滤）；`failureIgnoredAt` 只影响「是否仍未解决失败」的判断（`isUnresolvedFailure` / `isCutOffDispatch`），不删除派发历史；忽略失败只 resolve 与这些失败派发关联的 blocking 提问（`Question.dispatchId` 属于被忽略的派发），避免 R61 阻塞问题继续挡住后续派发，同时不动同分支其他派发的问题与非阻塞提问；运作中/排队中的派发不会被当成失败结清。确定性错误用原模型重试不会生效，必须先换模型（`needsModelChange`）；`resumeDispatch` 携带原任务、已完成部分与真实错误上下文，避免重复副作用。
