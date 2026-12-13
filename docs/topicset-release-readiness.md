# 话题集注入治理轮 · 发布就绪报告（v1.7.0 预演）

> **状态（2026-12-08 预演原文）：只读预演完成，发布未执行。**
> **2026-12-11 发布执行注（最新事实）**：v1.7.0 发布已执行——版本号/CHANGELOG/README/INSTALL 已同步（§0.6），`pnpm typecheck` / `pnpm build` / `pnpm smoke`（17 套）/ `pnpm smoke:badge` 全部 exit 0，`npm pack` 基线为 19 条目、版本 1.7.0。提交 / 附注 tag / 双推 / GitHub Release / npm stage 的最终结果由发布汇报记录（本文件随发布提交入库，写定时这些 SHA 尚未产生）。下方 12-08 的「未执行」表述是**历史记录**，不再代表当前状态；逐项状态见 §0.6。
> **2026-12-11 复验注**：D4/D5 运行态复验问题已修复，`pnpm typecheck` / `pnpm smoke:topicset` / 全量 `pnpm smoke` 已在本轮各跑两次、全部 exit 0（详见 §0）；规格上本文件头部的「未跑 build / 未跑 smoke / 未重载」是 12-08 的预演状态，**最新执行事实以 §0 为准**，历史原文不删改。
> **未执行部分不视为完成**：本轮没有修改版本号、没有写 CHANGELOG/README/INSTALL、没有 commit、没有 push、没有打 tag、没有建 GitHub Release、没有 npm stage/publish、没有重载插件、没有跑 `pnpm build` 与全量 `pnpm smoke`（两者会改写文件/产生副作用）。第 8–10 节给出完整步骤、验收清单与回滚点，第 11 节逐条列出未执行项。
>
> 日期：2026-12-11（Asia/Shanghai）
> 仓库：`F:\10-SuperMemory`（分支 `main`）
> 授权边界：只新增本文件 `docs/topicset-release-readiness.md`；其余文件零改动。
> 关联文档：[git-sync.md](git-sync.md)、[release.md](release.md)、[topicset-injection-governance-decision.md](topicset-injection-governance-decision.md)、[CHANGELOG.md](../CHANGELOG.md)

---

## 0. 运行态复验补充（2026-12-11 22:44–23:12 Asia/Shanghai）

> **本节是复验后追加的最新状态；§1–§12 是 2026-12-08 的只读预演原文，全部保留、未被抹去。**
> 两处结论不一致时，以本节为准；历史预演数据（43 条变更、19 条目包、464,068 B 等）只代表当时的实测。

### 0.1 复验发现

| 编号 | 发现 | 严重度 | 处置 |
|---|---|---|---|
| D5-R1 | **带冒号的标题无法显式 @ 激活**：`extractTopicMention` 把 `:：` 当终止符（`@R30：记忆…` 只解析出 `R30`），而精确匹配只允许「标题 + 空格」前缀（`titleKey.startsWith(name + ' ')`），于是「R30：…」「任务：…」「背景：…」既不能用完整标题 @、也不能用首词 @ 命中；真实池中 3 个集合受影响。另外 `@任务` 旧实现只命中「任务 在…」一份、漏掉「任务：…」，**把歧义误判成唯一**。 | 中（D5 运行态回归） | 已修：两级解析（完整标题逐字相等 → 受边界约束的首词/短 ID，冒号计入边界字符），route / `/memory switch` / `memory_topicsets activate` 共用 `resolveTopicName`。 |
| D4-R2 | **同一轮里自动候选卡已 `query-short` abstain，记忆卡仍附「相关话题集：…」**：`memory_recall` 的 `topicSets` 走宽松显式路径（`minIntentTerms=1`、`scoreFloor=0`，只排除 empty/generic-only），短查询仍返回候选；记忆卡提示行与分支清单也没有独立复核质量门。 | 中（违反已批准的 D4「同一质量/abstain 门控」） | 已修：新增 `topicCandidatesAllowed` / `autoTopicCandidateItems` 一处判定；`rankTopicSetsForRecall` 对 empty/short/generic-only 返回零候选；prestep 的记忆卡话题行与分支清单改用同一判定。 |

已确认**无回归**的部分（复验实测）：D1 四入口同源同序、D2 自动路径不写 `activeTopicSetId`、D3 连续 3 轮挂起且不被一轮「看起来相关」解除、D4 候选卡低质量 abstain、D6 候选 ≤3/成员 ≤6 行/共享预算整卡不注入、D7 doctor 只读幂等。

### 0.2 实际修改范围（本轮复验修复，均在既有 D1–D7 变更之内）

```text
src/topicset-plan.ts     + 两级显式名字解析 resolveTopicName / extractTopicMentionTail /
                           topicTitleMatchesName / firstTopicMentionToken；
                           + 自动面质量门 topicCandidatesAllowed / autoTopicCandidateItems；
                           ~ 显式 @ 分支改用共享解析；rankTopicSetsForRecall 增加质量门
src/topicset-actions.ts  ~ resolveTopicSetByName 改为调用 resolveTopicName（命令/工具与 @ 同源）
src/prestep.ts           ~ 记忆卡「相关话题集」行与分支清单改用 autoTopicCandidateItems
src/tools.ts             ~ memory_recall 的 topicSets 标注明确「显式查询候选，不代表激活/归属」；
                           ~ 描述补充「具体查询可宽查，低质量查询为空」
scripts/topicset-plan-smoke.mjs        + 第 12–13 节（D4/D5 复验，10 条）
scripts/topicset-integration-smoke.mjs + IT-10/11/12（三面一致、D4 门控、真实 store 只读回放）
scripts/memory-prestep-smoke.mjs       + R63-P1 源码守卫（记忆卡话题行必须走统一质量门）
docs/topicset-injection-governance-decision.md  ~ §7.3 历史默认值更正、§7.2 D4/D5 实施行
```

未改动：存储 schema、版本号、CHANGELOG/README/INSTALL、`lib/` 构建产物、真实 store、remote/tag/npm。

### 0.3 修复后的三面语义（route / 命令 / memory_topicsets）

1. **完整标题逐字相等**（NFKC + 空白折叠 + 去前导 @ + 拉丁小写）：`@R30：记忆版本控制与中枢-分支协同六项需求` 唯一命中 → `activate-explicit`。
2. **受边界约束的首词/短 ID**：名字后必须是空白/**冒号**/句读/括号等边界；`@R30` 唯一命中「R30：…」→ 激活；`@任务` 命中「任务：甲」「任务：乙」「任务 在…」→ 列候选、`activation=forbidden`、不写 routing。
3. **短名解析仍在第一个冒号处截断**：普通消息 `@user: hello 今天怎么样` 只取 `user`，完整捕获仅用于「整段等于标题」的精确匹配，不做前缀/子串，因此不会被吞长文误激活。
4. 零命中不切换；`/memory switch` 与 `memory_topicsets activate` 走同一个 `switchTopicSet → resolveTopicSetByName → resolveTopicName`。
5. 显式 `memory_recall` 对**具体查询**仍可宽查（单信号/低分返回候选，回执标注「显式查询候选，不代表激活/归属」）；empty/short/generic-only 查询零候选，与自动面同门，并在 `explain` 里说明「查询为空/过短/过泛，未返回话题候选（宽查只放宽分数，不放宽查询质量）」。

### 0.4 本轮闸门 exit facts（2026-12-11）

