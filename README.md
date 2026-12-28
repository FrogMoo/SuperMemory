# SuperMemory（`@frogmoo/dsh-supermemory`）

> DeepSeek Harness（DSH）的**跨会话记忆**与**中枢 / 分支多任务协同**插件——把每次对话沉淀下来的结论、话题脉络、分支执行成果与可复用流程，变成按工作区隔离、可检索、可追溯的长期资产。

- **GitHub 仓库**：[https://github.com/FrogMoo/SuperMemory](https://github.com/FrogMoo/SuperMemory)（[Issues](https://github.com/FrogMoo/SuperMemory/issues) · [Releases](https://github.com/FrogMoo/SuperMemory/releases)）
- **npm 包**：[`@frogmoo/dsh-supermemory`](https://www.npmjs.com/package/@frogmoo/dsh-supermemory)（当前版本 `1.10.0`）
- **宿主要求**：DSH `>=0.2.0 <0.5.0-0`（兼容 0.2.x / 0.3.x / 0.4.x 含 `0.4.0-alpha.1`，上界 `-0` 排除 0.5.0 预发布；见 `package.json` 的 `engines.dsh`）
- **开源许可**：[MIT](LICENSE)

---

## 为什么需要 SuperMemory

普通 AI 对话往往是「一次性」的：上一次排查得出的结论、约定的构建/发布步骤、并行推进的子任务上下文，换一个会话就会丢失。SuperMemory 在 DSH 中构建了一套完整的长期记忆与协同工作流：

- **记得住**：关键事实与结论按工作区持久化，支持版本演进与历史溯源，跨会话自动召回。
- **分得清**：用「话题集」组织不同主题的长期脉络，不串台、不污染无关对话。
- **并行做**：「中枢」专注思考、拆解与决策，「分支」在后台异步执行具体任务并自动回传结果。
- **能沉淀**：重复出现的高价值工作流沉淀为「统一固化能力」（知识文档 + 固定可执行入口），越用越顺手。
- **看得见**：内置 DSH 6 页签主面板、右侧栏实时分支监控、侧栏会话角色徽标与独立 Web 管理台。

---

## 核心功能

### 1. 跨会话持久记忆与精准检索

- **三层事实记忆 + 版本控制**：每条记忆由「标题 + 标签 + 正文」构成；同一 `key` 再次写入自动就地升版，旧版本全量归档，可通过 `memory_history` 追溯结论的演变过程。
- **两级记忆集合**：记忆自动归类到「记忆集合（标题 / 标签 / 梗概）」下，支持按相似度复用或新建集合；支持 `/memory organize` 一键预演并整理零散记忆（带内容哈希守卫，不误伤手工改动）。
- **两级检索引擎与过程内再召回**：`memory_recall` 结合噪声清洗、中英文分词、BM25/加权评分、集合重排与可选模型精排；请求开头的预召回卡片与执行过程中的动态补充卡片共享字符预算、自动去重，避免长链路任务中途“失忆”。
- **严格工作区隔离**：所有记忆、话题集、派发记录与能力均按工作区（`workspaceKey`）独立隔离，多项目并行互不干扰。

### 2. 中枢 / 分支异步协同

- **职责分离（中枢调度，分支执行）**：中枢会话聚焦需求理解、方案规划与结果汇总；具体改代码、跑命令、查资料等实操通过 `memory_dispatch` 异步派发给分支会话执行，完成后自动通过 relay 将结论回传中枢。
- **智能复用、继承与并行组**：
  - 支持单任务派发与多任务并行组派发（同组内分支独占，互不抢占）。
  - 支持基于「用途指纹」自动复用健康分支，也支持 `fork` 继承父会话已完成上下文继续推进。
  - 支持四档分支能力边界（`minimal` / `read` / `read-write` / `full`），并在重启或冷会话恢复后保持原有限制档位。
- **统一提问汇聚**：分支执行中遇到需要用户拍板的问题时，不直接弹窗打断，而是通过 `memory_raise_question` 上交中枢，由中枢经 `memory_questions` 汇总后一次性向用户确认。
- **失败诊断与可靠恢复**：记录完整失败分类与建议；面板与 `memory_resume` 支持失败诊断、忽略失败、切换模型/思考强度续跑，重启 DSH 后自动对账中断任务并恢复分支状态。

### 3. 话题集与上下文治理

- **主题化上下文管理**：为每个长期任务或模块维护独立话题集（标题、梗概、关键词标签、关联分支成员与专属默认模型）。
- **可控的激活与防漂移机制**：
  - 自动路径绝不擅自切换当前激活话题集，命中候选时仅注入静默提示卡。
  - 支持通过 `@话题名`、`/memory switch` 或 `memory_topicsets` 显式激活/取消；连续多轮低相关时自动挂起注入，避免陈旧上下文持续占用预算。
  - 内置 `/memory doctor` 只读体检与 `/memory merge` 话题集合并治理。

### 4. 统一固化能力（知识面 + 执行面）

- **一条记录、两个面**：高频跨会话重复出现的任务会自动生成待确认提案，用户接受后创建为「统一能力」：
  - **知识面**：`<仓库>/.dsh/capabilities/<name>.md`，记录适用场景、关键决策、避坑与验证步骤（自动刷新事实块时保留人工撰写内容）。
  - **执行面**：`sm_cap_<name>` 固定可执行入口，默认预演（dry-run），写操作需显式 `confirm=true`。
- **按需加载与安全边界**：中枢与分支仅注入精简能力索引卡，正文通过 `sm_cap_doc` 按需读取；中枢对能力保持「只读可查、不可直接执行」，需要落地执行时必须派发给分支。内置 `git-sync` 等常用能力。

### 5. 可视化管理与 DSH 原生集成

- **DSH 主面板（6 页签）**：
  1. **中枢会话**：快速新建中枢会话、查看状态、重命名/恢复/修复标题与展开对话。
  2. **话题集**：管理全部话题集（含归档）、梗概标签编辑、快速发起话题集会话与追问。
  3. **分支会话**：跨话题集查看全部分支状态，进入分支详情查看派发记录、失败诊断、未决提问，支持一键续跑与换模型恢复。
  4. **记忆**：集合卡片 → 集合条目 → 记忆详情（含历史版本对比）两级下钻，支持在线增删改与停用/恢复。
  5. **固化能力**：审核待处理提案、编辑能力元数据、开关执行面与一键预演/执行。
  6. **设置**：配置工作区默认模型与思考强度（`reasoningEffort`）、管理动态中枢工具白名单及清理失效条目、管理已生成技能。
- **右侧栏实时分支监控（DSH 0.3+ / 0.4+）**：会话顶栏实时显示运行中分支计数；右侧栏按「运行中 / 失败待处理 / 已完成」分组展示，点击任意分支可直接用 DSH 原生右侧栏对话视图打开，实时查看流式输出并继续交互。
- **原生态界面增强**：
  - 左侧会话栏自动标注「中枢」「话题集」「分支」角色徽标。
  - 中枢↔分支往来消息渲染为统一的双向可折叠卡片（清晰展示来源会话、任务与状态）。
  - 独立会话命名服务与六档模型路由解析，避免出现无标题或无模型裸会话。
- **独立 Web 管理台（`/memory ui`）**：提供带访问令牌的本地 Web 控制台，便于在浏览器中全屏检索、编辑与导出记忆和能力。

---

## 模型工具与斜杠命令速查

### 模型可见工具（15 个）

| 分类 | 工具 | 说明 |
|---|---|---|
| 记忆读写 | `memory_remember` / `memory_recall` / `memory_history` | 写入结论（同 key 升版）、两级检索、查看历史版本 |
| 话题与模型 | `memory_topicsets` / `memory_new_topicset` / `memory_set_model` | 查询/显式激活话题集、新建话题集、设置默认模型与思考强度 |
| 派发协同 | `memory_dispatch` / `memory_resume` | 异步派发分支（单发/并行组/用途复用/fork）、续跑中断任务 |
| 提问汇聚 | `memory_raise_question` / `memory_questions` | 分支上交阻塞问题、中枢汇总查看并裁决 |
| 能力与工具 | `memory_toolize` / `sm_cap_doc` | 固化能力维护与提案处理、按需读取能力知识面正文 |
| 辅助与导出 | `memory_scan` / `memory_export` / `memory_ui` | 扫描工作区文件地图、导出 Markdown、获取 Web 管理台链接 |

### `/memory` 斜杠命令（17 个）

支持 `/memory <子命令>` 或 `/memory-<子命令>` 调用：

- **总览与界面**：`status`（状态总览）· `ui`（打开 Web 管理台）· `help`（命令帮助）
- **话题集治理**：`topicsets` · `new` · `switch`（显式激活/取消 `off`）· `wrap`（生成梗概）· `doctor`（只读体检）· `merge`（合并治理）
- **任务与模型**：`model`（配置话题集/分支模型与思考强度）· `reqs`（未完成需求）· `resume`（续跑中断任务）· `titles`（标题补正）
- **记忆与能力**：`organize`（记忆集合整理）· `tools`（固化能力管理）· `scan`（文件地图）· `export`（导出 Markdown）

### 上下文注入卡片说明

插件向模型注入上下文时统一在 DSH 折叠行中标注清晰来源，方便回溯每段上下文的作用：

| 卡片来源标识 | 作用 |
|---|---|
| `supermemory-相关话题` / `supermemory-相关话题候选` | 激活话题集上下文 / 关键词命中时的静默候选提示（不自动切换） |
| `supermemory-相关记忆` / `supermemory-相关记忆补充` | 请求开头的记忆召回 / 同一请求过程内动态补充召回 |
| `supermemory-相关分支会话` | 当前中枢关联分支与命中话题集的分支清单 |
| `supermemory-相关能力` | 中枢/分支会话的固化能力精简索引（正文由 `sm_cap_doc` 按需加载） |

---

## 快速安装

> 宿主要求：DSH `>=0.2.0 <0.5.0-0`（支持 0.2.x / 0.3.x / 0.4.x）。安装完成后**完全退出并重启 DSH Desktop**，侧边栏与主面板即可生效。

### 方式一：通过 GitHub 仓库安装（推荐）

在 DSH 侧边栏打开 **插件 → 安装插件**，填入仓库地址：

```text
https://github.com/FrogMoo/SuperMemory
```

> 请填写完整的仓库 URL，不要填裸 `FrogMoo/SuperMemory` 或 Release 页面链接；GitHub Release 自动生成的 `Source code (zip/tar.gz)` 仅为源码归档，**不是可安装的插件包**。

### 方式二：通过 npm 包安装（支持插件页版本检查更新）

在 DSH **插件 → 安装插件** 中填入 scoped 包名：

```text
@frogmoo/dsh-supermemory
```

### 方式三：源码 / 本地离线安装

```bash
git clone https://github.com/FrogMoo/SuperMemory.git
cd SuperMemory
pnpm install
pnpm build
pnpm install:dsh        # 链接安装到本机 DSH desktop profile（支持开发期热重载）
```

如需离线分发包，可执行 `pnpm package-release` 生成本地 `.tgz` / `.zip`。完整安装、升级与卸载说明见 [INSTALL.md](INSTALL.md)。

---

## 开发与延伸文档

环境要求：Node 22+、pnpm（跑完整冒烟测试需本机 `PATH` 中有 `npm`）。

```bash
pnpm typecheck      # 宿主（0.2.2 基线）+ 客户端类型检查
pnpm typecheck:03   # 宿主（0.3.0-rc.2 基线）类型检查
pnpm build          # 构建宿主 lib/supermemory.js 与客户端 lib/client.js
pnpm smoke          # 运行全部 17 套主冒烟测试
pnpm smoke:badge    # 运行侧栏徽标状态机冒烟测试
```

更多技术细节与文档索引：

- **项目主页**：[https://github.com/FrogMoo/SuperMemory](https://github.com/FrogMoo/SuperMemory)
- **安装与升级**：[INSTALL.md](INSTALL.md) · **版本变更**：[CHANGELOG.md](CHANGELOG.md)
- **架构与流程图**：[docs/architecture.md](docs/architecture.md)（分层架构、19 表存储模型与 6 张核心流程图）
- **专题设计文档**：[话题集注入治理](docs/topicset-injection-governance-decision.md) · [会话命名服务](docs/session-title.md) · [记忆检索与分支复用](docs/memory-quality-retrieval-branch-lifecycle-plan.md)
- **发布与维护**：[docs/release.md](docs/release.md) · [docs/git-sync.md](docs/git-sync.md) · [DEV-NOTES.md](DEV-NOTES.md)
