# SuperMemory 开发运维笔记（Dev Notes）

> 记录实现期间在真实宿主上验证过的加载机制、开发回路与环境事实。
> 设计方案见《可行性分析与实现方案.md》v4.2；本文件是它的执行层补充。

## 1. 加载机制（已源码级 + 运行时验证）

宿主 DSH Desktop 0.2.2-rc.3，profile：`~/.dsh/profiles/desktop`（`patchReload: live`）。

- **路径行加载可行**：profile 的 `cordis.patch.yml` 追加
  `- insert: - id: supermemory, name: 'G:/09 - dsh/SuperMemory/lib/supermemory.js'`。
- **`@deepseek-ai/dsh-*` 不能直连**：必须用 dsh-vscode-mode 实证的
  **loadHostModule 模式**（`createRequire(process.argv[1]).resolve(spec)` 再
  `import(pathToFileURL(resolved).href)`）。`process.argv[1]` 是宿主入口。
- **schemastery 走静态 import**（external，运行时从安装作用域解析）。
  注意：**profile 里的 `@deepseek-ai/schemastery` 曾被掏空**（目录在、内容没），
  导致所有静态 import 它的插件全部 PENDING。用 workspace 同版本包恢复。
  若再现"插件 enabled 但 fiberPhase 为 null"，先查这个包。
- **ctx 服务必须显式 `inject`**。本插件 inject：
  `['sessions','tools','storageDomain','sessionPersistence','commands','systemPrompt','userQuestions','agents','workspaceRegistry']`。
- **存储**：`ctx.storageDomain.open(spec)` → JSON 后端 → `~/.dsh/storages/supermemory.json`。
- **工具定义**：宿主 `defineTool`（loadHostModule 取得），parameters/output.schema 用
  dsh-tools 的 **DSL**（`{ type, required?: true, enum?, properties? }`），执行入口 `execute`。
- **Remote 服务（侧边栏数据通道）**：普通类 + `ctx.provide('supermemoryPanel', service)` +
  实例上挂 `typertRemote` 绑定（`{ service, serviceKey, namespace }`，即
  `bindTypertRemote(this,'supermemoryPanel')` 的等价形状）+
  `ctx.get('typert').register({ package, face:'host', schemas:[], model:{...}, invocations })`
  （descriptor 形状见 `src/panel.ts`，参照 dsh-ops 的 runtime-host 模式）。
  **不要写 `ctx.typert.register(...)`**：ctx 是代理，读未 inject 的服务属性会抛
  "cannot get property 'typert' without inject"；`ctx.get()` 不受 inject 限制。
  注册失败必须 console.warn，不许静默 catch——静默正是 2026-11-18 面板 404 的根因（见 §13）。

## 2. 开发回路（live reload 的坑）

1. **ESM 按 URL 缓存**：同 URL 重复 import 返回首次缓存的模块。迭代必须换文件名
   （`scripts/dev-load.sh` 每次复制到 `lib/dev-<时分秒>.js`）。
2. **patch 条目改名只更新树、不重挂 fiber**（fiberPhase "active" 可能是旧 fiber）。
   可靠重载：`plugin_manager set_plugin` 对 `include:supermemory` 禁用→启用。
   完整回路：`bash scripts/dev-load.sh` → 等树更新（查 plugin_manager）→ 禁用→启用。
3. **patch 文件必须原子写**（临时文件 + rename）：原地截断写会让监视器读到半截文件。
4. **稳态入口**：`lib/supermemory.js`（tsdown 产物，entry + 分片 chunks 同在 lib/）。
   重启 DSH 后无缓存问题；开发迭代仍走 dev-load.sh。
5. **重启会杀死插件创建的分支 agent**（fiber 卸载连带 dispose）。对账路径会
   resume 死分支并重新派发，或判失败并投递失败 relay——不会永久卡住。

## 3. 实现要点（P0–P3 全量）

- **P0**：memories 表 + 跨会话 recall 注入（pre-step，form 'recall'）+ 维护循环
  （持久 turn/end → 后台队列 + hotcache 游标）+ `memory_remember`/`memory_recall`。
- **P1**：话题集四级路由（@显式 → 粘性+漂移 → 关键词 → userQuestions 确认）；
  分支/子代理会话不路由（delegationDepth>0 或 topicset 成员即跳过）；
  `memory_dispatch`（单任务 + tasks[] 并行组）；分支获取 live→resume→新建，
  fork 用官方 seed（`inheritedEventCount` = 父日志已完成轮次边界）；
  终态判定读分支日志的 turn/end reason；episode 生成；followup-relay 交付 +
  outbox 幂等确认（deliveryId）；启动对账三路径 + 僵死派发结算；
  分支 workspace attach；模型管理（建集询问/运行时枚举/继承中枢模型）；
  `/memory` 命令族。
- **P2**：dispatchGroup（全员终态后单次 group relay，失败标注，成员不单独投递）；
  需求抽取（规则式，必须/需要/待办/TODO）；filemap 扫描（hash 失效 + 角色规则化，
  跳过 node_modules/.git/_dsh_src/.obsidian/Backup）；`/memory export`。
- **P3**：工具序列信号（每回合 tool/call 序列签名计数）→ 阈值（默认 3）挂起提议 →
  `memory_toolize` 接受 → compileComposite（变化参数提升为工具参数）→
  嵌套分发（`ctx.tools.execute` 保住策略链）→ toolMemory 持久化 → 启动重建注册；
  `tools/pre-execute` 软提示（附加上下文，透传决策）。
- **踩过的坑**：
  - 域写入是异步链：`createTopicSet`/`setRouting` 等即发即忘会导致紧随的同步读
    拿到 undefined——读前必须 await（topicsets.ts 全部改 await）。
  - recall 阈值必须作用于**原始匹配分**，衰减只用于排序（否则 0.999 < 1 漏匹配）。
  - 派发输入以 `agent/inbox/spliced` 落账（不是 user/message），归属逻辑要认它。
  - `tool/call` 事件的 arguments 可能是 JSON 字符串，用前 parse。
  - `matchAll` 只接受 global RegExp；定义式抽取要在句号/引号处截断。
  - 工具返回体不能含 `undefined` 字段（lossless JSON 校验）。

## 4. 侧边栏（P1.5 降级，已按 D7 条款执行）

- **未构建客户端 bundle**：官方 client preset（`packages/client/tsdown.client.ts`）
    不在本 checkout，UMD 工厂封装（`window.__ModuleLoader__.load({id, factory})`）
    无法可靠复刻；client bundle 出错会导致 GUI 无法启动（boot fiber 失败），
    风险不可接受。按方案 D7 降级条款走 P1.5。
- **已实现等价能力**：`/memory topicsets|switch|new|status` 命令族、
  `memory_topicsets`/`memory_new_topicset`/`memory_set_model`/`memory_ui` 工具、host 侧
  `supermemoryPanel` Remote 服务（list/activate/activeTopicSet + typert 描述符）。
- **后续接入**：拿到 client preset 后建 `src/client.ts`（sidebarRightTabs.register +
  `sidebar.right.pane.tab` keyed slot + guide 入口），body 调
  `ctx.remote.supermemoryPanel.listTopicSets(cwd)`；先用最小 slot 验证再接业务。

## 4b. Web 管理台（Plan A，2026-11-17 实现）

可视化管理记忆的落地形态：不碰 client bundle，在宿主 HTTP 载体上挂前缀路由
`/supermemory`，静态页 + JSON API 直连存储域。GUI 启动路径零风险。

- **双载体**（`src/webui.ts`，`ui.carrier` 配置，**默认 `own`**）：
  1. `own`（默认）：自建 `createServer().listen(0, '127.0.0.1')`，随机 loopback
     端口。**必须用它才能住进侧边栏**——见下方「浏览器 tab 同源禁令」。
  2. `auto`：优先 `ctx.webServer`（dsh-host-webserver，GUI 自己的 HTTP 服务器，
     同源、无额外端口），取不到该服务时（无 web server 的 profile / GUI 由别的
     进程服务）自动退到 `own`。端口经 `listening` 事件捕获（`listen(0)` 后
     `address()` 仍为 null，有竞态，已踩过）。
  - **浏览器 tab 同源禁令（2026-11-17 实证，宿主客户端产物 offset≈44273574）**：
    `parseBrowserAddress(input, applicationOrigin)` 明确拒绝
    `url.origin === new URL(applicationOrigin).origin` 的地址
    （locale: `error.application-origin`「不能在嵌入浏览器中打开 DSH 应用自身」）。
    管理台若挂在 GUI 同源端口（如 62816），侧边栏 browser tab 必然打不开
    （用户实测报「页面加载失败；请刷新重试或在系统浏览器中打开」）。
    → 默认载体改为 `own`（不同源），系统浏览器两种载体都能用。
  - **CORS**：沙箱化 iframe 是 opaque origin，带 `x-sm-key` 自定义头的 fetch 会
    触发预检。路由器对 OPTIONS 先于鉴权应答 204，所有响应带
    `access-control-allow-origin: *`（令牌仍是真正的门）。
  - 服务名已实证：宿主产物 app.asar 含 `'webServer'`，与 web-server.zh.md 一致。
  - 端口分布（本机实测）：GUI 62816（未知路径 404，不全局鉴权）、API 62817/62818
    （未知路径 401，全局鉴权）。
- **鉴权**：启动时生成随机 token（`ui.token` 配置：留空=随机、`off`=不校验、
  其他=固定）。页面 URL 带 `?k=`，静态壳由服务端把 token 注入
  `<meta name="sm-token">`，前端以 `x-sm-key` 头回送；只读路由（workspaces/state）
  同时支持 GET(query) 与 POST，写路由只收 POST。
- **静态资源**：`src/web/{index.html,app.js,style.css}`（vanilla JS，无框架无外链，
  暗色）。按请求读盘——改 UI 只需刷新浏览器，不 rebuild 不重载插件。
- **API**：`/api/workspaces`、`/api/state`（全量快照，episodes/dispatches/outbox
  经话题集 join，routing/toolMemory 全局）、memory/requirement/topicset 的
  create/update/status/delete、`topicset/activate`（写 routing）、`filemap/scan`、
  `export`。所有写操作先校验目标行 `workspaceKey === ws`（防跨工作区写）。
- **入口**：`/memory ui` 命令、`memory_ui` 工具（模型可拿当前 URL）、系统提示词
  已加指引。链接粘进侧边栏 browser tab 即可（builtin `browser` 类型接受 loopback）。
- **测试**：`node scripts/webui-smoke.mjs`（`pnpm smoke:webui`）——桩 store +
  真实 HTTP 服务器，20 项检查覆盖两种载体、鉴权、全部端点、跨区写拒绝、404/405/HEAD、
  dispose。无需宿主。
- **UI 迭代回路**：编辑 `src/web/*` → 浏览器刷新（无需任何构建/重载）。
  改宿主逻辑才需要 tsdown + 插件重载。

## 4c. 话题路由强制执行与对话切换（2026-11-17）

应用户要求，把「新消息进新对话」从提示词约束改为插件行为：

- **路由即派发**（`route.ts` `finishRoute`/`autoDispatchMessage`）：pre-step 路由解析出话题集后，
  插件亲自把该消息 `runDispatch(mode:'auto')` 派到话题集分支（有界等待 2.5s；回执的分支会话 id
  写进上下文卡）。仅回合第 1 步触发；斜杠命令与过短消息（< `route.autoDispatchMinChars`，默认 8）不派发。
  中枢不再自行作答，等 relay 回送结果后转述。派发失败时降级为原行为（只挂卡片），不阻塞会话。
- **未命中即新建**：第 4 级路由不再弹确认，直接 `createAndActivate` 新建话题集并进入分支对话
  （`route.confirm` 默认改为 false，仅作 opt-in 保留）。
- **切换即恢复分支**（`dispatch.ts` `ensureBranchLive`）：`/memory switch <名>` 与 panel `activate`
  在写 routing 后恢复该话题集的主分支会话（live handle → registry → resume），后续消息自动进入该分支。
- **去重**：`noteAutoDispatch`/`recentAutoDispatch`（15s 窗口）保证模型对同一任务重复调用
  `memory_dispatch` 时返回原回执，不重复派发。
- **GUI 视图限制（已源码实证）**：Web GUI 的当前对话是客户端本地持久状态
  （`dsh-client-ui-workspace` 的 `UiWorkspaceService.selection`，store 名 `dsh.sessions.current`），
  只有 UI 导航（点击会话行 / New Session）会写它；宿主插件没有 host→client 的切换 API
  （remote 事件仅 api-session/added|removed|status|activity|error，都是列表/状态类）。
  因此插件保证的是「对话确实在分支会话中进行 + 分支会话出现在左侧会话列表」，
  GUI 焦点切换需用户点击会话行（`/memory switch` 输出中有明确指引）。
  待 client bundle（P1.5）落地后可补一键切换（`uiWorkspace.openSession` 是 client 侧入口）。

## 5. 当前状态（2026-11-17）

- 插件运行中（bundle 安装，入口 `lib/supermemory.js`；见 §6）。
- 域数据（2026-11-17 清理后，本工作区 G:\09 - dsh\SuperMemory）：topicsets 10 /
  memories 20 / episodes 9 / requirements 16 / filemap 53 / tool_memory 1（组合工具）/
  signals 26 / dispatches 9 / outbox 9；另有第二工作区 G:\16-task。
  清理动作见 §8.5：删掉 11-16 的失败派发（+交付行）与「派发链路」测试话题集（级联）。
- 已验证：P0 三项验收、P1 全链路（派发→分支→relay→确认）、P2 组 relay/需求/filemap/export、
  P3 阈值提议→固化→重启后仍可用、Plan A 宿主侧 20 项冒烟（两种载体）、
  **Plan A 上线实测（2026-11-17 插件重启后）**：GUI 同源端口 200、
  app.js/style.css 200、无令牌/错令牌 401、workspaces/state 正常、
  记忆 create→state 可见→update→delete 回路通过、跨工作区写 400 拒绝
  （`node scripts/webui-live-check.mjs <baseUrl> <token>`，9 项全过；
  存储域数据零污染，测试记忆已删）。
- 载体实测结论：desktop profile **能**取到 `ctx.webServer`（GUI 端口同源挂载），
  own-http 兜底未被触发，但保留（无 web server 的 profile 需要它）。
- 待用户验证：`/memory status`、`/memory topicsets`、`/memory scan`、`/memory export`、
  `/memory ui`（斜杠命令只能由用户在输入框提交）；管理台页面人工打开确认观感。


## 6. Bundle 安装（2026-11-17，替代 dev-load 热加载）

- **已作为 profile bundle 安装**：desktop profile 的 package.json 增加依赖
  `"dsh-supermemory": "link:G:/09 - dsh/SuperMemory"`（pnpm link 协议，node_modules/dsh-supermemory
  是指向工作区的符号链接）并加入 `dsh.profile.bundles`（末位）。侧边栏「插件」页现在能
  列出/启用/禁用/移除它（该页只列安装的 bundle，patch 路径行插入不显示）。
- **profile 的 cordis.patch.yml 已清理**：删除全部 dev insert 行和历史注释，条目 id `supermemory`
  现由 bundle 自带的 cordis.patch.yml（`name: dsh-supermemory`）提供。备份在 profile 目录：
  `package.json.bak-20261117-bundle-install`、`cordis.patch.yml.bak-20261117-bundle-install`、
  `pnpm-lock.yaml.bak-20261117-bundle-install`。
- **开发回路变化**：工作区经符号链接成为 HMR 监视根，改源码 → tsdown 重建 → 宿主热替换插件
  （不再需要 dev-load.sh 换文件名 + patch 原子写那套；dev-load.sh 留作历史参考）。若热替换
  不生效，重启 DSH 即可（重启会杀分支 agent，启动对账会 resume 死分支）。
- **兼容性**：`engines.dsh` 用 includePrerelease 匹配，0.2.2-rc.3 满足 `>=0.2.0 <0.3.0`，
  无需版本豁免。peerDependencies 未安装（profile pnpm-workspace 设了 autoInstallPeers:false），
  运行时 @deepseek-ai/* 仍经 loadHostModule 锚定 process.argv[1] 解析。
- **卸载/回滚**：插件页移除 dsh-supermemory，或删 profile package.json 的依赖+bundles 条目后
  `pnpm install`；patch 备份可直接还原 dev 加载方式。

## 6.1 插件页看不到插件：根因与修复（2026-11-17 晚）

用户报「侧边栏插件页里看不到这个插件」。审查结论与修复：

- **根因**：工作区从 `G:\09 - dsh\SuperMemory` 搬到 `F:\10-SuperMemory` 后，§6 的
  link bundle 安装失效，安装方式退化为 profile `cordis.patch.yml` 的**路径行 insert**
  （`name: 'F:/10-SuperMemory/lib/supermemory.js'`）。插件照常加载、功能正常，
  但**插件页只列 profile 依赖 + `dsh.profile.bundles`**（源码级结论：
  `@deepseek-ai/dsh-plugin-manager` 的 `readBundles()` 每次调用实时读
  `profile/package.json`，列目条件是「dependencies 里有这个名字」；patch 路径行
  从来不进依赖表，所以页面上永远看不到——§6 早已记载「patch 路径行插入不显示」，
  这次是退化安装踩中）。
- **修复（已完成）**：重新按 bundle 形态安装——
  profile package.json 增加 `"dsh-supermemory": "link:F:/10-SuperMemory"` 并加入
  `dsh.profile.bundles`（末位）；删除 profile patch 里的路径行 insert 块
  （否则与 bundle 自带 cordis.patch.yml 的 `id: supermemory` 重复注册）；
  profile 目录 `pnpm install` 建好符号链接。备份：
  `package.json.bak-2026-11-1714494-bundle-fix`、`cordis.patch.yml.bak-2026-11-1714494-bundle-fix`。
  静态验证 9/9 通过（模拟 readBundles：installed/enabled/removable=true、
  availability=profile、rows=[{supermemory, dsh-supermemory}]、engines 满足、
  平台无限制、patch 与入口均可达）。
- **生效方式**：列目是实时读盘，**刷新 GUI 插件页立即可见**；loader 真正加载该 bundle
  与客户端 bundle 图（window.__DSH_BOOT__）需**重启 DSH Desktop**（或插件页禁用→启用
  触发 hmr.reconcileProfile）。
- **后续导入的保证**：新增 `scripts/install-into-dsh.mjs`（`pnpm install:dsh`）——
  幂等的规范化安装：前置检查（dsh.bundle.patch/入口/client 入口）→ 备份 →
  写依赖+bundles → 清理路径行 insert → pnpm install → 5 项验证。
  工作区再搬家只需重跑一次。已用合成旧态 profile 端到端测试通过
  （自动把失效 link 改为新路径、自动清路径行）。GUI 插件页导入本地绝对路径同样
  走 bundle 自动激活（reconcileProfilePlugins），但本脚本是唯一保证路径。
- **副作用记录**：pnpm install 重跑 ssh2 的可选原生构建（本机无 VS，与既往一致地
  失败并回退纯 JS，ssh2 require 测试通过）；cpu-features 目录被 pnpm 当可选依赖剪掉，
  不影响功能。

## 7. 应用内 SuperMemory 面板 + 新会话选项 + 工具编辑（2026-11-17 第二轮）

应用户 6 项需求落地。宿主侧改 src/{route,index,tools,commands,panel,composite}.ts，
新增客户端半边 src/client/*（P1.5 侧边栏 client bundle 正式落地）。

### 7.1 client bundle 机制（本次实证可行，替代 D7 降级）

- 声明：package.json dsh.client = { platform: 'web' } + exports["./client"] = "./lib/client.js"。
  clientModules 服务扫描 Loader entry 的包 manifest，把 dsh-supermemory 编入
  window.__DSH_BOOT__ 图，经 /plugins/??dsh-supermemory/client.js&rev=... 下发。
- bundle 格式：window.__ModuleLoader__.load({id, factory: require => {CJS body}})。
  构建：tsdown -c tsdown.client.config.ts（format cjs、platform neutral、仅 react external）
  加 scripts/wrap-client.mjs 包外壳。pnpm build 一次产出宿主与客户端两侧。
- 客户端插件形状：普通 Cordis 插件（name/inject/apply），apply 里
  ctx.locale.register -> ctx.get('remote').$mount(PANEL_REMOTE) -> ctx.slots.inject/register。
  远程调用用 dsh-ops 同款模式：host 侧 ctx.typert.register({face:'host', invocations})，
  client 侧挂 {package, descriptors} 后经 ctx.get('remote.supermemoryPanel') 调用。
- 风险控制：client bundle 损坏会导致 GUI 无法启动。防护：scripts/client-sim-smoke.mjs
  （假 __ModuleLoader__ + 桩 react + mock ctx 跑完整 apply，校验三处 slot 注册），
  构建后必须先过此冒烟；apply 内每处注册独立容错，单点失败不拖垮 boot。
- 加载回路：宿主热替换后浏览器经 HMR 收新图；无 dev:web 时需手动刷新页面。
### 7.2 需求落点

- R1 对话连续性（route.ts/index.ts/tools.ts）：路由改为静默——关键词命中只注入
  [SuperMemory 话题提示] 卡片（不询问、不切换、不自动新建）；激活只来自 @显式、
  面板点击、/memory switch。配置 route.confirm 改为 route.hint（默认 true）。
  系统提示词明确：直接对话就在当前上下文继续；实质工作必须 memory_dispatch 开新对话执行。
- R2/R4/R5 面板（src/client/* + panel.ts）：左侧插件/自动化任务下方新增
  超级记忆面板行（sidebar.panellist，id supermemory，order 25）；
  main slot keyed supermemory 渲染面板页——默认中枢会话（当前会话/活跃话题集/话题集列表），
  二级界面为话题集（分支会话点击定位、回复框直送分支、梗概编辑），
  另有记忆页（检索/新增/编辑/删除/停用/点击定位来源会话）与组合工具页。
- R3 新会话选项（src/client/new-session.tsx + panel.ts createTopicSetSession）：
  sidebar.session.action HOC 以 capture 阶段拦截新会话按钮，弹中枢会话/话题集会话选择；
  话题集会话支持多选话题集与当场新建，宿主建会话（ctx.agents.create + 成员登记）后打开。
- R6 工具编辑（composite.ts + panel.ts + commands.ts）：editCompositeTool 应用补丁
  （description/steps/parameters/status）-> 反注册旧工具 -> 重注册 -> 持久化；
  live 注册表 liveComposites/liveCompositeSpecs；面板工具页 + /memory tools 命令族
  （列表/edit JSON/desc/retire）。

### 7.3 重载与验证

- 重载：profile patch 追加 - id: supermemory / disabled: true 后再移除（原子写、LF 行尾），
  或插件页禁用->启用。重载后 webui 探针（loopback 端口 /supermemory/ 200）确认宿主存活。
- 冒烟：pnpm smoke:webui（23 项）、node scripts/client-sim-smoke.mjs（SIM SMOKE OK：
  name/inject/apply + 三处 slot 注册 + 无 console.error）。
- GUI 页面需人工刷新后验证：左侧超级记忆入口、面板数据、新会话选项弹层。

## 8. 全量检查与修复（2026-11-17 第三轮）

对全仓（宿主半边 src/*.ts、客户端半边 src/client/*、管理台 src/web/*、scripts/*）做了一次完整审阅，
修掉下列真实缺陷，并把可回归的部分固化进冒烟脚本。

### 8.1 质量闸门（新增）

- `pnpm typecheck` = `tsc -p tsconfig.json && tsc -p tsconfig.client.json`。
  之前只有宿主半边能过：`tsconfig.json` 的 `src/**/*.ts` 把客户端半边也扫进来，
  在缺 `jsx`、缺 `@deepseek-ai/dsh-client-ui-layout` 等壳层类型时报 48 条错，
  等于 `tsc` 完全没有约束力。现在宿主配置 `exclude: ["src/client"]`；客户端半边单独配置 +
  `src/client/ambient.d.ts`（react / 壳层模块声明）与 `src/client/shell.d.ts`
  （cordis Context 增强——必须是 module 文件，否则会 shadow 掉 cordis 真模块、
  把 `ctx.get`/`ctx.effect` 一起藏掉）。两侧现在都是 0 错。
- `pnpm smoke` = core-smoke（4 项）+ webui-smoke（24 项）+ client-sim-smoke（1 项）。
  `scripts/core-smoke.mjs` 用内存表桩直接跑 data layer，覆盖工作区隔离 / recall 计分 / 规则抽取。

### 8.2 修复的缺陷

- **派发崩溃（两个路径）** `dispatch.ts`：
  - `acquireBranch` 的「live registry agent」分支返回 `handle: undefined`，调用方
    `handle!.agent.followup()` 必然 TypeError。用户只要在 GUI 里点开过该分支会话
    （或话题集会话由面板 `createTopicSetSession` 创建），此后所有派发都会以
    「分支唤醒失败」告败。现在包一层 host-owned handle（no-op dispose）并回写成员 live。
  - `mode:'fork'` 在话题集还没有成员时 `ranked[0].sessionId` 直接 TypeError → 派发失败。
    现在没有父分支时回落到新建分支。
- **startSeq 语义 / 误判失败** `dispatch.ts`：`startSeq` 原先取自 acquire 时刻的
  `ctx.sessions.get().seq`（分支可能还没进 sessions map → 0，或已被别的写入推进），
  导致 `locateOwnership` 认出**上一次**派发的输入（契约：startSeq = 输入落账前的日志位置）。
  现在 followup 后拿到 `seqBefore` 并回写 `startSeq`；另外「300ms 内 seq 没变」不再直接判 failed
  ——忙碌分支的 followup 会排队，旧逻辑会把真正落地的工作永久搁死（observe 只结算 open 状态、
  reconcile 又因已 failed 而跳过）。改由 observe / reconcile 收口。
- **状态写入未 await** `route.ts`（drift 清零）与 `panel.ts` `activate()`：后者是面板点击后
  立刻重拉快照的路径，即发即忘会让面板显示旧的活跃话题集（§3 踩过的坑）。
  `activate` 现在 async 并 await（客户端契约本就是 `Promise<boolean>`）。
- **话题集梗概去抖失效** `maintenance.ts`：`if (count % N !== 0 && users.length === 0) return`
  里 `users.length` 在该路径恒 > 0，所以每轮都重写梗概（并撑到 300 字上限）。
  改为只按轮次判定；同时删掉提取前就清空 buffer 的那行（与「成功后才清」的注释矛盾）。
- **跨工作区泄漏（D4 违背）**：episodes 没有 workspaceKey，只能经话题集 join。
  `memory_recall`（tools.ts）与 `buildExport`（export.ts）之前把**所有工作区**的 episode
  都算进来。新增 `topicsets.topicSetIdsOf()` 统一做 join 过滤（webui `buildState` 早已如此）。
- **管理台写入口缺 ws 校验** `webui.ts`：`memory/create` 等路由不校验 `ws`，可写出
  `workspaceKey:''` 的孤儿行（所有过滤都看不见）。现在除 `workspaces` 外一律要求 ws。
  另：非法/超长 JSON body 由 500 改为 400/413；own-http 服务器补 `error` 监听
  （原先 bind 失败会以未捕获事件崩掉宿主进程）。
- **工作区归属判定** `maintenance.ts`：live 会话存在但 `header.cwd` 缺失时，
  `workspaceKeyOf(undefined)` 会给出字面量 `unknown` 工作区，绕过需要冷读回退的分支。
  现在只在真有 cwd 时才用它。
- **组合工具使用计数** `composite.ts`：`toolMemory.useCount` 从未自增（面板/命令恒显示 0）。
  成功执行后按 spec name 回写 durable 计数（best-effort，不影响工具结果）。
- **@ 提及误匹配** `route.ts`：空/单字标题时 `name.includes(title)` 对**任何** @ 都成立，
  邮箱也会被当成提及。现在要求标题 ≥2 字且 @ 前有边界。
- **管理台 10s 自动刷新吃掉输入** `src/web/app.js`：定时器无条件 `render()` 会整块替换
  `#content`，用户正在编辑的记忆/话题集表单被清空。现在编辑中或焦点在 console 内时跳过。
- **面板 cwd 取错** `src/client/panel-page.tsx`：`workspaces[0].path` 在多工作区场景把
  整个面板（和每一次写）指向错误项目。改为优先取主视图会话自己的 `header.cwd`，
  取不到再回退（selector 仍返回原始值，保持引用稳定）。
- **类型面的真实隐患**：`panel.ts` 两处 `attachBranchToWorkspace` logger 缺 `info`；
  `client/index.ts` 的 `ctx.get('uiWorkspace')` 未做 undefined 保护（点击即抛）；
  `panel-page.tsx` 的 `hub.activeTopicSetId` 空值访问；`icon.tsx` 依赖全局 React 命名空间
  （现由 ambient.d.ts 提供）。

### 8.3 已知限制（未改，属设计取舍）

- `new-session.tsx` 仍用 `workspaces[0].path`：该 slot 只注入 `useWorkspaces`，没有主视图
  会话可用，多工作区时可能建到第一个项目。需要壳层暴露「当前工作区」再修。
- 管理台静态壳仍不校验令牌（它只在请求已带有效 `?k=`/头时才注入令牌，见 §8.4），
  loopback + 随机端口 + 与 GUI 不同源；若将来要更严，可要求 shell 必须带 `?k=`。
- 老数据里 `topicSetId` 缺失的 episode 现在被隔离过滤排除（宁可少召回，不跨区泄漏）。
- `/memory switch` 只写 routing，不再自动恢复/派发分支（§4c 的 autoDispatch 行为已在 §7.2 R1
  按用户要求移除；§4c 保留为历史记录）。
- `client-sim-smoke.mjs` 只验证 `apply()` 的注册路径，不渲染组件（仓库没装 react-dom）：
  new-session 那种**渲染/事件**层面的 bug 它发现不了（本轮是人工审出来的）。要覆盖得引入
  react-dom 或最小渲染器，留作后续。
- 管理台 `filemap/scan` / `export` 的 `cwd` 由请求自证「等于 ws」，未再校验 cwd 属于已知
  工作区；令牌已修（§8.4），威胁模型降为「已授权调用方可扫描本机任意已存在目录」，暂可接受。

### 8.4 第二轮：观察 / 交付契约 + 安全面（2026-11-17，两个只读审查报告的落点）

第一轮改完后另做了宿主「交付与观察」层的深审，发现并修掉三个**直接违背 at-least-once /
「失败绝不伪装」契约**的问题，以及一批健壮性缺陷：

- **pending outbox 被直接改成 relayed（结果静默丢失）** reconcile.ts：重启对账最后一段把
  「pending 且 dispatch 已终态」的行无条件标 relayed —— 而它之所以 pending 正是因为投递时
  hub 不在线。没有任何路径再发 relayed 行，于是分支结果永久丢失。删除该短路，改为
  `observe.flushObserve()`：补发「已完成但无 outbox 行的组」+「hub 已上线的 pending 行」，
  并在 apply() 的 5 分钟巡检里也调用（启动对账不是重试循环）。
- **用未领取的 inbox splice 判定输入归属（把上一轮答案当本轮结果）** observe.ts：host 的
  `followup()` 会立刻 append `agent/inbox/spliced`（即使分支正在跑别的轮次），旧逻辑把它
  当作本 dispatch 的输入，于是那次 turn/end（上一轮）被认领：用**上一轮**的 assistant 文本
  生成 episode 并 relay，而真正的答案因 dispatch 已终态永不再投递。现只认同「被领取后的
  `user/message`」（host agent-loop 在 step 开始时 append），并排除 recall/notice 卡片；
  reconcile path3 的 trace 判断同时收敛到 `startSeq` 之后（旧代码从 0 扫，老 splice 会让
  新 dispatch 永远"已落账"而搁死）。
- **失败通知在 hub 离线时直接丢弃** reconcile.ts：旧代码 hub 不在线就 return，而 dispatch 已置
  failed，重启再也不会扫到 → 用户永远收不到失败事实。现先写 outbox（幂等 id
  `dlv-fail-<branch>`）再由 flushObserve 真正投递。
- **settle 并发去重**：live turn/end 与启动对账可能同时结算同一 dispatch（重复 episode +
  重复 relay）。改为**按分支串行排队**（不是丢弃后来的触发，否则后一轮 turn/end 的 dispatch
  要等下一个事件才结算），并把 relay 的 deliveryId 改成稳定键
  `dlv-<dispatchId>` / `dlv-grp-<groupId>`（文件头声明的幂等键此前是随机 id）。
- **对账忽略用户配置**：重启结算硬编码 `deliver-partial`+`enabled:true`，用户的
  `observe.maxTokensPolicy`/`observe.enabled` 被无视。ReconcileDeps 现带真实配置。
- **管理台令牌自我泄露（安全）** webui.ts：静态页不需要令牌，但会把**真实令牌**注入
  `<meta>`，且所有响应都带 `access-control-allow-origin: *` —— 任何本机网页 fetch 一下
  `/supermemory/` 就能读走令牌并拿到全部读写 API。现在：令牌只注入给**已授权**的请求
  （带 `?k=` 或 `x-sm-key`），静态响应不再回 ACAO（CORS 只保留给 /api/ 与预检，
  沙箱 iframe 的 fetch 需要它）。
- **新会话弹层的按钮被自己吞掉（R3 完全不可用）** new-session.tsx：捕获容器同时包住弹窗，
  捕获阶段对任意 button 执行 `stopPropagation + openDialog()` → 「开始」不触发、「取消」关不掉，
  而且每次点击都把 choice 重置成「中枢会话」。现在弹窗子树（`.sm-ns-backdrop`）直接放行。
- **客户端注册不隔离** client/index.ts：注释承诺「单点失败不拖垮 boot」，但三处 slot 注册
  只有 remote.$mount 包了 try/catch。现在每个 contribution 单独 try/catch + console.error。
- **dispatch 工具会抛异常** tools.ts / dispatch.ts：`memory_dispatch.execute` 无 try/catch，
  且 `addMember`/`dispatches.put` 不在保护内 —— 失败会以「工具异常」而不是约定的
  `{status:'error'}` 上报。工具层现在兜底返回 error 收据；成员登记降级为 best-effort。
- **模型设置假成功** model.ts：`applyModelSelection` 对不存在的 topicSetId 也返回 applied
  （写入被 `.catch` 吞掉）。现在先校验目标（话题集/成员）存在；成员级 overrides 写的是
  `provider/model` 文本，resume 时必须生效 —— acquireBranch 现在优先用成员 overrides
  （否则「已记录，恢复后生效」是空话）。
- **rankMembers 恒 0 分** topicsets.ts：`[...m.title, ...m.summary]` 把字符串展开成单字符，
  `bag.has(wordToken)` 永远 false → 排序退化为 lastActiveAt，auto/fork 选择实际失效。
- **filemap 键碰撞 / 截断误删** filemap.ts：分隔符替换让 `src/a.ts` 与 `src_a.ts` 共用一个 key
  （互相覆盖）；且扫描被 600 文件/深度上限截断时仍按「文件消失」删除未见的条目（每次扫描
  抖动）。现在 key 带路径 hash，截断时跳过删除阶段。
- **维护游标在冷读失败时前进** maintenance.ts：读失败被当成「没有数据」，直接把
  `lastMaintainedSeq` 推到本轮，这一轮的 facts/requirements 永久丢失。现在失败即保留游标与
  buffer 并记 warn。
- **detached 任务未捕获 rejection**：settle 的 `void` 调用、reconcile IIFE 都补了 catch。
- episode 的时间区间改用事件自身 `time`（以前是 `Date.now()-1 → Date.now()` 的 1ms 观测窗，
  而 recall 衰减把这个时刻当作 createdAt）。
- 其他：管理台 `short()` 输出统一转义（id 类字段的纵深防御）；webui-live-check 的单工作区
  假失败修正；组合工具同名重复注册先 dispose 旧句柄。

验证：`pnpm typecheck` 0 错、`pnpm build`、`pnpm smoke`（5 + 26 + 1）全绿。

### 8.5 数据删除能力（2026-11-17，清理需求带出的缺口）

此前控制台只有 memory/requirement 的删除与 topicset 的**归档**，episodes / dispatches / outbox
只增不减 —— 于是每轮验证都留下测试话题集、归档和派发记录，而没有任何入口能删。
新增三个**工作区校验 + 级联**的删除路由（`src/webui.ts`），控制台相应按钮在
`src/web/app.js`（静态文件按请求读盘，改完刷新即生效）：

- `POST /api/episode/delete {ws,id}`：梗概经 topicSetId 归属校验。
- `POST /api/dispatch/delete {ws,id}`：级联删除该派发的交付行（outbox）。
- `POST /api/topicset/delete {ws,id}`：级联删除该集的 episodes、dispatches、它们的
  outbox 行，以及指向它的 routing 行（否则会话会一直指向已删除的话题集）。

冒烟：`webui-smoke` 新增 1 项（工作区校验 400 + 三处级联断言），共 26 项。

清理时的一个判断：**同分支多条 episode 不一定是重复**——每条 dispatch 对应自己 seq 窗口的
一条归档是正确行为（11-16 那两条 seq 4–14 / 16–22 分别属于两次真实派发），不能当重复删。


**插件重载**：本地 tsdown 重建**不会**自动热替换（本轮实测：宿主仍在旧代码，控制台端口未变化）。
请在「设置 → 插件管理」对 dsh-supermemory 禁用→启用（或重启 DSH Desktop），再刷新 GUI 页面。

## 9. 客户端半边从未被加载（根因）+ 新会话接入点修正（2026-11-17 第四轮）

用户报「6 项需求哪些做了哪些没做」。审查结论：**宿主逻辑已全部落地，但整个
客户端半边（面板页 / 左侧入口 / 新会话选项 / 工具编辑页 = R2/R3/R4/R5 的界面）
在 GUI 里根本不存在**——因为下面的根因。

### 9.1 根因：package.json 缺 dsh.client

- 平台扫描客户端插件的契约（对照已发布的 dsh-vscode-mode 0.30.0 实证）：
  exports["./client"] = "./lib/client.js" **且**
  dsh = { bundle: {…}, client: { platform: "web" } }。
- 本文件 §7.1 写着「声明：package.json dsh.client = { platform: 'web' }」，但
  git log -- package.json 显示该字段**从未存在过**（225a5f3 里也没有）。于是
  clientModules 不把 dsh-supermemory 编入 window.__DSH_BOOT__：
  /plugins/dsh-supermemory/client.js 恒 404，三处 slot 注册一次都没执行。
  所有客户端冒烟（client-sim-smoke 直接喂 lib/client.js）都绕过了这一步，
  所以「SIM SMOKE OK」并不能证明 GUI 里看得见。
- 已补该字段；并在 scripts/client-sim-smoke.mjs 加了**清单守卫**：
  exports["./client"] 与 dsh.client.platform === "web" 缺任何一个即失败。

### 9.2 slot 名称实证（本机已装插件反查，不再靠猜）

从 ~/.dsh/profiles/desktop/node_modules 下各插件的 client bundle 中提取到的
**真实** slot 名：sidebar.panellist（dsh-skills-manager 用它挂左侧面板行，
正是 R4 要的位置）、sidebar.session.row.leading、
sidebar.workspaces.session.row.action、sidebar.footer.action、
shell.overlay、main、conversation.view、conversation.composer.dock、
conversation.input.right、conversation.input.model.label、
conversation.session.header.utilities、settings.section、
settings.section.icon、plugins.detail.section、plugins.bundle.config。

→ sidebar.panellist（R4 左侧入口）与 main（R2/R5 面板页）是对的；
**sidebar.session.action 不存在**（§7.2 的 R3 接入点一直是空注册，静默失败，
被 client/index.ts 的 per-contribution try/catch 吞掉了）。

### 9.3 R3 新会话选项的新接法

- 改为挂在 shell.overlay（全局渲染槽，vscode-mode 的同款用法），组件自装
  **捕获阶段 document 监听**，按可访问名（aria-label / title / textContent）
  匹配 shell 的「新建会话 / New session」控件后 preventDefault + stopPropagation
  再弹选择层。
- 失败模式是安全方向：上游改名 → 监听不匹配 → 什么都没拦，shell 原生新建会话照旧；
  不会出现「按钮点不动」。面板页根节点带 data-sm-panel，弹层带 .sm-ns-backdrop，
  两者都排除在拦截之外，避免自我触发。
- 工作区路径不再依赖 slot 注入的 useWorkspaces（overlay 槽没有它），改由
  resolveCwd(ctx) 读 workspaces.list.getSnapshot().items（vscode-mode 同款读取）。

### 9.4 顺手修的

- panel.ts createMemory 把 sourceSessionId 写成字面量 "panel"，面板会据此
  显示「定位会话」按钮并跳一个不存在的会话；改为空串（按钮自然不出现）。

### 9.5 生效方式（重要）

dsh.client 是**宿主启动时**读的，运行中改清单不会重建 boot 图（实测：改完
/plugins/dsh-supermemory/client.js 仍 404）。必须**重启 DSH Desktop**
（或在插件管理页对 dsh-supermemory 禁用→启用，若该操作会重扫清单），然后刷新 GUI 页面。
验证顺序：左侧出现「超级记忆」入口 → 点开是面板页（默认中枢会话）→
点「新建会话」出现 中枢会话/话题集会话 选择层。

## 10. 硬机制：过程内再召回 + 组合工具自动固化（需求 A/B，2026-11-18，已提交 ee58034）

宿主事件面结论（源码级，`@deepseek-ai/dsh-agent` / `@deepseek-ai/dsh-tools` 0.2.2-rc.3）：

- `agent/pre-step` 是**每一步**的 waterfall；`enter` 决策的 `messages` 是插件唯一可写、会落日志的
  模型可见通道。工具续跑步不 claim 任何 user 消息——旧守卫「只有含 user 批次才注入」因此每个请求
  只注入一次。
- `tools/pre-execute` 的 `PreToolDecision` 只有 allow/deny/cancel/ask，**没有 context 字段**
  （旧 `attachCompositeHint` 往这里塞 additionalContexts 是死代码，已删）；`tools/post-execute`
  接受 additionalContexts 给下一请求；`tools/result` 是隔离 observer。
- 结论：过程内注入 = 每步 pre-step；即时提示/近失 = post-execute。

实现：

- `src/inrequest.ts`：纯逻辑 + tracker（触发：工具调用数 ≥ everySteps，或高信号=报错 / 新路径且
  记忆关键词重合上升；dedupe、卡片/字符上限、查询拼装、独立卡片标题）。
- `src/prestep.ts`：每步注入口（首卡保持原样，过程内卡带「· 过程内补充」标题 + 组合工具目录）。
- `src/activity.ts`：post-execute 观察根调用、记录近失信号（`ws/…/nearmiss/<tool>`）、同请求内
  同窗口重复 ≥ 阈值立即自动固化、可附加一条组合工具提示。
- `src/toolize.ts`：滑动窗口（2–4 步）计数、阈值自动固化（cooldown / maxActive / minSteps /
  minDistinctTools / 重复与未注册拒绝）、启动扫描、零使用回收（默认关）、结构化目录。
- `src/maintenance.ts`：每回合改为滑动窗口 + 短整串计数，跨阈值自动固化（失败留 pending 走人工路径）。
- Config：`recall.repeat.*`、`maintenance.autoToolize / toolizeCooldownMs / toolizeMax /
  toolizeMinSteps / toolizeMinDistinctTools / nearMissHint / recycleIdleToolDays`（中文 description）。

实测（真实 GUI 会话 `branch-mwk8lbxu-5vyivl`，turn 2 内）：出现多条 `form: recall` 的
「过程内补充」卡片；一条 `form: notice` 组合工具提示；目录卡列出已注册组合工具；
「memory_scan → memory_topicsets」在同一请求内重复 3 轮后被**自动固化**并出现在工具表
（`sm_composite_memory_scan_memory_topic`）。

已知限制：① 全同工具的复合（run_code×4）会让前缀匹配对任意 run_code 调用都命中，提示噪声，
建议后续在 catalog/hint 侧要求 ≥2 种不同工具；② 自动固化描述里的「N 次」恒为 1
（`signalOf` 用 count=1），纯文案问题。

## 11. 会话命名（需求 C，2026-11-18）

宿主能力结论：

- 有写入 API：`ctx.sessionTitle.rename(session, title)`（`@deepseek-ai/dsh-session-title`）→ 追加
  log-only `session/title`（`source:{kind:'user'}`，并 pin 住标题，自动生成不再覆盖）；
  `get(session)` 读回。API 网关另有 `SessionService.rename` Remote（仅客户端显式 rename）。
- Session header **没有** title 字段（header 是创建期不可变）；GUI 会话列表读的是 `title` projection
  （`~/.dsh/storages/session_projcache/sessions/<id>.json` 的 `record.rows.title.val`），
  插件创建的分支此前恒为 `null` → 「未命名」。
- 降级：无 sessionTitle 服务时按 rename 的精确事件形状直接 `session.append('session/title', …)`；
  都不可用则仅插件层命名（成员/面板），GUI 仍显示未命名——如实报告，不伪造。

实现：

- `src/title.ts`：`sessionTitleFor`（去 markdown/方括号 → 首行 → 任务 16 字截断 →
  `<话题> · <任务>` → 40 字上限 → 同集重名 `（2）`）；`ensureMemberTitle`（首次命名并持久化，
  复用保持首次命名）；`applySessionTitle`（host rename 优先 → append 回退 → already/none）。
- 接入：`dispatch.ts`（新分支 / resume / continue / fork 统一命名）、`panel.ts`（话题集会话 +
  面板回复新建分支）、`reconcile.ts`（重启恢复 resume 时补命名）。
- `services.ts`：按实际能力扩充 `sessions.append/seq` 与**可选** `sessionTitle` 声明
  （注释标明宿主内部结构、compile-time only、不 shadow 宿主）。

实测（真实 GUI，话题集「命名验证」派发两次）：

- member title：`命名验证 · 只回复 OK。` / `命名验证 · 只回复 OK。（2）`
- 分支日志 `session/title`：`{"title":"命名验证 · 只回复 OK。","messageSeqs":[],"source":{"kind":"user"}}`
- 投影缓存 `title.val`：`命名验证 · 只回复 OK。`（GUI 侧栏读此值，原先为 null）
- 重载证据：`memory_ui` 端口 61327 → 禁用后工具 `unknown tool "memory_ui"` → 启用后端口 61390。

闸门：`npx tsc --noEmit` 0 错；`pnpm smoke` = 5 + 16 + 26 + SIM SMOKE OK；`pnpm build` 成功；
profile patch 原子改后已还原（无 supermemory 条目）。

## 12. 中断兜底（需求 D）+ 端到端实测（2026-11-17 第五轮）

事故背景：分支会话执行「禁用插件」重载的第 1 步时被自身 fiber 卸载连带杀死，turn 没有
turn/end → observe 永不 settle → dispatch 永久 dispatched、relays=0，hub 只看到“已停止”。

机制（commit `918b642`）：

- `schema.ts`：dispatch 状态增加 `interrupted`；新增 `lastActivityAt` 心跳字段。
- `observe.ts`：
  - 心跳：分支任何 `session/event`（30s 节流）刷新在途 dispatch 的 `lastActivityAt`，
    所以“沉默”是可证明的（不是 updatedAt 陈旧误判）。
  - 失败终态 relay 附「已完成部分」摘要（aborted 前的 assistant 文本）。
  - `settleInterruptedDispatches(deps,{timeoutMs,now?,reason?,terminalOnly?})`：
    终态但从未送达 → 补发；open 且心跳超时 → 标 `interrupted` 并只 relay 一次
    （幂等键 `dlv-<dispatchId>`，已有 outbox 行即跳过）；分组只走组汇总。
- `index.ts`：`observe.interruptAfterMs`（默认 900000）；5 分钟巡检调用；插件
  dispose 时 `timeoutMs:0` 立即结算在途派发并 relay；启动对账后 `terminalOnly` 补发历史中断。

E2E 实测（2026-11-17 14:0x，单次对照实验）：

1. 派发长任务 `dsp-mwkajesy-ku55f4`（分支`branch-mwkajetk-c5miky` 跑 `sleep 180`，turn 打开）。
2. 在 GUI 对 dsh-supermemory 执行禁用→启用（正是上次事故动作）。
3. 结果：分支 turn 以 `aborted` 结束 → observe **1 秒内**结算：dispatch `failed` /
   `turnEndReason=aborted`，outbox `relayed` → `confirmed`，回执原文
   “结果：分支未成功完成（分支终态 aborted）。以上为失败事实，未伪装成答案。”
   无「已完成部分」段——该分支只跑了一次 sleep，没有 assistant 文本可摘要。
4. 台账：`OPEN=0`（无滞留）；重载后 `memory_recall`/`memory_dispatch` 均为 function。

同时复验命名（重载后新代码）：派发 `dsp-mwkai4hb-syz2bt` → `branch-mwkai4hy-fly4iw`，
投影 `title.val = "1、现在提出问题，它依旧 · 命名验证：直接回复一行文字「"`，成员 title 同值，
派发 `delivered/completed` 且回执 `命名分支确认` 已 confirmed。

**未实测到的两条路径**（如实记录）：

- 15 分钟超时巡检（分支活着但彻底静默）——需真实等待，仅单测 D1 覆盖。
- dispose 文案路径（`插件重载/卸载导致分支中断`）——本次 turn/end 先到，走了 abort 路径
  （信息更全，属更好结果），仅单测 D3 覆盖。

SOP（写死）：**禁用/重载插件只能在 hub 会话或 GUI 执行，分支会话内绝对禁止**；重载前若有
在途派发，dispose 兜底会补回执，但最好让分支自然结束再重载。

闸门：`npx tsc --noEmit` 0 错；`pnpm smoke` = core 5 + mechanism 19（含 C1–C4/D1–D3）+
webui 26 + client-sim OK；`npx tsdown` 构建成功（lib/supermemory.js 208.93 kB）。





## 13. 面板 404 / 话题集列表为空 / 中枢与分支无区分（2026-11-18 第六轮）

用户报三个 GUI 现象：① 超级记忆面板显示但报「加载失败: client api:
supermemoryPanel/listTools failed: transport failure for
/api/supermemoryPanel/listTools: HTTP 404」；② 新建会话→话题集会话→选择话题集时显示
「当前工作区还没有话题集。」（实际有 10 个话题集）；③ 中枢会话与分支会话在 GUI 侧边栏
没有任何区分。

### 13.1 根因：①② 同一个——typert 描述符从未注册成功

**结论（真实宿主源码 + 进程内 cordis 实验双重证实）**：`src/panel.ts` 的 `attachPanel()` 用
`(ctx as ...).typert?.register({...})` 注册 Remote 描述符。cordis 4 的 ctx 是代理：
属性访问 `ctx.typert` 要求插件 inject 声明该服务，否则 getter 抛错
（`ReflectService.handler.get` → "cannot get property 'typert' without inject"，
见 `@deepseek-ai/cordis` lib/index.js）。本插件 `src/index.ts` 的 inject 没有 'typert'，
于是每次注册都抛错，被 `attachPanel` 的 `try { } catch {}` 静默吞掉 → typert local
registry 里从来没有 `supermemoryPanel/*` 描述符 → 宿主 API Gateway 不认领
POST /api/supermemoryPanel/* 路由 → 浏览器调用 404 → 面板所有远程调用失败（①）；
新会话选择层的 `api.loadTopicSets()` 失败后回落 `setTopicSets([])`，
显示「当前工作区还没有话题集。」（②）。

**源码级证据**（app.asar 内 `@deepseek-ai/dsh-api-gateway/src/index.ts`）：

- `TypertGatewayService.claimsEndpoint(endpoint)`：先查
  `this.ctx.typert.local.get(endpoint)` / `hasSeen(endpoint)`，再查 `collectSrcClaims()`
  （后者只认带 `@Remote` 装饰器的方法标记，普通类没有）→ 描述符没注册就 404。
- `validateBinding()` / `readBinding()`：调用前要求服务实例暴露
  `typertRemote` 绑定，且 `binding.service === originalOf(receiver)`、
  `binding.serviceKey === 服务键`、`typeof binding.namespace === 'string'`，
  否则抛 `gateway/binding-invalid`。即
  `@deepseek-ai/dsh-typert-protocol` 的 `bindTypertRemote(this,'supermemoryPanel')`
  产物形状 `{ service, serviceKey, namespace }`。
- `dsh-typert-loader/src/index.ts` 明确写着："Manual `ctx.typert.register()`
  remains available for contributions that do not use a `./typert` artifact
  (hand-written wire schemas...)" —— 手写描述符的插件走手动 register 是官方路径。
- `dsh-typert-registry/src/service.ts` 的 `validateInvocation()`：id 非空、service 为
  segment（无 '#'）、namespace/method 匹配 `/^[A-Za-z0-9_$.-]+$/`、strict codec 必须有
  typeSymbol + create()。

**进程内实验**：插件子 fiber 里 `ctx.provide('supermemoryPanel', service)` 对根 ctx
可见（Gateway 用根 `ctx.get` 能解析到）；`ctx.get('typert')` 不受 inject 限制
（cordis reflect.d.ts 注释 "Read a service from the store without the inject
requirement"）。

### 13.2 修法

- `src/panel.ts` `attachPanel()`：`ctx.get('typert')?.register(...)` 取代
  `ctx.typert?.register(...)`；typert 缺失或 register 抛错都 `console.warn`（不再静默）；
  在 `ctx.provide` 前给实例挂非枚举 `typertRemote` 冻结绑定。
- 新增 `sessionBadge(sessionId)` + 描述符 `dsh-supermemory#supermemoryPanel/sessionBadge`
  （问题③的数据面）。
- `src/client/{remote,index,panel-page,locales}.ts` + 新文件 `src/client/session-badge.tsx`：
  客户端半边补 `sessionBadge` 调用、`sidebar.session.row.leading` 槽的第 4 处注册
  （id `supermemory-branch`，order 30，与宿主 dsh-client-ui-schedule 的 clock mark
  同槽同手法）与「分支」徽标组件；`resolveCwd()` 改为优先取主视图会话自己的
  `cwd`/`header.cwd`（与 panel-page.tsx 同源），再回落 `workspaces[0].path`。
- 徽标门控是上游行为（`dsh-client-ui-workspace` 的 Rows 组件）：
  `!row.archived && !row.blank && (showStatus ? 状态点 : renderSlot('sidebar.session.row.leading',
  { sessionId }))` —— 忙碌/待审批的会话行仍显示状态点，不显示徽标。

### 13.3 回归闸门

- `scripts/mechanism-smoke.mjs` 新增 E1–E3（脚本自行 re-exec 加
  `--experimental-transform-types`，因为 `src/panel.ts` 用了 TS 参数属性，
  strip-only 模式不支持）：假 typert registry + 假 store 直接跑真实 `attachPanel()`，
  断言 register 只调一次、`typertRemote.serviceKey/service` 正确且非枚举、
  每条描述符都过 `validateInvocation` 规则、host 侧 invocations 与 client 侧
  `PANEL_REMOTE.descriptors` 的 id 集合完全一致（合同 parity）、
  `sessionBadge` 的分支/归档/未知判定、以及 typert 缺失/注册抛错都只 warn 不静默。
- `scripts/client-sim-smoke.mjs` 的期望注册表加第 4 条
  `sidebar.session.row.leading:supermemory-branch`。

### 13.4 生效方式（重要）

宿主侧改动（`lib/supermemory.js`）必须插件重载才生效；客户端改动
（`lib/client.js`）在宿主重启后刷新页面即生效（boot 图宿主启动时构建）。
**重载只能在 hub 会话或 GUI 执行：在分支会话内禁用→启用会杀死分支 agent 自己**
（fiber 销毁 → 回执永不送达，见 §12 事故）。

闸门：`pnpm typecheck` 0 错；`pnpm smoke` = core 5 + mechanism 22 + webui 26 +
client-sim OK；`pnpm build` 成功；`lib/supermemory.js` 含 `ctx.get("typert")`/
`typertRemote`/`sessionBadge`，`lib/client.js` 含 `sessionBadge` 与
`sidebar.session.row.leading`。

## 14. 主题对齐 DSH + 中枢页签快速启动 + 组合工具启用/删除（2026-11-18 第七轮）

应用户 3 项 GUI 需求。宿主侧改 src/{panel,composite,model}.ts，客户端改
src/client/{panel-page,new-session,session-badge,remote,index,shell.d.ts,locales}.ts，
管理台改 src/web/style.css + src/webui.ts。

### 14.1 需求①：主题颜色与 DSH 一致（根因：变量名根本不存在）

- **根因**：插件全部 CSS 用 `var(--dsh-color-primary,#3d6fd8)` 这类变量，而 DSH 设计平台
  （`@deepseek-ai/dsh-client-ui-theme` 的 `src/styles/design-platform.css`，app.asar 内
  可读）定义的语义变量是 `--dsw-alias-*` / `--dsw-static-*`，**没有任何 `--dsh-color-*`**。
  即插件一直在渲染自己的硬编码回退色，明暗主题都不跟随（DSH 默认偏好还是 system）。
- **修法（面板/新会话层/徽标，src/client/*.tsx）**：改绑真实词汇表，回退值取 DSH 暗色值：
  - 文本 `--dsw-alias-label-primary`、次要 `--dsw-alias-label-secondary`
  - 背景 `--dsw-alias-bg-base`（#151517）、卡片 `--dsw-alias-bg-layer-1`（#232324）、
    输入/次级面 `--dsw-specific-input-major` / `--dsw-alias-bg-layer-2`（#2c2c2e）
  - 边框 `--dsw-alias-border-l2`（rgba(255,255,255,.12)）、悬停强调 `--dsw-alias-link`（#7aaaff）
  - 主按钮按 DSH 语义对：`--dsw-alias-button-primary-fill` +
    `--dsw-alias-label-primary-foreground`（暗色=白底黑字，与宿主主按钮一致）
  - 错误 `--dsw-alias-state-error-primary`（#f25a5a）、成功 `--dsw-alias-state-success-primary`（#22c55e）
- **管理台（src/web/style.css）**：独立文档（侧边栏 browser tab 是沙箱 iframe，拿不到父文档
  变量），改为自带 DSH 双调色板：`:root` 明色 + `@media (prefers-color-scheme: dark)` 暗色，
  变量名与 `--dsw-alias-*` 对齐（值逐项取自 design-platform.css 的 body 明/暗两块），
  `color-scheme` 同步声明；硬编码的暗色专用值（banner/徽标边框/nav-foot）改为
  currentColor 的 color-mix 派生，明暗自适应。
  **已知限制**：宿主显式 light/dark 偏好无法读入该独立文档（主题 preference 是主题插件
  volatile config，无跨插件读取面），故跟随系统 scheme——与宿主默认偏好 system 一致。
- **实测（ego-browser + CDP setEmulatedMedia，两套 scheme 逐项 getComputedStyle）**：
  面板与徽标在明/暗下全部命中 DSH 设计值（暗：底 #151517、文 #f9fafb、卡 #232324、
  输入 #2c2c2e、主按钮 #f9fafb/#0f1115、危险 #f25a5a、链接 #7aaaff；明：底 #fff、
  文 #0f1115、主按钮 #0f1115/#fff、危险 #ec1313、链接 #4176e6）。

### 14.2 需求②：中枢会话页签 = 快速新建会话（参考新建会话页面）

- **面板（src/client/panel-page.tsx）**：中枢页签顶部新增「快速新建会话」卡片——
  工作区 / Agent 模式 / 模型 / 权限 四个下拉 + 话题集多选（保留原有选择话题集能力，
  含当场新建并自动加入选择）+ 开始按钮。不选话题集→创建普通中枢会话；选中→创建绑定
  这些话题集的话题集会话。创建后自动打开并刷新面板。
  - 工作区下拉走框架标准 hook `useWorkspaces`（state.items），默认指向面板当前工作区；
    切换工作区时，卡片内话题集列表按**所选工作区**重新加载（api.loadTopicSets），
    失效选择自动剔除——不再把别的工作区的话题集建进来。
  - Agent 模式/模型/权限三个目录由宿主只读枚举（见下），下拉均带「跟随默认」项。
- **宿主（src/panel.ts）**：新增 3 个只读目录 + 1 个创建入口，全部走 ctx.get（不新增 inject）：
  - `listAgentPresets()` → `ctx.get('agentPresets').list()`（id/name/description/isDefault）；
  - `listModelCatalog()` → `enumerateModels(ctx)`（`ctx.get('llm').listProviders/listModels`）；
  - `listPermissions()` → `ctx.get('permissionPresets').catalog()`（options/defaultPreset）；
  - `createHubSession(cwd, options)` → `ctx.agents.create({ sessionId, meta:{cwd, agentPreset}, agentOptions:{provider, model, reasoningEffort} })` + 命名 + attachBranchToWorkspace；
  - `createTopicSetSession(cwd, ids, options?)` 扩展同款 options（旧调用不传即旧行为）；
  - 权限预设落地：创建后 `permissionPresets.set(agent.session, preset)`（该服务拥有
    permission/preset 与 knob 事件；agent/created 时宿主已 pin 默认值，显式选择随后覆盖）。
- **顺手修的真 bug（src/model.ts）**：`enumerateModels` 读的是 `ctx.llm` **属性**——cordis
  代理对未 inject 的服务属性访问直接抛 "cannot get property without inject"，`'llm'` 不在
  src/index.ts 的 inject 列表里，于是每次枚举都抛错、被 askDefaultModel 的 try/catch 吞成
  空目录（/memory model 一直走自由输入回退）。改为 `ctx.get('llm')`（无 inject 要求）。
- **合同**：新增 5 个描述符（createHubSession / listAgentPresets / listModelCatalog /
  listPermissions / deleteTool）+ createTopicSetSession 增加 options 参数；
  src/client/remote.ts 同步同 id 集合（mechanism-smoke E1 的 parity 断言把关）。
  shell.d.ts 的 uiWorkspace.startSession 补上可选 workspaceId（与
  dsh-client-ui-workspace 的 navigation 契约一致）。

### 14.3 需求③：组合工具停用后可启用 + 可删除

- **启用**：面板工具页对 status != active 的行显示「启用」主按钮 →
  `editTool(id, { status: 'active' })`（editCompositeTool 的非 retired 分支会反注册旧句柄、
  重新注册并置 active——停用态重新上线）。
- **删除**：新增 `deleteTool(id)`（宿主 `deleteCompositeTool`）：反注册在线工具（若在册）→
  删 tool_memory 行 → **连带删除创建它的 sequence 信号行**（删除不是静默停用：同一流程
  要再跨阈值才可能重新固化）。破坏的 JSON 定义同样可删。面板用两段式内联确认
  （删除→确认删除/取消），不弹原生对话框。
- 管理台（src/web/app.js）的工具表本就是只读展示，本次不改。

### 14.4 回归闸门与实测

- `scripts/mechanism-smoke.mjs` 新增 F1–F4：目录映射与选项透传（含 agentPreset 进 meta、
  model 进 agentOptions、permission 落到 session）、三个目录服务缺失时的降级、
  话题集会话选项透传 + 成员登记 + 空选择拒绝、删除（行+信号+损坏定义+未知 id）。
- 闸门：`pnpm typecheck` 0 错；`pnpm smoke` = core 5 + mechanism 26（+4）+ webui 26 +
  client-sim OK；`pnpm build` 成功（lib/supermemory.js 219.82 kB、lib/client.js 60.48 kB）。
- 主题契约闸门（`scripts/client-sim-smoke.mjs`）：构建产物与管理台 CSS 不得出现
  `--dsh-color-*`（宿主不存在的变量名），必须骑行 11 个 `--dsw-alias-*` 主题变量，且管理台
  必须带 `prefers-color-scheme: dark` 明暗切换——防回归到硬编码回退色。
- 产物标记核验：宿主包含 createHubSession/listAgentPresets/listModelCatalog/
  listPermissions/deleteTool/permissionPresets/agentPresets；客户端包含快速启动键与
  deleteTool，且 `--dsh-color` 归零、`--dsw-alias` 31 处。
- **生效方式（重要）**：插件已按 link bundle 装在 desktop profile
  （~/.dsh/profiles/desktop/package.json 依赖 link:F:/10-SuperMemory）。宿主侧改动需
  **插件重载**（插件页禁用→启用，或重启 DSH Desktop）；客户端改动需**重启后刷新页面**。
  重载只能在 hub 会话或 GUI 执行（§12 事故教训）。
## 15. 面板「strict definition was withdrawn」故障：typert 注册自愈（2026-11-18 第八轮）

### 15.1 现象与根因

- 现象：超级记忆页签加载失败：
  `typert gateway: supermemoryPanel/hubState: its strict definition was withdrawn and SRC fallback is forbidden`；
  记忆工具/派发等其它功能正常。
- 宿主契约（app.asar 内 `@deepseek-ai/dsh-api-gateway/src/index.ts` 的 `resolveDescriptor`）：
  - `ctx.typert.local.get(endpoint)` 命中 → 正常派发；
  - 未命中但 `local.hasSeen(endpoint)` 为真 → 抛 `gateway/definition-unavailable`，**禁止 SRC 回退**；
  - 只有"从未见过"的 endpoint 才尝试 SRC（需 `@Remote` 标记，手工描述符没有）。
- `@deepseek-ai/dsh-typert-registry`：`register()` 是整批事务（package face / endpoint / invocation id
  任一重复即整批拒绝）；撤销只由注册时 `ctx.effect` 的 disposer 触发；`hasSeen` 是 registry 生命周期内的
  历史集合，定义撤销后永久为真。
- 触发链（本次实测：宿主进程 23:13:13 启动，40 秒内面板即失败）：
  1. 插件启动时注册成功（endpoint 进入 hasSeen）；
  2. 启动/重载窗口内组合重建插件 fiber：新实例先 apply 并 `register()`，旧 fiber 仍在（teardown 异步），
     整批被 duplicate 拒绝 → 旧代码只 warn；
  3. 旧 fiber 随后撤销定义 → `get` 为空、`hasSeen` 仍真；
  4. 新实例不会再次注册 → 该 endpoint 在本进程内永久不可用，直到重启 DSH。
  旧 `attachPanel` 注释已预见"duplicate package-face lands here"，但只警告、从不重试。

### 15.2 修法

- `src/panel.ts`：`attachPanel` 只做服务挂载（`ctx.provide` + `typertRemote`），注册拆到
  `attachPanelRegistration(ctx)`：
  - 每个 tick 用 `typert.local.get()` 校验全部端点（true/false/undefined 三态）；
  - 缺失或被撤销 → 重新 `register()`；失败按 250/750/2000/5000/15000ms 退避重试
    （重载竞态的 duplicate 属预期，只首次 warn）；
  - 成功后 1s/4s 复检，之后 30s 看门狗；定时器 `unref` + 返回 disposer 清理，不拖住进程；
  - 成功注册的 disposer 一并纳入清理，插件卸载时撤销自己的注册。
- 兼容：无 `local` 视图的 registry（测试替身/未来宿主）首次仍注册一次，之后视为不可校验的健康态，
  不会盲目重复注册。
- 存储域交接（`src/store.ts` + `src/index.ts`）：重载窗口里新 fiber 的 `storageDomain.open()` 可能撞上旧 fiber
  尚未释放的域名额（`DomainError.code === 'already-open'`），旧代码会直接降级为 `store = undefined`——
  于是面板注册整段被跳过（`attachPanel` 拿不到 store）、记忆工具也退化为空结果。新增
  `openStoreWithRetry` / `retryDomainOpen`：只对 `already-open` 按 100/250/750/2000ms 重试，
  其它失败（version-mismatch/malformed-medium/backend 路由）立即上抛照旧降级。

### 15.3 回归闸门

- `scripts/mechanism-smoke.mjs` 新增 E4：模拟 duplicate face + 旧 fiber 撤销 → 断言退避后自动恢复完整合同、
  首次失败只 warn 一次、dispose 撤销注册。
- 新增 E5：`retryDomainOpen` 对 `already-open` 重试并最终返回 store；`version-mismatch` 不重试、原样上抛。
- 闸门：`npx tsc -p tsconfig.json` / `npx tsc -p tsconfig.client.json` 0 错；
  core 5 + mechanism 28 + webui 26 + client-sim OK；`pnpm build` 产物含 `PANEL_REGISTRATION_RETRY_MS` /
  `retryDomainOpen`。

### 15.3.1 顺带观察（数据面）

- 当前 `~/.dsh/storages/supermemory.json` 的 memories / topicsets / episodes / requirements / tool_memory /
  dispatches / outbox / routing 均为空表（signals / hotcache / filemap 有数据；memory_scan 写入 75 条 filemap 验证存储可写）。
- `.supermemory-export.md`（19:25 导出）仍含 8 条事实记忆 + 3 条归档梗概，可按需用 memory_remember 逐条恢复。

### 15.4 生效与验证

- 宿主侧改动需**插件重载**（插件页 禁用→启用）或重启 DSH；重载后即使再遇到同样的启动竞态，
  也会在 ~250ms 内自愈，面板刷新即可加载。
- 验证方式：重载后打开超级记忆页签，应正常显示（无 加载失败）；失败时再看宿主日志里的
  `supermemory: typert register failed ...; retrying` 是否出现。

## 16. 中枢会话页签 composer 化 + 就地触发中枢对话（2026-11-18 第九轮）

### 16.1 需求

1. 「中枢会话」页签不再是一叠全宽下拉框/复选列表，改为参考 DSH「新建会话」页面的 composer 布局：
   大标题 + 多行输入 + 主按钮，工作区 / Agent 模式 / 模型 / 权限降级为行内次要控件，话题集降级为紧凑 chips。
2. 中枢对话在「超级记忆」页面就地触发：取消「选完选项 → 跳转到新会话页」流程，创建会话后
   首条消息直接送达、回执就地展示；只有用户主动点「打开会话」才跳转。

### 16.2 宿主（src/panel.ts）

- `createHubSession(cwd, options?, firstMessage?)`、`createTopicSetSession(cwd, ids, options?, firstMessage?)`
  新增可选 `firstMessage`；`createSessionWithOptions` 现在把 `ctx.agents.create()` 的 handle 带回，
  由 `deliverFirstMessage(handle, text)` 用 `messageFactory()({content:[{type:'text',text}],
  source:{kind:'supermemory'}})` + `handle.agent.followup(message)` 直接把开场白送进新会话
  （与 dispatch.ts 唤醒分支同一套写法）。
- 发送失败不丢会话：仍返回 `status:'ok'` + 已建 id，message 写明「会话已创建，但首条消息发送失败：…」；
  空文本则跳过发送（`仅创建会话` 路径）。
- wire 契约三处同步：`PANEL_DESCRIPTORS`（新增 `firstMessage` 参数，`acceptsUndefined`）、
  `src/client/remote.ts`、`src/client/index.ts`；mechanism-smoke 的 parity 断言仍然通过。

### 16.3 客户端（src/client/panel-page.tsx）

- `hubView` 头部换成 composer：`sm-composer-title`（中枢会话）/ 说明 / `textarea`（min-height 96px，
  Ctrl/Cmd+Enter 发送）/ 主按钮「开始对话」+ 次要「仅创建会话」+ 提示行。
- 次要控件行 `sm-composer-opts`：四个 pill（`sm-opt` + 内嵌原生 select，透明背景、11px）——
  工作区 / Agent 模式 / 模型 / 权限，默认值逻辑沿用（工作区默认主视图会话 cwd）。
- 话题集 `sm-composer-sets`：每个话题集一个可切换 chip（`data-active`），末尾「＋新话题集」
  展开原有建集输入（`launchCreateSet`）。
- 提交 `startLaunch('chat'|'bare')`：**不再调用 `api.openSession`**；成功后清空输入、生成
  `sm-receipt` 回执（会话类型徽标 + 宿主回执文案 + 会话 id + 「打开会话」/「收起」按钮）并刷新中枢状态。
- 旧的「快速新建会话」卡片与中枢页签里的「新建话题集」表单移除（入口并入 composer）；`newTopicTitle` 状态随之删除。
- 新增 CSS 全部走 `--dsw-alias-*` 变量，随主题明暗自动适配。

### 16.4 locales

- 新增 `composer.title / desc / placeholder / start / createOnly / createOnly.hint / hint / newSet /
  setsEmpty / open / dismiss / receipt.hub / receipt.sets`，zh/en 两字典键集合一致。

### 16.5 回归闸门

- `pnpm typecheck`（host + client 两个 tsconfig）0 错。
- `pnpm smoke`：core 5 + mechanism 28（含 E1–E5）+ webui 26 + client-sim OK。
- `pnpm build`：host 7 chunk + client `lib/client.js`（wrap-client 64986 bytes）成功。

### 16.6 生效与验证

- 已在本机 GUI 会话执行插件「禁用 → 启用」重载；**浏览器刷新 http://127.0.0.1:49988** 后：
  中枢会话页签顶部应显示「中枢会话」大标题 + 多行输入 + 「开始对话」，下方一行紧凑 pill 控件与话题集 chips。
- 输入内容点「开始对话」→ 应停在当前页并出现回执卡（回执文案 + 会话 id + 「打开会话」），
  不再跳转到新会话页面；侧边栏会多出一个「新会话 · xxxx」。

## 17. 话题集页签 / 标题+标签+正文记录形态 / 分支会话全能力（2026-11-18 第十轮，R9–R11）

### 17.1 需求

1. 「超级记忆」页面增加**话题集页签**，并显示每个话题集里有多少会话（R11）。
2. 话题集、记忆、组合工具统一为**标题 + 标签 + 正文**，检索先命中标题/标签索引，不必扫描全部正文（R10）。
3. 派发出的**分支会话要具备中枢会话的全部能力**（文件系统与 shell），不再只有 REA/记忆类工具（R9）。

### 17.2 R9：分支能力继承（根因与修法）

- 根因（读宿主源码确认，不是猜测）：`ctx.agents.create()` 只组装 **Host 插件**（`memory_*`、session 工具等）；
  文件/shell 工具由**会话所选 agent preset** 贡献（profile 里 `include:tool-bash`/`tool-fs` 均为 enabled:false，
  中枢之所以有 bash/read/write，是因为它挂载了 preset）。分支创建时既没写 `meta.agentPreset`、
  也没在 `setup` 里 `agentPresets.mount(...)`，所以只拿到 Host 工具。
- 修法（`src/dispatch.ts`，与宿主 `dsh-api-session-controller`/`dsh-headless` 同一官方写法）：
  - `hubComposition(ctx, hubAgent)` 读取中枢的 preset（`agentPresets.presetForSession(session)`，
    退化到 `session.header.agentPreset`）、沙箱模式（`sandboxPolicy.resolve({session}).mode`）与审批策略
    （`approval.overrideOf(session) ?? approval.config.policy`）。
  - `compositionSetup(ctx, wanted, logger)`：setup 回调里 `await presets.mount(agentCtx, id)`；id 优先取
    **该会话日志里已记录的 preset**（恢复的分支保持同一组合），否则用中枢 preset。
  - create 走 `meta: { cwd, agentPreset }` + `setup`；resume 与 fork 同样传 `setup`，fork 的 meta 也写 preset。
  - 权限随派发复制：`session.append('sandbox/mode', {mode, source:'delegation'})` +
    `session.append('approval/policy', {policy, source:'delegation'})`——无人值守的分支不能卡在审批上。
  - 降级：preset mount 失败只 warn（分支仍拿到 Host 工具与 relay 通道），日志写明原因。
- 实测（重载后真实派发）：分支报告 shell ✅（`node -e "console.log(1+1)"` → `2`，`pwd` → `/f/10-SuperMemory`）、
  `read` ✅（`package.json` name = `dsh-supermemory`）。修复前同一任务只能报告缺能力。

### 17.3 R10：标题 + 标签 + 正文

- **存储**（`src/schema.ts`，域版本仍为 1）：`memories.title` 新增（`.default('')`），
  `tool_memory.title` + `tool_memory.tags` 新增（默认空）。旧记录靠 zod 默认值在读取边界补齐
  （`storage-domain` 的 `loadAll` 用解析结果进内存），因此**无需迁移脚本、无需升版本**。
- **共享规则**（新增 `src/retrieval.ts`）：`deriveTitle`（正文首句派生标题）、`normalizeTags`
  （数组/逗号串→去重标签，≤12 个）、`mergeTags`（有显式标签就**只用**显式标签；没有才回退到正文关键词——
  旧实现把 CJK bigram 混进显式标签里，正是「全都糊在一起」的来源）、`renderRecordLine`（`【标题】正文 ｜标签: a、b`）。
- **召回**（`src/recall.ts`）：标题命中 ×4、标签命中 ×3、正文 ×1（都乘查询权重），
  阈值仍是原始命中数、衰减只排序；卡片按三层渲染。
- **工具**：`memory_remember` 新增可选 `title`/`tags`；`memory_recall` 输出/渲染带 title+tags；
  `memory_topicsets` 增加 `tags` 与 `sessions`（会话数，`branches` 保留兼容）。
- **组合工具**：`CompositeSpec.title/tags`（tags=该流程出现的工具名去重），`persistComposite` 落库，
  `editCompositeTool` 支持改 title/tags（模型看到的 name 不变）。
- **宿主面板**（`src/panel.ts`）：`TopicSetView{tags,sessions,live}`、`MemoryView{title,tags}`、
  `ToolView{title,tags}`；`createMemory/updateMemory(+title,+tags)`、`updateTopicSetSummary(+tags)`、
  `editTool(patch.title/tags)`；`listMemories` 检索按标题/标签/正文加权。wire 三处同步
  （`PANEL_DESCRIPTORS`、`src/client/remote.ts`、`src/client/index.ts`）。
- **独立管理台**（`src/webui.ts` + `src/web/app.js` + `src/web/style.css`）：新建记忆有标题+标签+正文三段；
  记忆行标题加粗、标签 chips、正文折叠；话题集卡片显示「N 个会话」+按标题/标签搜索；工具表新增标题/标签列。
- **导出**（`src/export.ts`）：记忆行与话题集头都带标题/标签，`.supermemory-export.md` 保留三层。
- 向后兼容：老记录 title 为空 → 面板/管理台用正文首句兜底显示；正文仍是权威内容。

### 17.4 R11：话题集页签 + 会话数

- `src/client/panel-page.tsx`：新增 `sets` 视图与页签「话题集」（顺序：中枢会话 / 话题集 / 记忆 / 组合工具），
  搜索框按**标题或标签**过滤（索引无命中才回退正文），卡片显示标题、标签 chips、正文（3 行折叠）、
  「N 个会话」「N 个在线」徽标、模型、激活/进入按钮；详情页补标签编辑（与正文一起保存）。
- locales：`tab.sets`、`sets.search/clear/stats/empty/sessions/live/open/noBody`、
  `memory.title/tags/body/shape.hint` 等 zh/en 对称新增。
- 管理台总览新增「话题集会话」统计卡；话题集页顶部显示「显示 x / y 个话题集 · 共 z 个会话」。

### 17.5 回归闸门

- `npx tsc -p tsconfig.json` / `npx tsc -p tsconfig.client.json` 0 错。
- `node scripts/core-smoke.mjs` **6**（新增：标题命中压过正文命中、导出保留标题层）。
- `node scripts/mechanism-smoke.mjs` **31**（新增 F5/F6 分支能力继承与降级、G1 记录形态三分离）。
- `node scripts/webui-smoke.mjs` **26**（新增：title 落库/更新、state 暴露 title/tags、显式标签不被自动词污染）。
- `node scripts/client-sim-smoke.mjs` OK；`pnpm build` 宿主 8 chunk（新增 `retrieval-*.js`）+ client `lib/client.js`（wrap 74941 bytes）。
- 已用 `plugin_manager` 对 `include:supermemory` 禁用→启用重载；独立管理台用 `memory_ui` 令牌 URL 实测通过
  （话题集「3 个会话」、按标签 `验收` 过滤记忆只剩 1 条、恢复后 3 条）。

### 17.6 生效与验证

- 宿主/客户端均有改动：**刷新 http://127.0.0.1:49988**，打开「超级记忆」→ 应看到「话题集」页签，
  每个话题集卡片显示会话数；记忆/组合工具显示标题 + 标签 + 正文。
- 派发到分支后，分支首条自检应能运行 shell 与读文件（R9）。
- 数据面：旧记录 title 为空属正常（显示时用正文首句兜底），编辑保存后即写入新字段。

## 18. 中枢侧边栏 / 自动三层 / 分支能力脚本 / 徽标持久化 / 前端改版（第 18 轮，R18）

### 18.1 需求

1. 「超级记忆」页面内部左侧栏记录/切换**中枢会话**（当前会话高亮、在线绿点、点击打开、＋新建中枢会话；窄窗折叠为顶部横条）。
2. 创建话题集/记忆/组合工具时由大模型主动填**标题 + 标签 + 正文**，不留空白给用户；面板新建后在原处显示自动生成的标题与标签。
3. 修 bug：分支会话的「分支」标签在 DSH 里**不持久、有时直接消失**（刷新页面才恢复）。
4. 分支会话能力由中枢**派发前设定**（read / read-write / full / minimal），并**固化进派发脚本**（首条消息写明能力边界），而不是靠模型自觉。
5. 中枢只派发 + 汇总，不执行实际操作——用户选择**软约定**（systemPrompt 注入，不摘除中枢工具）。
6. 前端美化：面板两栏 + 统一 8px 栅格/10px 圆角/hover/tab 下划线/空状态插画/按钮分层；独立管理台固定导航 + 卡片列表 + 移动端折叠 + 明暗双主题。

### 18.2 需求①：中枢会话侧栏

- **新增 `src/hub-sessions.ts`**（复用给面板与管理台）：`HubSessionView { sessionId,title,live,updatedAt,createdAt,origin:'hub' }`，
  `listHubSessions(ctx, store, cwd, limit=50)`。
  - 过滤：`header.cwd` 经 `workspaceKeyOf` 与当前工作区一致、`!header.parentSession`、`header.origin !== 'subagent'`、
    **不属于任何话题集 member**（`store.topicsets` 全量成员集合，**含归档话题集**——归档并不释放成员，
    所以归档话题集里的分支不会被误判成中枢）。
  - 标题：`readTitleSnapshots(ids)` **一次批量读**；拿不到 → `未命名会话 ` + id 尾 4 位。
  - 排序/上限：`updatedAt` 降序（标题事件时间优先，否则 createdAt），最多 50 条。
  - 降级：`sessionQuery` 缺失 → `ctx.sessions.list()`（标题只能用兜底名）；再缺 → `[]`。
  - **签名核对（重要）**：运行时的 `sessionQuery.listSessions` 是 `(signal?: AbortSignal)`（从 `app.asar` 的
    `dsh-session-query/src/corpus.ts` 源码确认：首行 `signal?.throwIfAborted()`）。传 `false` 会命中 `false.throwIfAborted`
    抛 TypeError，因此实现改为**无参调用**（等价于列全量语料）。
- **宿主 `SupermemoryPanelService.listHubSessions(cwd)`**（`src/panel.ts`）调用上面的函数；wire 三处同步：
  `PANEL_DESCRIPTORS`（`typeSymbol: dsh-supermemory#HubSessionRows` + `cwd` 参数）、`src/client/remote.ts`、`src/client/index.ts`。
- **客户端 `src/client/panel-page.tsx`**：整页改成 `.sm-shell` 两栏 —— `.sm-side`（左栏）+ `.sm-main`（右主体）。
  - 左栏「中枢会话」标题 + 计数 + 列表：每行标题、（live）`sm-dot` 绿点、（当前会话）`data-current` 高亮；
    点击行 `api.openSession(sessionId)`（`uiWorkspace` 经 `index.ts` 注入的 `PanelApi.openSession`）。
  - 左栏底部「＋ 新中枢会话」→ 切到 hub 视图并清空回执。
  - `refreshHub()` 并行执行 `loadHub` 与 `listHubSessions`（创建/刷新后左栏立即出现新会话）。
  - 纯 CSS 折叠：`@media (max-width:760px)` 下 `.sm-side` 变横向条、列表横向滚动。

### 18.3 需求②：自动三层（标题 + 标签 + 正文）

- **话题集**：`panel.createTopicSet(cwd, title, tags?, summary?)`；`tags` 缺省 = `tagsOfBody(title + summary)` 派生，
  `summary` 落库（≤500）。`memory_new_topicset` 新增可选 `tags` / `summary`，描述明确「必须同时给出 title + tags + summary，
  不要省略」；返回体与 render 都带 tags。
- **话题集会话**：`createTopicSetSession` 的首条消息由新的纯函数 `buildTopicSetOpening(store, ids, text)` 生成，
  以 `[supermemory-topic-set] 话题集：… ｜标签: …` + `话题集梗概：…` + `用户开场：…` 开头（导出该函数供 smoke 断言）。
- **记忆**：`memory_remember` 描述改为「必须同时给出 title + tags + 正文，不要省略」，参数说明同步；
  宿主 `createMemory` 的 `deriveTitle` / `mergeTags(normalizeTags, tagsOfBody)` 兜底保持（R10 已有）。
- **面板新建记忆**：正文 `onBlur` 时若标题或标签为空，调用新远程方法 `suggestMemoryShape(text)`
  （宿主复用 `retrieval.ts`：`deriveTitle` + `mergeTags([], tagsOfBody)`）自动补全并显示「已按正文自动补全…」；
  用户已填的字段不覆盖。
- **面板新建话题集**：创建后回读 rows，把宿主动作实际写入的 `title + tags` 显示在 composer 下方（`sm-set-created`），
  不再停在空白输入框。
- **组合工具**：核对 `persistComposite`（R10 已实现）——`title: spec.title ?? deriveTitle(description,name)`、
  `tags: normalizeTags(spec.tags ?? spec.name)`，创建即三层齐全，无需改动。

### 18.4 需求③：分支徽标不持久（根因 + 修法）

- **根因**（`src/client/session-badge.tsx`）：`badgeCache` 是模块级 `Map`，**任何成功结果都永久缓存**。
  会话先被读成 `{kind:'hub'}`（派发/建成员在几秒后才发生），之后成员加入话题集，徽标读取仍命中这个永久 `hub` 缓存 →
  侧边栏永远不出现「分支」，只有整页刷新（模块重建）才恢复。
- **修法**：缓存条目改为 `{badge, at}`：
  - `branch` 成功结果**永久缓存**（成员关系已经是事实，只有归档会改变，重载/重扫本来就会重读）；
  - `hub` 是**否定观测**，加 **8 秒 TTL**，过期即重新读取；
  - 导出 `invalidateBadge(sessionId?)`：清缓存 + 通知已挂载行重读（模块级 listeners）；
  - 面板侧在 `refreshHub()`（创建会话后）、`startLaunch` 回执后、以及每次成功变更（`run()` 里）调用
    `api.invalidateBadges()`（`src/client/index.ts` 把它接到 `invalidateBadge`）。
- **第二条持久化路径排查（结论：不是成员丢失）**：
  - `dispatch.ts` 命名走 `ensureMemberTitle()`，其 `addMember` / `updateMember` 都是 **await** 落盘；
    失败会在 dispatch 的命名 try/catch 里 warn，派发本身不丢。
  - `observe.ts` 结算只 `updateMember(..., {status:'idle'})`，**不覆盖 title/tags**（`updateMember` 是浅合并 patch）。
  - 宿主 `sessionBadge` 只认 `topicSet.status === 'active'`：话题集归档后徽标变 hub 是**预期行为**，不是成员消失。

### 18.5 需求④：分支能力由中枢设定 + 固化到脚本

- **新增 `src/capabilities.ts`**：`CapabilityProfile = 'read' | 'read-write' | 'full' | 'minimal'`、
  `resolveCapabilities(name)`（未知/省略 → 默认 `read-write`）、四档静态 deny 词表、`applyCapabilities(tools, agent, resolved, logger)`。
  - `read`：deny `write/edit/apply_patch/bash/terminal_*/job_*/memory_dispatch`；
  - `read-write`：deny `bash/apply_patch/terminal_*`；
  - `full`：无 deny（且**不调用** `restrict`）；
  - `minimal`：用 `tools.definitions(agent)` 的可见集合做差集，只留 `read`、`send_message`、`wait_agent` 与 `memory_*`
    （静态 deny 词表同时保留，作为无 registry 时的兜底）。
  - `tools.restrict()` 对未知/scope-local 工具名会**直接抛错**，所以静止 deny 列表先与 `definitions(agent)` 求交；
    若仍被拒绝，解析错误信息里被点名的工具做**一次有界重试**（去掉被拒名字、保留其余限制）；
    重试仍失败或没有可保留项 → 只 `warn`（`failed`）。`agentCtx.tools` 缺失记 `unsupported` 且**不告警**（旧宿主/假上下文属已知降级）。
- **`src/dispatch.ts`**：`compositionSetup(ctx, wanted, logger, capabilities?)` 在 **preset mount 之后**对 `agentCtx.tools` 调
  `restrict({ deny })`。DSH 的 `restrict` 实现是 `scopeOf(this.ctx)`，**必须**在分支 agent scope（`agentCtx`）上调用，
  在全局 ctx 上调会抛「requires a scoped context」——因此能力限制只能放在 setup 回调里，这也正是本实现的位置。
- **新增 `src/script-delegation.ts`**：`buildDispatchScript({ task, capabilities, topicTitle, branchSessionId, dispatchId? })`，
  生成分支首条消息：`[supermemory-dispatch …]` 头 + 话题集 + 任务 + **「本轮能力边界：<档位>（<说明>）；越界请汇报而不是硬做」**
  + 工作分支约定。`dispatchOne` 用它替换原先内联拼的文本——**能力边界写进脚本**，不依赖模型自觉。
- **`memory_dispatch` 新增可选 `capabilities`**（enum 四档，默认 read-write），描述写明四档差别并建议：
  需要改代码/跑命令用 `full`，只审阅用 `read`，纯编辑用 `read-write`，汇总/轻量核对用 `minimal`。

### 18.6 需求⑤：中枢软约定（systemPrompt provider）

- `src/index.ts` 新增 section `supermemory:hub-role`，`order: 901`（紧跟 900 的记忆规则），`text` 是 provider：
  组装时读 `ctx.agents.currentInitiator()`，取不到则回退 `context.scope`（`ScopeKey` 就是 Agent 对象，
  `dsh-scope` 源码 `export type ScopeKey = object`），再由 `isHubSession()` 判定：
  **有 `parentSession` → 否；`origin==='subagent'` → 否；是任一话题集 member（含归档）→ 否**；否则注入中枢角色文本。
- 文本内容：只做判断 / `memory_dispatch` / relay 汇总；不直接读改文件、不跑命令、不长篇推理；派发前先设能力档位。
- **软约定**：没有摘除中枢的任何工具（用户明确选择软约定），只是 prompt 层面的分工；分支一律不注入该段
  （成员/父子判定为 false），否则分支会拒绝干活。`PROMPT_TEXT` 与 `memory_dispatch` / `memory_remember` 描述同步了同样的语气。

### 18.7 需求⑥：前端改版

- **面板（`src/client/panel-page.tsx`）**：整套 CSS 重写——
  - 8px 栅格间距（8/16）、卡片/列表 10px 圆角、hover 提亮边框 + 轻微阴影；
  - 页签改**下划线**样式（`border-bottom: 2px solid`，激活色 `--dsw-alias-link`）；
  - 去掉了满屏大 `h1` + 计数堆叠，头部改为一行紧凑：品牌 + 工作区 key + 计数 pills；
  - 空状态统一 `EmptyState`（内联 SVG 插画 + 标签 + 提示语），覆盖中枢/话题集/记忆/工具/分支列表；
  - 按钮分三层（primary / secondary=默认 / danger），`data-size="sm"` 提供小号；左栏新建按钮用小号；
  - 颜色全部走 `--dsw-alias-*`（新增用到 `--dsw-alias-border-l1`、`--dsw-alias-interactive-bg-hover`、
    `--dsw-alias-state-success-primary` 等，缺的用 `color-mix(... , transparent)` 而不是写死 rgba）。
- **独立管理台（`src/web/style.css` + `src/web/app.js`）**：
  - 左侧固定导航分组：**中枢会话 / 话题集 / 记忆 / 组合工具 / 统计**（`记忆中枢`），下面 `运维明细`
    （需求 / 派发与交付 / 归档梗概 / 文件地图 / 信号）；
  - 新增 `renderHubs`（宿主 `/state` 增加 `hubs` 字段，复用 `listHubSessions`）、`renderTools`（从 signals 拆出）；
  - 派发 / 交付箱 / 文件地图 / 会话路由的表全部改成**卡片列表**（`.card-list` / `.list-card`）；
  - `--radius` 10px、卡片 hover、760px 以下导航折成顶部横条；明暗双主题变量沿用既有 `--dsw-alias-*` 映射。

### 18.8 回归闸门（第 18 轮实测）

- `pnpm typecheck`（`tsc -p tsconfig.json` + `tsc -p tsconfig.client.json`）：**0 错**。
- `pnpm smoke`：core **6** / mechanism **37**（新增 H1–H6：四档能力、派发脚本、restrict 求交与降级、
  setup 挂载限制、中枢会话过滤/批量标题/排序上限/降级、话题集三层+形态建议+首条消息）/
  webui **27**（新增 `/state.hubs` 降级为数组、控制台五段导航/卡片/响应式标记）/ client-sim **OK**。
- `pnpm build`：宿主 **9 个文件**（`lib/supermemory.js` + 8 chunk，新增 `lib/hub-sessions-*.js`）；
  client `lib/client.js` 构建 **88.85 kB**，wrap-client 后 **87298 字符**（磁盘 UTF-8 **89065 bytes**，脚本报的是字符数）。
- 未执行 `git commit`、未回滚任何 R9/R10/R11 改动（工作区继续保持脏状态）。

### 18.9 生效方式与降级项

- **生效**：宿主与客户端都有改动 → 需要**插件重载**（中枢会话/GUI 里禁用→启用，分支内执行会自杀），随后
  **浏览器刷新**（http://127.0.0.1:62590）。不要重启 GUI 服务。
- **降级项**：
  - `ctx.tools.restrict` 在真实宿主可用（源码 `tools.restrict` + `scopeOf(ctx)` 已确认）；
    若某部署的 agent scope 没有 `tools`（旧宿主/测试替身）→ `unsupported`，分支仍能工作、**脚本里已声明能力边界**；
    若 deny 列表与真实注册表没有交集 → 不调用 `restrict`（视为已满足）；
    若 `restrict` 抛错（例如运行时的 scope-local 工具名）→ 去掉被拒名字做一次重试，仍失败才 `warn`，派发不失败。
  - `sessionQuery` 缺失 → 左栏退化为 `ctx.sessions.list()`，再缺则空列表；不会报错。
  - `currentInitiator()` 在任何 initiator 边界之外抛错/返回空 → 回退 `context.scope`；两条都拿不到 → 不注入中枢段。
  - 本分支**未**做插件重载后的真实 GUI 目视验证（分支内禁用→启用会自杀）；由中枢在重载后确认两栏渲染、
    左栏中枢会话列表、徽标恢复与新话题集回执。

---

## 20. 分支问题上交 + 中枢统一提问（第 20 轮，R20）

### 20.1 需求（用户原话要点）

1. 分支会话完成实质工作并汇报；遇到分歧按「最合理解释」直接执行，不停下来等用户确认。
2. 分支可以提问，但问题必须先结构化上交中枢；由中枢汇总**所有**分支的问题后，用一次 `ask_user_question` 统一向用户提问。
   分支不得各自直接向用户抛问题、也不得因提问而卡住不干活。
3. 能力边界（read/read-write/full/minimal）、并行组单次汇总、relay 回送机制保持不变。

### 20.2 数据层：新增 `questions` 表（向后兼容）

- `src/schema.ts`：新增 `questions` 表（独立表，不改 dispatch 记录结构，遵守「不改历史记录形状」的约定）：
  `dispatchId/groupId/topicSetId/branchSessionId/hubSessionId/branchTask/title/question/options[]/severity/blocking/
  progress/defaultPlan/status(open|resolved)/answer?/createdAt/updatedAt`；
  除身份字段外**全部 zod 默认值补齐**（旧 medium 无该表 = 空表，读时按 `KvTable` 语义建空映射）。
- `src/store.ts`：domain 声明 + `Store.questions` 访问器（`supermemory` domain 仍为 version 1；
  storage-domain 的 open 以 spec 声明建表，新增表在旧数据上按空表打开）。
- `src/questions.ts`（新增）：唯一读写入口——
  - `dispatchOfBranch`（优先未终态、其次最新派发；无派发 = 不是分支）；
  - `raiseQuestion` / `openQuestionsOfDispatch` / `openQuestionsOfGroup` / `openQuestionsOfBranch`；
  - `questionsForHub(status)` / `openQuestionsForHub`（按工作区话题集 + 本中枢兜底，**能看到仍在工作的分支**的问题）；
  - `renderQuestionsBlock`（relay 用，标注阻塞/非阻塞、进度、默认备选、下一步让中枢 `memory_questions`）；
  - `renderQuestionList`（中枢清单用，含来源分支/任务/严重度）；
  - `resolveQuestions`（只结清传入 id，可记录用户 `answer`）。

### 20.3 工具：`memory_raise_question`（分支）+ `memory_questions`（中枢）

- `src/tools.ts` 注册两个工具（`defineTool`，与现有工具同风格）：

| 工具 | 使用者 | 关键契约 |
|---|---|---|
| `memory_raise_question` | **仅分支** | 必填 `title/question`；可选 `options/severity/blocking/progress/defaultPlan`；写入该分支当前派发记录归属的 question 行并立即返回回执。`blocking` 默认 **false**（说明「不要等待用户，继续推进」）；`blocking=true` 回执要求写清进度/默认备选并结束本轮。没有派发记录（中枢误调）→ 明确报错，不落库。 |
| `memory_questions` | **仅中枢汇总** | `status=open|resolved|all` 列出；`resolve: string[]` + `answer?` 结清（只允许结清本中枢可见的问题，防跨工作区篡改）；输出含来源分支/任务/阻塞/进度/默认备选，并附「去重按主题合并→一次 ask_user_question」指令。 |

- 工具描述均写明「仅分支使用 / 问题由中枢汇总统一提问」；`memory_dispatch` 描述补充该闭环。
- capability 未新增 deny：`memory_*` 在各档位天然可用，满足「能力边界不变」。

### 20.4 分支侧提示词（写进分支真正看到的注入文本）

- `src/script-delegation.ts#buildDispatchScript`（分支首条消息的唯一来源）改写工作约定：
  - 「完成实质工作并汇报结果；遇到分歧按『最合理解释』直接执行，不要停下来等用户确认；把假设写进汇报」；
  - 「提问约定（必须遵守）」三条：只通过 `memory_raise_question` 上交中枢；不得在本分支直接向用户提问或因提问空转；
    非阻塞上交后继续推进；只有真正阻断才 `blocking=true`，并同时给 `progress` + `defaultPlan`。
- `src/dispatch.ts` 已统一走 `buildDispatchScript`（R18 起），因此**所有**新建/复用/fork 分支都读到该约定；
  并行组成员消息仍追加「组内只做本任务、全部终态后统一汇总」。
- `src/panel.ts` 面板内「用户回复 → 分支」通道同步该约定（不直接问用户，需裁决走上交）。
- `src/reconcile.ts` 重启恢复的重新派发消息追加同一句话，避免 recovery 路径丢失约定。

### 20.5 中枢侧提示词与汇总

- `src/index.ts` `HUB_ROLE_TEXT`（section `supermemory:hub-role`，order 901，只注入真中枢）新增：
  - 分支不会直接问用户，疑问经 `memory_raise_question` 上交；收到 relay 或用户新消息先 `memory_questions` 查全部未解决问题（含在跑分支）；
  - 去重、按主题合并，标注来源分支/是否阻塞/进度/默认备选，**一次** `ask_user_question`；用户答复后 `resolve` 结清并 `memory_dispatch` 派回裁决；
  - 分支已按最合理解释完成且问题非阻塞时不必提问，只在汇报里列假设。
- relay 自动携带问题（中枢无需猜）：
  - 单分支 relay（`src/observe.ts#relayText`）在成功/失败/超时中断三种终态后追加 `[supermemory-questions]` 块（空则不追加，旧文本逐字节兼容）；
  - 并行组唯一 relay（`src/group.ts#groupRelayText`）在「汇总」行后合并**全部成员**的问题块；
  - 启动对账的失败/中断回执（`src/reconcile.ts`）同样携带该分支未结清问题。
- 未做硬性禁用 `ask_user_question`：read/read-write/full 的档位契约要求保持不变，且 `full` 本就与中枢一致；
  由提示词 + 结构化通道保证「分支不各自问用户」，行为边界不变（见 20.7 风险）。

### 20.6 回归闸门（第 20 轮实测）

- `tsc -p tsconfig.json --noEmit` + `tsc -p tsconfig.client.json --noEmit`：**0 错 / 0 错**。
- `node scripts/core-smoke.mjs`：**9**；`mechanism-smoke.mjs`：**44**（新增 R20-1 派发脚本提问约定、R20-2 结构化问题全链路：
  派发归属/阻塞默认 false/非分支拒绝/中枢可见/组 relay 合并/resolve 记录答复）；`webui-smoke.mjs`：**28**；`client-sim-smoke.mjs`：**OK**。
- `pnpm build`：宿主 9 个文件（`lib/supermemory.js` + 8 chunk，合计 368.37 kB，questions 逻辑并入）；
  client `lib/client.js` 107.32 kB，`wrap-client` 后 **105183 字符**。
- 构建产物中确认含 `memory_raise_question` / `memory_questions` / `supermemory-questions`。
- 本次**未**在分支内做插件禁用→启用重载（分支内重载会终止自身会话）：由中枢在 GUI/主会话执行，
  之后用户需刷新 http://127.0.0.1:62590；管理台 URL 每次重载会变，用 `memory_ui` 取新链接。
- 同一工作树中并行存在 R19 / R19-协同 的未提交改动；本节只对 R20 负责，合并后的最终闸门（tsc 0/0、
  core 9 / mechanism 44 / webui 28 / client-sim OK、build 通过）已在本节记录的同一时间点跑绿。

### 20.7 已知遗留与风险

- 问题清单**未**在面板/管理台列表中单独展示（需求标注为可选低优先）：数据已落库，`memory_questions` 可见；
  后续可在派发卡片上追加 `questions` 计数而不动现有 UI。
- 未硬性 deny `ask_user_question`（见 20.5 理由）：若分支模型无视提示词直接问用户，仍需靠中枢提示词纠偏；
  后续若允许改档位语义，可在 read/read-write 的 deny 词表加入该工具。
- 组 relay 现在携带问题块；若中枢在用户答复后忘记 `resolve`，同一问题会在下次 relay/清单中重复出现（提示词要求结清，非自动去重）。
- 问题按「工作区话题集 + 本中枢」可见性收敛；跨工作区/无话题集的孤儿派发问题不会出现在清单（派发总会解析出话题集，属兜底）。

## 21. 中枢-分支协同三项扩展：并行组、关联分支可见、跨中枢共享（第 21 轮，R19 协同①②③）

### 21.1 需求

1. 中枢可对多/复杂需求用 `memory_dispatch` 的 `tasks[]` 并行拉起多个分支协同；核实并解除阻碍并行的限制；hub-role 提示补充指引。
2. 中枢会话能看到它拉起的关联分支（名称/状态/最后活动），面板也能查看。
3. 一个话题集允许多个中枢；这些中枢拉起的**分支归属话题集**，可跨中枢复用/共享，不按中枢各自新建、也不应重复分裂。

### 21.2 需求①：并行组真正并行、且任务不会被合并

核查结论（旧实现的三处真实阻碍）：
- 组任务被强制映射成 `new`（`mode === 'fork' ? 'fork' : 'new'`），`continue/auto` 的复用语义在组内不可用；
- 获取始终取 `ranked[0]`，相似任务会命中间一分支，第二个任务被**合并**进同一会话串行执行；
- 任一任务抛异常会中断循环，后续任务不派发，而 `groupComplete` 只统计已落账成员，汇总因此「静默丢任务」。
修法（`src/dispatch.ts`）：
- 组内为每个任务维护 `claimed` 集合，`dispatchOne` 增加 `excludeBranches`，`acquireBranch` 过滤已占用分支 →
  **每个任务独占一个分支**；`runDispatch` 的组汇总返回 `branches[]`（任务/分支/状态），工具 render 打印出来；
- 组内 `mode=continue` 统一按 `auto` 处理（否则两个并行任务会排队进同一分支），`fork/new` 保留语义；
- 每个任务独立 `try/catch`：失败任务写一条 `status:'failed'` 的派发记录（`recordGroupFailure`），
  组仍等齐所有成员后**只回送一次**汇总，失败成员单独标注；
- 新增纯函数 `branchCandidates()`（测试 seam）与 `busyBranches()`，选择规则可断言、无 DSH 宿主也能验证。
提示词：`HUB_ROLE_TEXT`（order 901）与 `memory_dispatch` 描述新增「需求多/复杂 → tasks[] 拆多个分支并行、任务自包含、
每个任务独占分支、全部终态后单次汇总、失败标注；简单问题不派发」，并写清 `mode` 四档语义。

### 21.3 需求②：中枢 ↔ 分支关联（真实可用）

关联记录**复用既有事实**：`Dispatch.hubSessionId` 早已落库、话题集成员记录分支归属，无需新增表，
避免第二种事实来源（§18.4 徽标 bug 的教训）。新增 `src/hub-branches.ts` 作为唯一读模型：
- `listHubBranches(store, hubSessionId)` / `listTopicSetBranches` / `listWorkspaceBranches` / `hubsByBranch`；
- 行 = 分支标题（成员标题优先）、最新任务、状态（`working`/`idle`/`failed`）、打开派发数、总派发数、所属话题集、
  最后活动、涉及的中枢列表与 `shared`；**状态/共享按该分支的全部派发行计算**（不只当前中枢的行），
  否则共享分支在 B 中枢看来会「空闲」、`shared` 永远 false；
- 展示三处：
  1. **上下文注入**（`src/prestep.ts`）：中枢的用户轮开始处追加 `[supermemory 关联分支]` 通知卡
     （`source.form='notice'`，不会被 observe 误认成派发输入；无分支则完全不注入，不产生每轮噪声）；
  2. **工具输出**：组派发回执的 `branches[]`；单派发回执本就有 `branchSessionId`；
  3. **面板**：左栏每个中枢行显示分支数（进行中为 `N·M`），中枢页签与面板内对话顶部新增「关联分支」卡
     （状态/话题集/共享数/相对时间/点击打开）；`listHubSessions` 行新增 `branches/workingBranches` 计数
     （`src/hub-sessions.ts`），宿主新远程方法 `listHubBranches`（`src/panel.ts` + `src/client/remote.ts` + 客户端 API）；
  4. **独立管理台**：`/state` 新增 `hubBranches`（`src/webui.ts`），「中枢会话」卡片下面直接列分支（含共享徽标）。
`isHubSession` 从 `index.ts` 迁到 `hub-branches.ts`，提示词判定与上下文卡片共用一份规则，避免漂移。

### 21.4 需求③：一个话题集多中枢、分支共享

- 一个话题集本来就可有多个中枢（root 成员/普通顶层会话都可激活同一集），本次未加限制；
- 分支选择**只按话题集作用域**，从不按 `hubSessionId` 过滤：任何中枢都可 `continue` 该集合的空闲分支（共享）；
- `auto` 只复用**空闲**分支（该分支无未结派发）；忙碌分支绝不被隐式合并 —— 显式 `continue` 才排队；
- 删除旧的「auto 命中 fork 成员就再 fork 一次」逻辑：那会把集合已拥有的分支**分裂**成新会话，
  现在 auto 直接续用空闲分支（`fork` 才 fork）；
- 面板话题集成员卡在 `fork` 行显示「与 N 个中枢共享」；管理台分支卡同样带共享徽标；`TopicSetView.branches` 新增 `hubs`。

### 21.5 DSH 模型约束与最小可行替代

- 一个 DSH 会话就是一条对话/一个 agent：两个中枢**不能同时**驱动同一分支（`followup` 会排队）。
  因此「共享」实现为**按话题集归属的顺序复用**：空闲时可被任一中枢续派，忙碌时 `auto` 新建分支、`continue` 排队；
  没有伪造多租户并发。
- 分支被恢复时沿用其日志里记录的 preset/权限事实（R9 `compositionSetup` 语义），
  所以跨中枢共享的分支保持**首次派发时的组合**，不会因换中枢而换模型/权限。
- 未新增「关联表」：`Dispatch.hubSessionId` 是已有事实；派生视图避免双写不一致。若未来需要撤销/转移归属，
  再加显式关联表并把读模型切过去即可（当前投影已集中在一个模块）。

### 21.6 回归闸门（本分支实测）

- `pnpm typecheck`：宿主 **0 错** + 客户端 **0 错**。
- `pnpm smoke`：core **9**（新增 R19-协同1 选择规则、R19-协同2/3 关联投影与中枢判定）、
  mechanism **44**（新增 R19-协同1 真实 `runDispatch` 并行组：独占分支/复用空闲/失败不中止不丢任务；
  R19-协同2/3 面板投影：列表/共享计数/工作区过滤）、webui **28**（`/state.hubBranches` 断言）、client-sim **OK**。
- `pnpm build`：宿主 9 个文件、总 368.37 kB（`lib/supermemory.js` **280.32 kB**，`hub-branches` 并入共享 chunk）；
  client `lib/client.js` **107.32 kB**，`wrap-client` 后 **105183 字符 / 107531 字节**；
  产物含 `listHubBranches`（宿主 6 处 / 客户端 4 处）与「关联分支」文案；`import('./lib/supermemory.js')` 实测可加载
  （`apply` 导出、`inject` 9 项）。
- 未在分支内做禁用→启用重载（分支内重载会终止自身会话）：宿主与客户端均有改动 → 中枢/GUI 重载插件后刷新
  http://127.0.0.1:62590 生效；管理台 URL 每次重载会变，用 `memory_ui` 取新链接。

### 21.7 遗留与风险

- 并行组的派发仍**串行获取**分支（每个任务一次 acquire + 300ms 输入落地探测），分支**执行**是并行的；
  任务很多时工具回执耗时约 N×0.3s，属可接受但可继续优化（并发 acquire 需先做确定性的分支分配）。
- 共享分支的「最后活动」取自派发行 `updatedAt/lastActivityAt` 与成员 `lastActiveAt`，非逐 token 心跳；
  同一分支的错误历史不会自动清除，`failed` 会保留到下一次成功派发。
- 面板/管理台的分支状态来自派发表，`queued/dispatched/observed/summarized` 都算「工作中」；
  若宿主中断导致派发长期未结算，会显示工作中直到中断兜底扫描（R12 已有时限）。
- 分支若被外部（非插件）直接驱动，派发归属不会更新，属于越界使用；读模型只陈述插件自己的派发事实。

---

## 19. R19：八项需求（工作区单一来源 / 中枢徽标 / 面板内对话 / LLM 话题集三层 / 弹窗编辑 / 结论性记忆）

> 实施分支：R19-八项；同一工作树里还并行着 R19-协同（hub-branches/questions 等）的改动，
> 本节的落点只描述这八项。最终闸门在合并后的树上跑（见 §19.5）。

### 19.1 需求①：中枢会话列表按工作区过滤

- **宿主** `src/hub-sessions.ts`：`listHubSessions(ctx, store, cwd)` 一直按
  `workspaceKeyOf(header.cwd) === workspaceKeyOf(cwd)` 过滤；本轮把事实补进行数据：
  `HubSessionView` 新增 `cwd`、`workspaceKey`（`src/hub-sessions.ts:40`），
  每行在 `:256-270` 从 session header 读回 cwd 并计算 canonical key。
- **客户端** `src/client/panel-page.tsx`：左栏 `refreshHub()` 用全局 `cwd`
  调 `api.listHubSessions(cwd)`（`:648-650`），切工作区会重新拉取并清空旧列表
  （`changeWorkspace`，`:620`）。不会把别的 workspace 的会话混进来。
- **管理台** `src/webui.ts` `/state` 同样用 `listHubSessions(ctx, store, ws)`；`src/web`
  的 `#ws-select` 切换即重新 `loadState()`。

### 19.2 需求②：工作区选择器成为全局单一来源

- `src/client/panel-page.tsx` 只保留一个 `workspacePath` 状态（`:548`）：
  `cwd = workspacePath || sessionCwd || workspaces[0].path`（`:596-600`）。
  **旧的 `launchWorkspace` 已删除**——它曾与面板 cwd 各指一处。
- 头部工作区选择器（`:1579`）和 composer 里的工作区下拉（`:933`）绑定同一个值、
  同一个 `changeWorkspace`（`:620`）：切换会同时更新左栏中枢会话、话题集、
  记忆、工具、新建会话的 workspace。
- 选择写入 `localStorage['sm-panel-ws']`；路径不在已打开工作区时回退到主视图会话 cwd，
  不会卡在已关闭的目录（`:602-613`）。
- 宿主侧接口仍以 `cwd` 作为工作区参数（`listHubSessions(cwd)`、`hubState(cwd, …)` 等），
  行数据带 `workspaceKey` 供客户端核对。

### 19.3 需求③：中枢会话也有侧边栏徽标

- `SessionBadge` 新增第三态 `hub-set`（`src/panel.ts:1040` 附近类型、`src/client/panel-page.tsx:105`）：
  一个 **host 会话**（`session-*` 或用户自建 id）作为某活跃话题集的 `root` member 时，
  返回 `{kind:'hub-set', topicSetId, topicSetTitle}`。
- `src/client/session-badge.tsx`：`branch` 与 `hub-set` 都渲染；`hub-set` 用另一枚图标、
  「话题集」文案、tooltip 带话题集名（`:145-181`），并加了 `data-kind` 样式。
- 面板左栏行也显示所属话题集名（`.sm-hub-set`，`panel-page.tsx:1496`）；
  管理台中枢卡片显示「话题集 · 名称」（`src/web/app.js:399` 的 `renderHubs`）。
- 普通 hub（不属于任何集合）仍然不渲染徽标。

### 19.4 需求④：分支徽标串到中枢的根因（真实根因 + 修复）

**根因不是缓存 key 粒度，而是“成员=分支”的语义混淆，且 `member.kind` 也不够：**

1. `createTopicSetSession` 把新建会话作为 `kind:'root'` 加入话题集（`src/panel.ts:762`）。
   R18 的 `sessionBadge` 对**任何** member 都返回 `branch`，于是这个“话题集自己的中枢会话”
   被错标成「分支」；同一判定也被 `listHubSessions` 用来排除全部 member，
   于是它从中枢列表消失；`isHubSession` / `route.isBranchSession` 也把它当成分支，
   导致中枢 role prompt 和自动路由都不生效。
2. 但**不能简单改成 `kind==='root'` 就是 hub**：`dispatch` 新建的 fresh branch 也是
   `kind:'root'`（`src/dispatch.ts:655` 返回 `kind:'root'`），只有 id 前缀是 `branch-*`；
   fork 的 id 前缀是 `fork-*`。只按 kind 修会把新派发分支误升级成 hub。
3. R18 的缓存 bug（早先轮次）是**另一个**独立问题：`hub` 否定观测被永久缓存，
   分支加入集合后徽标不出现。R18 已改为 branch 永久、hub TTL 8s；
   本轮把 `hub-set` 也归入 TTL（非 branch 不永久缓存），并保留 `invalidateBadge`。

**最终规则（三处一致）**：
`isPluginBranchId(id) = id.startsWith('branch-') || id.startsWith('fork-')`
（`src/hub-sessions.ts:82`）。

- 徽标（`src/panel.ts:1076`）：
  - plugin branch id，且属于任一**活跃**集合 → `branch`（无论 member kind）；
  - 否则 host id 的 `root` member → `hub-set`；
  - 否则 `hub`。归档集合永不标记。
- 中枢列表（`src/hub-sessions.ts:194/228`）：排除 `branch-*`/`fork-*` id 与 **fork** member；
  `root` member 保留为 hub，行里带 `topicSetId/topicSetTitle`。
- `isHubSession`（现位于 `src/hub-branches.ts:352`）与 `route.isBranchSession`
  （`src/route.ts:158`）：plugin branch id 或 fork member → 分支；root 集合会话仍按 hub 处理。
- 管理台/面板的话题集成员卡按 id 前缀展示「中枢/分支」（`src/panel.ts:341`），
  不再把 fresh branch 显示成中枢。

**复现（修复前）**：面板新建一个话题集会话 → 该会话作为 root member 属于集合；
侧边栏对它显示「分支」，左栏中枢列表没有它，`sessionBadge(id)` 返回
`{kind:'branch'}` 且 `member.kind==='root'`。修复后返回 `{kind:'hub-set', …}` 且出现在左栏。
**回归防呆**（`scripts/mechanism-smoke.mjs` E2/H5）：新增
`branch-fresh`（kind root + `branch-` 前缀）必须仍是分支、必须被中枢列表排除；
`hub-root`（host id + root）必须是 `hub-set` 且进入中枢列表。

### 19.5 需求⑤：面板内直接接管模型对话

**能力调研（按运行中 0.2.2-rc.3 的源码逐条确认）**：

- 读消息：`ctx.sessionQuery.readSurface(sessionId)` 返回克隆后的当前 model-visible surface
  （`app.asar/dsh/node_modules/@deepseek-ai/dsh-session-query/src/index.ts:322`，
  live-preferred，不修改会话）。这就是模型自己看到的消息折叠，比原始 event log 更适合聊天视图。
- 发消息：`ctx.agents.get(id)` 取 live agent（`dsh-agent/src/index.ts:580`），
  `agent.followup(message)` 是既有的送入入口（`dsh-agent/src/runtime-types.ts:252`）。
  冷会话用 `ctx.agents.resume({resumeSessionId, setup})`
  （`dsh-agent/src/index.ts:429` / `ResumeAgentOptions:127`）；`setup` 复用
  `compositionSetup()` 重新挂载会话记录的 agent preset，避免恢复后没有工具。
- 订阅：宿主没有向 Web 面板公开的 push 通道（sessionQuery 是点读，不是订阅），
  因此面板按 2.5s 轮询 `readSessionMessages`。这是“轮询即可”的显式选择，
  比伪造一个不存在的事件流可靠。

**实现**：
- 宿主 `src/panel.ts`：
  - `readSessionMessages(sessionId, limit=80)`（`:574`）：`sessionQuery.readSurface` +
    `readTitleSnapshots` 批量标题；`projectChatEvents()`（同文件导出）只保留
    `user/message` / `assistant/message` / `tool/result`，跳过 system、developer、reasoning
    和生命周期事件；窗口取最近 N 条并标 `truncated`；无 `sessionQuery` 时返回
    `note:'宿主未提供 sessionQuery…'`，不抛错。
  - `sendSessionMessage(sessionId, text)`（`:625`）：live agent 直接 `followup`；
    冷会话 `resume`（preset setup）后发送；失败返回可操作错误（提示用「打开会话」）。
    恢复后的 handle 有意不 dispose——用户会话应保持 live。注意：`resume` 绑定在插件 fiber 上，
    插件卸载时宿主会按 owner 清理该 agent；重载前请先结束面板内刚恢复的冷会话（热会话不受影响）。
  - 远程契约：`readSessionMessages` / `sendSessionMessage` 描述符（`:1331/:1341`），
    客户端 `src/client/remote.ts:55-56`、`src/client/index.ts` 同步。
- 客户端 `src/client/panel-page.tsx`：
  - 新视图 `{kind:'chat', id}`；左栏行、话题集成员卡的点击改为 `openChat(id)`
    （`:1484`、`:1167`），不再 `openSession` 跳转；「打开会话」保留在聊天头（`:1410`）。
  - 消息流 + 角色标签 + 工具结果弱化样式（`.sm-msg`，`:1404` 起）；
    输入框 + 发送（Ctrl/Cmd+Enter），`sendChat` 发送后立即 `loadChat`，轮询继续
    （`:692`/`:724`）。
  - 无 `sessionQuery` / 读取失败 / 会话冷启动的 note 原样展示；不会静默空白。

**边界/降级**：
- 宿主没有 `sessionQuery` → 消息流为空 + 明确 note（可打开 DSH 查看）。
- 冷会话 `resume` 失败（无持久化/无权限）→ 返回失败原因，不假装已发送。
- 不会替用户创建“平行会话”：发送进入的正是该 session id，DSH 页面看到同一份历史。

### 19.6 需求⑥：话题集 title/tags/summary 由模型生成

- **新模块 `src/topic-shape.ts`**：
  - `buildTopicCorpus`（`:120`）：有界语料 = 集合现有三层 + 最近归档结论/决策 +
    需求 + member 标题 + 最近派发任务（≤4000 字）。
  - `generateTopicShape`（`:231`）：`ctx.llm.stream({provider, model, system, messages,
    maxTokens:600, temperature:0.2, signal})`，提示词强制 JSON
    `{"title","tags","summary"}` 且“只写结论、禁止过程流水账”；20s 超时。
    `parseTopicShapeText`（`:214`）容忍代码围栏，解析失败返回 `undefined`——**保留旧值**。
  - 模型选择：集合 `defaultModel` → 传入会话的 hub 模型 → 运行时候选目录第一项
    （`resolveTopicShapeModel`）。
  - **创建时**：`fillTopicShapeOnCreate`（`:295`）只补“缺失/本地派生”的层：
    面板/管理台显式传 `{tags: 无显式标签, summary: 无正文}`，因此本地派生的标签也会被模型版替换；
    创建者标题保持权威（激活重生成时才可能更新标题，避免“一创建就改名”）。
  - **激活时**：`maybeRefreshTopicShape`（`:341`）+ `noteTopicSetActivated`（`:390`）：
    - 内容指纹 `topicSetFingerprint`（`:87`）覆盖集合三层 + members + episodes +
      requirements + dispatches；指纹相同 → **0 次模型调用**；
    - 指纹变化且距上次尝试 < `TOPIC_SHAPE_MIN_INTERVAL_MS`（3 分钟）→ 跳过（节流）；
    - 同一集合并发激活共享一个 in-flight Promise；
    - 成功才写 `shapeFingerprint/shapeGeneratedAt`（schema `src/schema.ts:55`，v1 加默认字段）；
      失败/畸形 JSON → 不写指纹、旧标题/标签/正文原样保留，下次激活再试。
  - 激活点接线：面板 `activate`（`src/panel.ts:362`）、管理台 `topicset/activate`
    （`src/webui.ts:457`）、`/memory switch` 与 `/memory new`（`src/commands.ts:97/114`）、
    `memory_new_topicset`（`src/tools.ts:470`）、dispatch 自动建/绑集合（`src/dispatch.ts:280`）、
    路由显式 @ 激活（`src/route.ts:99`）。
  - 失败降级：无 `ctx.llm` / 无路由 / 超时 / JSON 不可用 → 保留旧值并只 warn，不阻塞创建或激活。
- 新集合创建时面板回执会带「（已由模型补全索引）」；`createdSet` 回读显示实际写入的标题/标签。

### 19.7 需求⑦：记忆编辑改为弹窗（两处一致）

- **面板（src/client/panel-page.tsx）**：`editingMemory` 不再在列表行内渲染；
  统一由 `memoryModal`（`:1530`）渲染 `.sm-modal-backdrop` + `.sm-modal`：
  标题/标签/正文 + 保存/取消；点遮罩关闭、点对话框不冒泡。
  列表行只保留「编辑」按钮（打开 modal）。
- **管理台（src/web）**：`state.editMem` + `memoryModal()`（`src/web/app.js:272`），
  `mem-save-modal`（`:528`）从对话框读取字段并调用同一 `/memory/update`；
  旧的 inline `mem-save` 代码路径已删除。样式 `.modal-backdrop/.modal`
  （`src/web/style.css` 末尾），窄屏时底部弹出。
- 自动刷新在编辑期间暂停（`typingInConsole` 检查 `editMem`），避免表单被覆盖。

### 19.8 需求⑧：只记结论 + recall 定位话题集

- **写入侧**：
  - `memory_remember` 描述重写为“结论性事实/决策/约定，禁止过程流水账”；
    `title`/`tags` 改为 `required`；`assessConclusion()`（`src/retrieval.ts:39`）在写入前
    拦截 >1500 字、≥3 条编号步骤、≥25 行、长代码块，返回可操作提示而不是污染检索。
  - 面板/管理台/工具三条写入路径都过这层校验（`src/webui.ts:311`、工具 `:103`）。
  - `supermemory:hub-role` 与 `PROMPT_TEXT` 增加“只写结论、不写过程”的规则
    （`src/index.ts:281-288`），`memory_recall` 描述也声明记忆是结论。
- **召回侧**：
  - 新 `matchTopicSets()`（`src/recall.ts:153`）：按标题×3/标签×2/正文×1 对
    当前工作区活跃话题集打分，归档不参与；纯规则、无 LLM。
  - `memory_recall` 输出新增 `topicSets`（`src/tools.ts:204`），render 末尾附
    「相关话题集：…」；`prestep` 的开场 recall 卡也带同一提示（`src/prestep.ts:125`），
    用户需求命中记忆时可直接回答/激活/派发到该集，不必二次检索。
  - `renderRecallCard` 增加“记忆只存结论性事实/决策”的提示行。

### 19.9 回归闸门（R19 实测）

```
$ pnpm typecheck
tsc -p tsconfig.json && tsc -p tsconfig.client.json   # 0 errors

$ pnpm smoke
core      9 checks passed
mechanism 44 checks passed
webui     28 checks passed; log lines: 21
client-sim SIM SMOKE OK
```

新增/更新的断言：
- core：`assessConclusion`（结论/步骤/超长）、`matchTopicSets`（标题优先/归档不命中）、
  `parseTopicShapeText`（围栏 JSON/垃圾输入）、`topicSetFingerprint`（新增 member 改变指纹）。
- mechanism：E2/H5 的 `hub-set` / root member / fresh branch（`branch-` + kind root）；
  H8 `projectChatEvents` 投影 + `readSessionMessages`（标题、live、无 sessionQuery 降级）；
  H9 话题集自动三层（创建补全、指纹去重、3 分钟节流、失败保留旧值）。
- webui：管理台包含 `memoryModal` / `modal-backdrop` / `mem-save-modal` /
  `aria-modal`，且旧 inline `mem-save` 已移除。

```
$ pnpm build
lib/supermemory.js  280.32 kB (gzip 76.55 kB)
9 files, total 368.37 kB
lib/client.js       107.32 kB (gzip 26.21 kB)
wrap-client: 105183 chars
```

客户端体积对比（R18 → R19）：**88.85 kB → 107.32 kB（+18.47 kB，+20.8%）**；
wrap 后字符数 **87298 → 105183（+17885）**；磁盘 UTF-8 **89065 → 107531 bytes（+18466）**。
增量主要来自：panel-page 的聊天/工作区/弹窗、hub-set 徽标、新 locale 文案与 CSS。

### 19.10 生效方式与已知边界

- 宿主 + 客户端都改了 → **插件重载**（只能在中枢/GUI 会话里禁用→启用，分支内会自杀），
  然后**刷新** Web GUI（http://127.0.0.1:62590）。不要重启 GUI 服务。
- 分支内**未**做插件重载后的真实 GUI 目视验证（会中断本会话）；由中枢重载后确认：
  左栏只显示当前工作区、切换工作区三处同步、侧边栏 hub-set 徽标、面板内发消息并看到回复、
  新建话题集回执带模型索引、两处记忆编辑弹窗。
- 未执行 `git commit`。
- 并行分支 R19-协同（hub-branches/questions 等）的改动在同一工作树中；本报告只对八项负责，
  合并后的闸门已跑绿。
## 20. 组合工具 → 能力（capability）管理台（2026-11-18 第十轮）

### 20.1 需求与选型

组合工具从「重复工具序列自动编译」扩展为「固化能力（capability）」管理台：能力 = 入口命令
+ 文档 + 适用范围 + 路由描述 + 可一键执行，全部由插件管理（tool_memory 持久化 + 组合工具
页签 + memory_toolize 注册），**不落 DSH 共用技能目录**；git-sync 固化为首个能力。

- 持久化选型：**仍走 tool_memory，kind='composite' + spec.kind='capability'**（不新增 kind
  枚举值 → 域 schema 不变、旧记录零迁移）；rebuildComposites 重启重建时按 spec.kind 分派注册。
- 删除上个尝试：`~/.dsh/skills/git-sync-supermemory/` 整个目录已删（能力改由插件管理，路由由
  工具描述承担）；`docs/git-sync.md` 保留，作为能力的 doc 字段被引用。

### 20.2 数据模型与执行（src/composite.ts）

- `CompositeSpec` 增加 `kind?: 'sequence' | 'capability'`（缺省 sequence，旧记录兼容）与能力字段
  `entry / doc / scope / runnable / dryRunArg / writeConfirm / routeNote`；
  `CapabilitySpec = CompositeSpec & { kind: 'capability'; entry: string }`。
- `runCapability(spec, { dryRun?, confirm? })`：`spawnSync(command, { shell: true, cwd: scope,
  env: process.env, timeout: 120s, maxBuffer: 16MB })`，返回 `{ status: completed|failed|
  needs-confirm, exitCode, stdout, stderr, durationMs, dryRun, command, summary }`（输出截断 8000 字符）。
- 安全闸：① `runnable=false` 拒绝；② 定义 dryRunArg 且调用方未显式 dryRun/confirm 时**默认预演**；
  ③ writeConfirm 能力的真实执行必须 `confirm=true`——confirm=true 的语义就是「确认真实执行」，
  自动脱离预演缺省（否则管理台「确认执行」会悄悄变成又一次预演）；④ writeConfirm 但未定义
  dryRunArg 时预演直接拒绝（不能把真实命令当预演跑掉）。
- `registerCapability(ctx, store, input, workspaceKey?, deps?)`：校验 → 持久记录同名查找
  （自己注册过的走**原地更新**，不算冲突）→ 宿主工具冲突检查（仅新名字）→ 注册活工具 → 落库
  （trigger `capability/<toolName>`，workspaceKey 按适用范围落工作区）。无宿主注册器
  （测试/headless）时只落库，重启后 rebuildComposites 补齐。
- `rebuildComposites(ctx, store, deps?)` 增加注册缝；`capabilityRecordsOf(store)` 供列表；
  `bumpCompositeUse` 导出（实际执行过才计数，needs-confirm 不计）。

### 20.3 工具 / 面板 / 管理台三入口

- `memory_toolize`（src/tools.ts）新增 `register` 动作与能力参数（name/title/description/
  entry/doc/scope/runnable/dryRunArg/writeConfirm/tags）；无 accept/decline/register 时的 list
  同时返回待处理提议与已注册能力；accept/decline 旧行为不变。
- `src/panel.ts`：`ToolView` 增加 kind/entry/doc/scope/runnable/dryRunArg/writeConfirm；新增
  `runTool(id, { dryRun?, confirm? })` + descriptor `runTool`；`src/client/remote.ts` 同步
  （mechanism-smoke 的 host/client parity 断言仍通过）。
- `src/webui.ts` 新增路由（x-sm-key 鉴权 + ws 工作区隔离）：`tool/run`（body { id, dryRun?, confirm? }，
  needs-confirm 也返回 200 便于前端弹确认框）、`tool/register`、`tool/status`（active/retired）、
  `tool/delete`。
- `src/web/app.js`：组合工具页拆成「能力（可一键执行）」+「序列组合工具（自动固化）」两类卡片；
  能力卡片显示入口命令（可复制）/适用范围/文档/预演参数/写操作徽标，操作 = 运行（预演）/
  确认执行（writeConfirm 能力，二次确认弹窗）/停用/启用/删除；页内带「注册新能力」表单；
  执行结果弹窗展示 stdout/stderr/退出码/耗时。空态文案改为同时说明两类来源。

### 20.4 回归闸门（本机实测）

- `pnpm typecheck` 0 错。
- `pnpm smoke`：core 9 + mechanism 53 + webui 32 + client-sim OK。
  - mechanism 新增 K1–K5：能力数据模型 / 执行与预演缺省 / 写操作闸门（无 confirm 拒绝且不执行、
    confirm 才跑、无预演参数拒绝预演、未开放执行拒绝）/ 注册→持久化→重启重建拾取→同名原地
    更新→宿主冲突拒绝→列表 / 面板 runTool（计数、needs-confirm 不计数、序列工具拒绝一键执行）。
  - webui 新增 R22-1..4：tool/run 预演（HTTP 捕获 stdout/退出码并计数）、写操作闸门、
    tool/register 落库与 400、tool/status + tool/delete + 未知 id + 序列工具不可一键执行。
- `pnpm build` 全管线（tsdown + client + wrap-client）通过。
- 行尾：CRLF 原生的文件保持整文件 CRLF（CR 数 = 行数），LF 原生的（mechanism-smoke /
  docs/git-sync.md）保持 0 CR；无 BOM。本仓库无 .gitattributes、行尾混合，未做整文件 EOL 转换。

### 20.5 生效方式与已知边界

- 宿主 + 客户端都改了 → 插件重载后生效；**首条 git-sync 能力由中枢重载后通过
  memory_toolize register 录入**（seed：name `git-sync-supermemory` → 工具名
  `sm_composite_git_sync_supermemory`，entry `pnpm git:sync`，doc `docs/git-sync.md`，
  scope `G:\09 - dsh\SuperMemory`，dryRunArg `--dry-run`，writeConfirm true，
  tags [git, 同步, 推送, 流程固化]）；重载后 rebuildComposites 自动拾取。
- 已知边界：① memory_toolize register 的 live 注册路径与 editCompositeTool 的「重新启用」需要
  宿主 `@deepseek-ai/dsh-tools`，host-free 冒烟只覆盖到落库与停用/删除；② pnpm 12 下
  `pnpm git:sync --dry-run` 不能加 `--`（会 exit 3），已写入 docs/git-sync.md；③ 未执行
  git commit/push。

## 22. 中断保留分支会话 + 恢复后用户决定续跑（需求 E，2026-11-18）

### 22.1 宿主事实核查（只读参考 app.asar 内 dsh-agent / dsh-agent-loop 源码）

- `ctx.agents.create()/resume()` 返回的 `AgentHandle.dispose()` 语义：停 loop、等退出、
  注销 agent、**关闭会话写句柄**、拆 scope——不删持久日志（DSH 重启后 reconcile 一直
  能 resume 死分支即为反证）。dsh-agent 编译产物里 `ownerCtx = this.ctx`（agents 服务
  所在 ctx），但 loop 把生命周期 effect 挂在 ownerCtx 上，宿主侧「禁用/重载插件」会
  连带打到分支 agent 的在途 turn（§12 实测 aborted）——**插件无法在宿主层面阻止**，
  能做的是：插件自己的代码绝不 kill/abort/delete，并把台账/回执/续跑路径做稳。
- 宿主支持重启后重连被保留会话：`ctx.agents.get(id)`（存活）+ `ctx.agents.resume({resumeSessionId})`
  （重载持久会话，acquireBranch/reconcile/面板 sendSessionMessage 三处已在用）。

### 22.2 改动

- `src/schema.ts`：dispatches 增加两个**可选**字段 `resumeOf`/`resumedBy`（续跑双向关联），
  存储域保持 v1 兼容（旧记录读作 undefined，同 D 的 interrupted/lastActivityAt 先例）。
- `src/dispatch.ts`：新增 `detachIdleBranches()`——空闲分支**只摘除插件侧 handle**，
  绝不调用 `handle.dispose()`（原 release sweep 会停掉分支 agent；会话与可恢复性保留，
  acquireBranch 的 live→resume 路径随时续接）。判定沿用 `releasableBranches`（D5 不变）。
- `src/observe.ts`：① `deliver()` 增加 `deliveryId` 覆写缝并导出 `deliverRelay()`；
  ② `settleInterruptedDispatches()` 加固——投递抛错（如 dispose 期间宿主服务不可用）
  也照样标记 `interrupted`（outbox 行已先行落账，flushObserve 自愈重投），修掉
  「deliver 失败 → 派发永久 open → 回执永不送达」的尾部风险；③ 失败 relay 文案追加
  续跑入口提示（memory_resume / /memory resume）。
- `src/resume.ts`（新）：`listInterruptedDispatches()`（收录 interrupted + failed 且
  终态原因是打断签名 aborted/branch-died/…；排除已交付、自主失败、已被续跑接续的行）、
  `renderInterruptedList()`、`resumeDispatch()`（live handle → agents.get → agents.resume
  续接原会话并续投「原始任务 + 已完成部分」；三条路都失败才带同样上下文 `mode=new`
  重派发新分支；新派发 resumeOf=原、原派发 resumedBy=新）、`notifyInterruptedDispatches()`
  （启动/巡检经 deliverRelay 把清单推给各 hub，幂等键 `dlv-resume-<hub>`，签名去重）。
- `src/index.ts`：release sweep 改调 `detachIdleBranches`；巡检里追加中断清单通知；
  启动对账后约 10s 出首份清单（等 reconcile 三路径跑完），插件卸载时定时器被 effect 清掉。
- `src/tools.ts`：新增 `memory_resume` 工具（无参=清单；dispatchIds 可多个=续跑；
  capabilities 可选，默认 read-write）。
- `src/commands.ts`：`/memory resume`（别名 `/memory-resume`）行为一致，进 SUBCOMMANDS/HELP。

### 22.3 冒烟（mechanism 新增 R1–R6，59 项全绿）

- R1 空闲释放只摘除 handle，测试替身断言 **0 次 dispose 调用**、台账不动；
- R2 重启扫描清单：interrupted + cut-off-failed 收录，已交付/在途/已续跑/自主失败排除，
  已完成部分从回执摘出，工作区过滤；
- R3 live 分支续接（不 resume）、followup 消息带原始任务+已完成部分、台账双向关联、
  relay 目标=调用方 hub；R4 分支已死 → agents.resume 重连后续投并重登记 handle；
- R5 会话无法恢复 → 带上下文重派发（断言任务文本含续跑上下文）并关联原 dispatchId，
  重派发失败如实报错；R6 守卫：已交付/在途/不存在/已有续跑在进行 均拒绝。

### 22.4 闸门与未验证项

- `npx tsc --noEmit` 0 错；`npx tsdown` 通过（lib/supermemory.js 含 memory_resume/dlv-resume-/detached）；
  core 9 + mechanism 59 + webui + client-sim 全绿；污染特征串（autoDispatch/ensureBranchLive/
  finishRoute）src/lib 全无。
- **未实时端到端验证**（SOP：禁用→启用只能在 hub/GUI 侧执行，分支会话内禁止）：建议人工
  步骤 = ① hub 派发一个长任务；② 在 GUI 插件页禁用→启用（或重启 DSH Desktop）；
  ③ 约 10s 后 hub 应收到「检测到 N 个被中断任务」清单（不在线则下次打开 hub 时补投）；
  ④ `/memory resume` 查看清单，`/memory resume <dispatchId>` 续跑，观察分支在原会话
  （或新分支）继续且结果回到 hub。
- webui 管理台未加「被中断任务 + 继续按钮」（本次跳过，工具/命令/启动通知已覆盖需求）。

## 24. 派发回执后立即结束本轮（R24，2026-11-18）

### 24.1 需求
中枢拿到 `memory_dispatch` / `memory_resume` 回执后必须**立即结束本轮回复**，不要 `wait_agent`
等分支、不要轮询分支状态、不要边等边做无关工作把回合挂住；分支完成后 relay 作为新消息自动
送达并开启新一轮，届时再 `memory_questions` 汇总、转述给用户。

### 24.2 写作前的技术事实（核实结论，文案据此）
- **relay 通道**：`src/observe.ts` 的 `deliver()` 用中枢会话句柄 `followup(createUserMessage(...))`
  发回执。宿主对**空闲**会话收到 followup 会新开一个 turn；只有会话正忙时才进 inbox 队列
  （`nextTurn` 在当前 turn 结束后才被 claim）。所以中枢在本轮里等分支 = 把 relay 锁在队列里，
  回合被自己挂住——这正是用户在 GUI 里看到的"卡住"。
- **分支不是中枢 subagent 树成员**：派发用 `ctx.agents.create` / `resume` 创建**顶层会话**
  （`meta.cwd`），与 `ctx.subagent` 树无关；`wait_agent` 只能等 subagent 树成员，永远等不到分支。
- **结论**：收口只能靠"模型立刻结束本轮"。宿主没有"回合收口"钩子，故本轮把规则写进三处可见面
  （中枢角色提示、工具描述、路由卡），并由**回执字段 `nextAction`** 在工具结果本身里重复——
  那是模型读完回执必定看到的最后一屏。

### 24.3 改动（文件 + 行号，行号以本轮结束时为准）
- 新增 `src/round-end.ts`：`DISPATCH_NEXT_ACTION` / `RESUME_NEXT_ACTION`（收口文案唯一来源，
  回执、schema 渲染与冒烟断言都引用它，避免三处漂移）。
- `src/dispatch.ts`：`DispatchResult.nextAction`（:58-59）；单条成功回执（:623）与并行组回执（:429）
  都带 `nextAction`；`DispatchDeps.createMessage` 测试缝（:42，仅注入用，默认仍走 host 锚）。
- `src/tools.ts`：`memory_dispatch` 描述追加「R24 收口」（:517）；输出 schema 增 `nextAction`（:562）；
  `render` 把 `nextAction` 作为最后一行输出（:600-601）；`memory_resume` 描述（:647）、
  输出 schema（:706）、续跑成功回执（:762，只查清单时不带）。
- `src/index.ts`：`HUB_ROLE_TEXT` 新增 4 条（:275-283 附近，R24 注释写明动机）：回执后立即结束本轮 /
  原因（非 subagent 树成员 + relay 排队）/ relay 会开启新一轮、届时汇总 / 同一轮可连续派发后一次性收口；
  `PROMPT_TEXT` 的「实质工作必须开新对话执行」块补一句同义规则。
- `src/route.ts`：`renderCard` 的中枢提示补「派发回执后立即结束本轮回复，分支完成后 relay 会自动
  开启新一轮对话」（:181-183）。
- `scripts/mechanism-smoke.mjs`：R24-1（两条常量文案）、R24-2（用测试缝驱动**真实** `runDispatch`
  的成功回执，断言 `nextAction` 透传）、R24-3（index/route/tools 源码级断言四处文案同源）。

### 24.4 闸门（本分支实测）
- `pnpm typecheck`（tsc 双配置）0 错。
- `pnpm smoke` 全绿：core 9 + mechanism **75**（含 R24-1..3）+ webui 32 + client-sim。
- `pnpm build` 全管线通过；`lib/supermemory.js` 含「立即结束本轮回复」「R24 收口」与 `nextAction`。
- 编号说明：并行分支的话题集匹配在 `src/topicset-match.ts` 里同样标注 R23，本需求按其后顺延为 **R24**。

### 24.5 生效方式与边界
- 需在 hub/GUI 的插件页 **禁用→启用**（或重启 DSH Desktop）重载；分支会话内禁止自己重载。
- 收口是**软契约**（提示词 + 回执字段），宿主不强制：模型仍可能选择等待。若将来宿主提供
  "turn 收口/回合结束"钩子，可升级为硬拦截；当前 DSH 无此 API，故明确降级为提示词 + 回执字段。

## 25. 重新激活的分支在会话列表置顶（R25，2026-11-18）

### 25.1 根因（已由中枢实证，本分支复核）
- GUI 会话列表按 `updatedAt = max(header.createdAt, lastPromptAt)` 降序（宿主
  `dsh-api-session-controller/lib/types/list.js`）；`lastPromptAt` **只在提交 user/message 且
  `event.data.source.kind === 'user'` 时刷新**，其他 kind 一律不刷新。
- 本插件所有「人发起」的投递都用私有 kind `supermemory`（派发 / 续跑 / 面板发消息 / 面板回复 /
  新会话首消息），因此复用或续跑一条**已存在**的分支时，recency 键不前进 → 侧栏位置不动。
- workspace.json 的 sessionIds 只是归属顺序、不影响侧栏；宿主零处消费 `supermemory` kind；
  kind `user` 的其余消费点（continuation admitted、inbox steering 标注）对分支中性/正向。

### 25.2 改动（文件 + 行号，行号以本次结束时为准）
- `src/dispatch.ts:594-597`：派发唤醒消息 `source: { kind: 'supermemory' }` → `{ kind: 'user' }`
  （含并行组：同一处）。**R25 起派发/续跑以人类提示形态落账**，归属仍由 observe 的首个匹配扫描保证。
- `src/resume.ts:363-367`：续跑投递同样改为 `{ kind: 'user' }`，删除 `form: 'instructions'`
  并改写注释（原 form 的归属 rationale 失效）。
- `src/panel.ts:677-678`（sendSessionMessage）、`:844-847`（deliverFirstMessage）、`:1035-1036`
  （面板回复分支）：统一 `kind: 'user'`——面板操作即用户行为。
- `src/reconcile.ts:115-120`：splice 追溯同时接受 `supermemory` 与 `user` 两种 kind（旧在途记录
  未结算时仍旧 kind）；`:158-161`：重启重投也改为 `{ kind: 'user' }`（`:158-160`）——否则 `isDispatchInput`
  认领不到，重启恢复的 dispatch 会永久悬空（漏改点，按同一规则处理）。
- `src/observe.ts:85-100`：`isDispatchInput` 改为 `message.source?.kind !== 'user'` 才 false，
  继续排除 form `recall` / `notice` / `relay`；注释写明 R25 动机与已知边界（人类在分支里手打的
  消息也是 kind 'user'，首匹配扫描可能归属——可接受：插件在落账 dispatch 后同步追加输入，窗口内首条是它）。
- `src/index.ts:22`（导入）+ `:196-199`：`attachProposals` 增加 `isPluginBranchId` 守卫——派发输入现在是 kind
  'user'，分支也会通过「有用户消息」门槛；工具化提议是中枢↔用户交互，分支不得直接问用户（R20）。
- `scripts/mechanism-smoke.mjs`：R3 断言改为 `source.kind === 'user'` 且无 form；新增
  R25-1（`isDispatchInput` 语义 + 源级断言：relay 仍为 supermemory、派发为 user、面板无残留）、
  R25-2（用测试缝驱动**真实** `runDispatch`，断言交给分支的消息 `source.kind === 'user'`）。

### 25.3 闸门（本分支实测）
- `pnpm typecheck` 双配置 0 错。
- `pnpm smoke` 全绿：core 9 + mechanism **81**（含 R25-1/2、R24-1..3、R23 的 M0–M7）+ webui 32 + client-sim。
- `pnpm build` 全管线通过；`lib/supermemory.js` 实测含 `isDispatchInput` 新判定
  （`kind !== "user"` + 排除 recall/notice/relay）与 6 处 `source: { kind: "user" }`
  （dispatch / resume / panel×3 / reconcile 重投），且已无 `form: "instructions"`。

### 25.4 生效方式与预期行为
- 需在 GUI 插件页对 dsh-supermemory **禁用→启用**（或重启 DSH Desktop）重载；分支会话内禁止自己重载。
- 重载后：**复用/续跑**的分支在投递后立即出现在会话列表顶部（lastPromptAt 前进）；**新建**分支
  不变（本来靠 createdAt 置顶）；recall/notice/relay 卡仍是 kind `supermemory`，不刷新 recency、
  行为不变。

### 25.5 已知边界与副作用
- 人类在分支里手打的 user/message 也可能被首匹配扫描归属为一个派发输入（窗口内首条是插件输入，
  实践中不冲突；若将来出现 human-in-branch 场景，可给派发输入加可识别标记并在此处收紧）。
- `maintenance.ts` 的事实/需求抽取只认 kind 'user'：派发任务的文本现在也会进入分支会话的
  抽取管线（任务里的「必须/需要」可能落成 requirement 行）。判定为可接受：任务文本本就走中枢的
  user 语义；本次不扩大改动，如需去重留给后续轮次。
- 编号：并行分支的话题集匹配是 R23（无独立 DEV-NOTES 小节），本需求按当前最大编号顺延为 **R25**。

## 26. 工作区隔离 + 能力维护 UI 收尾（第 26 轮，2026-11-18）

### 26.1 根因
- 话题集/会话侧本就按 workspaceKey 过滤；真正漏的是：① 能力完全不隔离（面板 listTools 无 cwd、
  memory_toolize list 全量、rebuildComposites 把各工作区能力都注册成模型可见工具、
  capabilityHealthOf 全量）；② 面板 hubState 的 episodes/dispatches/tools 计数跨工作区累计；
  ③ 面板 cwd 解析 workspacePath（localStorage）优先于主视图会话 cwd，shell 切工作区后面板不跟随，
  且 changeWorkspace 不清空 tools 状态。
- 「使用次数不刷新」根因（承接上轮）：管理台执行后只 render 不 loadState，渲染的是旧快照。

### 26.2 改动（文件 + 要点）
- `src/composite.ts`：新增 `capabilityAppliesToWorkspace`（行级归属优先 → scope 推导 → 全局）与
  `callerWorkspaceKey`；`capabilityToolDef(store, spec, workspaceKey?)` execute 增加跨工作区门禁
  （拒绝执行、不计数、summary 说明归属）；`registerComposite(..., workspaceKey?)`；
  rebuildComposites / editCompositeTool / mergeBuiltinCapabilities 传行级归属；
  `capabilityRecordsOf(store, workspaceKey?)` / `capabilityHealthOf(store, workspaceKey?)` 过滤；
  registerCapability 同名查找按工作区分流（别的工作区的行不被误更新）；
  `BuiltinMergeReport.changed` 改为带 workspaceKey 的条目。
- `src/panel.ts`：`listTools(cwd?)` 按工作区过滤并透出 version/usage；`hubState` 三个计数按工作区
  隔离（新增私有 `toolApplies`）；listTools RPC 描述符加 cwd；`runTool` 的 bump 传 result。
- `src/tools.ts`：memory_toolize list 按会话工作区过滤 + 透出 version/lastStatus；refreshBuiltin
  按工作区过滤并报告 otherWorkspace；输出 schema 同步补齐。
- `src/client/panel-page.tsx` + `src/client/index.ts`：`listTools(cwd)`；refreshTools 依赖 cwd；
  changeWorkspace 清空 tools；跟随 shell 工作区切换（useState 记录上次主视图 cwd）；
  ToolView/branches 补 task/version/usage 与渲染。
- `src/webui.ts`：`/tool/run` 的 bump 传 result（成败明细）。
- `src/web/app.js`：cap-run/cap-run-do/tool-status/tool-del 成功后 `loadState()`；分支卡片渲染
  task；能力卡片渲染 version 徽标与「最近执行」行（连续失败 warn）。
- `scripts/workspace-scope-smoke.mjs`（新，6 项）+ package.json smoke 链登记；
  `docs/notes/2026-11-18-workspace-isolation.md`（完整说明）。

### 26.3 闸门（本分支实测）
- `pnpm typecheck`（host + client）0 错。
- `pnpm smoke` 全绿：core 9 / mechanism 89 / webui 32 / client-sim / capability 9 / workspace-scope 6。
- `pnpm build` 全管线成功（前两分支按并发禁令均未构建，本分支首次构建即过）。

### 26.4 生效方式与预期行为
- 需 GUI 插件页禁用→启用重载（或重启 DSH Desktop）。
- 重载后：面板/管理台/命令/工具输出只展示当前工作区的话题集/会话/能力；切工作区即刷新；
  跨工作区调用能力被明确拒绝；能力卡片显示版本与最近执行状态；管理台执行后计数即时刷新；
  分支卡片带任务摘要。

### 26.5 已知边界
- 能力工具名在宿主注册表全局唯一：跨工作区同名注册会被「已被占用」拒绝（换逻辑名或先停用另一工作区的同名能力）。
- 无 workspaceKey 且无 scope 的旧能力行仍是全局（兼容取舍）。
- 面板 runTool/editTool/deleteTool 的 RPC 未带 cwd（列表已过滤，界面点不到跨工作区行；如需校验给描述符加 cwd）。
- 内置 git-sync 的 scope 是绝对路径：换机器/克隆目录后失效，健康报告报 scopeMissing。


## 27. 前端按钮与交互全量验证 + 前端修复（第 27 轮，R27）

**范围**：只用真实浏览器点击，逐个验证「超级记忆」面板（`src/client/panel-page.tsx` + `new-session.tsx`）与管理台（`src/web/app.js`）的可交互元素，发现即修（仅改前端）。宿主后端与测试文件未动。

**验证方式（重要约束）**：DSH Web GUI 使用「每次启动随机生成、只打印一次」的 launch token 换 cookie（`dsh web` 外壳，`/connect?token=`），第三方浏览器拿不到；因此面板用**本仓库真实产物**在本地验证台里跑：
- 管理台：`memory_ui` 的令牌 URL 直接用 ego-browser 真点真输入（真实宿主数据）。逐项覆盖 10 个导航分区、话题集 CRUD/激活/归档、记忆 CRUD/软删恢复/弹窗编辑/搜索/过滤、能力卡（复制/预演执行/确认弹窗/启停/注册/删除）、需求 CRUD、导出、扫描、刷新、自动刷新开关、760px 与暗色主题。
- 面板：`lib/client.js`（真实构建产物）经 `__ModuleLoader__` shim + 真实 React 渲染，`PanelApi` 用真实宿主 state 生成的 fixtures（18 中枢 / 8 话题集 / 17 记忆 / 3 能力 / 14 分支），点击走真实 DOM。覆盖侧栏（在线点/当前高亮/＋新中枢会话/行点击进对话）、四页签、composer（空消息禁用、Ctrl+Enter、选项透传、话题集 chip、＋新话题集、回执打开/收起）、记忆（onBlur 自动补全、增改/停启/删、搜索、弹窗保存/取消/点遮罩）、话题集（搜索/清空/激活/进入）、话题集详情（回复、梗概保存、成员进对话、返回中枢）、固化能力（编辑保存/取消/停启/删除两段确认）、新会话覆盖层（中枢会话 vs 话题集会话、新建标题、空选择报错、Esc/取消/遮罩关闭）、空状态、错误态、760/700/600px、明暗主题变量。

**修复（全部前端）**
1. **管理台弹窗里的按钮全是死的**（`src/web/app.js`）：三个弹窗都用内联 `onclick="event.stopPropagation()"` 阻止冒泡，连 document 上的委托监听一起挡掉 → 记忆弹窗「保存/取消」、能力结果弹窗「关闭」、确认执行弹窗「确认执行/取消」点了没反应。改为删掉内联 onclick，并让 `modal-close` 守卫只在「点击落在遮罩、且目标在 .modal 内」时忽略，弹窗内显式关闭按钮照常生效。
2. **会话 id 全渲染成 `session-`**（`src/web/app.js`）：`short()` 只截前 8 字符，DSH 会话 id 都是 `session-<uuid>` → 话题集卡片的下拉里 8 个选项长得一模一样。改为短 id 原样、长 id「头 8 + … + 尾 6」。
3. **搜索框要失焦才筛选**（`src/web/app.js`）：`#mem-q/#ts-q` 只听 `change`。新增 `input` 监听（140ms 去抖 + 输入法合成期不重绘 + 重绘后还原焦点与光标）。
4. **中枢卡片重复显示话题集徽标**（`src/web/app.js`）：`renderHubs` 里同一标题渲染了两次（「话题集 · X」再一个「X」），删掉多余那个。
5. **「注册新能力」表单一点开就折叠**（`src/web/app.js`）：`render()` 重建 `#content` 丢掉 `<details open>`，注册完/自动刷新一过表单就消失。记住展开状态（`state.capOpen` + `toggle` 捕获监听）。
6. **面板二级视图没有页签高亮**（`src/client/panel-page.tsx`）：进对话/话题集详情后四个页签都不高亮，看不出层级。`tabActive()`：chat → 中枢会话，topic → 话题集。
7. **面板删除记忆没有确认**（`src/client/panel-page.tsx` + `locales.ts`）：不可恢复的永久删除一点就执行，与固化能力的「删除→确认删除/取消」不一致。改为内联两段确认，新增 `memory.deleteConfirm` 词条（中/英）。

**闸门**：`pnpm typecheck` 0 错；`pnpm build` exit 0（宿主 9 文件 / client 109.66 kB → wrap 107400 bytes）；`pnpm smoke` 全绿（core、mechanism 全项、webui 32、client-sim OK、capability 10、workspace-scope 6）。

**复验**：修复项在真实浏览器（管理台，重载后）与验证台（面板，重建产物）逐条复测通过；管理台 10 分区零 console 错误、零 4xx/5xx。

**遗留**
- 面板与管理台的 760px 折叠、明暗主题都靠宿主 `--dsw-alias-*` 变量；验证台里用变量注入模拟，真实宿主切换主题时仍需人工看一眼对比度。
- 管理台「注册新能力」表单值仍是 DOM 状态（自动刷新在失焦后可能清空已填内容）；展开状态已保留，值持久化留待需要时再做。
- 管理台能力「运行（预演）」实测 exit 127：`pnpm` 不在能力执行环境的 PATH 里（`pnpm git:sync --dry-run` 找不到命令）——属后端执行环境问题，本轮未改（前端已正确显示 exit/成败/最近执行）。
- 面板与管理台接线仍依赖宿主 remote（客户端走 `remote.supermemoryPanel`）；真实宿主内的端到端点击需刷新 GUI 后人工确认（https 令牌每进程不同，无法在外部浏览器复现）。

## 28. 能力「运行（预演）」exit 127 的真实根因与修复 + 执行环境 PATH 兜底（R27 集成收尾）

**症状**：固化能力「git 同步/提交/推送」的「运行（预演）」返回 `exit 127`，stderr 只有
`/bin/bash: F:/10-SuperMemory/scripts/git-sync-push.sh: No such file or directory`。

**根因（与最初猜测不同）**：不是 PATH 缺 node/pnpm。实测宿主执行环境的 PATH **同时包含**
`C:\Program Files\nodejs` 与 `C:\Users\admin\AppData\Roaming\npm`，`where pnpm` 与
`pnpm --version` 在能力子进程里都正常（用临时探针能力打印 `set PATH` 验证）。真正的坑是
`scripts/git-sync-push.mjs` 的 bash 候选顺序把**裸 `bash`** 排在最前，Windows 上解析到
`C:\Windows\System32\bash.exe` —— 那是 **WSL 启动器**，它把 `F:/...` 盘符路径原样交给 WSL 的
`/bin/bash`，于是 127。pnpm 再把 127 透传出来。

**修复**
1. `scripts/git-sync-push.mjs`（唯一影响面，无需重载宿主）：候选改为 `$SM_BASH` → 由
   `where git` 推导的 `<git 根>/bin/bash.exe` → `%ProgramFiles%`/`%ProgramFiles(x86)%`/
   `%LOCALAPPDATA%\Programs\Git\bin\bash.exe` → 非 Windows 的 `sh`/`bash` → `where bash`
   命中（**排除 `<SystemRoot>\System32\bash.exe`**）；每个候选都做**双探针**
   （`bash -c "exit 0"` + `bash -c "test -f <脚本绝对路径>"`），单选「真的看得见本脚本」的那个。
   纯函数导出（`isWslBash`/`bashCandidates`/`usableBash`/`findBash`），主流程用
   `import.meta.url === argv[1]` 守卫，供 smoke import。
2. `src/composite.ts`：新增 `capabilityExecEnv()`，`runCapability` 用它替换裸 `process.env`——
   把 `dirname(process.execPath)`、`PNPM_HOME`、`%APPDATA%\npm`、`%ProgramFiles%\nodejs`、
   `%LOCALAPPDATA%\pnpm` 等**确实存在**的目录追加进 PATH（不硬编码盘符；原顺序保留、大小写
   不敏感去重；`Path`/`PATH` 大小写变体只留一个）。**这一项需要插件重载才生效**；第 1 项立即生效。
3. `scripts/capability-smoke.mjs` 新增 **C8**（capability 由 10 → 11 项）：stripped PATH 下
   `capabilityExecEnv` 注回宿主 node 目录且 `node --version` 仍可解析、注入幂等、PATH 无重复；
   `isWslBash(System32\bash.exe) === true`、候选不含 WSL、`findBash()` 选中的 bash 能
   `test -f` 看见脚本；`runCapability` 子进程实际收到的 PATH 含宿主 node 目录。

**结果**：`pnpm git:sync --dry-run` 真的跑起来（工作区检查 → fetch）；能力「运行（预演）」
`exit 127` → `exit 1`，stderr 变成真实原因 `fatal: could not read Username for
'http://zrynas.7766.org:8418': terminal prompts disabled / ERROR: fetch 失败（凭据或网络问题）`。
**遗留**：`~/.git-credentials` 在本机不存在（`git config` 现在只有 GCM helper），所以 dry-run 仍在
fetch 阶段因无凭据失败——属外部凭据配置，不是插件缺陷；`tests`/docs 已更新 §4.2b。

## 29. 记忆集合 + 条目两级模型（R22 需求④⑤）

**目标**：记忆的存储与检索改成「记忆集合（collection）+ 多条独立条目（entry）」，语义对齐话题集；有相关集合时优先追加条目而不是新开集合；检索先匹配集合再精选条目，提升精确度，同时旧扁平记忆与既有读路径不破。

**数据模型（domain 仍 v1，加表 + 加可选字段）**
- 新表 `memory_collections`：`{ workspaceKey, title, keywords(标签), summary, status: active|archived, createdAt, updatedAt }`，语义/形态与 `topicsets` 一致（`src/schema.ts`、`src/store.ts:memoryCollections`）。加表不升版本：旧介质没有该表即空表（同 R20 `questions` 的做法）。
- 条目仍是原 `memories` 表：新增**可选**字段 `collectionId`（`src/schema.ts`）。可选是刻意的——面板、管理台、fact 抽取等既有写路径不设置它也能通过 schema，旧记录读出为 `undefined`，所有旧字段语义不变。
- 索引实现：`src/memory-collections.ts`（新，唯一判定处）——相似度、三档、集合匹配、迁移、两级检索、同 key 判定都在这里，tools.ts 只做接线。

**remember（需求⑤）**
1. 先做惰性迁移（把无归属旧条目按标签/标题聚类归入集合）；
2. 同 key / 重复判定（原语义不变：同 key 同文本 duplicate、不同文本 conflict，且回执带所属集合）；
3. 集合决策：高相似（分值 ≥4）或中等相似（≥1.75）→ **复用**该集合追加条目，回执写明「归入记忆集合「X」（高/中等相似复用）」；低相似/无匹配 → 新建集合，标题=条目标题、标签=条目标签、正文=条目正文（截断）；
4. 显式参数：`collection`（标题，同名或相似则复用，否则以该标题新建）/ `collectionId`（必须已存在，否则报错并列候选）；
5. 输出新增 `collectionId/collectionTitle/collectionTier(high|medium|low|explicit)/collectionCreated`。
- 相似度 = 标题×4 + 标签×3 + 正文×1 的**加权重合率**（各项有界 0–1），所以阈值可解释、与标题长短无关。

**recall（需求④）**
- 两级：第一级 `matchCollections`（同一套 4/3/1 权重作用在集合三字段）给出命中集合与档位；第二级在「直接命中阈值 ∪ 命中集合内条目」中精选。
- 排序分 = 直接分（标题×4/标签×3/正文×1）+ 0.5×集合分（封顶 12），再乘时间衰减；只被集合上下文带出的条目要求集合本身 ≥ 高相似阈值，避免「集合一命中就把整集倒出来」。
- 返回：条目带 `collectionId/collectionTitle/collectionTags`，并新增 `collections` 数组（id/title/tags/score/tier）；`limit`、`topicSets` 与既有字段全部保留（旧调用/旧渲染不变）。
- 渲染（模型可见文本）：条目行尾追加「｜集合: X」，并附「相关记忆集合：…」提示。

**导出**：`memory_export` 按集合分节（`### 记忆集合：标题（标签：…）` + 集合梗概 + 条目），没有归属的条目落 `### 未归集`，条目总数不变（`ExportResult.collections` 报告集合数）。

**旧数据兼容**：`migrateFlatMemories` 只做加法——补 `collectionId` + 可能新建集合，绝不改正文/标题/标签；按标签 Jaccard / 标题 token 重合聚类；软删（superseded）条目不参与；已有同名集合则并入；**幂等**（第二次 0/0）。在 remember/recall/export 之前惰性触发。

**不动的边界**：`src/client/**`、`src/panel.ts`、`src/hub-sessions.ts`、`src/dispatch.ts`、`src/round-end.ts`、`src/prompt*`、`src/script-delegation.ts` 未改；`src/index.ts` 无需改动（工具注册路径不变）。

**测试**：`scripts/memory-collections-smoke.mjs`（新，6 项）由 core-smoke 调用并入其计数；mechanism-smoke 新增 2 项（工具契约 + 连续写入复用回归）。闸门：`pnpm typecheck` 0/0，`pnpm smoke` 全绿（core 15 / mechanism 93 / webui 33 / client-sim / capability 11 / workspace-scope 6）。

**遗留 / 集成轮接线**
- 面板与管理台仍以扁平列表展示记忆（不显示集合层级）——本轮按范围未改客户端；集合归属已在 API（panel listMemories 的条目带 `collectionId`，`/api/state` 的 memories 同样带）与 `memory_recall` 输出里可用，集成轮可加「按集合分组」展示。
- 面板/管理台创建的记忆不带 `collectionId`（写路径在 panel.ts/webui.ts，本轮禁改），它们会在下一次 remember/recall 时被惰性迁移归类。
- 迁移聚类是 O(n²)（n=当前工作区未归属条目数），当前量级（<100）无问题；条目量级很大时可在维护轮分批。

## 30. R22 集成收尾：三路合并 + 必要接线 + 全量闸门（2026-11-19）

三路并行分支（A 记忆集合 / B 面板 UI / C 会话生命周期）合入同一工作树后，本轮的集成工作：

**1. 审查结论（无互相覆盖）**
- 行尾：全部改动文件的 CRLF/LF 与 HEAD 一致（此前 A 轮曾把 `tools.ts`/`store.ts` 整文件转成 LF，已还原；本轮新增/改动均按文件原有行尾写入）。
- 无冲突标记、无重复函数定义；`git diff --numstat` 与各分支自报的改动规模一致。
- `pnpm typecheck` 双端 0 错（B 的 `ToolView` 扩展 ↔ 客户端 `ToolView` 字段、C 的 `HubSessionView.online` ↔ 宿主/管理台投影均已对齐）。

**2. 必要接线（本轮新增）**
- `src/web/app.js`（管理台中枢会话徽标）：`live` → 「运行中」，`online` → 「在线」，其余 → 「离线」（C 的 `online` 字段落地；避免 attached-idle 显示「离线」的矛盾）。
- `src/panel.ts`、`src/webui.ts`、`src/maintenance.ts` 的记忆写入路径调用 `resolveCollectionForEntry` 写 `collectionId`：面板/管理台新建记忆、自动抽取的事实记忆都会**立即复用相关集合**（需求⑤的完整闭环），旧条目仍由 recall/remember 的惰性迁移兜底。写路径在集合表缺失时降级为「不归属」，不阻断写入（显式指定集合时才报错）。
- `scripts/webui-smoke.mjs`：stub store 补 `memoryCollections` 表，并断言管理台新建记忆立即落集合（集合由条目标题派生）。
- 无需改 `src/index.ts`（工具注册路径不变；hub-role 提示里的「回执即结束本轮」已与 round-end 文案一致）。

**3. 闸门（顺序：typecheck → build → smoke，client-sim 校验新产物）**
`pnpm typecheck` 0/0；`pnpm build` 宿主 10 文件 / 539.73 kB + client 114.75 kB → wrap 112256 bytes；`pnpm smoke` 全绿：core 15 / mechanism 93 / webui 33 / client-sim OK / capability 11 / workspace-scope 6。
产物抽查：`memory_collections`（store/memory-collections chunk）、`collectionId`、`collectionTitle`、`resolveCollectionForEntry`、`online`（composite chunk）、`已派发，结束本轮`/`已续跑，结束本轮`（宿主）、`sm-dispatch`（4）、`sm-detail`（2）、`返回话题集页签`、`tool.detail.toggle`（client）。

**4. 遗留**
- 面板侧栏只有「运行中」绿点（无「在线」文案）：`HubSessionView.online` 已在宿主与管理台可用；面板若要显示「在线」徽标，是 `src/client/panel-page.tsx` 的一处字段映射（本轮未改客户端 UI）。
- 注入卡（prestep）仍用旧的 `recallMemories`（不带集合上下文）；要求只在 `memory_recall` 工具输出上，若要注入卡也带集合，需要把 `recallEntriesWithCollections` 接进 `prestep.ts`。
- 需中枢执行 `pnpm build` 后的插件重载 + 用户刷新 GUI；工作树未 commit/push。

## 31. R23 记忆整理：按「集合 + 条目」重新排布存量记忆（2026-11-19）

**问题**：R22 只把集合表与惰性迁移接通，存量集合是历史写入顺序/标签聚类自动长出来的：6 个集合、22 条记忆里有一个 12 条的大杂烩（`supermemory 记忆`）、`r8 记忆`/`写入 记忆` 这类轮次或占位名，以及 6 条自动抽取误抓的包装文本（「写结论性记忆」×2、并行组「本任务是…的一员」×2、续跑「本消息是被中断任务的续跑」×2）。

**方案**：数据计划 + 启动时一次性迁移（`src/memory-organize.ts`），不靠启发式重聚类。计划是显式表：5 个主题集合、12 条保留条目的最终标题/标签/正文、10 条删除/吸收（6 占位 + 4 近重复）与理由。合并条目保留双方事实（R18 完成+验收、git 凭据+仓库同步、集合匹配两条近重复）。

**为什么在 apply() 里做，而不是离线改 JSON**：storage-json 的 `single` 布局**内存权威**，每次写入整单元原子重写；宿主运行期间直接改 `~/.dsh/storages/supermemory.json` 会被下一次写覆盖（甚至更糟）。因此整理通过运行中的 storage domain 写，在插件加载（`src/index.ts` 的 `applyMemoryOrganize(store, workspaceKeyOf(PLUGIN_REPO_ROOT))`）时执行一次。

**安全守卫**：
- 标记：`meta` 行 `organize-<sha256(workspaceKey).slice(0,16)>`（key 也兼容 per-record 布局），版本号挡住第二次执行；
- 正文哈希：计划里每个会改写/删除的条目都带 `expectTextSha256`，正文被手动改过 → 保留原样并进冲突清单，绝不覆盖/删除；合并只有在 keeper 确实带上合并正文后才删被合并条目；
- 备份：首次写前把该工作区的 memories/memory_collections 全量快照写到 `DSH_HOME/storages/supermemory-backups/organize-v1-<ISO>.json`，写失败则整个 pass 中止；
- 兜底：计划外的新记忆按「中/高相似才归集，否则落到『其他结论（待归类）』」处理；扫描所有条目（含 superseded）补有效 `collectionId`，再删除旧集合，保证无孤儿；
- 改名保护：旧集合标题与计划不符（被人工改名）时保留该集合、不迁走其条目；
- 工作区限定：只整理插件仓库自身工作区，其他工作区/其他克隆不受影响（计划 id 不存在时 `nothing-to-do`，不建空集合）。

**结果（真实存储只读预演验证）**：22 条 / 6 集合 → **12 条 / 5 集合**（3/3/2/2/2），未归集 0、空集合 0；6 条占位包装文本删除，4 条近重复合并吸收（独有信息并入 keeper 正文）。

**工具**：`scripts/memory-organize.mjs` 对停止的宿主做只读预演（默认）或 `--apply --force` 离线写（先整文件备份，原子替换）；`--verify` 校验无孤儿/无旧集合。`/memory-organize [preview|apply]` 提供整理后报告与手动重跑；启动自动执行受标记保护。

**测试**：`scripts/memory-organize-smoke.mjs`（8 项，并入 core-smoke 计数）：计划形态、只读预演、完整执行、正文哈希冲突、幂等、合并安全、内容幂等、可重入。闸门：`pnpm typecheck` 0/0；`pnpm build` 宿主 10 文件 / 574.11 kB + client 112256 bytes；`pnpm smoke` 全绿（core 23 / mechanism 93 / webui 33 / client-sim OK / capability 11 / workspace-scope 6）。

**生效条件**：宿主改动 → 需中枢在 GUI/hub 对 `include:supermemory` 禁用→启用重载（分支内重载会自杀）；重载时整理自动执行，日志 Info 会打印备份路径与条目数。用户刷新 `http://127.0.0.1:62590` 后，面板里标题/标签已清理、条目数 12；集合层级在 `/memory-organize`、`memory_recall` 输出与 `memory_export` 分节中可见（面板仍为扁平列表，集合分组展示是 R22 遗留的可选后续）。

**回滚**：把备份 JSON 里的 `memories` / `memoryCollections` 两表写回（或 `--apply` 前整文件备份 `supermemory.backup-organize-*.json`）。工作树未 commit/push。

## 32. R28：派发改回卡片 / 能力时间戳与隔离（检索侧）/ 记忆集合写入与展示（2026-11-22）

用户四项需求：① 分支任务派发方式从「执行请求的卡片」被改成对话框，改回卡片；② 「固化能力」页签显示能力的增加时间与最后使用时间；③ 固化能力按工作区隔离——其他工作区的能力不被当前工作区检索和使用；④ 「记忆」页签改为记忆集合（集合=标题+标签+多条记忆；一条记忆只存一条内容，逐条内容以标签+详细内容结构存储；新记忆由大模型判断归入哪个集合还是新建集合）。

**并行三分支（同树、文件范围互斥）**：A=宿主能力（composite/schema/builtin-capabilities）、B=客户端（src/client/**）、C=宿主记忆（panel/tools/memory-collections/extract/maintenance/webui）。集成轮（本机）统一 typecheck → build → smoke，并用 scripts/dev-load.sh 武装新模块 URL 触发 HMR 重载生效。

### 32.1 需求①：派发改回卡片（B）

面板「中枢会话」页签的派发区本来就是卡片（composerView：任务文本/工作区/模式/模型/权限/话题集 chips/＋新话题集/开始对话/仅创建会话/Ctrl+Enter/就地回执）；残留的「对话框」是 shell 侧栏「新建会话」被 src/client/new-session.tsx 拦截后弹出的 sm-ns 选择层。本轮删掉该对话框：拦截命中后经 selectSuperPanel(ctx)（ctx.get('layout')?.selectPanel('supermemory')）打开面板，再经新增 src/client/open-dispatch.ts 的模块级广播信号让已挂载面板 setView({kind:'hub'})+setReceipt(undefined) 显示派发卡片。降级：拿不到 layout 服务/无 selectPanel 时**不** preventDefault——shell 默认新建会话继续，绝无死按钮；selectPanel  promise 拒绝回退 uiWorkspace.startSession()。仅对话框使用的 newSession.* locale 键已删（保留面板在用的 newSession.create）。

### 32.2 需求②：能力增加时间/最后使用时间（A 落库 + B 展示）

tool_memory 增加可选 createdAt（schema.ts，域版本仍 v1）：persistComposite/registerCapability 新建行 stamp，更新/升级经 ...r 展开保留原值，mergeBuiltinCapabilities 升级行缺值时按 spec.updatedAt ?? now 自愈；启动回填 backfillToolMemoryAttribution（rebuildComposites 内、先于合并注册）给旧行补 createdAt 与归属，幂等。最后使用时间本就在 entry JSON 的 spec.usage.lastUsedAt（bumpCompositeUse 持久化）。宿主 panel.ts 的 ToolView 增 createdAt，listTools 填 record.createdAt；客户端 capabilityDetail 与 capmeta 两处显示「增加时间/最后使用」（fmtTime：本地 YYYY-MM-DD HH:mm，缺字段 —）。

### 32.3 需求③：能力工作区隔离（检索侧补强，A）

R26 已有「列表过滤 + execute 门禁」，但宿主工具注册表进程全局——别的工作区的能力/序列对当前工作区的会话仍**可见**（检索得到）。本轮补检索侧门禁：宿主 ToolsService.register(definition, { when })（app.asar dsh-tools 0.2.2-rc.3 已核实：按 step 对每个可见工具调用 when(context)，false 不进 admitted set；抛错升级 ToolActivationError，故必须永不抛）。composite.ts 新增 compositeWhenGate(spec, rowWorkspaceKey)：从 context.agent.session.header.cwd 取调用方工作区，取不到/形状坏/抛错一律放行（与 execute 门禁同语义），取到走 capabilityAppliesToWorkspace；registerComposite 的 capability 与 sequence 两条注册路径都传。归属永不缺失：persistComposite 未显式传 workspaceKey 时从 signalKey 前缀 ws/<workspaceKey>/seq/ 推导（workspaceKeyFromSignalKey）。回填：无 workspaceKey 的行从 trigger 前缀推导写回（实测 tm-mwmbpmgo 回填为 F:\10-SuperMemory），无 createdAt 按 spec.updatedAt ?? now 补；均幂等、try/catch 不阻塞启动。

### 32.4 需求④：记忆集合（C 写入 + B 展示）

- **LLM 判定集合归属**：memory-collections.ts 新增 decideCollectionWithLlm——候选=本工作区 active 集合按相似度预排序（含 0 分行，上限 12、梗概截 200 字）+ 条目标题/标签/正文（截 400/48 字）；模型只返回 JSON {collectionId|createNew,title,tags,reason}，校验 id 必须在候选内、createNew 时 title 非空；任一不满足/解析失败/超时(20s)/无 llm/无 ctx → 静默降级到原启发式（行为与过去逐字一致）。resolveCollectionForEntry 增可选 deps；remember/createMemory/管理台创建/自动抽取四条写路径有 ctx 就传。回执 tier='llm' 时注明「模型判定」。
- **逐条原子存储**：新增 src/memory-split.ts（mayHoldMultipleFacts 零成本预判：<100 字或单行且子句<3 不调用模型；splitMemoryEntries 上限 5、组内去重、过 assessConclusion、标签回退）。memory_remember 与 panel.createMemory：N>1 时逐条走同 key 判重/冲突 + 各自集合归属，全部写入，回执「已拆分为 N 条…」+ entries[]；拆分后不沿用调用方 key。工具入参 schema 未变。
- **面板分组**：MemoryView 增 collectionId/collectionTitle/collectionTags（listMemories/hubState 投影，有归属才设）；记忆页签按集合分组（组头=标题+标签 chips+条目数；组序按组内最新 updatedAt 倒序；无归属进「未归集」组；无任何集合数据时退回原平铺）。搜索仍走宿主全量过滤，空组不渲染。
- **抽取净化**：extract.ts 的 CJK 双字滑窗改功能字切段取词（段 2–4 字、前 120 字内、最多 8 个；拉丁词最多 12 个）；DEFINITION_PATTERNS 主语需 ≥2 汉字或 ≥3 拉丁字符；跳过派发/续跑包装文本（「本任务是并行组」「原派发 dsp-」「branch-」）与纯命令行；requirements.ts 疑问句不再进需求表。存量垃圾记忆未清（防垃圾再生，不回清存量）。

### 32.5 数据契约（跨分支，字段名一字不差）

ToolView.createdAt?: number（listTools 填 record.createdAt）；MemoryView.collectionId?/collectionTitle?/collectionTags?（listMemories/hubState 填）。B 按契约编码并对缺字段兜底（—/平铺）。

### 32.6 闸门（集成轮实测）

pnpm typecheck 双端 0 错；pnpm build 宿主 10 文件 603.45 kB + client 110.67 kB（wrap 108146 bytes）；pnpm smoke 全绿：core 25 / mechanism 93 / webui 35 / client-sim OK / capability 12（+C9 when 门）/ workspace-scope 9（+W7a/b/c）。新增 scripts/__fixtures__/stub-node-modules（NODE_PATH 供 smoke 进程解析 @deepseek-ai/dsh-tools 桩，宿主运行时不经过它，勿删）。

### 32.7 生效方式与遗留

生效：pnpm build 后跑 scripts/dev-load.sh（lib/dev-<stamp>.js 新 URL + profile patch 原子武装，HMR 监视器重载；同 URL 重建对运行宿主不可见——ESM 按 URL 缓存）。重载实证：tool_memory 两行回填出 workspaceKey/createdAt。**用户需刷新 GUI 页面**拿新客户端产物（lib/client.js）。
遗留：① profile patch 里的 dev 插入在下次源码变更后需重跑 dev-load.sh，或跑 scripts/install-into-dsh.mjs 清回 bundle 形态并重启 DSH；② 管理台（src/web/**）本轮未加时间戳/集合分组（只做面板）；webui.ts 仅接了写入 deps；③ memory_toolize list 输出未透 createdAt（如需由集成轮补一行）；④ 存量垃圾记忆（R18 大杂烩、派发包装、命令行、疑问句）仍在，需 /memory organize 或手动清理；⑤ when 门禁依赖宿主 register 的 options.when——若将来宿主换旧签名会退化为只有 execute 门禁；⑥ 拆分写入最坏 1+5 次模型调用，慢模型下面板保存可能等秒级。

## 33. R29：「新会话」点击必须立即产出中枢会话（2026-11-23）

### 根因（两个入口都不创建会话，且都「无可见效果」）

R28（`b7a88d5`）把 shell「新建会话」拦截后弹出的选择对话框删掉，改成「打开 SuperMemory 面板 + 广播 `open-dispatch` 信号切到中枢页签」——**点击不再创建任何会话**：

- shell 侧入口：`src/client/new-session.tsx` 的 capture 监听 → `selectPanel()` → `broadcastOpenDispatch()`；面板本来停在中枢页签时，点击的唯一效果是「切回中枢页签」，视觉上是零变化。
- 面板侧入口：`src/client/panel-page.tsx` 左栏「＋ 新中枢会话」按钮的 onClick 只有 `setView({kind:'hub'}); setReceipt(undefined)`——同样不创建会话。

即：两个「新会话」入口在 R28 后都退化成「切页签」，用户看到的「点击无效」是这个回归的直接表现（不是按钮没绑定事件）。

### 修法：点击即创建（默认值直接落库），回执就地展示

- `src/client/new-session.tsx`（重写）：capture 命中 shell 的全局「新建会话」控件后 —— 先解析当前工作区，再 `preventDefault + stopPropagation`，`selectPanel()` 打开面板，然后立刻调用宿主 `api.createHubSession(workspace, {}, '')`；成功则把回执 `{id, message, kind:'hub'}` 交给面板（`publishHubReceipt`），面板未打开时直接 `openSession(id)` 兜底；失败则发一条只有文案的回执（`id:''`，面板不渲染「打开会话」）并在面板打不开时 `startSession()` 兜底。
  - 命中条件：aria-label / title / textContent 匹配「新建会话 / 新会话 / 新对话 / New session…」；**排除**工作区行自己的「在“X”中新建会话」动作（overlay 看不到那一行的 X，拦截会把会话建到当前主视图工作区，语义错误，保留 shell 原行为）。
  - 无 api / 无工作区 / 标签被上游改名：**不拦截**，shell 自己的新建会话流程照常（永不出现死按钮）。
- `src/client/open-dispatch.ts`（重写）：`subscribeOpenDispatch/broadcastOpenDispatch` 换成回执通道 `publishHubReceipt / subscribeHubReceipt / takePendingHubReceipt`。面板常常在宿主调用返回后才挂载（`selectPanel` 是异步生效），所以没有监听者时回执进入 `pending`，下一次挂载**恰好消费一次**——这个 pending 槽就是「修复点击无效果」的关键，避免回执丢失。
- `src/client/panel-page.tsx`：
  - 订阅回执（并立即 drain 一次 pending，闭合「挂载/发布」竞态）：收到即切中枢页签 + 就地回执卡（文案 + 会话 id + 「打开会话」）+ 刷新左栏。
  - 左栏「＋ 新中枢会话」按钮改为调用新的 `createHubNow()`：直接 `createHubSession(launchCwd, {}, '')`，成功即回执，失败写错误条；按钮在创建中 disabled（防连点）。
  - 回执卡：`id` 为空（失败回执）时不渲染「打开会话」。
- `src/client/index.ts`：恢复 `resolveCwd`（主视图会话 cwd → 第一个工作区），新会话入口 inject 从 `{selectPanel}` 扩为 `{api, cwd, selectPanel}`；`selectSuperPanel` 优先读 `ctx.layout`（shell 自身插件的写法），回退 `ctx.get('layout')`。

### 默认值取舍（需求②：不再提供选项）

| 维度 | 默认 | 理由 |
|---|---|---|
| 工作区 | 当前主视图会话的 cwd，回退第一个打开的工作区 | 与面板/派发卡的工作区单一来源一致；解析不到就不拦截，交给 shell 的工作区选择页 |
| Agent 模式 / 模型 / 权限 | 不传 options → 宿主默认（default preset / 默认路由 / 默认权限） | 「默认」= shell 的默认，不臆造 |
| 话题集 | 不绑定（纯中枢会话） | 中枢会话按定义不属于任何话题集；派发时派发卡仍按 sticky/自动匹配选集 |
| 首条消息 | 空 | 「新会话」= 先建会话；打字在会话里进行，不在弹窗里先填 |

中间选择步骤：R3–R27 的「中枢会话 / 话题集会话」对话框在 R28 已删除，本轮不再恢复；`NewSessionChoice` 只做拦截、渲染 null。

### 闸门与测试

- `pnpm typecheck` 双端 0 错；`pnpm build` 宿主 10 文件 603.45 kB、`lib/client.js` 115.14 kB → wrap **112508 bytes**；`pnpm smoke` 全绿：core 25 / mechanism **94** / webui 35 / client-sim OK / capability 12 / workspace-scope 9。
- 新增回归：`scripts/client-sim-smoke.mjs` 对**构建产物**断言新会话入口必须 inject `api.createHubSession` + `cwd` + `selectPanel`（R28 只注入 selectPanel 正是本 bug）；`scripts/mechanism-smoke.mjs` 新增 R29-1 断言回执通道「无监听者留待下次挂载 / 只消费一次 / 退订后回到 pending」。

### 生效步骤（需中枢执行）

1. 中枢重载插件（`include:supermemory` 禁用→启用，或 `scripts/dev-load.sh` 武装新模块 URL + HMR）；分支内重载会自杀，本轮未做。
2. 用户刷新 GUI（当前 http://127.0.0.1:51913）。
3. 验证：点侧栏「新建会话」→ 面板打开并出现回执「已创建中枢会话。」+ 会话 id + 「打开会话」，左栏/侧栏列表立即多一条「新会话 · xxxx」；面板左栏「＋ 新中枢会话」同样立即建会话。

---

## 34. R29 收尾：记忆清理 + 重载机制修正（2026-11-23）

### 34.1 记忆清理（用户需求③）

- 范围：仅 `workspaceKey = F:\10-SuperMemory`；存储 `~/.dsh/storages/supermemory.json`（单文件 JSON，顶层 `{unit,global,tables}`，无校验和）。
- 删除：requirements 40 条（全是任务提示词碎片/已完成残留/元指令片段）、memories 1 条（派发任务抽取碎片 `mem-mws0s74i`）、topicsets 2 个（`ts-mwl4q67c`/`ts-mwm1r5xl`，`F:\10-Su` 截断路径残根）；清 2 条旧 routing 的 `activeTopicSetId` 悬空引用。
- 保留：12 条正式记忆、5 个集合、6 个话题集、episodes/signals/dispatches/questions 等历史表；其他工作区（07-WeChatTool/08-ERP/ProductManage/ceshi）未触碰。
- 备份：`~/.dsh/storages/supermemory-backups/manual-cleanup-r29-2026-11-22T16-05-38-718Z.json`。
- 脚本与报告：`memory-cleanup-20261122/`（decisions.json / apply-cleanup.mjs dry-run+写入 / patch-insert.mjs / REPORT.md）。
- 已知来源：`src/maintenance.ts` 的 `extractRequirements` 会把分支任务提示词里的「必须/需要/待办」抽成需求——未来派发仍会产生同类碎片（规则保守、无 LLM 判定，属设计取舍）。

### 34.2 重载机制修正（重要，推翻历来笔记的说法）

- `cordis.patch.yml` 里 dev-load.sh 写的 `- insert: id: supermemory` 会**遮蔽**基础条目 `- id: supermemory / name: dsh-supermemory`（profile 的 node_modules/dsh-supermemory 是指向源码仓库的符号链接）。
- insert 存在时 `include:supermemory` 报 `unaddressable`，**plugin_manager 禁用/启用会失败**（历来「plugin_manager 禁用→启用重载」的说法只在 insert 被移除后成立）。
- 原子移除 insert 后：watcher 实时用基础条目重新激活（加载仓库当前构建），条目变为可管理（出现 patchId），此时 plugin_manager `set_plugin include:supermemory enabled=false/true` 才是可靠重载。
- ESM 按 URL 缓存：同 URL 重建不生效；要加载新构建要么武装新 URL（`scripts/dev-load.sh` 的 `lib/dev-<stamp>.js`），要么让基础包入口重新导入（本次即走这条）。

---

## 35. GitHub 同步与双远程同时推送配置（2026-11-23）

### 需求与结果

- 新增远程 `github = https://github.com/FrogMoo/SuperMemory.git`；`git push github main` 成功（exit 0）。GitHub 原为空仓库（`git ls-remote` exit 0 且无任何 ref，无历史冲突、**未使用 force**），推送后 `refs/heads/main` = ea28c78（R29 提交）。
- `origin` 保持 Gitee 为唯一 fetch URL（pull / rebase / 跟踪分支不变），新增两个 push URL：**GitHub（首位）+ Gitee**。`pnpm git:sync` 里的 `git push origin main` 一条命令自动双推，**scripts/ 零改动**（.sh 用 `git push "$REMOTE" "$BRANCH"`，不硬编码推送目标；.mjs 只是 bash 启动器）。
- 顺序取舍（git 2.55.0 实测）：多 push URL 时**首个失败即中止、不尝试后续 URL**。若 Gitee 排首位，「Gitee 故障 → GitHub 也收不到提交」；故 GitHub 排首位——Gitee 故障期 push 仍落 GitHub（整体 exit 非 0、Gitee 报错可见）。

### 环境突变（需用户后续处理，已上交中枢）

- 内网 Gitee 服务器 2026-11-22 晚被重置：主机可达（curl 根路径 HTTP 200），但旧账号 `旧帐号名` 与仓库 `旧帐号名/SuperMemory` 均不存在（仓库 URL 404；`git ls-remote origin` 报 `remote: user does not exist`）。GCM 中同邮箱（112***@qq.com）账号已由用户重新注册为 **旧帐号名 B**（API `/api/v1/user` 实测 id 8、created 2026-11-22T19:18），仓库搜索 `SuperMemory` 返回空。
- 影响：Gitee 重建前 `git fetch/push origin`、`pnpm git:sync` 全部失败（脚本第 2 步 fetch 即 exit 1）；GitHub 侧不受影响。
- 处置：按任务约束保留 origin 主远程与 URL 不变、**未在 Gitee 侧自动建仓**（外部服务变更，交用户裁决）；恢复方法与完整命令写进 docs/git-sync.md §4.6。

### 同步改动

- docs/git-sync.md：新增 §4.6（双远程配置形态、顺序即韧性、Gitee 现状与恢复命令、实测记录表）；头部推送说明、§3 步骤 6、§7.6 同步补充。
- src/builtin-capabilities.ts：git-sync 能力 v3→v4（description 增加双远程推送目标与 Gitee 现状；changelog 记录原因），随后 memory_toolize refresh-builtin 应用。
- 前置提交：工作区遗留的 R29 改动（9 文件，+931/−550）按 conventional 风格提交为 ea28c78（未跟踪目录 memory-cleanup-20261122/ 为一次性清理脚本，未入仓库）。
- **离线改存储的安全流程**：patch 移除 insert（或 plugin_manager 禁用）→ 插件卸载、存储域关闭 → 编辑 `supermemory.json` → 重新启用/武装 → 自动重读。R29 记忆清理即按此流程执行并验证（memory_topicsets 残根消失、memory_recall 正常）。

---

## 36. R30-B：中枢-分支协同（会话管理 / 标题标签 / 检索路由 / 回送）（2026-11-23）

### 36.1 需求③：中枢会话不属任何话题集、管理全部话题集、查看全部分支会话

- **③.1 验证（防回归，无代码改动需要）**：`createHubSession`（panel.ts）与 shell「新建会话」（client/new-session.tsx → 同一 api）只建裸会话 + 命名 + 挂工作区，**不写任何话题集成员**（mechanism-smoke 新增 R30-B4 断言 + 临时脚本实测 store.topicsets 成员数不变）；`listHubSessions`/`isHubSession` 恒排除 `branch-*`/`fork-*`（前缀是静态事实，成员行缺失时也能判），root 成员仍是中枢（R19 设计，hub-set 徽章不变）。
  - **假设（写入汇报）**：「hub-role 会话不出现在任何话题集成员列表中」按「**普通中枢会话不会被任何写路径自动加入话题集**」实现与验证；R19 的 root 成员模型（话题集自己的会话 = 中枢，带「话题集」徽章）是有意设计且被 R19 冒烟锁定，未改。
- **③.2 全部话题集**：panel 新增 `listAllTopicSets(cwd)`（活跃 + 归档，`TopicSetView.status` 透出生命周期，活跃在前 + lastActiveAt 排序）；面板中枢页签新增「全部话题集」卡（标题/标签/会话数/在线数/模型/归档徽章 + 行内创建入口 + 点击进详情，标签编辑在既有详情页）。`listTopicSets`（话题集页签）保持只看活跃。管理台话题集页早已含归档与增删改，无需改。
- **③.3 全部分支会话**：panel 新增 `listAllBranches(cwd, topicSetId?, limit?)`（跨话题集，读 `listWorkspaceBranches` 持久台账投影，可按集筛选）；面板中枢页签新增「全部分支会话」卡（筛选下拉 + 标题/标签/状态/共享/组/所属话题集/最后活动/派发次数）；管理台「中枢会话」页新增同一把话题集筛选（`state.branchFilter`，本地过滤）。

### 36.2 需求④：分支会话标题/标签明确化

- **DSH 事实（dsh-doc skill + 源码核实）**：会话**原生支持标题**（`ctx.sessionTitle.rename` → log-only `session/title` 事件，title.ts 已用）；**原生不支持标签**——dsh-session / dsh-session-title 源码无 tags/label/category 字段，会话 header 是不可变创建头。标签因此落在**派发记录**上：`schema.ts` 的 `dispatches` 新增 `title`（默认 ''）与 `tags`（默认 []），v1 介质兼容（R30 前的行读作空）。
- **新模块 `src/branch-meta.ts`**：`branchTitleFor`（任务首行、去标记、48 字 … 截断）、`branchTagsFor`（话题集标签 + 轮次令牌 `R30`/`R30-B` + 任务性质 `验证` + 能力档位，去重、≤8、每项 ≤24 字）、`roundTokensOf`、`latestBranchMeta`（branchSessionId → 最新派发的标题/标签）。
- **写入点**：`dispatch.ts` dispatchOne 落 title/tags（含 `kind` 透传）；`recordGroupFailure` 同样落（失败成员也保持同一身份词表）；`resume.ts` 续跑把原行标题/标签带前进（原行没有则按任务重算）。
- **读模型**：`hub-branches.ts` 的 `HubBranchView` 新增 `tags`；标题取「最新**非空**显式标题 → 成员标题 → 任务摘要」（标题为空的旧行不会擦掉已有标题）；`renderHubBranchesCard` 行内带 `标签 a / b`。三个表面统一：中枢注入卡、面板分支行（hub 卡 / 全部分支卡 / 话题集详情成员行）、管理台（中枢会话分支行 + 话题集成员表新「标签」列）。
- 宿主会话标题规则不变（`<话题集> · <任务首行>`，title.ts）——GUI 侧栏无回归。

### 36.3 需求⑤：每次对话的检索路由

- **⑤.1** `index.ts` HUB_ROLE_TEXT 增加四步路由：① recall 卡的相关记忆 → ② 列出/匹配话题集 → ③ 按话题集检索其下分支（标题/标签/状态/最后活动，注入卡已带出）→ ④ 才决定复用（continue/auto）或新建（new）；命中话题集时派到该集，不重新检索、不另起炉灶。
- **⑤.2** `prestep.ts`：注入卡在原有「本会话拉起的分支」之后，追加本轮 recall **命中话题集**的分支段（≤2 个集、每集 ≤4 行，读 store 既有台账，无额外宿主调用）；卡文案改为「标题/标签/状态/话题集/共享」。

### 36.4 需求⑥：分支记录唤醒其中枢会话并完成后回送

- **链路核实（无需改）**：`observe.deliver` 的投递目标是**派发记录里的 `hubSessionId`**（不是「当前中枢」）；组 relay 取 `members[0].hubSessionId`（一个组由一个中枢的一次派发产生，成员同源）；`flushObserve` / `settleInterruptedDispatches` / `reconcile` path2 / resume 通知全部从台账解析 hubSessionId；`resumeDispatch` 用 `exec.agent.id ?? record.hubSessionId`（续跑由中枢发起，回送调用方，缺省回落到记录）。hubSessionId 随派发记录持久化，分支重启后由台账恢复（branch-restore 只 attach 不 dispose），interrupted 成员的组收敛 R19 已处理（本轮未动，防回归）。
- **补齐点**：`script-delegation.ts` 的派发首条消息新增 `中枢会话：<id>（派发记录与 relay 回送目标都是这个 id…）`（dry-run 不带 id，R18 契约为 `!includes('分支会话：')` 保持）；`resume.ts` 的续跑消息同样点名中枢会话。

### 36.5 闸门与并发

- `pnpm typecheck`（宿主 + 客户端）双 0 错；另跑 `node scripts/mechanism-smoke.mjs`（98 项全绿，含新增 R30-B1/B2/B3/B4）与 `node scripts/webui-smoke.mjs`（35 项全绿）。**未跑** `pnpm build` / `pnpm smoke` / 未重载插件（分支内禁自杀）。
- 并发：R30-A 同时改 schema.ts 记忆表、panel.ts 记忆方法、panel-page.tsx 记忆页签、store.ts/tools.ts/memory-organize.ts/webui.ts（记忆版本化）；本次只碰派发/会话相关表与 hub/branch/话题集列表方法，双方区域不重叠（typecheck 双 0 即共存证据）。

---

## 37. R30-A：记忆版本控制 + 面板记忆两级页（2026-11-23）

对应六项需求中的 ①记忆版本控制、②面板记忆页签只展示记忆集 + 下钻条目页。与 R30-B（§36）并发：本次只改记忆相关表/方法/页签区域，R30-B 只改派发/会话/话题集列表，双方区域不重叠（`pnpm typecheck` 双 0 错即共存证据）。

### 37.1 需求①：记忆版本控制（就地更新 + 升版 + 历史归档）

- **数据模型（schema.ts）**：`memories` 新增 `version`（默认 1，旧介质读时补齐，域保持 v1）；新表 `memory_versions`（`workspaceKey / memoryId / version / title / text / tags / collectionId? / updatedAt / changeType(create|update|migrate)`）。store.ts 注册 `memory_versions` 域表并暴露 `memoryVersions` 访问器。字段命名假设：历史行标签用 `tags`（任务书字段名）、工作区键用 `workspaceKey`（全仓库 D4 约定，非任务书字面的 `workspaceId`）。
- **新模块 `src/memory-versions.ts`（唯一读写入口，模式参照 questions.ts）**：
  - `createMemoryVersioned`：新建 v1 并归档一条 v1 历史（changeType `create`）；
  - `updateMemoryVersioned`：就地更新 title/text/tags/集合，`version+1`，并把新版本整体归档（changeType `update`）；内容（正文/标题/标签/集合/key）完全相同 → 幂等 `unchanged`，不升版不写历史；记忆不存在/跨工作区返回 undefined；
  - `memoryHistoryOf`：一条记忆的全部版本（按版本号升序，最后一条即当前版本）；
  - `findMemoryByKey`：同工作区 active 且 key 相同的行（同 key 更新判定）；
  - `migrateMemoryVersions`：惰性迁移——给「没有任何历史行」的旧记忆补一条 v1 历史（changeType `migrate`），不改写正文/标题/标签/集合，按 memoryId 判重所以幂等，可像 `migrateFlatMemories` 一样在 recall/remember 前调用；
  - 兼容：历史表缺失（旧介质/测试替身）时写路径退化为「只改 memories 行」、读路径返回空历史，与 questions.ts 的容错同一套；`memoryVersionsSupported` 供 UI 说明降级原因。
- **写路径全部收口到版本化入口（不允许绕过）**：tools.ts `memory_remember`、panel.ts `createMemory`/`updateMemory`、webui.ts `memory/create`+`memory/update`、maintenance.ts 自动抽取 `rememberFact`、memory-organize.ts 整理引擎（条目改写 + 集合迁移两处）。
- **memory_remember 行为变化**：同 key 且内容不同 → 就地更新 + 升版，回执 `status:'updated'` + `version` + 文案「已更新到 vN（旧版本已归档，可用 memory_history 溯源）」；同 key 同内容 → `duplicate` 幂等（不升版）；无 key → 新建 v1（`version:1` 透出）。**取消**旧的「同 key 不同内容返回 conflict 交用户裁决」。集合归属仍按 R22 相似度/R27 模型判定，集合变更记入历史版本。
- **新工具 `memory_history`**：入参 `key` 或 `memoryId`（二选一）+ 可选 `limit`（默认 20），返回 `memoryId / title / currentVersion / versions[{version,updatedAt,title,tags,text,changeType,collectionId?}] / total` + 人读文案；旧记忆首次查询会先惰性补迁移再读。
- **memory_recall**：只返回当前版本，输出 items 增补 `version` 字段（仅 memory 类条目），描述里说明历史用 memory_history 溯源。
- **迁移策略**：不写一次性迁移脚本——`migrateMemoryVersions` 在 recall/remember/memory_history 读取前惰性执行（幂等、按 memoryId 判重），旧数据零丢失（正文/标题/标签/集合原样，只补历史行）。

### 37.2 需求②：面板记忆页签两级页

- **panel.ts 新远程方法（+ PANEL_DESCRIPTORS，client/remote.ts 同步声明，mechanism-smoke 的 id/参数契约 parity 保持）**：
  - `listMemoryCollections(cwd)`：集合卡片统计（id/title/tags/summary/count/latestUpdatedAt/status/时间戳）；未归集是 id 为 `''` 的虚拟卡片（旧数据不丢），按最近更新倒序；
  - `listMemoriesByCollection(cwd, collectionId, query?, limit?)`：一个集合内的全部条目（标题×4/标签×3/正文×1 打分过滤），`MemoryView` 增补 `version`；
  - `getMemoryDetail(cwd, id)`：`{ view, versions[] }`（当前字段 + 历史版本，无历史表时只有当前版本）。
- **panel-page.tsx**：View  union 新增 `memory-collection` / `memory-detail`；「记忆」页签（第一级）只展示记忆集卡片（标题/标签 chips/条目数/最近更新 + 按标题/标签搜索）与既有的新建记忆表单；点击卡片 → 第二级（面包屑 + 返回 + 集合内条目，行带 `vN` 徽标，点击行进详情）；点击条目 → 第三级详情（完整正文、当前版本徽标、key/来源/集合元信息、编辑/停用/删除、历史版本列表可逐条展开）。tabActive 把两个下钻视图归到「记忆」页签；工作区切换清空两级数据。
- **locales.ts**：新增 `memory.collection.*` / `memory.detail.open` / `memory.back` / `memory.updated` / `memory.history.*`（zh + en 两套）。
- **管理台（webui.ts + src/web）**：`buildState` 增补 `memoryCollections`；新路由 `POST /memory/history`（ws + id → versions）；app.js 记忆区改两级导航（集合卡片 → 集合内条目 → 详情），条目行带 `vN` 徽标，详情页可展开历史版本（`state.memHistory` 缓存，编辑保存后作废）；编辑保存 toast 带新版本号。
- **面板/管理台编辑均走版本化更新**：保存后回执「已更新到 vN」；内容无变化时明确「未升版」。

### 37.3 闸门与并发

- `pnpm typecheck`（宿主 + 客户端）双 0 错。
- 另跑（不写 dist 的单测脚本）：`core-smoke` 25 项、`mechanism-smoke` 98 项、`webui-smoke` 35 项全绿（webui 日志可见 `webui updated memory … -> v2`）；`memory-collections-smoke` 的 conflict 纯函数断言未动（`findMemoryConflict` 保留原语义，只是 remember 不再走 conflict 分支）。
- **已知既有失败（非本轮引入，需中枢安排修复）**：`capability-smoke` C3 与 `workspace-scope-smoke` W5 失败——`src/builtin-capabilities.ts` 的 git-sync 能力 v4 `description` 超过 `buildCapabilitySpec` 的 500 字上限，`mergeBuiltinCapabilities` 播种静默跳过（`report.seeded=[]`），导致「内置能力播种/rebuild 注册」计数差 1。该文件本轮未改（R29 遗留）。
- 未跑 `pnpm build` / `pnpm smoke` / 未重载插件（分支内禁自杀；集成轮统一跑）。

---

## 38. Gitee 恢复：帐号/仓库重建与双远程推送复原（2026-11-23）

用户裁决：由分支代劳重建内网 Gitee 仓库，用新帐号恢复「两方仓库同时提交」。凭据只进 Windows GCM（stdin approve）与一次性临时 curl 配置文件（/tmp，用完即删），不落仓库、不进汇报/记忆。

### 38.1 服务器真相（与上轮判断不同，需修正既有笔记）

- 该内网服务实例是 **Gitea**（`/api/v1/...`；`/api/v5/user` 返回 Not found），不是 Gitee。
- **帐号是「改名」不是「重建」**：旧 `旧帐号名` 已更名为 **`Zry`**（`GET /api/v1/user`：id 1、is_admin、邮箱 437***@qq.com）；上轮看到的 `旧帐号名 B`（id 8）是服务器切换中间态的短暂帐号，已不复现。
- **仓库 `Zry/SuperMemory` 已存在且非空**（id 17、`private:true`、默认分支 main；恢复时 `refs/heads/main` = `19032bb`，即 R28 之前的历史快照）——因此**没有建仓**（API 建仓跳过），推送是快进。旧路径 `旧帐号名/SuperMemory` 对 `/info/refs` 返回 307 跳转到新路径（Gitea 改名重定向）。
- 上轮「仓库 404 / user does not exist」的结论作废：那是切换中间态。

### 38.2 凭据的坑（本轮最有价值的发现）

本机 git 2.55.0.windows.3 的 http 传输向凭据助手发送 **`host=zrynas.7766.org:8418`**（端口嵌在 host 字段、无单独 `port=` 行），而 `git credential approve/fill` 常用 `host=<主机>`+`port=<端口>`——**两者是不同的键**。只按后者写入时 `git credential fill` 显示新帐号，真实 http 请求仍命中旧键的旧帐号（`remote: Repository not found` / `Authentication failed`）。
修复：嵌入端口键与 host+port 键**各 approve 一次**新凭据，并 reject 掉嵌入键上的旧条目（该键上还清出一个 GCM 占位 `OAUTH_USER`）。排查手法：`GIT_CONFIG_NOSYSTEM=1 HOME=<临时目录> git -c 'credential.helper=!<记录脚本>' ls-remote <url>`（绕开系统级 GCM helper 抢先返回），助手输入输出落临时文件、口令脱敏、用完即删。已写进 docs/git-sync.md §4.4/§4.6。

### 38.3 remote 与推送（实测）

- `origin` fetch URL → `http://zrynas.7766.org:8418/Zry/SuperMemory.git`；push URL 两项：GitHub（首位）+ 新 Gitee URL（旧 `旧帐号名` push URL 已删）。`github` 远程不动。
- `git push origin main`：GitHub `Everything up-to-date` + Gitee `19032bb..2c4b898 main -> main`，整体 exit 0——**双远程推送恢复**。
- 三方一致：本地 HEAD = `origin/main` = `github main` = `2c4b898`；`git push --dry-run origin main` 双路 Everything up-to-date。

### 38.4 闸门与未决

- `pnpm git:sync` **未端到端实跑**：工作区有 R30-A/R30-B 的未提交代码改动（归各自轮次，分支不代提交），脚本第 1 步即 exit 2（设计行为：不 stash 不自动提交）。已用 `--dry-run` 与手工 fetch/push/ls-remote 完成等价验证；代码提交后即可正常跑。
- 另注意：`scripts/git-sync-push.sh` **本身没有 typecheck/smoke 闸门**（只做 工作区检查→fetch→rebase→push→ls-remote 核对），派发单里「会触发 typecheck/smoke 闸门」的说法与实际脚本不符，以脚本为准。
- **待中枢处理的后续**：`src/builtin-capabilities.ts` 的 git-sync 能力 v4 description 仍写着「Gitee 重建前全部失败」（已过时），且超过 500 字上限导致内置能力播种被静默跳过（capability-smoke C3 / workspace-scope W5 失败的根因）。建议后续一轮：description 改短并更新为「Gitee 已恢复（Zry/SuperMemory）」升 v5 → 中枢 `pnpm build` + 插件重载 + `memory_toolize refresh-builtin`。分支内不重载（禁自杀）。
- 本轮提交只含文档（`docs/git-sync.md` + 本小节）；DEV-NOTES.md 同时带入 R30-A/R30-B 的文档小节（§36/§37，代码改动仍未提交，归各自轮次）。

---

## 39. R30 集成轮：全量闸门 + git-sync 能力 v5 修复 + 一次性提交（2026-11-23）

### 需求与结果

- R30-A（§37 记忆版本控制 + 面板记忆两级页）与 R30-B（§36 中枢-分支协同③-⑥）终态后，本轮把全部改动合并收口：一次提交（含 `lib/` 重建产物——插件经 profile 符号链接从仓库加载，宿主入口 `lib/supermemory.js` URL 稳定、按内容哈希重新导入新 chunk，重载后生效），**未推送、未重载**（中枢负责）。
- `memory-cleanup-20261122/`（R29 遗留本地清理报告）按约定留作未跟踪，未入库。

### 既有失败根因修复：git-sync 内置能力 v4→v5（§38.4 待办的兑现）

- 根因：v4 描述 **725 字**超过 `buildCapabilitySpec`（src/composite.ts）的 **500 字**上限 → `mergeBuiltinCapabilities` 静默跳过播种（`report.seeded=[]`）→ capability-smoke **C3** 与 workspace-scope **W5** 失败、内置能力计数差 1。该文件 R30 两分支都未改（R29 遗留）。
- 修法：version 4→5；描述压回 **499 字**并更新为现状——双远程推送（origin push = GitHub 首位 + Gitee `Zry/SuperMemory`，fetch/pull 只走 Gitee）、凭据走仓库本地 GCM（helper=manager）、`GIT_TERMINAL_PROMPT=0`、Gitea 2026-11-22 晚重置后已恢复（帐号改名 `旧帐号名→Zry`，非重建）、凭据键坑与恢复流程指向 `docs/git-sync.md`；changelog 记录 v5 原因（超限被静默跳过 → 压缩 + 更新现状）。
- 修复前后实测：C3 `AssertionError: actual [] expected ['sm_composite_git_sync_supermemory']` → `ok - C3 内置播种：空库播种+落工作区+重启重建拾取+幂等`；W5 `rebuild 注册全部活跃行（含播种的内置能力）: 3` → `ok - W5 重启重建带行级归属；内置播种落 scope 工作区且幂等`。

### 闸门（全绿，按序）

- `pnpm typecheck`：宿主 + 客户端双 0 错。
- `pnpm build`：宿主 10 文件 642.91 kB（含新 `lib/memory-versions-*.js` chunk）+ client 134.12 kB（wrapped 130818 bytes）；`INEFFECTIVE_DYNAMIC_IMPORT` 为既有提示非错误。
- `pnpm smoke` 六套件：core 25 / mechanism 98（含 R30-B1–B4）/ webui 35 / client-sim `SIM SMOKE OK` / capability 12（C3 转绿）/ workspace-scope 9（W5 转绿）。
- 提交后待中枢：`pnpm build` 已生成新 `lib/`，重载插件 + `memory_toolize refresh-builtin` 后 store 里的能力行才升到 v5（分支内禁重载）。

---

## 40. R31：中枢会话具体标题 + 分支/中枢徽标常显（2026-11-23）

对应用户三项 GUI 需求（①中枢会话名称 ②③徽标常显 + 中枢徽标），与 R30 同批文件串行做完。

### 40.1 需求①：中枢会话名称从「新会话」变成具体标题

- **生成路径**：`src/panel.ts` `createHubSession` 的标题由 `'新会话 · ' + id4` 改为 **`'SuperMemory 中枢 · ' + id4`**（后缀保留：多个中枢会话在侧栏要靠它区分）。标题生成函数 `hubSessionTitle(sessionId)` 与新前缀常量 `HUB_TITLE_PREFIX` 落在 `src/hub-sessions.ts`（与 `HUB_ID_PREFIX`/`isPluginBranchId` 同处，生成与迁移共用一份）。
- **一次性迁移**（新模块 `src/hub-title-migration.ts`，模式参照 title-migration.ts）：
  - 枚举走宿主 `sessionQuery.listSessions()`（缺失时退 `ctx.sessions.list()`；两者都没有 → `no-host` 且**不写标记**，下次启动重试）；
  - 候选 = 无 `parentSession`、`origin !== 'subagent'`、非插件 `branch-*`/`fork-*` id（分支永远不当中枢改名）；
  - 标题先批量读（`readTitleSnapshots`，退逐条 `currentSessionTitle`），只对**仍匹配 `^新会话 · `** 的落计划；apply 前再用 `currentSessionTitle` 复核一遍——**用户手动改过的一律不覆盖**；
  - 改名走 `applySessionTitle(..., { force: true })`（与生成路径同一宿主写入）；
  - 标记：`meta` 行 `hub-titles`（schema 的 meta 增 `hubTitlesMigrationVersion`/`hubTitlesMigratedAt`——meta schema 会剥掉未声明键）。**有 pending（会话尚未 attach，outcome `none`）时不写标记**，下次启动自愈续跑，不做成一锤子丢失。
- `index.ts` 启动处在 `migrateTruncatedTitles` 之后调用（best-effort，失败只 warn）。
- 未动 `title.ts` 的 `TITLE_FALLBACK`（话题集成员命名回退）与 `hub-sessions.ts` 的 `fallbackTitle`（面板降级回退）——前者是无后缀的裸「新会话」，与旧中枢标题的 ` · id4` 不撞。

### 40.2 需求②③：徽标常显 + 中枢徽标

- **根因（宿主 app.asar 源码核实）**：徽标原挂 `sidebar.session.row.leading`，宿主 Rows.tsx 对该 cell 的门控是 `!row.archived && !row.blank && (showStatus ? <SessionStatusDots/> : renderSlot(...))`，`showStatus = 主状态非 idle`——会话一运行徽标就被状态点挤掉（用户说的「运行中隐藏」）。
- **改法（纯插件侧）**：`src/client/index.ts` 的 slot 从 `leading` 改为 **`sidebar.session.row.trailing`**（order 30 不变）。trailing cell 只受 `!row.blank` 门控（时间戳 + slot + pin 指示都在 `{!row.blank && …}` 里），运行/审批态都渲染；asar 内无其他包注册该 slot。
- **kind 规则**（`src/panel.ts` `sessionBadge()`）：成员（fork 或 branch-* id）→ `branch`；root 成员 → `hub-set`；**非成员按 id 形状**——插件 `branch-*`/`fork-*` → `none`（刚从 mint 出来还没入集的分支不徽标，避免误徽成中枢）；宿主 `session-*` → `hub`（新增渲染）；其余 → `none`（新增 kind，显式「无徽标」而非旧的兜底 hub）。
- **组件侧**（`src/client/session-badge.tsx`）：`hub` 用辐射状小图标（中心点 + 8 射线，与分支「一线两圆」/话题集「储物袋」区分）+ 文案「中枢」；`none` 渲染 null；配色用主题 `--dsw-alias-state-done-primary`（亮 violet-600 / 暗 violet-400，与 hub-set 的 link 蓝区分，双主题可读）；负向缓存 TTL 从仅 `hub` 扩到 **`hub` + `none`**（都是「尚未入集」的观测，8s 过期，避免 R18 同类 race）；模块头注释重写为 trailing/!row.blank 的事实与理由。
- **locales**：`badge.hub`（zh「中枢」/en 'Hub'）、`badge.hub.tip`（zh「SuperMemory 中枢会话」/en 'SuperMemory hub session'）。
- **已知限制（非回归）**：blank 行（还没有首条消息）leading/trailing 都不渲染，全新空中枢会话在有消息前不显徽标——与改前同门控。

### 40.3 闸门与验收

- `pnpm typecheck` 双 0 错；`pnpm build` exit 0（宿主 10 文件 + client 136.32 kB）；`pnpm smoke` 六套件全绿：core 25 / **mechanism 99**（新增 R31-1 中枢标题迁移用例 + E2 按新 kind 规则改写）/ webui 35 / client-sim（slot 断言改 trailing）/ capability 12 / workspace-scope 9。
- **实时数据验收**：用 `~/.dsh/storages/supermemory.json`（只读）驱动真实 `SupermemoryPanelService`，7/7 通过——R30 话题集的 branch-* root 成员→`branch`、session-* root 成员→`hub-set`、派发记录里的两个真实中枢会话→`hub`、派发过但未入集的真实 branch-*→`none`、合成未入集分支与未知 id→`none`。
- 管理台 HTTP 验收未做：控制台令牌只经 `/memory ui` 下发（本分支无该工具），页面 token 已被剥离，API 401；改以「实时存储 + 真实服务」等价验证。
---

## 41. v1.0.0 发布轮补记 + v1.0.1 发布轮：LICENSE 补全、双远程各自账号推送（2026-11-23）

v1.0.0（提交 1f549a1）之后仓库无任何代码/文档改动：三端 main 一致、工作区干净、无 stash。按发布预案 defaultPlan 出维护版 v1.0.1：补 LICENSE、补发布轮记录、重新打包；无功能与行为变更。

### 41.1 v1.0.0 发布轮补记（该轮未在 DEV-NOTES 留节，据 git-sync.md §11 与实测归档）

- 提交 4509e3c（release: v1.0.0）+ 1f549a1（docs §11 GitHub 半边阻断与 API 补推方法），附注 tag v1.0.0（tag 对象 50f1b5d9）。
- 推送期 github.com:443 被网络阻断（git 传输 connect timeout，api.github.com / uploads.github.com 可达）：Gitea 侧正常推送，GitHub 侧经 `scripts/github-api-release.mjs` 走 git data API 补推——blob/tree/commit/tag SHA 逐级与本地一致、只快进（force:false），保证零分叉；Release 与资产 `dsh-supermemory-1.0.0.zip` 一并经 API 创建/上传。
- 终态：本地 / Gitea（Zry/SuperMemory）/ GitHub（FrogMoo/SuperMemory）三端 main 一致于 1f549a1，tag v1.0.0 两端在线。

### 41.2 v1.0.1 发布轮（本轮）

**改动清单**：

- 新增 `LICENSE`：专有许可 All Rights Reserved；`package.json` 补 `license: "UNLICENSED"`（private 包的 SPDX 惯用标记，使许可类型可发现）。允许个人自用、阅读源码、提 issue/PR；不允许再分发、基于本软件提供商业服务、移除声明。了结 v1.0.0「已知限制：仓库暂无 LICENSE 文件」。
- `CHANGELOG.md`：[1.0.1] 条目（新增/工程/兼容性/已知限制，格式照 v1.0.0）+ 底部版本链接。
- `README.md` 版本行、`INSTALL.md` 三处示例版本号 + 「解压后应包含」清单同步到 1.0.1。
- `scripts/package-release.mjs`：发布包纳入 LICENSE（专有许可条款随分发走）；`INSTALL.md` 清单同步。
- 本小节（§41）。

**闸门与打包**：

- 闸门三连全绿后才提交：`pnpm typecheck`（双配置 0 错）→ `pnpm build` → `pnpm smoke`（六套件 core / mechanism / webui / client-sim / capability / workspace-scope）。
- 打包 `node scripts/package-release.mjs` → `release/dsh-supermemory-1.0.1.zip`（随仓库跟踪；staging 目录 `release/dsh-supermemory-*/` 按 .gitignore 忽略）。
- 自检：临时目录解压 + `node scripts/install-into-dsh.mjs --dry-run`（只预演，不触碰真实 DSH profile）。

**双远程各自账号推送**（本任务核心红线：两端必须各自账号，严禁同一凭据打两边）：

- 推送前 `git credential fill` 探测（口令脱敏，不落盘）：github.com → **FrogMoo**；zrynas.7766.org:8418 → 437***@qq.com（服务器登录名 **Zry**，Gitea 侧属主）。
- 本轮 github.com:443 已恢复可达（curl 200），走正常 git 推送路径，未动用 API 补推。
- Gitea：单推 URL `git push http://zrynas.7766.org:8418/Zry/SuperMemory.git main` + 同 URL 推 `v1.0.1`；GitHub：`git push github main` + `git push github v1.0.1`。两端分别独立推送，不依赖 origin 双 push URL（git 2.55 首个 push URL 失败即中止，见 git-sync.md §4.6/§11.1）。
- 账号留证：GitHub 侧以 FrogMoo 凭据调 `GET https://api.github.com/user`；Gitea 侧以 Zry 凭据调 `GET http://zrynas.7766.org:8418/api/v1/user`（login=Zry）。
- 推后 `git ls-remote` 两端核对 refs/heads/main 与 tag SHA 与本地一致（三端零分叉，标准同 v1.0.0 轮）。

**Release 页**：GitHub 建 v1.0.1 Release 并上传 `dsh-supermemory-1.0.1.zip`；Gitea 侧同建 Release（用 Zry 凭据；失败不阻塞主流程）。

---

## 42. R32：中枢-分支协同三条规则硬化进插件运行时（2026-11-24）

R30/R31 把「分支不重载」「中枢只派发」「双向卡片」写进了提示词与 SOP，但提示词不是闸门：分支一旦在会话里调用插件重载入口，宿主 enable 与 agent 被杀在同一毫秒（R31 实证）。本轮把三条规则落到**插件代码/运行时拦截**，不修改 DSH 本体 checkout，也不在分支内执行重载。

### 42.1 需求①：分支不可重载插件（只留中枢/GUI）

- **宿主实际入口**：agent 侧是 DSH 的 plugin_manager 工具（dsh-plugin-manager/src/tools.ts），R29 §34.2 已核实 set_plugin include:supermemory enabled=false/true 是可靠重载路径；GUI 插件页走同一 pluginManager 服务，但不经过 agent 工具管线。MCP 工具同样经过 ctx.tools 管线，因此统一在同一处拦截。
- **落点**：src/role-guard.ts 的纯函数 roleGuardDecision() + src/index.ts 注册的 ctx.tools.guard()。tools.guard 是 DSH 的**单调**执行闸：在每个 tools/pre-execute 与审批之后、工具体之前运行，返回字符串即终局拒绝，其他监听器无法把它改回允许。
- **判定**：isBranchSession() 覆盖三种分支形态——插件铸造的 branch-*/fork-*、话题集 fork 成员（含归档集）、以及任意 dispatches.branchSessionId 命中（宿主会话被 mode: continue 复用为分支）。分支 + plugin_manager 的**任何非只读 action**（set_plugin/set_bundle/install_bundle/remove_bundle/set_version_exemption）→「分支会话不能重载插件，请由中枢会话执行（plugin_manager 的禁用/启用会终止当前分支）。」
- **边界**：非中枢的子代理会话同样拒绝（「只有中枢会话可以重载插件…」），避免「不是中枢也能重载」的旁路；中枢会话与 GUI 插件页保持可用。**GUI 侧的禁用/启用无法归属到某个分支会话**（它是全局操作，不经 agent 工具），这是宿主限制，不伪装成已拦截。

### 42.2 需求②：中枢只派发与汇总，不亲自执行

- **落点**：同一个 roleGuardDecision()。isHubSession() 为真的会话调用执行类工具时返回引导错误：「中枢会话只做派发，请用 memory_dispatch 派发给分支（不要直接执行工具「<name>」）；分支完成后 relay 会自动送回本会话。」
- **拒绝清单**：bash、write、edit、apply_patch、multi_edit、create_file/delete_file/move_file、gitbash_native、terminal_*、job_kill、office_render/convert/recalculate、subagent/subagent_fork/workflow，以及 sm_composite_*（固化能力会执行冻结命令）。读/检索/记忆/提问/发送/面板/present/read/glob/grep/web_* 等轻量工具保持可用，relay 链路（memory_*、send_message、ask_user_question）不受影响；分支的 full 能力照旧可执行（分支不是 hub，不命中该规则）。
- **PTC 取舍（重要限制）**：当前部署里中枢唯一模型直连工具是 run_code，memory_dispatch 等都在程序内通过 tools.* 调用。若禁 run_code，中枢连派发都做不了，所以保留它作为传输层；嵌套的 tools.bash/tools.write 等**仍然被 guard 拦截**（PTC 的每个 sub-call 都走 executor.prepare → pre-execute/guards）。残留旁路：run_code 程序里直接 import('node:fs') 写文件是宿主级能力，无法在不切断派发传输的前提下拆分——这是宿主限制，已在回报中说明，不静默降级成提示词。
- **审批顺序提示**：guard 在审批之后运行，所以中枢/分支先尝试高危工具时可能先看到审批提示再收到拒绝；这是 DSH 管线顺序，不影响拒绝的终局性。

### 42.3 需求③：双向沟通卡片化 + 动态标题

- **现状定位**：中枢收到的 relay 是 user/message 且 source.kind='supermemory'，唤醒型消息被 DSH 投影为 turn-trigger 节点，宿主卡片标题只从 source.kind 取「收到执行请求」；分支首条派发消息是 source.kind='user'（R25：会话列表 recency 只认 kind user），宿主按普通用户消息渲染。两侧都无法知道发送方是谁。
- **来源标记（宿主）**：src/chat-card.ts 提供纯函数 relaySource() / dispatchSource()。
  - 分支→中枢 relay：kind:'supermemory', form:'relay', fromSessionId, fromTitle, fromKind, dispatchId/groupId, status；
  - 中枢→分支派发/续跑/重发：kind:'user', form:'supermemory-dispatch', fromSessionId, fromTitle, task, topicSetTitle, capability, dispatchId, status——kind 仍是 user，**R25 recency 不变**，只是多了卡片标记。
  - src/observe.ts 的 deliver() 在发送时解析来源标题（sessionTitleOf()：宿主 sessionTitle.get 优先，回退插件持久的分支标题）并把 from* 一起写进 outbox 行；flushObserve / reconcile 重启重投沿用持久字段。src/schema.ts 的 outbox 新增可选 fromSessionId/fromTitle/fromKind（旧行保持兼容）。dispatch.ts、resume.ts、reconcile.ts 的派发/续跑/重发路径统一改用 dispatchSource()；失败投递与恢复通知也带来源（系统通知用 fromKind:'system', fromTitle:'SuperMemory 中断巡检'）。
- **客户端渲染**：新增 src/client/chat-card.tsx，在 conversation.chat.node 的 user / steering / turn-trigger / context 四个 keyed cell 上以 priority:-100 遮蔽宿主渲染器；只有带上述 marker 的消息渲染插件卡片，其他消息通过 ctx.slots.entries() 找到宿主原组件并原样委托（普通用户消息、goal/subagent/schedule 触发卡、skill/instructions 上下文一律不受影响）。卡片与面板同一套视觉语言：可收起头部（默认收起）+ 来源/种类/时间 + 展开后的任务、话题集、能力档位、派发回执、来源会话字段 + 完整正文（pre 保留换行）。
- **标题规则**：「来自 <来源会话标题> 的执行请求」；标题缺失回退来源会话 ID 后 4 位（cardSourceLabel/idTail）。zh/en 字典都补齐 chat.card.*。
- **降级**：若 shell 不暴露 ctx.slots.entries()（无法委托），插件**不遮蔽任何 cell**并 console.warn，绝不把普通用户消息吞成空白——这是显式降级，不是静默。

### 42.4 改动文件清单

- 新增：src/role-guard.ts（角色判定 + 纯 guard 决策）、src/chat-card.ts（双向来源标记 + 标题/回退纯函数）、src/client/chat-card.tsx（四 cell 卡片渲染 + 委托 + CSS）。
- 修改：src/index.ts（注册 ctx.tools.guard）、src/title.ts（sessionTitleOf）、src/dispatch.ts/src/resume.ts/src/reconcile.ts/src/observe.ts（来源标记与 outbox 持久化）、src/schema.ts（outbox 可选来源字段）、src/client/index.ts（挂载卡片，且在 panel API 检查之前）、src/client/shell.d.ts（slots.entries 声明）、src/client/locales.ts（卡片字典）。
- 测试：scripts/core-smoke.mjs 新增 R32 用例（分支重载拒绝 / 中枢执行类拒绝与引导文案 / 轻量工具放行 / 动态标题与 ID 回退 / 卡内字段 / 普通消息不误伤）；scripts/client-sim-smoke.mjs 新增真实渲染断言（两种方向卡片、标题回退、普通 user 消息委托、四个 cell 注册）；scripts/mechanism-smoke.mjs 的 R25 派发/续跑 source 断言改为「kind 仍 user + 新增 form 标记」。

### 42.5 闸门与未做的事

- pnpm typecheck：宿主 + 客户端双 0 错。
- pnpm build：宿主 10 文件（660.67 kB）+ lib/client.js 148.22 kB（wrap 后 144700 bytes）。
- pnpm smoke：core **26** / mechanism **99** / webui **35** / client-sim OK / capability **12** / workspace-scope **9** 全绿。
- **未做**：分支内插件重载（本轮规则本身禁止，且会自杀）；未 commit/push；未修改 DSH 本体 checkout。GUI 现网视觉验收留待中枢重载后执行（见回报的验收步骤）。
- **已知宿主限制**：① GUI 插件页的禁用/启用是全局操作，插件无法按会话归属拦截；② PTC run_code 作为派发传输必须保留，程序内直接 Node 文件写入无法与派发能力拆分；③ guard 在审批之后运行，危险工具可能先弹审批再被拒。


---

## 43. R33：只读复核 P0/P1 修复（2026-11-24）

R32 把三条规则写进了代码并声称闸门全绿，但独立只读复核发现重载后会坏：卡片读错节点层级、hub 判定过宽导致所有顶层会话被拒绝执行、卡片遮蔽后的委托缺 props、角色判定自相矛盾、guard 非 total、lib 产物与 git index 不一致。本轮逐条修复，并补上「删掉就变红」的真实断言。**分支内未重载插件、未 commit/push、未修改 DSH 本体 checkout。**

### 43.1 P0 修复

1. **卡片节点层级**（`src/client/chat-card.tsx`）：宿主 ChatNode 的载荷在 `node.data`（`kind` + `data.source/content/time`，见宿主 `contract/snapshot.ts` 与 `MessageItem.tsx` 的 `const data = node.data`），R32 却读 `node.content/source/time`，`cardMetaOf(undefined)` 恒为 null → 双向卡片从未渲染。现统一读 `node.data.*`；client-sim 的 fixture 改成宿主真实形状，改回 `node.source` 会立即红（卡片断言失败）。
2. **hub 判定过宽**（`src/hub-branches.ts` + `src/role-guard.ts` → 新 `src/role.ts`）：R32 用「顶层且无 parentSession」推断 hub，于是任何普通对话都被判中枢，bash/write/edit/subagent 全被拒。现由唯一入口 `resolveRole()` 判定，hub 只认**正标记**且**限定本工作区**：① `hub_sessions` 记录（新表）；② 话题集 `kind:'root'` 成员（集合 workspaceKey 必须匹配）；③ `dispatches.hubSessionId` 引用（派发本身就是中枢行为，集合工作区须匹配）。顶层无父不再推断中枢。
3. **卡片委托缺 props**（`src/client/chat-card.tsx`）：宿主的 `UserMessageNodeView({node, renderFactorySlot, loadImage, renderSlotChain, t})` 需要 `t` 与 `renderSlotChain`，`TurnTriggerNodeView/ContextMessageNodeView` 需要 `t`。R32 的注册项既没有 `locale` 也没有 `children`/`inject`，每条非卡片消息都走 slot 崩溃兜底。现四个 cell 都声明 `locale: 'chat'`（宿主 chat 命名空间）注入 `t`；`user/steering` 用 `inject: () => ({ renderSlotChain: () => null })`（与宿主 `steering` 注册完全同一手法）；委托时再用 `delegationProps()` 兜底补 `t`/no-op `renderSlotChain`。`conversation.chat.user.before` 的声明已被宿主 `user` 项占有，重复声明会在激活期报错，因此只能注入 no-op——**代价：被委托的普通用户消息不渲染 user.before 装饰链**（宿主限制，不是静默降级：代码注释 + 本节 + 回报均单列）。goal/subagent/schedule 触发卡与 context 注入照常委托。
4. **角色判定自相矛盾**（`src/dispatch.ts` + `src/role-guard.ts` + `src/role.ts`）：mode:auto/continue 会把话题集 root 成员当分支复用，同一会话同时 `isBranchSession/hub`。现统一 `resolveRole()`：**branch 优先**（`branch-*`/`fork-*` id、fork 成员、`dispatches.branchSessionId`），hub 只认正标记；`branchCandidates` 由生产调用方传入 `resolveRole(..., {id}).role === 'hub'` 的谓词排除 hub 成员（面板创建的 `branch-*` root 成员仍可复用）。`isBranchSession/isHubSession` 都退化为该入口的薄投影。
5. **guard 非 total**（`src/role-guard.ts` + `src/role.ts`）：`resolveRole` 内所有 store 读取都 try/catch（关闭/重载竞态 → `other / resolution-error`）；`roleGuardDecision` 整体 try/catch，异常时 `plugin_manager` 继续拒绝、其它工具放行，并通过 `warn` sink + `resolution-error` 记录告警。分支判定不再「异常 fail-open 到普通会话」式含糊——任何失败都收敛为 other，重载闸保持关闭。
6. **lib 产物与 index 不一致**（P1）：清空 `lib/` 后 `pnpm build` 重建，旧 chunk（store-DZJW6hvc.js 等）由构建删除，`git add -A lib` 暂存新增/删除（不 commit）。清单见回报与本节 43.5。

### 43.2 P1/P2 顺带修复

7. **relay→中枢 卡片字段补全**：`relaySource()` 新增 `task/topicSetTitle/capability`；`observe.deliver()` 用新的 `relayCardFields()` 解析并把字段持久化到 outbox 行；**组回送的来源会话改为首个成员分支**（groupId 仍单列），不再把 groupId 当 fromSessionId；`flushObserve` 对 pre-R33 行补 `fromSessionId/fromTitle/task/topicSetTitle/capability` 并回写；`reconcile` 重投保留/重建同样的字段。`dispatches` 新增 `capability` 字段（续跑沿用，失败成员为空）。
8. **guard 注册失败显式告警 + meta 标记**：失败写 `meta['role-guard'].roleGuardFailedAt/roleGuardVersion/roleGuardError` 并用 `[ALERT]` 前缀 logger.warn；成功写 `roleGuardInstalledAt`。拒绝结果从裸字符串升级为 `ToolGuardDenial`（`{ reason, info: { name: 'supermemory:role-guard', code } }`），code ∈ `BRANCH_RELOAD_DENIED / NON_HUB_RELOAD_DENIED / HUB_EXECUTION_DENIED`。
9. **断言真实性**：
   - client-sim：fixture 改为 `{ node: { kind, data: { content, source, time } } }`；宿主假组件按真实契约在缺 `t` / 缺 `renderSlotChain` 时**抛错**（并有负向控制用例证明假组件真的会抛）；四个 cell 断言 `locale==='chat'`、`inject().renderSlotChain`；普通 user/steering/trigger/context 委托都调用一次假宿主组件验证不崩；`entries()` 缺失时断言**零** `conversation.chat.node` 注册且有告警。
   - core：角色正标记/工作区/branch 优先/普通顶层不再误判；拒绝清单 20 项**逐项**断言（`HUB_DENIED_TOOLS.size === 20` + 每项 has + 每项拒绝 code + 每项分支/普通会话放行），删任一项必红；缺 action 的 plugin_manager 对 branch/普通会话 fail-closed、对 hub 放行；异常 store 下 plugin_manager 拒绝 + 普通工具放行 + 两次告警。`priority:-100` 的源码字符串断言已删除（client-sim 用注册行为断言替代）；`tools.guard(` 的源码接线断言保留（宿主 seam 无法 headless 构造），并新增行为断言。
   - mechanism：单条/失败/组回送的 outbox 行断言 `fromSessionId/fromTitle/fromKind/task/capability`；组回送来源=首个成员分支、groupId 单列；`flushObserve` 对 pre-R33 pending 行补齐字段并固化（通过新增的 `createMessage` 注入缝在宿主外驱动）。
   - 说明：任务书写「19 项」拒绝清单，代码实际为 20 项（R32 起含 `workflow`）；按代码事实逐条断言 20，删任一项都会红。

### 43.3 角色统一表（唯一权威：`src/role.ts`）

| 角色 | 判据（按优先级） | 执行工具 | plugin_manager 变更 |
|---|---|---|---|
| branch | `branch-*`/`fork-*` id → fork 成员 → `dispatches.branchSessionId` | 允许 | 拒绝（BRANCH_RELOAD_DENIED） |
| hub | `hub_sessions` 记录 → 本工作区 root 成员 → 本工作区派发中枢引用（正标记） | 拒绝执行类（HUB_EXECUTION_DENIED） | 允许 |
| other | 其余（普通顶层对话、subagent 子会话、别的工作区标记、解析失败） | 允许 | 拒绝（NON_HUB_RELOAD_DENIED） |

- **branch 优先**：同时带分支事实与 hub 标记 → branch。
- **工作区**：标记的 workspaceKey 与 agent cwd 的 `workspaceKeyOf` 已知且不一致 → 不认该标记；未知不当作不一致。
- **hub_sessions 表**：面板新建中枢（panel）、话题集会话（topicset-root）、派发（dispatch）写入；启动 `backfillHubRecords` 从 root 成员 + 派发引用幂等回填（跳过已解析为 branch 的会话）。
- **面板左栏的「中枢会话」列表仍是发现视图**（顶层非分支会话），不是角色权威；角色只看 `resolveRole`。两者刻意分开，避免再次把「无父会话」当角色事实。

### 43.4 剩余限制

- 被委托的普通用户消息丢失 `conversation.chat.user.before` 装饰链（声明归属在宿主 user 注册项，重复声明会激活失败；只能 no-op）。
- GUI 插件页的禁用/启用是全局操作，不经 agent 工具管线，无法按会话归属拦截（R32 已记录）。
- PTC `run_code` 必须保留为派发传输；程序内直接 Node 文件写入无法与派发能力拆分（宿主级）。
- guard 在审批之后运行：危险工具可能先弹审批再被拒。
- 普通顶层会话不再被认定为 hub：新会话若既非面板创建、也未派发、也不在话题集 root 中，则不会注入 hub 角色提示（这是「正标记」口径的必然代价；面板创建时会立刻写记录）。

### 43.5 闸门与 lib

- `pnpm typecheck`：宿主 + 客户端双 0 错。
- `pnpm build`：干净重建 `lib/`（清单见本轮回报）。
- `pnpm smoke`：core **29** / mechanism **101** / webui **35** / client-sim OK / capability **12** / workspace-scope **9**（exit 0）。
- **「删掉会变红」负向实证**：临时移除 `HUB_DENIED_TOOLS` 的 `workflow` → core 报 `19 !== 20`（exit 1），恢复后绿；把 `cardMetaOf(node?.data?.source)` 改回 `node?.source` → client-sim 报「did not render as a hub card」（exit 1），恢复并重建后绿。两次改动均已用备份 `cmp` 验证还原。
- **lib 干净重建**（已 `git add -A lib`，未 commit）：`store-CL8aIbHA.js` 新增、`store-DZJW6hvc.js` 删除；其余 chunk 以 R 记录重命名（composite/export/filemap/group/memory-collections/memory-versions/model/topicsets），`supermemory.js`/client.js 更新。最终 10 个宿主文件（672.72 kB）+ `lib/client.js` 145946 bytes。
- 分支内未重载插件、未 commit/push。


## 44. R35：重载后收尾——暂存源码 + 统一残留角色推断 + 老中枢迁移（2026-11-24）

R33 运行时代码已在插件重载后生效；本轮只做「发布一致 + P1/P2 收尾 + 迁移缺口」，不重载插件、不 commit/push、不改 DSH 本体。

### 44.1 发版 P1：git index 与工作树一致

- 前一轮只有 `lib/` 与 `package.json` 在 index 内是 R33 版本，`src`（22 个旧版 + 4 个未跟踪新文件）、`scripts`、`DEV-NOTES.md` 仍是旧版。
- 本轮执行 `git add -A`（含 `src`、`scripts`、`DEV-NOTES.md`、`lib`、`package.json`），用 `git status --porcelain` + `git diff --cached --stat` 核对后**不 commit**。发布包不会再把旧源码与新 `lib` 拼在一起。

### 44.2 P2：角色入口统一（不再有第二套判定）

唯一权威仍是 `src/role.ts` 的 `resolveRole`（branch 优先 → hub 正标记 → other）。本轮删掉三处残留推断：

1. **`src/route.ts`**：本地 `isBranchSession` 原来只看 `branch-*`/`fork-*` 与 fork 成员，漏了 `dispatches.branchSessionId`（mode:continue 复用非 branch-* id 时会被当成中枢并注入话题提示）。现直接 `resolveRole(store,{id}).role === 'branch'`。行为断言 R35-3：普通会话仍得到静默提示卡；只被 `dispatches.branchSessionId` 命中的会话返回 `{}`（把实现改回`return false` 立即红）。
2. **`src/panel.ts` sessionBadge**：原来任何无话题集的 `session-*` 都被标 `{kind:'hub'}`。现查 `store.hubs` 正记录，无记录 → `none`（守卫读，store 关闭不抛）。行为断言：`session-*` 有 hub 记录 → hub；无记录 → none（把判定改回 id 前缀立即红）。
3. **`src/hub-sessions.ts` 面板左栏**：保留为**发现视图**（回答「本工作区哪些顶层会话可以打开」），不改用角色过滤——因为它是启动器，隐藏会话会让用户打不开老对话；代价是它给出的行可能解析为 `other`。边界用三层写明：模块头「DISCOVERY VIEW, NOT ROLE AUTHORITY」、`listHubSessions` JSDoc、面板文案 `side.title=中枢会话（发现视图）` + `side.authority` tooltip（中英双份）。**它绝不作为 guard/prompt/dispatch 的输入**。
4. **`src/role-guard.ts`**：删除导出的 `isBranchSession`（生产无调用方，但导出本身就是第二入口的邀请）。core 断言该模块**不再导出**这个名字。
5. **`src/index.ts`**：修正 hub-role systemPrompt 注释（原文说「topic-set 会话不注入 hub 提示」，与 `resolveRole` 相反）。事实：话题集 **root** 成员是正标记之一，会拿到 hub 提示；分支、subagent 不会。

### 44.3 迁移：R33 之前面板创建的老中枢补正证据

- 缺口：R33 之前面板创建、既未派发、也不是话题集 root 的中枢没有 `hub_sessions` 行；重载后 `resolveRole` 判 other——能执行工具，但不能重载插件。
- 新增 `src/hub-records-migration.ts`（`migrateHubSessionRecords`），**一次性 + 幂等**，只接受窄证据链：
  - id 以 `session-` 开头（插件铸造的中枢 id）；
  - 顶层会话：无 `parentSession`、`origin !== 'subagent'`；
  - 宿主标题以 `SuperMemory 中枢` 开头；
  - 会话自身 cwd 的 workspaceKey 在 `knownWorkspaceKeys(store)`（从 store 里所有带 workspaceKey 的表推导）白名单内；记录按会话自己的 workspaceKey 写入，绝不猜工作区。
- 不写的情况：已有 hub 记录（`already-recorded`）、`resolveRole` 判为 branch（`branch-fact`，不写会被覆盖的假审计行）、标题读不到（`title-unreadable`，计入 pending 且**不写 marker**，下次启动重试）、普通标题（`skippedNonHub`）。
- marker：store.meta 行 `hub-records`（`hubRecordsMigrationVersion/hubRecordsMigratedAt`，已加入 meta schema 防止被剥离）；dryRun 不写任何东西；marker 存在即 `already-done`。
- **运行时机**：启动期，在 `migrateHubSessionTitles` 之后链式执行（先改名后按新前缀认会话）。因此**需要中枢再做一次重载**才会真正落库；本轮只交付代码 + 只读盘点，不代跑启动迁移。
- `schema.ts`：`hub_sessions.source` 增加 `'title-migration'`（旧行 'panel'/'topicset-root'/'dispatch'/'migration' 不受影响，域保持 v1 兼容）。

### 44.4 验证

- `pnpm typecheck`：宿主 + 客户端双 0 错。
- `pnpm build`：宿主 10 文件 680.29 kB，客户端 `lib/client.js` 146267 bytes（wrap-client）。
- `pnpm smoke`：core **30** / mechanism **102** / webui **35** / client-sim OK / capability **12** / workspace-scope **9**，exit 0。
- 断言真实性（临时改坏 → 红 → 还原 → 绿）：
  - route 本地分支判定改回`return false` → mechanism 报「a dispatch branch ... is not routed like a hub」；
  - sessionBadge 改回 `session-` 前缀 → mechanism 报「a session-* id WITHOUT a hub record gets no badge」；
  - 迁移去掉 already-recorded 跳过 → core 报「exactly the unrecorded hub-titled session is planned」。

### 44.5 剩余限制

- 老中枢迁移只在**启动期**跑：不重载 = 不生效；未 attach 或标题暂不可读的会话保持 pending，下次启动自愈。
- 发现视图按形状列会话，可能与角色不一致（有意为之；文案已声明非权威）。
- 迁移不猜工作区：store 里完全没有数据的工作区（无话题集/记忆/集合/filemap/需求/hub 行）不会被迁移，即使该处有 hub 标题的会话。
- 仍未解决：GUI 插件页禁用/启用全局操作无法按会话拦截；PTC `run_code` 必须保留为派发传输；被委托普通用户消息的 `user.before` 装饰链缺失（§43.4）。


---

## 45. R36：中枢权限改白名单（默认拒绝）+ 面板「中枢权限」设置页签（2026-11-24）

对应用户两项需求：①中枢会话权限从『黑名单默认放行』改为『白名单默认拦截』；②面板新增「中枢权限」设置页签，可查看全部中枢可做事项、勾选白名单、恢复默认、保存即生效。与 R35 收尾改动同树（未提交），只新增/改写本 round 自己的区域。

### 45.1 数据落点与默认值

- **新表 `hub_policies`**（schema.ts/store.ts 注册，v1 域兼容：旧介质无行即空表）：一行一个工作区，`{ workspaceKey, tools[], prefixes[], updatedAt }`。选它而不是 meta 行，因为白名单是**有工作区归属的数据**（meta 行是进程事实，per-workspace 的 meta 行得靠 digest 拼键，如 organize-<digest>），且 guard 每次调用都要同步读。
- **内置默认白名单** `DEFAULT_HUB_TOOLS`（24 项）= R33 放行集：memory_dispatch / memory_questions / memory_resume / memory_recall / memory_remember / memory_history / memory_topicsets / memory_new_topicset / memory_export / memory_scan / memory_set_model / memory_toolize / ask_user_question / send_message / wait_agent / list_agents / read / glob / grep / skill / todo_write / present / run_code / plugin_manager；前缀 `DEFAULT_HUB_PREFIXES` = [`schedule_`]（即任务书的 schedule_*）。
- **核心锁定项** `LOCKED_HUB_TOOLS`（6 项，永远放行、面板不可取消）：memory_dispatch / memory_questions / memory_recall / ask_user_question / send_message / run_code。理由：派发/收线/提问/运行码传输是中枢的饭碗，去掉任何一项中枢就派发不了；存储行写入时会把锁定项合并回去（用户侧再怎么存也去不掉），guard 判定时锁定项直接放行（双保险）。
- `plugin_manager` 默认放行但可关：关掉后中枢也不能重载插件（面板该项带后果说明），需在宿主插件页操作。

### 45.2 guard 判定逻辑与错误 code

- `src/hub-policy.ts`（新模块，纯逻辑）：`isHubAllowedTool(name, policy)` = 锁定项 ∨ tools 精确命中 ∨ prefixes 前缀命中；`readHubPolicy(store, workspaceKey, warn)` **从不抛异常**——旧库无行 / 表不可用 / 行两份列表皆空 → 回退内置默认，其中「读失败」与「空行」会告警；不回退到全放行（fail-open），也不回退到全拒（fail-closed 会断派发链路）。
- `src/role-guard.ts`：`isHubDeniedTool` / `HUB_DENIED_TOOLS` / `HUB_DENIED_PREFIXES` / `HUB_EXECUTION_DENIED` 全部移除，改为 hub 角色下 `!isHubAllowedTool(toolName, readHubPolicy(...))` → `guardDenial(hubToolNotAllowed(name), 'HUB_TOOL_NOT_IN_ALLOWLIST')`。**未知/未来新增工具默认拒绝**（本次需求核心：黑名单时代它们被静默放行）。
- `ROLE_GUARD_VERSION` 2 → 3（宿主可据此分辨 R33 与 R36 两代规则；旧 code `HUB_EXECUTION_DENIED` 不再产生，新旧 code 在持久诊断里可区分）。
- plugin_manager 的顺序修正：hub 通过 reload 规则后**不再提前 return**，而是继续走白名单判定——否则「关掉 plugin_manager」这个开关对 hub 无效（会被 reload 分支直接放行）。
- total 化保留：resolveRole 抛异常时 plugin_manager 仍拒、其它工具仍放行（未知角色按非 hub 处理，即不受白名单约束）；分支角色、普通会话角色行为完全不变；plugin_manager 的分支/非中枢拒绝规则原样保留。
- 拒绝文案：『该工具「X」不在中枢白名单中：可在超级记忆面板「中枢权限」页签勾选启用（中枢默认拒绝白名单以外的工具，未来新增工具同样默认拒绝）。中枢只做派发与收线，执行请用 memory_dispatch 派发给分支。』
- 中枢角色 prompt（HUB_ROLE_TEXT）补一条白名单说明，避免模型把轮次烧在必被拒的工具上，并告知开关位置。

### 45.3 面板页签与远程方法契约

- 新页签「中枢权限」（`View` 增 `hub-policy`，页签按钮 `tab.hubPolicy`）：
  - 顶部一句话：『白名单 N 项 · 默认拒绝白名单以外的工具』+ 来源徽标（工作区自定义 / 内置默认）+「恢复默认」「保存」；
  - 分组列出全部事项（记忆 / 派发收线 / 沟通 / 只读查看 / 调度 / 其它·AI 传输），每项一个开关；锁定项禁用并带「锁定」徽标 + 原因 tip；实操执行类带「实操」徽标 + 风险 tip；plugin_manager 带后果说明；
  - 自定义工具名输入框（未知工具默认拒绝，可在此放行）；保存后就地回执『下一个工具调用即生效』。
- catalog 由插件侧汇总：`BUILTIN_HUB_CATALOG`（74 项内置已知清单，6 组）+ 宿主 `ctx.tools.definitions()` 实时工具名（`mergeHostToolsIntoCatalog`：未知名并入「其它」组、默认拒绝、不标实操；已知名不重复）。宿主枚举失败时只用内置清单，目录永远可用。
- 远程方法（panel.ts + client/remote.ts 两端严格一致，mechanism-smoke E1 的 arity parity 自动把关）：
  - `getHubPolicy(cwd): HubPolicyView` —— { workspaceKey, tools, prefixes, source, locked, defaults, catalog }；
  - `setHubPolicy(cwd, patch: { tools?, prefixes?, reset? }): MutationResult` —— 整份替换或 reset；tools/prefixes 缺一即报错（不接受半份保存），reset 删行回落默认。
- 面板/管理台样式沿用既有 8px 栅格与 sm-card/sm-item/sm-badge 组件，未新建视觉体系；管理台（webui）本轮未加同款页签（任务范围是面板；如后续要同步，路由可直接复用 getHubPolicy 的投影）。

### 45.4 断言与闸门

- core-smoke R36-1（新增，R33-5 的 20 项黑名单断言按新模型**改写而非删除**）：默认名单逐条（24 项 + 前缀）、20 项实操工具改判「名单外拒绝」且文案点名面板页签、**伪造未知工具名必须被拒**、前缀项生效、plugin_manager 可关、锁定项不可去（isHubAllowedTool + writeHubPolicy 合并双断言）、存取往返（write→stored→reset→default）、读失败回退默认且告警（不断派发也不 fail-open）、空行同等对待、catalog 六组 + 锁定/风险标记 + 未知宿主工具并入。
- `pnpm typecheck` 双 0；`pnpm build` exit 0（宿主 + client 155154 字节）；`pnpm smoke` 六套件全绿：core **31** / mechanism **102**（E1 描述符 parity 含两个新方法）/ webui **35** / client-sim（通过，徽标仍在 trailing 槽）/ capability **12** / workspace-scope **9**。
- 另用存储替身驱动真实 panel 服务实测：默认 24 项 + schedule_ 前缀 + 6 锁定；catalog 74 项（6 锁定 / 29 实操）；保存（去 plugin_manager、加 bash）→ stored 且锁定项被合并保留；reset → default；坏入参（只给 tools）→ 明确报错。
- 未重载、未 commit/push（按任务约束，由中枢/GUI 负责）。

### 45.5 迁移/回退策略

- **无需数据迁移**：旧库没有 hub_policies 行 → 读即内置默认（与 R33 放行集一致），行为对老工作区无缝。
- 回退 = 「恢复默认」删行；guard 侧回退 = 删行后下一轮自动用内置默认。锁定项写死在代码里，任何存储行都去不掉。
- 若未来要收窄默认（比如默认不放 plugin_manager）：改 DEFAULT_HUB_TOOLS + 升 HUB_POLICY_VERSION 即可，已存行不受影响（显式自定义优先），需要统一收敛时再发一次性重置。

---

## 46. R37：R35 × R36 并行合并核对 + 补齐暂存 + 最终闸门（2026-11-24）

R35（收尾：暂存/唯一角色入口/面板徽标/老中枢迁移/§44）与 R36（白名单 + 面板「中枢权限」/§45）由两个会话**几乎同时改同一工作树**，存在互相覆盖风险。本轮只做核对、修复、防回归与暂存，**未重载插件、未 commit/push、未改 DSH 本体**。

### 46.1 核对方法

- R35 的改动已经在 git index（暂存快照）里；R36 并行完成、未暂存。于是以 `git diff`（工作树 vs index）作为「R36 相对 R35 的增量」审阅，而不是看工作树绝对状态——否则分不清谁写了谁。
- 结论先行：**两份改动真实共存，无覆盖回退**。R35 专属文件（`src/route.ts`、`src/role.ts`、`src/hub-records-migration.ts`、`src/hub-sessions.ts`、`src/title.ts`、`src/client/session-badge.tsx`）在工作树 vs index 的差异列表里**一个都没有**，说明 R36 没有把它们改回旧版；R36 的增量只落在自己的区域（新增 `src/hub-policy.ts`、schema/store 的 `hub_policies`、role-guard 白名单判定、panel 的 get/setHubPolicy、client 远程声明与页签、locales、core-smoke、本文件 §45）。
- `lib/` 的 RD/AD/?? 噪声是 R36 并行构建产生的 chunk 内容哈希变化（旧 chunk 被删、新 chunk 未跟踪），与本轮源码无关；R37 重新构建后由 `git add -A` 一次性收敛。

### 46.2 逐项结果（R35）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| a) `hub-records-migration.ts` 存在且启动期调用 | 是 | 文件在树；`src/index.ts` 在标题迁移 `.then()` 后调用 `migrateHubSessionRecords({..., workspaceKeys: knownWorkspaceKeys(store)})`，marker `meta 'hub-records'`（core R35-2 断言版本号与幂等） |
| b) route 分支判定走 `resolveRole(...).role === 'branch'` | 是 | `src/route.ts` 本地 helper 只有一行 `resolveRole(store, { id: sessionId }).role === 'branch'`；无 `startsWith('branch-')` |
| c) role-guard 不再导出 `isBranchSession` | 是 | 模块仅注释说明已移除；core R33-2 用 `hasOwnProperty === false` 断言 |
| d) sessionBadge 无话题集时只认 hub 记录，无记录 → none | 是 | `src/panel.ts`：plugin branch → none；`hubRecordOf(sessionId)` → hub；否则 none |
| e) hub-sessions「发现视图非角色权威」声明 + 面板文案/tooltip | 是 | 模块头 `R35 boundary — DISCOVERY VIEW, NOT ROLE AUTHORITY`；`side.authority` 中英双语在 locales |
| f) DEV-NOTES 含 §44 与 §45 | 是 | §44（2348 行）与 §45（2400 行）均在，本轮追加 §46 |

R36 清单（`hub-policy.ts` / schema `hub_policies` / store 访问器 / guard 白名单 + `HUB_TOOL_NOT_IN_ALLOWLIST` / panel get·setHubPolicy / client remote 声明与「中枢权限」页签 / locales）逐项在工作树可读且有一条以上断言覆盖；`pnpm typecheck`、六套件通过即为实证。

### 46.3 合并后的正确性

- guard 仍是唯一角色入口：`resolveRole` 定角色 → hub 才走 `readHubPolicy` 白名单；branch/普通会话不受白名单影响；`plugin_manager` 的分支/非中枢拒绝保留，hub 通过 reload 规则后**继续**走白名单（可被面板关掉）。
- 迁移仍只在启动期跑、marker 幂等、只标「SuperMemory 中枢」前缀 + `session-*` + 本工作区；分支/已记录/普通/外部/未读标题各有断言。
- 面板两个改动共存：会话列表仍标注「发现视图」；「中枢权限」页签可加载（stored/default 徽标）、保存（整份替换、锁定项合并）、恢复默认（删行回落）。

### 46.4 新防回归断言（R37 共存锚）

core-smoke 新增一条 `ok('R37 共存锚…')`，同时断言：route 的 `resolveRole(...).role === 'branch'` 正则命中且无 `startsWith('branch-')`；role-guard 无 `isBranchSession` 自有导出；`migrateHubSessionRecords` 仍是可调用函数；默认白名单允许 `memory_dispatch`、拒绝 `bash`；`schema.ts` 仍声明 `hub_policies:`。任一侧被改回旧版，这条断言会先失败。

### 46.5 闸门与暂存

- `pnpm typecheck`：两个 tsconfig 均 exit 0。
- `pnpm build`：exit 0；宿主 10 files / 692.77 kB，client 包装后 155559 bytes。
- `pnpm smoke` 六套件：core **32**（R36 的 31 + R37 共存锚）/ mechanism **102** / webui **35** / client-sim SIM SMOKE OK / capability **12** / workspace-scope **9**；全部 exit 0。
- `git add -A` 后无未跟踪文件；不 commit/push、不重载（由中枢/GUI 负责）。

### 46.6 重载后验收清单

1. 面板出现「中枢权限」页签：默认 24 项 + `schedule_` 前缀 + 6 锁定项；勾选 `bash` 保存 → 来源徽标变「工作区自定义」；「恢复默认」→ 回落默认。
2. 老中枢（R33 前由面板创建、标题为「SuperMemory 中枢 · xxxx」且无记录）在重载后获得 hub 记录：徽标显示「中枢」，`resolveRole` 不再落 other；marker `hub-records` 写入后重启不重复。
3. 双向卡片：中枢派发卡片带任务/话题集/能力；分支完成后 relay 卡片同字段带回；普通消息不被卡片化。
4. 白名单生效：中枢调用未勾选的实操工具（如 `write`）被拒且文案点名「中枢权限」页签；分支/普通会话不受影响。

---

## 47. R39：「中枢权限」页签改为动态目录 + 按工具来源分组（2026-11-24）

对应需求：①「中枢权限」页签的工具清单必须每次从运行时真实注册的工具里取（不再用固定 74 项内置 catalog）；②工具按**来源**分组，而不是固定的 6 组（记忆/派发收线/沟通/只读/调度/其它）。本轮未重载插件、未 commit/push、未改 DSH 本体（宿主源码只读查证）。

### 47.1 宿主工具定义与来源字段调研结论（只读查证）

查证对象（app.asar 内，dsh 包）：

- `@deepseek-ai/dsh-tools/src/index.ts`：`ToolsService.definitions(scope?, toolSet?): readonly ToolDefinition[]`，`schemas()` 只投影 `name/description/parameters`；注册按 Cordis scope（agent）分层，**不记录插件归属**。
- `@deepseek-ai/dsh-tools/src/contracts.ts`：`ToolDefinition extends ToolSchema`，额外字段是 `output/execute/projectContent?/finalizeContent?/timeoutMs?/isConcurrencySafe?/presentCall?/presentResult?`。
- `@deepseek-ai/dsh-llm/src/types.ts`：`ToolSchema = { deferLoading?: true; name; description; parameters }`。
- `@deepseek-ai/dsh-mcp-client/src/tools.ts`：MCP 工具的公开名是 `mcp__<serverName>__<rawName>`（确定性纯函数，超 64 字符/非法字符时加 12 位哈希），由 `ctx.tools.register` 全局注册；文档明确“public name 从不用于反解 raw name”。

结论：

- **拿得到**：全部可见工具的 `name`、`description`、`parameters`（panel 侧用 `ctx.tools.definitions()`，无 scope = 全局视图）；每次调用实时读取，新增/卸载即时反映。
- **拿不到**：owner / plugin / package / MCP server 等**归属字段**——当前契约没有任何来源元数据；`definitions()` 也不提供按插件枚举。因此来源只能**推断**。
- **限制**：①panel 服务不在 agent scope，`definitions()` 不传 scope = 全局视图，agent 级 scoped 工具（若有）不在目录内；②`run_code` 是宿主保留的 PTC 传输名（`ToolsService.register` 直接拒绝该名字），永远不会出现在 `definitions()` 里，但中枢可用——本轮把它作为**合成项**显示，避免误报失效；③`mcp__<server>__` 前缀解析在 server 名本身含 `__` 时可能取短名（best-effort，UI 标注推断）。

### 47.2 目录生成算法与分组规则

实现集中在 `src/hub-policy.ts`（纯函数，便于断言），panel 只负责取数据与回退：

1. `runtimeHubTools()`：读 `ctx.tools.definitions()`，投影 `{name, description, source?}`；无 seam / 抛错 / 返回空数组**都视为失败**（空清单不当作“没有工具”）。
2. `buildHubCatalog({tools, allowTools, prefixes, now})`：
   - 每个工具先归属来源：`declaredHubToolSource(def)` 命中定义自带字段（`source/sourceName/owner/plugin/pluginName/pluginId/packageName/serverName/mcpServer`，当前宿主都没有）→ 该来源且 `inferred=false`；否则依次 `mcp__<server>__` → `memory_*` → `sm_composite_*` → `schedule_*` → 宿主内置/未归属，全部 `inferred=true`，并带一行 `hint` 说明规则。
   - 生成组：`source:supermemory` / `source:composite` / `source:mcp:<server>`（每个 server 独立组）/ `source:schedule` / `source:declared:<slug>` / `source:host`；排序 = SuperMemory → 固化能力 → MCP（按名）→ 调度 → 声明来源 → 宿主/未归属，失效组永远最后。
   - 每项带 `enabled`（白名单精确/前缀命中）、`locked`（`LOCKED_HUB_TOOLS`）、`risk`（`HUB_EXECUTION_TOOLS`）、`description`（首行、≤140 字）、`available`、`source`。
   - 前缀项（如 `schedule_`）不是工具而是规则：渲染在它当前匹配的工具所属组里（匹配跨来源时按前缀名推断），带 `prefix:true` 与“当前匹配 N 个”。
   - 白名单有、运行时无的精确名/前缀 → 移入 `stale` 组（`available:false, stale:true`），**不静默丢弃**；锁定项缺失也列出（带锁定徽标，清理时保留）。
3. `buildFallbackHubCatalog`：内置清单按同一来源规则分组，**未知白名单条目补进宿主组**（不丢），不伪造 `available`、不伪造失效组，返回 `mode:'fallback'` + warning。
4. `cleanStaleHubPolicy`：移除运行时不存在且非锁定的精确项；前缀仅在没有运行时工具匹配时移除；返回 removed/removedNames。
5. `getHubPolicy` 每次调用即时生成（`catalogMeta.generatedAt` = 调用时间）；宿主枚举失败时 `console.warn` + `mode:'fallback'` + `warning`，但默认路径永远是动态目录。

### 47.3 UI 结构与远程契约

- 页签顶部：白名单计数 + 来源徽标（工作区自定义/内置默认）+ 模式徽标（动态目录/内置回退）+「运行时工具 N 项 / M 组 · 上次刷新 <时间>」；回退时红色告警条显示具体失败原因。
- 工具条：搜索框（跨来源组匹配工具名/描述/组名，空组隐藏）+「刷新目录」按钮（只重读目录，**保留当前勾选草稿**）+ 自定义工具名 +「保存/恢复默认」。
- 分组卡片：来源名 +「来源为推断」徽标（可 hover 看规则）+ 数量 + 已启用数（按当前草稿实时算）+ 折叠按钮（▸/▾）+ 规则 hint；失效组额外有「一键清理（N）」按钮（先保存当前草稿，再由宿主按运行时清理；锁定项不可清理，按钮在全是锁定项时禁用）。
- 组内每项：复选框（是否白名单）、名称、锁定/实操/失效徽标、前缀规则说明、描述摘要。被前缀覆盖的工具显示「前缀放行」且开关禁用（要移出请取消同组前缀项），勾选态由草稿精确反映 —— 不再出现“取消勾选但仍被前缀放行”的假状态。
- 远程契约：`getHubPolicy(cwd)` 返回新增 `catalogMeta: HubCatalogMeta` 与 `stale: HubCatalogItem[]`（`catalog` 结构改为来源组）；新增 `cleanupStaleHubPolicy(cwd): MutationResult`。两端同时声明（`panel.ts` / `client/remote.ts`），E1 的 id 集合 + 逐方法参数契约 parity 自动把关；宿主/客户端类型同步修改。

### 47.4 失效条目与回退策略

- 失效判定基于**当前存储白名单**（stored 或内置默认）与**本次运行时清单**的差集；前缀按“是否有任何工具以它开头”判定。锁定项缺失只展示、不清理（guard 始终放行，写回也会合并）。
- 「一键清理」是显式动作：客户端先保存当前草稿（不丢未保存勾选），再调用宿主清理；宿主动态枚举失败时**拒绝清理**（返回 error），不拿内置清单猜。
- 回退只发生在动态路径失败（无 `ctx.tools`、抛错、空清单）：页面仍可渲染、仍可勾选/保存、所有白名单条目仍可见，但徽标与告警条明示「内置回退」，且不生成无法核验的失效判定。
- 老数据无需迁移：`hub_policies` 行格式未变；新字段全部是实时计算的投影。

### 47.5 断言与闸门（实测）

- core-smoke 新增 `R39-1`（R36-1 保留白名单/锁定/回退覆盖，catalog 部分按新模型改写而非删除）：假 definitions 覆盖两个来源（memory_* / mcp__rea__）+ 未知工具 + 失效白名单条目；断言来源分组与顺序、推断标注、未知工具默认拒绝且未锁定可勾选、`run_code` 合成不误报失效、失效精确名/空前缀单列、刷新后新增 `schedule_create` 建组且前缀失效消失/时间戳前进、宿主声明来源不标推断、清理规则（锁定保留/前缀保留）、fallback 覆盖全部默认项 + 不丢未知白名单条目 + 不伪造失效。
- mechanism-smoke 新增 `R39-1`：用真实 `SupermemoryPanelService` + 假 `ctx.tools.definitions()` 驱动 `getHubPolicy`（动态模式/分组顺序/描述单行投影/失效清单/未知工具默认拒绝/刷新看到新增工具）、`setHubPolicy` 后刷新保持勾选与锁定合并、`cleanupStaleHubPolicy` 实际改行、枚举抛错时 fallback + warning + 清理拒绝、无 `ctx.tools` 时也 fallback 不抛。
- `pnpm typecheck`：`tsc -p tsconfig.json` 与 `tsc -p tsconfig.client.json` 均 exit 0。
- `pnpm build`：exit 0；宿主 10 files / 708.63 kB（`lib/supermemory.js` 500.89 kB）、client 169.57 kB、wrap-client 164542 bytes。
- `pnpm smoke` 六套件全绿：core **33** / mechanism **103** / webui **35** / client-sim SIM SMOKE OK / capability **12** / workspace-scope **9**。
- `git add -A` 暂存；不 commit/push、不重载（由中枢/GUI 负责）。

### 47.6 重载后验收步骤

1. 打开面板「中枢权限」：应看到「动态目录」徽标 + 运行时工具总数/组数 + 上次刷新时间；分组至少包含 SuperMemory 插件、固化能力（如有）、MCP · rea（或其他已挂 server）、调度（若有 schedule_* 工具）、宿主内置/未归属；每组标「来源为推断」。
2. 搜索框输入 `mcp__rea__` 或某工具名：只剩匹配组/项；点组头 ▸/▾ 可折叠展开。
3. 找一个未勾选的未知/宿主工具（如 `bash`、`web_fetch`）勾选并保存 → 来源徽标变「工作区自定义」；再打开/刷新 → 勾选保持、组内「已启用」计数 +1。
4. 若页面上出现「已失效条目」组（例如默认白名单里的 `plugin_manager` 在当前宿主未注册、或旧白名单含已改名工具）：点「一键清理」→ 回执给出清理数量，失效组消失/只剩锁定项；锁定项即使失效也不会被清掉。
5. 模拟回退（可选）：在无 `ctx.tools` 的宿主里打开页签 → 应显示「内置回退」徽标 + 告警条 + 内置清单，页面不白屏；此时不出现失效组。
6. 白名单生效：中枢调用未勾选的工具被拒（`HUB_TOOL_NOT_IN_ALLOWLIST`），文案点名「中枢权限」页签；分支/普通会话不受影响。

### 47.7 假设与已知限制

- 假设 panel 服务的 `ctx.tools.definitions()` 是运行时权威清单（全局视图）；agent-scoped 工具与 preset/session 级 `tools.restrict` 不在该视图里，因此“某中枢会话实际可见集合”可能小于目录（白名单本身是工作区级，目录按注册面展示）。
- 来源是推断：规则可解释、UI 明示，不假装精确；宿主未来若在定义里声明来源字段，分组自动切到“声明来源”。
- MCP server 名含 `__` 时前缀解析可能取短名；仅影响分组显示，不影响白名单判定（按完整工具名/前缀精确匹配）。
- 失效判定依赖当前运行时视图；工具在某会话因 preset/权限未启用（而非卸载）也可能被判失效——清理是显式动作且可恢复默认，接受该误差。


---

## 48. R40：会话级/宿主保留工具合成项——修掉「已失效」误判（2026-11-24）

对应需求：面板「中枢权限」的「已失效条目」组误把 `plugin_manager` 判为失效。它不在 `ctx.tools.definitions()` 的全局注册面，但中枢会话实际能调；一旦点「一键清理」会从白名单移除，中枢再也调不到（只能去 GUI 插件页重载），且页面显示为失效，误导用户。本轮未重载插件、未 commit/push，只读查证 DSH 本体（app.asar 0.2.2-rc.5，非仓库内旧的 0.2.2-rc.3 副本）。

### 48.1 只读查证结论（DSH 0.2.2-rc.5 安装体）

查证对象：`resources/app.asar` 内 `dsh/node_modules/@deepseek-ai/*` 的 `src`/`lib` 与 `dsh-base`、`dsh-web-app` 的 `cordis.patch.yml`、`presets/*.patch.yml`。

1. `dsh-tools/src/index.ts`：`ToolsService.definitions(scope?, toolSet?)`；不传 scope = **全局视图**，只含 `layers.global` 的注册。panel 服务挂在 profile 根，没有 agent scope，所以它拿到的永远不是「某个中枢会话实际可见工具」。
2. `dsh-web-app/cordis.patch.yml`：Web 面把宿主层的普通工具行全部 `disabled: true`（`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-skill`、`tool-todo`、`tool-web`、`tool-subagent-control`、`tool-subagent`、`tool-goal`、`tool-bash`、`tool-pwsh`、`tool-plugin-manager` 等），改由每个会话的 preset 挂载。
3. `dsh-web-app/presets/{standard,ptc,minimal}.patch.yml`：preset 在 **agent scope** 挂 `tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-schedule`、`tool-skill`、`tool-ask-user`、`tool-todo`、`tool-present`、`tool-subagent-control`、`tool-plugin-manager/tools` 等。`plugin_manager` 在 standard preset 里 `disabled: !!js "!ctx.get('profileContext')"`（有 profile 时启用），ptc preset 里 `disabled: true`。
4. `dsh-plugin-manager/src/tools.ts`：`@param ctx Agent-scoped tool registration context`，`ctx.tools.register({ name: 'plugin_manager' … })` —— 印证它是 agent 级注册，不在全局面。
5. `dsh-tools/src/index.ts`：`register()` 显式拒绝 `run_code`（`RUN_CODE_NAME` 是 PTC 传输保留名），所以它永远不在 `definitions()`，但中枢可用。
6. 同一条链路上的其他会话工具：`dsh-tool-ask-user`（ask_user_question）、`dsh-tool-subagent-control`（send_message/wait_agent/list_agents）、`dsh-tool-todo`（todo_write）、`dsh-tool-present`（present）、`dsh-tool-fs`（read/read_image）、`dsh-tool-fs-search`（glob/grep）、`dsh-tool-skill`（skill）、`dsh-tool-jobs`（job_output/job_list/job_kill）、`dsh-tool-schedule`（schedule_create/list/view/edit）均由 preset 在 agent scope 挂载，全局视图看不到。

**结论（名单）**：在中枢「协同 / 只读查看 / 会话控制 / 后台任务 / 调度」能力面内，确认全局 `definitions()` 缺失、但中枢实际可用的是上面 20 个名字（`HOST_SESSION_TOOLS`）。`memory_*` 由本插件在全局注册，不需要合成；`bash/gitbash_native/write/edit/office_*/subagent/goal/web_*` 也是 agent 级或第三方 shell 插件按 preset 挂载，但它们的可用性取决于所选 preset 与已装 bundle，工作区级面板无法诚实地标 `available: true`，因此不进本轮合成清单（仍可按名字手动加入白名单；后续宿主若提供按 scope 枚举再升级）。

### 48.2 合成清单与规则

实现集中在 `src/hub-policy.ts`（纯函数）：

- `HUB_CATALOG_GROUPS.hostSession = 'source:host-session'`，组 `kind: 'host-session'`、`synthetic: true`、`inferred: false`，标签「宿主会话工具」，hint 明示「不在全局注册面（宿主保留名 / agent 级注册 / 会话级 API），但中枢会话实际可用；合成项永不判失效，清理不会移除」。
- `HOST_SESSION_TOOLS` 是显式冻结清单，20 项，每项在 `HOST_SESSION_TOOL_EVIDENCE` 里有对应依据（宿主保留名 / agent 级注册 / 会话级 API），该依据同时作为面板项的 description，避免「靠猜堆名字」。
- `buildHubCatalog`：先按真实 `definitions()` 建档；再逐项补 `HOST_SESSION_TOOLS` 中**尚未出现**的名字，标 `available: true`、`synthetic: true`，来源 `source:host-session`；`plugin_manager` 额外带 `noteKey: 'pluginManager'`（动态路径也显示「关掉后中枢也不能重载插件」的既有警告）。**真实定义优先**：同名已注册时完全跳过合成项，描述/来源都取真实定义，不会重复。
- 合成项进入运行时映射后再算前缀：默认前缀 `schedule_` 匹配到合成的 `schedule_*`，因此不再被判失效；清理时前缀也保留。
- `cleanStaleHubPolicy`：把 `HOST_SESSION_TOOLS` 加入运行时名字集合，清理永不删除它们（与锁定项同等待遇）；但合成项**不是锁定项**——不在 `LOCKED_HUB_TOOLS` 里，用户仍可关闭 `plugin_manager` 等，关闭只影响白名单，不影响目录显示。
- `HubCatalogMeta.syntheticCount` 每次生成时报告合成项数量；面板元信息行显示「工具 N 项 / M 组 · 合成 K 项」。
- 内置回退路径（枚举失败）同样按 `HOST_SESSION_TOOLS` 把合成项放进「宿主会话工具」组并标 `available: true`（这是显式知识，不依赖运行时枚举）；回退仍不伪造失效判定。

### 48.3 面板变化

- 来源组新增「宿主会话工具」，组头与每个条目都带「合成」徽标（hover 说明「不在全局注册面…永不判失效，清理不会移除」）。
- `plugin_manager`、`run_code`、`ask_user_question`、`send_message`、`wait_agent`、`list_agents`、`todo_write`、`present`、`read`、`read_image`、`glob`、`grep`、`skill`、`job_output/list/kill`、`schedule_create/list/view/edit` 出现在该组，`available: true` 且不进入「已失效条目」。
- 搜索、折叠、勾选/保存/恢复默认、前缀放行等既有交互不变；合成项未锁定时可正常勾选，`plugin_manager` 关闭后保留原有警告文案，可重新勾选。
- 失效组现在只列真正缺失且不在合成清单里的名字（如真实卸载/改名的第三方工具），「一键清理」不会再把会话级工具删掉。

### 48.4 断言与闸门（实测）

- core-smoke 新增 `R40-1`：假 `definitions` 不含 `plugin_manager`/run_code，白名单含它们 → host-session 组、`available:true`、`synthetic:true`、`stale` 不含、清理保留；关闭后 `enabled:false` 且未锁定；真实定义存在时只出现一次、无 `synthetic` 标记、描述取真实值；组和项带合成标记。R39 断言按新模型更新（组顺序多 host-session、`schedule_` 由合成项匹配不再失效、失效前缀改用 `mcp__gone__` 覆盖）。
- mechanism-smoke 新增 `R40-2`：真实 `SupermemoryPanelService` + 假 `definitions` 驱动 `getHubPolicy`/`setHubPolicy`/`cleanupStaleHubPolicy`——plugin_manager/run_code 在 host-session 组且 available；清理回执「没有失效条目需要清理」且行内保留；关闭后再打开可重新勾选；恢复默认回来；真实注册时只出现一次、描述取真实值。
- `pnpm typecheck`：`tsc -p tsconfig.json` 与 `tsc -p tsconfig.client.json` 均 exit 0。
- `pnpm build`：exit 0；宿主 10 files / 714.25 kB（`lib/supermemory.js` 506.51 kB / 506514 bytes）、client 170.84 kB、wrap-client 165700 bytes。
- `pnpm smoke` 六套件全绿：core **34** / mechanism **104** / webui **35** / client-sim SIM SMOKE OK / capability **12** / workspace-scope **9**。
- `git add -A` 暂存；不 commit/push、不重载（由中枢重载）。

### 48.5 重载后验收步骤

1. 打开面板「中枢权限」，应出现「宿主会话工具」组，组头与项带「合成」徽标；组内能看到 `plugin_manager`、`run_code`、`ask_user_question`、`read`、`glob`、`grep`、`job_output`、`schedule_create` 等。
2. 「已失效条目」组应为空，或只剩真实卸载/改名的工具；`plugin_manager` 不再出现在失效组。
3. 取消勾选 `plugin_manager` → 保存 → 组内该项变未勾选（仍可见、可再勾选），失效组仍不含它；再勾选 → 保存 → 回来。
4. 点「恢复默认」→ `plugin_manager` 回到勾选态（默认白名单含它）。
5. 若当前白名单里还有真实失效条目，点「一键清理」→ 只清真实失效项；`plugin_manager`/run_code/其它合成项仍在白名单。
6. 真实注册 `plugin_manager` 的宿主（如 standard preset 的会话视图）不会出现两项：目录里只保留真实定义那一项。

### 48.6 假设与已知限制

- 合成清单是**显式维护**的：DSH 若改名/新增会话级工具，需要同步本清单；漏项仍会被旧逻辑判失效。选择显式清单而不是运行时推断，是因为全局 `definitions()` 结构上无法枚举 agent scope，而宿主没有「per-session 注册」字段。
- 合成项按「中枢会话的稳定能力面」声明 `available: true`：它不区分用户当前选的是 standard/ptc/minimal preset；若某 preset 未挂载某项，面板仍会显示为可用（工作区级策略本就无法 per-session 展示）。这是有意的取舍，避免把 preset 差异误报成「已卸载」。
- 实操/第三方工具（bash/gitbash_native/write/edit/office/subagent/goal/web）未合成：它们可能因 preset 或已装 bundle 不同而缺失，工作区级面板不能诚实断言可用；用户仍可用「添加自定义工具名」放行，清理时若它们不在全局面仍会被判失效（已知限制，留待宿主提供按 scope 枚举）。
- 合成项永不被清理，但仍可被用户关闭（非锁定）；`run_code` 同时是锁定项，关闭无效（与 R36 锁定规则一致）。
---

## 49. R41：设置页收敛 + 默认模型 + 侧栏单选高亮 + 会话名称直述（2026-11-24）

需求单把本轮记作「R32」，但 §42 已被 R32 占用、§47/§48 已推进到 R39/R40；为避免重复编号，本轮按顺序记为 **R41**（§49）。三项需求：

1. 「中枢权限」收敛进面板「设置」页签，设置页新增中枢/分支默认模型并持久化；
2. 修复「中枢会话（发现视图）」侧栏选中项的双高亮；
3. 所有会话名称去掉前置描述/品牌前缀/令牌前缀，直接描述工作内容，并一次性迁移存量标题。

### 49.1 需求①：设置页 = 权限 + 默认模型的单一入口

- **页签收敛**：删除独立 `hub-policy` 视图与页签，新增 `settings`（「设置」）。原 R36/R39 的中枢权限 UI（动态目录、按来源分组、搜索/折叠、白名单勾选、6 项锁定、失效条目一键清理、宿主合成项）**原样**嵌入设置页下半部，能力零删减；上半部是「默认模型」卡片。
- **持久化落点**：新表 `model_defaults`（schema.ts/store.ts 注册，v1 域兼容：无行即空表），一行一个工作区：`{ workspaceKey, hub?, branch?, updatedAt }`；选择结构 `{ provider, model, reasoningEffort? }`。新模块 `src/model-defaults.ts` 是读写唯一入口（read/写补丁：完整选择替换、`null` 清空单项、`reset` 删行、无行回退既有链路，从不抛给调用方）。
- **宿主契约**：panel 新增 `getModelDefaults(cwd)` / `setModelDefaults(cwd, patch)`；PANEL_DESCRIPTORS + client remote + client API + 类型同步（mechanism E1 的 id/arity parity 自动把关）。
- **生效点**：新建中枢会话在**无显式模型**时读取「中枢会话模型」默认（composer 显式选择优先）；新派发分支的解析顺序改为 `话题集默认 > 分支会话默认 > 中枢当前模型 > 宿主默认`，已有 per-member / per-topic-set 覆盖优先级不变（resume 仍 memberModel 优先），`fork` 同样带上分支默认。
- 设置页模型选择复用 composer 的 `<select>` 形式（目录来自 `listModelCatalog`，空目录仅「跟随默认」，未知/未列出的已存选择仍显示为自定义项）。

### 49.2 需求②：侧栏单选唯一高亮（根因）

- **根因**：`panel-page.tsx` 侧栏的 `current` 把两个状态源 OR 在一起：`sessionId === row.id || (view.kind === 'chat' && view.id === row.id)`。面板打开任一中枢聊天后，`view.id` 命中该行、`sessionId`（宿主当前会话）命中另一行 → 两行同时 `data-current="true"`。不是双 class、不是重复 key，而是两个「当前」语义被并置。
- **修复**：抽出纯函数 `src/rail-selection.ts#isRailCurrent`——聊天视图只认 `view.id`，其它视图只认 shell 的 `sessionId`，任何状态最多命中一行；面板改为调用它。
- **同类列表检查**：分支列表（全部/集内）与话题集列表只做「可点击打开」，没有选中态/高亮，不存在第二状态源；打开分支聊天时侧栏不点亮任何中枢行（已断言）。
- 断言：mechanism `R41-4` 用两行候选枚举，证明任何视图下 `filter(isRailCurrent)` 恰为 1 项（分支聊天为 0）。

### 49.3 需求③：会话名称直接描述工作内容

- **生成**：`title.ts` 新增 `stripLeadingDescription`（仅当「R31/R31-B/第 3 轮/Round 3/任务/分支/派发/请求/需求」后跟分隔符时剥离，重复 3 次；任务正文里「提到」轮次不会被误伤）与 `describeSessionTitle`（去 markdown/括号 → 去描述前缀 → 首行 → 48 字省略号；空文本→中性「新会话」）。
  - 中枢：`hubSessionTitle(sessionId, firstMessage)` = 首条用户消息的直接描述；无内容=「新会话」。**不再生成**『SuperMemory 中枢 · id4』。
  - 分支：`branchTitleFor(task)` 同规则（保持 48 字）；派发/恢复路径的宿主标题与 member 标题改为 `taskOnly`（`ensureMemberTitle(..., { taskOnly: true })`），不再拼「<话题集> · <任务>」；R31：/任务：等前缀被剥离。
  - 面板内新中枢在 rail 创建时无首条消息 → 标题为「新会话」；用户在面板里发出第一条消息后，若标题仍是中性/旧前缀，`sendSessionMessage` 会一次性升级为消息描述（人工改过的标题不覆盖）。
- **一次性迁移**（`hub-title-migration.ts` v2，marker `hub-titles` 版本 2）：
  - 中枢候选（顶层、非子代理、非插件分支）且标题匹配旧品牌前缀或 `新会话 ·` → 用 `sessionQuery.readSurface` 的首条用户消息生成直接描述，读不到内容则「新会话」；
  - 分支候选（`branch-*`/`fork-*`）→ 去掉**已知话题集标题 + ' · '** 前缀，再剥离描述性前缀；
  - 改名**之前**先写正证据 `hub_sessions` 记录（source `title-migration`）：R35 的记录迁移曾以品牌前缀为证据，改名会让它失效，记录才是角色判定的实际依据；
  - 同时清理 durable 标题：`dispatches.title` 与分支 member 标题，迁移/面板/卡片/管理台三面同步；dry-run 不写任何东西；会话未 attach 时保留 marker 让下次启动重试；
  - 人工改名的标题、子代理、有 parent 的普通会话、非插件分支一律不碰。

### 49.4 断言与闸门

- 新增 mechanism 断言：`R41-1`（生成/迁移：内容标题、分支去前缀、用户改名/子会话/子代理不碰、先写 hub 记录、durable 清理、marker v2、幂等、dry-run、no-host）、`R41-2`（默认模型按工作区持久化/单项清空/reset/无行回退）、`R41-3`（真实 `SupermemoryPanelService`：保存/读取/清空/reset；新建中枢用中枢默认、显式选择优先；标题取首条消息/中性名）、`R41-4`（侧栏单选唯一高亮）。
- `pnpm typecheck`：双 0；`pnpm build`：exit 0（宿主 10 files / 728.51 kB；client 177.00 kB → wrap 171557 bytes）；`pnpm smoke` 六套件全绿：core **34** / mechanism **107** / webui **35** / client-sim OK / capability **12** / workspace-scope **9**。

### 49.5 假设与非阻塞决策

- 轮次编号按实际顺序记 R41（见开头），不改历史小节。
- 旧的一次性标题修复（`title-migration.ts`，marker `titles`）与 `/memory merge --rename` 仍按「话题集 · 任务」命名；它们只在显式执行/首次升级时运行，R41 的迁移在其后运行会再清理一次。未改这两条既有语义，避免影响话题集根会话与合并命名。
- 迁移后多个无内容旧中枢都叫「新会话」（中性名，无乱码令牌）；用户可在宿主侧改名，或发首条消息由面板升级。
- 面板「设置」的模型下拉只列运行时目录（与 composer 一致）；目录为空时只能「跟随默认」。
- 在 DSH shell 输入框里直接发送首条消息不会触发面板侧升级（只有面板发消息会）；这是已知限制，见 §49.7。

### 49.6 用户侧验收（重载插件 + 刷新 GUI 后）

1. 面板页签：不再有「中枢权限」独立页签；「设置」内先看到默认模型（中枢/分支两个下拉 + 保存/恢复默认），下面是完整的中枢权限目录（来源分组、锁定 6 项、失效清理仍在）。
2. 设置默认模型 → 保存 → 关闭面板重开仍是保存值；「恢复默认」回到跟随链路。新建中枢（composer 不选模型）→ 会话使用的模型即中枢默认；显式选模型时以显式为准。
3. 侧栏：点亮任一中枢行只有该行高亮；在面板打开会话后不再出现「两行同时高亮」；打开分支聊天时中枢行不高亮。
4. 会话名称：新建中枢标题为工作内容（如「检查设置页签」），无『SuperMemory 中枢 · xxxx』；新派发分支标题为任务本身（无「R31：」「任务：」「<话题集> · 」前缀）；重启后存量旧标题被一次性清理，人工改过的名字保持不动。

### 49.7 未做 / 限制

- 分支会话无法重载插件（会 BRANCH_RELOAD_DENIED）；重载与最终 GUI 验收由中枢/用户执行。
- 未改 `title-migration.ts` 与 `topicset-merge` 的命名语义（见 §49.5）。
- shell 内首条消息不触发中枢标题升级（见 §49.5）。
- 宿主 `ctx.sessionQuery.readSurface` 不可用时，存量中枢迁移只能回退中性名（不会瞎猜内容）。


## 50. R42：会话名称前置描述收尾——前缀规则补强 + 冷会话兜底 + 迁移 marker 收敛（2026-11-24）

R41（§49）把「会话名称直接描述工作内容」落地并双推；重载后只读核验发现两类收尾
问题：① 存量标题里仍有未被剥离的前置描述（「R32 只读复核：…」「Rnn+空格」形式与
「项目：」「背景：」标签形式）；② 7 个冷会话的宿主标题仍是旧格式（1 个
「SuperMemory 中枢 · ry6q」+ 6 个「新会话 · xxxx」），而 `applySessionTitle`
只能改 live 会话，GUI 侧栏继续显示旧名。本轮修这两类问题。

### 50.1 需求①：前缀剥离规则补强（src/title.ts）

`LEADING_DESCRIPTION` 从「单一大杂烩正则」拆成两种形状，仍是正则字面量：

- **轮次令牌**（`R32` / `r7` / `R41-B` / `第 3 轮` / `Round 3`）：分隔符**或
  单个空格**都剥离——派发标题就是 «R32 只读复核：…» 这种形态；
- **描述标签**（`项目：` `背景：` `仓库：` `任务：` `需求：` `派发：` `请求：`
  等，含 R41 已有的 `任务书/任务/工作内容/分支`）：仍然**必须有分隔符**，所以
  «需求分析：…» 这种以标签词开头的正常标题不误伤。

两种形状都以 `^` 锚定：句中提到轮次（«参考 R31 的实现»）永远不剥。代价（明确
记录）：句首的 «R31 的需求» 这类文本现在会被剥成 «的需求»——这是「Rnn+空格」规则
的既定取舍，R41 的对应断言已按新语义更新。剥离仍最多重复 3 次（堆叠前缀
«R31：任务：…»）。

### 50.2 需求①：存量记录一次性清理（store 正规写路径）

新增 `scripts/cleanup-legacy-titles.mjs`（默认 dry-run，`--apply` 才写）。它
**不手改 JSON**：

- **域层**：从 `_dsh_src` 复制同版本（0.2.2-rc.3）的
  `@deepseek-ai/dsh-storage-domain` lib 到 `.probe/`（gitignored），为只存在于
  宿主 asar 内的 `@deepseek-ai/dsh-storage` 写最小桩（域层仅用
  StorageError/UNIT_NAME_RE/storageBackendServiceKey 三个符号）；schema 用插件
  自己的 `buildSchemas()`，域声明用 `store.ts` 新导出的 `supermemorySpec()`
  （openStore 随之重构为复用它，杜绝两份表清单漂移）。因此读有 zod 校验、写走
  域层 `putRecord` 写链；
- **介质层**：KvUnit 适配器包住 `~/.dsh/storages/supermemory.json`，每次写都是
  「读-改-写 + 临时文件原子替换」，与宿主并发写的丢失窗口压到最小。

清理前后样本（本次实跑，`--apply`）：

| 记录 | before | after |
| --- | --- | --- |
| dsp-mwthbp9n-aaw8cr | R32 只读复核：中枢-分支协同三条硬规则的代码落地质量 | 只读复核：中枢-分支协同三条硬规则的代码落地质量 |
| dsp-mwticfu5-zqaf83 | R34 只读复验：R33 修复是否真的关掉 6 个 P0/P1 | 只读复验：R33 修复是否真的关掉 6 个 P0/P1 |
| dsp-mwu4vzba-1y3xhv | R38 只读核验：重载后运行时数据是否落库 | 只读核验：重载后运行时数据是否落库 |
| dsp-mwu8ycbg-851kjw | 项目：F:\10-SuperMemory（DSH 插件 dsh-supermemory / S… | F:\10-SuperMemory（DSH 插件 dsh-supermemory / S… |
| session-mwkvs5ec-26dg8h（hub_sessions） | 背景：仓库 F:\10-SuperMemory（DSH 插件 dsh-supermemory）。面板页 src/cli… | 仓库 F:\10-SuperMemory（DSH 插件 dsh-supermemory）。面板… |

5 条全部经域层 `update` 写入并在同进程内读回 OK。

**已知限制（重要）**：宿主进程持有同一域，JSON 后端的 `single` 布局每次写都用
内存态整单重写——脚本落地后，宿主的下一次写可能把它覆盖回去（R23 的
`applyMemoryOrganize` 注释早已记下同一事实，这也是它必须在宿主内跑的原因）。


因此**权威清理是重启后的 hub-titles v3 迁移**（幂等，会再清一次，本轮已把
`hub_sessions` 行纳入 durable 清理范围）；脚本提供的是即时证据与写路径证明。
**本轮已实证覆盖**：脚本写入约 10 分钟后，宿主下一次整单重写（store 文件 mtime
20:05:40）把 5 条标题恢复成清理前的值——与上述限制完全一致，也再次说明为什么
迁移必须在宿主内跑。

### 50.3 需求②：冷会话的面板兜底（src/hub-sessions.ts）

- 新增 `isLegacyHubTitle(title)`：品牌前缀（`SuperMemory 中枢` 起头）或
  `新会话 · <id>` 形态为旧格式；**裸「新会话」是 R41 的中性名，不算旧格式**——
  这条界线保证兜底不会去改一个本来就干净的名字；
- 新增 `durableHubTitle(store, sessionId)`：纯 store 读（先 `hub_sessions`
  正证据行，再话题集 root 成员标题），不依赖 live 会话；
- `listHubSessions` 行映射：宿主标题匹配旧前缀模式**且**有记录标题时，展示
  `describeSessionTitle(记录标题)`（幂等：干净标题原样通过）；无记录则保留宿主
  标题。7 个冷会话因此在面板 rail 上显示记录名（如「新会话」/ 直接描述），
  不再显示「新会话 · xxxx」「SuperMemory 中枢 · ry6q」。

### 50.4 需求②：迁移 marker v3 收敛 + 首事件补改名（src/hub-title-migration.ts）

v2 的收敛条件是「pending === 0 才写 marker」，而冷会话永远 pending → 每次启动
全量重扫（线上 meta 里 `hub-titles` 行压根没写过，实证）。v3 改为：

- marker 记录 **id 集合**：`hubTitlesProcessedIds`（已改名/已验证干净/人工改名）
  与 `hubTitlesPendingIds`（匹配旧模式但当前不可 attach）；写入时与既有集合
  合并、按 `MARKER_ID_CAP`（500）截断，幂等；
- **每次非 dry-run 巡检都写 marker**（收敛条件改为「无 live 可重命名项」）；
- 新增 `finishPendingHubTitle(ctx, store, logger, sessionId)`：对 pending 集合里
  的会话，live 标题仍是旧模式才用首条用户消息改名（人工改名过 → 直接结算为
  clean，绝不覆盖）；
- 新增 `attachPendingHubTitleRename(...)`：一个 `session/event` 监听，pending
  集合在启动巡检落定后惰性载入一次，之后每次事件只做一次 Set 查找；冷会话
  **首次活动即补改名**并从 pending 移入 processed。index.ts 以 effect 挂载。

### 50.5 断言与闸门

- mechanism 新增 `R42-1`：前缀规则（Rnn+空格/标签形式、句中轮次不误伤、标签词
  无分隔符不剥）+ 冷会话兜底（旧前缀让位记录标题、无记录保留宿主标题、裸「新会话」
  不算旧格式）+ v3 收敛（不可 attach 候选进 pending 且 marker 仍写、二次启动
  already-done、首事件补改名与集合排空、hook 对已结算 id 不重改、hub_sessions
  行标题同步清理）。
- 闸门退出码（本分支实跑，工作区含并行分支的 relay 修复未提交改动，混合树全绿）：
  `pnpm typecheck` exit 0；`pnpm build` exit 0（宿主 + client 177.00 kB → wrap 171557 bytes）；


  `pnpm smoke` exit 0：core **34** / mechanism **112**（含本分支 R42-5 与并行分支 relay 的
  R42-1..4）/ webui **35** / client-sim OK / capability **12** / workspace-scope **9**。
- **提交/推送归属**：并行分支（中断 relay 重复投递修复）与本节改动同工作区在途，中枢另派
  集成提交轮（dispatch `dsp-mwunlqrv-ptfpgb`）把两部分一次性提交并双推；本节不单独提交，
  避免工作区竞争。集成时注意：本分支测试标签已避让为 `R42-5`（relay 占用 R42-1..4），
  DEV-NOTES 本节占 §50，relay 部分建议接 §51。

### 50.6 假设与非阻塞决策

- 「项目：」「背景：」等标签只在**带分隔符**时剥离；「仓库 F:\…」（无冒号）保留
  为描述一部分，不额外造规则。
- 句首 «R31 的需求» 被剥成 «的需求» 是「Rnn+空格」规则的既定取舍（见 §50.1）。
- 冷会话宿主标题的最终改名时机是「首次活动」而非「被打开」：宿主没有暴露
  attach 生命周期事件，`session/event` 是成本最低的实证信号；面板兜底保证
  打开前展示也已正确。
- 一次性清理脚本与重启迁移双轨：脚本管即时证据，迁移管最终一致（见 §50.2 限制）。
- 本轮不改 `title-migration.ts`（marker `titles`）与 `topicset-merge --rename`
  的命名语义（§49.5 的决定继续有效）。

### 50.7 用户侧验收（重载插件 + 刷新 GUI 后）

1. 面板左侧 rail：7 个旧格式冷会话显示记录标题（「新会话」或直接描述），不再出现
   「新会话 · xxxx」「SuperMemory 中枢 · ry6q」；
2. 打开其中任意一个会话并发一句话：宿主标题被补改成直接描述（侧栏同步），之后
   面板与宿主显示一致；
3. 话题集 root 中枢（session-mwkvs5ec）标题为「仓库 F:\10-SuperMemory…」类直接
   描述，无「背景：」前缀；
4. 派发/分支列表里的存量任务标题无「Rnn 」「项目：」前缀；重启后复查
   `~/.dsh/storages/supermemory.json` 的 `meta.hub-titles` 行含 version 3 与
   processed/pending 集合（pending 随冷会话被打开而排空）；
5. 新建派发/分支标题继续为任务本身（R41 行为不回退）。

### 50.8 未做 / 限制

- 冷会话宿主标题在「首次活动」前不会被宿主同步改写（面板已兜底展示）；宿主侧栏
  在该窗口内仍显示旧名，这是宿主能力所限，非插件可改。
- 分支会话不能重载插件；重载与 GUI 验收由中枢/用户执行。
- 一次性清理脚本在宿主运行期间的写入可能被宿主下一次整单重写覆盖（见 §50.2），
  以重启迁移为准。



---

## 51. R42：中断任务 relay 重复投递修复（持久幂等 + 同批 twin 抑制 + 公告持久增量）

### 现象与根因（只读诊断，store + hub 会话日志双向实证）

用户报告「中断的任务被多次送回中枢」。诊断证据：

- 真实 ledger（`~/.dsh/storages/supermemory.json`，只读）里 4 组**同 payload 双键**回执
  （如 `dlv-dsp-mwumfv62-8a4nhh` 与 `dlv-dsp-mwumg5vc-byit3a`，enqueued 相距 260ms，
  均 confirmed）；hub 会话日志（zstd 多帧解码）里同一任务的两条 `⏹ 中断终态`
  relay 先后落账（seq 135 / 161），该 hub 全程只发过一次 `memory_dispatch`
  （seq 36，且首报 `unknown tool` 错误 → 模型重试派发 → 同分支同任务两条派发记录）。
- 另有 `dlv-resume-<hub>` 多条（多条 pending 从未确认）：中断清单 notice 每次重载后
  整批重投。

根因（四个路径，前两个是真正的「重复」，后两个是「丢失/重投」）：

1. **同批 twin 双投**（observe.ts `settleInterruptedDispatches`）：两条同分支同任务的
   派发在同一次巡检里都被标记 interrupted，各按自己的 `dlv-<dispatchId>` 投一份逐字
   相同的回执 → 中枢一次中断收到 2 份。
2. **notice 内存去重不跨重载**（resume.ts `notifyInterruptedDispatches`）：签名表
   `NotifyState.signatures` 是纯内存，插件重载后清空 → 同一批中断任务被整批再公告
   一次；清单刷新（新中断加入）也会把已公告的整批重列。
3. **reconcile 失败回执键不统一**（reconcile.ts `failureDelivery`）：键是
   `dlv-fail-<branchSessionId>`（按分支，不是按派发），与巡检的 `dlv-<dispatchId>`
   守卫不是同一个键 → 分支已死的派发会被 reconcile 和巡检**各投一次**；且同一分支
   两条派发都死时后者被前者撞键吞掉（ledger 里存在零回执行的派发）。
4. **deliver 自身无持久守卫**（observe.ts `deliver`）：巡检/对账/notice 三条路径都靠
   调用方各自的前置检查，检查与投递之间有 await（partialSummary 冷读），并发或重载
   窗口下会双投；已投行被重复 `put` 还会抹掉 confirmed 状态。

### 修复（持久幂等为主，twin 抑制与公告增量为辅）

- **observe.ts `deliver()`（:474）**：新增**持久守卫**——outbox 行已 `relayed`/
  `confirmed` 时任何路径都不再发送、也不再 put（保护确认态）；只有从未投出的
  `pending`/`failed` 行才允许重投（at-least-once 的重试，不是重复）。
- **observe.ts `settleInterruptedDispatches()`（:725）**：同一批巡检里
  「同分支 + 同任务」只投一份回执； twin 行只落 ledger（`status: relayed` +
  `suppressedOf: <代投派发 id>`），永不重投。集合按批清空——换一批/换一天重新派发
  同一任务仍正常告知。
- **observe.ts `flushObserve()`（:613）**：`suppressedOf` 行在自愈重投路径里同样跳过。
- **reconcile.ts `failureDelivery()`（:68）**：键改为规范键 `dlv-<dispatchId>`，与巡检
  守卫/deliver 守卫同一键空间——分支已死的派发从此只投一次，同分支多派发不再互相吞。
- **resume.ts `notifyInterruptedDispatches()`（:521-563）**：公告改**持久增量**——
  `dispatches.interruptNoticedAt` 落库标记，每条派发最多被公告一次；重载后签名表清空、
  清单刷新都只补新增的。幂等键按批次稳定 `dlv-resume-<hub>-<签名散列>`，不同批次的
  pending 行互不覆盖。
- **schema.ts**：`dispatches.interruptNoticedAt`、`outbox.suppressedOf` 两个可选字段
  （旧介质读作缺省，域保持 v1 兼容）。

### 明确不做（范围取舍，写进汇报）

- **不跨批抑制续跑链**：原派发已公告中断、其续跑派发（resumeOf）后来也失败时，续跑
  仍会收到自己的回执——它是带独立回执的另一次派发，吞掉它会藏掉「重试也失败」这一
  新信息（ledger 与 memory_resume 清单仍可查）。同批 twin 抑制已覆盖用户实际撞到的
  「一次中断两份相同 relay」。
- reconcile path 2 对 `relayed` 未确认行的重启重投保持原语义（at-least-once 的既有
  设计，inbox 已在队列里的情况有专门检查）。

### 回归覆盖与闸门

- `scripts/mechanism-smoke.mjs` 新增 4 条（宿主无关，假 store + 假 hub 计数 followup）：
  R42-1 同派发多次巡检 + 重载（新 deps、同一 ledger）只投 1 次；R42-2 deliver 持久
  守卫（relayed/confirmed 不重投、不覆盖确认）；R42-3 同分支同任务双派发只投 1 份
  （twin 行 `suppressedOf` 代投标记）；R42-4 中断公告持久增量（重载/清单刷新只报新增）。
- 闸门：`pnpm typecheck` 双 0 错；`pnpm build` exit 0；`pnpm smoke` 六套件全绿
  （core 34 / mechanism 112 / webui 35 / client-sim SIM SMOKE OK / capability 12 /
  workspace-scope 9）。
- **未重载插件**（分支内 reload 会自杀）：需中枢在 GUI 侧重载后，store 里的
  `dlv-resume-<hub>` 旧行保持惰性（不再被引用），新键与 `interruptNoticedAt` 标记
  随首次巡检自然生效。
- 本轮改动**未提交**：工作树同时有另一个分支正在进行中的 R42「会话名称」改动
  （src/title.ts、src/hub-title-migration.ts、src/index.ts、src/hub-sessions.ts、
  src/store.ts、DEV-NOTES §50、scripts/cleanup-legacy-titles.mjs 等，mtime 均在
  20 分钟内），且 schema.ts / mechanism-smoke.mjs / lib/ 为双方共用——建议该分支
  到终态后由中枢一次性提交（同 R30 集成轮做法）。

---

## 52. v1.1.0 发布轮：R32–R42 能力合集 + 双端 Release（2026-11-24）

### 背景与定级

- v1.0.1（tag v1.0.1，对象 e37ad0f）之后本地又落了三个提交并已双推：87f7ab1（feat(round-41) 集成提交，实际涵盖 R32–R41 全部改动）、1efbe89（fix(git-sync)：GitHub API 补推增强）、07b0dec（fix(round-42)：relay 重复投递修复 + 会话名称收尾）。三端 main 一致于 07b0dec 后本轮做发布。
- 定级 **minor → v1.1.0**：区间含新功能（设置页收敛、默认模型持久化、会话名称直述体系、中枢权限白名单/动态目录、工具合成项），非纯修复。

### 改动清单

- `package.json` 版本 1.0.1 → 1.1.0；`CHANGELOG.md` [1.1.0] 条目（新增/修复/工程/兼容性/已知限制）；`README.md` 版本行、`INSTALL.md` 三处示例版本号同步。
- 本小节（§52）。

### 闸门与打包

- 闸门三连全绿：`pnpm typecheck` 双 0 错；`pnpm build` exit 0；`pnpm smoke` 六套件（core 34 / mechanism 112 / webui 35 / client-sim OK / capability 12 / workspace-scope 9）。
- 打包 `node scripts/package-release.mjs` → `release/dsh-supermemory-1.1.0.zip`（文件数与 sha256 见提交信息）；解压全文件 grep 敏感身份串 0 命中；临时目录解压 + `node scripts/install-into-dsh.mjs --dry-run` 自检通过（dry-run 的「profile 依赖」FAIL 为脚本既定语义：不写盘、比对期望 link 与现网 profile 指向开发工作区，非包缺陷）。

### 提交、tag 与双端推送

- 提交「release: v1.1.0 …」+ 附注 tag v1.1.0；两端分别独立推送（Gitea=Zry 账号、GitHub=FrogMoo 账号，推前 credential fill 探测 + API 留证），推后 `git ls-remote` 核对三端 main+tag 一致，零分叉。
- Release 页：GitHub 建 v1.1.0 Release 并上传发布包；Gitea 同建（用 Zry 凭据）。上传后核对服务端资产 digest 与本地一致。

### 备注

- 本轮提交作者身份为 FogFrost <88362780+FrogMoo@users.noreply.github.com>（repo-local config；--global 未设置）。

---

## 53. R43：分支卡片点击不再跳「新建」+ 中枢/分支会话名称说清主题（2026-11-24）

对应用户三项缺陷（①分支会话点卡片跳到新建 ②中枢名称固定「新会话」③中枢与分支名称过于简略）。
①②同源：中枢会话名裸「新会话」既是缺陷本身，又让卡片头部按钮的可及名命中新建拦截正则。
代码改动 + 闸门全绿；未重载、未提交（由中枢集成轮负责）。

### 53.1 ① 卡片点击跳到「新建」——根因与修法

- **根因**：`src/client/new-session.tsx` 的 shell「新建会话」入口是 document 级 **capture** 监听，
  命中条件 = 最近的 `button/[role=button]/a` 的可及名（aria-label + title + **textContent**）匹配
  `/(新建|新的?)\s*会话|新建对话|新对话|new\s+(session|chat|conversation)/i`。
  聊天卡片的头部就是一个 `<button>`，其文本是「来自 <来源会话> 的执行请求 …」——而来源会话
  （中枢）的名字常年是裸「新会话」，`新的?\s*会话` 恰好命中「新会话」。于是点卡片（展开/收起）
  被当成点「新建会话」：preventDefault + selectPanel + createHubSession，用户看到的就是「跳到新建」。
  原有护栏 `target.closest('[data-sm-panel]')` 只保护面板，不保护会话区里的卡片。
- **修法（两处，纯插件侧）**：
  1. `new-session.tsx`：capture 里新增 `if (target.closest('[data-supermemory-card]') !== null) return`
     ——卡片自带 `data-supermemory-card` 标记（R32 起就有），精确跳过自己的表面；
  2. `chat-card.tsx`：卡片头部 onClick 改为先 `stopPropagation()` 再切换展开——
     capture 监听在 document 层早于 React 根监听，气泡阶段的 stop 拦不住它（所以第 1 处是必须的），
     但这一处能挡住任何**祖先气泡处理器**（行点击/导航）把「只想展开卡片」的点击吃掉。
- **残留风险（已记录）**：拦截器按「可及名包含新建会话」匹配，会话区内若出现别的 `<button>/<a>`
  且其文本含这些词（例如用户消息里的链接），理论上仍会被误拦。卡片是本次报告的唯一真实案例；
  更一般的做法是限定只匹配侧栏/头部的控件，但宿主没有稳定的区域属性可依赖，故未做。

### 53.2 ② 中枢名称固定「新会话」——根因与修法

- **根因**：R41 起 `hubSessionTitle(id, firstMessage)` = 首条消息直述，**无内容即裸「新会话」**。
  从侧栏「新建会话」或面板「＋新中枢会话」创建的中枢首条消息为空 → 名字就是「新会话」；
  唯一的升级路径 `refreshHubTitleFromMessage` 只在**面板里发消息**时触发，
  在 shell 会话里打字的那条路从不升级（R41 已知限制）→ 名字永久停在「新会话」。
- **修法**：
  1. **默认就有意义**（`src/hub-sessions.ts`）：`hubSessionTitle(sessionId, firstMessage, cwd)` →
     「<工作区名> · <主题/首条消息摘要>」（`HUB_TITLE_MAX_CHARS=60` 截断）；无主题 →
     「<工作区名> · 新会话」（至少说清是哪个工作区）。无 cwd 时退化为 R41 形状（主题/裸回退）。
     工作区名取路径最后一段（`workspaceLabel`）。
  2. **shell 路径也补名**（`src/hub-title-migration.ts` 新增 `attachHubTitleFromFirstMessage`）：
     监听 `session/event` 的 `user/message`，对**有 hub_sessions 记录的插件中枢**、且当前标题仍是
     中性名（`isNeutralHubTitle`）时，用与创建完全相同的规则命名。护栏：只认 `source.kind==='user'`
     （relay/公告/回执不拿来命名）、每会话每进程只升一次、人改过或宿主标题服务起过名的一律不覆盖。
  3. **存量也升级**：hub-titles 迁移的候选条件从「旧品牌前缀/pre-R31 形态」扩展到
     「中性名」（`isNeutralHubTitle`），冷会话的 `finishPendingHubTitle` 增加 live header.cwd 作为
     工作区回退（无 hub 记录时也能带工作区名）。
  4. **面板/管理台列表兜底**：`listHubSessions` 的「旧前缀让位记录标题」从 `isLegacyHubTitle`
     扩展到 `isLegacyHubTitle || isNeutralHubTitle`——冷会话宿主名是中性名时也展示记录里的主题。
  5. `panel.ts` 的 `refreshHubTitleFromMessage`（面板路径）改用同一函数 + 同一中性名判定，两条路一致。

### 53.3 ③ 名称过于简略——加长预算

- 分支任务标题预算 `TITLE_TASK_SNIPPET_CHARS=48` → **`TITLE_BRANCH_TASK_CHARS=60`**
  （`src/title.ts` 新增常量；`ensureMemberTitle` 的 taskOnly 路径与 `branch-meta.ts` 的
  `BRANCH_TITLE_MAX_CHARS` 都改读它，宿主标题/成员标题/面板行三处同值）。
- 取舍：**未**给分支加「分支：」前缀——侧栏徽标已标明分支身份，前缀只吃预算；任务书的「或」允许二选一。
- 中枢总预算 60 字（含「工作区名 · 」前缀），主题部分 48 字，超出部分以 … 截断。
- 话题集 root 会话仍走 `<话题集标题> · <任务>`（话题集名比工作区名信息量更大），未加工作区前缀。

### 53.4 断言与闸门

- mechanism-smoke **R43-1**（新增，113 项，+1）：hub 命名形状（工作区+主题/无主题/无 cwd/60 字预算）、
  中性名判定（可升级的四种形态 vs 须保留的人名/宿主名）、分支 48→60 的截断差异、
  shell 路径首条消息补名（只认 user 消息/只升中性名/一次性/无 hub 记录不碰/人名不覆盖）、
  面板列表对中性宿主名的兜底。
- client-sim 新增两类 R43 断言：**可驱动的**——无头渲染卡片并调用头部 onClick，断言
  `stopPropagation` 被调用且卡片标记了 `data-supermemory-card`；**构建产物护栏**——
  `lib/client.js` 必须包含 `[data-supermemory-card]` 跳过守卫（点击链路在 useEffect 里，
  无法无头驱动，故对出货源码断言）。
- 既有断言按新规则更新（非删除）：R41-1 迁移计划/记录标题期望值加工作区前缀（用 `workspaceLabel(cwd)`
  推导，不写死目录名）、R42-5 冷会话改名期望值加前缀、R41-3 新建中枢标题两处、
  R30 分支标题预算 48→60。
- 闸门：`pnpm typecheck` 双工程 0 错；`pnpm build` exit 0；`pnpm smoke` 六套件全绿——
  core **34** / mechanism **113** / webui **35** / client-sim **OK** / capability **12** / workspace-scope **9**。
- 插件未重载、未 commit/push（分支约束）；需中枢/GUI 重载并刷新 GUI 验收。

---

## 54. v1.2.0 发布轮：R43 卡片点击修复 + 会话名称说清主题（2026-11-25）

### 背景与定级

- v1.1.0（tag v1.1.0，对象 19e541d）之后区间仅一个提交 9ecea34（feat(round-43)：分支卡片点击不再跳「新建」+ 中枢/分支会话名称说清主题；14 文件 +706/−86，含 lib 重建），已双推、三端 main 一致于 9ecea34 后本轮做发布。
- 定级 **minor → v1.2.0**：区间含新功能（中枢命名默认带工作区+主题、shell 路径补名、分支标题预算 48→60），非纯修复。

### 改动清单

- `package.json` 版本 1.1.0 → 1.2.0；`CHANGELOG.md` [1.2.0] 条目（新增/修复/工程/兼容性/已知限制）；`README.md` 版本行、`INSTALL.md` 三处示例版本号同步。
- 本小节（§54）。

### 闸门与打包

- 闸门三连全绿：`pnpm typecheck` 双 0 错；`pnpm build` exit 0；`pnpm smoke` 六套件（core 34 / mechanism 113 含 R43-1 / webui 35 / client-sim OK 含 R43 可驱动+产物护栏 / capability 12 / workspace-scope 9）。
- 打包 `node scripts/package-release.mjs` → `release/dsh-supermemory-1.2.0.zip`（文件数与 sha256 见提交信息）；解压全文件 grep 敏感身份串 0 命中；临时目录解压 + `node scripts/install-into-dsh.mjs --dry-run` 自检通过（dry-run 的「profile 依赖」FAIL 为脚本既定语义：不写盘、比对期望 link 与现网 profile 指向开发工作区，非包缺陷）。

### 提交、tag 与双端推送

- 提交「release: v1.2.0 …」+ 附注 tag v1.2.0；两端分别独立推送（Gitea=Zry 账号、GitHub=FrogMoo 账号，推前 credential fill 探测 + API 留证）；GitHub 若遇 §11 连接重置，按「先单推 Gitea 保底 + API 补推/退避重试」处置。推后 `git ls-remote` 核对三端 main+tag 一致，零分叉。
- Release 页：GitHub 与 Gitea 分别建 v1.2.0 Release 并上传发布包；上传后核对服务端资产 digest 与本地一致。

### 备注

- 本轮提交作者身份为 FogFrost <88362780+FrogMoo@users.noreply.github.com>（repo-local config；--global 未设置）。


---

## 55. R45：重复工作固化为技能（skill）——替代流程型组合工具（2026-11-25）

对应需求 D：`memory_toolize` 把重复流程编译成 `sm_composite_*` 组合工具（固定入口 + 预演 + confirm），
生成后几乎不被调用，等于没有效果。本轮把「重复工作的沉淀」改到 DSH 的 skill 机制：**检测重复事务 → 生成给模型看的技能**
（何时用/决策清单/步骤/坑/验证/反例），组合工具保留为向后兼容的一键入口，可执行能力（capability）不变。

### 55.1 设计结论（分工与落点）

- **skill（主路径）**：判断型、易变的重复工作。落盘到 `<项目根>/.dsh/skills/<name>/SKILL.md`
  （项目根 = 最近含 `.git` 的祖先；宿主本地 provider 的最高优先级 rank 100，天然按工作区隔离）。
  无 git 工作区回退 `<DSH_HOME>/skills`，名字带 `sm-ws<token>-` 前缀做命名空间隔离。
- **组合工具（兼容）**：固定短子序列的一次调用；`memory_toolize accept` 仍生成组合工具。
  自动生成开关默认关闭（`maintenance.autoComposite=false`；旧 `autoToolize` 显式 true 仍生效）。
- **capability（不变）**：可执行入口命令（默认预演 + 写操作 confirm）。
- **为什么更可能被调用**：skill 的 name+description 每步都在会话的 available_skills 目录里（宿主持久注入），
  description 写成「何时用」的短句；正文按需由 skill 工具加载。组合工具是注册表里的一个工具，模型没有「该用它」的目录提示。

### 55.2 改动文件

- `src/skill-forge.ts`（新增，约 950 行）：草稿生成（信号/能力/手工）、SKILL.md 渲染与解析、
  项目根/用户根解析、幂等写入（同名 version+1 + changelog，人工编辑保留正文，仅统计更新不升版）、
  启停/改描述、`tool_memory` kind='skill' 镜像行、`detectRepeatedTransactions`、`syncRepeatedTransactions`、`bumpSkillUse`。
- `src/toolize.ts`：`ToolizeConfig.autoSkill`；`recordTurnSequences` 跨阈值时同步落 skill；新增 `sweepSkillDrafts` 启动扫尾。
- `src/activity.ts`：一次请求内的重复窗口也沉淀 skill；`skill` 工具加载 `sm-*` 时累加使用计数。
- `src/index.ts`：新增 `maintenance.autoSkill`（默认 true）/ `autoComposite`（默认 false），旧 `autoToolize` 默认 false；
  boot 时 `sweepSkillDrafts`。
- `src/maintenance.ts`：把 `autoSkill` 透传给序列记录。
- `src/tools.ts`：`memory_toolize` 新行为——`register` 未给 entry 时产出 skill（name/title/description/whenToUse/body/tags），
  显式 entry 仍走 capability；`name + enabled` 启停；list 输出新增 `skills`；工具描述改成「skill 为主、组合工具兼容」。
- `src/panel.ts` + `src/client/remote.ts` + `src/client/index.ts` + `src/client/panel-page.tsx` + `src/client/locales.ts`：
  设置页签最小插入「已生成的 skills」卡片（名称/版本/加载次数/启用状态/行内改路由描述/启停），
  新增远程方法 `listSkills` / `updateSkill`（两端 descriptor 同步，parity 断言仍成立）。未改动既有页签结构。
- `scripts/skill-smoke.mjs`（新增，13 组）+ `package.json`（`smoke:skill`，并加入 `pnpm smoke` 链）。
- `DEV-NOTES.md` 本节。

### 55.3 检测与幂等规则

- 输入：durable `signals`（滑动窗口序列，阈值 = `maintenance.signalsThreshold`，排除 nearmiss/capability 行）
  + `tool_memory` 中 `useCount` 达阈值的能力行（重复「任务类型」）。命令/文件/检索模式从真实 samples 提取。
- 输出草稿：可读标题、≤500 字（宿主目录上限）的路由描述、whenToUse、正文六节；名字 kebab-case 且稳定（流程 hash 后缀）。
- 幂等：定义（description+body）完全一致 → `unchanged`，只刷新 `sm-occurrences`/updatedAt，不升版；
  定义变化 → `version+1`，changelog 最新在前；检测到人工编辑（正文哈希 ≠ 上次生成哈希）→ `preserved`，只更新统计，
  绝不覆盖人工正文。正文不嵌入时间戳/计数，避免「每次 tick 都升版」。
- 文件是事实来源（重启后仍在）；`tool_memory` 行只镜像 title/tags/description/path/useCount/status（schema 无 version 字段，
  zod 会剥掉未知键，因此版本/变更史只写 frontmatter）。

### 55.4 验证（本轮实测）

- **真实宿主端到端发现**：用真实代码在 `F:/10-SuperMemory/.dsh/skills/` 生成一个 skill 文件后，
  会话的 available_skills 目录下一次 step 即出现该条（name+description）；再调用真实 `skill` 工具，
  provider=filesystem、resourceBase 指向该目录、正文六节完整返回。删除文件后目录同样即时消失——
  证明「写盘即可被 skill 工具发现」与重启存活（文件持久、无内存注册）。
  验证后已删除该合成样本，工作区不残留演示 skill。
- `node scripts/skill-smoke.mjs`：16/16 通过（R45-S1..S16：草稿/落盘/frontmatter 可解析/幂等/升版/人工编辑保护/启停/改描述/识别/隔离/面板/兼容/手工登记/运行时接线/启动扫尾/自动增长上限）。
- `node scripts/capability-smoke.mjs`：12/12 通过（旧能力注册与路由未回归）。
- `node scripts/client-sim-smoke.mjs`：通过（descriptor parity + 客户端注册未破坏）。
- `npx tsc -p tsconfig.client.json`：0 错。
- **未完成/外部阻塞**：`pnpm typecheck`（host 工程）被并行分支在 `src/prestep.ts` 的半成品编辑阻塞
  （`Cannot find name 'clipAtBoundary'`，非本轮文件）；core/mechanism/workspace-scope 同样因并行分支
  `hub-branches.ts` 的 `clipMarked is not defined` 失败，webui 因分支行投影断言失败。按并行约束记录后继续，未触碰他分支文件。
- 未跑 `pnpm build`（并行分支共用 lib 产物，任务约束禁止）；面板改动仅经 client 工程类型检查 + client-sim，**未做 GUI 视觉验收**。

### 55.5 已知限制

- 草稿是确定性模板（从工具序列/样本生成），不调用 LLM 写「经验」；正文质量取决于样本里的命令/文件，完全没样本时只有骨架。
- 能力型 skill 的触发阈值复用 signalsThreshold；能力 useCount 很高但定义已过时的场景只给提示，不自动改能力。
- 共享用户目录（无 git 工作区）靠 `sm-ws<token>-` 前缀隔离；若用户手工改名前缀，会从该工作区列表里消失（文件仍在）。
- 自动路径每个 skill 根最多生成 12 个（`SKILL_MAX_PER_ROOT`，防滑动窗口在启动扫尾时刷爆目录）；手工 register 不受此限。
- 面板卡片是设置页签的追加块；任务 B 若改动设置页签布局，需要 review 合并（本轮只做最小插入）。
- 使用计数依赖 `tools/post-execute` 观察到 `skill` 工具调用；宿主若不经该事件（替代 UI）加载技能则不计。

### 55.6 用户三步验收

1. 让同类流程自然重复 `signalsThreshold` 次（默认 3），或直接 `memory_toolize register` 一个 skill；
   打开 设置 → 「已生成的 skills」应看到名称/版本/加载次数，并可启停/改描述。
2. 新会话里看 available_skills 是否出现该 skill（name + 「何时用」描述），让模型做同类任务，确认它调用 skill 工具加载正文。
3. 检查 `<仓库>/.dsh/skills/<name>/SKILL.md`：frontmatter 含 name/description/disable-model-invocation/version/changelog；
   手动改正文后再触发一次生成，确认正文被保留（status=preserved）且 changelog 记录统计更新。


---

## 56. R46：发布资产补漏——DSH 插件面板装不上（GitHub release 只有 zip）→ 补 .tgz 资产与稳定别名（2026-11-25）

对应问题：在 DSH「插件 → 安装插件」里填 GitHub 仓库后，安装器报找不到可用 release 包/无法安装。排查同时覆盖宿主解析规则、GitHub 实际发布状态与本仓库的发布脚本。

### 56.1 证据链（只读查证 + 实测）

**A. 宿主安装器没有「找 GitHub release」这一步。**

- `@deepseek-ai/dsh-plugin-manager/src/install-spec.ts:70-93`：安装输入只解析为 4 类——npm 包名、git 仓库（`github:`/git URL/hosted repo URL）、`.tgz`/`.tar.gz`（URL 或绝对路径）、绝对本地目录。
- 同文件 `:25` 的 hosted-repo 正则只匹配 `host/owner/repo`；`:31` 的 tarball 正则只认 `.tgz`/`.tar.gz`。
- 在 DSH 0.2.2-rc.5 的 `dshx` 源码里 grep `/releases`、`releases/latest`、`api.github.com`、`zipball`、`codeload`：**0 命中**。宿主从不读 GitHub Releases 列表，也不下载 release 资产。
- 用编译后的真实解析器（`dsh-plugin-manager/lib/types/install-spec.js`）逐条验证：

  | 输入 | 解析结果 |
  |---|---|
  | `https://github.com/FrogMoo/SuperMemory` | `{kind:'git', host:'github.com'}` ✅ |
  | `github:FrogMoo/SuperMemory` | `{kind:'git'}` ✅ |
  | `FrogMoo/SuperMemory`（裸 owner/repo） | ❌ `not a package name the registry accepts` |
  | `.../releases/latest` | ❌ `a URL must point at a git repository or a tarball` |
  | `.../releases/download/v1.2.0/dsh-supermemory-1.2.0.zip` | ❌ 同上 |
  | `.../releases/download/v1.2.0/dsh-supermemory-1.2.0.tgz` | `{kind:'tarball', host:'github.com'}` ✅ |
  | `.../archive/refs/tags/v1.2.0.tar.gz` | `{kind:'tarball'}`（但这不是 npm-pack 目录结构，见下） |

- `dsh-plugin-manager/src/github-connection.ts:38-45`：git 仓库安装前先跑 `git ls-remote`，默认 5 秒超时（`index.ts:330`），只对 `kind:'git'` 生效；tarball 直链不走这个检查，由 pnpm 自己取。

**B. 本仓库 GitHub 发布状态（API 实测，2026-11-25）。**

- `GET /repos/FrogMoo/SuperMemory` → 200，`private=false`、`default_branch=main`、`pushed_at=2026-11-24T16:13:24Z`，仓库名大小写正确，未被归档/禁用。
- `GET /releases` → 4 条非 draft、非 prerelease：`v1.0.0`、`v1.0.1`、`v1.1.0`、`v1.2.0`；`/releases/latest` → `v1.2.0`。
- 每个 release 仅有一个资产：`dsh-supermemory-<版本>.zip`（v1.2.0：1,960,695 B，`application/zip`）。**没有任何 `.tgz` 资产。**
- 仓库无 `.github/workflows`；发布由本地 `scripts/github-api-release.mjs` 创建 tag/Release/上传资产，因此不存在「CI 自动补资产」的兜底。

**C. 发布包本体的结构问题（二次证据）。**

- `release/dsh-supermemory-1.2.0.zip` 内是手动安装目录：顶层 `dsh-supermemory-1.2.0\`，包含 `package.json`/`lib`/`node_modules`/`scripts/install-into-dsh.mjs`；它不是 npm tarball（npm tarball 必须以 `package/` 为根），且当前 Compress-Archive 在 zip 里写入了反斜杠路径（Windows 可用，跨平台解压有风险）。
- 用 `pnpm pack` 生成的 `.tgz` 是 `package/package.json`、`package/lib/supermemory.js`、`package/lib/client.js`、`package/cordis.patch.yml` 结构；在临时目录 `pnpm add <tgz>` 实测 exit 0（首次 9.8s / 缓存 263ms，+5 包，安装后 `node_modules/dsh-supermemory` 含 `lib` 与 `cordis.patch.yml`）。

**D. 网络旁证。**

- `github.com` HEAD 约 19.08s；release zip 下载 30s 只到 0.85MB/1.96MB；`git ls-remote` 1.4s 可通过 5s 预检，但 `pnpm add https://github.com/FrogMoo/SuperMemory` 在本机 >5 分钟未完成（已终止）。因此「git 仓库地址」这条路在本机不稳定；`.tgz` 更小且绕过 git clone/预检，是更可靠的路径。
- 本机 profile 日志旁证：`C:/Users/admin/.dsh/profiles/desktop/.plugin-manager/logs` 下**没有本次 dsh-supermemory 的 operation 日志**（没有 pnpm 运行记录），只有一条 2026-10-17 的空 `github-connection-l0iPj0/git.log`。说明这次输入在 `inspect` 解析阶段就被拒绝，根本没走到 pnpm；与「填了 release 页 / zip 资产 / 裸 owner-repo」的情形一致。

### 56.2 根因判定

1. **主因（本仓库发布资产缺口）**：DSH 插件面板只接受 git 仓库或 `.tgz/.tar.gz`，而本仓库的 release 只有 `.zip`。用户按「Release 包」的直觉去填 release 页/zip，宿主在 pnpm 之前就拒绝；即使填 git 仓库，本机到 github.com 的大文件传输也很慢。
2. **次因（文档缺口）**：INSTALL/README 只写了「下载 zip 解压 + install-into-dsh.mjs」的手动路径，没有给出插件面板可填写的输入形式，也没有说明裸 `FrogMoo/SuperMemory`、release 页、zip 都会报什么错。
3. **非原因**：release/tag 缺失、仓库私有、大小写/重命名、API 限流、资产名含空格/非 ASCII——均已逐项排除；宿主版本本身也没有解析 release 的能力（不是「找不到某一个资产」，而是「根本不查资产」）。

### 56.3 修复改动

- `scripts/package-release.mjs`
  - 新增 5b 步：`pnpm pack --pack-destination release` 生成 `release/dsh-supermemory-<版本>.tgz`（npm-pack 结构），并复制稳定别名 `release/dsh-supermemory.tgz`。
  - 校验 tarball：必须有 `package/package.json`、`package/lib/supermemory.js`、`package/lib/client.js`、`package/cordis.patch.yml`；拒绝反斜杠路径（`tar` 校验用 `cwd + basename`，避免 Windows 盘符被 GNU tar 当远端主机）。
  - 新增 `--tarball-only`（不重建 zip/staging，仅校验面板包）与 `--out <dir>`（输出目录），用于无副作用 dry-run。
- `scripts/github-api-release.mjs`
  - `--asset` 改为可重复；默认资产 = 版本化 zip + 版本化 tgz + `release/dsh-supermemory.tgz` 稳定别名。
  - 上传前按文件名删除同 release 的旧资产；tgz 用 `application/gzip`，zip 用 `application/zip`。
- `INSTALL.md`
  - 新增「方式 A：在 DSH 插件面板安装」，给出稳定 tgz URL、git URL、本机绝对路径三种可接受输入；
  - 新增「安装器规则」表：裸 owner/repo、release 页、zip 资产均明确标 ❌ 及宿主原文报错；
  - 故障排查补「找不到插件 / invalid spec」「无法访问 GitHub / 超时」「安装后没反应」三行。
- `README.md` §5.1：面板安装与手动 zip 两条路径并列，明确 zip 只用于手动安装。
- `scripts/core-smoke.mjs`：新增 `R46-1`，回归断言发布脚本产出 tgz + 稳定别名、GitHub 双资产上传、文档只给安装器可接受的输入。
- 本地验证产物（未提交）：`release/dsh-supermemory-1.2.0.tgz`、`release/dsh-supermemory.tgz`，用于当前 v1.2.0 的临时面板安装。

### 56.4 验证（本轮实测）

- `node scripts/package-release.mjs --tarball-only --out /tmp/sm-release-check` → exit 0；tarball 695.9 kB；sha256 已打印；稳定别名生成；结构校验通过。
- 用该 tarball 在临时目录 `pnpm add /tmp/sm-release-check/dsh-supermemory.tgz` → exit 0（263ms 缓存命中，+5 包），安装目录含 `lib/client.js`、`lib/supermemory.js`、`cordis.patch.yml`。
- 真实 DSH 解析器逐条输入验证见 56.1 A 表（git ✅ / 裸 owner-repo ❌ / release 页 ❌ / zip ❌ / tgz ✅）。
- `node --check scripts/package-release.mjs`、`node --check scripts/github-api-release.mjs` → OK。
- `node scripts/core-smoke.mjs` → 36 checks passed（含 R46-1）。
- `pnpm typecheck`：本轮只改 `.mjs` 与文档，未触及 TS；如并行分支的 TS 半成品未收敛，按并行约束记录、不修改他人文件。

### 56.5 发布 v1.2.1 清单（本轮不执行）

1. 版本收口：`package.json` version 1.2.1，README 版本号/CHANGELOG 同步；
2. 构建：`pnpm build`（本分支按约束未跑，需由协调分支/中枢执行）；
3. 打包：`node scripts/package-release.mjs` → 生成 zip、版本化 tgz、稳定别名 tgz；
4. 提交 + 打 tag `v1.2.1`（不 push/不发布，本轮禁止）；
5. `node scripts/github-api-release.mjs <commit> --tag v1.2.1 --notes <notes.md>`（会同时上传 3 个资产）；
6. 验收：`GET /releases/latest` 的 assets 含 `dsh-supermemory.tgz`；`HEAD https://github.com/FrogMoo/SuperMemory/releases/latest/download/dsh-supermemory.tgz` 返回 200；
7. 在一个**可丢弃**的 DSH profile 里用稳定 URL 安装一次，确认插件启用、重启后 `memory_*` 工具出现，再交付用户。

### 56.6 用户三步验收（当前 v1.2.0 即可先做）

1. 打开 DSH「侧边栏 → 插件 → 安装插件」，输入本机绝对路径 `F:\10-SuperMemory\release\dsh-supermemory.tgz`（已由本轮生成；也可等 v1.2.1 发布后填稳定 URL `https://github.com/FrogMoo/SuperMemory/releases/latest/download/dsh-supermemory.tgz`）。
2. 等安装完成，**完全退出并重启** DSH Desktop；插件页确认 `dsh-supermemory` 为启用态。
3. 新开会话，确认侧边栏 SuperMemory 面板出现、模型可见 `memory_*` 工具；若失败，把安装对话框的日志全文（pnpm/git 输出）留下，按 INSTALL 故障排查表定位。

### 56.7 已知限制 / 未做

- **未发布新 release**：GitHub 上 v1.2.0 仍然只有 zip；稳定 tgz URL 在 v1.2.1 发布前会 404。本轮只生成并通过本地路径验证。
- **未跑完整 build**（并行约束）：本地 tarball 使用当前 `lib/`（v1.2.0 已提交产物）；若其他分支的源码改动要进入发布包，必须先由协调方统一 build 再打包。
- **宿主侧格式未改**：DSH 仍不接受 zip/release 页；本轮用「补 tgz 资产 + 文档说清」绕过，未改宿主（只读查证）。若上游愿意支持 zip/自动 release 解析，可另提 issue。
- **zip 跨平台**：Compress-Archive 的反斜杠路径未改（只影响手动 zip 在非 Windows 解压；tgz 已校验无反斜杠）。若要彻底修，可改用 tar/7z 生成 zip，但会改变现有手动安装包格式，留待发布轮评估。
- 本地 `release/*.tgz` 为**未暂存**产物；按本轮禁止 `git add`，是否纳入仓库/Release 由协调方决定。


---

## 57. R44：面板页签结构——中枢页签去管理卡 / 新增「分支会话」页签 / 记忆页签去增加入口（2026-11-25）

并行组 grp-mww38ga9-3kcte4 的「面板 UI 三项」。只改 client 侧（panel-page.tsx / locales.ts）+ core-smoke 断言；
宿主远程方法与 webui 路由未动（方法仍被别处使用，按需求保留）。

### 57.1 ① 「中枢会话」页签删除两张管理卡

- 删除「全部话题集」卡（`key:'allSets'`）与「全部分支会话」卡（`key:'allBranches'`）整块渲染，
  连同只服务它们的 `allSetForm`/`allSetTitle` 状态、`createAllSet()`（无调用者后一并移除）与
  `hub.allSets*` 三组中英文案。
- 宿主 `listAllTopicSets` / `listAllBranches` **保留**：前者仍被快速启动的话题集 chips 与话题集页签使用，
  后者迁往新页签；`refreshHub` 仍同路刷新两份数据（切页签即有新数据）。
- 中枢页签现在只剩：派发卡 + 回执 + 本中枢的分支（BranchList）+ 当前会话。

### 57.2 ② 新增「分支会话」页签（跨话题集全量分支）

- `View` 增 `{kind:'branches'}`；`tabProps` / `body` / 页签行三处接通，顺序为
  **中枢会话 | 话题集 | 分支会话 | 记忆 |（固化能力）| 设置**（core-smoke 对页签顺序做断言）。
- 行内容与原卡一致：分支标题、状态徽标、共享中枢数、并行组标记、所属话题集 + 最后活动 + 派发次数、
  标签 chips、分支 id；点击沿用 `openChat(branchSessionId)`（与原有分支行交互相同）。
- 筛选：话题集下拉（与 `allSets` 共用）+ **关键字搜索**（标题/标签/分支 id/所属话题集，本地过滤），
  带计数行「显示 {shown} / {total} 个分支会话」与清空按钮；空态/加载沿用既有 EmptyState 与 refreshHub。
- 冷启动兜底：首次进入页签且 `allBranches` 为空时按需 `api.listAllBranches(cwd)`（宿主方法不变）。

### 57.3 ③ 「记忆」页签删除「增加记忆」入口

- 删除整个表单块（标题/标签/正文三个输入 + 「记住」按钮 + 失焦自动补全提示 + `sm-form-col` 容器），
  以及只为它服务的 `newMemory/newMemoryTitle/newMemoryTags/shapeAuto` 四个 state 与
  `fillMemoryShape()`（其唯一调用点是该表单的 onBlur）。
- i18n 同步清理中英各 8 个死键（`memory.new` / `memory.add` / `memory.new.placeholder` /
  `memory.title.placeholder` / `memory.tags.placeholder` / `memory.shape.hint` / `memory.shape.auto` /
  `hub.allSets*`），记忆空态 hint 改为「记忆由中枢/分支在会话中写入，这里只浏览与管理」。
- `suggestMemoryShape` 远程方法与 `splitTags` 工具函数**保留**：前者是稳定 API（mechanism-smoke 有断言），
  后者仍被记忆编辑器与工具编辑器使用；管理台 `/memory/create` 路由不属于面板，未动。

### 57.4 断言与闸门

- core-smoke **R44-1**（35 项，+1）：两张卡与增加表单确已不在（源码级）、branches View/body/tabProps/
  branchesView/openChat 均已接通、搜索状态存在、`listAllBranches` 仍是数据源、死键中英对称清零、
  页签顺序断言、新键中英齐全。
- 闸门（本线，禁完整 build 以免与并行分支的 lib 交错）：`pnpm typecheck` 双工程 0 错；
  core **35** / mechanism **113** / webui **35** / capability **12** / workspace-scope **9** 全绿；
  client-sim 用**临时目录隔离构建**（`npx tsdown -c tsdown.client.config.ts --outDir <tmp>` + 手工 wrap）
  跑通 `SIM SMOKE OK`，未触碰 lib/。

## 58. R47：注入截断修复——预算化裁剪、显式省略与复取线索（2026-11-25）

**症状**：中枢每一步注入的记忆卡、过程内补充卡、relay 结果、以及面板/管理台/工具回执里的
摘要行，都是用裸 `slice(0, N)` 截的。卡片在 2400 字处突然停在半句；标签可能只剩半截
（`｜标签: 构建、闸`）；被切掉的部分既没有字数也没有任何「怎么补看」的线索，中枢于是
按半句结论回答，用户还以为那就是全部。多卡超预算时也无法判断到底丢了几条。

**定位（位置 → 旧上限 → 旧截断方式 → 用户可见症状）**

| 位置 | 上限 | 旧写法 | 症状 |
| --- | --- | --- | --- |
| `src/prestep.ts:141` 开局记忆卡 | 2400（`recall.maxChars`） | 整卡 `.slice(0, maxChars)` | 半句/半标签，无省略说明 |
| `src/prestep.ts:197` 过程内补充卡 | 6000（每请求） | 拼好后 `clampText` 硬切 | 同上，且目录块被切一半 |
| `src/recall.ts` `renderRecallCard` | — | 无预算，交给调用方切 | 截断点落在卡片之外 |
| `src/inrequest.ts` `renderRepeatCard` | — | 无预算 | 同上 |
| `src/retrieval.ts:131` `renderRecordLine` | — | 无预算（按设计） | 工具结果/面板详情整条展示，不动 |
| `src/relay-text.ts:40` relay 安全阀 | 65536 | `slice` 硬切 | 分支结果停在半句 |
| `src/route.ts:157` 话题提示 | 80 | `summary.slice` | 话题集梗概半句 |
| `src/questions.ts:179/214/224/306` | 2000/1500/1000/120/200/40 | `clip()` 硬切 + 列表二次 40 硬切 | 问题正文/进度/分支任务半句 |
| `src/group.ts:54` 并行组标签 | 40 | `task.slice` | 任务名半词，无标记 |
| `src/hub-branches.ts:105` 分支标题回退 | 32（旧调用 20）/48 | 字符 `slice` + `…` | 分支名半词 |
| `src/tools.ts:682/736/971` | 80/80/40 | `slice` + `…` | 版本摘要、话题集梗概、派发清单半句 |
| `src/resume.ts:209/545` | 160/120 | `partial.slice` | 「已完成部分」半句 |
| `src/panel.ts:442` 面板对话预览 | 1200 | `slice(0, maxChars-1)+…` | 会话消息半句 |
| `src/commands.ts:282/286` `/memory wrap` | 120/500 | `slice` | 梗概以半句**写入库**（持久化） |
| `src/topicset-merge.ts:764` | 120 | `slice+…` | 合并预览半句 |
| `src/web/app.js:387/390/436/519` 管理台 | 48/90 | `slice` | 记忆行、派发卡半句 |

**修法：一个共享裁剪模块 + 预算由渲染器自己管**

- 新增 `src/clip.ts`（此前一轮中途失败留下的半成品，本轮补全并接管所有调用点）：
  `clipAtBoundary(text, max, minRatio=0.4)` 句界裁剪（句号/问号/分号/换行/省略号 → 逗号顿号 →
  空白 → 最后才硬切，代理对不劈开）；`clipWithNote(text, max, hint)` 句界裁剪 + 显式省略注
  （`…（原文 N 字，已省略 M 字，复取：memory_recall 「标题」）`，注本身算进预算，≤6 次收敛）；
  `clipMarked(text, max)` 标签/短字段用（0.6 窗口 + `…`）；`dropNote(k)` 整卡计数；
  `charCount()` 统一按码点计数。
- `src/recall.ts:211` `renderRecallCard` 与 `src/inrequest.ts:254` `renderRepeatCard` 改为
  **按优先级降级**：头部（+话题集提示）先付钱 → 整条记录 → （补充卡）组合目录 → 正文句界裁剪
  + 省略注 → 整条丢弃 + 计数。预算按码点、每行预留一个换行，**整卡保证不越界**；溢出时用真实
  省略注长度重排（≤3 次）；极端小预算再退回「无引文短注」，仍放不下就整卡不注入（宁可无卡，
  不注入半截卡）。`prestep.ts` 两处改为 `{ budget: config.maxChars }` /
  `{ budget: Math.min(config.maxChars, remainingChars(...)) }`，并删掉整卡 `.slice`。
- 预算常量与理由：`RECALL_BODY_MIN = 64`（正文+省略注低于 64 字时，切成「…（原文…）」后
  几乎不剩结论，不如整条丢掉并计数）；`HINT_MIN_ROOM = 96`（话题集提示不得把记录挤没，
  否则卡片只剩前言）；`clipWithNote` 预留 48 字 ≈ 最短省略注（收敛起点）；`clipMarked` 的
  0.6 窗口（40 字预算若从 40% 处切只剩十几个字，标签就认不出了）；卡片预算来自既有配置
  `recall.maxChars=2400`、`recall.repeat.maxCharsPerRequest=6000`（`src/index.ts:141/148`），
  `canInjectCard` 的 200 字地板不变。relay 安全阀 65536 只换裁剪点，题注会略超上限（安全阀
  不是内容策略，原设计如此）。
- 其余展示/回执路径统一改走 `clipMarked`：`tools.ts` 版本摘要/话题集梗概/派发清单、
  `questions.ts` 中枢问题清单的分支任务、`resume.ts` 两处「已完成部分」、`panel.ts` 面板对话
  预览、`commands.ts` `/memory wrap`（写入库前就按句界切，避免半句持久化）、
  `topicset-merge.ts` 合并预览；管理台 `src/web/app.js` 新增浏览器侧 `clipText`（同语义，
  静态资源按请求读取，无需构建）。`prestep.ts` 的 `commitCard` 也改成码点计数，与卡片预算同单位。

**回归（core-smoke 新增 R47-1…R47-7、mechanism-smoke 新增 R47-8）**

- R47-1 裁剪原语：三种裁剪都不越上限、正文落句界、标签带 `…`、代理对不劈开。
- R47-2 超预算记忆卡（380 字正文 × 2 条，预算 400）：整卡 ≤ 400、标题/标签完整、
  正文带「原文/已省略/复取」、丢卡计数为 1、被切正文以句号收尾再接注。
- R47-3 预算内记忆卡：正文一字不少、无任何省略标记、话题集提示保留。
- R47-4 多卡超预算（6 条 × 380 字，预算 600）：丢整卡且计数 = 缺失条数。
- R47-5 预算扫描（200→2400 步长 37 × 1/2/4/6 条 = 248 张卡）：不越界、无半标签、丢卡必有计数。
- R47-6 过程内补充卡：目录块先于正文牺牲、有空间时原样出现、只有目录时也被显式裁剪。
- R47-7 源守卫：prestep/inrequest/tools/questions/resume/panel/commands/合并预览/管理台/relay
  不再裸切内容字段（源码级断言，防回退）。
- R47-8（mechanism）：`renderRepeatCard` 带预算时整卡 ≤ 预算、目录先牺牲、省略注带复取线索；
  不带预算的旧调用（A6）行为不变。

**闸门（本轮实测，未跑完整 build / 未重载插件）**

- `pnpm typecheck` 双工程 **0 错**；core **43**（36→43，+R47-1…R47-7）、
  mechanism **114**（113→114，+R47-8）、webui **35**、client-sim **OK**、capability **12**、
  workspace-scope **9** 全绿。
- 未做：`pnpm build`（并行分支在收尾，lib 产物会交错）、插件重载、git add/commit/push。

**遗留与假设**

- `lib/` 未重建：本轮的修复要生效需在收尾轮 build + 重载插件（源码与测试先行）。
- 标题类字段（`deriveTitle`/`clipEllipsis`）仍是字符级裁剪：标题在写入时就已封顶 48/60 字，
  改它会牵动 R41/R42 的会话命名语义，本轮不动。
- `src/topic-shape.ts:159` 给 LLM 的 `dispatch.task.slice(0, 160)` 仍是硬切：那是提示材料，
  不是用户可见输出，未改以免影响话题集生成。
- 管理台的 `clipText` 与宿主 `clipMarked` 是两份实现（浏览器侧不能 import TS），语义一致；
  若日后改宿主语义，管理台需同步。
- 预算极低（< 头部+最短注，约 110 字）时卡片整体不注入——假设「不注入」优于「注入越界/半截卡」。
- `memory_recall` 工具结果本身不裁剪（整条正文就是它的契约），只修了其中的列表摘要行。

**用户三步验收（收尾轮重载插件后）**

1. 在中枢问一个能命中长记忆的问题：注入卡里应能看到 `…（原文 N 字，已省略 M 字，复取：memory_recall 「标题」）`，
   标题与 `｜标签: …` 完整；若丢卡，末行是 `…（已省略 k 项…）`——数一下丢的条数对不对。
2. 把 `recall.maxChars` 调到 400 再问同一问题：卡片仍在 400 字内、没有半句、丢卡计数正确。
3. 打开面板「记忆」详情/管理台记忆列表、跑一次 `memory_history`、再 `/memory wrap`：
   摘要行都以句读收尾并带 `…`，话题集梗概不再以半句入库。


---

## 59. R44–R47 集成收口轮：四线合并 + 轮次归一 + 全量闸门（2026-11-25）

四条并行分支（面板页签 / 技能化 / 发布资产 / 注入截断）在同一工作树里合并为一次可交付提交。
本轮**不发布 release、不打 tag**（用户已选「先集成验收，再发 v1.2.1」）。

### 59.1 轮次映射（归一后）

| 轮次 | 主题 | DEV-NOTES |
|---|---|---|
| R44 | 面板页签结构：中枢去两张管理卡 / 新增「分支会话」页签 / 记忆页签去「增加记忆」 | §57 |
| R45 | 重复工作固化为 DSH skill（组合工具退为兼容入口） | §55 |
| R46 | 发布资产补漏：npm-pack .tgz + 稳定别名 + 文档只给安装器可接受的输入（**原误记 R56**，本轮全部改名） | §56 |
| R47 | 注入/展示路径截断修复：预算化裁剪、显式省略与复取线索 | §58 |

- 归一动作：scripts/core-smoke.mjs 的 R56①②③ 断言标签与 R56-1 汇总行、DEV-NOTES §56 的两处引用与标题
  全部改为 R46；全仓再无 R56 残留。§55/§57/§58 的既有小节编号未动。
- 复核时未见「R44 用于预算裁剪」一类的轮次串味措辞；预算/裁剪相关断言与叙述都已在 R47（§58）名下，
  故无需改写语义，只补 §56 的轮次标签。

### 59.2 合并复核与修复

- 四条线均在：面板页签（panel-page / locales / core-smoke R44-1）、技能化（skill-forge / toolize / activity /
  panel / tools / skill-smoke）、发布资产（package-release / github-api-release / INSTALL / README / core-smoke R46-1）、
  注入截断（clip + 8 个调用点 + core-smoke R47-1..7 + mechanism R47-8）。
- 无冲突标记、无重复声明与重复 ok() 标签、package.json 可解析且无重复键、locales 中英键数一致（273/273）。
- 修掉的集成残留：
  1. src/clip.ts 开头有一段重复的 /**（上一轮中途失败留下的半成品痕迹）→ 删除；
  2. src/clip.ts / src/recall.ts / src/inrequest.ts 缺文件末尾换行 → 补回；
  3. src/tools.ts 在 HEAD 是 CRLF、工作树是 LF：Git 的 core.autocrlf=input 会把提交内容统一成 LF，
     故本次提交里该文件表现为整文件 EOL 归一（实际逻辑改动 +102/−14，git diff --ignore-cr-at-eol 可见）；
     src/prestep.ts 工作树的 CRLF 同样由 git 归一为 LF（无 diff 噪声）。
- src/clip.ts 是新增的**未跟踪**文件，已纳入同一提交（漏 add 会直接 build 失败）。
- release/*.tgz（1.2.0 版本化包 + 稳定别名）为本地验证产物，**未纳入本次提交**，发布轮重建。

### 59.3 闸门（全部真跑，非临时目录）

- pnpm typecheck：宿主 + client 双工程 **0 错**（exit 0）。
- pnpm build：exit 0；宿主 12 文件 809.47 kB（新增 clip-* 与 skill-forge-* chunk，入口 supermemory.js 545.05 kB），
  client lib/client.js 175.74 kB（wrap 后 170340 B）；lib/ 产物已更新且 chunk 引用无悬挂。
- pnpm smoke：七套全绿——core **43** / mechanism **114** / webui **35** / client-sim **OK** /
  capability **12** / workspace-scope **9** / skill **16**。
- 单跑复核：node scripts/skill-smoke.mjs → 16 组通过；node scripts/webui-smoke.mjs → 35 passed。
- 打包脚本 dry-run：node scripts/package-release.mjs --tarball-only --out <临时目录> → exit 0，
  tarball 716.8 kB、结构校验通过、稳定别名生成（产物写临时目录，未污染 release/）。

### 59.4 提交与推送

- 单条集成提交（中文提交信息列出四条线 + 轮次 + 闸门结果），含源码、断言、文档与 lib/ 产物；
  提交后按 docs/git-sync.md 双推（origin 首位 GitHub、次 Gitee；fetch 走 Gitee），本地/Gitee/GitHub 核验同一 SHA。
- 遗留：R47 的修复要生效需重载插件（本轮执行）；面板页签 / 省略标记 / 设置页签 skills 三项由用户点开验收。

---

## 60. R48：任务级 skill 识别 + 旧「工具序列壳子」清理（2026-11-25）

### 60.1 问题

R45 把重复工作固化成 DSH skill 后，自动路径把「连续出现了哪些工具」当主体特征，
宿主 skill 目录堆出 `sm-flow-bash-bash-…` / `sm-ws…-flow-run-code-run-code-…`：
描述统一是「当任务需要按 A → B 的顺序反复处理同类改动时加载」，没有对象、参数、坑与验证，
还会挤占 available_skills 的路由注意力。R48 把识别主体改成「做过的事」。

### 60.2 任务签名（src/task-signature.ts）

- **文本锚点**：原始任务/派发文本第一行（≤180 字）作为 headline；动词取 headline 中最早出现的
  动作词（修/改/实现/清理/发布/同步/验证…，中英各一套），对象取 headline 中的中文名词（受控词表）
  与 ASCII 标识符（`skill-forge`、`gitee`、`tgz`…）。
- **真实工作证据**：文件/目录族（read/edit/write 的 file_path、命令里的路径、任务文本里的路径）与
  命令家族（`pnpm git:sync`、`pnpm typecheck`、`git push`、`tar` …）只做佐证与正文事实；
  只有 headline 没有任何可命名对象时才回退到证据对象。
- **key** = `<verb>/<primary-object>`（`fix/skill-forge`、`sync/gitee`、`release/package`）。
  工具序列完全不参与 key / 名称 / 描述 —— 这正是不会退化回 `sm-flow-*` 的结构性保证。
- **拒绝条件**（一律不产出）：没有任务文本或文本 <6 字；只有 2 连工具序列且无对象；只有
  `ls`/`git status`/`pnpm build` 这类泛化命令；对象只有工具词（bash/read/run_code…）；
  置信度 <0.5。没有失败/回退证据时正文写「待补充」，不编造。

### 60.3 命名、描述与正文

- 名称 `sm-<verb>-<object>[-<object2>]`：`sm-fix-skill-forge`、`sm-sync-gitee-github`、
  `sm-release-package-tgz`、`sm-refactor-panel-tab`。保留 `sm-` 命名空间（面板/清理/共享根隔离依赖它）。
- 描述写「当任务属于「修复 X」这一类（涉及 …）时加载：真实步骤、关键坑与验证方式（任务级经验，不是工具序列）」，
  **不含统计数字**（occurrences 只进 frontmatter），重复检测同事实才能 byte-stable。
- 正文六节：触发条件（历史请求原文截取 + 文件/命令家族）、决策清单、步骤纲要（真实命令/文件）、
  关键坑（只写样本能证明的：命令多次出现、精确编辑、检索空结果；其余「待补充」）、验证方式（历史验证命令）、反例。
- frontmatter 新增 `sm-task-key`：同一任务重命名/合并时按 key 找回原文件，不新建近似名。

### 60.4 合并、阈值与上限

- 同一任务签名的不同工具序列写同一个 `ws/<ws>/task/<key>` signal（`sessions`/`dispatches` 上限 20/10），
  因此天然归并成一个 skill；重复检测只走持久化幂等/升版，不再产生近似名。
- 名称可读性（`isReadableTaskSkillName`，拒绝 flow/bash/read/edit 等工具词）与
  `taskNameSimilarity ≥ 0.85` 的近似草稿直接丢弃；共享根里不同 `ws<token>` 不算近似。
- 阈值：同任务 **≥3 次**（`maintenance.signalsThreshold`）且 **≥2 个会话/派发**（新增
  `maintenance.skillMinSessions`，默认 2）；新增 `maintenance.skillRecencyDays`（默认 30 天）
  做时间衰减：超窗不再自动新增/升版。
- 每个根自动 skill 上限 **8**（`SKILL_MAX_PER_ROOT`，manual register 不占额度；已存在 skill 总能更新）。
- 旧 `<tool>><tool>` signal 仍可用于显式打开的组合工具（默认关），但**永不生成 skill**；
  启动扫尾 `sweepSkillDrafts` 只看 `task:` signal。

### 60.5 存量清理（可回滚、幂等）

- `archiveShellSkills()`：只认 `sm-source: sequence` 且名字/描述符合工具序列壳子的 skill；
  manual / capability / task 一律跳过。目录整体移动到 **`<skills 根>-archive/<name>`**（兄弟目录，不删除），
  每个根写 `manifest.json`（原名/原路径/归档路径/时间/原因/版本/描述），并把 mirror 行标 retired。
- 入口：插件启动时自动扫（`discoverSkillRoots` = `$DSH_HOME/skills` + store 里各工作区的
  `<repo>/.dsh/skills`），以及 `memory_toolize cleanup` / `pnpm skill:cleanup [--dry-run]`。
- 本次实机批量归档 **22 条**：`C:\Users\admin\.dsh\skills` 10 条
  → `C:\Users\admin\.dsh\skills-archive\`；`F:\10-SuperMemory\.dsh\skills` 12 条
  → `F:\10-SuperMemory\.dsh\skills-archive\`。第二次执行归档 0（幂等）；随后运行中的旧插件又补写 1 条（同名），
  已用 `-dup-*` 归档，项目根 manifest 共 13 条。
- 回滚：把 `<root>-archive/<name>` 移回 `<root>/<name>` 即可；manifest 保留原路径。
- **注意**：清理时运行中的旧插件仍会在同一请求内按 run_code 窗口补写 1 条壳子；新代码重载后
  启动扫尾会把它归档，之后不再生成。清理完成后需要重载插件让新识别逻辑生效。

### 60.6 闸门

- `pnpm typecheck`：宿主 + client 双工程 0 错。
- `pnpm build`：exit 0；宿主 12 文件 858.08 kB（入口 550.91 kB，新增 skill-forge-* chunk），
  client 175.74 kB（wrap 后 170340 B）；lib chunk 引用已更新。
- `pnpm smoke`：七套全绿——core 43 / mechanism 114 / webui 35 / client-sim OK /
  capability 12 / workspace-scope 9 / skill **23**（S1–S23，新增任务签名否定、合并、壳子不生成、
  命名、阈值衰减、清理幂等、manual 保护）。

### 60.7 风险

- 任务文本过短或只有泛化指令时宁可不出 skill（自动生成量会显著下降，这是有意的）。
- 同一任务的不同措辞可能落到不同 key（动词/主对象不同）→ 两个 skill；目前靠命名相似度丢弃
  近似项，不做跨 key 合并。
- 正文事实来自最近 5 个样本；样本不足时坑与步骤会标「待补充」，置信度显示为低/中。
- 长 dispatch 文本以 headline 锚定；headline 与实际工作对象不一致时（例如标题很泛）可能命名偏泛。


---

## 61. v1.2.1 发布轮：R48 任务级 skill + 面板安装资产（2026-11-25）

### 61.1 定级与范围

- v1.2.0（tag `fdfe716`）之后区间为 `55d8455`（R44–R47 集成）+ 本轮 R48 提交。区间含新功能
  （任务级 skill 识别、存量壳子归档、面板 tgz 资产），按语义化版本取 **patch → 1.2.1**；用户已批准发布。
  R44–R47 在 v1.2.0 之后合入，一并在本版交付，CHANGELOG 用「同时包含」标注而不重复细节。
- `package.json` 版本 1.2.0 → 1.2.1；`README.md` 版本行、`INSTALL.md` 示例版本与 tgz 说明、
  `CHANGELOG.md` [1.2.1] 同步；本小节。

### 61.2 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 12 文件 **858.08 kB**（入口 `supermemory.js` 550.91 kB），client
  `lib/client.js` 175.74 kB（wrap 后 170340 B）——与 §60 一致，lib/ 为全新产物。
- `pnpm smoke`：七套全绿——core **43** / mechanism **114** / webui **35** / client-sim **OK** /
  capability **12** / workspace-scope **9** / skill **23**。

### 61.3 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.2.1.zip` | 1,998,049 | `a81962694d67fbdac75a28e480df5bed7a61df7cf0205611e5627ac694e1416f` |
| `dsh-supermemory-1.2.1.tgz` | 767,830 | `650ca211cec3cc18bc1d733201d1147940b693b272a80b8667ba642f31fdee5d` |
| `dsh-supermemory.tgz`（稳定别名） | 767,830 | 同上（字节一致） |

- tgz 结构校验：`package/package.json`、`package/lib/supermemory.js`、`package/lib/client.js`、
  `package/cordis.patch.yml` 均在；无反斜杠路径；包内 version=1.2.1。
- 安装自检：临时空目录 `pnpm add`（`auto-install-peers=false`，模拟宿主提供 peer）→ exit 0，
  259ms（含缓存复用；总耗时 1s），+5 包，安装版本 1.2.1，`lib/supermemory.js` 存在。

### 61.4 入库边界

- `.gitignore` 新增：`.dsh/skills/`、`.dsh/skills-archive/`、`.dsh/r48-delayed-cleanup-*.json`、
  `release/*.zip`、`release/*.tgz`、`release/*.tar.gz`（staging 目录规则原有）。
- 本轮 release 二进制与运行期目录**不入库**；历史上已跟踪的 1.0.0–1.2.0 zip 保持原状。

### 61.5 提交与发布

- 单条中文提交（R48 + release 1.2.1 + 闸门结果）+ 附注 tag `v1.2.1`；按 `docs/git-sync.md` 双推
  （GitHub 首位、Gitee 其次；fetch 走 Gitee）；GitHub git 端点若阻断，用 `scripts/github-api-release.mjs`
  以单提交快进 + tag 对象 + Release 三资产兜底。
- GitHub Release 资产＝版本 zip + 版本 tgz + 稳定别名 tgz；上传后核验 API assets 名称/大小/state，
  以及 `releases/latest` 指向 v1.2.1、稳定 URL 的实际 HTTP 状态（CDN 延迟允许重试）。
- 分支不能重载插件；重载与 GUI 验收由用户在插件页「禁用 → 启用」完成。

### 61.6 风险

- CDN 延迟：`releases/latest/download/...` 可能短时 404 或指向旧资产，需重试并在汇报里记录实际状态。
- Gitea Release 无固化脚本：以 git tag 到位为准；若 API 可用再补同口径 Release。
- 任务文本过短/措辞不同的生成率与近名问题见 §60.7（有意取舍）。

## 62. R49：关掉「工具序列自动生成组合工具」的自动入口 + 存量清理（2026-11-26）

### 62.1 现象与根因（源码级 + 会话日志实证）

v1.2.1 重载后仍出现 `sm_composite_run_code_run_code`（run_code → run_code，来自 2706 次重复），
`memory_toolize` 仍列 2 条 run_code pending。根因不在「阈值自动 accept」，也不在配置继承（profile 的
`cordis.patch.yml` 没有 supermemory 配置项，lib 里 `autoComposite`/`autoToolize` 默认都是 false）：

1. **陈旧 pending 是 v1.2.0 的遗产**：v1.2.0 的 `maintenance.autoToolize` 默认 true，运行期把
   `ws/F:\10-SuperMemory/seq/run_code>run_code`（2 步及其 3/4 步窗口）写成 `proposalStatus:'pending'`。
   v1.2.1 只改了默认值，没有清历史行。
2. **v1.2.1 仍有一条「问题即固化」路径**：已删除的 `attachProposals`（原 `src/index.ts:207-281`）在
   每个用户回合的 `agent/pre-step` 里挑第一条 pending，调用 `ctx.userQuestions.ask`，问题选项顺序是
   `[固化为组合工具, 以后再说, 不再提示]`；`selected === '固化为组合工具'` 时直接
   `compileComposite + registerComposite + persistComposite` 并注入「[SuperMemory] 已固化为组合工具」通知。
3. **宿主瞬时结算了这个问题**：中枢会话日志（`session-0c84a721-.../session.v4.jsonl`）里
   `seq 217` 为 `turn 9 / step 1` 开始（16:07:58.630Z），`seq 220` 在 **.634Z** 就出现上述通知——4 ms，
   会话里没有任何 user-question 事件。即本环境下答案通道以首选项自动结算，提问不构成人工闸门。
4. **持久行每次启动都会被重建**：`rebuildComposites`（`src/composite.ts`）会把所有
   `kind='composite' && status='active'` 的 durable 行原样 `registerComposite`，与 autoComposite 无关。
   所以即使不产生新行，旧壳子也会在每次重载后重新出现在工具表里；near-miss 提示（实测 14 次）还会一直
   劝模型直接调用它。
5. **pending 每轮复活**：`recordTurnSequences` 只要 `count >= threshold` 就把 `proposalStatus` 覆盖成
   `'pending'`（R49 前），而 `autoToolizeFromSequence` 在关闭时返回 `disabled` 不做后处理，于是 pending
   永远在，提问每轮可再次触发，还能重复 persist 同名新行。

结论：自动注册的真正入口是「pre-step 提问 + 首选项即固化」，阈值/扫尾只是把 pending 攒出来；提问被
宿主自动应答后，它就等价于一个无人值守的 auto-accept。

### 62.2 结构性修法（R49）

- **入口删除**：`src/index.ts` 删除 `attachProposals` 与 `supermemory: proposals` effect；`src/activity.ts`
  删除「过程内重复窗口立即固化」调用（`repeatedWindow` 一并移除，避免再被接线）。自动路径现在只能
  写 pending，或干脆什么都不写。
- **唯一序列入口**：`acceptProposal`（`src/toolize.ts:297`）＝ `memory_toolize accept` 的实现，编译/注册/
  持久化并给 spec 盖 `origin:'manual'`；`memory_toolize register` 仍是能力（capability）入口。
- **宽泛序列过滤**：`proposalVerdict` / `isBroadSequence`（`src/toolize.ts:250/260`）要求每一步都不是通用
  工具（`run_code`/`bash`/`read`/`edit`/`write`/`glob`/`grep`/`todo_write`/`skill`/`wait_agent`/… 以及
  `memory_*`/`sm_composite_*`/`job_*` 等前缀族）。`recordTurnSequences` 对宽泛序列连 signal 行都不写，
  已有的旧行顺手删除（`:407`）；显式 accept 同样拒绝（`acceptProposal` 内二次校验）。
- **pending 一次清空**：`clearSequenceSignals`（`:555`）删除全部宽泛序列信号 + 全部 pending，返回
  `pendingBefore/clearedProposals/prunedSignals/pendingAfter`，重复执行返回 0。
- **存量判定**：`autoSequenceComposites`（`:602`）只认「kind=composite + active + 非 capability + 未标
  `origin:'manual'` + trigger 形如 `/seq/` + 序列宽泛」；`retireAutoSequenceComposites`（`:631`）逐行
  `retireComposite`（`src/composite.ts:600`：注销 live 工具 + 行 status=retired，不删行）。人工能力
  `sm_composite_git_sync_supermemory`（spec.kind='capability'）与显式 accept 行永远不在候选里。
- **启动顺序**：`src/index.ts:409` 起，boot 先 `cleanupToolize`（停用壳子 + 清 pending/宽泛信号 + 归档
  壳子 skill），再 `sweepSkillDrafts`，最后 `rebuildComposites`——retired 行不会被注册，重载即净化。
- **入口复用**：`memory_toolize cleanup`（`src/tools.ts:1797`）调 `cleanupToolize`（`src/toolize.ts:676`），
  返回 `archivedSkills` / `retiredComposites` / `clearedProposals`（另含 `prunedSignals` / `pendingBefore` /
  `pendingAfter` / `retired`），并保留 R48 的 `archived` / `archivedCount` / `archiveRoots`。

### 62.3 存量清理实测（对真实介质快照执行同一函数）

对 `~/.dsh/storages/supermemory.json` 的内存快照跑 `cleanupToolize({dropPending:true})`：

| 项目 | 结果 |
|---|---|
| 停用自动组合工具 | 4：`sm_composite_run_code_run_code`、`sm_composite_memory_recall_memory_rec`、`sm_composite_memory_topicsets_memory_`、`sm_composite_sm_composite_git_sync_su` |
| 清空 pending | 2（3 步 / 4 步 run_code） |
| 清除宽泛序列信号 | 526（含大量 declined 的 bash/edit/read 组合） |
| 保留 | `sm_composite_git_sync_supermemory`（capability，active，useCount 19） |
| 二次执行 | 0 / 0 / 0（幂等） |

说明：分支不能重载插件，且运行中宿主把 tool_memory/signals 缓存在内存里，外部进程直写介质会被覆盖；
因此本轮**不在活进程外改库**，而是把同一逻辑接进 boot（重载即执行）与 `memory_toolize cleanup`
（随时可执行），并用上面的快照实测给出计数与幂等证据。旧实例在重载前仍会继续写 signal（已写进已知限制）。

### 62.4 闸门

- `pnpm typecheck`：宿主 + client 双工程 0 错。
- `pnpm build`：exit 0（宿主 12 文件 861.99 kB，client 175.74 kB / wrap 后 170340 B）。
- `pnpm smoke`：七套全绿；mechanism 111 checks，skill-smoke 29 组（含 R49-1..R49-6）。

### 62.5 重载后用户侧两步验证

1. `memory_toolize({"cleanup": true})` → `retiredComposites` / `clearedProposals` 为 0（boot 已清）或首轮
   非 0、二次为 0；`capabilities` 只剩 `sm_composite_git_sync_supermemory`。
2. `memory_toolize({})` → `pending` 为空；再让中枢跑几轮 `run_code` 后复取仍为空（默认配置下序列管线不写）。

---

## 63. R50：单一能力（知识面 SKILL.md + 执行面 sm_cap_*），删除组合工具（2026-11-26）

### 63.1 结论

R50 把「固化能力」与「自动生成的 skill」合并成**一条记录、两个面**：

- 知识面：SKILL.md（六节散文 + 事实块），文件是正文事实源；
- 执行面：sm_cap_<name>（固定入口、dry_run/confirm、scope 门禁、默认预演、写确认）；
- 组合工具（工具序列编译/注册/rebuild）**彻底删除**，不再有任何自动 accept 编译入口，旧序列行只退役不注册。

### 63.2 数据模型与迁移

tool_memory 记录 kind = capability | knowledge | proposal；行级镜像 skillPath/enabled/loadCount/runCount/source/taskKey/entryDraft/entryVerified/bodyHash/factsHash，完整定义仍以 entry 的 JSON（schema=sm.capability/1）为准。迁移（migrateCapabilities，幂等、启动自动）：

| 旧形态 | 新形态 |
|---|---|
| kind=composite + spec.kind=capability（entry 命令） | kind=capability；逻辑名去掉 sm_composite_ 前缀并转 kebab（sm_composite_git_sync_supermemory → git-sync-supermemory）；执行面工具 sm_cap_git_sync_supermemory；生成/补全 SKILL.md |
| kind=composite 的工具序列行 | status=retired（保留审计，不注册） |
| kind=skill（entry=路径） | kind=knowledge，skillPath=路径，entry=''（仅知识） |
| 无行的 sm-* SKILL.md（手工） | kind=knowledge、source=manual/migrated，首次只追加事实块，不改正文 |

旧名映射只在读取历史记录时发生（capabilityLogicalName 兼容 sm_cap_/sm_composite_/sm- 前缀），不再注册任何 sm_composite_* 名称。

### 63.3 执行面契约

- 一个能力一个工具：sm_cap_<name>；parameters 只有 dry_run / confirm；入口是固定字符串，不接受任意参数透传。
- 默认预演：有 dryRunArg 且未 confirm 时自动追加；writeConfirm 能力真实执行必须 confirm=true；writeConfirm 但无 dryRunArg 时无法预演，返回失败并说明。
- scope 外拒绝（先于工作区判定）；跨工作区调用拒绝且不计数。
- 执行后 runCount++、成功/失败分列、连续失败累计并在 >=2 时提示「更新事实块/文档」；成功后连续失败归零；needs-confirm 不计数。
- 输出截断 8k、超时 120s、PATH 兜底注入 node/pnpm 目录。

### 63.4 事实块合并规则

- SKILL.md 为正文事实源；自动维护只替换 <!-- sm:facts:start --> … <!-- sm:facts:end --> 之间的块：入口、scope、预演参数、写操作确认、验证命令、涉及文件、失败坑。
- 块外人工散文一律保留；无标记的手工 skill 首次只追加「## 事实（自动维护）」+ 块，不改正文。
- bodyHash（散文哈希，排除事实块）与 factsHash（事实块输入哈希）同时写入 frontmatter（sm-body-hash / sm-facts-hash）与行级字段。
- 检测到人工编辑（文件中散文哈希 != 已记录 bodyHash）：status=preserved，只刷事实块，version+1，changelog 记「人工正文保留，仅刷新事实块」。
- 内容与事实块都没变：status=unchanged，不升版。

### 63.5 提案与高置信入口

- 自动路径（recordTurnSequences / 启动 sweep）只写 kind=proposal 知识草稿：同一任务 >=3 次、>=2 会话、30 天窗口；名称与六节正文来自真实样本；pending 上限 20、30 天过期；不占每 skills 根 8 个自动上限。
- 接受提案：创建 capability（有 entryDraft）或 knowledge（无）；接受时才占 8 个额度；接受不注册工具。
- 高置信入口（只写 entryDraft，verified:false，不得自动执行；人工「启用执行」后 runnable=true 并注册）：规范化命令在 >=3 样本、>=2 会话里全部 exit 0；非交互（无 -i/编辑器/stdin）；命令家族在允许列表（pnpm/npm script 且脚本名存在于 package.json、仓库 scripts/*.mjs|sh、git 同步脚本）；无占位符与临时路径；scope=仓库根（规范化路径相等）。写操作判定：typecheck/smoke/test/lint/check/status/log/diff/verify 之外默认 writeConfirm=true。

### 63.6 面板与管理台

- 面板「固化能力」页签合并原能力列表与「已生成的 skills」卡片：名称、徽标（可执行/仅知识/自动/入口待验证）、vN、执行次数、加载次数、转化率、成功率、最后状态；行内：预演执行、启停（同时切两个面）、启用执行（入口草稿）、查看/编辑描述、删除（归档知识面）。
- 提案在能力列表上方单独可见，可接受/拒绝。
- Web 管理台能力页分为：待接受提案 / 能力（知识面+执行面）/ 历史工具序列（已退役，仅审计）。
- memory_toolize 返回保留 capabilities/skills 旧字段，新增 units（统一列表）、proposals、expiredProposals、retiredComposites；list 输出执行/加载/转化率/入口草稿状态。

### 63.7 测试与闸门

- capability-smoke 重写：R50-1 迁移、R50-2 注册与执行闸门、R50-3 事实块与人工编辑、R50-4 统计/转化率、R50-5 内置、R50-6 提案与高置信入口、R50-7 上限/过期、R50-8 归档删除、R50-9 命名与描述。
- skill-smoke：R50-S12 历史序列不注册、R50-S14 只产提案、R50-S15 启动扫尾写提案、R50-1..3 清理与不复发。
- workspace-scope 重写：W1 判定、W2 列表隔离、W3 同名两工作区、W4 执行面跨区拒绝、W5 重建归属/内置播种、W6 迁移保留归属。
- webui/mechanism：descriptor 两侧同步（acceptProposal/declineProposal/runTool），能力卡片与执行闸门断言改为统一能力。
- 闸门证据见本轮提交说明：pnpm typecheck（宿主+client）exit 0；pnpm build exit 0；pnpm smoke 七套全绿（core 43 / mechanism 111 / webui 35 / client-sim OK / capability 9 组 / workspace-scope 6 组 / skill 26 组）。

### 63.8 重载后用户三步验收

1. memory_toolize({}) 或面板「固化能力」：列表只剩 sm_cap_*（可执行）与 sm-*（仅知识），没有 sm_composite_*、没有「自动固化序列」。
2. 对 sm_cap_git_sync_supermemory 跑一次预演（默认 --dry-run），再点「确认执行」验证 confirm 闸门；检查返回 exitCode/stdout/stderr。
3. 面板同一行看得到执行次数/加载次数/转化率/成功率/最后状态；加载一次 sm-git-sync-supermemory 后加载次数 +1，执行一次后执行次数 +1、转化率随之变化。

### 63.9 假设与边界

- 自动生成上限按「每 skills 根 8 个自动来源能力」判定（source=auto 且 skillPath 在该根下），接受提案时检查；pending 不占额度。
- 旧 kind=composite 的序列行保留在库中但 status=retired，面板列为「历史工具序列（已退役，仅审计）」；不删除、可人工清理。
- 删除能力只归档知识面目录（<skills 根>-archive + manifest），不硬删文件；行删除。
- 测试会在临时目录创建 .git 夹具；内置能力播种仍指向插件仓库根（生产语义），因此仓库 .dsh/skills 下会出现 sm-git-sync-supermemory（插件自己生成的知识面，属工作区数据、已忽略）。
## 64. R51：壳子被重新收编的修复 + v1.3.0 发布轮（2026-11-26）

### 64.1 现象（实测）

- R50 已上线运行：`memory_toolize` 返回 `units=13`、`skills=13`，目录里 13 个 skill 全是
  `sm-flow-bash-bash-*` / `sm-flow-run-code-*` 等历史工具序列壳子 + `sm-git-sync-supermemory`；
  能力只有 `sm_cap_git_sync_supermemory`。
- 壳子的 frontmatter 已不是 `sm-source: sequence`，而是 `sm-source: capability`，正文也被替换成
  「由 SuperMemory 固化为单一能力：本文件是知识面…」——即 R50 把它们当成了知识面并重写了文件。
- 直接用线上 store 快照复算：工作区 F:\10-SuperMemory 下 `capabilityRows` = **13**（12 个壳子
  knowledge + git-sync capability），其中 9 个 active、3 个 retired（retired 仍被列表列出）。

### 64.2 根因（三条路径叠加 + 启动顺序）

1. `migrateCapabilities` 处理 `kind='skill'` 行时只看名字/描述，不检查 `status` / `source` /
   名字是否工具序列：R48 已退役的壳子行被重新转成 `kind='knowledge'`（`src/capability.ts`）。
2. 迁移末尾「Refresh/generate the knowledge face of every capability」对所有行调用
   `syncCapabilitySkill` → `upsertCapabilitySkill`：目标 SKILL.md 不存在就按
   `<skills 根>/<capabilitySkillName>/SKILL.md` **新建**，frontmatter 写成 `sm-source: capability`。
   R48 已把壳子目录移到 `<skills 根>-archive`，于是迁移把壳子「复活」到原路径，检测从此失效。
3. 启动顺序上 boot 虽是「cleanup → rebuild」，但 cleanup 的 `retireSkillRow` 只处理
   `kind='skill'` 且只认路径型 `entry`，管不到 `kind='knowledge'` 与 schema JSON / `skillPath` 行；
   第二次启动时壳子文件已带 capability 面，`isShellSkill`（只看 `sm-source`）也识别不出来。

### 64.3 修法

- `src/skill-forge.ts`：新增 `isToolFlowName` / `isToolOrderProse` / `isShellIdentity`；
  `isShellSkill` 改为「source=sequence 或 flow-/tool 名字或工具顺序描述或正文模板」——人工 skill
  仅在名字本身是工具序列时才可能被归为壳子；`retireSkillRow` 扩到 `kind='skill'|'knowledge'`，
  并用 `skillPath` 列 / schema JSON / 旧路径三种形态匹配。
- `src/capability.ts`：`migrateCapabilities` **先调用 `archiveShellSkills`（含 retiring 镜像行）再迁移**；
  retired 行永不复活；新增 `isShellUnit` / `retireShellUnits`，迁移、重建与 cleanup 共用；
  `syncCapabilitySkill` 拒绝为壳子生成知识面；知识行与能力指向同一 SKILL.md 时去重（退役知识副本）；
  链接无行 SKILL.md 时跳过壳子，并把 workspaceKey 归到 `<项目>`（旧实现归到 `.dsh/skills` 本身）。
- 根目录解析加护栏：`workspaceKey` 必须是绝对路径且存在，才允许 `resolveSkillRoot`——
  防止夹具里的 `ws-r50` 这类合成 key 顺着 `.git` 找到调用者自己的仓库（回归测试曾因此提前清到真实根）。
- `src/toolize.ts`：cleanup 末尾调用 `retireShellUnits`，结果新增 `retiredShellUnits/retiredShellNames`；
  `src/tools.ts` / `src/panel.ts` 的单元列表过滤壳子；`src/index.ts` 注释与日志写明「先归档再迁移/重建」。

### 64.4 存量清理实证

- 线上 store 快照 + 临时目录复算：清理前工作区可见单元 **13**，R51 boot（cleanup → migrate）后
  **可见单元 1**（`git-sync-supermemory:capability`）；知识副本 `git-sync-supermemory`（workspaceKey
  误记为 `.dsh/skills`）被去重退役；二次执行归档 0、退役 0。
- 真实目录（本轮测试/迁移过程中已按 R51 语义执行，manifest 可回滚）：

| skills 根 | 归档壳子数 | 归档目录 | manifest |
|---|---|---|---|
| `F:\10-SuperMemory\.dsh\skills` | 12 | `.dsh\skills-archive` | 33 条 |
| `C:\Users\admin\.dsh\skills`（用户级） | 7 | `skills-archive` | 20 条 |
| `F:\ProductManage\.dsh\skills` | 8 | `skills-archive` | 16 条 |

  `sm-webui-registered`（人工）与 `sm-git-sync-supermemory`（能力知识面）保留；归档均为整目录移动，未删除。

### 64.5 测试

- capability-smoke 新增 **R51-1**（boot 先清理再迁移：`sm-source: sequence` 与 R50 改写过的壳子都被归档、
  镜像行退役、人工知识与 git-sync 能力保留、二次启动幂等）与 **R51-2**（迁移自身先归档、已收编但目录已移走的
  壳子被幂等退役）。
- skill-smoke 新增 **R51-S1**（三种壳子形状识别、R50 改写面仍识别、manual/task 不误伤、二次归档 0）。
- 回归结果：capability **11 组**、skill **27 组** 全绿。

### 64.6 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 13 文件 **884.98 kB**（入口 `supermemory.js` 542.47 kB / gzip 146.18 kB），
  `lib/client.js` 178.35 kB（wrap 后 172713 B）；**无 composite chunk**。
- `pnpm smoke`：七套全绿——core **43** / mechanism **111** / webui **35** / client-sim **SIM SMOKE OK** /
  capability **11 组** / workspace-scope **6 组** / skill **27 组**。

### 64.7 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.3.0.zip` | 2,009,067 | `d4ed78d3e779dc2e95382a935b2f4b9dabee9b161ae17d422fc6ff9bdd99ed15` |
| `dsh-supermemory-1.3.0.tgz` | 784,270 | `156c67e0b1290d683420269484cbf202a8b8873c740622528f32651dd6692489` |
| `dsh-supermemory.tgz`（稳定别名） | 784,270 | 同上（字节一致） |

- tgz 结构：`package/package.json`（version=1.3.0）、`package/lib/supermemory.js`、`package/lib/client.js`、
  `package/cordis.patch.yml` 均在；95 个条目；无反斜杠路径；无 composite chunk。
- 安装自检：临时空目录 `pnpm add F:\10-SuperMemory\release\dsh-supermemory-1.3.0.tgz` → exit 0，
  安装版本 **1.3.0**，`lib/supermemory.js`、`lib/client.js`、`cordis.patch.yml` 均存在。

### 64.8 提交、推送与发布

- 单条中文提交（R50 收口 + R51 修复 + 1.3.0 文档/资产生成脚本结果 + 闸门）+ 附注 tag `v1.3.0`；
  lib/ 随提交，release 二进制按 `.gitignore` 不入库。
- 双推按 `docs/git-sync.md`：GitHub 首位、Gitee 其次；GitHub git 端点阻断时用
  `scripts/github-api-release.mjs` 以单提交快进 + tag 对象 + Release 三资产兜底；Gitea 用 API 补同口径 Release。
- 三资产同步到 GitHub/Gitea；核验 `releases/latest` 指向 v1.3.0、稳定 URL
  `.../releases/latest/download/dsh-supermemory.tgz` 的 HEAD/GET 与 sha256，并用下载文件再装一次。

### 64.9 用户验收（必须完全重启）

当前进程可能仍残留 R49 前注册的 `sm_composite_*`；R51 只改源码/数据路径，不能热卸载已注册工具。
**完全退出并重启 DSH Desktop（不是仅禁用/启用插件）** 后：

1. `memory_toolize({})`：units 只剩 `sm_cap_git_sync_supermemory` 等 `sm_cap_*` 与人工知识，无 `sm-flow-*`、无 `sm_composite_*`；
2. 面板「固化能力」与 `.dsh/skills`：只剩 `sm-git-sync-supermemory`（人工/壳子已归档到 `skills-archive`，manifest 可回滚）；
3. 对 `sm_cap_git_sync_supermemory` 跑一次预演（默认 `--dry-run`）再 `confirm=true`，确认统计与事实块正常。



---

## 65. R52：能力知识面移出 skill 目录 + 索引注入 + sm_cap_doc（2026-11-26）

### 65.1 背景与决定

R50/R51 的「单一能力」把知识面写成 `<skills 根>/sm-<name>/SKILL.md`，宿主 skill provider 会把它当技能
目录扫描并塞进 `available_skills`——用户明确要求能力只由「固化能力」面板管理，不进入公用 skill 列表。
用户拍板：**插件注入精简索引 + 按需读取**，而不是继续暴露 SKILL.md。

### 65.2 新存储路径与迁移

| 场景 | 知识面路径 |
|---|---|
| 有 git 根的工作区 | `<仓库根>/.dsh/capabilities/<name>.md`（不是 SKILL.md，不在 `.dsh/skills`） |
| 无 git 根 | `<DSH_HOME>/capabilities/<workspace-token>/<name>.md`（token = `ws<hash5>`） |

- 启动惰性迁移 `migrateCapabilityDocs()`（在 `migrateCapabilities` 内、壳子归档/行迁移之后）：
  只处理带 `sm-source: capability` 的旧 `<skills 根>/sm-<name>/SKILL.md`；先 copy 到新路径，
  再把旧目录整体移到 `<skills 根>-archive/sm-<name>` 并写 manifest（原名/from/时间/R52 原因，可回滚），
  最后把行里的 `skillPath` 指向新文件。
- 人工/第三方/task skill（frontmatter 不是 `sm-source: capability`）一律不动；旧壳子由 R51 先归档，
  R52 的迁移与 R51 幂等共存（第二次迁移 moved=0/archived=0）。
- `.gitignore` 增加 `.dsh/capabilities/` 与 `.dsh/capabilities-archive/`（运行期知识面不入库）。

### 65.3 发现面收口

- `.dsh/capabilities` 不在任何 host skill provider 的扫描根内（provider 只认 `.dsh/skills`）；文件名是
  `<name>.md`，不是 `SKILL.md`。
- 迁移后 `.dsh/skills` 下不再有 `sm-*` 目录；第三方便携 skill 原样保留。
- 代价：能力不再出现在 `available_skills`；改由 65.4 的索引卡告诉模型「有哪些能力、何时用」。

### 65.4 注入索引（pre-step，仅中枢/分支）

- 仅当 `resolveRole(store, agent).role` 为 `hub` 或 `branch` 时注入；普通 shell 会话（role=other）不注入。
- 开关 `recall.capabilityIndex.enabled`（默认 true）、`maxItems`（默认 8，硬上限 8）、`maxChars`（默认 1600）。
- 每行：`- <name> [可执行|仅知识|入口待验证]：<何时用/description 截断 80>`；末尾固定提示
  `正文用 sm_cap_doc 加载：sm_cap_doc { name: "<能力名>" }；第三方 skill 仍走宿主 skill 目录。`
- 遵守 R47：先保 header/徽标，超预算按行降级并写 `… 省略 N 条`；总字符数不超 `min(capabilityIndex.maxChars, recall.maxChars)`。

### 65.5 `sm_cap_doc`（按需读取）

- 入参 `name`（逻辑名 / `sm_cap_*` / `sm-*` 均可）+ 可选 `section`（只取某个 `## 小节`）。
- 返回：知识面正文、事实块、`entry/scope/dryRunArg/writeConfirm/whenToUse`、`headings`、`loadCount`。
- 只返回 `enabled` 且未 retired 的能力；可执行能力还要求 `runnable=true`（入口未验证会明确拒绝）；
  不存在/停用/提案/文件缺失/解析失败都是结构化错误，不返回半截正文。
- 每次成功加载 `loadCount+1`（沿用转化率统计）；section 不存在时列出可用二级标题。
- 不再用宿主 `skill` 工具加载固化能力；第三方 skill 仍走宿主 skill 目录。

### 65.6 面板与文案

- 「固化能力」页签是唯一管理面：列表行新增知识面正文编辑器（`editTool(id,{body})` →
  `updateCapabilitySkillBody`，按事实块规则保留 `<!-- sm:facts:start/end -->`），路径展示指向
  `.dsh/capabilities/<name>.md`；改描述/启停/预演/删除归档不变。
- `HUB_ROLE_TEXT`、`CAPABILITY_ROUTING_RULES`、README、INSTALL、locales 中「用 skill 工具加载能力」的说法
  改为 `sm_cap_doc`；示例版本与工具数（14 → 15）同步。

### 65.7 闸门与测试

- `pnpm typecheck`：双工程 0 错。
- `pnpm build`：exit 0；宿主 **13 文件 903.30 kB**（入口 `supermemory.js` + capability/toolize chunk），client
  `lib/client.js` 179.66 kB（wrap 后 173927 B）。
- `pnpm smoke`：七套全绿——core **43** / mechanism **111** / webui **35** / client-sim **OK** /
  capability **14** / workspace-scope **6** / skill **27**。
- R52 新断言（`scripts/capability-smoke.mjs`）：
  - R52-1：能力文件从 skills 根迁移到 `.dsh/capabilities/<name>.md`、旧目录归档、manifest 可回滚、
    二次迁移幂等、`.dsh/skills` 无 `sm-*`、第三方 skill 字节不动；`sm_cap_doc` 正例/停用/不存在、
    `loadCount` 递增、正文编辑保留事实块。
  - R52-2：索引卡最多 8 条、三种徽标、1600/260 预算下不超限且带省略标记。
  - R52-3：索引仅 hub/branch；`sm_cap_doc` 已注册；面板正文编辑器走 `editTool(id,{body})`。

### 65.8 风险

- 旧 `sm-*` 知识面若 frontmatter 不是 `sm-source: capability`（历史上手工改过），迁移会跳过并在
  `.dsh/skills` 保留；需要人工在面板保存正文或手动迁移。
- 索引卡只给名称/何时用，模型必须多一次 `sm_cap_doc` 调用才能看到正文；加载次数即转化率分母。
- 分支不能重载插件；R52 生效需完全退出并重启 DSH Desktop。

### 65.9 用户验收（完全重启后）

1. 新会话的 `available_skills` 不再出现任何 `sm-*` 能力（ego-browser/office 等第三方不受影响）；
   `.dsh/skills` 下无 `sm-*`，能力正文在 `.dsh/capabilities/<name>.md`。
2. 中枢/分支会话能看到「[SuperMemory 可用能力]」卡（≤8 条）；对其中一个能力调用
   `sm_cap_doc({name:"<能力名>"})` 能拿到正文，面板该能力的 loadCount +1。
3. 面板「固化能力」展开任一能力，改正文并「保存正文」：散文更新、事实块仍在、version+1。

---

## 66. R53：v1.3.1 发布轮（R52 收口 + 发布脚本 cmd 转义修复）（2026-11-26）

### 66.1 定级与范围

- 版本 **1.3.0 → 1.3.1**，定级 **patch**：本轮发布 R52（能力知识面移出公用 skill 目录、`sm_cap_doc` 按需读取、
  注入索引、面板正文编辑器）并修 R51 遗留的发布脚本缺陷；存储域 `supermemory` version 1 不变，
  无破坏性迁移，旧知识面迁移幂等且可回滚。
- 发布内容 = R52 提交 `bc95182` 的源码/构建产物 + 本轮版本号/文档/脚本修复；**v1.3.0 的 tag、Release
  与三资产原样保留**（不覆盖、不改名）。

### 66.2 发布脚本修复与自检（R51 遗留）

- 根因（R51 记录）：`scripts/github-api-release.mjs` 用 `execSync('git rev-parse ' + tag + '^{commit}')`
  解析 tag 目标；Windows 下 `execSync` 走 `cmd.exe`，`^` 是 cmd 转义符，命令实际变成
  `git rev-parse <tag>{commit}` → `ambiguous argument`。
- 修法：新增 `gitArgs(args)` = `execFileSync('git', [...argv])`（**不经过 shell**）与
  `resolveCommit(ref)`（统一 `--verify <ref>^{commit}`）；commit-ish 入参、tag 对象 SHA、tag 目标全部改走它。
- 脚本级自检：`node scripts/github-api-release.mjs --self-check --tag <vX.Y.Z>`（`--dry-run` 为同义别名）——
  **离线**、不触网、不读 GCM 令牌；校验附注 tag 对象类型、`^{commit}` 与 `~0` 解析一致、与 HEAD 的
  祖先关系/提交数、tag 标题；任一不符 exit 1。
- 实测（bash 与 `cmd.exe` 各跑一次均 PASS）：`v1.3.0` → tag 对象 `e3dcf7d282`、目标
  `1c20d1c45a`、`commits-after-tag=1`。
- 文档：`docs/git-sync.md` 新增 **§12**「GitHub 前端被阻断时的发布核验」——改用 `api.github.com` 的
  `releases/latest` + `releases/assets/<id>`（`Accept: application/octet-stream`，`-L` 跟随 302）
  取 `digest`/大小、下载后本地 sha256 复核，并用 `git/refs/tags` + `git/tags` 补 tag 对象证据；
  明确「HEAD 失败 ≠ 发布失败，前端与 API 是两个网络面」。

### 66.3 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 **13 文件 903.30 kB**（入口 `supermemory.js` 547.93 kB + capability/
  skill-forge/hub-sessions 等 chunk；**无 composite chunk**），client `lib/client.js` 179.66 kB，
  wrap 后 **173927 B**（客户端 wrap 已更新）。
- `pnpm smoke`：七套全绿——core **43** / mechanism **111** / webui **35** / client-sim `SIM SMOKE OK` /
  capability **14** 组 / workspace-scope **6** 组 / skill **27** 组（含 R52-1/2/3）。

### 66.4 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.3.1.zip` | 2,016,314 | `bd1bf7f9da83c8ee387b7a15ee7e0b5fc87d882a9b938df62b08c4455cf7cd6f` |
| `dsh-supermemory-1.3.1.tgz` | 795,857 | `d746a0fae79aadfdc7738cf39c77cf1280a4464f42443493f2bab881c8d05ca8` |
| `dsh-supermemory.tgz`（稳定别名） | 795,857 | 同上（字节一致） |

- tgz（npm-pack 结构）：**95 条目**；`package/package.json`（version=1.3.1）、`package/lib/supermemory.js`、
  `package/lib/client.js`、`package/cordis.patch.yml` 均在；**反斜杠路径 0**；含 R52 的 capability 相关
  chunk `lib/capability-OcwhseP9.js`、`lib/skill-forge-D0ZnC2RD.js`、`lib/toolize-C6tLi8WJ.js`
  与对应 `src/capability.ts` 等源码。
- zip（手动安装）：906 文件、解压后 `package.json` = 1.3.1，`lib/`、内置 `node_modules/`
  （`@deepseek-ai/*` 等）、`scripts/install-into-dsh.mjs`、README/CHANGELOG/INSTALL 齐全，CHANGELOG 含
  `[1.3.1]`、INSTALL 含「升级到 1.3.1 后要做什么」。zip 由 PowerShell `Compress-Archive` 产出，
  条目分隔符为 `\`，仅用于 **Windows 手动安装**；面板安装走 tgz。
- 安装自检：临时空目录 `pnpm add F:\10-SuperMemory\release\dsh-supermemory-1.3.1.tgz` → exit 0，
  安装版本 **1.3.1**、`main = lib/supermemory.js`、`lib/` 下含 `capability-OcwhseP9.js` 等 chunk。

### 66.5 提交、tag 与双推（按 docs/git-sync.md）

- 单条提交（版本号 + CHANGELOG/README/INSTALL/docs/DEV-NOTES + 脚本修复 + `lib/` 构建产物；
  `release/` 二进制按 `.gitignore` 不入库），提交信息写文件后 `git commit -F`。
- 附注 tag `v1.3.1`（标注：v1.3.1 — R52 能力知识面独立存放 + sm_cap_doc/索引注入/正文编辑器 + 发布脚本 cmd 转义修复）。
- 双推 `pnpm git:sync`（GitHub 首位 + Gitee）推 main 与 tag；核验本地/GitHub/Gitee 的 main 与
  tag 对象 SHA + 指向 commit 三者一致（tag 对象 SHA 与指向 commit 都要比）。

### 66.6 用户验收（必须完全退出并重启 DSH Desktop）

R52 的迁移在插件启动时执行，旧进程还在时不会迁移；**不是禁用/启用插件，也不是刷新窗口**。

1. 新会话 `available_skills` 不再出现任何 `sm-*` 能力（ego-browser/office 等第三方不受影响）；
   项目/用户级 `.dsh/skills` 下无 `sm-*` 目录，`.dsh/capabilities/<name>.md` 出现（如
   `git-sync-supermemory.md`），旧目录在 `skills-archive/` + manifest（可回滚）。
2. 中枢/分支会话可见「[SuperMemory 可用能力]」精简索引（≤8 条）；对其中一个调用
   `sm_cap_doc({ name })` 拿到正文后，面板该能力的 **loadCount +1**。
3. 面板「固化能力」展开任一能力 → 改正文 →「保存正文」：散文更新、`<!-- sm:facts:start/end -->`
   事实块保留、版本 +1。

### 66.7 剩余风险

- 历史手工改过 frontmatter（不再是 `sm-source: capability`）的旧 `sm-*` 知识面会被迁移跳过，
  仍留在 `.dsh/skills`；需人工在面板保存正文或手动迁移。
- 索引卡只给名称/何时用，模型多一次 `sm_cap_doc` 调用才见正文（loadCount 即转化率分母）。
- zip 条目为 Windows 分隔符，跨平台解压会坏；面板安装只用 tgz。
- GitHub 前端若被阻断，latest/稳定 URL 的 HEAD/GET 不可用，按 docs/git-sync.md §12 以 API 证据代替。



---

## 67. R54：R52 验收 3 个 P2 修复 + v1.3.2 发布轮（2026-11-26）

### 67.1 定级与范围

- 版本 **1.3.1 → 1.3.2**，定级 **patch**：只修 R52 只读验收发现的 3 个 P2（版本元数据回退、健康统计口径矛盾、注入卡提示语用机器名），补 R54 断言；存储域 `supermemory` version 1 不变，无破坏性迁移。
- **v1.3.0 / v1.3.1 的 tag、Release 与三资产原样保留**（不覆盖、不改名、不动字节）。

### 67.2 三项 P2 的根因与修法

**P2-1 版本元数据回退（按 P1 处理：同能力出现两份版本账本）**

- 现象：live `.dsh/capabilities/git-sync-supermemory.md` = `sm-version: 6` + changelog 仅 `v6`；归档 `.dsh/skills-archive/sm-git-sync-supermemory/SKILL.md` = `sm-version: 8` + `v7/v8`。正文没丢，版本号回退 2 版。
- 根因：R52 迁移是「先归档、后生成」。当旧 skill 目录在**更早的启动**里已被归档、而新 `.dsh/capabilities/<name>.md` 尚未存在时，`migrateCapabilityDocs` 的 `oldExists` 为假（没有可复制的旧文件），于是后续 refresh 只能按能力记录的 `version`（6）新建 live 文件；归档里的 v8 不再被任何代码路径看到。`upsertCapabilitySkill` 的旧规则 `found ? found+1 : input.version` 也只信记录，不会取 max。
- 修法：
  1. 新增 `reconcileCapabilityVersions`（capability.ts）：对每个未退役能力取 **max(记录版本, live 文件 sm-version, 归档 sm-version)**，归档位置同时扫描 `<capabilities 根>-archive/<name>.md` 与 `<skills 根>-archive/sm-<name>[-cap-*]/SKILL.md`；live 文件缺失时先恢复归档文件；
  2. 需要升版本时用 `adoptCapabilityDocVersion`（skill-forge.ts）重写 live 文件：正文与事实块逐字节保留，只在 changelog 前置 `v8: R52 迁移到 .dsh/capabilities，保留归档版本（源自归档 sm-<name>）`，并把归档的旧 changelog（v7/v6）合并保留；
  3. 记录同步写回 `version` 与 changelog 首行；`upsertCapabilitySkill` 版本规则改为「不低于文件与记录二者」，`syncCapabilitySkill` 把渲染后的文件版本回写记录，保证**后续单调**；
  4. 版本账本语义统一为「记录与知识面共用的单调账本」；内置定义的版本另行落在 `builtinVersion`，`mergeBuiltinCapabilities` 的升级判断 = `record.version < builtin.version || builtinVersion < builtin.version`（否则恢复出来的 v8 会挡住内置 v7 升级），升级时版本取 `max(record.version, builtin.version)`，绝不回退。
- 幂等：第二次启动 `versionsReconciled=0`、文件与记录都不变。

**P2-2 健康统计口径矛盾**

- 现象：units 显示 `runCount=0`、`loadsToRuns=0`，但 `successCount=13`、`failCount=9`、`consecutiveFailures=2`、`lastStatus=failed`。
- 根因：旧版把成败计数放在记录里的 `usage` 对象；归一化（`normalizeCapabilityRecord`）只搬来分子（success/fail），没有补 `runCount` 分母，`runCount` 落到 0。面板同时显示分子与分母，读数自相矛盾。
- 修法（**选择「保留历史」而不是清空 legacy**，理由：13/9 是真实执行史，清空会丢成功率分母，也无法再从任何介质恢复；把旧 success/fail 计入 runCount 可保留历史成功率，代价只是 runCount 首次会跳变）：
  - `reconcileCapabilityHealth(record)`：`runCount = max(runCount, success + fail)`；`consecutiveFailures` 不超过 `failCount`（failCount=0 → 0）；`lastStatus` 与最近结果一致（streak>0 → failed；streak 归零且成功过 → completed；缺失且有运行 → 按成功与否）；
  - 迁移里写回记录（`report.healthReconciled`）；`capabilityHealthOf` 读投影也先对账，面板在迁移落盘前就不矛盾，并给中性说明「历史统计已校正（R54）」；
  - 只影响派生读数，不改执行/路由。

**P2-3 注入卡「何时用」用机器名**

- 现象：卡片提示语以机器名 `git-sync-supermemory` 作主语，而 `units.title` 是人话标题「git 同步/提交/推送（SuperMemory 仓库）」。
- 根因：`renderCapabilityIndex` 直接照抄调用方传入的 `whenToUse`；该句的模板用了 `record.title` 但调用方/历史数据可能传入以 name 为主的句子，渲染层没有兜底。
- 修法：新增 `capabilityIndexHint`，卡片「何时用」**优先 title** 建句（有 scope 时保留「在 <scope> 内…」前缀）；调用方句子已包含 title 时沿用；无 title 才退回 description/whenToUse。prestep 同时传 `scope`，渲染规则收敛到渲染器一处。

### 67.3 迁移幂等证据（live 数据等价 fixture，真跑）

用 live store 里 git-sync 那一行 + 真实 live 文件 + 真实归档文件搭等价目录（workspaceKey 指向临时仓库），跑两次 `migrateCapabilities`：

```
BEFORE  live-file sm-version=6  changelog=["v6: 内置能力播种：生成知识面"] | record version=6 runCount=0 success=13 fail=9 | archived sm-version=8
PASS1   versionsReconciled=1 healthReconciled=1 movedDocs=0 changed=true
AFTER1  live-file sm-version=9  record version=9 runCount=22 lastStatus=failed builtin=true builtinVersion=6
        units: runCount=22 loadsToRuns=5.5 successRate=0.5909… lastStatus=failed
PASS2   versionsReconciled=0 healthReconciled=0 movedDocs=0 changed=false | file sm-version=9 record version=9
```

读法：v6 → 恢复归档 v8，同一次启动的常规事实块刷新再升到 v9（changelog 里 `v8: R52 迁移…` 与 `v9: 刷新事实块…` 都在）；记录同步到 9 且 `builtinVersion=6` 仍跟踪内置定义；第二次启动零改动。health 由 0/13/9 折算为 runCount 22（successRate 13/22、loadsToRuns 22/4）。

### 67.4 新增断言（capability-smoke 14 → 17 组）

- `R54-1`：live v6 + 归档 v8 → 文件 8、changelog 追加迁移行、归档 v7 历史保留、记录版本 8；`record=6/file=8` → 结果 8；二次 `changed=false`。
- `R54-2`：legacy 0/13/9/streak2/failed → runCount 22、loadsToRuns 5.5、successRate 13/22、lastStatus failed；streak 归零 → completed；迁移写回、二次 0 改动。
- `R54-3`：卡片含人类标题、不含「机器名」主语；无 title 退 description；prestep 传 scope 的接线断言。

### 67.5 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 **13 文件 917.73 kB**（入口 `supermemory.js` 547.99 kB；capability chunk `capability-D5JJ1r3a.js`、skill-forge `skill-forge-BnMEUOcU.js`），client `lib/client.js` 179.66 kB，wrap 后 **173927 B**（客户端本版无源码改动）。
- `pnpm smoke`：七套全绿——core **43** / mechanism **111** / webui **35** / client-sim `SIM SMOKE OK` / capability **17** 组 / workspace-scope **6** 组 / skill **27** 组。

### 67.6 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.3.2.zip` | 2,022,653 | `aa460f02966d2a4290593a324ee386afb02b91cb1a9d5b49a7ea061ff7f30992` |
| `dsh-supermemory-1.3.2.tgz` | 805,378 | `3e6a14105be23e541a3cce3b0a03f4970e1e84baf194cc3d0c4ae4a89d02bcc0` |
| `dsh-supermemory.tgz`（稳定别名） | 805,378 | 同上（字节一致） |

- tgz（npm-pack 结构）：**95 条目**；`package/package.json`（version=1.3.2）、`package/lib/supermemory.js`、`package/lib/client.js`、`package/cordis.patch.yml` 齐全；**反斜杠路径 0**；含 `capability-D5JJ1r3a.js` / `skill-forge-BnMEUOcU.js` / `toolize-DXkUszkA.js` 与对应源码。
- zip（手动安装）：**908 条目**、解压后 `package.json` = 1.3.2、`lib/` + 内置 `node_modules/` + `scripts/install-into-dsh.mjs` + README/CHANGELOG/INSTALL 齐全，CHANGELOG 含 `[1.3.2]`、INSTALL 含「升级到 1.3.2 后要做什么」；条目分隔符为 `\`（Windows 手动安装专用）。
- 安装自检：临时空目录 `pnpm add F:/10-SuperMemory/release/dsh-supermemory-1.3.2.tgz` → exit 0，安装版本 **1.3.2**，`main = lib/supermemory.js`，`lib/` 含新 chunk。

### 67.7 提交、tag 与双推（按 docs/git-sync.md）

- 单条提交（3 个 P2 修复 + R54 测试 + 版本号 + CHANGELOG/README/INSTALL/DEV-NOTES + `lib/` 构建产物；`release/` 二进制按 `.gitignore` 不入库），提交信息写文件后 `git commit -F`。
- 附注 tag `v1.3.2`（标注：v1.3.2 — R54 修复 R52 验收 P2：版本单调/健康口径/注入卡标题）。
- 双推 `pnpm git:sync`（GitHub 首位 + Gitee）推 main 与 tag；逐端核验 **main commit + tag 对象 SHA + tag 指向 commit** 三者一致。GitHub git 面若被阻断，改用 `scripts/github-api-release.mjs`（R51 已修 `^{commit}` 的 cmd 转义）走 API 补推与 Release。
- Release：三资产（版本 zip、版本 tgz、稳定别名 tgz）上传，`state=uploaded`、`digest` 与本地 sha256 一致；核验 `/releases/latest` = v1.3.2、稳定 URL `HEAD/GET` 200 且 sha256 一致；前端被阻断时按 docs/git-sync.md §12 用 `api.github.com` 资产端点并注明。

### 67.8 用户验收（必须完全退出并重启 DSH Desktop）

1. 「固化能力」面板 git-sync 的版本 ≥ 8（本机预期 v9），运行次数 = 成功 + 失败（预期 22 = 13 + 9），`lastStatus` 与连续失败数一致；可选说明「历史统计已校正（R54）」。
2. 文件 `.dsh/capabilities/git-sync-supermemory.md` 的 changelog 含 `v8: R52 迁移到 .dsh/capabilities，保留归档版本…`；再次重启该文件不再改写。
3. 新会话（中枢/分支）注入卡「[SuperMemory 可用能力]」该行显示「git 同步/提交/推送（SuperMemory 仓库）」而非机器名作主语。
4. 本版无存储结构变更；如需回滚，重装 v1.3.1 并重启即可（版本账本只会前进，不会妨碍旧版读取）。

### 67.9 剩余风险

- 恢复只扫描 `.dsh/capabilities-archive/` 与 `.dsh/skills-archive/`；更早的手工备份需人工放回，之后由对账接管。
- 恢复出来的知识面版本可能高于内置定义版本（v8 > v6），这是双账本的预期结果：内置升级判断改看 `builtinVersion`，面板「现场版本新于内置」提示只在没有 `builtinVersion` 的本地维护行出现。
- 统计折算是一次性的读数修正，不重算历史成功率之外的任何指标；`runCount` 首次会从 0 跳到 22。
- GitHub 前端若被阻断，latest/稳定 URL 的 HEAD/GET 不可用，按 docs/git-sync.md §12 以 API 证据代替。

## 68. R55：中枢只读检查固化能力 + 执行禁令 + v1.3.3 发布轮（2026-11-26）

### 68.1 需求与设计

R52 让知识面可以按需读取（`sm_cap_doc`），但 R36 的中枢白名单默认拒绝它，中枢反而读不到「能力是否适用」；同时 `sm_cap_*` 在中枢只得到泛化的「不在白名单」拒绝，模型容易误以为「去面板勾选就能执行」。R55 把职责边界做成**结构性**的：

- **中枢 = 判断与派发**：`sm_cap_doc` 进入中枢默认允许并锁定（只读检查）；`sm_cap_*` 在中枢**不可执行**（专用错误码 + 工具面隐藏），执行必须 `memory_dispatch` 派发到分支。
- **分支 = 执行者**：`sm_cap_doc` 与 `sm_cap_*` 均照常；scope/工作区闸门、默认预演、`writeConfirm` 需 `confirm=true`、超时/裁剪/统计全部沿用 R50。
- **普通会话**（既非中枢也非分支）：`sm_cap_doc` 明确拒绝（`CAPABILITY_DOC_ROLE_DENIED`），不是 `UNKNOWN_TOOL`。

### 68.2 实现位置与错误码

| 关注点 | 位置 | 说明 |
|---|---|---|
| 锁定 + 默认允许 | `src/hub-policy.ts` `LOCKED_HUB_TOOLS` / `DEFAULT_HUB_TOOLS` | `sm_cap_doc` 与 `memory_dispatch` 同级；存盘行缺失也按锁定项放行 |
| 执行判定 | `src/role-guard.ts` `roleGuardDecision` | `role === 'hub' && isCapabilityExecutionTool(name)` → `HUB_CAPABILITY_EXEC_DENIED`，**先于**白名单拒绝；`sm_cap_doc` 仅 hub/branch |
| 错误码 | `GuardCode` | 新增 `HUB_CAPABILITY_EXEC_DENIED` / `CAPABILITY_DOC_ROLE_DENIED`；`ROLE_GUARD_VERSION` 3 → 4 |
| 工具面隐藏 | `src/capability.ts` `capabilityVisibleToCaller` + `registerCapabilityTool` 的 `when` | 中枢 step 的 `ToolRegistrationOptions.when` 返回 false（宿主同时排除声明与分发）；`sm_cap_doc` 不受影响 |
| 文案 | `src/hub-role-text.ts`（新模块）、`src/route.ts`、`src/capability.ts` footer、`src/tools.ts` | HUB_ROLE_TEXT 能力检查步骤；路由规则 ⑤；索引卡「中枢只读，执行需派发分支」 |
| 面板 | `src/client/panel-page.tsx` / `locales.ts` | `noteKey: capabilityDoc` → 「只读路由，锁定」；`capabilityExecDenied` → 「中枢不可执行」 |

错误码语义：

- `HUB_CAPABILITY_EXEC_DENIED`：中枢调用了 `sm_cap_*`（含历史 `sm_composite_*`）。message 明确「中枢不能执行固化能力；请用 memory_dispatch 派发到分支，任务里写明能力名、是否先预演、写操作需 confirm=true」。没有面板开关能改变它。
- `CAPABILITY_DOC_ROLE_DENIED`：非中枢/非分支会话调用 `sm_cap_doc`。工具仍在注册面（得到解释而不是「找不到工具」）。

### 68.3 存储策略合并 / 锁定

- 读取侧：`isHubAllowedTool` 先判 `LOCKED_HUB_TOOLS`，所以**旧工作区没有该项也生效**，不依赖用户勾选。
- 写入侧：`writeHubPolicy` 早已把锁定项合并回存储行（R36），面板保存/清理都不会移除。
- 一次性迁移：`mergeLockedHubPolicies(store)` 在启动时扫描 `hub_policies` 行，把缺失的锁定项合并写回；meta 行 `hub-policy-locked`（版本/时间/行数/更新数，字段已进 `schema.ts` 的 meta schema，避免被 strip）记录。二次启动命中标记直接返回 `already-done`；`ignoreMarker: true` 强制重扫，零改动（幂等）。合并失败只降级为告警，守卫仍按锁定项放行。

### 68.4 工具面收敛与限制

- 收敛可行：DSH 0.2.x 的 `ToolRegistrationOptions.when` 在 step 准备阶段求值，false 时**同时**从声明（模型可见工具列表）与分发中排除。能力工具注册时叠加 `capabilityVisibleToCaller`：hub → false，branch/普通会话/无 agent → true。
- `sm_cap_doc` 在 `src/tools.ts` 无条件注册（不叠加执行面闸门），保证中枢只读检查始终可用。
- 限制：极旧宿主若不支持条件注册，能力工具仍会出现在列表里，但**调用期守卫仍返回 `HUB_CAPABILITY_EXEC_DENIED`**；中枢通过 PTC `run_code` 直接调用 Node/宿主 API 不受工具白名单约束（既有 §42/§43 限制，R55 不改变）。

### 68.5 路由文案

- `HUB_ROLE_TEXT` 新增「能力检查（R55）」两步：① `memory_toolize` 看 units（名称/徽标/何时用/入口是否待验证），需要细节用 `sm_cap_doc` 读正文判断适用性；② 确认执行时不要自己调 `sm_cap_*`（会被 `HUB_CAPABILITY_EXEC_DENIED` 拒绝），`memory_dispatch` 派发到分支，任务文本带能力名 + 是否先预演 + 写操作 `confirm=true`，分支回报后只做汇总。
- `HUB_ROLE_TEXT` 从 `src/index.ts` 抽到 `src/hub-role-text.ts`（index 不可在 host-free 进程导入，便于断言）。
- `CAPABILITY_ROUTING_RULES` 增加 ⑤ 职责边界；索引卡 footer 与 `sm_cap_doc` 工具描述同步。

### 68.6 测试（R55-1 ~ R55-4）

- `capability-smoke`：R55-1 hub 读 `sm_cap_doc` 通过 + loadCount 1→2、普通 shell `CAPABILITY_DOC_ROLE_DENIED`、hub 调 `sm_cap_*`/`sm_composite_*` → `HUB_CAPABILITY_EXEC_DENIED`（文案含派发与 confirm）、branch 读取/执行通过；R55-2 hub step 的 `when`=false、branch/无 agent=true、branch 预演成功、`sm_cap_doc` 仍注册；R55-3 `HUB_ROLE_TEXT`/索引卡/路由规则/面板徽标源码与 locale。
- `mechanism-smoke`：R55-4 一次性合并 + marker + 二次幂等 + 强制重扫零改动；面板服务 `sm_cap_doc` locked/capabilityDoc/enabled、`sm_cap_*` capabilityExecDenied/默认未启用；保存/清理不可移除锁定项；内置回退目录同样锁定。
- 既有断言更新：`core-smoke` 白名单 25 项 / 锁定 7 项；mechanism 的 hub 角色文案断言改读 `src/hub-role-text.ts`。

### 68.7 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 **13 文件 925.89 kB**（入口 `supermemory.js` 554.48 kB；`capability-DDRGb9hA.js`），client `lib/client.js` 181.81 kB，wrap 后 **175717 B**。
- `pnpm smoke`：七套全绿——core **43** / mechanism **112** / webui **35** / client-sim `SIM SMOKE OK` / capability **20** 组 / workspace-scope **6** 组 / skill **27** 组。

### 68.8 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.3.3.zip` | 2,029,069 | `0e357361e02efb95cc7464efa9c2925d42acef9e5533ffa550cc08041caa44d2` |
| `dsh-supermemory-1.3.3.tgz` | 814,368 | `cfc1ff93b6bb19dc94fad9eedd573f7cac6124dd7da88b18c25fd831206e180c` |
| `dsh-supermemory.tgz`（稳定别名） | 814,368 | 同上（字节一致） |

- tgz（npm-pack 结构）：**96 条目**；`package/package.json`（version=1.3.3）、`package/lib/supermemory.js`、`package/lib/client.js`、`package/cordis.patch.yml` 齐全；**反斜杠路径 0**；含 `capability-DDRGb9hA.js`。
- zip（手动安装）：**908 条目**、解压后 `package.json` = 1.3.3、`CHANGELOG.md` 含 `[1.3.3]`、`INSTALL.md` 含「升级到 1.3.3 后要做什么」；条目分隔符为反斜杠（Windows 手动安装专用）。
- 安装自检：临时空目录 `pnpm add F:/10-SuperMemory/release/dsh-supermemory-1.3.3.tgz` → exit 0，安装版本 **1.3.3**，`main = lib/supermemory.js`，`lib/` 含新 chunk。

### 68.9 提交、tag 与双推（按 docs/git-sync.md）

- 单条提交（R55 源码 + 测试 + 版本号 + CHANGELOG/README/INSTALL/DEV-NOTES + `lib/` 构建产物；`release/` 二进制按 `.gitignore` 不入库），提交信息写文件后 `git commit -F`。
- 附注 tag `v1.3.3`（标注：v1.3.3 — R55 中枢只读检查能力知识面 + 结构性执行禁令（HUB_CAPABILITY_EXEC_DENIED）+ 工具面收敛）。
- 双推 `pnpm git:sync`（GitHub 首位 + Gitee）推 main 与 tag；逐端核验 **main commit + tag 对象 SHA + tag 指向 commit** 三者一致。GitHub git 面若被阻断，改用 `scripts/github-api-release.mjs` 走 API 补推与 Release。
- Release：三资产（版本 zip、版本 tgz、稳定别名 tgz）上传，`state=uploaded`、`digest` 与本地 sha256 一致；核验 `/releases/latest` = v1.3.3、稳定 URL `HEAD/GET` 200 且 sha256 一致；前端被阻断时按 docs/git-sync.md §12 用 `api.github.com` 资产端点并注明。v1.3.0/v1.3.1/v1.3.2 的 tag 与 Release 资产不动。

### 68.10 用户验收（必须完全退出并重启 DSH Desktop）

1. 中枢会话里 `sm_cap_doc({ name: "git-sync-supermemory" })` 返回正文，固化能力面板该能力 `loadCount` +1；普通会话调用同一工具返回 `CAPABILITY_DOC_ROLE_DENIED`。
2. 中枢会话直接调用 `sm_cap_git_sync_supermemory`：返回 `HUB_CAPABILITY_EXEC_DENIED`，文案提示用 `memory_dispatch` 派发到分支并写清预演/confirm；该工具也不再出现在中枢的工具列表里。
3. 派发到分支后，分支调用 `sm_cap_git_sync_supermemory`（不传参）默认预演成功；写操作能力不传 `confirm=true` 返回 `needs-confirm`。
4. 面板「中枢权限」页签：`sm_cap_doc` 勾选且锁定、徽标「只读路由，锁定」；`sm_cap_*` 徽标「中枢不可执行」，勾选也不能让中枢执行。
5. 旧工作区升级后第一次启动日志出现「merged locked hub policy entries into N workspace row(s)」；第二次启动不再出现（幂等）。

### 68.11 剩余风险

- 工具面隐藏依赖宿主 `when` 条件注册；不支持时只有调用期拦截，边界仍在但模型会先看到一个会被拒绝的工具。
- `mergeLockedHubPolicies` 以 meta 标记做一次性判断；手工恢复旧数据库且保留新 meta 时不会自动重扫（可用 `ignoreMarker` 或面板任意保存触发合并）。
- 普通会话的 `sm_cap_doc` 拒绝会同时影响「非中枢/非分支但确实想读能力正文」的场景；按 R55 需求这是预期行为，正文可在中枢/分支读取。

## 69. R56：上下文注入卡标题统一 + 「新增注入必须登记」约定 + v1.3.4 发布轮（2026-11-26）

### 69.1 需求与设计

用户要求四类注入卡改名，并把「以后新增的上下文注入卡也按同类格式命名」固化成约定。R56 的落法不是逐处替换字符串，而是**把标题变成唯一来源**：新增 `src/injection-titles.ts` 注册表，渲染处只调用 `injectionTitle(kind)`；测试同时锁「标题正确」与「渲染处没有手写标题」，避免下一轮再散落。

命名约定（写进 `src/injection-titles.ts` 模块注释，R56-2 断言锁定）：

1. 所有上下文注入卡标题以 `supermemory-` 开头；
2. 相关内容类用 `supermemory-相关<主题>`（话题 / 记忆 / 分支会话 / 能力 …）；
3. 功能性卡用 `supermemory-<功能>`（小写 kebab、ASCII：hub-role / plugin-prompt / notice）；
4. 禁止在渲染处手写标题字符串（一律 `injectionTitle(kind)`，枚举用 `injectionTitles()`）；
5. 新增注入卡必须先登记（常量 + kind），再渲染、再测试、最后写文档——「登记 → 渲染 → 测试 → 文档」。

约定正则：`^\[supermemory-(相关.+|[a-z][a-z-]*)\]$`（`INJECTION_TITLE_PATTERN`）。

### 69.2 relay / 消息前缀例外（明确不改）

下列前缀是**会话之间传输的消息头**，携带 id 或载荷、由 relay/派发管线解析；改名会破坏回送，因此不经注册表、保持原样：

| 前缀 | 产生处 | 用途 |
|---|---|---|
| `[supermemory-relay <branch>]` | `observe.ts` / `reconcile.ts` | 分支 relay 回送 |
| `[supermemory-group-relay <group>]` | `group.ts` | 并行组汇总 |
| `[supermemory-dispatch <id>]` | `script-delegation.ts` / `reconcile.ts` | 派发首条消息 |
| `[supermemory-resume <id>]` | `resume.ts` | 续跑唤醒 |
| `[supermemory-questions]` | `questions.ts` | 分支问题上交 |
| `[supermemory-panel-reply]` | `panel.ts` | 管理台回复 |
| `[supermemory-topic-set]` | `panel.ts` | 激活话题集回执 |

R56-4 把这份白名单写进断言：渲染处除这 7 类传输前缀外，不允许出现任何手写 `[supermemory-…]` 卡片标题。

### 69.3 注册表位置

| 位置 | 内容 |
|---|---|
| `src/injection-titles.ts:1` | 模块注释：命名约定 + relay 例外 + 四步流程 |
| `src/injection-titles.ts:42` | `INJECTION_TITLES`：9 个 kind 的裸名（topic / topicCandidate / memory / memoryRepeat / branch / capability / hubRole / pluginPrompt / notice） |
| `src/injection-titles.ts:67` | `INJECTION_TITLE_PATTERN`：约定正则 |
| `src/injection-titles.ts:70` | `injectionTitle(kind)`：带方括号标题 |
| `src/injection-titles.ts:75` | `injectionTitles()`：注册表快照（kind → title，声明顺序） |

### 69.4 新旧标题对照

| 卡 | 旧标题 | 新标题 |
|---|---|---|
| 话题集注入 | `[SuperMemory 话题集]` | `[supermemory-相关话题]` |
| 相关记忆注入 | `[SuperMemory 相关记忆]` | `[supermemory-相关记忆]` |
| 关联分支注入 | `[supermemory 关联分支]` | `[supermemory-相关分支会话]` |
| 可用能力注入 | `[SuperMemory 可用能力]` | `[supermemory-相关能力]` |
| 话题候选（相关话题族子卡） | `[SuperMemory 话题提示]` | `[supermemory-相关话题候选]` |
| 过程内补充 | `[SuperMemory 相关记忆 · 过程内补充]` | `[supermemory-相关记忆补充]` |
| 中枢角色提示 | `[SuperMemory 中枢会话]` | `[supermemory-hub-role]` |
| 插件提示 | `[SuperMemory 记忆]` | `[supermemory-plugin-prompt]` |
| 中断公告 | `[SuperMemory] 检测到 …` | `[supermemory-notice] 检测到 …` |

旧标题残留 grep（源码与构建产物，测试自身期望字符串与 CHANGELOG/文档历史除外）：

- `grep -rn '\[SuperMemory' src/ lib/` → **0**
- `grep -rn '\[supermemory 关联分支' src/ lib/` → **0**
- scripts/ 中仅 `mechanism-smoke.mjs` 的 R56-4 负向期望串（`OLD_TITLES` 数组）保留旧标题字面量，属断言本身，不参与产品 grep。

### 69.5 渲染接线（文件:行）

| 文件:行 | 卡片 |
|---|---|
| `src/route.ts:162` | 相关话题候选 |
| `src/route.ts:187` | 相关话题 |
| `src/recall.ts:221 / 223 / 240` | 相关记忆（plain / gentle / 极小预算降级） |
| `src/inrequest.ts:264 / 265 / 276` | 相关记忆补充 |
| `src/hub-branches.ts:384` | 相关分支会话 |
| `src/capability.ts:1299` | 相关能力 |
| `src/hub-role-text.ts:18 / 33 / 38` | 中枢角色提示 + 卡名引用 |
| `src/index.ts:216 / 230 / 231` | 插件提示 + 卡名引用 |
| `src/resume.ts:539` | 中断公告 |

导入点：`route.ts:15` / `recall.ts:12` / `inrequest.ts:30` / `hub-branches.ts:34` / `capability.ts:40` / `hub-role-text.ts:15` / `index.ts:36` / `resume.ts:28`。

### 69.6 测试（R56-1 ~ R56-4）

- **R56-1**（mechanism）：四张卡标题精确匹配（含方括号）+ 话题候选归入相关话题族。
- **R56-2**（mechanism）：注册表全部标题匹配约定正则、互不重复、裸名无方括号。
- **R56-3**（mechanism）：六类卡 + 中枢角色提示 + 中断公告的渲染首行都是注册标题；极小预算（80 字）降级态仍保留注册标题且 ≤ 预算（与 R47 预算断言共存）。
- **R56-4**（mechanism）：递归扫描 `src/`（ts/tsx）无旧标题；渲染处禁止手写卡片标题（7 类传输前缀白名单）；8 个渲染文件必须 import 注册表并调用 `injectionTitle`；扫描 `lib/*.js` 无旧标题且带四张新卡标题。
- 既有断言更新：`core-smoke` 关联分支卡头；`mechanism-smoke` 话题提示卡头、过程内补充卡可区分性（原「过程内补充」字样断言改为注册标题）。
- R47 注入预算/裁剪断言（core R47-1..6、mechanism R47-8、capability R52-2）全部仍绿。

### 69.7 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 **13 文件 929.67 kB**；client `lib/client.js` 181.81 kB，wrap 后 **175717 B**。
- `pnpm smoke`：七套全绿——core **43** / mechanism **116** / webui **35** / client-sim `SIM SMOKE OK` / capability **20** 组 / workspace-scope **6** 组 / skill **27** 组。

### 69.8 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.3.4.zip` | 2,032,974 | `3b47b1a25e8701a71788f762f10fb9c420b267e3ecc01bf6fb2ff520d8273319` |
| `dsh-supermemory-1.3.4.tgz` | 818,349 | `8d50afcb7acb4674bdf558dab7b3b4208b060b13b079833d71af6311701f5707` |
| `dsh-supermemory.tgz`（稳定别名） | 818,349 | 同上（字节一致） |

- tgz（npm-pack 结构）：**97 条目**；`package/package.json`（version=1.3.4）、`package/lib/supermemory.js`、`package/lib/client.js`、`package/cordis.patch.yml` 齐全；**反斜杠路径 0**；新增 `package/src/injection-titles.ts`。
- zip（手动安装）：**908 条目**（staging 906 文件）、解压后 `package.json`=1.3.4、`CHANGELOG.md` 含 `[1.3.4]`、`INSTALL.md` 含 1.3.4；条目分隔符为反斜杠（Windows 手动安装专用）。
- 安装自检：临时空目录 `pnpm add F:/10-SuperMemory/release/dsh-supermemory-1.3.4.tgz` → exit 0，安装版本 **1.3.4**，`main=lib/supermemory.js`，`lib/` 内已含新标题。

### 69.9 提交、tag 与双推（按 docs/git-sync.md）

- 单条提交（R56 源码 + 测试 + 版本号 + CHANGELOG/README/INSTALL/DEV-NOTES + `lib/` 构建产物；`release/` 二进制按 `.gitignore` 不入库），提交信息写文件后 `git commit -F`。
- 附注 tag `v1.3.4`（标注：v1.3.4 — R56 上下文注入卡标题统一（supermemory- 注册表 + 命名约定））。
- 双推 `pnpm git:sync`（GitHub 首位 + Gitee）推 main 与 tag；逐端核验 **main commit + tag 对象 SHA + tag 指向 commit** 三者一致。GitHub git 面被阻断时改用 `scripts/github-api-release.mjs` 走 API 补推与 Release。
- Release：三资产（版本 zip、版本 tgz、稳定别名 tgz）上传，`state=uploaded`、`digest` 与本地 sha256 一致；核验 `/releases/latest` = v1.3.4、稳定 URL GET 200 且 sha256 一致；前端被阻断时按 docs/git-sync.md `12 用 `api.github.com` 资产端点并注明。v1.3.0–v1.3.3 的 tag 与 Release 资产不动。

### 69.10 用户验收（必须完全退出并重启 DSH Desktop）

1. 普通会话问一句与历史结论相关的话：注入卡首行应为 `[supermemory-相关记忆]`（同一请求内后补的卡为 `[supermemory-相关记忆补充]`）。
2. 激活/命中话题集：上下文卡首行为 `[supermemory-相关话题]`；只提示不切换的候选卡为 `[supermemory-相关话题候选]`。
3. 中枢会话派发过分支后：卡首行 `[supermemory-相关分支会话]`；能力目录非空时另有 `[supermemory-相关能力]`。
4. 中枢会话角色提示首行 `[supermemory-hub-role]`；插件提示首行 `[supermemory-plugin-prompt]`；重启后若检测到被中断任务，公告首行 `[supermemory-notice]`。
5. 全窗口搜索旧写法 `[SuperMemory ` 应为 0；relay 消息头 `[supermemory-relay …]` 等保持原样，属正常。

### 69.11 剩余风险

- 标题是纯文案：仓库外若有脚本/自定义提示硬编码旧标题匹配会失效（本仓库内已归零，relay 前缀未改）。
- R56-4 的 `src/` 扫描是「渲染处禁止手写标题」的静态闸门，只覆盖本仓库源码；插件装好后的用户自定义脚本不受约束。
- `lib/` 断言要求先 `build` 再 `smoke`（发布闸门顺序本就是 build → smoke）；只改源码直接跑 smoke 会得到明确的「run pnpm build first」提示。




## 70. R57：上下文注入卡的卡片标题（宿主「上下文注入 <label>」）按内容区分 + v1.3.5 发布轮（2026-11-26）

### 70.1 需求与根因

R56 统一的是**卡片内容首行**（`[supermemory-相关记忆]` 等）。用户在 GUI 里看到的折叠标题却只有两种：

```
上下文注入 supermemory
上下文注入 supermemory · SuperMemory 中枢分支概览
```

原因是宿主的折叠行标题由**消息 source 的 kind** 决定，而本插件所有注入卡都把 `source.kind` 写成笼统的 `supermemory`；「中枢分支概览」是那张 notice 卡的 `source.summary`，被宿主追加在 label 之后。所以 R56 的改名对 GUI 卡片标题完全不可见。

R57 的落法：**每类注入的 `source.kind` = 该卡的注册 label**，卡片标题即「上下文注入 <label>」；内容首行仍是 `[<label>]` ——两者同一条注册项、同一个 kind（同源，不维护两套名字）。不修改 DSH asar。

### 70.2 宿主证据（DSH 0.2.2 产物，文件:行）

以下证据取自运行中的 `app.asar` 内 `@deepseek-ai/dsh-client-ui-chat` 包（该包同时携带 `src/`，行号可核对）：

| 位置 | 事实 |
|---|---|
| `src/client/conversation-nodes/event-projection.ts:60-76` | `contextProducer(source)`：`default: return { role: 'inject', label: kind }`——宿主注释写明「MessageSourceMap is merge-extensible; keep an unknown producer visible by its durable kind」，即 **label 就是 source.kind**。只有 `session-reference` / `agent-instructions` / `skill-invocation` 三种已知 kind 会换成别的 label。 |
| `src/client/conversation-nodes/event-projection.ts:38-53` | `KNOWN_FORMS` = instructions / catalog / snapshot / notice / relay / recall；未知 form 退化为 opaque 呈现。 |
| `src/client/chat/ContextInjectionRow.tsx:57` | 折叠行 `title` 固定为 locale 文案——role `recall` → `message.contextRecall`，否则 `message.contextInjection`；卡与卡之间**只有 label 段不同**。 |
| `src/client/chat/ContextInjectionRow.tsx:63` | `producer.label === null` 时不渲染来源段；kind 是字符串就一定有 label。 |
| `src/client/chat/ContextInjectionRow.tsx:69` | `<span data-context-source>{producer.label}</span>`——GUI 标题里的「supermemory」就是 `source.kind`。 |
| `src/client/chat/ContextInjectionRow.tsx:70-73` | 仅当 `contextBody` 给出 `summary`（即 `form='notice'` 且 `source.summary` 非空）才追加第二段——旧「SuperMemory 中枢分支概览」即此段。 |
| `src/client/locale.ts:141` | `'message.contextInjection': '上下文注入'`（其余语种同键）。 |

结论：

1. **宿主支持任意 label**（merge-extensible，默认按 durable kind 显示），因此「不同注入用不同卡片标题」= 不同 `source.kind`，**不需要改 DSH asar**，也不需要把 label 编码进 metadata/summary。
2. `summary` 只对 `form='notice'` 生效，且受限 120 字（`CONTEXT_SUMMARY_MAX_CHARS`）；R57 把分支/能力卡改为纯 label source（无 form、无 summary），折叠标题只显示 label。
3. 宿主产物对整个 `app.asar` grep `supermemory` = **0**：宿主没有对本插件的任何特判，我们只借用合并扩展点。
4. `createUserMessage`（`@deepseek-ai/dsh-llm` `src/message.ts:246`）不做 source.kind 白名单校验，任意注册 kind 都能落库并原样投影到 GUI。

### 70.3 两层命名与注册表

| 层 | 产物 | 来源 |
|---|---|---|
| 卡片标题（宿主折叠行） | 「上下文注入 **<label>**」 | 消息 `source.kind` = `injectionLabel(kind)`（`injectionSource` 构造） |
| 内容首行标题 | `[<label>]` | `injectionTitle(kind)` |

注册表 `src/injection-titles.ts`：

| 位置 | 内容 |
|---|---|
| `src/injection-titles.ts:1` | 模块注释：两层命名 + 宿主证据 + 命名约定 + relay 例外 |
| `src/injection-titles.ts:52` | `INJECTION_TITLES`：9 个 kind 的裸名（卡片 label） |
| `src/injection-titles.ts:77` | `InjectionLabel`：裸名联合类型 |
| `src/injection-titles.ts:80` | `INJECTION_LABEL_PATTERN`：`^supermemory-(相关.+|[a-z][a-z-]*)` + `$`（裸名，无方括号） |
| `src/injection-titles.ts:83` | `INJECTION_TITLE_PATTERN`：带方括号的约定正则 |
| `src/injection-titles.ts:91` | **新增** `injectionLabel(kind)`：卡片 label（= `source.kind`） |
| `src/injection-titles.ts:96` | `injectionTitle(kind)`：`'[' + label + ']'`（内容首行） |
| `src/injection-titles.ts:101` | `injectionTitles()`：每行带 `kind / label / title` |

source 构造 `src/source.ts`：

| 位置 | 内容 |
|---|---|
| `src/source.ts:37-41` | 九个 label 作为 `MessageSourceMap` 的合并扩展项（`interface MessageSourceMap extends InjectionSourceMap`） |
| `src/source.ts:60` | **新增** `injectionSource(kind, formed?)`：`{ kind: injectionLabel(kind), ...formed }`——注入 source 的唯一构造点 |

### 70.4 新旧卡片标题对照

| 注入 | 旧卡片标题（GUI 折叠行） | 新卡片标题 | 内容首行（R56，不变） |
|---|---|---|---|
| 相关记忆 | 上下文注入 supermemory | 上下文注入 **supermemory-相关记忆** | `[supermemory-相关记忆]` |
| 相关记忆补充 | 上下文注入 supermemory | 上下文注入 **supermemory-相关记忆补充** | `[supermemory-相关记忆补充]` |
| 相关话题 | 上下文注入 supermemory | 上下文注入 **supermemory-相关话题** | `[supermemory-相关话题]` |
| 相关话题候选 | 上下文注入 supermemory | 上下文注入 **supermemory-相关话题候选** | `[supermemory-相关话题候选]` |
| 相关分支会话 | 上下文注入 supermemory · SuperMemory 中枢分支概览 | 上下文注入 **supermemory-相关分支会话** | `[supermemory-相关分支会话]` |
| 相关能力 | 上下文注入 supermemory · SuperMemory 中枢分支概览 | 上下文注入 **supermemory-相关能力** | `[supermemory-相关能力]` |
| 中枢角色提示 | （systemPrompt，无折叠行） | 名字仍登记为 `supermemory-hub-role` | `[supermemory-hub-role]` |
| 插件提示 | （systemPrompt，无折叠行） | 名字仍登记为 `supermemory-plugin-prompt` | `[supermemory-plugin-prompt]` |
| 中断公告 | （relay 卡，由插件客户端卡片渲染） | 名字仍登记为 `supermemory-notice` | `[supermemory-notice]` |

「SuperMemory 中枢分支概览」不是独立注入：它就是分支清单卡（`renderHubBranchesCard`）的 `source.summary`，与「相关分支会话」是同一张卡，所以归入同一条注册项 `supermemory-相关分支会话`，不再保留概览 summary。若将来拆出独立的概览卡，按同族规则登记 `supermemory-相关分支会话概览`。

### 70.5 渲染接线（文件:行）

| 位置 | 改动 |
|---|---|
| `src/prestep.ts:39` | import `injectionSource` |
| `src/prestep.ts:103-107` | `build(text, kind)`：`injectionSource(kind, { form: 'recall' })` |
| `src/prestep.ts:115-119` | `buildNotice(text, kind)`：`injectionSource(kind)`（无 form → 宿主不追加 summary 段） |
| `src/prestep.ts:219` | 开场召回卡传 `'memory'` |
| `src/prestep.ts:224 / 225` | 分支卡传 `'branch'`、能力索引卡传 `'capability'` |
| `src/prestep.ts:251` | 过程内补充卡传 `'memoryRepeat'` |
| `src/route.ts:62` | `RouteOutcome.cardKind`：卡片与 kind 一起返回 |
| `src/route.ts:123 / 137 / 142` | 话题卡返回 `cardKind: 'topic'` |
| `src/route.ts:164` | 候选提示卡返回 `cardKind: 'topicCandidate'` |
| `src/route.ts:243-245` | source 按 kind 构造：`injectionSource('topic' \| 'topicCandidate', { form: 'recall' })` |

旧实现两处被删：`prestep.ts` 的 `source: { kind: 'supermemory', form: 'notice', summary: 'SuperMemory 中枢分支概览' }` 与 `route.ts` 的 `source: { kind: 'supermemory', form: 'recall' }`。

**不动的部分**：relay / 派发 / 续跑的消息传输头与它们的 `source.kind`（`observe.ts:226` 以 kind `supermemory` + `deliveryId` 确认投递；`chat-card.ts:80` 以 kind `supermemory` + form relay 识别插件卡片），以及 systemPrompt 形态的中枢角色提示/插件提示。

历史消息不回写：升级前落库的消息 `source.kind='supermemory'`，GUI 仍显示「上下文注入 supermemory」。

### 70.6 测试（R57-1 ~ R57-4）

- **R57-1**（mechanism）：九类注入的卡片 label 精确匹配 `EXPECTED_LABELS`、彼此唯一、无方括号、匹配 `INJECTION_LABEL_PATTERN`；内容首行 = `'[' + label + ']'`。
- **R57-2**（mechanism）：`injectionSource(kind).kind === injectionLabel(kind)`（九类）；`injectionSource('memory', { form: 'recall' })` 保留 form；分支卡 source 只有 label 一个键（无 summary 段）；召回/分支卡首行与 label 同源；四类 label 卡都不会被 `isDispatchInput` 认成派发输入。
- **R57-3**（mechanism）：**注入调用参数**断言——`prestep.ts` 传 `build(card,'memory')` / `build(text,'memoryRepeat')` / `buildNotice(branchesCard,'branch')` / `buildNotice(capabilityCard,'capability')`，`route.ts` 传 `injectionSource('topic')` / `injectionSource('topicCandidate')`；两文件不得出现 `kind: 'supermemory'`；prestep 不得再声明 notice form。
- **R57-4**（mechanism）：旧卡片标题段 `SuperMemory 中枢分支概览` 在 `src/`（ts/tsx）与 `lib/`（js）为 0；构建产物携带新 label。
- 既有断言更新：R56-4 的构建产物断言改查 **label** 字面量（方括号标题在运行时拼接，bundle 里的持久字面量是 label）；R25-1 汇总行注明新卡用注册 label 作 kind；`client-sim-smoke` 的 context 委托用例增加 `supermemory-相关记忆` / `supermemory-相关分支会话` / `supermemory-相关能力` 三种 label-kind 行（插件卡片必须把它们交回宿主渲染，不得吞掉）。

### 70.7 闸门（真跑）

- `pnpm typecheck`：宿主 + client 双工程 **0 错**（exit 0）。
- `pnpm build`：exit 0；宿主 **13 文件 931.14 kB**（`lib/supermemory.js` 554.53 kB）；client `lib/client.js` 181.81 kB，wrap 后 **175717 B**。
- `pnpm smoke`：七套全绿——core **43** / mechanism **120** / webui **35** / client-sim `SIM SMOKE OK` / capability **20** 组 / workspace-scope **6** 组 / skill **27** 组。

### 70.8 发布资产（release/ 本地生成，不入库）

| 资产 | 字节 | sha256 |
|---|---|---|
| `dsh-supermemory-1.3.5.zip` | 2,036,091 | `4274748568cce1fab4288f6f1c10a7b0de33a153ed463e9fc5ed5f2e2219723e` |
| `dsh-supermemory-1.3.5.tgz` | 821,554 | `28ac94e44f66c063ec64ccc0dccefec8a331257d106f753caf13d428fd89b945` |
| `dsh-supermemory.tgz`（稳定别名） | 821,554 | 同上（字节一致） |

- tgz（npm-pack 结构）：**97 条目**；`package/package.json`（version=1.3.5）、`package/lib/supermemory.js`、`package/lib/client.js`、`package/cordis.patch.yml` 齐全；**反斜杠路径 0**；`package/src/injection-titles.ts` 与 `package/src/source.ts` 已打包；`package/lib/model-*.js` 携带九个 label，旧 summary 字符串 0。
- zip（手动安装）：**906 文件**（解压根目录 `dsh-supermemory-1.3.5/`）、`package.json`=1.3.5、`CHANGELOG.md` 含 `[1.3.5]`、`INSTALL.md` 含 1.3.5、`lib/supermemory.js` / `lib/client.js` / `cordis.patch.yml` / `scripts/install-into-dsh.mjs` 齐全、`node_modules/`（`@deepseek-ai` / `zod` / `@standard-schema`）内置；条目分隔符为反斜杠（Windows 手动安装专用，同前几版）。
- 安装自检：临时空目录 `pnpm add F:/10-SuperMemory/release/dsh-supermemory-1.3.5.tgz` → exit 0，安装版本 **1.3.5**，`main=lib/supermemory.js`，`files=["lib","locale","src","cordis.patch.yml"]`，安装后的 `lib/model-*.js` 携带新 label。

### 70.9 提交、tag 与双推（按 docs/git-sync.md）

- 单条提交（R57 源码 + 测试 + 版本号 + CHANGELOG/README/INSTALL/DEV-NOTES + `lib/` 构建产物；`release/` 二进制按 `.gitignore` 不入库），提交信息写文件后 `git commit -F`。
- 附注 tag `v1.3.5`（标注：v1.3.5 — R57 注入卡卡片标题按内容区分（source.kind = 注册 label））。
- 双推 `pnpm git:sync`（GitHub 首位 + Gitee）推 main 与 tag；逐端核验 **main commit + tag 对象 SHA + tag 指向 commit** 三者一致。GitHub git 面被阻断时改用 `scripts/github-api-release.mjs` 走 API 补推与 Release。
- Release：三资产（版本 zip、版本 tgz、稳定别名 tgz）上传，`state=uploaded`、`digest` 与本地 sha256 一致；核验 `/releases/latest` = v1.3.5、稳定 URL GET 200 且 sha256 一致；前端被阻断时按 docs/git-sync.md §12 用 `api.github.com` 资产端点并注明。v1.3.0–v1.3.4 的 tag 与 Release 资产不动。

### 70.10 用户验收（必须完全退出并重启 DSH Desktop）

1. 普通会话问一句与历史结论相关的话：折叠行应显示「上下文注入 **supermemory-相关记忆**」；同一请求内后补的卡显示「上下文注入 **supermemory-相关记忆补充**」。
2. 激活/命中话题集：折叠行「上下文注入 **supermemory-相关话题**」；只提示不切换的候选卡「上下文注入 **supermemory-相关话题候选**」。
3. 中枢会话派发过分支后：「上下文注入 **supermemory-相关分支会话**」（不再有「SuperMemory 中枢分支概览」段）；能力目录非空时另有「上下文注入 **supermemory-相关能力**」。
4. 展开任意一张卡：内容首行仍是 R56 的 `[supermemory-…]` 标题（与折叠行同源）。
5. 历史会话里的旧注入卡仍显示「上下文注入 supermemory」，属正常（不回写历史）。

### 70.11 剩余风险

- 卡片标题由 `source.kind` 决定：仓库外若有脚本按 `source.kind === 'supermemory'` 识别本插件的**注入卡**，升级后会漏判（relay/派发消息的 kind 未变；本仓库内已归零）。
- 历史消息不回写：同一会话里会同时出现旧「上下文注入 supermemory」与新 label 两种折叠行，属预期。
- label 是自由字符串：宿主不校验 kind，拼错只会显示错标题而不报错——R57-2/3 的注册表 + 调用参数断言就是防线。
- R57-3 的调用参数扫描是源码静态闸门，只覆盖本仓库；宿主的渲染行为由 DSH 版本决定（本版核验于 0.2.2-rc.3，宿主源码即使变化也只会影响 label 的呈现方式，不影响我们落库的 kind）。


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
- `pnpm smoke`：七套全绿——core **43** / mechanism **141** / webui **35** / client-sim OK /
  capability **20 组** / workspace-scope **6 组** / skill **27 组**。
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
- 闸门：`pnpm typecheck` 双端 0 错；`pnpm build` exit 0（宿主 13 文件 991.46 kB + client 192.45 kB，wrap 185924 bytes）；`pnpm smoke` 七套件全绿（core/mechanism 链式 exit 0 且 R60 断言 ok；webui 35 checks；client-sim SIM SMOKE OK；capability 20；workspace-scope 6；skill 27）。

### 72.4 假设与已知限制

- 徽标只给 5 个已验证只读的工具；未来新 `session_*` 工具仍进该组，但无徽标直至加入名单（前缀规则自动分组）。
- 默认放行≠锁定：用户可在面板关闭，guard 按行现读生效；恢复默认即回。
- 若宿主卸载该包，白名单项转失效并被「一键清理」移除——与普通运行时工具同一语义（设计行为）。
- 未重载插件、未 commit/push（由集成轮处理）。

### 72.5 发布轮（v1.5.0，2026-11-27）

- **版本**：1.4.1 → **1.5.0**。依据：R60 是行为新增（默认放行 5 个工具 + 新来源组 + 只读徽标），按 semver 走 minor；npm registry 现有最新为 1.4.1，1.5.0 未被占用。
- **文档同步**：CHANGELOG 新增 `[1.5.0]`；README 头部把「包名 / 版本 / 许可」从 1.3.5 + 专有许可一举修正为 `@frogmoo/dsh-supermemory` / 1.5.0 / MIT（该头部自 1.4.0 改名与 1.4.1 换许可后一直没同步）；README §5.1 与 INSTALL 方式 A 的安装示例版本范围 `^1.4.0` → `^1.5.0`。
- **闸门（真跑）**：`pnpm typecheck` 双工程 0 错 exit 0；`pnpm build` exit 0（宿主 13 文件 991.46 kB + client 192.45 kB，wrap 185,924 bytes）；`pnpm smoke` 七套全绿（core 43 / mechanism 142 / webui 35 / client-sim OK / capability 20 组 / workspace-scope 6 组 / skill 27 组）；`npm pack --dry-run` **20 条目 / 367.0 kB**，只含 `lib/` 14 文件 + package.json / cordis.patch.yml / README / LICENSE / CHANGELOG / INSTALL，无凭据/临时文件。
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