| 命令 | exit | 关键输出 |
|---|---|---|
| `pnpm typecheck` | **0** | `tsc -p tsconfig.json && tsc -p tsconfig.client.json`，0 错（23:08:31 与 23:13:26 各跑一次，均 0） |
| `pnpm smoke:topicset` | **0** | plan **59** passed / 0 failed；dispatch **10**；doctor **11**；integration **11**（23:08:33 与 23:13:33 各跑一次，均 0） |
| `pnpm smoke`（17 套串行全链） | **0** | core 43、mechanism 149、collections 7、metadata 8、retrieval 12 组、prestep 7 组、branch 21 组、topicset 4 套、webui 35、client-sim、capability 20 组、workspace-scope 6 组、skill 27 组、model-recovery 11 组，无 FAIL（23:08:59 与 23:14:08 各跑一次，均 0） |

真实 store 池只读回放（`IT-12` + 独立探针，未调用任何写入口/doctor 写操作）：

| 探针 | 结果 |
|---|---|
| `转入发布话题集`（22:03 的原始短查询） | 自动 plan `none / query-short`，记忆卡候选 0；`memory_recall.topicSets` = **0** |
| `@R30：记忆版本控制与中枢-分支协同六项需求` | `activate-explicit`，`explicit-full-exact`，命中 `ts-mws1x4nv-i19cv7` |
| `@R30` | `activate-explicit`，`explicit-short`，同一 id |
| `@任务`（真实池有两个「任务…」集合） | `ask-user`，2 个候选，不切换 |
| `@user: hello 这是什么` | `none`，不切换 |
| 具体查询 `记忆版本控制 中枢 分支 协同` | `memory_recall` 宽查返回 3 条候选（显式路径保留） |
| 回放前后真实 store | 文件字节不变（只读） |

### 0.5 是否还有发布阻断

- **代码层（D4/D5）：0** —— 两个复验问题均已修复，typecheck / smoke:topicset / 全量 smoke 全绿。
- **流程层仍有前置阻断（非本分支职责）**：
  1. 版本号仍 `1.6.0`、CHANGELOG 无 `[1.7.0]` 小节 → 直接发布会把 D1–D7 当成 1.6.0 发出（§7.4 R1）；
  2. `lib/` **未重建**：运行实例加载的是本轮修复之前的产物，D4/D5 修复要在运行态生效，发布轮必须先 `pnpm build` 再重载插件（本轮按要求未 build、未重载）；
  3. 工作区脏（§7.1 B1）、GitHub git 面阻断（§7.2 B2）、npm 需用户 OTP（§7.3 B3）仍未解除。
- 结论：**D4/D5 不再是发布阻断；发布仍需按 §8 阶段 1（版本/文档）→ 阶段 2（`pnpm build` + 重跑闸门 + 重载后复验）执行。**

### 0.6 发布执行记录（2026-12-11，v1.7.0）

> §0.1–§0.5 是复验记录；本节是**发布执行**记录。12-08 的 §11「未执行事项」保留为历史，其第 1–4 项在本节已完成。

**已完成（实测）**

| 阶段 | 动作 | 结果 |
|---|---|---|
| 1 版本与文档 | `package.json` 1.6.0 → **1.7.0**；README 第 5 行版本行与第 158 行 `^1.7.0`；INSTALL 第 24 行 `^1.7.0`；CHANGELOG 新增 `[1.7.0]` 小节（D1–D7 + D4/D5 复验修复 + 兼容性 + 闸门 + 发布方式）；DEV-NOTES 追加本轮小节 | 工作树内完成（未提交时不视为发布） |
| 2 闸门 | `pnpm typecheck` **exit 0**；`pnpm build` **exit 0**（宿主 12 文件 1.30 MB + client 200.93 kB，wrap 194,103 B；`lib/` **13** 个 `.js`；连续两次 build 字节完全一致）；`pnpm smoke` **exit 0**（17 套）；`pnpm smoke:badge` **exit 0**（7 组） | 全绿 |
| 2 包基线 | `npm pack --dry-run`：version **1.7.0**、entryCount **19**、size **470,041 B** / unpacked **1,624,596 B**（全部文档定稿后的发布基线；写入文档前为 466,261 B，差值来自 CHANGELOG/README/INSTALL/文档正文）；不含 `src/`/`scripts/`/`node_modules/`/`release/`/`.dsh/` | 与 CHANGELOG「闸门」节一致 |
| 3 提交 | 单条发布提交（源码 + 冒烟 + 文档 + `lib/` + 版本号）+ 附注 tag `v1.7.0` | 见发布汇报（SHA 在提交后产生） |
| 4/5 双推与 Release | `pnpm git:sync --dry-run` → 真实同步 Gitea；GitHub 侧按发布时实测的网络面选择 git 双推或 API 补推；Release **source-only**、`assets=0` | 见发布汇报 |
| 6 npm | `npm stage publish` 后暂停等用户 6 位 OTP，再 `npm stage approve` | 见发布汇报（OTP 不落盘） |

**构建产物 hash 变化（相对 12-08 预演，属预期）**：`lib/supermemory.js` 764,155 B（12-08 为 764,103 B），且 D4/D5 复验修复后需重建 `lib/`——12-08 的 `capability-C2amB75n.js` / `memory-versions-Cgk0tBid.js` / `toolize-BAqw47Wn.js` 被内容哈希命名的新 chunk 取代。判据仍是 `lib/` = **13** 个 `.js`、无旧 hash 残留、`npm pack` = **19** 条目。

**未执行 / 不由本分支完成**：插件重载（由用户在 DSH 中执行）、npm approve（等用户 OTP）、README/CHANGELOG 之外的验收回填。

---

## 1. 结论摘要（2026-12-08 预演原文，保留）

| 项目 | 结论 |
|---|---|
| 版本建议 | **1.7.0（minor）**：新增统一话题决策层、`/memory doctor`、3 个配置键、4 套冒烟；无工具名/包名/存储域/schema 变更；含默认行为变化但提供 `legacy` 回滚 |
| 变更范围 | **43 条**（新增 16 / 修改 19 / 删除 8），全部属于「话题集注入治理 D1–D7」这一轮，无跨轮混入、无调试残留 |
| 与 v1.6.0 关系 | 基于 `3fc4e25`（= tag `v1.6.0` = `origin/main` = `github/main` 的历史值）之上的**未提交工作树**；已发布的 R61/R62/R63 文件**零改动** |
| 预演结果 | `pnpm git:sync --dry-run` **exit 0**（ahead/behind 0/0）；`npm pack --dry-run` **exit 0**（19 条目 / 464,068 B）；`pnpm typecheck` **exit 0** |
| npm 现状 | registry `latest` = **1.6.0**（已发布 1.4.1 / 1.5.0 / 1.6.0）；**暂存区为空**（`npm stage list` → No staged packages）；`1.7.0` 未被占用 |
| GitHub 现状 | `api.github.com` **可达**（200）；`github.com` 的 **git 传输当前被阻断**（`git ls-remote` exit 128，`Recv failure: Connection was reset`）→ 双推会失败，需按第 8 节方案 B 绕行 |
| 确定性阻断 | ① 工作区脏（43 条）→ 非 dry-run 的 `git:sync` 必然 exit 2；② GitHub git 面阻断 → `git push origin` 双推中断；③ 版本号与 CHANGELOG 尚未升级 → **现在直接发布会把 D1–D7 当成 1.6.0 发出**；④ npm 发布需用户提供 6 位 OTP（不可自动化） |
| 是否可发布 | **条件可发布**：完成第 8 节阶段 1–2（版本/文档 + 闸门）后即可进入提交与发布；GitHub 侧按方案 B 绕行，npm 侧按 1.6.0 已验证的 staging + OTP 路径。**（2026-12-11 复验注：本条为 12-08 预演结论；D4/D5 复验发现已修复、闸门已重跑，最新状态见 §0）** |

---

## 2. 仓库状态盘点（只读实测）

### 2.1 git 基线

| 项 | 实测值 |
|---|---|
| 当前分支 | `main`（跟踪 `origin/main`） |
| 本地 HEAD | `3fc4e2592228f30441ce102063bd0c1f25a038c0` |
| `origin/main`（Gitee，fetch 侧） | `3fc4e2592228f30441ce102063bd0c1f25a038c0` |
| `github/main`（本地跟踪引用，滞后） | `db2a5b0`（上一次 fetch 的旧快照；GitHub git 面当前不可 fetch） |
| 工作区 | **脏：43 条**（16 未跟踪 / 19 修改 / 8 删除） |
| 本地 tag `v1.6.0` | 附注 tag 对象 `116a6926ba7756fc80be8191f472b2257ee09222` → commit `3fc4e25` |
| 本地 `stash` | 空 |
| 本地 `core.autocrlf` | `input`（新增 .md 必须 LF，本文件已按 LF 写入） |
| 仓库 `.npmrc` | **不存在**（凭据只在 `C:\Users\admin\.npmrc`，禁止入库） |

### 2.2 远程配置（只读，未改动）

```text
github  https://github.com/FrogMoo/SuperMemory.git (fetch)
github  https://github.com/FrogMoo/SuperMemory.git (push)
origin  http://zrynas.7766.org:8418/Zry/SuperMemory.git (fetch)
origin  https://github.com/FrogMoo/SuperMemory.git (push)
origin  http://zrynas.7766.org:8418/Zry/SuperMemory.git (push)
```

`origin` 双 push URL 顺序为 **GitHub 优先、Gitee 兜底**。git 语义是「首个 URL 失败即中止、不再尝试后续」，因此 **GitHub 故障时 `git push origin` 整体失败且 Gitee 也收不到** —— 本报告第 7.1 节即按此实测结论给出绕行方案。

### 2.3 变更分类（43 条）

**A. 新增源码（4）——话题决策层与 doctor**

```text
src/topicset-plan.ts     （2034 行，候选生成 / 过滤 / 门控 / 分档 / 诊断 / 卡片预算）
src/topicset-turn.ts     （201 行，route+prestep 每轮共享 plan 与唯一一次状态写入）
src/topicset-doctor.ts   （1268 行，只读体检 findings / 限制 / 建议）
src/topicset-actions.ts  （156 行，显式激活/取消等动作）
```

**B. 修改源码（14）——四个入口接线、文案与配置**

```text
src/index.ts           配置键（planProfile / topicShadow / topicMaxTokens）、topicTurn 装配、suppressCard
src/route.ts           去掉独立追加卡片、@ 精确匹配、漂移挂起、候选卡让位给共享预算（D2/D3/D5/D6）
src/prestep.ts         共享 token 预算纳入话题卡、分支清单上限、整卡不注入（D6）
src/dispatch.ts        sticky 继承校验 active、自动路径不再写 routing、显式 topicSetId 优先（D2/D3）
src/topicset-match.ts  high/medium/none 统一分档、候选同源同序（D4）
src/topicsets.ts       deactivate / sameWorkspaceKey / 归档语义（D3）
src/tools.ts           memory_recall 的 topicSets 标注为「候选」、memory_topicsets activate/deactivate（D4/D5）
src/maintenance.ts     停止摘要追加用户原话（D7/P0）
src/title.ts           自动标题创建前 stripLeadingDescription 扩展标签集（D7/P0）
src/commands.ts        /memory doctor、/memory switch off（D3/D7）
src/recall.ts          召回卡话题提示文案改为「候选，不改变激活」（D4）
src/panel.ts           面板激活拒绝归档/跨区目标（D3）
src/webui.ts           管理台激活拒绝归档目标（D3）
src/hub-role-text.ts   中枢角色文案改为「候选 ≠ 激活/归属」「归属由显式意图决定」（D2/D4）
```

**C. 新增冒烟（4）+ 修改冒烟（3）**

```text
scripts/topicset-plan-smoke.mjs        （774 行）
scripts/topicset-dispatch-smoke.mjs    （470 行）
scripts/topicset-doctor-smoke.mjs      （482 行）
scripts/topicset-integration-smoke.mjs （255 行）
scripts/mechanism-smoke.mjs            （改动 26 行）
scripts/memory-prestep-smoke.mjs       （改动 5 行）
scripts/webui-smoke.mjs                （改动 9 行）
```

**D. 文档（1）**

```text
docs/topicset-injection-governance-decision.md （第 10 节为 2026-12-08 实施记录）
```

**E. 包描述（1）**

```text
package.json  → 新增 smoke:topicset；smoke 链串入 4 套 topicset 冒烟（version 仍为 1.6.0，待升 1.7.0）
```

**F. 构建产物 `lib/` 重建（16 条：8 删 / 7 增 / 1 改）**

```text
删除（旧内容哈希 chunk）：
  lib/capability-C6uaPfW5.js  lib/clip-Bp1U8s7K.js  lib/export-DVFcQnFr.js
  lib/group-DBnayjDU.js       lib/memory-collections-BugbPXSW.js
  lib/memory-versions-B1cFp8jB.js  lib/retrieval-vocab-Dfay5uPV.js
  lib/toolize-DG9N7ZUn.js
新增（新内容哈希 chunk）：
  lib/capability-C2amB75n.js  lib/clip--WHUEg1r.js  lib/export-Dxp75FUu.js
  lib/group-Ds5lLJiT.js       lib/memory-collections-i0uXqtV3.js
  lib/memory-versions-Cgk0tBid.js  lib/toolize-BAqw47Wn.js
修改：
  lib/supermemory.js  736,450 B → 764,103 B（+27,653 B；新增决策层与四个入口接线）
```

> **chunk 数量说明（重要）**：`retrieval-vocab` 不再单独成 chunk，被并入主入口。`lib/` 文件数 **14 → 13**，`npm pack` 条目数因此 **20 → 19**。这是打包形态变化，不是「漏文件」；发布说明与验收清单必须写明，避免被误判为丢产物（见 §4.3）。
>
> **构建新鲜度**：`lib/*` 全部 mtime `2026-12-08T01:35:29`，晚于最新 `src` 改动（`src/topicset-plan.ts` `01:35:18`）；且 `lib/supermemory.js` 内含 `candidate-gated`（4 处）、`topicShadow`（4 处）、`driftCount`（10 处）等本轮新增标识 → 现有 `lib/` **确实由当前 `src/` 构建**。仍建议发布前重跑一次 `pnpm build` 作为闸门（见 §8 阶段 2）。

### 2.4 纳入 / 排除清单（防误提交）

**必须纳入（43 条 + 发布轮新增文档）**

| 类别 | 路径 | 说明 |
|---|---|---|
| 源码 | `src/` 中 A 段 4 个新文件、B 段 14 个修改文件 | 功能本体 |
| 冒烟 | `scripts/topicset-*-smoke.mjs`（4）+ `mechanism/memory-prestep/webui-smoke.mjs`（3） | 回归证据 |
| 文档 | `docs/topicset-injection-governance-decision.md` | 决策与实施记录 |
| 构建 | `lib/` 16 条变更 | 宿主实际加载产物；`files` 字段只发 `lib` |
| 包描述 | `package.json` | 脚本链 + **待升 version=1.7.0** |
| 发布轮待写 | `CHANGELOG.md`（新增 `[1.7.0]`）、`README.md`（当前第 5 行版本行 + 第 158 行 `^1.6.0`，共 2 处）、`INSTALL.md`（当前第 24 行 `^1.6.0`，1 处）、`DEV-NOTES.md`（新增本轮小节） | 按 [release.md](release.md) §2 与仓库惯例 |
| 本文件 | `docs/topicset-release-readiness.md` | 建议随发布提交入库（发布就绪记录）；若要求「发布提交最小化」可排除，但需说明 |

**禁止提交 / 必须排除**

| 路径 | 现状 | 处置 |
|---|---|---|
| `release/*.zip`、`release/*.tgz`、`release/dsh-supermemory-*/` | 目录内有 1.0.0–1.6.0 历史产物（1.6.0 命名的那批尚未生成） | 已被 `.gitignore` 忽略；**不要** `git add -f` |
| `.dsh/skills/`、`.dsh/skills-archive/`、`.dsh/capabilities/`、`.dsh/capabilities-archive/`、`.dsh/r48-delayed-cleanup-*.json` | 插件运行态 | 已忽略；不要入库 |
| `.obsidian/workspace.json` | 本机 UI 状态 | 已忽略 |
| `.probe/`、`lib/dev-*.js` | 开发残留 | 已忽略 |
| `node_modules/` | 依赖 | 已忽略 |
| `.npmrc` / `.npmrc.*` | **当前不存在** | 永远不要创建/提交（含 token） |
| `.supermemory-export.md` | **已被跟踪**（历史提交） | 本轮未改动；发布轮**不要**跑 `memory_export` 生成新内容混进发布提交 |
| `_dsh_src/` | 已跟踪、本轮未改动 | 不动 |
| `.ego-check/`、`memory-cleanup-20261122/`、`可行性分析与实现方案.md`、`R20-REPORT.md`、`IMPLEMENTATION-REPORT.md` | **磁盘上已不存在**（清理轮删除；HEAD 中曾跟踪，工作树现状为未暂存删除） | 已清理，不再需要排除；提交时按 `git status` 核对其删除，不要误判为产物丢失 |

**提交前自检（必须做，避免 `git add -A` 误收）**

```bash
git add -n -A                    # 先看清单，逐条比对 §2.4
git status --porcelain=v1 -uall | wc -l    # 期望：43 + 发布轮新增文件数
```

---

## 3. 与 v1.6.0 的差异分析

### 3.1 基线对齐

当前 HEAD 就是 tag `v1.6.0` 指向的提交（`3fc4e25`），因此「工作树 vs v1.6.0」= 43 条未提交变更，**不存在版本分叉**，也没有需要 rebase 的上游新提交（`git:sync --dry-run` 实测 ahead=0 / behind=0）。

### 3.2 已发布能力未被触碰（关键风险核查）

| 已发布轮次 | 代表文件 | 本轮是否改动 |
|---|---|---|
| R61 真实错误 / 错误闸门 / 思考强度 | `src/model-errors.ts`、`src/resume.ts`、`src/observe.ts` | **未改动** |
| R62 会话模型解析与持久化 | `src/model-resolve.ts`、`src/hub-model-repair.ts`、`src/client/locales.ts` | **未改动** |
| R63 检索质量 / 分支生命周期 / 徽标 | `src/retrieval-plan.ts`、`src/branch-purpose.ts`、`src/branch-handoff.ts`、`src/client/badge-cache.ts` | **未改动**（`src/recall.ts` 仅改 1 行文案） |

结论：本轮是在 1.6.0 之上的**纯增量轮**，回滚粒度清晰（整轮一次性回退即可，不需要按文件拆）。

### 3.3 其它在途功能

- 工作树中**没有**与本轮无关的功能改动；`git diff` 扫描未发现 `console.log` / `debugger` / `TODO` / `FIXME` / `.only(` 等调试残留（0 命中）。
- 未发现被注释掉的旧逻辑、临时开关或本地路径硬编码进入 diff。
- `stash` 为空，无别人留下的半成品。

### 3.4 本地配置 / 产物混入检查

- `package.json` 的 diff **只有 `scripts` 两行**（新增 `smoke:topicset`、`smoke` 链串入 4 套），没有改 `name`/`files`/`publishConfig`/`engines`。
- `cordis.patch.yml` 未改动（包名仍是 `@frogmoo/dsh-supermemory`）。
- 无 `.npmrc`、无新 remote、无 `git config` 改动。

---

## 4. 版本建议

### 4.1 建议 1.7.0（minor），而不是 1.6.1 / 2.0.0

| 依据 | 说明 |
|---|---|
| 新功能 | 统一话题决策层（`topicset-plan/turn`）、`/memory doctor`、`memory_topicsets activate/deactivate`、3 个新配置键（`route.planProfile` / `route.topicShadow` / `route.topicMaxTokens`）、4 套新冒烟 |
| 无破坏性接口变更 | 工具名、参数（除新增 `purpose` 等可选项）、包名、`exports`、`cordis.patch.yml`、存储域 `supermemory` v1、domain version 全部不变；无 schema 迁移 |
| 但默认行为变化 | `route.planProfile` 默认 `candidate-gated`（注入更严，可能更少）；`route.driftThreshold` 默认 1 → 0.2 且单位由「命中 token 数」改为「归一化重合度」；**dispatch 自动路径不再改变激活集（D2 硬约束，legacy 也不回退）** |
| 为何不是 major | 数据兼容（旧记录照常读、零迁移）、API 兼容；行为收紧属于文档化的兼容性变化，并提供 `route.legacy` 回滚 |
| 为何不是 patch | 新增了公开可用的命令/工具参数/配置键与整套决策层，属功能性增量 |
| 版本冲突 | npm 上最高为 `1.6.0`，`1.7.0` 空闲；GitHub tag 最高 `v1.6.0`，`v1.7.0` 未占用 |

### 4.2 CHANGELOG 必须写明的兼容性要点

1. `route.planProfile`: `legacy | candidate-gated | unified`，默认 **candidate-gated**；`unified` 灰度期默认只做 shadow（`route.topicShadow: true`）。
2. `route.driftThreshold` 语义与默认值变更；**只被 legacy 路径读取**。
3. **D2 硬约束**：任何自动路径（sticky / high 复用 / 自动新建 / forceNew / verify）都不再写 `activeTopicSetId`；激活只来自显式 @、面板激活、`/memory switch`、`memory_topicsets activate`。**此项不随 `legacy` 回退。**
4. `route.llmFallback` / `classifierProvider` / `classifierModel` **未实现**，开关不生效（保留键只为旧配置可加载）。
5. `/memory doctor` 只读、幂等、不写库；存量治理仍需人工确认后使用 `/memory merge` / 面板改名 / 归档。
6. 取消激活入口：`/memory switch off`、`memory_topicsets deactivate`（没有专用 UI 按钮）。

### 4.3 发布面条目数变化（必须解释）

| 版本 | `lib/` 文件 | `npm pack` 条目 | 打包体积 | 解包体积 |
|---|---|---|---|---|
| 1.6.0（已发布） | 14 | **20** | 428.1 kB（CHANGELOG 记录） | 1.5 MB |
| 1.7.0（待发布） | **13** | **19** | **464,068 B**（本轮实测） | **1,609,065 B** |

差异原因：`retrieval-vocab` 不再单独成 chunk（内容并入 `lib/supermemory.js`，+27,653 B）。包内容清单仍需满足：**只含 `lib/` + `package.json` + `cordis.patch.yml` + README/LICENSE/CHANGELOG/INSTALL**，不含 `src/`、`scripts/`、`node_modules/`、`release/`、`.dsh/`、`.git`。

---

## 5. 无副作用预演实测

> 全部命令在 `F:\10-SuperMemory` 执行；除 `pnpm typecheck`（`noEmit: true`，双工程都继承）外均不写盘。执行后复核 `git status` 仍为 43 条，证明零副作用。

### 5.1 `pnpm git:sync --dry-run` → **exit 0**

```text
=== git-sync-push: remote=origin branch=main dry-run=1 ===
--- 工作区检查
工作区有未提交改动（43 条）:
     D lib/capability-C6uaPfW5.js
     D lib/clip-Bp1U8s7K.js
     D lib/export-DVFcQnFr.js
     D lib/group-DBnayjDU.js
     D lib/memory-collections-BugbPXSW.js
     D lib/memory-versions-B1cFp8jB.js
     D lib/retrieval-vocab-Dfay5uPV.js
     M lib/supermemory.js
     M package.json
    ... 另有 33 条未显示
(--dry-run: 仅报告，不退出)
--- fetch origin
--- 相对 origin/main: ahead=0 behind=0
behind=0，无需 rebase
ahead=0，无需 push
--- 核对远端权威 hash（git ls-remote）

===== 摘要 =====
本地 HEAD       : 3fc4e2592228f30441ce102063bd0c1f25a038c0
远端 origin/main: 3fc4e2592228f30441ce102063bd0c1f25a038c0
ahead/behind    : 0 / 0
结论            : 已同步（本地与远端一致）
```

要点：
- `dry-run` 的边界被验证：发起 fetch（Gitee，成功）+ ls-remote，**未** rebase、**未** push、**未**写 ref；
- 43 条脏改动在 dry-run 下只报告（不 exit 2）；**真实执行会 exit 2**（§7.1 阻断 B1）；
- 参数透传：本机 pnpm 12.15.0 下 `pnpm git:sync --dry-run`（不带 `--`）正常，与 [git-sync.md](git-sync.md) §1.1 一致。

### 5.2 `npm pack --dry-run` → **exit 0**

```text
name:        @frogmoo/dsh-supermemory
version:     1.6.0            ← 尚未升版，发布前必须改为 1.7.0
filename:    frogmoo-dsh-supermemory-1.6.0.tgz
entryCount:  19
size:        464068 B
unpackedSize:1609065 B
shasum:      b8f3d9a9b5b47efb54a7fec960f714ed5fb77cfa
integrity:   sha512-AttYDalMxH595Q54wPo+JE4mSIMAw8h9plZNOi1xSEKlna39vwbV5lSDLHO6qzO/7YsU5O18xB8K7BtE34RGWw==
```

包内清单（19 条，逐条实测）：

```text
CHANGELOG.md  INSTALL.md  LICENSE  README.md  cordis.patch.yml  package.json
lib/capability-C2amB75n.js        lib/client.js              lib/clip--WHUEg1r.js
lib/export-Dxp75FUu.js            lib/filemap-CzM1qH-W.js    lib/group-Ds5lLJiT.js
lib/memory-collections-i0uXqtV3.js lib/memory-versions-Cgk0tBid.js
lib/rolldown-runtime-BJohB4LM.js  lib/skill-forge-DHxPo_w6.js
lib/store-DYr5pmZ3.js             lib/supermemory.js         lib/toolize-BAqw47Wn.js
```

断言：**不含** `src/`、`scripts/`、`node_modules/`、`release/`、`.dsh/`、`.obsidian/`、`.git`、`.npmrc`。
注意：`npm pack` **不触发** `prepublishOnly`（只在 `publish`/`stage publish` 触发），所以它反映的是**当前 `lib/` 的字节**；正式发布前若重跑 `build`，必须重新取一次 shasum 作为基线。

### 5.3 `node scripts/package-release.mjs --plan` → **exit 0**（离线、不写盘）

```text
[package-release] plan（离线；不写盘）:
[package-release]   zip   = F:\10-SuperMemory\release\dsh-supermemory-1.6.0.zip
[package-release]   tgz   = F:\10-SuperMemory\release\dsh-supermemory-1.6.0.tgz
[package-release]   alias = F:\10-SuperMemory\release\dsh-supermemory.tgz
[package-release] 注意：以上产物仅用于本地/离线安装，不随 Release 发布。
```

说明：本地安装包命名仍带 `1.6.0`（版本未升），且**只用于本地/离线安装、不随 Release 发布**（R58 起 source-only）。

### 5.4 `node scripts/github-api-release.mjs --plan --tag v1.7.0` → **exit 0**（离线、不触网、不读令牌）

```text
[gh-api] plan（离线；不触网、不读令牌）:
[gh-api]   commit-ish = (未指定；真实执行时必需)
[gh-api]   tag        = v1.7.0
[gh-api]   notes      = (无)
[gh-api]   release    = source-only（默认；只建/复用 Release 元数据，不上传自建资产）
[gh-api]   assets     = none
```

结论：GitHub 前端/git 面不可用时，API 补推路径的默认形态是 **source-only**（正确），符合 [release.md](release.md) §1.2。

### 5.5 附加只读闸门：`pnpm typecheck` → **exit 0**

```text
$ tsc -p tsconfig.json && tsc -p tsconfig.client.json
[TYPECHECK EXIT 0]
```

`tsconfig.json` 与 `tsconfig.client.json` 均为 `noEmit: true`（后者 `extends` 前者），所以这是**只读**闸门，不产生 `.js`/`.d.ts`/`.tsbuildinfo`；实测执行后 `git status` 仍是 43 条。
> `pnpm build` 与 `pnpm smoke` **本轮未执行**（会改写 `lib/` 或产生运行态文件），必须放在发布轮（§8 阶段 2）。

### 5.6 远端与 registry 现状核对（只读）

| 检查 | 结果 |
|---|---|
| npm `latest` | `1.6.0`（`npm view @frogmoo/dsh-supermemory version dist-tags`，exit 0） |
| npm 已发布版本 | `0.0.0-stage`、`1.4.1`、`1.5.0`、`1.6.0` → **`1.7.0` 空闲** |
| npm 暂存区 | `npm stage list` → **No staged packages found.**（无待批准版本，无遗留 stage） |
| npm 登录身份 | `npm whoami` → `frogmoo`（exit 0；未读取/未回显任何 token） |
| npm 环境变量 | `NODE_AUTH_TOKEN`、`NPM_TOKEN` 均 **未设置**（凭据来自 userconfig） |
| npm `profile get` | **403 E403**（granular token 无 `read:user`，读不到 2FA 档位；**不是发布阻断**，见 §7.2） |
| Gitee `origin` | fetch 成功；`ls-remote --tags` exit 0，含 `v1.6.0`（tag 对象 `116a6926` → commit `3fc4e25`） |
| GitHub git 面 | `git ls-remote --tags github` → **exit 128**，`Recv failure: Connection was reset` |
| GitHub API 面 | `api.github.com/repos/FrogMoo/SuperMemory` → **HTTP 200**（约 6.1 s） |
| GitHub 前端面 | `https://github.com/FrogMoo/SuperMemory` → **HTTP 000**（19.6 s 超时，curl exit 56） |
| GitHub latest Release | `tag_name=v1.6.0`、`draft=false`、`prerelease=false`、**`assets_count=0`**（source-only 策略被正确执行） |
| GitHub tag 对象 | `v1.6.0` → tag 对象 `116a6926` → `object.type=commit`、`object.sha=3fc4e25`（与本地一致） |
| `gh` CLI | **未安装**（`gh: command not found`）→ Release 只能走网页或 API 脚本 |

---

## 6. 版本号、tag 与 registry 冲突核对

| 冲突面 | 现状 | 结论 |
|---|---|---|
| `package.json` version | `1.6.0`（未改） | 发布前必须升 **1.7.0** |
| 本地 tag | 最高 `v1.6.0`（附注，`116a6926`） | `v1.7.0` 未占用 |
| Gitee tag | 含 `v1.4.0`/`v1.4.1`/`v1.5.0`/`v1.6.0`，SHA 与本地一致 | `v1.7.0` 未占用 |
| GitHub tag | `v1.6.0` → `3fc4e25`（API 核实） | `v1.7.0` 未占用 |
| npm registry | `latest=1.6.0`，无 `1.7.0` | 无冲突 |
| npm 暂存区 | 空 | 无待批准遗留，可安全 stage |
| GitHub Release | latest = `v1.6.0`，assets 空 | `v1.7.0` 新 Release 不会覆盖历史 |
| 历史资产 | ≤ v1.3.5 的自建 zip/tgz 仍存在 | **不要删除/替换**（[release.md](release.md) §7） |

---

## 7. 阻断与风险（按确定性排序）

### 7.1 阻断 B1：工作区脏（确定性，必须先解）

43 条未提交变更 → `pnpm git:sync`（非 dry-run）**必然 exit 2**，脚本不会 stash、不会自动提交。**这不是 bug，是设计**。解除方式只能是按阶段 3 先完成提交。

### 7.2 阻断 B2：GitHub git 传输被阻断（确定性，需绕行）

- 实测：`git ls-remote --tags github` **exit 128**（`Recv failure: Connection was reset`）；`https://github.com` 前端 HTTP 000 超时；`api.github.com` 与 `uploads.github.com` 可达。
- 后果：`origin` 的 push URL 顺序是 **GitHub 第一位**，git「首个 URL 失败即中止」→ `pnpm git:sync` 与 `git push origin v1.7.0` 都会整体失败，**且 Gitee 侧收不到**。
- 绕行（docs/git-sync.md §11.1 已固化）：先单推 Gitee 保底，再用 `scripts/github-api-release.mjs` 走 API 逐级 SHA 校验补推 GitHub + 建 source-only Release。**不要改 remote URL、不要改全局 config、不要 force push。**
- 复核时机：发布前重跑一次 `git ls-remote --tags github`（exit 0 即恢复方案 A）。

### 7.3 阻断 B3：npm 发布需要用户 OTP（确定性，不可自动化）

- 实测：`npm stage list` 为空、`npm whoami` = `frogmoo`；`npm profile get` 403（token 无 `read:user`），因此**无法从工具侧读取 2FA 档位**。
- 依据 1.6.0 的已验证结论：**bypass-2FA granular token 直接 `npm publish` 会被 403 `E_STAGE_REQUIRED` 拦下**，正确路径是 `npm stage publish` → 用户提供 6 位 OTP → `npm stage approve <stage-id>`。
- 因此发布必须由用户在场配合；**禁止**窥探/回显/落盘任何 token 或 OTP。

### 7.4 风险 R1：版本号未升就发布（严重，可预防）

当前 `npm pack --dry-run` 输出 **version 1.6.0** 且已包含 D1–D7 全部代码。若跳过阶段 1 直接 `npm stage publish`，会把未发布的治理轮**覆盖到已存在的 1.6.0 版本号上**（npm 会直接 403 `E403 cannot publish over existing version`，同时 GitHub 侧若误打 `v1.6.0` tag 会造成 tag 冲突）。**阶段 1 是硬前置。**

### 7.5 风险 R2：`prepublishOnly` 二次构建导致「提交的 lib」≠「发布的 lib」

`publish`/`stage publish` 会触发 `prepublishOnly: pnpm run build`。若构建非确定性，发布出去的字节会与已提交的 `lib/` 不一致，且提交后再构建会让工作树重新变脏。
缓解：
1. 阶段 2 **先** `pnpm build` 并复核 `lib/` 文件数 = 13、无旧 hash chunk 残留，**再**提交；
2. 阶段 6 用 `npm stage publish --access public --ignore-scripts`（先 `npm stage publish --help` 核实该参数支持）；
3. 用 §5.2 记录的 `shasum` 与 `npm stage download <stage-id>` 的产物比对；不一致就先 `npm stage reject` 再排查。

### 7.6 风险 R3：`lib/` 残留旧 chunk 被一起打包

`tsdown` 构建会清理 `outDir`；若未清理，旧的 8 个 chunk 会留在 `lib/` 并被 `files: ["lib"]` 打包，导致包体积与文件数异常。
验证：阶段 2 构建后 `ls lib | wc -l` 必须 = **13**，且 `npm pack --dry-run` 条目 = **19**、不含 `*-C6uaPfW5.js` 等旧名。

### 7.7 风险 R4：`.supermemory-export.md` 被 `memory_export` 刷新混入

该文件**已被跟踪**。发布轮若调用 `memory_export`（或插件自动导出），工作树会多出一条无关改动。发布提交前必须复核 `git status` 清单与本报告 §2.4 一致；不一致就先 `git restore .supermemory-export.md`（只回这一个文件，不动其他）。

### 7.8 提示：不做的事项

- 不重载插件（宿主生效需要用户在 DSH 里重载 `dsh-supermemory`，属发布后动作）。
- 不改 `release/` 历史产物、不删除 ≤ v1.3.5 的 Release 资产。
- 不为了「统一」而改包名/资产名（npm tarball 归一化为 `frogmoo-dsh-supermemory-1.7.0.tgz`，本地仍叫 `dsh-supermemory-1.7.0.zip/.tgz`）。

---

## 8. 发布步骤（阶段化；每阶段末给回滚点）

> 前置：确认用户已明确授权「执行发布」（本报告只做预演，不构成授权）。

### 阶段 1 — 版本与文档（写文件）

1. `package.json`：`"version": "1.6.0"` → `"1.7.0"`。
2. `CHANGELOG.md`：在 `## [1.6.0]` 之前插入 `## [1.7.0] - 2026-12-xx` 小节，至少包含：
   - 本轮主题（话题集注入治理 D1–D7：统一决策层 / 显式激活 / 漂移挂起 / abstain / 精确 @ / 共享预算 / 只读 doctor）；
   - §4.2 的 6 条兼容性要点；
   - 新增冒烟清单（plan 49 / dispatch 10 / doctor 11 / integration 8，数量以实际输出为准）；
   - 闸门实测（typecheck / build / smoke / `npm pack --dry-run` 的条目数与体积）；
   - 发布方式（单条发布提交 + 附注 tag `v1.7.0` + source-only Release + npm stage/OTP）。
3. `README.md`：当前第 5 行版本行改 `1.7.0` / `v1.7.0`；当前第 158 行 `@frogmoo/dsh-supermemory@^1.6.0` → `^1.7.0`（共 2 处）。
4. `INSTALL.md`：当前第 24 行 `@frogmoo/dsh-supermemory@^1.6.0` → `^1.7.0`（1 处）。
5. `DEV-NOTES.md`：追加本轮小节（仓库惯例：每轮一节，含落地/默认值/限制/闸门）。
6. （可选）把本报告一并纳入发布提交。

**回滚点 R0**：本阶段全部是工作树改动、未提交 —— `git restore -- <文件>` 即可回到 1.6.0 状态（不要用 `git clean -fd` / `reset --hard`，仓库硬规则禁止）。

### 阶段 2 — 闸门（写 lib 与运行态，必须先过）

```bash
pnpm typecheck          # 期望 exit 0（双工程 0 错）
pnpm build              # 期望 exit 0；构建后 lib/ 必须正好 13 个 .js
pnpm smoke              # 期望 exit 0（17 套串行，含 4 套 topicset）
pnpm smoke:topicset     # 也可单独复核（4 套）
npm pack --dry-run      # 记录 version / entryCount / size / shasum / integrity
node scripts/package-release.mjs --plan   # 确认产物名为 1.7.0
```

验收断言：`version=1.7.0`、`entryCount=19`、包里**没有** `src/`/`scripts/`/`node_modules/`/`release/`；`lib/` 里**没有** `capability-C6uaPfW5.js` 之类旧 hash 文件；`git status` 的变更清单与 §2.4 完全一致（无新增意外文件）。

**回滚点 R1**：`pnpm build` 会重写 `lib/`；如构建产物异常，`git restore lib/` 回到预演时的已构建状态（不会丢失 `src/` 改动）。

### 阶段 3 — 单条发布提交 + 附注 tag

```bash
git add -n -A                              # 先核对清单（§2.4）
git add -A
# 提交信息写进文件（中文），不要用 -m 传长消息
git commit -F <提交信息文件>
git tag -a v1.7.0 -F <tag信息文件>          # 必须附注 tag，不要轻量 tag
git cat-file -t v1.7.0                     # 期望：tag
git rev-parse v1.7.0^{}                    # 期望：= HEAD
git status --porcelain=v1 -uall | wc -l    # 期望：0（干净）
```

**回滚点 R2**：提交已建、未推送 → `git reset --soft HEAD~1`（只回提交、保留改动）+ `git tag -d v1.7.0`。**不要** `--hard`。

### 阶段 4 — 推送 main + tag（双远程，按网络实测选方案）

**方案 A（GitHub git 面已恢复，首选）**

```bash
git ls-remote --tags github        # 先确认 exit 0
pnpm git:sync                      # ahead=1，推 main（GitHub 首位 + Gitee 兜底）
git push origin v1.7.0             # tag 单独推，同样走两个 push URL
```

**方案 B（GitHub git 面仍阻断 —— 当前实测形态）**

```bash
# ① 先保底推 Gitee（单 URL，绕开「首个 URL 失败即中止」）
git push http://zrynas.7766.org:8418/Zry/SuperMemory.git main
git push http://zrynas.7766.org:8418/Zry/SuperMemory.git v1.7.0

# ② 再用 API 路径补推 GitHub（单提交快进 + 逐级 SHA 校验 + 附注 tag 对象 + source-only Release）
node scripts/github-api-release.mjs <commit-sha> --tag v1.7.0 --notes <notes文件>
```

要点：API 路径要求 GitHub `main` **恰好**等于该提交的父提交（本次满足：父 = `3fc4e25`）；脚本会校验 blob/tree/commit/tag 逐级 SHA，任一不一致立即中止且不写 ref（不会分叉）；不要把 tag 造成轻量 tag。

**回滚点 R3**：已推 main、未建 Release/未发 npm → 用 `git revert --no-edit <sha>` 产生回退提交再同步（**永远不要 force push**）；tag 若尚未被 Release/npm 引用，可 `git tag -d v1.7.0` + `git push <remote> :refs/tags/v1.7.0` 后重打（仓库规则禁止「移动已发布 tag」）。

### 阶段 5 — GitHub Release（source-only）

**5a 网页路径（前台可达时）**：<https://github.com/FrogMoo/SuperMemory/releases/new> → 选**已存在** tag `v1.7.0` → 填标题/notes（从 CHANGELOG 复制）→ **Choose files 留空** → Publish。

**5b API 路径（前台/git 面不可达、api.github.com 可达时）**：阶段 4 方案 B 的第 ② 步已含建 Release；单独重跑也可以，脚本默认 `source-only`、`assets=none`。`gh` CLI 本机**未安装**，不可用。

**回滚点 R4**：Release 建错 → **删除该 Release**（不是移动 tag），修正后重建；`v1.3.5` 及以前的历史资产一律不动。

### 阶段 6 — npm 发布（staging + OTP）

```bash
npm pack --dry-run                       # 记录 shasum/integrity 作为发布基线
npm stage publish --access public --ignore-scripts   # --ignore-scripts 前先 --help 核实
npm stage list                           # 取 stage-id
npm stage download <stage-id>            # 可选但推荐：核对 tarball 清单/体积与基线一致
# 用户在本机终端输入 OTP（6 位），由用户执行或在场提供
npm stage approve <stage-id>
```

硬约束：
- **不要**尝试读取/回显/落盘 token、OTP、`.npmrc`；
- **不要**在仓库创建 `.npmrc`（会改安装面且凭据入库）；
- 直接 `npm publish` 若报 `E_STAGE_REQUIRED` 是**预期**的（bypass-2FA token 策略），不要据此改用其他凭据方案；
- 若 `npm stage publish` 因版本已存在报 `E403`，先回头确认阶段 1 是否真的把 version 升到 1.7.0。

**回滚点 R5（最干净）**：已 stage、未 approve → `npm stage reject <stage-id>`，registry 上不留任何痕迹，可修正后重新 stage。

### 阶段 7 — 发布后核验 + 告知

见第 9 节验收清单。核验通过后由用户重载 DSH 插件（本任务不重载）。

---

## 9. 发布验收清单（逐条可判定）

### 9.1 代码与构建

- [ ] `package.json` version = `1.7.0`；`git tag` 存在附注 tag `v1.7.0`
- [ ] `pnpm typecheck` exit 0（宿主 + client 双工程 0 错）
- [ ] `pnpm build` exit 0；`lib/` 恰好 **13** 个 `.js`，无旧 hash chunk（`*-C6uaPfW5.js` 等）
- [ ] `pnpm smoke` exit 0（含 `topicset-plan` / `topicset-dispatch` / `topicset-doctor` / `topicset-integration`）
- [ ] `npm pack --dry-run`：version=1.7.0、entryCount=**19**、**无** `src/`/`scripts/`/`node_modules/`/`release/`
- [ ] 工作树干净（`git status --porcelain` 为空）
- [ ] CHANGELOG 有 `[1.7.0]` 小节且含 §4.2 六条兼容性要点；README/INSTALL 版本说明已同步

### 9.2 三方一致（本地 / Gitee / GitHub）

- [ ] 本地 `HEAD` == `refs/remotes/origin/main` == GitHub `/git/ref/heads/main` 的 `sha`
- [ ] tag `v1.7.0` 在 Gitee 与 GitHub 都存在，**tag 对象 SHA 相同**（附注 tag）
- [ ] 两侧 tag 的 `object.sha`（目标 commit）都等于 `main` 的 HEAD

### 9.3 GitHub Release

- [ ] `GET /repos/FrogMoo/SuperMemory/releases/latest` → `tag_name=v1.7.0`、`draft=false`、`prerelease=false`
- [ ] **`assets` 为空数组**（source-only 核心断言；非空说明误用 `--with-assets`）
- [ ] `archive/refs/tags/v1.7.0.zip` 与 `.tar.gz` 均 HTTP 200、非空、可列出顶层（`package.json`/`README.md`/`lib/`/`src/`）
- [ ] 源码归档中**不含 `node_modules/`**
- [ ] ≤ v1.3.5 的历史资产未被改动

### 9.4 npm

- [ ] `npm view @frogmoo/dsh-supermemory version` → `1.7.0`
- [ ] `npm view @frogmoo/dsh-supermemory dist-tags` → `latest: 1.7.0`
- [ ] `npm stage list` 在 approve 后为空（无残留 stage）
- [ ] 实际 tarball 的 shasum/integrity 与 §5.2 基线一致（或与重跑 `build` 后的新基线一致，且差异原因已记录）
- [ ] 干净环境按包名 `@frogmoo/dsh-supermemory@1.7.0` 安装，插件页出现「版本 / 重新检查 / 可更新到 x」
- [ ] registry 上不存在被覆盖的 1.6.0（`npm view ... versions` 仍含 1.6.0 且内容未变）

### 9.5 发布后动作（用户侧）

- [ ] 在 DSH 中重载 `dsh-supermemory` 插件，刷新 GUI
- [ ] 冒烟抽检：`/memory doctor` 只读、`/memory switch off` 可取消激活、候选卡不再改激活集
- [ ] 在 CHANGELOG/README 记录发布完成时间与「全部验收项通过」

---

## 10. 回滚点总表

| 回滚点 | 触发情形 | 处置 | 是否影响远端/registry |
|---|---|---|---|
| **R0** 改动未提交 | 阶段 1/2 任一步出错 | `git restore -- <文件>`；构建产物 `git restore lib/` | 否 |
| **R1** 构建异常 | `pnpm build` 产物不符（文件数≠13、含旧 chunk） | `git restore lib/` 回预演状态，查 `tsdown` 清理行为 | 否 |
| **R2** 已提交未推送 | 提交信息/tag 有误 | `git reset --soft HEAD~1` + `git tag -d v1.7.0` | 否 |
| **R3** 已推 main 未发版 | 发现严重缺陷 | `git revert --no-edit <sha>` → 重新 `git:sync`；**禁止 force push** | 是（新增一个回退提交） |
| **R4** tag/Release 已建未发 npm | Release notes 错、tag 需重打 | 先**删除 Release**，再删/重打 tag（两侧）；不动历史资产 | 是（可控） |
| **R5** npm 已 stage 未 approve | 包内容不符/版本号错 | `npm stage reject <stage-id>`（最干净，registry 无痕） | 否 |
| **R6** npm 已发布 | 严重缺陷 | 72h 内可选 `npm unpublish`（风险高、会破坏依赖解析）；**首选 `npm deprecate` + 立即发 1.7.1 修复**；已发布版本内容不可改 | 是（不可逆优先） |

**硬规则（来自 [git-sync.md](git-sync.md) §5.1，本报告不例外）**：绝不 `reset --hard` / `checkout --`（针对他人改动）/ `clean -fd` / `push --force`；不改全局 `git config`；不改 remote URL；不移动已发布 tag。

---

## 11. 未执行事项（2026-12-08 历史记录；最新状态见 §0.6）

> 本节的「未执行」是 **2026-12-08 预演时点**的事实，保留作历史对照。**2026-12-11 发布执行**已完成其中第 1–4 项（版本号与 CHANGELOG/README/INSTALL、`pnpm build`、`pnpm smoke`/`smoke:topicset`），第 5–7 项（git 写、Release、npm stage）在本轮发布提交与发布汇报中执行；第 8–10 项（重载、宿主验证、本地安装包）仍不在本分支职责内。

以下全部**未做**，不要按「已完成」读：

1. **未升版本号**：`package.json` 仍是 `1.6.0`。
2. **未写 CHANGELOG `[1.7.0]` 小节**；README/INSTALL 版本说明未同步；DEV-NOTES 未追加本轮小节。
3. **未跑 `pnpm build`**（会改写 `lib/`）——当前 `lib/` 是 2026-12-08 已有构建，未在发布前重建复核。
4. **未跑 `pnpm smoke` / `pnpm smoke:topicset`**（会产生运行态文件）；只跑了只读的 `pnpm typecheck`。
5. **未执行任何 git 写操作**：没有 `add` / `commit` / `tag` / `push` / `rebase`；`git:sync` 只跑过 `--dry-run`。
6. **未建 GitHub Release**，未调用 `github-api-release.mjs` 的真实执行路径（只跑了离线 `--plan`）。
7. **未做 npm stage / approve / publish**；未读取、未回显任何 token/OTP；未探查 `.npmrc` 内容。
8. **未重载插件**，未在宿主验证新决策层的运行时行为。
9. **未生成 1.7.0 本地安装包**（`package-release` 只跑了 `--plan`）。
10. **未修改本文件以外的任何仓库文件**（`git status` 由 43 条 → 44 条，仅多出 `docs/topicset-release-readiness.md`）。

---

## 12. 附：本轮实测命令清单（可复现）

```bash
# 只读盘点
git status --porcelain=v1 -uall
git branch -vv --all; git tag --list --sort=-creatordate
git diff --stat HEAD; git diff HEAD -- package.json
git ls-files --others --exclude-standard
git rev-parse v1.6.0; git cat-file -t v1.6.0
git show HEAD:lib/supermemory.js | wc -c; wc -c < lib/supermemory.js
git ls-tree --name-only HEAD lib/ | wc -l; ls lib | wc -l

# 无副作用预演
pnpm git:sync --dry-run                                  # exit 0
npm pack --dry-run --json                                # exit 0
node scripts/package-release.mjs --plan                  # exit 0
node scripts/github-api-release.mjs --plan --tag v1.7.0  # exit 0
pnpm typecheck                                           # exit 0（noEmit，只读）

# 远端/registry 现状（只读）
git ls-remote --tags origin                              # exit 0
git ls-remote --tags github                              # exit 128（连接被重置）
curl -s --max-time 25 https://api.github.com/repos/FrogMoo/SuperMemory/releases/latest
curl -s --max-time 25 https://api.github.com/repos/FrogMoo/SuperMemory/git/refs/tags/v1.6.0
npm view @frogmoo/dsh-supermemory version dist-tags       # 1.6.0 / latest=1.6.0
npm view @frogmoo/dsh-supermemory versions               # 0.0.0-stage,1.4.1,1.5.0,1.6.0
npm whoami                                               # frogmoo
npm stage list                                           # No staged packages found.
```
