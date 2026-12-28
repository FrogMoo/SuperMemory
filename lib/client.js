window.__ModuleLoader__.load({id:"@frogmoo/dsh-supermemory",factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:"Module"});
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
let react = require("react");
// src/client/remote.ts
/**
* Client half of the SuperMemory panel wire contract. Mirrors the host-side
* PANEL_DESCRIPTORS in src/panel.ts (registered through
* ctx.get('typert').register with face 'host'); mounted here so the browser can call the
* panel service. The id set must stay identical on both halves —
* scripts/mechanism-smoke.mjs asserts that parity.
* Shape follows the dsh-ops runtime-host pattern ({package, descriptors}).
* @module supermemory/client/remote
*/
/** Passthrough codec: values are plain JSON produced by the host service. */
const jsonCodec = (symbol) => ({
	mode: "strict",
	typeSymbol: `dsh-supermemory#${symbol}`,
	create: () => ({ parse: (value) => value })
});
const param = (name, optional = false) => ({
	name,
	wire: name,
	source: "json",
	...optional ? { acceptsUndefined: true } : {},
	codec: jsonCodec(name)
});
const method = (name, parameters = []) => ({
	id: `dsh-supermemory#supermemoryPanel/${name}`,
	service: "supermemoryPanel",
	namespace: "supermemoryPanel",
	method: name,
	invocation: { kind: "direct" },
	result: jsonCodec(`${name}:result`),
	parameters
});
/** The mountable contribution for `ctx.remote.$mount`. */
const PANEL_REMOTE = Object.freeze({
	package: "dsh-supermemory",
	descriptors: Object.freeze([
		method("listTopicSets", [param("cwd")]),
		method("hubState", [param("cwd"), param("sessionId")]),
		method("listMemories", [
			param("cwd"),
			param("query", true),
			param("limit", true)
		]),
		method("createMemory", [
			param("cwd"),
			param("text"),
			param("key", true),
			param("title", true),
			param("tags", true)
		]),
		method("updateMemory", [
			param("cwd"),
			param("id"),
			param("text"),
			param("key", true),
			param("title", true),
			param("tags", true)
		]),
		method("deleteMemory", [param("cwd"), param("id")]),
		method("setMemoryStatus", [
			param("cwd"),
			param("id"),
			param("status")
		]),
		method("listMemoryCollections", [param("cwd")]),
		method("listMemoriesByCollection", [
			param("cwd"),
			param("collectionId"),
			param("query", true),
			param("limit", true)
		]),
		method("getMemoryDetail", [param("cwd"), param("id")]),
		method("getHubPolicy", [param("cwd")]),
		method("setHubPolicy", [param("cwd"), param("patch")]),
		method("cleanupStaleHubPolicy", [param("cwd")]),
		method("getModelDefaults", [param("cwd")]),
		method("setModelDefaults", [param("cwd"), param("patch")]),
		method("getModelReasoning", [param("provider"), param("model")]),
		method("listSkills", [param("cwd")]),
		method("updateSkill", [
			param("cwd"),
			param("name"),
			param("patch")
		]),
		method("createTopicSet", [
			param("cwd"),
			param("title"),
			param("tags", true),
			param("summary", true)
		]),
		method("suggestMemoryShape", [param("text")]),
		method("listHubSessions", [param("cwd")]),
		method("renameSessionTitle", [
			param("cwd"),
			param("sessionId"),
			param("title")
		]),
		method("resetSessionTitle", [param("cwd"), param("sessionId")]),
		method("repairSessionTitle", [param("cwd"), param("sessionId")]),
		method("listHubBranches", [
			param("cwd"),
			param("hubSessionId"),
			param("limit", true)
		]),
		method("listAllTopicSets", [param("cwd")]),
		method("listAllBranches", [
			param("cwd"),
			param("topicSetId", true),
			param("limit", true)
		]),
		method("listRunningBranches", [
			param("cwd"),
			param("hubSessionId", true),
			param("recentWindowMs", true)
		]),
		method("getBranchDetail", [param("cwd"), param("branchSessionId")]),
		method("resumeBranch", [
			param("cwd"),
			param("branchSessionId"),
			param("options", true)
		]),
		method("ignoreBranchFailure", [param("cwd"), param("branchSessionId")]),
		method("readSessionMessages", [param("sessionId"), param("limit", true)]),
		method("sendSessionMessage", [param("sessionId"), param("text")]),
		method("updateTopicSetSummary", [
			param("id"),
			param("summary"),
			param("tags", true)
		]),
		method("createTopicSetSession", [
			param("cwd"),
			param("topicSetIds"),
			param("options", true),
			param("firstMessage", true)
		]),
		method("createHubSession", [
			param("cwd"),
			param("options", true),
			param("firstMessage", true)
		]),
		method("listAgentPresets", []),
		method("listModelCatalog", []),
		method("listPermissions", []),
		method("followupTopicSet", [
			param("cwd"),
			param("topicSetId"),
			param("text")
		]),
		method("listTools", [param("cwd", true)]),
		method("editTool", [param("id"), param("patch")]),
		method("deleteTool", [param("id")]),
		method("runTool", [param("id"), param("options", true)]),
		method("acceptProposal", [param("cwd"), param("id")]),
		method("declineProposal", [param("cwd"), param("id")]),
		method("sessionBadge", [param("sessionId")]),
		method("ping", [])
	])
});
// src/client/locales.ts
/** SuperMemory panel dictionaries (namespace `supermemory`). */
const NS = "supermemory";
const zh = {
	"panel": "超级记忆",
	"panel.title": "超级记忆",
	"tab.hub": "中枢会话",
	"tab.sets": "话题集",
	"tab.memories": "记忆",
	"tab.branches": "分支会话",
	"tab.settings": "设置",
	"tab.tools": "固化能力",
	"settings.policy.title": "中枢权限（白名单，默认拒绝）",
	"settings.models.title": "默认模型",
	"settings.models.hint": "用于新建会话，以及恢复/发送时没有记录模型时的兜底：中枢默认用于新建中枢会话；分支默认用于新派发分支（话题集/分支级覆盖仍优先）。解析到的模型会写进会话，重启后仍有效；全都没有时会提示先配置模型，而不是创建一个没有模型的会话。",
	"settings.models.hub": "中枢会话模型",
	"settings.models.branch": "分支会话模型",
	"settings.models.follow": "跟随宿主默认（最终回退）",
	"settings.models.save": "保存默认模型",
	"settings.models.reset": "恢复默认设置",
	"settings.models.precedence": "优先级：显式选择 > 分支级覆盖 > 话题集默认 > 分支会话默认 > 中枢当前模型 > 宿主默认；新建中枢：显式选择 > 中枢默认 > 中枢当前模型 > 宿主默认。全部为空时不创建裸会话，而是提示先配置模型。",
	"settings.models.effort": "思考强度",
	"settings.models.effortFollow": "跟随模型默认",
	"settings.models.effortDefault": "跟随模型默认（{effort}）",
	"settings.models.effortPlaceholder": "留空=模型默认；如 low / medium / high",
	"settings.models.effortNone": "该模型未暴露可选择的思考强度（留空）",
	"sets.search": "按标题或标签搜索话题集…",
	"sets.clear": "清空",
	"sets.stats": "显示 {shown} / {total} 个话题集",
	"sets.empty": "（没有匹配的话题集）",
	"sets.empty.hint": "新建话题集后，把同类会话与它们的记忆收在一起。",
	"sets.created": "已创建",
	"sets.sessions": "{count} 个会话",
	"sets.live": "运行中 {count}",
	"sets.idle": "空闲 {count}",
	"sets.failed": "失败 {count}",
	"sets.offline": "离线 {count}",
	"sets.open": "进入",
	"sets.noBody": "（暂无正文/梗概）",
	"hub.current": "当前会话",
	"hub.selected": "已选中枢会话",
	"hub.current.none": "暂未选定中枢会话，可从左侧列表选择或在上方新建。",
	"hub.browseFull": "浏览完整内容",
	"hub.offline": "未运行",
	"hub.empty": "当前工作区还没有话题集。",
	"hub.empty.hint": "在中枢会话里派发第一个任务后，这里会出现对应的话题集。",
	"side.title": "中枢会话（发现视图）",
	"side.authority": "发现视图：按会话形状列出可打开的顶层会话，不代表角色权限；会话角色由插件正证据判定（hub 记录 / 话题集 root / 派发记录）。",
	"side.count": "{count} 个",
	"side.empty": "还没有中枢会话",
	"side.empty.hint": "判断与汇总留在这里，读写与命令交给分支。",
	"side.new": "＋ 新中枢会话",
	"side.running": "运行中",
	"side.current": "当前",
	"side.branches": "{count} 个关联分支（{working} 个工作中）",
	"branches.title": "关联分支",
	"branches.empty": "本会话还没有拉起分支。",
	"branches.empty.hint": "派发任务后，这里会显示它拉起的每个分支：名称、状态、所属话题集与共享它的中枢数。",
	"branches.working": "工作中",
	"branches.live": "运行中",
	"branches.idle": "空闲",
	"branches.failed": "失败待处理",
	"branches.offline": "离线",
	"branches.unknown": "状态未知",
	"branches.shared": "与 {count} 个中枢共享",
	"branches.set": "话题集「{title}」",
	"branches.ownSet": "所属话题集",
	"branches.noSet": "无话题集",
	"branches.dispatches": "{count} 次派发",
	"branches.group": "并行组",
	"branches.ago.just": "刚刚",
	"branches.ago.min": "{count} 分钟前",
	"branches.ago.hour": "{count} 小时前",
	"branches.ago.day": "{count} 天前",
	"branches.search": "搜索标题 / 标签 / 分支 id / 话题集…",
	"branches.stats": "显示 {shown} / 当前加载 {loaded} 个分支会话",
	"branches.stats.capped": "（列表只加载最近 {limit} 条；更早的分支请到所属话题集查看）",
	"hub.refresh": "刷新",
	"title.rename": "重命名",
	"title.rename.title": "重命名会话",
	"title.rename.hint": "标题会同步到宿主会话、hub 镜像与分支的派发/成员记录；上限 80 UTF-8 字节（约 26 个汉字）。",
	"title.rename.current": "当前标题：{title}",
	"title.bytes": "{bytes} / 80 字节",
	"title.bytes.over": "超出 80 字节（当前 {bytes} 字节），请缩短",
	"title.save": "保存",
	"title.cancel": "取消",
	"title.reset": "恢复自动命名",
	"title.reset.confirm": "恢复自动命名会覆盖当前人工标题并写回自动标题，继续？",
	"title.repair": "修复标题",
	"title.empty": "标题不能为空",
	"title.failed": "操作失败：{message}",
	"hub.allBranches.filter": "按话题集筛选",
	"hub.allBranches.allSets": "全部话题集",
	"hub.allBranches.empty": "（没有分支会话）",
	"hub.allBranches.hint": "派发任务后，这里会列出跨话题集的全部分支：标题、标签、状态与最后活动。",
	"topic.members": "分支会话",
	"topic.taskValue": "任务：{value}",
	"topic.noMembers": "（暂无分支会话）",
	"topic.reply": "回复到话题集",
	"topic.reply.placeholder": "输入要送入话题集分支的内容…",
	"topic.reply.send": "发送",
	"topic.summary": "梗概",
	"topic.summary.save": "保存梗概",
	"topic.create": "新建话题集",
	"topic.back": "返回话题集页签",
	"topic.status.working": "工作中",
	"topic.status.live": "运行中",
	"topic.status.idle": "空闲",
	"topic.status.failed": "失败待处理",
	"topic.status.offline": "离线",
	"topic.status.unknown": "状态未知",
	"branch.back": "返回分支列表",
	"branch.loading": "正在读取分支详情…",
	"branch.sealed": "已封存",
	"branch.sealed.tip": "已显式封存：中枢不会再自动复用该分支；仍可手动续跑或显式派发到它。",
	"branch.browseFull": "浏览完整内容",
	"branch.openDsh": "在 DSH 打开",
	"branch.meta.purpose": "职责",
	"branch.meta.model": "模型",
	"branch.meta.capability": "能力档位",
	"branch.meta.lastActive": "最后活动",
	"branch.online": "在线运行",
	"branch.offline": "离线 / 空闲",
	"branch.failure.title": "失败原因与处理方式",
	"branch.failure.reason": "失败原因",
	"branch.failure.code": "错误标识",
	"branch.failure.model": "失败时模型",
	"branch.failure.partial": "已完成部分",
	"branch.failure.suggestions": "建议处理方式",
	"branch.failure.stageValue": "失败阶段：{value}",
	"branch.failure.categoryValue": "错误类别：{value}",
	"branch.failure.stage.branch-acquire": "分支创建前",
	"branch.failure.stage.branch-wake": "分支唤醒时",
	"branch.failure.stage.branch-turn": "分支执行中",
	"branch.failure.stage.group-member": "并行组成员",
	"branch.failure.stage.group-blocked": "并行组后续成员（已停止派发）",
	"branch.failure.category.quota": "额度/配额用尽",
	"branch.failure.category.billing": "计费/订阅不可用",
	"branch.failure.category.auth": "鉴权失败",
	"branch.failure.category.model-route": "模型路由不可用",
	"branch.failure.category.context": "上下文/令牌超限",
	"branch.failure.category.rate-limit": "限流（可恢复）",
	"branch.failure.category.timeout": "请求超时（可恢复）",
	"branch.failure.category.network": "网络错误（可恢复）",
	"branch.failure.category.server": "服务端 5xx（可恢复）",
	"branch.failure.category.aborted": "被中止",
	"branch.failure.category.max-tokens": "输出达到上限",
	"branch.failure.category.unknown": "未知失败",
	"branch.failure.reason.resumeWakeFailed": "续跑唤醒分支失败：原分支可能未就绪、缺少模型配置或唤醒超时。",
	"branch.failure.reason.aborted": "分支执行被中止（可能由手动停止、插件重载或宿主关闭触发）。",
	"branch.failure.reason.silent": "分支长时间无活动输出，超时后被判定为中断。",
	"branch.failure.reason.branchDied": "重启后原分支进程已退出，未完成当前任务。",
	"branch.failure.reason.maxTokens": "模型单次回复达到最大 token 上限而被截断。",
	"branch.failure.reason.branchError": "分支执行过程中发生错误（具体输出请点击「浏览完整内容」查看）。",
	"branch.failure.reason.interrupted": "任务执行中断（{reason}）。",
	"branch.failure.reason.interruptedNoReason": "任务执行过程中被中断，会话日志已保留。",
	"branch.failure.reason.failed": "分支以失败状态结束（{reason}）。",
	"branch.failure.reason.failedNoReason": "分支执行失败，请点击「浏览完整内容」查看最后一条错误日志。",
	"branch.failure.selectModel": "续跑模型",
	"branch.failure.keepModel": "沿用原模型 / 默认配置",
	"branch.failure.resume": "续跑该分支",
	"branch.failure.resumeWithModel": "换模型续跑",
	"branch.failure.ignore": "忽略该问题",
	"branch.failure.ignoreTip": "清除失败待处理状态，只结清与这次失败直接关联的阻塞提问；不影响后续中枢会话复用该分支",
	"branch.failure.ignore.confirm": "确认忽略这次失败？会清除该分支的失败待处理状态，并只结清与这次失败直接关联的阻塞提问（其它提问保留）；派发历史不会删除，后续中枢会话仍可复用该分支。",
	"branch.failure.ignore.confirmAction": "确认忽略",
	"branch.failure.selectModel.placeholder": "（请选择模型）",
	"branch.failure.selectModel.required": "该失败不能沿用原模型：请先选择续跑模型。",
	"branch.failure.catalogEmpty": "模型目录为空或加载失败，暂时无法选择续跑模型。请重试加载目录；仍为空时到「设置 → 默认模型」检查宿主的模型配置。",
	"branch.failure.catalogRetry": "重试加载模型目录",
	"branch.failure.suggestion.noResume": "这次派发已有接替的续跑（或已不可续跑），不建议再次续跑；需要人工处理时点「在 DSH 打开」。",
	"branch.failure.suggestion.modelChange": "这是确定性的模型/额度/鉴权/路由问题，沿用原模型重试不会生效：请选择其它可用模型后续跑，或到「设置 → 默认模型」更换默认分支模型。",
	"branch.failure.suggestion.interrupted": "原分支历史已保留：可直接续跑，插件会带上原任务与已完成进度，避免重复副作用。",
	"branch.failure.suggestion.retryable": "这属于瞬时/可恢复错误（限流、超时、网络或服务端异常）：稍候再续跑，或换备用模型续跑。",
	"branch.failure.suggestion.generic": "先点「浏览完整内容」查看最后一条报错，确认原因后续跑；也可以在 DSH 中打开该会话手动处理。",
	"branch.failure.suggestion.blocking": "该分支还有待裁决的阻塞提问：先看下方问题详情，或在关联中枢会话中回答后再续跑。",
	"branch.failure.suggestion.ignore": "若不再继续该任务，可忽略这次失败状态；后续派发会自动开新分支。",
	"branch.questions.title": "待处理提问",
	"branch.question.blocking": "阻塞",
	"branch.question.nonBlocking": "非阻塞",
	"branch.question.severityValue": "严重度：{value}",
	"branch.question.options": "候选答案",
	"branch.question.defaultPlan": "未裁决时的默认做法",
	"branch.dispatches.title": "派发记录",
	"branch.dispatches.empty": "（暂无派发记录）",
	"branch.dispatch.delivered": "已完成",
	"branch.dispatch.dispatched": "进行中",
	"branch.dispatch.observed": "进行中",
	"branch.dispatch.summarized": "进行中",
	"branch.dispatch.failed": "失败",
	"branch.dispatch.queued": "排队中",
	"branch.dispatch.interrupted": "已中断",
	"branch.dispatch.unknown": "未知状态",
	"branch.dispatch.ignored": "已忽略",
	"branch.notFound": "未找到该分支会话",
	"branch.notFound.hint": "可能已被清理或属于其他工作区，请刷新后重试。",
	"memory.layout.card": "卡片",
	"memory.layout.list": "列表",
	"memory.layout.compact": "紧凑",
	"memory.search": "按标题、标签或正文搜索…",
	"memory.tags": "标签",
	"memory.body": "正文",
	"memory.title.placeholder": "记忆标题：一句话结论…",
	"memory.tags.placeholder": "标签：用逗号分隔，供检索…",
	"memory.new.placeholder": "要记住的结论性事实或决策…",
	"memory.empty": "（没有匹配的记忆）",
	"memory.empty.hint": "记忆由中枢/分支在会话中写入（memory_remember），这里只浏览与管理。",
	"memory.locate": "定位会话",
	"memory.edit": "编辑",
	"memory.save": "保存",
	"memory.cancel": "取消",
	"memory.delete": "删除",
	"memory.deleteConfirm": "确认删除",
	"memory.disable": "停用",
	"memory.enable": "启用",
	"memory.source": "来源会话",
	"memory.group.ungrouped": "未归集",
	"memory.group.count": "{count} 条",
	"memory.collection.search": "按标题或标签搜索记忆集合…",
	"memory.collection.open": "打开这个记忆集合的条目",
	"memory.collection.empty": "（没有匹配的记忆集合）",
	"memory.collection.empty.hint": "写入一条记忆后，这里会出现它的记忆集合卡片；点卡片看里面的条目。",
	"memory.detail.open": "打开这条记忆的详情与历史版本",
	"memory.back": "返回",
	"memory.updated": "更新",
	"memory.history": "历史版本",
	"memory.history.none": "（这条记忆还没有历史版本行）",
	"memory.history.toggle": "展开/收起这个版本的完整内容",
	"memory.history.create": "新建",
	"memory.history.update": "更新",
	"memory.history.migrate": "迁移",
	"tool.empty": "（暂无能力；重复任务出现 3 次会先产生待接受的知识提案）",
	"tool.empty.hint": "单一能力 = 知识面 .dsh/capabilities/<name>.md（何时用/怎么判断/关键坑）+ 执行面 sm_cap_*（固定入口，默认预演，写操作需确认）。正文用 sm_cap_doc 按需读取，不进 available_skills；自动提案只产知识，接受后才占每根 8 个上限。",
	"tool.steps": "步骤",
	"tool.params": "参数",
	"tool.runCount": "执行次数",
	"tool.loadCount": "加载次数",
	"tool.conversion": "加载→执行转化率",
	"tool.successRate": "成功率",
	"tool.preview": "预演执行",
	"tool.enableRun": "启用执行",
	"tool.accept": "接受提案",
	"tool.decline": "拒绝提案",
	"tool.badge.auto": "自动",
	"tool.badge.draft": "入口待验证",
	"tool.live": "已注册",
	"tool.offline": "未注册",
	"tool.retire": "停用",
	"tool.enable": "启用",
	"tool.delete": "删除",
	"tool.deleteConfirm": "确认删除",
	"tool.desc.save": "保存",
	"tool.desc.edit": "编辑",
	"tool.search": "搜索能力名称、标题、标签或描述…",
	"tool.filter.all": "全部",
	"tool.filter.capability": "可执行",
	"tool.filter.knowledge": "仅知识",
	"tool.filter.retired": "已停用",
	"tool.section.proposals": "待处理提案",
	"tool.section.proposals.hint": "接受后转为当前工作区能力；拒绝后移出待处理列表。",
	"tool.section.capabilities": "已固化能力",
	"tool.stats.summary": "显示 {shown} / {total} 项",
	"tool.status.active": "启用中",
	"tool.status.retired": "已停用",
	"tool.status.pending": "待接受",
	"tool.metric.runs": "执行",
	"tool.metric.loads": "加载",
	"tool.metric.conversion": "转化率",
	"tool.metric.successRate": "成功率",
	"tool.metric.version": "版本",
	"tool.body.label": "知识面正文（事实块自动维护，块外散文可编辑）",
	"tool.body.placeholder": "Markdown 正文：何时用 / 决策 / 步骤 / 关键坑 / 验证 / 反例",
	"tool.body.save": "保存正文",
	"tool.kind.capability": "可执行能力",
	"tool.kind.knowledge": "仅知识",
	"tool.kind.proposal": "提案",
	"tool.kind.sequence": "历史序列（已退役）",
	"tool.detail.entryDraft": "入口草稿",
	"tool.detail.unverified": "（未验证：人工启用后才执行）",
	"tool.detail.skill": "知识面文件",
	"tool.detail.expires": "提案过期时间",
	"tool.detail.toggle": "点击展开/收起能力详情",
	"tool.detail.kind": "类型",
	"tool.detail.version": "版本",
	"tool.detail.builtin": "内置 v{version}",
	"tool.detail.created": "增加时间",
	"tool.detail.lastUsed": "最后使用",
	"tool.detail.entry": "入口命令",
	"tool.detail.doc": "文档",
	"tool.detail.scope": "适用范围",
	"tool.detail.route": "路由描述",
	"tool.detail.run": "执行方式",
	"tool.detail.noRun": "仅作路由/文档存在，不执行",
	"tool.detail.dryRun": "默认预演",
	"tool.detail.realRun": "直接执行",
	"tool.detail.confirm": "真实执行需 confirm",
	"tool.detail.stats": "使用统计",
	"tool.detail.success": "成功",
	"tool.detail.fail": "失败",
	"tool.detail.streak": "连续失败",
	"tool.detail.last": "最近一次",
	"tool.detail.ok": "成功",
	"tool.detail.failed": "失败",
	"tool.detail.preview": "预演",
	"tool.detail.lastSummary": "最近结果",
	"tool.detail.health": "健康信号",
	"tool.detail.missing": "（缺失）",
	"launch.workspace": "工作区",
	"launch.preset": "Agent 模式",
	"launch.model": "模型",
	"launch.permission": "权限",
	"launch.default": "跟随默认",
	"launch.defaultMark": "默认",
	"launch.sets": "话题集（可多选）",
	"launch.needWorkspace": "请先选择工作区。",
	"composer.title": "中枢会话",
	"composer.desc": "说清要中枢做什么；会话在后台新建并立刻送达，不跳页。",
	"composer.placeholder": "例如：整理这个仓库的记忆，并派发一个分支去补测试…",
	"composer.start": "开始对话",
	"composer.createOnly": "仅创建会话",
	"composer.createOnly.hint": "只建会话，先不发消息",
	"composer.hint": "Ctrl/Cmd + Enter 发送",
	"composer.newSet": "＋新话题集",
	"composer.setsEmpty": "当前工作区还没有话题集",
	"composer.open": "打开会话",
	"composer.dismiss": "收起",
	"composer.receipt.hub": "中枢会话",
	"composer.receipt.sets": "话题集会话",
	"newSession.create": "新建话题集…",
	"workspace.label": "工作区",
	"topic.root": "中枢",
	"topic.branch": "分支",
	"chat.live": "运行中",
	"chat.cold": "未运行",
	"chat.empty": "（还没有可显示的消息）",
	"chat.empty.hint": "在下方输入并发送，消息会直接进入该会话；回复会自动刷新。",
	"chat.placeholder": "输入消息，直接送入该会话…",
	"chat.send": "发送",
	"chat.refresh": "刷新",
	"chat.open": "在 DSH 打开",
	"chat.back": "返回",
	"chat.backToBranch": "返回分支详情",
	"chat.backToHub": "返回中枢会话",
	"chat.truncated": "仅显示最近消息",
	"chat.hint": "Ctrl/Cmd + Enter 发送；面板会轮询该会话的新回复。",
	"chat.you": "你",
	"chat.assistant": "助手",
	"chat.tool": "工具",
	"memory.modal.title": "编辑记忆",
	"memory.modal.hint": "只写结论性、可复用的事实/决策；过程步骤留在会话里。标题与标签用于检索。",
	"hubPolicy.model": "白名单 {count} 项 · 默认拒绝白名单以外的工具",
	"hubPolicy.hint": "中枢会话只能调用白名单内的工具；不在名单内的一律拒绝，未来新增的未知工具同样默认拒绝。目录每次打开/刷新都从运行时重新生成，保存后下一个工具调用即生效。固化能力执行面 sm_cap_* 在中枢被结构性拒绝（HUB_CAPABILITY_EXEC_DENIED），只能派发到分支执行；sm_cap_doc 只读。",
	"hubPolicy.source.stored": "工作区自定义",
	"hubPolicy.source.default": "内置默认",
	"hubPolicy.reset": "恢复默认",
	"hubPolicy.save": "保存",
	"hubPolicy.loading": "（正在读取白名单…）",
	"hubPolicy.loading.hint": "读取失败时会回退内置默认白名单，派发链路不受影响。",
	"hubPolicy.locked": "锁定",
	"hubPolicy.locked.tip": "核心锁定项：派发/收线/提问/运行码传输，以及 R55 的只读能力知识面（sm_cap_doc）。取消会导致中枢无法派发或无法判断能力是否适用，因此不可关闭。",
	"hubPolicy.risk": "实操",
	"hubPolicy.risk.tip": "实操执行类工具：中枢本该派发给分支执行，勾选即允许中枢亲自执行。",
	"hubPolicy.note.pluginManager": "关掉后中枢也不能重载插件（需在宿主插件页操作）。",
	"hubPolicy.note.capabilityDoc": "只读路由，锁定",
	"hubPolicy.note.capabilityDoc.tip": "固化能力的知识面：中枢只读检查（判断是否适用），执行必须派发到分支；该项默认允许且不可在面板移除。",
	"hubPolicy.note.capabilityExecDenied": "中枢不可执行",
	"hubPolicy.note.capabilityExecDenied.tip": "固化能力执行面（sm_cap_*）：中枢调用会被 HUB_CAPABILITY_EXEC_DENIED 拒绝，请用 memory_dispatch 派发到分支执行（默认预演，写操作 confirm=true）。即使在此勾选也不会让中枢获得执行权。",
	"hubPolicy.note.sessionReadonly": "只读",
	"hubPolicy.note.sessionReadonly.tip": "会话历史工具（session_*）：只读检索/追溯/读取历史会话，按调用 agent 做工作区授权，没有任何写操作；默认放行，可在此关闭。",
	"hubPolicy.custom.placeholder": "添加自定义工具名（未知工具默认拒绝，可在此放行）",
	"hubPolicy.custom.add": "添加",
	"hubPolicy.catalog.dynamic": "动态目录",
	"hubPolicy.catalog.fallback": "内置回退",
	"hubPolicy.dirty": "有未保存更改",
	"hubPolicy.refreshed": "工具目录已刷新。",
	"hubPolicy.catalog.meta": "工具 {tools} 项 / {groups} 组",
	"hubPolicy.refresh": "刷新目录",
	"hubPolicy.lastRefresh": "上次刷新 {time}",
	"hubPolicy.search.placeholder": "搜索工具名或描述（跨来源分组）",
	"hubPolicy.empty": "没有匹配的工具",
	"hubPolicy.empty.hint": "换个关键词，或点「刷新目录」重新读取运行时工具。",
	"hubPolicy.group.count": "{count} 项",
	"hubPolicy.group.enabled": "已启用 {enabled}",
	"hubPolicy.group.match": "匹配 {count} / 共 {total}",
	"hubPolicy.group.expand": "展开该来源",
	"hubPolicy.group.collapse": "折叠该来源",
	"hubPolicy.inferred": "来源为推断",
	"hubPolicy.inferred.tip": "宿主工具定义不含来源字段；分组按命名前缀与插件归属推断（可解释、非精确）。若宿主未来声明来源，该组会自动改为「宿主声明」。",
	"hubPolicy.source.supermemory": "SuperMemory 插件",
	"hubPolicy.source.composite": "固化能力（SuperMemory）",
	"hubPolicy.source.schedule": "调度",
	"hubPolicy.source.session": "会话历史（只读）",
	"hubPolicy.source.hostSession": "宿主会话工具",
	"hubPolicy.source.host": "宿主内置 / 未归属",
	"hubPolicy.source.mcp": "MCP · {server}",
	"hubPolicy.synthetic": "合成",
	"hubPolicy.synthetic.tip": "不在全局注册面（宿主保留名 / agent 级注册 / 会话级 API），但中枢会话实际可用；永不判失效，清理不会移除。",
	"hubPolicy.catalog.synthetic": "合成 {count} 项",
	"hubPolicy.group.stale": "已失效条目",
	"hubPolicy.stale.tip": "白名单中存在、但当前运行时已不存在的条目（插件卸载/改名）。一键清理会先保存当前白名单，再按运行时移除这些条目；锁定项永不移除。",
	"hubPolicy.stale.badge": "失效",
	"hubPolicy.stale.clean": "一键清理（{count}）",
	"hubPolicy.viaPrefix": "前缀放行",
	"hubPolicy.viaPrefix.tip": "该项由前缀规则放行；要移出白名单请取消同组的前缀条目。",
	"badge.hubSet": "话题集",
	"badge.hubSet.tip": "中枢会话属于话题集 · {title}",
	"badge.branch": "分支",
	"badge.tip": "话题集分支 · {title}",
	"badge.hub": "中枢",
	"badge.hub.tip": "SuperMemory 中枢会话",
	"error.load": "加载失败",
	"error.generic": "操作失败",
	"ok.saved": "已保存",
	"action.dismiss": "关闭",
	"action.refreshAll": "刷新当前页",
	"chat.card.from": "来自 {session} 的执行请求",
	"chat.card.kind.hub": "中枢派发",
	"chat.card.kind.branch": "分支回报",
	"chat.card.kind.group": "并行组回报",
	"chat.card.kind.system": "系统通知",
	"chat.card.task": "任务",
	"chat.card.topicSet": "话题集",
	"chat.card.capability": "能力档位",
	"chat.card.dispatch": "派发回执",
	"chat.card.sourceId": "来源会话",
	"chat.card.expand": "展开详情",
	"chat.card.collapse": "收起",
	"chat.card.empty": "（无正文）",
	"rightSidebar.title": "超级记忆",
	"rightSidebar.guideTitle": "超级记忆",
	"rightSidebar.guideDesc": "实时查看当前中枢或工作区正在运行的超级记忆分支会话",
	"rightSidebar.headerBtn": "分支",
	"rightSidebar.headerBtn.tip": "打开「超级记忆」右侧侧栏",
	"rightSidebar.headerBtn.running": "当前中枢有 {count} 个分支运行中，点击在右侧查看",
	"rightSidebar.headerBtn.wsRunning": "本工作区有 {count} 个分支运行中，点击在右侧查看",
	"rightSidebar.scope.hub": "当前中枢",
	"rightSidebar.scope.workspace": "本工作区",
	"rightSidebar.running.heading": "正在运行",
	"rightSidebar.running.count": "{count} 个运行中",
	"rightSidebar.elapsed.sec": "已运行 {count} 秒",
	"rightSidebar.elapsed.min": "已运行 {min} 分 {sec} 秒",
	"rightSidebar.elapsed.hour": "已运行 {hour} 小时 {min} 分",
	"rightSidebar.empty.hubHint": "中枢派发任务后，运行中的分支会实时出现在这里。",
	"rightSidebar.empty.switchWs": "切换到本工作区",
	"rightSidebar.empty.workspaceHint": "所有已派发的分支都已空闲，可前往超级记忆面板查看历史分支。",
	"rightSidebar.empty.noWorkspace": "暂未识别到当前工作区",
	"rightSidebar.empty.hubAll": "当前中枢暂未调起过分支会话",
	"rightSidebar.empty.workspaceAll": "当前工作区暂无分支会话",
	"rightSidebar.empty.wsAllHint": "本工作区共有 {count} 个分支会话",
	"rightSidebar.openPanel": "管理全部分支",
	"rightSidebar.openPanel.failed": "当前宿主未暴露面板切换服务，请点击左侧「超级记忆」打开",
	"rightSidebar.openNative": "侧栏查看",
	"rightSidebar.refreshing": "刷新中…",
	"rightSidebar.refreshedAt": "已刷新 {time}",
	"rightSidebar.stats.total": "共 {count} 个",
	"rightSidebar.stats.running": "运行中 {count}",
	"rightSidebar.stats.completed": "已完成 {count}",
	"rightSidebar.stats.failed": "失败 {count}",
	"rightSidebar.failed.heading": "失败待处理",
	"rightSidebar.completed.heading": "已完成",
	"rightSidebar.recent.done": "已完成",
	"rightSidebar.recent.failed": "失败待处理",
	"rightSidebar.preview.openMain": "主视图打开",
	"rightSidebar.preview.loading": "正在读取分支进度…",
	"rightSidebar.preview.resume": "原模型续跑",
	"rightSidebar.preview.resumed": "已发起续跑",
	"rightSidebar.preview.ignore": "忽略该问题",
	"rightSidebar.preview.ignoreConfirm": "确认忽略",
	"rightSidebar.preview.ignored": "已忽略失败问题"
};
const en = {
	"panel": "SuperMemory",
	"panel.title": "SuperMemory",
	"tab.hub": "Hub session",
	"tab.sets": "Topic sets",
	"tab.memories": "Memories",
	"tab.branches": "Branches",
	"tab.settings": "Settings",
	"tab.tools": "Fixated capabilities",
	"settings.policy.title": "Hub permissions (whitelist, default deny)",
	"settings.models.title": "Default models",
	"settings.models.hint": "Used for NEW sessions and as the fallback when a resumed/sent session records no model: the hub default names new hub sessions; the branch default names new dispatches (topic-set/branch overrides still win). The resolved model is recorded on the session, so it survives a restart; when nothing is configured you are asked to set a model instead of getting a session with none.",
	"settings.models.hub": "Hub session model",
	"settings.models.branch": "Branch session model",
	"settings.models.follow": "Follow host default (final fallback)",
	"settings.models.save": "Save default models",
	"settings.models.reset": "Restore defaults",
	"settings.models.precedence": "Precedence: explicit choice > branch override > topic-set default > branch default > hub current model > host default; new hub: explicit choice > hub default > hub current model > host default. When nothing resolves, no bare session is created — you are asked to configure a model.",
	"settings.models.effort": "Reasoning effort",
	"settings.models.effortFollow": "Follow the model default",
	"settings.models.effortDefault": "Follow model default ({effort})",
	"settings.models.effortPlaceholder": "Empty = model default; e.g. low / medium / high",
	"settings.models.effortNone": "This model exposes no selectable reasoning effort (leave empty)",
	"sets.search": "Search topic sets by title or tag…",
	"sets.clear": "Clear",
	"sets.stats": "Showing {shown} of {total} topic sets",
	"sets.empty": "(no matching topic sets)",
	"sets.empty.hint": "Create a topic set to collect related sessions and their memories.",
	"sets.created": "Created",
	"sets.sessions": "{count} sessions",
	"sets.live": "{count} running",
	"sets.idle": "{count} idle",
	"sets.failed": "{count} failed",
	"sets.offline": "{count} offline",
	"sets.open": "Open",
	"sets.noBody": "(no body yet)",
	"hub.current": "Current session",
	"hub.selected": "Selected hub session",
	"hub.current.none": "No hub session selected yet — pick one from the left rail or start a new one above.",
	"hub.browseFull": "Browse full conversation",
	"hub.offline": "not running",
	"hub.empty": "No topic sets in this workspace yet.",
	"hub.empty.hint": "Dispatch the first task from a hub session and its topic set appears here.",
	"side.title": "Hub sessions (discovery)",
	"side.authority": "Discovery view: lists openable top-level sessions by shape, not role authority. Roles come from positive plugin marks (hub record / topic-set root / dispatch).",
	"side.count": "{count}",
	"side.empty": "No hub sessions yet",
	"side.empty.hint": "Keep judgement and summaries here; files and commands go to branches.",
	"side.new": "+ New hub session",
	"side.running": "live",
	"side.current": "current",
	"side.branches": "{count} linked branches ({working} working)",
	"branches.title": "Linked branches",
	"branches.empty": "This hub has not started any branch yet.",
	"branches.empty.hint": "After a dispatch, every branch this hub started appears here: name, state, owning topic set, and how many hubs share it.",
	"branches.working": "working",
	"branches.live": "running",
	"branches.idle": "idle",
	"branches.failed": "failed",
	"branches.offline": "offline",
	"branches.unknown": "unknown",
	"branches.shared": "shared with {count} hub(s)",
	"branches.set": "set \"{title}\"",
	"branches.ownSet": "owning set",
	"branches.noSet": "no set",
	"branches.dispatches": "{count} dispatches",
	"branches.group": "parallel group",
	"branches.ago.just": "just now",
	"branches.ago.min": "{count} min ago",
	"branches.ago.hour": "{count} h ago",
	"branches.ago.day": "{count} d ago",
	"branches.search": "Search title / tags / branch id / topic set…",
	"branches.stats": "Showing {shown} of {loaded} loaded branch sessions",
	"branches.stats.capped": "({limit} most recent only; open the owning topic set for older branches)",
	"hub.refresh": "Refresh",
	"title.rename": "Rename",
	"title.rename.title": "Rename session",
	"title.rename.hint": "The title is written to the host session, the hub mirror and the branch dispatch/member copies; 80 UTF-8 bytes max.",
	"title.rename.current": "Current title: {title}",
	"title.bytes": "{bytes} / 80 bytes",
	"title.bytes.over": "Over 80 bytes ({bytes} now); please shorten it",
	"title.save": "Save",
	"title.cancel": "Cancel",
	"title.reset": "Restore auto title",
	"title.reset.confirm": "Restoring the automatic title will replace the current manual title. Continue?",
	"title.repair": "Repair title",
	"title.empty": "The title cannot be empty",
	"title.failed": "Action failed: {message}",
	"hub.allBranches.filter": "Filter by topic set",
	"hub.allBranches.allSets": "All topic sets",
	"hub.allBranches.empty": "(no branch sessions)",
	"hub.allBranches.hint": "After a dispatch this lists every branch across topic sets: title, tags, status and last activity.",
	"topic.members": "Branch sessions",
	"topic.taskValue": "Task: {value}",
	"topic.noMembers": "(no branch sessions)",
	"topic.reply": "Reply into topic set",
	"topic.reply.placeholder": "Text to deliver to the topic-set branch…",
	"topic.reply.send": "Send",
	"topic.summary": "Summary",
	"topic.summary.save": "Save summary",
	"topic.create": "New topic set",
	"topic.back": "Back to topic sets",
	"topic.status.working": "working",
	"topic.status.live": "running",
	"topic.status.idle": "idle",
	"topic.status.failed": "failed",
	"topic.status.offline": "offline",
	"topic.status.unknown": "unknown",
	"branch.back": "Back to branches",
	"branch.loading": "Loading branch detail…",
	"branch.sealed": "sealed",
	"branch.sealed.tip": "Explicitly sealed: never auto-reused by a hub; manual resume or an explicit dispatch still works.",
	"branch.browseFull": "Browse full conversation",
	"branch.openDsh": "Open in DSH",
	"branch.meta.purpose": "Purpose",
	"branch.meta.model": "Model",
	"branch.meta.capability": "Capability",
	"branch.meta.lastActive": "Last active",
	"branch.online": "live",
	"branch.offline": "offline / idle",
	"branch.failure.title": "Failure cause & recovery",
	"branch.failure.reason": "Reason",
	"branch.failure.code": "Code",
	"branch.failure.model": "Model used",
	"branch.failure.partial": "Completed so far",
	"branch.failure.suggestions": "Recommended actions",
	"branch.failure.stageValue": "Stage: {value}",
	"branch.failure.categoryValue": "Category: {value}",
	"branch.failure.stage.branch-acquire": "Before branch creation",
	"branch.failure.stage.branch-wake": "While waking the branch",
	"branch.failure.stage.branch-turn": "During the branch turn",
	"branch.failure.stage.group-member": "Parallel-group member",
	"branch.failure.stage.group-blocked": "Later parallel-group member (dispatch stopped)",
	"branch.failure.category.quota": "Quota exhausted",
	"branch.failure.category.billing": "Billing/subscription unavailable",
	"branch.failure.category.auth": "Authentication failed",
	"branch.failure.category.model-route": "Model route unavailable",
	"branch.failure.category.context": "Context/token limit exceeded",
	"branch.failure.category.rate-limit": "Rate limited (recoverable)",
	"branch.failure.category.timeout": "Request timed out (recoverable)",
	"branch.failure.category.network": "Network error (recoverable)",
	"branch.failure.category.server": "Server 5xx (recoverable)",
	"branch.failure.category.aborted": "Aborted",
	"branch.failure.category.max-tokens": "Output limit reached",
	"branch.failure.category.unknown": "Unknown failure",
	"branch.failure.reason.resumeWakeFailed": "Resuming the branch failed to wake it: the branch may not be ready, lacks a model, or timed out.",
	"branch.failure.reason.aborted": "Branch execution was aborted (manual stop, plugin reload or host shutdown).",
	"branch.failure.reason.silent": "The branch produced no output for too long and was treated as interrupted.",
	"branch.failure.reason.branchDied": "The original branch process exited during a restart before finishing the task.",
	"branch.failure.reason.maxTokens": "The model hit its max output-token limit and the reply was truncated.",
	"branch.failure.reason.branchError": "The branch failed while running (open \"Browse full conversation\" for the last error).",
	"branch.failure.reason.interrupted": "The task was interrupted ({reason}).",
	"branch.failure.reason.interruptedNoReason": "The task was interrupted; the session log is preserved.",
	"branch.failure.reason.failed": "The branch ended in failure ({reason}).",
	"branch.failure.reason.failedNoReason": "The branch failed; open \"Browse full conversation\" for the last error log.",
	"branch.failure.selectModel": "Resume model",
	"branch.failure.keepModel": "Keep current / default model",
	"branch.failure.resume": "Resume branch",
	"branch.failure.resumeWithModel": "Resume with new model",
	"branch.failure.ignore": "Ignore issue",
	"branch.failure.ignoreTip": "Clear the failed state; only the blocking questions tied to this failure are dismissed. Future hub sessions can still reuse this branch.",
	"branch.failure.ignore.confirm": "Ignore this failure? This clears the branch failed state and dismisses only the blocking questions tied directly to this failure (other questions stay open); the dispatch history is kept and future hub sessions can still reuse the branch.",
	"branch.failure.ignore.confirmAction": "Ignore anyway",
	"branch.failure.selectModel.placeholder": "(choose a model)",
	"branch.failure.selectModel.required": "This failure cannot reuse the original model: pick a resume model first.",
	"branch.failure.catalogEmpty": "The model catalog is empty or failed to load, so no resume model can be picked. Retry loading it; if it stays empty check the host model configuration under Settings → Default models.",
	"branch.failure.catalogRetry": "Retry model catalog",
	"branch.failure.suggestion.noResume": "This dispatch already has a successor resume (or cannot be resumed), so resuming again is not recommended; use \"Open in DSH\" for manual handling.",
	"branch.failure.suggestion.modelChange": "A deterministic model/quota/auth/route problem: retrying the same model will not help. Pick another available model and resume, or change the default branch model under Settings → Default models.",
	"branch.failure.suggestion.interrupted": "The branch history is preserved: resume directly and the plugin carries the original task plus completed progress, so finished work is not repeated.",
	"branch.failure.suggestion.retryable": "A transient/recoverable error (rate limit, timeout, network or server fault): resume after a moment, or resume with a fallback model.",
	"branch.failure.suggestion.generic": "Use \"Browse full conversation\" to read the last error, then resume; you can also open the session in DSH and handle it manually.",
	"branch.failure.suggestion.blocking": "A blocking question is still open on this branch: read the question card below, or answer it in the owning hub session first.",
	"branch.failure.suggestion.ignore": "If the task is no longer needed, ignoring the failure state is enough; a later dispatch starts a new branch.",
	"branch.questions.title": "Open questions",
	"branch.question.blocking": "blocking",
	"branch.question.nonBlocking": "non-blocking",
	"branch.question.severityValue": "Severity: {value}",
	"branch.question.options": "Options",
	"branch.question.defaultPlan": "Default plan if unanswered",
	"branch.dispatches.title": "Dispatches",
	"branch.dispatches.empty": "(No dispatch records)",
	"branch.dispatch.delivered": "completed",
	"branch.dispatch.dispatched": "in progress",
	"branch.dispatch.observed": "in progress",
	"branch.dispatch.summarized": "in progress",
	"branch.dispatch.failed": "failed",
	"branch.dispatch.queued": "queued",
	"branch.dispatch.interrupted": "interrupted",
	"branch.dispatch.unknown": "unknown",
	"branch.dispatch.ignored": "ignored",
	"branch.notFound": "Branch session not found",
	"branch.notFound.hint": "It may have been cleaned up or belongs to another workspace.",
	"memory.layout.card": "Cards",
	"memory.layout.list": "List",
	"memory.layout.compact": "Compact",
	"memory.search": "Search title, tags or body…",
	"memory.tags": "Tags",
	"memory.body": "Body",
	"memory.title.placeholder": "Memory title: a one-line conclusion…",
	"memory.tags.placeholder": "Tags: comma separated, used for search…",
	"memory.new.placeholder": "The reusable fact or decision to remember…",
	"memory.empty": "(no matching memories)",
	"memory.empty.hint": "Memories are written in the conversation (memory_remember); this tab browses and manages them.",
	"memory.locate": "Locate session",
	"memory.edit": "Edit",
	"memory.save": "Save",
	"memory.cancel": "Cancel",
	"memory.delete": "Delete",
	"memory.deleteConfirm": "Confirm delete",
	"memory.disable": "Disable",
	"memory.enable": "Enable",
	"memory.source": "Source session",
	"memory.group.ungrouped": "Ungrouped",
	"memory.group.count": "{count} entries",
	"memory.collection.search": "Search memory collections by title or tags…",
	"memory.collection.open": "Open the entries of this memory collection",
	"memory.collection.empty": "(no matching memory collections)",
	"memory.collection.empty.hint": "Remember a fact and its collection card appears here; open a card to see its entries.",
	"memory.detail.open": "Open this memory's detail and version history",
	"memory.back": "Back",
	"memory.updated": "Updated",
	"memory.history": "Version history",
	"memory.history.none": "(this memory has no history rows yet)",
	"memory.history.toggle": "Expand/collapse this version's full content",
	"memory.history.create": "created",
	"memory.history.update": "updated",
	"memory.history.migrate": "migrated",
	"tool.empty": "(no capabilities yet; a task repeated 3 times becomes a pending knowledge proposal first)",
	"tool.empty.hint": "ONE capability = knowledge .dsh/capabilities/<name>.md (when to use / decisions / pitfalls) + execution sm_cap_* (fixed entry, dry-run by default, confirm for writes). sm_cap_doc loads the body on demand; it never enters available_skills. Auto proposals are knowledge-only and consume the per-root cap of 8 only when accepted.",
	"tool.steps": "Steps",
	"tool.params": "Parameters",
	"tool.runCount": "Runs",
	"tool.loadCount": "Loads",
	"tool.conversion": "loads to runs",
	"tool.successRate": "success rate",
	"tool.preview": "Preview run",
	"tool.enableRun": "Enable execution",
	"tool.accept": "Accept proposal",
	"tool.decline": "Decline proposal",
	"tool.badge.auto": "auto",
	"tool.badge.draft": "entry unverified",
	"tool.live": "registered",
	"tool.offline": "not registered",
	"tool.retire": "Retire",
	"tool.enable": "Enable",
	"tool.delete": "Delete",
	"tool.deleteConfirm": "Confirm delete",
	"tool.desc.save": "Save",
	"tool.desc.edit": "Edit",
	"tool.search": "Search capabilities by name, title, tag, or description…",
	"tool.filter.all": "All",
	"tool.filter.capability": "Executable",
	"tool.filter.knowledge": "Knowledge only",
	"tool.filter.retired": "Retired",
	"tool.section.proposals": "Pending proposals",
	"tool.section.proposals.hint": "Accept to turn into a workspace capability, or decline to dismiss.",
	"tool.section.capabilities": "Fixated capabilities",
	"tool.stats.summary": "Showing {shown} of {total}",
	"tool.status.active": "Active",
	"tool.status.retired": "Retired",
	"tool.status.pending": "Pending",
	"tool.metric.runs": "Runs",
	"tool.metric.loads": "Loads",
	"tool.metric.conversion": "Conversion",
	"tool.metric.successRate": "Success",
	"tool.metric.version": "Version",
	"tool.body.label": "Knowledge body (the facts block is machine-maintained; prose is editable)",
	"tool.body.placeholder": "Markdown: when to use / decisions / steps / pitfalls / verification / anti-patterns",
	"tool.body.save": "Save body",
	"tool.kind.capability": "executable",
	"tool.kind.knowledge": "knowledge only",
	"tool.kind.proposal": "proposal",
	"tool.kind.sequence": "legacy sequence (retired)",
	"tool.detail.entryDraft": "Entry draft",
	"tool.detail.unverified": "(unverified; runs only after the human enable step)",
	"tool.detail.skill": "Knowledge file",
	"tool.detail.expires": "Proposal expires",
	"tool.detail.toggle": "Expand/collapse the capability detail",
	"tool.detail.kind": "Kind",
	"tool.detail.version": "Version",
	"tool.detail.builtin": "builtin v{version}",
	"tool.detail.created": "Created",
	"tool.detail.lastUsed": "Last used",
	"tool.detail.entry": "Entry",
	"tool.detail.doc": "Doc",
	"tool.detail.scope": "Scope",
	"tool.detail.route": "Routing",
	"tool.detail.run": "Execution",
	"tool.detail.noRun": "routing/doc only, never executes",
	"tool.detail.dryRun": "dry-run first",
	"tool.detail.realRun": "runs directly",
	"tool.detail.confirm": "confirm required",
	"tool.detail.stats": "Usage",
	"tool.detail.success": "ok",
	"tool.detail.fail": "fail",
	"tool.detail.streak": "consecutive failures",
	"tool.detail.last": "last run",
	"tool.detail.ok": "succeeded",
	"tool.detail.failed": "failed",
	"tool.detail.preview": "dry-run",
	"tool.detail.lastSummary": "Last result",
	"tool.detail.health": "Health",
	"tool.detail.missing": "(missing)",
	"launch.workspace": "Workspace",
	"launch.preset": "Agent mode",
	"launch.model": "Model",
	"launch.permission": "Permission",
	"launch.default": "Default",
	"launch.defaultMark": "default",
	"launch.sets": "Topic sets (multi-select)",
	"launch.needWorkspace": "Pick a workspace first.",
	"composer.title": "Hub conversation",
	"composer.desc": "Say what the hub should do; the session is created and the message delivered in place.",
	"composer.placeholder": "e.g. tidy this repo’s memories and dispatch a branch to add tests…",
	"composer.start": "Start conversation",
	"composer.createOnly": "Create only",
	"composer.createOnly.hint": "Create the session without sending a message",
	"composer.hint": "Ctrl/Cmd + Enter to send",
	"composer.newSet": "+ New topic set",
	"composer.setsEmpty": "No topic sets in this workspace yet",
	"composer.open": "Open session",
	"composer.dismiss": "Dismiss",
	"composer.receipt.hub": "Hub session",
	"composer.receipt.sets": "Topic-set session",
	"newSession.create": "New topic set…",
	"workspace.label": "Workspace",
	"topic.root": "hub",
	"topic.branch": "branch",
	"chat.live": "live",
	"chat.cold": "not running",
	"chat.empty": "(no messages yet)",
	"chat.empty.hint": "Type below and send: the message goes straight into this session and replies refresh automatically.",
	"chat.placeholder": "Message this session…",
	"chat.send": "Send",
	"chat.refresh": "Refresh",
	"chat.open": "Open in DSH",
	"chat.back": "Back",
	"chat.backToBranch": "Back to branch detail",
	"chat.backToHub": "Back to hub session",
	"chat.truncated": "recent messages only",
	"chat.hint": "Ctrl/Cmd + Enter sends; the panel polls the session for new replies.",
	"chat.you": "You",
	"chat.assistant": "Assistant",
	"chat.tool": "Tool",
	"memory.modal.title": "Edit memory",
	"memory.modal.hint": "Record conclusions only: reusable facts/decisions. Keep process steps in the conversation; title and tags are the index.",
	"hubPolicy.model": "{count} whitelisted · everything else denied by default",
	"hubPolicy.hint": "A hub may call only whitelisted tools; anything else is denied, including future tools nobody reviewed yet. The catalog is regenerated from the runtime on every open/refresh; a save takes effect on the next tool call. The capability execution face (sm_cap_*) is structurally denied in a hub (HUB_CAPABILITY_EXEC_DENIED) and must be dispatched to a branch; sm_cap_doc stays read-only.",
	"hubPolicy.source.stored": "Workspace custom",
	"hubPolicy.source.default": "Built-in default",
	"hubPolicy.reset": "Restore default",
	"hubPolicy.save": "Save",
	"hubPolicy.loading": "(reading the whitelist…)",
	"hubPolicy.loading.hint": "A read failure falls back to the built-in default; the dispatch link is never broken.",
	"hubPolicy.locked": "Locked",
	"hubPolicy.locked.tip": "Core locked entry: dispatch / relay / user question / the run_code transport, plus the read-only capability knowledge face (sm_cap_doc, R55). Removing it would leave a hub unable to dispatch or to judge whether a capability applies, so it cannot be switched off.",
	"hubPolicy.risk": "Hands-on",
	"hubPolicy.risk.tip": "Hands-on execution tool: a hub is supposed to dispatch these to a branch. Enabling one lets the hub do the work itself.",
	"hubPolicy.note.pluginManager": "Switching this off also stops a hub from reloading the plugin (use the host plugin page).",
	"hubPolicy.note.capabilityDoc": "Read-only routing, locked",
	"hubPolicy.note.capabilityDoc.tip": "A capability knowledge face: a hub reads it to decide whether it applies; execution must be dispatched to a branch. Always allowed and not removable in the panel.",
	"hubPolicy.note.capabilityExecDenied": "Cannot run from a hub",
	"hubPolicy.note.capabilityExecDenied.tip": "The capability execution face (sm_cap_*). A hub call is refused with HUB_CAPABILITY_EXEC_DENIED; dispatch it to a branch (dry-run by default, write operations need confirm=true). Ticking it here does not grant hub execution.",
	"hubPolicy.note.sessionReadonly": "Read-only",
	"hubPolicy.note.sessionReadonly.tip": "Session-history tools (session_*): read-only search / trace / read of prior sessions, authorized from the calling agent workspace, with no write surface. Allowed by default; switchable off here.",
	"hubPolicy.custom.placeholder": "Add a custom tool name (unknown tools are denied until whitelisted here)",
	"hubPolicy.custom.add": "Add",
	"hubPolicy.catalog.dynamic": "Dynamic catalog",
	"hubPolicy.catalog.fallback": "Built-in fallback",
	"hubPolicy.dirty": "Unsaved changes",
	"hubPolicy.refreshed": "Tool catalog refreshed.",
	"hubPolicy.catalog.meta": "{tools} tools / {groups} groups",
	"hubPolicy.refresh": "Refresh catalog",
	"hubPolicy.lastRefresh": "Last refreshed {time}",
	"hubPolicy.search.placeholder": "Search tool names or descriptions (across source groups)",
	"hubPolicy.empty": "No matching tools",
	"hubPolicy.empty.hint": "Try another keyword, or press \"Refresh catalog\" to re-read the runtime tools.",
	"hubPolicy.group.count": "{count} entries",
	"hubPolicy.group.enabled": "{enabled} enabled",
	"hubPolicy.group.match": "{count} of {total} match",
	"hubPolicy.group.expand": "Expand this source",
	"hubPolicy.group.collapse": "Collapse this source",
	"hubPolicy.inferred": "Source inferred",
	"hubPolicy.inferred.tip": "Host tool definitions carry no source field, so groups are inferred from naming prefixes and plugin ownership (explainable, not exact). If a host ever declares a source, that group switches to \"declared\" automatically.",
	"hubPolicy.source.supermemory": "SuperMemory plugin",
	"hubPolicy.source.composite": "Composite capabilities (SuperMemory)",
	"hubPolicy.source.schedule": "Scheduling",
	"hubPolicy.source.session": "Session history (read-only)",
	"hubPolicy.source.hostSession": "Host session tools",
	"hubPolicy.source.host": "Host built-in / unattributed",
	"hubPolicy.source.mcp": "MCP · {server}",
	"hubPolicy.synthetic": "synthetic",
	"hubPolicy.synthetic.tip": "Not on the global registration surface (host-reserved name / agent-scope registration / session-level API), yet callable from a hub session. Never stale and never removed by cleanup.",
	"hubPolicy.catalog.synthetic": "{count} synthetic",
	"hubPolicy.group.stale": "Stale entries",
	"hubPolicy.stale.tip": "Whitelisted names that no longer exist at runtime (uninstalled or renamed tools). \"Clean up\" first saves the current whitelist, then removes them; locked entries are never removed.",
	"hubPolicy.stale.badge": "stale",
	"hubPolicy.stale.clean": "Clean up ({count})",
	"hubPolicy.viaPrefix": "via prefix",
	"hubPolicy.viaPrefix.tip": "This tool is allowed by a prefix rule; remove the prefix entry in this group to take it out of the whitelist.",
	"badge.hubSet": "Topic set",
	"badge.hubSet.tip": "Hub session of a topic set · {title}",
	"badge.branch": "Branch",
	"badge.tip": "Topic-set branch · {title}",
	"badge.hub": "Hub",
	"badge.hub.tip": "SuperMemory hub session",
	"error.load": "Load failed",
	"error.generic": "Operation failed",
	"ok.saved": "Saved",
	"action.dismiss": "Dismiss",
	"action.refreshAll": "Refresh view",
	"chat.card.from": "Execution requested by {session}",
	"chat.card.kind.hub": "Hub dispatch",
	"chat.card.kind.branch": "Branch report",
	"chat.card.kind.group": "Parallel group report",
	"chat.card.kind.system": "System notice",
	"chat.card.task": "Task",
	"chat.card.topicSet": "Topic set",
	"chat.card.capability": "Capability",
	"chat.card.dispatch": "Dispatch receipt",
	"chat.card.sourceId": "Source session",
	"chat.card.expand": "Expand details",
	"chat.card.collapse": "Collapse",
	"chat.card.empty": "(no text)",
	"rightSidebar.title": "SuperMemory",
	"rightSidebar.guideTitle": "SuperMemory",
	"rightSidebar.guideDesc": "Monitor active SuperMemory branch sessions in the current hub or workspace",
	"rightSidebar.headerBtn": "Branches",
	"rightSidebar.headerBtn.tip": "Open SuperMemory in the right sidebar",
	"rightSidebar.headerBtn.running": "{count} branch(es) running in this hub — click to inspect",
	"rightSidebar.headerBtn.wsRunning": "{count} branch(es) running in this workspace — click to inspect",
	"rightSidebar.scope.hub": "Current hub",
	"rightSidebar.scope.workspace": "Workspace",
	"rightSidebar.running.heading": "Running",
	"rightSidebar.running.count": "{count} running",
	"rightSidebar.elapsed.sec": "{count}s elapsed",
	"rightSidebar.elapsed.min": "{min}m {sec}s elapsed",
	"rightSidebar.elapsed.hour": "{hour}h {min}m elapsed",
	"rightSidebar.empty.hubHint": "Dispatched branches will appear here live while working.",
	"rightSidebar.empty.switchWs": "Switch to workspace",
	"rightSidebar.empty.workspaceHint": "All branches are idle. Open the SuperMemory panel to browse history.",
	"rightSidebar.empty.noWorkspace": "No active workspace detected",
	"rightSidebar.empty.hubAll": "No branches dispatched by this hub yet",
	"rightSidebar.empty.workspaceAll": "No branch sessions in this workspace yet",
	"rightSidebar.empty.wsAllHint": "{count} branch session(s) in this workspace",
	"rightSidebar.openPanel": "Manage all branches",
	"rightSidebar.openPanel.failed": "Panel navigation unavailable; open \"SuperMemory\" from the left sidebar",
	"rightSidebar.openNative": "View in sidebar",
	"rightSidebar.refreshing": "Refreshing…",
	"rightSidebar.refreshedAt": "Refreshed {time}",
	"rightSidebar.stats.total": "{count} total",
	"rightSidebar.stats.running": "{count} running",
	"rightSidebar.stats.completed": "{count} completed",
	"rightSidebar.stats.failed": "{count} failed",
	"rightSidebar.failed.heading": "Failed",
	"rightSidebar.completed.heading": "Completed",
	"rightSidebar.recent.done": "Completed",
	"rightSidebar.recent.failed": "Failed",
	"rightSidebar.preview.openMain": "Open in main view",
	"rightSidebar.preview.loading": "Loading branch progress…",
	"rightSidebar.preview.resume": "Resume (same model)",
	"rightSidebar.preview.resumed": "Resume started",
	"rightSidebar.preview.ignore": "Ignore issue",
	"rightSidebar.preview.ignoreConfirm": "Confirm ignore",
	"rightSidebar.preview.ignored": "Failure ignored"
};
// src/client/icon.tsx
/** Decorative glyph for the SuperMemory sidebar panel row. */
/**
* Render the SuperMemory mark at the size the sidebar asks for.
* @param props - the sidebar's icon share: requested edge and active state.
* @returns decorative inline SVG.
*/
function SupermemoryIcon(props) {
	const size = props.size ?? 18;
	const stroke = props.active ? "currentColor" : "currentColor";
	return (0, react.createElement)("svg", {
		width: size,
		height: size,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke,
		strokeWidth: 1.6,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": true,
		focusable: false
	}, (0, react.createElement)("path", {
		key: "a",
		d: "M12 3a7 7 0 0 0-7 7c0 1.6.5 3 1.4 4.2L12 21l5.6-6.8A7 7 0 0 0 12 3z"
	}), (0, react.createElement)("path", {
		key: "b",
		d: "M9.5 10.5a2.5 2.5 0 1 1 3.4 2.33c-.78.35-1.4 1-1.4 1.92"
	}), (0, react.createElement)("circle", {
		key: "c",
		cx: 11.5,
		cy: 16.4,
		r: .4,
		fill: stroke,
		stroke: "none"
	}));
}
// src/client/open-dispatch.ts
const listeners$1 = /* @__PURE__ */ new Set();
/** The receipt a not-yet-mounted panel should show on mount. */
let pending;
/**
* Deliver one receipt to every live listener (each mounted panel page) and
* keep it for the next mount when nobody is listening yet. One throwing
* listener never blocks the others.
*/
function publishHubReceipt(receipt) {
	if (listeners$1.size === 0) pending = receipt;
	for (const listener of [...listeners$1]) try {
		listener(receipt);
	} catch {}
}
/**
* Subscribe to receipts. Returns the unsubscribe function; call it from the
* effect cleanup so a remount never leaks a listener.
*/
function subscribeHubReceipt(listener) {
	listeners$1.add(listener);
	return () => {
		listeners$1.delete(listener);
	};
}
/**
* Take the receipt published before this panel mounted (and clear it, so a
* later remount never shows a stale creation). Undefined when there is none.
*/
function takePendingHubReceipt() {
	const receipt = pending;
	pending = void 0;
	return receipt;
}
const navListeners = /* @__PURE__ */ new Set();
let pendingNav;
function publishPanelNav(target) {
	if (navListeners.size === 0) pendingNav = target;
	for (const listener of [...navListeners]) try {
		listener(target);
	} catch {}
}
function subscribePanelNav(listener) {
	navListeners.add(listener);
	return () => {
		navListeners.delete(listener);
	};
}
function takePendingPanelNav() {
	const target = pendingNav;
	pendingNav = void 0;
	return target;
}
/** Discard any queued panel-tab intent when panel navigation could not proceed. */
function clearPendingPanelNav() {
	pendingNav = void 0;
}
/**
* Create a new hub session and open its conversation tab directly (instead of
* jumping into the SuperMemory panel). Falls back to revealing the panel only
* when creation fails (so the actionable error receipt is visible) or when the
* shell does not expose `openSession` / `openSession` reports failure.
*/
async function launchNewHubSession(input) {
	const { api, workspace, workspaceId, selectPanel, onCreated } = input;
	const options = workspaceId ? { workspaceId } : {};
	try {
		const result = await api.createHubSession(workspace, options, "");
		if (result && result.status === "ok" && result.id) {
			onCreated?.(result.id);
			if (typeof api.openSession === "function") {
				let opened = false;
				try {
					opened = api.openSession(result.id) !== false;
				} catch {
					opened = false;
				}
				if (opened) return {
					opened: "session",
					sessionId: result.id
				};
			}
			publishHubReceipt({
				id: result.id,
				message: result.message,
				kind: "hub"
			});
			if (typeof selectPanel === "function" && selectPanel() === true) return {
				opened: "panel",
				sessionId: result.id
			};
			return {
				opened: "fallback",
				sessionId: result.id
			};
		}
		publishHubReceipt({
			id: "",
			message: result?.message || "创建中枢会话失败",
			kind: "hub"
		});
		if (typeof selectPanel === "function" && selectPanel() === true) return { opened: "panel" };
		api.startSession?.();
		return { opened: "fallback" };
	} catch (error) {
		publishHubReceipt({
			id: "",
			message: "创建中枢会话失败：" + String(error instanceof Error ? error.message : error),
			kind: "hub"
		});
		if (typeof selectPanel === "function" && selectPanel() === true) return { opened: "panel" };
		api.startSession?.();
		return { opened: "fallback" };
	}
}
/**
* Exact accessible names of the shell's GLOBAL New-session controls (sidebar
* collapsed icon button + sidebar new-session row), in zh and en plus common
* variants. Anchored on purpose so session titles containing 「新会话」
* (e.g. `10-SuperMemory · 新会话`), their `⋯` menus (`会话“10-SuperMemory · 新会话”的操作`),
* and conversation fork buttons (`在新对话中分支`) can NEVER match.
*/
const NEW_SESSION_CONTROL = /^(?:(?:新建|新的?)\s*会话|新建对话|新对话|new\s+(?:session|chat|conversation))$/i;
/** Trailing keyboard shortcut hint appended inside the sidebar New-session row (e.g. `新会话 Ctrl + N`, `New Session ⌘ N`). */
const TRAILING_SHORTCUT = /(?:\s+(?:ctrl|cmd|command|meta|alt|option|shift|⌘|⌃|⌥|⇧)(?:\s*\+\s*|\s+)[a-z0-9]+)+$/i;
/**
* A workspace ROW's own action ("在“X”中新建会话" / "New session in X"): that
* control belongs to one workspace the overlay cannot see, so it keeps the
* shell's own behaviour — intercepting it here would create the session in the
* MAIN-VIEW workspace instead of the clicked one.
*/
const PER_WORKSPACE_ACTION = /^(?:在.*中\s*(?:新建|新的?)\s*(?:会话|对话)|new\s+(?:session|chat|conversation)\s+in\b)/i;
/** Normalize one candidate label (trim, collapse whitespace, strip shortcut badge). */
function normalizeNewSessionLabel(value) {
	const collapsed = value.replace(/\s+/g, " ").trim();
	if (!collapsed) return "";
	return collapsed.replace(TRAILING_SHORTCUT, "").trim();
}
/** Whether a label explicitly refers to a per-workspace `+` New-session action. */
function isPerWorkspaceNewSessionAction(value) {
	const normalized = normalizeNewSessionLabel(value);
	return Boolean(normalized) && PER_WORKSPACE_ACTION.test(normalized);
}
/** Whether an accessible name/value describes the shell's global New-session control. */
function isNewSessionControl(value) {
	const normalized = normalizeNewSessionLabel(value);
	if (!normalized) return false;
	if (PER_WORKSPACE_ACTION.test(normalized)) return false;
	return NEW_SESSION_CONTROL.test(normalized);
}
// src/client/panel/styles.ts
/**
* Stylesheet injection for the SuperMemory main panel.
* Rides DSH host theme CSS variables (`--dsw-alias-*`) to follow light/dark mode
* with clear typographic hierarchy, semantic status tones, and generous breathing room.
* @module supermemory/client/panel/styles
*/
const PANEL_CSS = `
.sm-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-bg-base,#151517);font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased}
.sm-panel *{box-sizing:border-box}
.sm-shell{display:flex;height:100%;min-height:0;width:100%}

/* ---- section headings ---- */
.sm-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:16px 0 8px}
.sm-section-head:first-child{margin-top:2px}
.sm-section-title{font-size:12px;font-weight:650;letter-spacing:.03em;color:var(--dsw-alias-label-secondary,#a1a1aa);margin:14px 0 8px;display:flex;align-items:center;gap:6px}
.sm-section-head .sm-section-title{margin:0}
.sm-section-hint{font-size:11.5px;color:var(--dsw-alias-label-secondary,#a1a1aa)}

/* ---- left rail: hub sessions ---- */
.sm-side{display:flex;flex-direction:column;gap:8px;width:244px;flex:none;min-height:0;padding:12px 10px;border-right:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-layer-1,#1c1c1e)}
.sm-side-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 6px 4px;font-size:11.5px;font-weight:650;letter-spacing:.02em;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-side-count{font-weight:500;font-size:11px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-side-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:3px;padding-right:2px}
.sm-hub-row{display:flex;align-items:center;gap:2px;position:relative}
.sm-hub{display:flex;align-items:center;gap:7px;width:100%;padding:8px 9px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px;text-align:left;cursor:pointer;transition:background .12s ease,border-color .12s ease}
.sm-hub-row .sm-hub{flex:1;min-width:0;width:auto}
.sm-hub-more{flex:none;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);opacity:.65;padding:4px 6px;font-size:13px;line-height:14px;cursor:pointer;font-family:inherit;transition:opacity .12s ease,background .12s ease,color .12s ease}
.sm-hub-row:hover .sm-hub-more,.sm-hub-more:focus-visible{opacity:1}
.sm-hub-more:hover{color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.sm-hub:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}
.sm-hub[data-current="true"]{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 13%,transparent);font-weight:600}
.sm-hub-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-hub-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary,#a1a1aa);flex:none;max-width:74px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-hub-set{color:var(--dsw-alias-link,#7aaaff);font-weight:500}
.sm-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#22c55e);flex:none;box-shadow:0 0 0 2.5px color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 22%,transparent)}
.sm-side-empty{padding:14px 10px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary,#a1a1aa);border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:10px}
.sm-side-foot{margin-top:auto;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.sm-newhub{width:100%;justify-content:center}

/* ---- right main column ---- */
.sm-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.sm-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:11px 18px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517)}
.sm-brand{font-size:14.5px;font-weight:700;letter-spacing:.01em;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-head-sub{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
.sm-pills{display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap}
.sm-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11.5px;line-height:16px;white-space:nowrap;font-family:inherit;cursor:pointer;transition:border-color .12s ease,color .12s ease,background .12s ease}
.sm-pill:hover{border-color:var(--dsw-alias-link,#7aaaff);color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-pill strong{color:var(--dsw-alias-label-primary,#f9fafb);font-weight:650}

.sm-tabs{display:flex;align-items:stretch;gap:4px;padding:0 16px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517);overflow-x:auto}
.sm-tab{display:inline-flex;align-items:center;gap:6px;padding:10px 12px;border:none;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);cursor:pointer;font-size:12.5px;font-weight:500;font-family:inherit;white-space:nowrap;margin-bottom:-1px;transition:color .12s ease,border-color .12s ease,background .12s ease}
.sm-tab:hover{color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.04))}
.sm-tab[data-active="true"]{color:var(--dsw-alias-label-primary,#f9fafb);border-bottom-color:var(--dsw-alias-link,#7aaaff);font-weight:650}
.sm-tab-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 5px;border-radius:999px;font-size:10.5px;font-weight:650;line-height:1;background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-tab-count[data-tone="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 20%,transparent);color:var(--dsw-alias-state-warn-primary,#e8a33d)}

.sm-body{flex:1;min-height:0;overflow:auto;padding:16px 20px 28px}
.sm-body-inner{max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:12px}

/* ---- surfaces & cards ---- */
.sm-card{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:12px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,#1f1f21);transition:border-color .15s ease,box-shadow .15s ease}
.sm-card:hover,.sm-item:hover{border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.2))}
.sm-card h3{margin:0;font-size:13.5px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb);line-height:1.35}
.sm-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.sm-item{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1,#1f1f21);transition:border-color .15s ease,box-shadow .15s ease,background .15s ease;display:flex;flex-direction:column;gap:6px}
.sm-item[data-clickable="true"]{cursor:pointer}
/* Keyboard reachability for clickable rows (role=button + tabindex): the focus
   ring must be visible, otherwise Enter/Space support is undiscoverable. */
.sm-item[data-clickable="true"]:focus-visible{outline:2px solid var(--dsw-alias-link,#7aaaff);outline-offset:2px}
.sm-item[data-clickable="true"]:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 65%,transparent);box-shadow:0 3px 12px rgba(0,0,0,.14)}
.sm-item[data-proposal="true"]{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 5%,var(--dsw-alias-bg-layer-1,#1f1f21))}
.sm-item[data-retired="true"]{opacity:.78}
.sm-card[data-clickable="true"]{cursor:pointer}
.sm-card[data-clickable="true"]:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 65%,transparent);box-shadow:0 3px 12px rgba(0,0,0,.14)}

.sm-item .sm-title{font-weight:650;font-size:13.5px;color:var(--dsw-alias-label-primary,#f9fafb);line-height:1.4}
.sm-item .sm-sub,.sm-sub{color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11.5px;line-height:1.5;word-break:break-word}
.sm-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.sm-row-between{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.sm-muted{color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:12px;line-height:1.55}
.sm-list{display:flex;flex-direction:column;gap:10px}
.sm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px}
.sm-id-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa);opacity:.85}

/* ---- segmented layout switcher & memory list/compact views ---- */
.sm-seg{display:inline-flex;align-items:center;padding:2px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-base,#151517);gap:2px;flex:none}
.sm-seg-btn{border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);padding:4px 9px;font-size:11.5px;font-weight:500;font-family:inherit;cursor:pointer;line-height:1.3;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sm-seg-btn:hover{color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-seg-btn[data-active="true"]{background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);font-weight:650}
.sm-mem-list{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;overflow:hidden;background:var(--dsw-alias-bg-layer-1,#1f1f21)}
.sm-mem-row{display:flex;align-items:center;gap:10px;padding:9px 13px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));cursor:pointer;transition:background .12s ease}
.sm-mem-row:last-child{border-bottom:none}
.sm-mem-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.05))}
.sm-mem-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.sm-mem-row-top{display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap}
.sm-mem-row-title{font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sm-mem-row-preview{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-mem-row-right{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.sm-mem-compact-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px}
.sm-mem-card{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1,#1f1f21);display:flex;flex-direction:column;gap:7px;transition:border-color .15s ease,box-shadow .15s ease}
.sm-mem-card:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 55%,transparent);box-shadow:0 3px 12px rgba(0,0,0,.14)}
.sm-mem-card-foot{margin-top:auto;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));display:flex;flex-direction:column;gap:6px}

/* ---- branch detail & failure diagnosis ---- */
.sm-failure-card{border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 45%,transparent);border-radius:12px;padding:14px 16px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 7%,var(--dsw-alias-bg-layer-1,#1f1f21));display:flex;flex-direction:column;gap:10px}
.sm-failure-card h3{margin:0;font-size:13.5px;font-weight:700;color:var(--dsw-alias-state-error-primary,#f25a5a)}
.sm-failure-reason{padding:9px 12px;border-radius:8px;background:var(--dsw-alias-bg-base,#151517);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 28%,transparent);font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary,#f9fafb);white-space:pre-wrap;word-break:break-word}
.sm-bullet-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-subcard{padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-base,#151517);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));display:flex;flex-direction:column;gap:6px}
.sm-dispatch-row{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));background:var(--dsw-alias-bg-base,#151517)}
.sm-dispatch-row[data-status="failed"],.sm-dispatch-row[data-status="interrupted"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 36%,transparent)}
/* Error text colour for inline rows (the renderer no longer sets an inline var). */
.sm-error-text{color:var(--dsw-alias-state-error-primary,#f25a5a)}
/* Two-step ignore confirmation: a modal-free inline card inside the failure actions. */
.sm-ignore-confirm{display:flex;flex-direction:column;gap:6px;padding:9px 12px;border-radius:9px;border:1px dashed color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 7%,transparent)}
.sm-meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-base,#151517);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-meta-cell{display:flex;flex-direction:column;gap:2px;min-width:0}
.sm-meta-k{font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-meta-v{font-size:12.5px;font-weight:550;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* ---- toolbars & filter bars ---- */
.sm-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sm-toolbar .sm-input{flex:1;min-width:180px}
.sm-filter-pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.sm-stats-line{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa)}

/* ---- capability metric strip ---- */
.sm-metrics{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#26262a);font-size:11.5px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-metric{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.sm-metric strong{color:var(--dsw-alias-label-primary,#f9fafb);font-weight:600}
.sm-metric-sep{opacity:.35}

/* ---- buttons: three levels (primary / secondary / danger), two sizes ---- */
.sm-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:6px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);cursor:pointer;font-size:12px;font-weight:500;font-family:inherit;line-height:1.35;white-space:nowrap;transition:background .12s ease,border-color .12s ease,opacity .12s ease}
.sm-btn:hover:not(:disabled){border-color:var(--dsw-alias-link,#7aaaff);background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.sm-btn[data-size="sm"]{padding:4px 9px;font-size:11.5px;border-radius:7px}
.sm-btn[data-variant="primary"]{background:var(--dsw-alias-button-primary-fill,#f9fafb);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#0f1115);font-weight:650}
.sm-btn[data-variant="primary"]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#ebeef2);border-color:transparent}
.sm-btn[data-variant="danger"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 55%,transparent);color:var(--dsw-alias-state-error-primary,#f25a5a);background:transparent}
.sm-btn[data-variant="danger"]:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 12%,transparent);border-color:var(--dsw-alias-state-error-primary,#f25a5a)}
.sm-btn:disabled{opacity:.45;cursor:not-allowed}

/* ---- fields ---- */
.sm-input,.sm-select,.sm-textarea{width:100%;padding:7px 11px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-specific-input-major,#26262a);color:var(--dsw-alias-label-primary,#f9fafb);font-size:12.5px;font-family:inherit;line-height:1.45;transition:border-color .12s ease,box-shadow .12s ease}
.sm-input:focus,.sm-select:focus,.sm-textarea:focus{outline:none;border-color:var(--dsw-alias-link,#7aaaff);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 18%,transparent)}
.sm-textarea{min-height:68px;resize:vertical;line-height:1.55}
.sm-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.sm-field .sm-field-label,.sm-form-label{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-form{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sm-form .sm-input{flex:1;min-width:160px}
.sm-form-col{display:flex;flex-direction:column;gap:8px}
.sm-form-row{display:flex;gap:8px;flex-wrap:wrap}
.sm-form-row .sm-input{flex:1;min-width:140px}
.sm-back{align-self:flex-start}

/* ---- settings model grid ---- */
.sm-settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:10px 0 4px}
.sm-settings-row{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517)}
.sm-settings-row-title{font-size:12px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-settings-pair{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:8px;align-items:end}

/* ---- feedback banners & badges ---- */
.sm-actions{display:flex;gap:7px;margin-top:4px;flex-wrap:wrap;align-items:center}
.sm-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:9px;font-size:12.5px;line-height:1.45;border:1px solid transparent}
.sm-banner-text{flex:1;min-width:0;word-break:break-word;white-space:pre-wrap}
.sm-banner-close{flex:none;border:none;background:transparent;color:inherit;opacity:.7;cursor:pointer;font-size:15px;line-height:1;padding:2px 5px;border-radius:6px}
.sm-banner-close:hover{opacity:1;background:rgba(127,127,127,.15)}
.sm-error{color:var(--dsw-alias-state-error-primary,#f25a5a);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 35%,transparent)}
.sm-ok{color:var(--dsw-alias-state-success-primary,#22c55e);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 35%,transparent)}

.sm-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:550;line-height:16px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-2,#26262a);color:var(--dsw-alias-label-secondary,#a1a1aa);white-space:nowrap}
.sm-badge[data-tone="accent"]{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 14%,transparent);color:var(--dsw-alias-link,#7aaaff)}
.sm-badge[data-tone="success"],.sm-badge[data-state="working"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 13%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.sm-badge[data-tone="warn"]{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 14%,transparent);color:var(--dsw-alias-state-warn-primary,#e8a33d)}
.sm-badge[data-tone="danger"],.sm-badge[data-state="failed"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#f25a5a) 13%,transparent);color:var(--dsw-alias-state-error-primary,#f25a5a)}

.sm-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:34px 16px;text-align:center;color:var(--dsw-alias-label-secondary,#a1a1aa);border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:12px}
.sm-empty-art{opacity:.55;margin-bottom:2px}
.sm-empty-label{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-empty-hint{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);max-width:420px;line-height:1.55}

/* ---- composer (hub tab) ---- */
.sm-composer-opts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-opt{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:8px;background:var(--dsw-alias-bg-base,#151517);font-size:12px}
.sm-opt-label{color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11.5px;white-space:nowrap}
.sm-opt-select{border:none;background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;padding:1px 2px;max-width:200px;font-family:inherit;cursor:pointer}
.sm-opt-select:focus{outline:none}
.sm-opt-select option,.sm-select option,.sm-ws-select option{background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-composer-sets{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px}
.sm-chip{padding:4px 11px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:12px;cursor:pointer;font-family:inherit;transition:border-color .12s ease,color .12s ease,background .12s ease}
.sm-chip:hover{border-color:var(--dsw-alias-link,#7aaaff);color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-chip[data-active="true"]{border-color:var(--dsw-alias-link,#7aaaff);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 15%,transparent);color:var(--dsw-alias-label-primary,#f9fafb);font-weight:600}
.sm-chip[data-dashed="true"]{border-style:dashed}
.sm-set-created{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px;font-size:12px}
.sm-receipt{border:1px solid color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 55%,transparent);border-radius:12px;padding:12px 14px;font-size:12.5px;background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 9%,transparent);display:flex;flex-direction:column;gap:6px}

/* ---- tags & body text ---- */
.sm-tags{display:flex;gap:5px;flex-wrap:wrap}
.sm-tag{padding:1px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-base,#151517);color:var(--dsw-alias-label-secondary,#a1a1aa);font-size:11px;line-height:17px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-tag[data-hit="true"]{border-color:var(--dsw-alias-link,#7aaaff);color:var(--dsw-alias-link,#7aaaff);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 12%,transparent)}
.sm-body-text{font-size:12.5px;line-height:1.62;color:var(--dsw-alias-label-primary,#f9fafb);opacity:.92;white-space:pre-wrap;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.sm-body-text[data-open="true"]{-webkit-line-clamp:unset;overflow:visible;display:block}

/* ---- dispatch & capability detail ---- */
.sm-dispatch .sm-actions{margin-top:12px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.sm-dispatch-row{border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:9px;background:var(--dsw-alias-bg-base,#151517);overflow:hidden}
.sm-dispatch-toggle{display:flex;align-items:center;gap:7px;width:100%;padding:8px 10px;border:none;background:transparent;color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px;text-align:left;cursor:pointer;transition:background .12s ease}
.sm-dispatch-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.05))}
.sm-dispatch-chev{flex:none;width:12px;font-size:10px;text-align:center;color:var(--dsw-alias-label-secondary,#a1a1aa);transition:transform .14s ease}
.sm-dispatch-chev[data-open="true"]{transform:rotate(90deg)}
.sm-dispatch-title{flex:1;min-width:0;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-dispatch-time{flex:none;white-space:nowrap}
.sm-dispatch-body{display:flex;flex-direction:column;gap:7px;padding:8px 11px 10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#1f1f21) 55%,transparent)}
.sm-caret{flex:none;width:14px;font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa);text-align:center}
.sm-detail{display:flex;flex-direction:column;gap:6px;margin:4px 0;padding:10px 12px;border-radius:9px;background:var(--dsw-alias-bg-base,#151517);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-kv{display:flex;align-items:flex-start;gap:10px;font-size:12px;line-height:1.55}
.sm-kv-k{flex:none;width:78px;color:var(--dsw-alias-label-secondary,#a1a1aa);font-weight:550}
.sm-kv-v{flex:1;min-width:0;word-break:break-word;white-space:pre-wrap;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-code{display:inline-block;padding:1px 6px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-2,#26262a);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;word-break:break-all;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-notes{margin:0;padding-left:16px}
.sm-warn{margin-left:6px;font-size:11px;color:var(--dsw-alias-state-error-primary,#f25a5a);font-weight:550}

/* ---- dynamic hub-policy catalog ---- */
.sm-chevbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;background:var(--dsw-alias-bg-layer-2,#26262a);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:6px;padding:0;margin:0;color:var(--dsw-alias-label-secondary,#a1a1aa);font:inherit;font-size:11px;cursor:pointer;line-height:1;transition:color .12s ease,border-color .12s ease}
.sm-chevbtn:hover{color:var(--dsw-alias-label-primary,#f9fafb);border-color:var(--dsw-alias-link,#7aaaff)}
.sm-policy-row{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.09));background:var(--dsw-alias-bg-base,#151517);cursor:pointer;transition:border-color .12s ease,background .12s ease}
.sm-policy-row:hover{border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.2))}
.sm-policy-row[data-locked="true"]{opacity:.72;cursor:not-allowed}
.sm-policy-row > input[type="checkbox"]{flex:none;width:15px;height:15px;margin:2px 0 0;accent-color:var(--dsw-alias-link,#7aaaff);cursor:inherit}
.sm-policy-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.sm-policy-name{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-desc{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#a1a1aa);word-break:break-word}
.sm-warnbox{margin-top:8px;padding:9px 12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e8a33d) 9%,transparent);border-radius:9px;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-warn-primary,#e8a33d);word-break:break-word}

/* ---- workspace selector, breadcrumb, chat, modal ---- */
.sm-ws{display:inline-flex;align-items:center;gap:6px;font-size:12px;min-width:0}
.sm-ws-select{max-width:280px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-primary,#f9fafb);font-size:12px;padding:4px 9px;font-family:inherit;cursor:pointer}
.sm-ws-select:focus{outline:none;border-color:var(--dsw-alias-link,#7aaaff)}
.sm-crumb{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-chat{display:flex;flex-direction:column;gap:10px}
.sm-chat-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}
.sm-msg{display:flex;flex-direction:column;gap:4px;padding:10px 13px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));border-radius:11px;background:var(--dsw-alias-bg-layer-1,#1f1f21)}
.sm-msg[data-role="user"]{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 8%,transparent)}
.sm-msg[data-role="tool"]{background:var(--dsw-alias-bg-base,#151517)}
.sm-msg-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.sm-msg-role{font-size:11px;font-weight:650;color:var(--dsw-alias-label-secondary,#a1a1aa);letter-spacing:.03em}
.sm-msg[data-role="user"] .sm-msg-role{color:var(--dsw-alias-link,#7aaaff)}
.sm-msg-time{font-size:10.5px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-msg-text{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-msg[data-role="tool"] .sm-msg-text{font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-chat-bar{display:flex;align-items:flex-end;gap:8px;margin-top:4px}
.sm-chat-bar textarea{flex:1;min-height:66px;padding:9px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-specific-input-major,#26262a);color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:13px;resize:vertical;line-height:1.55}
.sm-chat-bar textarea:focus{outline:none;border-color:var(--dsw-alias-link,#7aaaff)}

.sm-modal-backdrop{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.56);backdrop-filter:blur(2px)}
.sm-modal{width:min(580px,100%);max-height:84vh;overflow:auto;padding:18px 20px;border:1px solid var(--dsw-alias-border-l1,rgba(255,255,255,.2));border-radius:14px;background:var(--dsw-alias-bg-layer-1,#1f1f21);box-shadow:0 20px 56px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:10px}
.sm-modal h3{margin:0;font-size:15px;font-weight:700;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-modal-hint{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);line-height:1.55;margin:0}
.sm-modal .sm-actions{justify-content:flex-end;margin-top:6px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1))}

/* ---- narrow windows: rail folds into horizontal strip, grids stack ---- */
@media (max-width:760px){
  .sm-shell{flex-direction:column}
  .sm-side{width:auto;flex:none;flex-direction:row;align-items:center;gap:8px;padding:8px 10px;border-right:none;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));overflow:hidden}
  .sm-side-head{padding:0;white-space:nowrap}
  .sm-side-count{display:none}
  .sm-side-list{flex-direction:row;overflow-x:auto;overflow-y:hidden;gap:6px;min-width:0}
  .sm-hub{width:auto;max-width:190px;flex:none}
  .sm-side-foot{margin:0;padding:0;border:none;flex:none}
  .sm-newhub{width:auto;white-space:nowrap}
  .sm-body{padding:12px 14px 20px}
  .sm-settings-grid,.sm-settings-pair{grid-template-columns:1fr}
}
`;
let cssInstalled$1 = false;
function installCss$1() {
	if (cssInstalled$1 || typeof document === "undefined") return;
	cssInstalled$1 = true;
	const style = document.createElement("style");
	style.setAttribute("data-plugin", "dsh-supermemory");
	style.textContent = PANEL_CSS;
	document.head.append(style);
}
// src/client/panel/row-helpers.ts
/**
* Map the 7 schema dispatch statuses to localized labels and semantic tones.
* Unknown statuses fall back to a neutral localized label and never leak raw text.
*/
function dispatchStatusLabel(status, t) {
	switch (status) {
		case "delivered": return {
			label: t("branch.dispatch.delivered"),
			tone: "success"
		};
		case "dispatched": return {
			label: t("branch.dispatch.dispatched"),
			tone: "accent"
		};
		case "observed": return {
			label: t("branch.dispatch.observed"),
			tone: "accent"
		};
		case "summarized": return {
			label: t("branch.dispatch.summarized"),
			tone: "accent"
		};
		case "queued": return { label: t("branch.dispatch.queued") };
		case "failed": return {
			label: t("branch.dispatch.failed"),
			tone: "danger"
		};
		case "interrupted": return {
			label: t("branch.dispatch.interrupted"),
			tone: "warn"
		};
		default: return { label: t("branch.dispatch.unknown") };
	}
}
/** Explicit dictionary key for a branch status (never constructs an unchecked template key). */
function branchStatusKey(status) {
	switch (status) {
		case "working": return "branches.working";
		case "live": return "branches.live";
		case "idle": return "branches.idle";
		case "failed": return "branches.failed";
		case "offline": return "branches.offline";
		default: return "branches.unknown";
	}
}
/** Derive a concise single-line title for a collapsible dispatch record header. */
function dispatchRowTitle(row, max = 72) {
	const explicit = String(row.title ?? "").replace(/\s+/g, " ").trim();
	if (explicit) return explicit.length > max ? `${explicit.slice(0, max - 1)}…` : explicit;
	const firstLine = String(row.task ?? "").split(/\r?\n/).map((line) => line.replace(/^[\s#>*\-•]+/, "").replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
	if (!firstLine) return row.dispatchId;
	return firstLine.length > max ? `${firstLine.slice(0, max - 1)}…` : firstLine;
}
/**
* Resolve the active session's workspace path from a `useWorkspaces` snapshot
* without guessing an unrelated workspace when multiple workspaces are open.
*
* DSH 0.4's `WorkspaceSnapshot` carries `{ items, archivedSessionIds,
* pinnedSessionIds, state, phase, error }` and has no `activeId`/`currentId`,
* so membership lookup by `sessionIds` is authoritative; a single-workspace
* snapshot is the only unambiguous fallback when the session owner is absent.
*/
function resolveWorkspaceCwdFromSnapshot(hubSessionId, state) {
	const items = state?.items ?? [];
	if (hubSessionId) {
		for (const item of items) if (Array.isArray(item?.sessionIds) && item.sessionIds.includes(hubSessionId)) {
			if (typeof item.path === "string" && item.path) return item.path;
		}
	}
	if (items.length === 1 && typeof items[0]?.path === "string" && items[0].path) return items[0].path;
	return "";
}
/** Stable identity of a Workspace row: workspaceId (0.4+) → id (legacy) → path (last resort). */
function workspaceIdentityOf(item) {
	const modern = typeof item?.workspaceId === "string" ? item.workspaceId.trim() : "";
	if (modern) return modern;
	const legacy = typeof item?.id === "string" ? item.id.trim() : "";
	if (legacy) return legacy;
	return typeof item?.path === "string" ? item.path : "";
}
/**
* Pick the most recently active Workspace using the same ordering as DSH 0.4's
* `UiWorkspaceService.startSession` (`recentWorkspace`): highest `updatedAt`
* among member sessions, falling back to `createdAt` when a Workspace has no
* loaded sessions. Returns undefined when no Workspace has a valid path.
*/
function recentWorkspaceOf(items, sessionsById) {
	let chosen;
	let chosenTime = Number.NEGATIVE_INFINITY;
	let hasTimestamp = false;
	for (const item of items ?? []) {
		if (typeof item?.path !== "string" || !item.path) continue;
		let latest = Number.NEGATIVE_INFINITY;
		if (sessionsById && Array.isArray(item.sessionIds)) for (const sid of item.sessionIds) {
			const updatedAt = sessionsById[sid]?.updatedAt;
			if (typeof updatedAt === "number" && Number.isFinite(updatedAt)) latest = Math.max(latest, updatedAt);
		}
		if (latest === Number.NEGATIVE_INFINITY) {
			const created = item.createdAt;
			if (typeof created === "number" && Number.isFinite(created)) latest = created;
			else if (typeof created === "string" && created) {
				const parsed = Date.parse(created);
				if (Number.isFinite(parsed)) latest = parsed;
			}
		}
		if (latest > Number.NEGATIVE_INFINITY) hasTimestamp = true;
		if (chosen === void 0 || latest > chosenTime) {
			chosen = item;
			chosenTime = latest;
		}
	}
	if (!chosen || !hasTimestamp) return void 0;
	return {
		workspaceId: workspaceIdentityOf(chosen),
		path: chosen.path
	};
}
/**
* Resolve the `<select>` value so it always matches an `<option>` identity key
* even on first render (before `workspaceId` hydrates) or for legacy Workspaces
* whose `id !== path`.
*/
function resolveSelectedWorkspaceKey(options, workspaceId, cwd) {
	if (workspaceId && options.some((option) => option.key === workspaceId)) return workspaceId;
	if (cwd) {
		const byPath = options.find((option) => option.path === cwd);
		if (byPath) return byPath.key;
	}
	return cwd;
}
/**
* Resolve the panel's selected Workspace without collapsing two Workspaces that
* share one main directory. `workspaceId` is the identity sent to the Host;
* `path` remains the plugin's durable workspaceKey/cwd for its own data.
*/
function resolveWorkspaceSelection(items, options = {}) {
	const rows = (items ?? []).filter((item) => typeof item?.path === "string" && item.path.length > 0);
	const pick = (item) => ({
		workspaceId: workspaceIdentityOf(item),
		path: item.path
	});
	if (options.currentId) {
		const hit = rows.find((item) => workspaceIdentityOf(item) === options.currentId);
		if (hit) return pick(hit);
	}
	if (options.currentPath) {
		const hit = rows.find((item) => item.path === options.currentPath);
		if (hit) return pick(hit);
	}
	if (options.sessionId) {
		const hit = rows.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(options.sessionId));
		if (hit) return pick(hit);
	}
	if (options.rememberedId) {
		const hit = rows.find((item) => workspaceIdentityOf(item) === options.rememberedId);
		if (hit) return pick(hit);
	}
	if (options.rememberedPath) {
		const hit = rows.find((item) => item.path === options.rememberedPath);
		if (hit) return pick(hit);
	}
	if (options.sessionCwd) {
		const hit = rows.find((item) => item.path === options.sessionCwd);
		if (hit) return pick(hit);
	}
	if (rows.length > 0) return pick(rows[0]);
	return {
		workspaceId: "",
		path: options.sessionCwd || ""
	};
}
/**
* Snapshot signature used by the right sidebar to refresh an open branch detail
* only when meaningful branch state changes (status, dispatch counts, activity,
* topic-set rename/reassignment, or new/resolved questions).
*/
function branchSnapshotSignature(item) {
	if (!item) return "";
	return [
		item.status,
		item.openDispatches,
		item.dispatches,
		item.lastActivityAt,
		item.topicSetId ?? "",
		item.topicSetTitle ?? "",
		item.openQuestions ?? 0,
		item.latestQuestionAt ?? 0
	].join(":");
}
const INTERACTIVE_DESCENDANT_SELECTOR = "button, a, input, textarea, select, label, [role=\"button\"], [data-stop-row-click]";
/**
* True when a click originated inside an interactive descendant of a clickable
* row (e.g. an inline `<button>`, `<input>`, or link) rather than the row
* itself, so row activation ignores it even if the child didn't stopPropagation.
*/
function isInteractiveClickTarget(target, currentTarget) {
	if (!target || target === currentTarget) return false;
	const node = target;
	if (typeof node.closest !== "function") return false;
	const matched = node.closest(INTERACTIVE_DESCENDANT_SELECTOR);
	return Boolean(matched && matched !== currentTarget);
}
/**
* Props that turn a row into an accessible clickable surface.
*
* R63 accessibility: a branch row is a real control (role=button, tabindex=0)
* and Enter/Space activate it. Both click and keyboard handlers ignore events
* originating from inner interactive controls, so a real `<button>` inside the
* row keeps its own activation even without manual `stopPropagation()`.
*/
function clickableRowProps(onActivate) {
	return {
		role: "button",
		tabIndex: 0,
		"data-clickable": "true",
		onClick: (event) => {
			if (event && isInteractiveClickTarget(event.target, event.currentTarget)) return;
			onActivate();
		},
		onKeyDown: (event) => {
			if (event.target !== event.currentTarget) return;
			const key = String(event.key ?? "");
			if (key !== "Enter" && key !== " " && key !== "Spacebar") return;
			event.preventDefault?.();
			onActivate();
		}
	};
}
// src/client/panel/primitives.ts
/**
* Shared UI primitives & formatting helpers for the SuperMemory panel.
* @module supermemory/client/panel/primitives
*/
function kindLabel(kind, t) {
	if (kind === "capability") return t("tool.kind.capability");
	if (kind === "knowledge") return t("tool.kind.knowledge");
	if (kind === "proposal") return t("tool.kind.proposal");
	return t("tool.kind.sequence");
}
function fmtPct(rate, hasDenominator) {
	if (!hasDenominator || rate === void 0 || !Number.isFinite(rate)) return "—";
	return `${Math.round(rate * 100)}%`;
}
function capabilityDetail(tool, t) {
	const rows = [];
	const row = (key, label, value) => {
		rows.push((0, react.createElement)("div", {
			key,
			className: "sm-kv"
		}, (0, react.createElement)("span", {
			key: "k",
			className: "sm-kv-k"
		}, label), (0, react.createElement)("span", {
			key: "v",
			className: "sm-kv-v"
		}, value)));
	};
	const code = (key, value) => (0, react.createElement)("code", {
		key,
		className: "sm-code"
	}, value);
	row("kind", t("tool.detail.kind"), kindLabel(tool.kind, t));
	if (tool.version !== void 0) row("version", t("tool.detail.version"), `v${tool.version}` + (tool.builtin && tool.builtinVersion !== void 0 ? ` · ${t("tool.detail.builtin", { version: tool.builtinVersion })}` : ""));
	if (tool.createdAt !== void 0 || tool.usage?.lastUsedAt !== void 0) {
		row("created", t("tool.detail.created"), fmtTime(tool.createdAt));
		row("lastUsed", t("tool.detail.lastUsed"), fmtTime(tool.usage?.lastUsedAt));
	}
	if (tool.entry) row("entry", t("tool.detail.entry"), code("code", tool.entry));
	if (tool.entryDraft) row("entryDraft", t("tool.detail.entryDraft"), (0, react.createElement)("span", null, code("code", tool.entryDraft), tool.entryVerified ? null : (0, react.createElement)("span", {
		key: "w",
		className: "sm-warn"
	}, t("tool.detail.unverified"))));
	if (tool.skillPath) row("skill", t("tool.detail.skill"), code("code", tool.skillPath));
	if (tool.kind === "proposal" && tool.expiresAt !== void 0) row("expires", t("tool.detail.expires"), fmtTime(tool.expiresAt));
	if (tool.doc) row("doc", t("tool.detail.doc"), (0, react.createElement)("span", null, code("code", tool.doc), tool.docMissing ? (0, react.createElement)("span", {
		key: "w",
		className: "sm-warn"
	}, t("tool.detail.missing")) : null));
	if (tool.scope) row("scope", t("tool.detail.scope"), (0, react.createElement)("span", null, code("code", tool.scope), tool.scopeMissing ? (0, react.createElement)("span", {
		key: "w",
		className: "sm-warn"
	}, t("tool.detail.missing")) : null));
	if (tool.routeNote) row("route", t("tool.detail.route"), tool.routeNote);
	if (tool.kind === "capability") {
		const how = tool.runnable === false ? t("tool.detail.noRun") : [tool.dryRunArg ? `${t("tool.detail.dryRun")}（${tool.dryRunArg}）` : t("tool.detail.realRun"), tool.writeConfirm ? t("tool.detail.confirm") : null].filter(Boolean).join(" · ");
		row("run", t("tool.detail.run"), how);
	}
	const usage = tool.usage;
	const runCount = tool.runCount ?? tool.useCount ?? 0;
	const loadCount = tool.loadCount ?? 0;
	const stats = [
		`${t("tool.runCount")} ${runCount}`,
		`${t("tool.loadCount")} ${loadCount}`,
		`${t("tool.conversion")} ${fmtPct(tool.loadsToRuns, loadCount > 0)}`,
		`${t("tool.successRate")} ${fmtPct(tool.successRate, runCount > 0)}`,
		usage ? `${t("tool.detail.success")} ${usage.successCount} / ${t("tool.detail.fail")} ${usage.failCount}` : null,
		usage && usage.consecutiveFailures >= 2 ? `${t("tool.detail.streak")} ${usage.consecutiveFailures}` : null,
		usage?.lastStatus ? `${t("tool.detail.last")} ${usage.lastStatus === "completed" ? t("tool.detail.ok") : t("tool.detail.failed")}${usage.lastDryRun ? `（${t("tool.detail.preview")}）` : ""}` : null
	].filter(Boolean).join(" · ");
	row("stats", t("tool.detail.stats"), stats);
	if (usage?.lastSummary) row("lastSummary", t("tool.detail.lastSummary"), usage.lastSummary);
	if (tool.notes && tool.notes.length > 0) rows.push((0, react.createElement)("div", {
		key: "notes",
		className: "sm-kv"
	}, (0, react.createElement)("span", {
		key: "k",
		className: "sm-kv-k"
	}, t("tool.detail.health")), (0, react.createElement)("ul", {
		key: "v",
		className: "sm-kv-v sm-notes"
	}, tool.notes.map((note, index) => (0, react.createElement)("li", { key: index }, note)))));
	if (tool.steps.length > 0) row("steps", t("tool.steps"), tool.steps.join(" → "));
	if (tool.parameters.length > 0) row("params", t("tool.params"), tool.parameters.join("、"));
	return rows;
}
function Button(props) {
	return (0, react.createElement)("button", {
		type: "button",
		className: ["sm-btn", props.className].filter(Boolean).join(" "),
		"data-variant": props.variant,
		"data-size": props.size,
		disabled: props.disabled,
		title: props.title,
		onClick: props.onClick
	}, props.label);
}
/** Illustration-style empty state. */
function EmptyState(props) {
	return (0, react.createElement)("div", { className: "sm-empty" }, (0, react.createElement)("svg", {
		key: "art",
		className: "sm-empty-art",
		width: 48,
		height: 48,
		viewBox: "0 0 48 48",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.6,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": true,
		focusable: false
	}, (0, react.createElement)("rect", {
		key: "a",
		x: 9,
		y: 13,
		width: 30,
		height: 23,
		rx: 4
	}), (0, react.createElement)("path", {
		key: "b",
		d: "M9 20h30"
	}), (0, react.createElement)("circle", {
		key: "c",
		cx: 15,
		cy: 17,
		r: 1.4,
		fill: "currentColor",
		stroke: "none"
	}), (0, react.createElement)("path", {
		key: "d",
		d: "M16 27h12"
	}), (0, react.createElement)("path", {
		key: "e",
		d: "M16 31h8"
	})), (0, react.createElement)("div", {
		key: "label",
		className: "sm-empty-label"
	}, props.label), props.hint ? (0, react.createElement)("div", {
		key: "hint",
		className: "sm-empty-hint"
	}, props.hint) : null);
}
/** Coarse relative time for branch cards, localized (no date lib). */
function branchAgo(at, t) {
	if (!Number.isFinite(at) || at <= 0) return "—";
	const delta = Math.max(0, Date.now() - at);
	if (delta < 6e4) return t("branches.ago.just");
	if (delta < 36e5) return t("branches.ago.min", { count: Math.floor(delta / 6e4) });
	if (delta < 864e5) return t("branches.ago.hour", { count: Math.floor(delta / 36e5) });
	return t("branches.ago.day", { count: Math.floor(delta / 864e5) });
}
/** Local YYYY-MM-DD HH:mm for lifecycle timestamps. */
function fmtTime(at) {
	if (at === void 0 || !Number.isFinite(at) || at <= 0) return "—";
	const date = new Date(at);
	const pad = (value) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** Hub's linked branches card, reused by the Hub tab and in-panel chat view. */
function BranchList(props) {
	const rows = Array.isArray(props.rows) ? props.rows : [];
	const { t, onOpen } = props;
	const stop = (event) => event.stopPropagation();
	return (0, react.createElement)("div", {
		key: "branches",
		className: "sm-card"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-card-head"
	}, (0, react.createElement)("div", {
		key: "left",
		className: "sm-row"
	}, (0, react.createElement)("h3", { key: "title" }, t("branches.title")), (0, react.createElement)("span", {
		key: "count",
		className: "sm-badge",
		"data-tone": rows.length > 0 ? "accent" : void 0
	}, String(rows.length)))), rows.length === 0 ? (0, react.createElement)(EmptyState, {
		key: "empty",
		label: t("branches.empty"),
		hint: props.compact ? void 0 : t("branches.empty.hint")
	}) : (0, react.createElement)("div", {
		key: "list",
		className: "sm-list"
	}, rows.map((row) => (0, react.createElement)("div", {
		key: row.branchSessionId,
		className: "sm-item",
		title: `${row.title} · ${row.branchSessionId}`,
		...clickableRowProps(() => onOpen(row.branchSessionId))
	}, (0, react.createElement)("div", {
		key: "row",
		className: "sm-row"
	}, (0, react.createElement)("span", {
		key: "title",
		className: "sm-title"
	}, row.title), (0, react.createElement)("span", {
		key: "state",
		className: "sm-badge",
		"data-state": row.status
	}, t(branchStatusKey(row.status))), row.sealed ? (0, react.createElement)("span", {
		key: "sealed",
		className: "sm-badge",
		"data-tone": "warn",
		title: t("branch.sealed.tip")
	}, t("branch.sealed")) : null, row.shared ? (0, react.createElement)("span", {
		key: "shared",
		className: "sm-badge",
		"data-tone": "accent",
		title: row.hubs.join(", ")
	}, t("branches.shared", { count: row.hubs.length - 1 })) : null, row.groupId ? (0, react.createElement)("span", {
		key: "grp",
		className: "sm-badge",
		"data-tone": "accent"
	}, t("branches.group")) : null), (0, react.createElement)("div", {
		key: "meta",
		className: "sm-row-between"
	}, (0, react.createElement)("span", {
		key: "info",
		className: "sm-sub"
	}, `${row.topicSetTitle ? t("branches.set", { title: row.topicSetTitle }) : t("branches.noSet")} · ${branchAgo(row.lastActivityAt, t)} · ${t("branches.dispatches", { count: row.dispatches })}`), (0, react.createElement)("span", {
		key: "id",
		className: "sm-id-mono"
	}, row.branchSessionId.slice(-12))), row.tags && row.tags.length > 0 ? tagChips(row.tags) : null, props.onRename || props.onReset || row.status === "failed" && props.onIgnoreRequest ? (0, react.createElement)("div", {
		key: "title-actions",
		className: "sm-actions"
	}, row.status === "failed" && props.onIgnoreRequest ? props.ignoreConfirmId === row.branchSessionId && props.onIgnoreFailure ? (0, react.createElement)("span", {
		key: "ignore-confirm",
		className: "sm-ignore-confirm",
		onClick: stop
	}, (0, react.createElement)("span", {
		key: "text",
		className: "sm-desc"
	}, t("branch.failure.ignore.confirm")), (0, react.createElement)("span", {
		key: "acts",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "yes",
		size: "sm",
		variant: "danger",
		label: t("branch.failure.ignore.confirmAction"),
		disabled: props.busy,
		onClick: () => props.onIgnoreFailure?.(row)
	}), (0, react.createElement)(Button, {
		key: "no",
		size: "sm",
		label: t("memory.cancel"),
		onClick: () => props.onIgnoreCancel?.()
	}))) : (0, react.createElement)("span", {
		key: "ignore",
		onClick: stop
	}, (0, react.createElement)(Button, {
		key: "b",
		size: "sm",
		label: t("branch.failure.ignore"),
		title: t("branch.failure.ignoreTip"),
		disabled: props.busy,
		onClick: () => props.onIgnoreRequest?.(row)
	})) : null, props.onRename ? (0, react.createElement)("span", {
		key: "rename",
		onClick: stop
	}, (0, react.createElement)(Button, {
		key: "b",
		size: "sm",
		label: t("title.rename"),
		onClick: () => props.onRename?.(row)
	})) : null, row.titleState === "user-locked" && props.onReset ? (0, react.createElement)("span", {
		key: "reset",
		onClick: stop
	}, (0, react.createElement)(Button, {
		key: "b",
		size: "sm",
		label: t("title.reset"),
		onClick: () => props.onReset?.(row)
	})) : null) : null))));
}
/** Tag chips: the record's index fields, rendered beside the title. */
function tagChips(tags, needle = "") {
	const list = (tags ?? []).filter(Boolean);
	if (list.length === 0) return null;
	const lowered = needle.trim().toLowerCase();
	return (0, react.createElement)("div", { className: "sm-tags" }, list.map((tag) => (0, react.createElement)("span", {
		key: tag,
		className: "sm-tag",
		"data-hit": String(lowered.length > 0 && tag.toLowerCase().includes(lowered)),
		title: tag
	}, tag)));
}
/** Split a tag input ("a，b c" / "a,b") into the array the host expects. */
function splitTags(raw) {
	return String(raw ?? "").split(/[,，、;；\s]+/).map((tag) => tag.trim()).filter(Boolean);
}
/** Client-side title fallback for records written before titles existed. */
function deriveTitleClient(body) {
	const clean = String(body ?? "").replace(/\s+/g, " ").trim();
	if (!clean) return "";
	const clause = clean.split(/[。！？；;.!?]/)[0]?.trim() || clean;
	return clause.length <= 48 ? clause : `${clause.slice(0, 47)}…`;
}
/** UTF-8 byte length for R59 80-byte session title budget. */
function titleBytes(value) {
	try {
		return typeof TextEncoder !== "undefined" ? new TextEncoder().encode(value).length : value.length * 3;
	} catch {
		return value.length * 3;
	}
}
// src/client/panel/mutation-lock.ts
/**
* Run `task` only if `lockRef.current` is currently `false`.
* Acquires the lock synchronously before the first `await`, and releases it in
* `finally`. Returns `true` if `task` executed, `false` if dropped as re-entrant.
*/
async function runSingleFlight(lockRef, task) {
	if (lockRef.current) return false;
	lockRef.current = true;
	try {
		await task();
		return true;
	} finally {
		lockRef.current = false;
	}
}
/**
* Shared synchronous single-flight handlers for right-sidebar quick actions
* (`quickResume` and `ignoreFailure`). Both handlers share the SAME `lockRef`,
* so rapid double clicks or simultaneous clicks across both actions execute at
* most one RPC at a time and always release the lock in `finally`.
*/
function createQuickBranchActions(deps) {
	const quickResume = (branchId) => {
		if (!deps.cwd) {
			deps.onNotice({
				text: deps.t("rightSidebar.empty.noWorkspace"),
				tone: "error"
			});
			return Promise.resolve(false);
		}
		return runSingleFlight(deps.lockRef, async () => {
			deps.onBusyChange(branchId);
			deps.onNotice(void 0);
			try {
				const res = await deps.api.resumeBranch(deps.cwd, branchId, { retrySameModel: true });
				if (res.status === "ok") {
					deps.onNotice({
						text: res.message || deps.t("rightSidebar.preview.resumed"),
						tone: "ok"
					});
					deps.onRefresh();
				} else deps.onNotice({
					text: res.message || deps.t("error.generic"),
					tone: "error"
				});
			} catch (err) {
				deps.onNotice({
					text: err instanceof Error ? err.message : String(err),
					tone: "error"
				});
			} finally {
				deps.onBusyChange("");
			}
		});
	};
	const ignoreFailure = (branchId) => {
		if (!deps.cwd) {
			deps.onNotice({
				text: deps.t("rightSidebar.empty.noWorkspace"),
				tone: "error"
			});
			return Promise.resolve(false);
		}
		return runSingleFlight(deps.lockRef, async () => {
			deps.onBusyChange(branchId);
			deps.onNotice(void 0);
			try {
				const res = await deps.api.ignoreBranchFailure(deps.cwd, branchId);
				if (res.status === "ok") {
					deps.onClearIgnoreConfirm();
					deps.onNotice({
						text: res.message || deps.t("rightSidebar.preview.ignored"),
						tone: "ok"
					});
					deps.onRefresh();
				} else deps.onNotice({
					text: res.message || deps.t("error.generic"),
					tone: "error"
				});
			} catch (err) {
				deps.onNotice({
					text: err instanceof Error ? err.message : String(err),
					tone: "error"
				});
			} finally {
				deps.onBusyChange("");
			}
		});
	};
	return {
		quickResume,
		ignoreFailure
	};
}
/**
* Guarded branch-detail loader shared with the right sidebar.
*
* When `cwd` is unavailable (e.g. multiple workspaces open and the current
* session's owner cannot be determined), immediately resets `loading` to
* `false` and surfaces a clear "unable to determine workspace" notice instead
* of leaving the panel stuck on "loading…".
*/
async function loadBranchDetailGuarded(deps) {
	if (!deps.branchId) return false;
	if (!deps.cwd) {
		deps.onDetail(void 0);
		deps.onLoading(false);
		if (!deps.silent) deps.onNotice({
			text: deps.t("rightSidebar.empty.noWorkspace"),
			tone: "error"
		});
		return false;
	}
	const seq = ++deps.seqRef.current;
	if (!deps.silent) deps.onLoading(true);
	try {
		const next = await deps.fetchDetail(deps.cwd, deps.branchId);
		if (deps.selectedRef.current !== deps.branchId || deps.seqRef.current !== seq) return false;
		deps.onDetail(next);
		if (deps.needsCatalog?.(next)) deps.onNeedsCatalog?.();
		return true;
	} catch (err) {
		if (deps.selectedRef.current !== deps.branchId || deps.seqRef.current !== seq) return false;
		if (!deps.silent) deps.onNotice({
			text: err instanceof Error ? err.message : String(err),
			tone: "error"
		});
		return false;
	} finally {
		if (deps.selectedRef.current === deps.branchId && deps.seqRef.current === seq) deps.onLoading(false);
	}
}
// src/client/panel/hub-tab.ts
/**
* Hub tab view renderer: session composer card, launch receipt, hub branches, and current session card.
* @module supermemory/client/panel/hub-tab
*/
function renderHubTab(p) {
	const { t } = p;
	const composerView = (0, react.createElement)("div", {
		key: "composer",
		className: "sm-card sm-dispatch"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-card-head"
	}, (0, react.createElement)("h3", { key: "title" }, t("composer.title")), (0, react.createElement)("span", {
		key: "desc",
		className: "sm-muted"
	}, t("composer.desc"))), (0, react.createElement)("textarea", {
		key: "input",
		className: "sm-textarea",
		rows: 3,
		value: p.composerText,
		placeholder: t("composer.placeholder"),
		onChange: (event) => p.setComposerText(event.target.value),
		onKeyDown: (event) => {
			if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				p.onStartLaunch("chat");
			}
		}
	}), (0, react.createElement)("div", {
		key: "opts",
		className: "sm-composer-opts"
	}, (0, react.createElement)("label", {
		key: "ws",
		className: "sm-opt"
	}, (0, react.createElement)("span", {
		key: "label",
		className: "sm-opt-label"
	}, t("launch.workspace")), (0, react.createElement)("select", {
		key: "select",
		className: "sm-opt-select",
		value: p.launchWorkspaceKey,
		onChange: (event) => p.changeWorkspace(event.target.value)
	}, p.workspaces.length === 0 ? (0, react.createElement)("option", {
		key: "current",
		value: p.launchWorkspaceKey
	}, p.launchCwd || "—") : [...p.launchCwd && !p.workspaces.some((workspace) => workspaceIdentityOf(workspace) === p.launchWorkspaceKey || workspace.path === p.launchCwd) ? [(0, react.createElement)("option", {
		key: "current",
		value: p.launchWorkspaceKey
	}, p.launchCwd)] : [], ...p.workspaces.map((workspace) => {
		const key = workspaceIdentityOf(workspace);
		return (0, react.createElement)("option", {
			key,
			value: key,
			title: workspace.path
		}, workspace.title || workspace.path);
	})])), (0, react.createElement)("label", {
		key: "preset",
		className: "sm-opt"
	}, (0, react.createElement)("span", {
		key: "label",
		className: "sm-opt-label"
	}, t("launch.preset")), (0, react.createElement)("select", {
		key: "select",
		className: "sm-opt-select",
		value: p.launchPreset,
		onChange: (event) => p.setLaunchPreset(event.target.value)
	}, (0, react.createElement)("option", {
		key: "default",
		value: ""
	}, t("launch.default")), p.presets.map((preset) => (0, react.createElement)("option", {
		key: preset.id,
		value: preset.id,
		title: preset.description || void 0
	}, (preset.name || preset.id) + (preset.isDefault ? `（${t("launch.defaultMark")}）` : ""))))), (0, react.createElement)("label", {
		key: "model",
		className: "sm-opt"
	}, (0, react.createElement)("span", {
		key: "label",
		className: "sm-opt-label"
	}, t("launch.model")), (0, react.createElement)("select", {
		key: "select",
		className: "sm-opt-select",
		value: p.launchModel,
		onChange: (event) => p.setLaunchModel(event.target.value)
	}, (0, react.createElement)("option", {
		key: "default",
		value: ""
	}, t("launch.default")), (p.catalog?.models ?? []).map((model) => (0, react.createElement)("option", {
		key: `${model.provider}/${model.id}`,
		value: `${model.provider}/${model.id}`,
		title: model.name || void 0
	}, `${model.provider}/${model.id}`)))), (0, react.createElement)("label", {
		key: "permission",
		className: "sm-opt"
	}, (0, react.createElement)("span", {
		key: "label",
		className: "sm-opt-label"
	}, t("launch.permission")), (0, react.createElement)("select", {
		key: "select",
		className: "sm-opt-select",
		value: p.launchPermission,
		onChange: (event) => p.setLaunchPermission(event.target.value)
	}, (0, react.createElement)("option", {
		key: "default",
		value: "",
		title: (p.permissions?.options ?? []).find((option) => option.value === p.permissions?.defaultPreset)?.description || void 0
	}, p.permissions?.defaultPreset ? `${t("launch.default")}（${p.permissions.defaultPreset}）` : t("launch.default")), (p.permissions?.options ?? []).map((option) => (0, react.createElement)("option", {
		key: option.value,
		value: option.value,
		title: option.description || void 0
	}, option.name || option.value))))), (0, react.createElement)("div", {
		key: "sets",
		className: "sm-composer-sets"
	}, (0, react.createElement)("span", {
		key: "label",
		className: "sm-opt-label"
	}, t("launch.sets")), p.launchSets.length === 0 ? (0, react.createElement)("span", {
		key: "empty",
		className: "sm-muted"
	}, t("composer.setsEmpty")) : p.launchSets.map((topicSet) => (0, react.createElement)("button", {
		key: topicSet.id,
		type: "button",
		className: "sm-chip",
		"data-active": String(p.launchSelected.includes(topicSet.id)),
		onClick: () => p.toggleLaunchSet(topicSet.id)
	}, topicSet.title)), (0, react.createElement)("button", {
		key: "new",
		type: "button",
		className: "sm-chip",
		"data-dashed": "true",
		onClick: p.toggleShowNewSet
	}, t("composer.newSet"))), p.showNewSet ? (0, react.createElement)("div", {
		key: "newset",
		className: "sm-form",
		style: {
			marginTop: 8,
			marginBottom: 0
		}
	}, (0, react.createElement)("input", {
		key: "input",
		className: "sm-input",
		value: p.launchNewTitle,
		placeholder: t("newSession.create"),
		onChange: (event) => p.setLaunchNewTitle(event.target.value)
	}), (0, react.createElement)(Button, {
		key: "add",
		label: t("topic.create"),
		disabled: !p.launchNewTitle.trim() || !p.launchCwd,
		onClick: p.onLaunchCreateSet
	})) : null, p.createdSet ? (0, react.createElement)("div", {
		key: "createdSet",
		className: "sm-set-created"
	}, (0, react.createElement)("span", {
		key: "badge",
		className: "sm-badge"
	}, t("sets.created")), (0, react.createElement)("span", { key: "title" }, p.createdSet.title), p.createdSet.tags.length > 0 ? tagChips(p.createdSet.tags) : null) : null, (0, react.createElement)("div", {
		key: "actions",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "send",
		variant: "primary",
		label: t("composer.start"),
		disabled: p.launching || !p.composerText.trim() || !p.launchCwd,
		onClick: () => p.onStartLaunch("chat")
	}), (0, react.createElement)(Button, {
		key: "createOnly",
		label: t("composer.createOnly"),
		title: t("composer.createOnly.hint"),
		disabled: p.launching || !p.launchCwd,
		onClick: () => p.onStartLaunch("bare")
	}), (0, react.createElement)("span", {
		key: "hint",
		className: "sm-muted"
	}, t("composer.hint"))));
	const receiptView = p.receipt ? (0, react.createElement)("div", {
		key: "receipt",
		className: "sm-receipt"
	}, (0, react.createElement)("div", {
		key: "row",
		className: "sm-row"
	}, (0, react.createElement)("span", {
		key: "mark",
		className: "sm-badge",
		"data-tone": "accent"
	}, p.receipt.kind === "sets" ? t("composer.receipt.sets") : t("composer.receipt.hub")), (0, react.createElement)("span", {
		key: "text",
		className: "sm-title"
	}, p.receipt.message)), (0, react.createElement)("div", {
		key: "meta",
		className: "sm-id-mono"
	}, p.receipt.id), (0, react.createElement)("div", {
		key: "actions",
		className: "sm-actions"
	}, p.receipt.id ? (0, react.createElement)(Button, {
		key: "open",
		size: "sm",
		variant: "primary",
		label: t("composer.open"),
		onClick: () => p.onOpenSession(p.receipt.id)
	}) : null, (0, react.createElement)(Button, {
		key: "dismiss",
		size: "sm",
		label: t("composer.dismiss"),
		onClick: p.onDismissReceipt
	}))) : null;
	const activeHubId = p.currentHubRow?.sessionId || p.sessionId;
	return [
		receiptView,
		(0, react.createElement)("div", {
			key: "current",
			className: "sm-card sm-form-col"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-card-head",
			style: { marginBottom: 0 }
		}, (0, react.createElement)("div", {
			key: "left",
			className: "sm-row"
		}, (0, react.createElement)("h3", { key: "title" }, p.isSelectedFromRail ? t("hub.selected") : t("hub.current")), activeHubId ? p.currentHubRow?.live ? (0, react.createElement)("span", {
			key: "live",
			className: "sm-badge",
			"data-tone": "success"
		}, t("side.running")) : (0, react.createElement)("span", {
			key: "off",
			className: "sm-badge"
		}, t("hub.offline")) : null, p.currentHubRow?.topicSetTitle ? (0, react.createElement)("span", {
			key: "set",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("branches.set", { title: p.currentHubRow.topicSetTitle })) : null), (0, react.createElement)(Button, {
			key: "refresh",
			size: "sm",
			label: t("hub.refresh"),
			onClick: p.onRefreshHub
		})), p.currentHubRow ? (0, react.createElement)("div", {
			key: "title-row",
			className: "sm-title"
		}, p.currentHubRow.title) : !activeHubId ? (0, react.createElement)("div", {
			key: "none",
			className: "sm-muted"
		}, t("hub.current.none")) : null, activeHubId ? (0, react.createElement)("div", {
			key: "sid",
			className: "sm-id-mono"
		}, activeHubId) : null, activeHubId ? (0, react.createElement)("div", {
			key: "title-actions",
			className: "sm-actions"
		}, (0, react.createElement)(Button, {
			key: "browse",
			size: "sm",
			variant: "primary",
			label: t("hub.browseFull"),
			onClick: () => p.onBrowseHubChat(activeHubId)
		}), (0, react.createElement)(Button, {
			key: "open",
			size: "sm",
			label: t("chat.open"),
			onClick: () => p.onOpenSession(activeHubId)
		}), p.currentHubRow ? (0, react.createElement)(Button, {
			key: "rename",
			size: "sm",
			label: t("title.rename"),
			onClick: () => p.onOpenTitleEditor(p.currentHubRow.sessionId, p.currentHubRow.title, "hub")
		}) : null, p.currentHubRow?.titleState === "user-locked" ? (0, react.createElement)(Button, {
			key: "reset",
			size: "sm",
			label: t("title.reset"),
			onClick: () => p.onResetTitle(p.currentHubRow.sessionId)
		}) : null, p.currentHubRow?.titleRepairable ? (0, react.createElement)(Button, {
			key: "repair",
			size: "sm",
			label: t("title.repair"),
			onClick: () => p.onRepairTitle(p.currentHubRow.sessionId)
		}) : null) : null),
		BranchList({
			rows: p.hubBranches,
			t,
			onOpen: p.onOpenBranch,
			busy: p.busy,
			ignoreConfirmId: p.ignoreConfirmId,
			onRename: (row) => p.onOpenTitleEditor(row.branchSessionId, row.title, "branch"),
			onReset: (row) => p.onResetTitle(row.branchSessionId),
			onIgnoreRequest: (row) => p.onIgnoreRequest(row.branchSessionId),
			onIgnoreCancel: p.onIgnoreCancel,
			onIgnoreFailure: (row) => p.onIgnoreBranchFailure(row.branchSessionId)
		}),
		composerView
	];
}
// src/client/panel/sets-tab.ts
/**
* Topic sets tab & topic detail view renderers.
* @module supermemory/client/panel/sets-tab
*/
function memberStatusBadge(t, status) {
	if (status === "working") return (0, react.createElement)("span", {
		key: "s",
		className: "sm-badge",
		"data-tone": "success"
	}, t("topic.status.working"));
	if (status === "live") return (0, react.createElement)("span", {
		key: "s",
		className: "sm-badge",
		"data-tone": "success"
	}, t("topic.status.live"));
	if (status === "failed") return (0, react.createElement)("span", {
		key: "s",
		className: "sm-badge",
		"data-tone": "danger"
	}, t("topic.status.failed"));
	if (status === "offline") return (0, react.createElement)("span", {
		key: "s",
		className: "sm-badge"
	}, t("topic.status.offline"));
	if (status === "unknown") return (0, react.createElement)("span", {
		key: "s",
		className: "sm-badge"
	}, t("topic.status.unknown"));
	return (0, react.createElement)("span", {
		key: "s",
		className: "sm-badge"
	}, t("topic.status.idle"));
}
function topicStatusBadges(t, topicSet) {
	const idle = topicSet.idle ?? 0;
	const failed = topicSet.failed ?? 0;
	const offline = topicSet.offline ?? 0;
	return [
		(0, react.createElement)("span", {
			key: "n",
			className: "sm-badge"
		}, t("sets.sessions", { count: topicSet.sessions })),
		topicSet.live > 0 ? (0, react.createElement)("span", {
			key: "l",
			className: "sm-badge",
			"data-tone": "success"
		}, t("sets.live", { count: topicSet.live })) : null,
		idle > 0 ? (0, react.createElement)("span", {
			key: "i",
			className: "sm-badge"
		}, t("sets.idle", { count: idle })) : null,
		failed > 0 ? (0, react.createElement)("span", {
			key: "f",
			className: "sm-badge",
			"data-tone": "danger"
		}, t("sets.failed", { count: failed })) : null,
		offline > 0 ? (0, react.createElement)("span", {
			key: "o",
			className: "sm-badge"
		}, t("sets.offline", { count: offline })) : null,
		topicSet.model ? (0, react.createElement)("span", {
			key: "m",
			className: "sm-badge"
		}, topicSet.model) : null
	];
}
function renderSetsTab(p) {
	const { t } = p;
	return [
		(0, react.createElement)("div", {
			key: "search",
			className: "sm-toolbar"
		}, (0, react.createElement)("input", {
			key: "input",
			className: "sm-input",
			value: p.setsQuery,
			placeholder: t("sets.search"),
			onChange: (event) => p.setSetsQuery(event.target.value)
		}), p.setsQuery ? (0, react.createElement)(Button, {
			key: "clear",
			label: t("sets.clear"),
			onClick: () => p.setSetsQuery("")
		}) : null, (0, react.createElement)(Button, {
			key: "refresh",
			label: t("hub.refresh"),
			onClick: p.onRefresh
		})),
		(0, react.createElement)("div", {
			key: "stats",
			className: "sm-stats-line"
		}, (0, react.createElement)("span", { key: "count" }, t("sets.stats", {
			shown: p.filteredSets.length,
			total: p.totalSets
		}))),
		(0, react.createElement)("div", {
			key: "list",
			className: "sm-list"
		}, p.filteredSets.length === 0 ? (0, react.createElement)(EmptyState, {
			key: "empty",
			label: t("sets.empty"),
			hint: t("sets.empty.hint")
		}) : p.filteredSets.map((topicSet) => (0, react.createElement)("div", {
			key: topicSet.id,
			className: "sm-item",
			"data-clickable": "true",
			onClick: () => p.onOpenTopic(topicSet.id)
		}, (0, react.createElement)("div", {
			key: "row",
			className: "sm-row"
		}, (0, react.createElement)("span", {
			key: "title",
			className: "sm-title"
		}, topicSet.title), ...topicStatusBadges(t, topicSet)), tagChips(topicSet.tags), (0, react.createElement)("div", {
			key: "summary",
			className: "sm-body-text"
		}, topicSet.summary || t("sets.noBody")), (0, react.createElement)("div", {
			key: "actions",
			className: "sm-actions"
		}, (0, react.createElement)(Button, {
			key: "open",
			size: "sm",
			label: t("sets.open"),
			onClick: (event) => {
				event.stopPropagation();
				p.onOpenTopic(topicSet.id);
			}
		})))))
	];
}
function renderTopicDetail(p) {
	const { t, topicSet } = p;
	if (!topicSet) return (0, react.createElement)(EmptyState, {
		key: "missing",
		label: t("hub.empty"),
		hint: t("hub.empty.hint")
	});
	return [
		(0, react.createElement)(Button, {
			key: "back",
			className: "sm-back",
			label: t("topic.back"),
			onClick: p.onBack
		}),
		(0, react.createElement)("div", {
			key: "card",
			className: "sm-card"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-card-head"
		}, (0, react.createElement)("h3", { key: "title" }, topicSet.title)), tagChips(topicSet.tags), (0, react.createElement)("div", {
			key: "meta",
			className: "sm-row",
			style: { marginTop: 8 }
		}, ...topicStatusBadges(t, topicSet))),
		(0, react.createElement)("div", {
			key: "members",
			className: "sm-card"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-card-head"
		}, (0, react.createElement)("h3", { key: "title" }, t("topic.members")), (0, react.createElement)("span", {
			key: "count",
			className: "sm-badge"
		}, String(topicSet.branches.length))), topicSet.branches.length === 0 ? (0, react.createElement)(EmptyState, { label: t("topic.noMembers") }) : (0, react.createElement)("div", { className: "sm-list" }, topicSet.branches.map((branch) => (0, react.createElement)("div", {
			key: branch.sessionId,
			className: "sm-item",
			...clickableRowProps(() => branch.kind === "fork" ? p.onOpenBranch(branch.sessionId) : p.onSelectHub(branch.sessionId))
		}, (0, react.createElement)("div", { className: "sm-row" }, (0, react.createElement)("span", { className: "sm-title" }, branch.title || branch.sessionId.slice(0, 12)), (0, react.createElement)("span", {
			key: "k",
			className: "sm-badge",
			"data-tone": branch.kind === "fork" ? "accent" : void 0
		}, branch.kind === "fork" ? t("topic.branch") : t("topic.root")), memberStatusBadge(t, branch.status), branch.kind === "fork" && branch.topicSetTitle ? (0, react.createElement)("span", {
			key: "own",
			className: "sm-badge",
			title: t("branches.ownSet")
		}, branch.topicSetTitle) : null, branch.kind === "fork" && (branch.hubs ?? 0) > 1 ? (0, react.createElement)("span", {
			key: "sh",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("branches.shared", { count: (branch.hubs ?? 1) - 1 })) : null, branch.model ? (0, react.createElement)("span", {
			key: "m",
			className: "sm-badge"
		}, branch.model) : null), (0, react.createElement)("div", { className: "sm-id-mono" }, branch.sessionId), branch.task ? (0, react.createElement)("div", {
			key: "task",
			className: "sm-sub"
		}, t("topic.taskValue", { value: branch.task })) : null, branch.tags && branch.tags.length > 0 ? tagChips(branch.tags) : null)))),
		(0, react.createElement)("div", {
			key: "reply",
			className: "sm-card"
		}, (0, react.createElement)("h3", null, t("topic.reply")), (0, react.createElement)("textarea", {
			key: "input",
			className: "sm-textarea",
			value: p.reply,
			placeholder: t("topic.reply.placeholder"),
			onChange: (event) => p.setReply(event.target.value)
		}), (0, react.createElement)("div", { className: "sm-actions" }, (0, react.createElement)(Button, {
			key: "send",
			variant: "primary",
			label: t("topic.reply.send"),
			disabled: !p.reply.trim(),
			onClick: () => p.onSendFollowup(topicSet.id, p.reply.trim())
		}))),
		(0, react.createElement)("div", {
			key: "summary",
			className: "sm-card"
		}, (0, react.createElement)("h3", null, t("topic.summary")), (0, react.createElement)("div", { className: "sm-form-label" }, t("memory.tags")), (0, react.createElement)("input", {
			key: "tags",
			className: "sm-input",
			value: (p.summaryTagsDraft ?? topicSet.tags).join("，"),
			placeholder: t("memory.tags.placeholder"),
			onChange: (event) => p.setSummaryTagsDraft(String(event.target.value).split(/[,，、;；\s]+/).map((tag) => tag.trim()).filter(Boolean))
		}), (0, react.createElement)("div", {
			key: "bodyLabel",
			className: "sm-form-label",
			style: { marginTop: 6 }
		}, t("memory.body")), (0, react.createElement)("textarea", {
			key: "input",
			className: "sm-textarea",
			value: p.summaryDraft ?? topicSet.summary,
			onChange: (event) => p.setSummaryDraft(event.target.value)
		}), (0, react.createElement)("div", { className: "sm-actions" }, (0, react.createElement)(Button, {
			key: "save",
			label: t("topic.summary.save"),
			onClick: () => p.onSaveSummary(topicSet.id, (p.summaryDraft ?? topicSet.summary).slice(0, 500), p.summaryTagsDraft ?? topicSet.tags)
		})))
	];
}
// src/failure-suggestions.ts
/**
* A deterministic model/quota/auth/route failure (or an already-classified
* non-retryable one) cannot be resumed on the original model: the recovery UI
* must make a model choice mandatory instead of offering "keep current".
*/
function mustSwitchModelOf(failure) {
	if (!failure) return false;
	if (failure.needsModelChange) return true;
	return Boolean(failure.category) && failure.retryable === false;
}
/**
* Machine keys (`branch.failure.suggestion.*`) for the failure recovery card.
* Derived solely from structured fields so host and client never diverge.
*/
function failureSuggestionKeys(failure, hasBlockingQuestion) {
	const keys = [];
	if (!failure.canResume) keys.push("noResume");
	else if (mustSwitchModelOf(failure)) keys.push("modelChange");
	else if (failure.cutOff || failure.status === "interrupted") keys.push("interrupted");
	else if (failure.retryable) keys.push("retryable");
	else keys.push("generic");
	if (hasBlockingQuestion) keys.push("blocking");
	keys.push("ignore");
	return keys;
}
// src/client/panel/failure-view.ts
/**
* Translate `key` and fall back to host-provided copy when the dictionary has
* no entry for it. The shell returns the raw key for a missing entry; a real
* translation is never empty, so both cases safely fall back.
*/
function localizedOr(t, key, fallback, params) {
	let text = "";
	try {
		text = t(key, params);
	} catch {
		text = "";
	}
	if (text && text !== key) return text;
	return fallback ?? "";
}
/** Localized stage badge. Unknown/custom stages keep the host's own label. */
function failureStageText(failure, t) {
	const stage = String(failure.stage ?? "").trim();
	if (!stage) return failure.stageLabel ?? "";
	return localizedOr(t, `branch.failure.stage.${stage}`, failure.stageLabel);
}
/** Localized category badge. Unknown/custom categories keep the host's label. */
function failureCategoryText(failure, t) {
	const category = String(failure.category ?? "").trim();
	if (!category) return failure.categoryLabel ?? "";
	return localizedOr(t, `branch.failure.category.${category}`, failure.categoryLabel);
}
/**
* Localized reason for host-synthesized failures. A provider `message` (no
* `reasonKey`) and any unknown key keep the host's original `reason` text, so
* real diagnostics are never hidden or replaced by a guessed translation.
*/
function failureReasonText(failure, t) {
	const key = String(failure.reasonKey ?? "").trim();
	if (!key) return failure.reason;
	return localizedOr(t, `branch.failure.reason.${key}`, failure.reason, failure.reasonParams);
}
// src/client/panel/branch-detail.ts
/**
* Branch session detail renderer: header metadata, tags, session summary,
* failure cause & recovery controls, open questions, recent dispatches,
* and the "浏览完整内容" button into the full conversation view.
*
* R63: the failure card is fully client-localized. The host only ships
* structured facts (status / cutOff / retryable / needsModelChange / canResume),
* so an English UI never renders the host's Chinese prose.
* @module supermemory/client/panel/branch-detail
*/
function renderBranchDetail(p) {
	const { t, detail } = p;
	if (!detail) {
		const loading = p.loading !== false;
		return (0, react.createElement)("div", {
			key: "bd-missing",
			className: "sm-list"
		}, (0, react.createElement)("div", {
			key: "crumb",
			className: "sm-crumb"
		}, (0, react.createElement)(Button, {
			key: "back",
			size: "sm",
			label: t("branch.back"),
			onClick: p.onBack
		}), (0, react.createElement)(Button, {
			key: "refresh",
			size: "sm",
			label: t("hub.refresh"),
			disabled: p.busy || loading,
			onClick: p.onRefresh
		})), loading ? (0, react.createElement)("div", {
			key: "loading",
			className: "sm-muted"
		}, t("branch.loading")) : (0, react.createElement)(EmptyState, {
			key: "empty",
			label: t("branch.notFound"),
			hint: t("branch.notFound.hint")
		}));
	}
	const failure = detail.failure;
	const modelChoices = p.catalog?.models ?? [];
	const mustSwitchModel = mustSwitchModelOf(failure);
	const resumeDisabled = Boolean(p.busy) || mustSwitchModel && !p.resumeModel;
	const hasBlockingQuestion = detail.openQuestions.some((question) => question.blocking);
	const suggestionKeys = failure ? failureSuggestionKeys(failure, hasBlockingQuestion) : [];
	const stageText = failure ? failureStageText(failure, t) : "";
	const categoryText = failure ? failureCategoryText(failure, t) : "";
	const reasonText = failure ? failureReasonText(failure, t) : "";
	return (0, react.createElement)("div", {
		key: "bd",
		className: "sm-list"
	}, (0, react.createElement)("div", {
		key: "crumb",
		className: "sm-crumb"
	}, (0, react.createElement)(Button, {
		key: "back",
		size: "sm",
		label: t("branch.back"),
		onClick: p.onBack
	}), (0, react.createElement)("span", {
		key: "path",
		className: "sm-muted"
	}, `${t("tab.branches")} / ${detail.title}`), (0, react.createElement)("span", {
		key: "grow",
		style: { flex: 1 }
	}), (0, react.createElement)(Button, {
		key: "refresh",
		size: "sm",
		label: t("hub.refresh"),
		disabled: p.busy,
		onClick: p.onRefresh
	})), (0, react.createElement)("div", {
		key: "head-card",
		className: "sm-card sm-form-col"
	}, (0, react.createElement)("div", {
		key: "top",
		className: "sm-row-between"
	}, (0, react.createElement)("div", {
		key: "title-row",
		className: "sm-row"
	}, (0, react.createElement)("h3", {
		key: "title",
		style: { fontSize: 15 }
	}, detail.title), (0, react.createElement)("span", {
		key: "state",
		className: "sm-badge",
		"data-state": detail.status
	}, t(branchStatusKey(detail.status))), (0, react.createElement)("span", {
		key: "online",
		className: "sm-badge",
		"data-tone": detail.online ? "success" : void 0
	}, detail.online ? t("branch.online") : t("branch.offline")), detail.sealed ? (0, react.createElement)("span", {
		key: "sealed",
		className: "sm-badge",
		"data-tone": "warn",
		title: t("branch.sealed.tip")
	}, t("branch.sealed")) : null, detail.topicSetTitle ? (0, react.createElement)("span", {
		key: "set",
		className: "sm-badge",
		"data-tone": "accent",
		style: detail.topicSetId && p.onOpenTopic ? { cursor: "pointer" } : void 0,
		onClick: detail.topicSetId && p.onOpenTopic ? () => p.onOpenTopic?.(detail.topicSetId) : void 0
	}, t("branches.set", { title: detail.topicSetTitle })) : null, detail.shared ? (0, react.createElement)("span", {
		key: "shared",
		className: "sm-badge",
		"data-tone": "accent",
		title: detail.hubs.join(", ")
	}, t("branches.shared", { count: detail.hubs.length - 1 })) : null, detail.groupId ? (0, react.createElement)("span", {
		key: "grp",
		className: "sm-badge",
		"data-tone": "accent"
	}, t("branches.group")) : null)), detail.tags.length > 0 ? tagChips(detail.tags) : null, detail.sealed ? (0, react.createElement)("div", {
		key: "sealed-note",
		className: "sm-desc"
	}, t("branch.sealed.tip")) : null, (0, react.createElement)("div", {
		key: "sid",
		className: "sm-id-mono"
	}, detail.branchSessionId), (0, react.createElement)("div", {
		key: "meta",
		className: "sm-meta-grid"
	}, detail.purpose ? (0, react.createElement)("div", {
		key: "purpose",
		className: "sm-meta-cell"
	}, (0, react.createElement)("span", { className: "sm-meta-k" }, t("branch.meta.purpose")), (0, react.createElement)("span", {
		className: "sm-meta-v",
		title: detail.purpose
	}, detail.purpose)) : null, (0, react.createElement)("div", {
		key: "model",
		className: "sm-meta-cell"
	}, (0, react.createElement)("span", { className: "sm-meta-k" }, t("branch.meta.model")), (0, react.createElement)("span", {
		className: "sm-meta-v",
		title: detail.model || "—"
	}, detail.model || "—")), detail.capability ? (0, react.createElement)("div", {
		key: "cap",
		className: "sm-meta-cell"
	}, (0, react.createElement)("span", { className: "sm-meta-k" }, t("branch.meta.capability")), (0, react.createElement)("span", { className: "sm-meta-v" }, detail.capability)) : null, (0, react.createElement)("div", {
		key: "dispatches",
		className: "sm-meta-cell"
	}, (0, react.createElement)("span", { className: "sm-meta-k" }, t("branch.dispatches.title")), (0, react.createElement)("span", { className: "sm-meta-v" }, t("branches.dispatches", { count: detail.dispatches }))), (0, react.createElement)("div", {
		key: "last",
		className: "sm-meta-cell"
	}, (0, react.createElement)("span", { className: "sm-meta-k" }, t("branch.meta.lastActive")), (0, react.createElement)("span", {
		className: "sm-meta-v",
		title: fmtTime(detail.lastActivityAt)
	}, `${branchAgo(detail.lastActivityAt, t)} · ${fmtTime(detail.lastActivityAt)}`))), (0, react.createElement)("div", {
		key: "actions",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "browse",
		variant: "primary",
		label: t("branch.browseFull"),
		onClick: () => p.onBrowseFull(detail.branchSessionId)
	}), (0, react.createElement)(Button, {
		key: "dsh",
		label: t("branch.openDsh"),
		onClick: () => p.onOpenDsh(detail.branchSessionId)
	}), p.onRename ? (0, react.createElement)(Button, {
		key: "rename",
		size: "sm",
		label: t("title.rename"),
		onClick: () => p.onRename?.(detail.branchSessionId, detail.title)
	}) : null, detail.titleState === "user-locked" && p.onResetTitle ? (0, react.createElement)(Button, {
		key: "reset",
		size: "sm",
		label: t("title.reset"),
		onClick: () => p.onResetTitle?.(detail.branchSessionId)
	}) : null)), failure ? (0, react.createElement)("div", {
		key: "failure",
		className: "sm-failure-card"
	}, (0, react.createElement)("div", {
		key: "fhead",
		className: "sm-row-between"
	}, (0, react.createElement)("div", {
		key: "left",
		className: "sm-row"
	}, (0, react.createElement)("h3", { key: "title" }, t("branch.failure.title")), stageText ? (0, react.createElement)("span", {
		key: "stage",
		className: "sm-badge",
		"data-tone": "danger"
	}, t("branch.failure.stageValue", { value: stageText })) : null, categoryText ? (0, react.createElement)("span", {
		key: "cat",
		className: "sm-badge",
		"data-tone": "warn"
	}, t("branch.failure.categoryValue", { value: categoryText })) : null, failure.turnEndReason ? (0, react.createElement)("code", {
		key: "turn",
		className: "sm-code",
		title: failure.turnEndReason
	}, failure.turnEndReason) : null), (0, react.createElement)("span", {
		key: "at",
		className: "sm-sub"
	}, fmtTime(failure.occurredAt))), failure.code ? (0, react.createElement)("div", {
		key: "fcode",
		className: "sm-kv"
	}, (0, react.createElement)("span", {
		key: "k",
		className: "sm-kv-k"
	}, t("branch.failure.code")), (0, react.createElement)("code", {
		key: "v",
		className: "sm-code"
	}, failure.code)) : null, (0, react.createElement)("div", {
		key: "reason-wrap",
		className: "sm-form-col"
	}, (0, react.createElement)("div", {
		key: "label",
		className: "sm-form-label"
	}, t("branch.failure.reason")), (0, react.createElement)("div", {
		key: "reason",
		className: "sm-failure-reason"
	}, reasonText)), failure.model ? (0, react.createElement)("div", {
		key: "fmodel",
		className: "sm-kv"
	}, (0, react.createElement)("span", {
		key: "k",
		className: "sm-kv-k"
	}, t("branch.failure.model")), (0, react.createElement)("span", {
		key: "v",
		className: "sm-kv-v"
	}, (0, react.createElement)("code", { className: "sm-code" }, failure.provider ? `${failure.provider}/${failure.model}` : failure.model))) : null, failure.partial ? (0, react.createElement)("div", {
		key: "partial",
		className: "sm-subcard"
	}, (0, react.createElement)("div", {
		key: "label",
		className: "sm-form-label"
	}, t("branch.failure.partial")), (0, react.createElement)("div", {
		key: "body",
		className: "sm-body-text",
		"data-open": "true"
	}, failure.partial)) : null, suggestionKeys.length > 0 ? (0, react.createElement)("div", {
		key: "sug",
		className: "sm-subcard"
	}, (0, react.createElement)("div", {
		key: "label",
		className: "sm-form-label"
	}, t("branch.failure.suggestions")), (0, react.createElement)("ol", {
		key: "list",
		className: "sm-bullet-list"
	}, suggestionKeys.map((key) => (0, react.createElement)("li", { key }, t(`branch.failure.suggestion.${key}`))))) : null, (0, react.createElement)("div", {
		key: "recover",
		className: "sm-form-col"
	}, failure.canResume && modelChoices.length > 0 ? (0, react.createElement)("div", {
		key: "inputs",
		className: "sm-form-row"
	}, (0, react.createElement)("label", {
		key: "mopt",
		className: "sm-opt"
	}, (0, react.createElement)("span", {
		key: "l",
		className: "sm-opt-label"
	}, t("branch.failure.selectModel")), (0, react.createElement)("select", {
		key: "sel",
		className: "sm-opt-select",
		value: p.resumeModel,
		onChange: (event) => p.setResumeModel(event.target.value)
	}, mustSwitchModel ? (0, react.createElement)("option", {
		key: "pick",
		value: "",
		disabled: true
	}, t("branch.failure.selectModel.placeholder")) : (0, react.createElement)("option", {
		key: "keep",
		value: ""
	}, t("branch.failure.keepModel")), modelChoices.map((model) => {
		const id = `${model.provider}/${model.id}`;
		return (0, react.createElement)("option", {
			key: id,
			value: id
		}, id);
	}))), mustSwitchModel ? (0, react.createElement)("span", {
		key: "req",
		className: "sm-desc"
	}, t("branch.failure.selectModel.required")) : null) : failure.canResume ? (0, react.createElement)("div", {
		key: "catalog",
		className: "sm-subcard"
	}, (0, react.createElement)("div", {
		key: "l",
		className: "sm-form-label"
	}, t("branch.failure.selectModel")), (0, react.createElement)("div", {
		key: "text",
		className: "sm-muted"
	}, t("branch.failure.catalogEmpty")), (0, react.createElement)("div", {
		key: "acts",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "retryCatalog",
		size: "sm",
		label: t("branch.failure.catalogRetry"),
		disabled: p.busy,
		onClick: p.onRefreshCatalogs
	}))) : null, (0, react.createElement)("div", {
		key: "ract",
		className: "sm-actions"
	}, failure.canResume ? (0, react.createElement)(Button, {
		key: "resume",
		variant: "primary",
		label: mustSwitchModel || p.resumeModel ? t("branch.failure.resumeWithModel") : t("branch.failure.resume"),
		disabled: resumeDisabled,
		title: mustSwitchModel && !p.resumeModel ? t("branch.failure.selectModel.required") : void 0,
		onClick: () => p.onResumeBranch(detail.branchSessionId)
	}) : null, p.ignoreConfirm ? (0, react.createElement)("div", {
		key: "ignore-confirm",
		className: "sm-ignore-confirm"
	}, (0, react.createElement)("div", {
		key: "text",
		className: "sm-desc"
	}, t("branch.failure.ignore.confirm")), (0, react.createElement)("div", {
		key: "acts",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "ignoreYes",
		size: "sm",
		variant: "danger",
		label: t("branch.failure.ignore.confirmAction"),
		disabled: p.busy,
		onClick: () => p.onIgnoreFailure(detail.branchSessionId)
	}), (0, react.createElement)(Button, {
		key: "ignoreNo",
		size: "sm",
		label: t("memory.cancel"),
		onClick: p.onIgnoreCancel
	}))) : (0, react.createElement)(Button, {
		key: "ignore",
		label: t("branch.failure.ignore"),
		title: t("branch.failure.ignoreTip"),
		disabled: p.busy,
		onClick: p.onIgnoreRequest
	}), (0, react.createElement)(Button, {
		key: "browse",
		size: "sm",
		label: t("branch.browseFull"),
		onClick: () => p.onBrowseFull(detail.branchSessionId)
	}), (0, react.createElement)(Button, {
		key: "dsh",
		size: "sm",
		label: t("branch.openDsh"),
		onClick: () => p.onOpenDsh(detail.branchSessionId)
	})))) : null, detail.openQuestions.length > 0 ? (0, react.createElement)("div", {
		key: "questions",
		className: "sm-card sm-form-col"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-card-head",
		style: { marginBottom: 0 }
	}, (0, react.createElement)("h3", { key: "title" }, t("branch.questions.title")), (0, react.createElement)("span", {
		key: "cnt",
		className: "sm-badge",
		"data-tone": "warn"
	}, String(detail.openQuestions.length))), detail.openQuestions.map((question) => (0, react.createElement)("div", {
		key: question.id,
		className: "sm-subcard"
	}, (0, react.createElement)("div", {
		key: "qhead",
		className: "sm-row-between"
	}, (0, react.createElement)("div", {
		key: "left",
		className: "sm-row"
	}, (0, react.createElement)("span", {
		key: "t",
		className: "sm-title"
	}, question.title || question.id), (0, react.createElement)("span", {
		key: "blocking",
		className: "sm-badge",
		"data-tone": question.blocking ? "danger" : void 0
	}, question.blocking ? t("branch.question.blocking") : t("branch.question.nonBlocking")), question.severity ? (0, react.createElement)("span", {
		key: "sev",
		className: "sm-badge"
	}, t("branch.question.severityValue", { value: question.severity })) : null), (0, react.createElement)("span", {
		key: "at",
		className: "sm-sub"
	}, fmtTime(question.createdAt))), (0, react.createElement)("div", {
		key: "qbody",
		className: "sm-body-text",
		"data-open": "true"
	}, question.question), question.options.length > 0 ? (0, react.createElement)("div", {
		key: "opts",
		className: "sm-form-col"
	}, (0, react.createElement)("div", {
		key: "l",
		className: "sm-form-label"
	}, t("branch.question.options")), (0, react.createElement)("ul", {
		key: "ul",
		className: "sm-bullet-list"
	}, question.options.map((option, index) => (0, react.createElement)("li", { key: index }, option)))) : null, question.progress ? (0, react.createElement)("div", {
		key: "prog",
		className: "sm-sub"
	}, question.progress) : null, question.defaultPlan ? (0, react.createElement)("div", {
		key: "plan",
		className: "sm-subcard"
	}, (0, react.createElement)("div", {
		key: "l",
		className: "sm-form-label"
	}, t("branch.question.defaultPlan")), (0, react.createElement)("div", {
		key: "body",
		className: "sm-body-text",
		"data-open": "true"
	}, question.defaultPlan)) : null))) : null, (0, react.createElement)("div", {
		key: "dispatches",
		className: "sm-card sm-form-col"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-card-head",
		style: { marginBottom: 0 }
	}, (0, react.createElement)("div", {
		key: "left",
		className: "sm-row"
	}, (0, react.createElement)("h3", { key: "title" }, t("branch.dispatches.title")), (0, react.createElement)("span", {
		key: "cnt",
		className: "sm-badge"
	}, String(detail.recentDispatches.length)))), detail.recentDispatches.length === 0 ? (0, react.createElement)("div", {
		key: "empty",
		className: "sm-muted"
	}, t("branch.dispatches.empty")) : (0, react.createElement)("div", {
		key: "list",
		className: "sm-list"
	}, detail.recentDispatches.map((row) => {
		const st = dispatchStatusLabel(row.status, t);
		const open = Boolean(p.expandedDispatches?.has(row.dispatchId));
		const rowTitle = dispatchRowTitle(row);
		return (0, react.createElement)("div", {
			key: row.dispatchId,
			className: "sm-dispatch-row",
			"data-status": row.status,
			"data-open": open ? "true" : void 0
		}, (0, react.createElement)("button", {
			key: "toggle",
			type: "button",
			className: "sm-dispatch-toggle",
			"aria-expanded": open,
			onClick: () => p.onToggleDispatch?.(row.dispatchId)
		}, (0, react.createElement)("span", {
			key: "ch",
			className: "sm-dispatch-chev",
			"data-open": open ? "true" : void 0,
			"aria-hidden": true
		}, "▸"), (0, react.createElement)("span", {
			key: "st",
			className: "sm-badge",
			"data-tone": st.tone
		}, st.label), row.ignored ? (0, react.createElement)("span", {
			key: "ign",
			className: "sm-badge"
		}, t("branch.dispatch.ignored")) : null, (0, react.createElement)("span", {
			key: "title",
			className: "sm-dispatch-title",
			title: rowTitle
		}, rowTitle), (0, react.createElement)("span", {
			key: "at",
			className: "sm-sub sm-dispatch-time"
		}, fmtTime(row.updatedAt || row.createdAt))), open ? (0, react.createElement)("div", {
			key: "body",
			className: "sm-dispatch-body"
		}, (0, react.createElement)("div", {
			key: "meta",
			className: "sm-row"
		}, row.model ? (0, react.createElement)("span", {
			key: "m",
			className: "sm-badge"
		}, row.model) : null, row.capability ? (0, react.createElement)("span", {
			key: "c",
			className: "sm-badge"
		}, row.capability) : null, row.turnEndReason ? (0, react.createElement)("code", {
			key: "r",
			className: "sm-code"
		}, row.turnEndReason) : null, (0, react.createElement)("span", {
			key: "id",
			className: "sm-id-mono"
		}, row.dispatchId)), row.task ? (0, react.createElement)("div", {
			key: "task",
			className: "sm-body-text",
			"data-open": "true"
		}, row.task) : null, row.errorMessage ? (0, react.createElement)("div", {
			key: "err",
			className: "sm-sub sm-error-text"
		}, row.errorMessage) : null) : null);
	}))));
}
// src/client/panel/memories-tab.ts
/**
* Memories 3-level drilldown views (collections → entries → detail/history) & edit modal.
* @module supermemory/client/panel/memories-tab
*/
function layoutSwitcher(t, layout, onChange) {
	return (0, react.createElement)("div", {
		key: "layout",
		className: "sm-seg",
		role: "group"
	}, [
		"card",
		"list",
		"compact"
	].map((mode) => (0, react.createElement)("button", {
		key: mode,
		type: "button",
		className: "sm-seg-btn",
		"data-active": String(layout === mode),
		onClick: () => onChange(mode)
	}, t(`memory.layout.${mode}`))));
}
function renderMemoriesTab(p) {
	const { t, layout } = p;
	const renderCollections = () => {
		if (p.filteredCollections.length === 0) return (0, react.createElement)(EmptyState, {
			key: "empty",
			label: t("memory.collection.empty"),
			hint: t("memory.collection.empty.hint")
		});
		if (layout === "list") return (0, react.createElement)("div", {
			key: "list",
			className: "sm-list"
		}, p.filteredCollections.map((collection) => (0, react.createElement)("div", {
			key: collection.id || "ungrouped",
			className: "sm-item",
			"data-clickable": "true",
			title: t("memory.collection.open"),
			onClick: () => p.onOpenCollection(collection.id)
		}, (0, react.createElement)("div", {
			key: "row",
			className: "sm-row-between"
		}, (0, react.createElement)("div", {
			key: "left",
			className: "sm-row"
		}, (0, react.createElement)("span", {
			key: "title",
			className: "sm-title"
		}, collection.title), (0, react.createElement)("span", {
			key: "count",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("memory.group.count", { count: collection.count }))), (0, react.createElement)("span", {
			key: "meta",
			className: "sm-sub"
		}, `${t("memory.updated")}：${fmtTime(collection.latestUpdatedAt)}`)), tagChips(collection.tags))));
		if (layout === "compact") return (0, react.createElement)("div", {
			key: "compact",
			className: "sm-mem-list"
		}, p.filteredCollections.map((collection) => (0, react.createElement)("div", {
			key: collection.id || "ungrouped",
			className: "sm-mem-row",
			title: t("memory.collection.open"),
			onClick: () => p.onOpenCollection(collection.id)
		}, (0, react.createElement)("div", {
			key: "main",
			className: "sm-mem-row-main"
		}, (0, react.createElement)("div", {
			key: "top",
			className: "sm-mem-row-top"
		}, (0, react.createElement)("span", {
			key: "title",
			className: "sm-mem-row-title"
		}, collection.title), collection.tags.slice(0, 4).map((tag) => (0, react.createElement)("span", {
			key: tag,
			className: "sm-tag"
		}, tag)))), (0, react.createElement)("div", {
			key: "right",
			className: "sm-mem-row-right"
		}, (0, react.createElement)("span", {
			key: "count",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("memory.group.count", { count: collection.count })), (0, react.createElement)("span", {
			key: "at",
			className: "sm-sub"
		}, fmtTime(collection.latestUpdatedAt))))));
		return (0, react.createElement)("div", {
			key: "cards",
			className: "sm-grid"
		}, p.filteredCollections.map((collection) => (0, react.createElement)("div", {
			key: collection.id || "ungrouped",
			className: "sm-card",
			"data-clickable": "true",
			title: t("memory.collection.open"),
			onClick: () => p.onOpenCollection(collection.id)
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-card-head"
		}, (0, react.createElement)("h3", { key: "title" }, collection.title), (0, react.createElement)("span", {
			key: "count",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("memory.group.count", { count: collection.count }))), tagChips(collection.tags), (0, react.createElement)("div", {
			key: "meta",
			className: "sm-sub",
			style: { marginTop: 8 }
		}, `${t("memory.updated")}：${fmtTime(collection.latestUpdatedAt)}`))));
	};
	return [(0, react.createElement)("div", {
		key: "search",
		className: "sm-toolbar"
	}, (0, react.createElement)("input", {
		key: "input",
		className: "sm-input",
		value: p.memoryQuery,
		placeholder: t("memory.collection.search"),
		onChange: (event) => p.setMemoryQuery(event.target.value)
	}), p.memoryQuery ? (0, react.createElement)(Button, {
		key: "clear",
		label: t("sets.clear"),
		onClick: () => p.setMemoryQuery("")
	}) : null, layoutSwitcher(t, layout, p.onLayoutChange), (0, react.createElement)(Button, {
		key: "go",
		label: t("hub.refresh"),
		onClick: p.onRefreshCollections
	})), renderCollections()];
}
function renderMemoryCollection(p) {
	const { t, layout } = p;
	const entryActions = (memory) => (0, react.createElement)("div", {
		className: "sm-actions",
		onClick: (event) => event.stopPropagation()
	}, memory.sourceSessionId ? (0, react.createElement)(Button, {
		key: "loc",
		size: "sm",
		label: t("memory.locate"),
		onClick: () => p.onOpenSession(memory.sourceSessionId)
	}) : null, (0, react.createElement)(Button, {
		key: "edit",
		size: "sm",
		label: t("memory.edit"),
		onClick: () => p.onEdit({
			id: memory.id,
			title: memory.title,
			tags: memory.tags,
			text: memory.text,
			key: memory.key
		})
	}), (0, react.createElement)(Button, {
		key: "toggle",
		size: "sm",
		label: memory.status === "active" ? t("memory.disable") : t("memory.enable"),
		onClick: () => p.onToggleStatus(memory.id, memory.status === "active" ? "superseded" : "active")
	}), p.confirmDeleteMemory === memory.id ? (0, react.createElement)(Button, {
		key: "delYes",
		size: "sm",
		variant: "danger",
		label: t("memory.deleteConfirm"),
		onClick: () => p.onDelete(memory.id)
	}) : (0, react.createElement)(Button, {
		key: "del",
		size: "sm",
		variant: "danger",
		label: t("memory.delete"),
		onClick: () => p.setConfirmDeleteMemory(memory.id)
	}), p.confirmDeleteMemory === memory.id ? (0, react.createElement)(Button, {
		key: "delNo",
		size: "sm",
		label: t("memory.cancel"),
		onClick: () => p.setConfirmDeleteMemory(void 0)
	}) : null);
	const entryListRow = (memory) => (0, react.createElement)("div", {
		key: memory.id,
		className: "sm-item"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-row",
		"data-clickable": "true",
		title: t("memory.detail.open"),
		style: { cursor: "pointer" },
		onClick: () => p.onOpenDetail(memory.id)
	}, (0, react.createElement)("span", {
		key: "title",
		className: "sm-title"
	}, memory.title || deriveTitleClient(memory.text)), (0, react.createElement)("span", {
		key: "ver",
		className: "sm-badge",
		"data-tone": "accent"
	}, `v${memory.version ?? 1}`), (0, react.createElement)("span", {
		key: "st",
		className: "sm-badge",
		"data-tone": memory.status === "active" ? "success" : void 0
	}, memory.status === "active" ? t("tool.status.active") : t("tool.status.retired"))), tagChips(memory.tags, p.query), (0, react.createElement)("div", { className: "sm-body-text" }, memory.text), (0, react.createElement)("div", { className: "sm-row-between" }, (0, react.createElement)("span", {
		key: "updated",
		className: "sm-sub"
	}, `${t("memory.updated")}：${fmtTime(memory.updatedAt)}`), memory.sourceSessionId ? (0, react.createElement)("span", {
		key: "src",
		className: "sm-id-mono"
	}, `${t("memory.source")}：${memory.sourceSessionId.slice(-12)}`) : null), entryActions(memory));
	const entryCard = (memory) => (0, react.createElement)("div", {
		key: memory.id,
		className: "sm-mem-card"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-row",
		"data-clickable": "true",
		title: t("memory.detail.open"),
		style: { cursor: "pointer" },
		onClick: () => p.onOpenDetail(memory.id)
	}, (0, react.createElement)("span", {
		key: "title",
		className: "sm-title"
	}, memory.title || deriveTitleClient(memory.text)), (0, react.createElement)("span", {
		key: "ver",
		className: "sm-badge",
		"data-tone": "accent"
	}, `v${memory.version ?? 1}`), (0, react.createElement)("span", {
		key: "st",
		className: "sm-badge",
		"data-tone": memory.status === "active" ? "success" : void 0
	}, memory.status === "active" ? t("tool.status.active") : t("tool.status.retired"))), tagChips(memory.tags, p.query), (0, react.createElement)("div", {
		key: "body",
		className: "sm-body-text",
		style: { cursor: "pointer" },
		onClick: () => p.onOpenDetail(memory.id)
	}, memory.text), (0, react.createElement)("div", {
		key: "foot",
		className: "sm-mem-card-foot"
	}, (0, react.createElement)("div", {
		key: "meta",
		className: "sm-row-between"
	}, (0, react.createElement)("span", {
		key: "updated",
		className: "sm-sub"
	}, fmtTime(memory.updatedAt)), memory.sourceSessionId ? (0, react.createElement)("span", {
		key: "src",
		className: "sm-id-mono"
	}, memory.sourceSessionId.slice(-10)) : null), entryActions(memory)));
	const entryCompactRow = (memory) => (0, react.createElement)("div", {
		key: memory.id,
		className: "sm-mem-row",
		title: t("memory.detail.open"),
		onClick: () => p.onOpenDetail(memory.id)
	}, (0, react.createElement)("div", {
		key: "main",
		className: "sm-mem-row-main"
	}, (0, react.createElement)("div", {
		key: "top",
		className: "sm-mem-row-top"
	}, (0, react.createElement)("span", {
		key: "title",
		className: "sm-mem-row-title"
	}, memory.title || deriveTitleClient(memory.text)), (0, react.createElement)("span", {
		key: "ver",
		className: "sm-badge",
		"data-tone": "accent"
	}, `v${memory.version ?? 1}`), (0, react.createElement)("span", {
		key: "st",
		className: "sm-badge",
		"data-tone": memory.status === "active" ? "success" : void 0
	}, memory.status === "active" ? t("tool.status.active") : t("tool.status.retired")), memory.tags.slice(0, 3).map((tag) => (0, react.createElement)("span", {
		key: tag,
		className: "sm-tag"
	}, tag))), (0, react.createElement)("div", {
		key: "preview",
		className: "sm-mem-row-preview"
	}, memory.text.replace(/\s+/g, " ").trim())), (0, react.createElement)("div", {
		key: "right",
		className: "sm-mem-row-right",
		onClick: (event) => event.stopPropagation()
	}, (0, react.createElement)("span", {
		key: "at",
		className: "sm-sub"
	}, fmtTime(memory.updatedAt)), (0, react.createElement)(Button, {
		key: "edit",
		size: "sm",
		label: t("memory.edit"),
		onClick: () => p.onEdit({
			id: memory.id,
			title: memory.title,
			tags: memory.tags,
			text: memory.text,
			key: memory.key
		})
	})));
	const entriesNode = p.memories.length === 0 ? (0, react.createElement)(EmptyState, {
		key: "empty",
		label: t("memory.empty"),
		hint: t("memory.empty.hint")
	}) : layout === "card" ? (0, react.createElement)("div", {
		key: "cards",
		className: "sm-mem-compact-grid"
	}, p.memories.map(entryCard)) : layout === "compact" ? (0, react.createElement)("div", {
		key: "compact",
		className: "sm-mem-list"
	}, p.memories.map(entryCompactRow)) : (0, react.createElement)("div", {
		key: "list",
		className: "sm-list"
	}, p.memories.map(entryListRow));
	return (0, react.createElement)("div", {
		key: "mc",
		className: "sm-list"
	}, (0, react.createElement)("div", {
		key: "crumb",
		className: "sm-crumb"
	}, (0, react.createElement)(Button, {
		key: "back",
		size: "sm",
		label: t("memory.back"),
		onClick: p.onBack
	}), (0, react.createElement)("span", {
		key: "path",
		className: "sm-muted"
	}, `${t("tab.memories")} / ${p.collectionTitle ?? p.collectionId}`)), (0, react.createElement)("div", {
		key: "search",
		className: "sm-toolbar"
	}, (0, react.createElement)("input", {
		key: "input",
		className: "sm-input",
		value: p.query,
		placeholder: t("memory.search"),
		onChange: (event) => p.setQuery(event.target.value)
	}), p.query ? (0, react.createElement)(Button, {
		key: "clear",
		label: t("sets.clear"),
		onClick: () => p.setQuery("")
	}) : null, layoutSwitcher(t, layout, p.onLayoutChange), (0, react.createElement)(Button, {
		key: "go",
		label: t("hub.refresh"),
		onClick: p.onRefresh
	})), entriesNode);
}
function renderMemoryDetail(p) {
	const { t, detail } = p;
	if (!detail) return (0, react.createElement)(EmptyState, {
		key: "missing",
		label: t("memory.empty"),
		hint: t("memory.empty.hint")
	});
	const detailVersions = detail.versions ?? [];
	return (0, react.createElement)("div", {
		key: "md",
		className: "sm-list"
	}, (0, react.createElement)("div", {
		key: "crumb",
		className: "sm-crumb"
	}, (0, react.createElement)(Button, {
		key: "back",
		size: "sm",
		label: t("memory.back"),
		onClick: p.onBack
	}), (0, react.createElement)("span", {
		key: "path",
		className: "sm-muted"
	}, `${t("tab.memories")} / ${detail.view.collectionTitle || t("memory.group.ungrouped")} / ${detail.view.title || deriveTitleClient(detail.view.text)}`)), (0, react.createElement)("div", {
		key: "card",
		className: "sm-card sm-form-col"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-row"
	}, (0, react.createElement)("span", {
		key: "title",
		className: "sm-title"
	}, detail.view.title || deriveTitleClient(detail.view.text)), (0, react.createElement)("span", {
		key: "ver",
		className: "sm-badge",
		"data-tone": "accent"
	}, `v${detail.view.version ?? 1}`), (0, react.createElement)("span", {
		key: "st",
		className: "sm-badge",
		"data-tone": detail.view.status === "active" ? "success" : void 0
	}, detail.view.status === "active" ? t("tool.status.active") : t("tool.status.retired"))), tagChips(detail.view.tags, p.query), (0, react.createElement)("div", {
		key: "body",
		className: "sm-body-text",
		"data-open": "true"
	}, detail.view.text), (0, react.createElement)("div", {
		key: "meta",
		className: "sm-sub"
	}, `${t("memory.updated")}：${fmtTime(detail.view.updatedAt)}`, detail.view.key ? ` · key ${detail.view.key}` : "", detail.view.sourceSessionId ? ` · ${t("memory.source")}：${detail.view.sourceSessionId}` : ""), (0, react.createElement)("div", {
		key: "actions",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "edit",
		size: "sm",
		label: t("memory.edit"),
		onClick: () => p.onEdit({
			id: detail.view.id,
			title: detail.view.title,
			tags: detail.view.tags,
			text: detail.view.text,
			key: detail.view.key
		})
	}), (0, react.createElement)(Button, {
		key: "toggle",
		size: "sm",
		label: detail.view.status === "active" ? t("memory.disable") : t("memory.enable"),
		onClick: () => p.onToggleStatus(detail.view.id, detail.view.status === "active" ? "superseded" : "active")
	}), p.confirmDeleteMemory === detail.view.id ? (0, react.createElement)(Button, {
		key: "delYes",
		size: "sm",
		variant: "danger",
		label: t("memory.deleteConfirm"),
		onClick: () => p.onDelete(detail.view.id, detail.view.collectionId ?? "")
	}) : (0, react.createElement)(Button, {
		key: "del",
		size: "sm",
		variant: "danger",
		label: t("memory.delete"),
		onClick: () => p.setConfirmDeleteMemory(detail.view.id)
	}), p.confirmDeleteMemory === detail.view.id ? (0, react.createElement)(Button, {
		key: "delNo",
		size: "sm",
		label: t("memory.cancel"),
		onClick: () => p.setConfirmDeleteMemory(void 0)
	}) : null)), (0, react.createElement)("div", {
		key: "history",
		className: "sm-form-col"
	}, (0, react.createElement)("div", {
		key: "label",
		className: "sm-section-title"
	}, `${t("memory.history")}（${detailVersions.length}）`), detailVersions.length === 0 ? (0, react.createElement)("div", {
		key: "none",
		className: "sm-muted"
	}, t("memory.history.none")) : (0, react.createElement)("div", {
		key: "rows",
		className: "sm-list"
	}, detailVersions.map((row) => {
		const rowKey = `${detail.view.id}:${row.version}`;
		const open = p.expandedVersion === rowKey;
		return (0, react.createElement)("div", {
			key: rowKey,
			className: "sm-item"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-row",
			"data-clickable": "true",
			title: t("memory.history.toggle"),
			style: { cursor: "pointer" },
			onClick: () => p.setExpandedVersion(open ? void 0 : rowKey)
		}, (0, react.createElement)("span", {
			key: "caret",
			className: "sm-caret"
		}, open ? "▾" : "▸"), (0, react.createElement)("span", {
			key: "ver",
			className: "sm-badge",
			"data-tone": "accent"
		}, `v${row.version}`), (0, react.createElement)("span", {
			key: "type",
			className: "sm-badge"
		}, t(`memory.history.${row.changeType}`)), (0, react.createElement)("span", {
			key: "title",
			className: "sm-title"
		}, row.title || "—"), (0, react.createElement)("span", {
			key: "at",
			className: "sm-sub"
		}, fmtTime(row.updatedAt))), tagChips(row.tags), open ? (0, react.createElement)("div", {
			key: "text",
			className: "sm-body-text",
			"data-open": "true"
		}, row.text) : null);
	}))));
}
function renderMemoryModal(p) {
	const { t, draft } = p;
	if (!draft) return null;
	return (0, react.createElement)("div", {
		key: "memory-modal",
		className: "sm-modal-backdrop",
		onClick: () => p.setDraft(void 0)
	}, (0, react.createElement)("div", {
		key: "dialog",
		className: "sm-modal",
		role: "dialog",
		"aria-modal": "true",
		onClick: (event) => event.stopPropagation()
	}, (0, react.createElement)("h3", { key: "title" }, t("memory.modal.title")), (0, react.createElement)("p", {
		key: "hint",
		className: "sm-modal-hint"
	}, t("memory.modal.hint")), (0, react.createElement)("div", {
		key: "meta",
		className: "sm-form-row"
	}, (0, react.createElement)("input", {
		key: "t",
		className: "sm-input",
		value: draft.title,
		placeholder: t("memory.title.placeholder"),
		onChange: (event) => p.setDraft({
			...draft,
			title: event.target.value
		})
	}), (0, react.createElement)("input", {
		key: "tags",
		className: "sm-input",
		value: draft.tags.join("，"),
		placeholder: t("memory.tags.placeholder"),
		onChange: (event) => p.setDraft({
			...draft,
			tags: splitTags(event.target.value)
		})
	})), (0, react.createElement)("textarea", {
		key: "body",
		className: "sm-textarea",
		value: draft.text,
		placeholder: t("memory.new.placeholder"),
		onChange: (event) => p.setDraft({
			...draft,
			text: event.target.value
		})
	}), (0, react.createElement)("div", {
		key: "actions",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "save",
		variant: "primary",
		label: t("memory.save"),
		onClick: () => p.onSave(draft)
	}), (0, react.createElement)(Button, {
		key: "cancel",
		label: t("memory.cancel"),
		onClick: () => p.setDraft(void 0)
	}))));
}
// src/rail-selection.ts
/**
* @param view - current panel view.
* @param hubSessionId - the rail row being tested.
* @param shellSessionId - the host session the panel was opened for.
* @returns true for exactly one row in any given state.
*/
function isRailCurrent(view, hubSessionId, shellSessionId) {
	if ((view.kind === "chat" || view.kind === "hub") && view.id) return view.id === hubSessionId;
	if (view.kind === "chat") return false;
	return !!shellSessionId && shellSessionId === hubSessionId;
}
// src/client/panel/chat-and-settings.ts
/**
* In-panel chat view, model-defaults settings card, left hub rail, and rename modal renderers.
* @module supermemory/client/panel/chat-and-settings
*/
function renderChatView(p) {
	const { t } = p;
	return (0, react.createElement)("div", {
		key: "chat",
		className: "sm-chat"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-chat-head"
	}, p.onBack ? (0, react.createElement)(Button, {
		key: "back",
		size: "sm",
		label: p.backLabel || t("chat.back"),
		onClick: p.onBack
	}) : null, (0, react.createElement)("span", {
		key: "title",
		className: "sm-title"
	}, p.chatData?.title || p.sessionId.slice(-8)), p.chatData?.live ? (0, react.createElement)("span", {
		key: "live",
		className: "sm-badge",
		"data-tone": "success"
	}, t("chat.live")) : (0, react.createElement)("span", {
		key: "cold",
		className: "sm-badge"
	}, t("chat.cold")), p.chatData?.truncated ? (0, react.createElement)("span", {
		key: "tr",
		className: "sm-badge",
		"data-tone": "warn"
	}, t("chat.truncated")) : null, (0, react.createElement)("span", {
		key: "grow",
		style: { flex: 1 }
	}), (0, react.createElement)(Button, {
		key: "refresh",
		size: "sm",
		label: t("chat.refresh"),
		onClick: p.onRefresh
	}), (0, react.createElement)(Button, {
		key: "open",
		size: "sm",
		label: t("chat.open"),
		onClick: () => p.onOpenSession(p.sessionId)
	})), p.chatError ? (0, react.createElement)("div", {
		key: "err",
		className: "sm-banner sm-error"
	}, (0, react.createElement)("span", { className: "sm-banner-text" }, p.chatError)) : null, p.chatData?.note ? (0, react.createElement)("div", {
		key: "note",
		className: "sm-muted"
	}, p.chatData.note) : null, p.chatBranches.length > 0 ? BranchList({
		rows: p.chatBranches,
		t,
		onOpen: p.onOpenBranch,
		compact: true,
		busy: p.busy,
		ignoreConfirmId: p.ignoreConfirmId,
		onRename: (row) => p.onOpenTitleEditor(row.branchSessionId, row.title, "branch"),
		onReset: (row) => p.onResetTitle(row.branchSessionId),
		onIgnoreRequest: p.onIgnoreRequest ? (row) => p.onIgnoreRequest?.(row.branchSessionId) : void 0,
		onIgnoreCancel: p.onIgnoreCancel,
		onIgnoreFailure: p.onIgnoreFailure ? (row) => p.onIgnoreFailure?.(row.branchSessionId) : void 0
	}) : null, (p.chatData?.messages ?? []).length === 0 && !p.chatData?.note ? (0, react.createElement)(EmptyState, {
		key: "empty",
		label: t("chat.empty"),
		hint: t("chat.empty.hint")
	}) : (0, react.createElement)("div", {
		key: "msgs",
		className: "sm-list"
	}, (p.chatData?.messages ?? []).map((message) => (0, react.createElement)("div", {
		key: `${message.role}-${message.seq}`,
		className: "sm-msg",
		"data-role": message.role
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-msg-head"
	}, (0, react.createElement)("span", {
		key: "role",
		className: "sm-msg-role"
	}, message.role === "user" ? t("chat.you") : message.role === "assistant" ? t("chat.assistant") : t("chat.tool")), message.at ? (0, react.createElement)("span", {
		key: "at",
		className: "sm-msg-time"
	}, fmtTime(message.at)) : null), (0, react.createElement)("div", {
		key: "text",
		className: "sm-msg-text"
	}, message.text)))), (0, react.createElement)("div", {
		key: "bar",
		className: "sm-chat-bar"
	}, (0, react.createElement)("textarea", {
		key: "input",
		className: "sm-textarea",
		value: p.chatDraft,
		rows: 3,
		placeholder: t("chat.placeholder"),
		onChange: (event) => p.setChatDraft(event.target.value),
		onKeyDown: (event) => {
			if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				p.onSend();
			}
		}
	}), (0, react.createElement)(Button, {
		key: "send",
		variant: "primary",
		label: t("chat.send"),
		disabled: p.chatSending || !p.chatDraft.trim(),
		onClick: p.onSend
	})), (0, react.createElement)("div", {
		key: "hint",
		className: "sm-muted"
	}, t("chat.hint")));
}
function renderModelDefaultsCard(p) {
	const { t } = p;
	const choices = p.catalog?.models ?? [];
	const known = (value) => choices.some((model) => `${model.provider}/${model.id}` === value);
	const select = (key, value, onChange) => (0, react.createElement)("select", {
		key,
		className: "sm-select",
		value,
		onChange: (event) => onChange(String(event.target.value))
	}, (0, react.createElement)("option", {
		key: "follow",
		value: ""
	}, t("settings.models.follow")), choices.map((model) => {
		const id = `${model.provider}/${model.id}`;
		return (0, react.createElement)("option", {
			key: id,
			value: id,
			title: model.name || void 0
		}, id);
	}), value && !known(value) ? (0, react.createElement)("option", {
		key: "custom",
		value
	}, value) : null);
	const effortControl = (key, value, info, onChange) => {
		if (info?.known && info.efforts.length > 0) {
			const ids = info.efforts.map((effort) => effort.id);
			return (0, react.createElement)("select", {
				key,
				className: "sm-select",
				value,
				onChange: (event) => onChange(String(event.target.value))
			}, (0, react.createElement)("option", {
				key: "follow",
				value: ""
			}, info.defaultEffort ? t("settings.models.effortDefault", { effort: info.defaultEffort }) : t("settings.models.effortFollow")), info.efforts.map((effort) => (0, react.createElement)("option", {
				key: effort.id,
				value: effort.id,
				title: effort.description || void 0
			}, effort.id + (effort.name && effort.name !== effort.id ? " · " + effort.name : ""))), value && !ids.includes(value) ? (0, react.createElement)("option", {
				key: "custom",
				value
			}, value) : null);
		}
		if (info?.known) return (0, react.createElement)("input", {
			key,
			className: "sm-input",
			value: "",
			disabled: true,
			placeholder: t("settings.models.effortNone")
		});
		return (0, react.createElement)("input", {
			key,
			className: "sm-input",
			value,
			placeholder: t("settings.models.effortPlaceholder"),
			onChange: (event) => onChange(String(event.target.value))
		});
	};
	return (0, react.createElement)("div", {
		key: "models",
		className: "sm-card sm-form-col"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-card-head",
		style: { marginBottom: 0 }
	}, (0, react.createElement)("div", {
		key: "left",
		className: "sm-row"
	}, (0, react.createElement)("h3", { key: "title" }, t("settings.models.title")), (0, react.createElement)("span", {
		key: "source",
		className: "sm-badge",
		"data-tone": p.modelDefaults?.source === "stored" ? "accent" : void 0
	}, p.modelDefaults?.source === "stored" ? t("hubPolicy.source.stored") : t("hubPolicy.source.default"))), (0, react.createElement)("div", {
		key: "actions",
		className: "sm-row"
	}, (0, react.createElement)(Button, {
		key: "reset",
		size: "sm",
		label: t("settings.models.reset"),
		disabled: !p.cwd,
		onClick: p.onReset
	}), (0, react.createElement)(Button, {
		key: "save",
		size: "sm",
		variant: "primary",
		label: t("settings.models.save"),
		disabled: !p.cwd,
		onClick: p.onSave
	}))), (0, react.createElement)("div", {
		key: "hint",
		className: "sm-muted"
	}, t("settings.models.hint")), (0, react.createElement)("div", {
		key: "form",
		className: "sm-settings-grid"
	}, (0, react.createElement)("div", {
		key: "hub",
		className: "sm-settings-row"
	}, (0, react.createElement)("div", {
		key: "label",
		className: "sm-settings-row-title"
	}, t("settings.models.hub")), (0, react.createElement)("div", {
		key: "pair",
		className: "sm-settings-pair"
	}, (0, react.createElement)("div", {
		key: "m",
		className: "sm-field"
	}, (0, react.createElement)("span", {
		key: "l",
		className: "sm-field-label"
	}, t("launch.model")), select("hub", p.hubModelDraft, p.onHubModelChange)), (0, react.createElement)("div", {
		key: "e",
		className: "sm-field"
	}, (0, react.createElement)("span", {
		key: "l",
		className: "sm-field-label"
	}, t("settings.models.effort")), effortControl("hubEffort", p.hubEffortDraft, p.hubReasoning, p.setHubEffortDraft)))), (0, react.createElement)("div", {
		key: "branch",
		className: "sm-settings-row"
	}, (0, react.createElement)("div", {
		key: "label",
		className: "sm-settings-row-title"
	}, t("settings.models.branch")), (0, react.createElement)("div", {
		key: "pair",
		className: "sm-settings-pair"
	}, (0, react.createElement)("div", {
		key: "m",
		className: "sm-field"
	}, (0, react.createElement)("span", {
		key: "l",
		className: "sm-field-label"
	}, t("launch.model")), select("branch", p.branchModelDraft, p.onBranchModelChange)), (0, react.createElement)("div", {
		key: "e",
		className: "sm-field"
	}, (0, react.createElement)("span", {
		key: "l",
		className: "sm-field-label"
	}, t("settings.models.effort")), effortControl("branchEffort", p.branchEffortDraft, p.branchReasoning, p.setBranchEffortDraft))))), (0, react.createElement)("div", {
		key: "precedence",
		className: "sm-desc"
	}, t("settings.models.precedence")));
}
function renderSideRail(p) {
	const { t } = p;
	return (0, react.createElement)("aside", {
		key: "side",
		className: "sm-side"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-side-head",
		title: t("side.authority")
	}, (0, react.createElement)("span", { key: "title" }, t("side.title")), (0, react.createElement)("span", {
		key: "count",
		className: "sm-side-count"
	}, t("side.count", { count: p.hubs.length }))), p.hubs.length === 0 ? (0, react.createElement)("div", {
		key: "empty",
		className: "sm-side-empty"
	}, `${t("side.empty")} · ${t("side.empty.hint")}`) : (0, react.createElement)("div", {
		key: "list",
		className: "sm-side-list"
	}, p.hubs.map((hubRow) => {
		const current = isRailCurrent(p.view, hubRow.sessionId, p.sessionId);
		return (0, react.createElement)("div", {
			key: hubRow.sessionId,
			className: "sm-hub-row"
		}, (0, react.createElement)("button", {
			key: "open",
			type: "button",
			className: "sm-hub",
			"data-current": String(current),
			title: `${hubRow.title}${hubRow.topicSetTitle ? ` · 话题集 ${hubRow.topicSetTitle}` : ""} · ${hubRow.sessionId}`,
			onClick: () => p.onSelectHub(hubRow.sessionId)
		}, hubRow.live ? (0, react.createElement)("span", {
			key: "dot",
			className: "sm-dot",
			title: t("side.running")
		}) : null, (0, react.createElement)("span", {
			key: "title",
			className: "sm-hub-title"
		}, hubRow.title || hubRow.sessionId.slice(-4)), hubRow.topicSetTitle ? (0, react.createElement)("span", {
			key: "set",
			className: "sm-hub-meta sm-hub-set",
			title: `${t("badge.hubSet.tip", { title: hubRow.topicSetTitle })}`
		}, hubRow.topicSetTitle) : null, hubRow.branches > 0 ? (0, react.createElement)("span", {
			key: "branches",
			className: "sm-hub-meta",
			title: t("side.branches", {
				count: hubRow.branches,
				working: hubRow.workingBranches
			})
		}, hubRow.workingBranches > 0 ? `${hubRow.branches}·${hubRow.workingBranches}` : String(hubRow.branches)) : null, current ? (0, react.createElement)("span", {
			key: "cur",
			className: "sm-hub-meta"
		}, t("side.current")) : null), (0, react.createElement)("button", {
			key: "rename",
			type: "button",
			className: "sm-hub-more",
			title: t("title.rename"),
			"aria-label": t("title.rename"),
			onClick: () => p.onOpenTitleEditor(hubRow.sessionId, hubRow.title, "hub")
		}, "⋯"));
	})), (0, react.createElement)("div", {
		key: "foot",
		className: "sm-side-foot"
	}, (0, react.createElement)(Button, {
		key: "new",
		className: "sm-newhub",
		size: "sm",
		label: t("side.new"),
		title: t("composer.title"),
		disabled: p.launching,
		onClick: p.onCreateHubNow
	})));
}
function renderTitleModal(p) {
	const { t, editor } = p;
	if (!editor) return null;
	const bytes = titleBytes(p.draft);
	return (0, react.createElement)("div", {
		key: "title-modal",
		className: "sm-modal-backdrop",
		onClick: p.onClose
	}, (0, react.createElement)("div", {
		key: "dialog",
		className: "sm-modal",
		role: "dialog",
		"aria-modal": "true",
		onClick: (event) => event.stopPropagation()
	}, (0, react.createElement)("h3", { key: "title" }, t("title.rename.title")), (0, react.createElement)("p", {
		key: "hint",
		className: "sm-modal-hint"
	}, t("title.rename.hint")), (0, react.createElement)("div", {
		key: "current",
		className: "sm-sub"
	}, t("title.rename.current", { title: editor.current })), (0, react.createElement)("input", {
		key: "input",
		className: "sm-input",
		value: p.draft,
		autoFocus: true,
		onChange: (event) => {
			p.setDraft(event.target.value);
			p.setError("");
		}
	}), (0, react.createElement)("div", {
		key: "bytes",
		className: bytes > 80 ? "sm-error" : "sm-sub"
	}, bytes > 80 ? t("title.bytes.over", { bytes }) : t("title.bytes", { bytes })), p.error ? (0, react.createElement)("div", {
		key: "err",
		className: "sm-error"
	}, p.error) : null, (0, react.createElement)("div", {
		key: "actions",
		className: "sm-actions"
	}, (0, react.createElement)(Button, {
		key: "save",
		variant: "primary",
		label: t("title.save"),
		disabled: p.busy || !p.draft.trim() || bytes > 80,
		onClick: p.onSave
	}), (0, react.createElement)(Button, {
		key: "cancel",
		label: t("title.cancel"),
		onClick: p.onClose
	}))));
}
/** The SuperMemory main panel page. */
function SupermemoryPanelPage(props) {
	installCss$1();
	const { t, api } = props;
	const [view, setView] = (0, react.useState)({ kind: "hub" });
	const viewRef = (0, react.useRef)({ kind: "hub" });
	const branchDetailSeqRef = (0, react.useRef)(0);
	(0, react.useEffect)(() => {
		viewRef.current = view;
	}, [view]);
	const [hub, setHub] = (0, react.useState)();
	const [memoryCollections, setMemoryCollections] = (0, react.useState)([]);
	const [collectionMemories, setCollectionMemories] = (0, react.useState)([]);
	const [memoryDetail, setMemoryDetail] = (0, react.useState)();
	const [hubPolicy, setHubPolicy] = (0, react.useState)();
	const [hubPolicyDraft, setHubPolicyDraft] = (0, react.useState)();
	const [hubPolicyCustom, setHubPolicyCustom] = (0, react.useState)("");
	const [hubPolicyQuery, setHubPolicyQuery] = (0, react.useState)("");
	const [hubPolicyCollapsed, setHubPolicyCollapsed] = (0, react.useState)([]);
	const [modelDefaults, setModelDefaults] = (0, react.useState)();
	const [hubModelDraft, setHubModelDraft] = (0, react.useState)("");
	const [branchModelDraft, setBranchModelDraft] = (0, react.useState)("");
	const [hubEffortDraft, setHubEffortDraft] = (0, react.useState)("");
	const [branchEffortDraft, setBranchEffortDraft] = (0, react.useState)("");
	const [hubReasoning, setHubReasoning] = (0, react.useState)();
	const [branchReasoning, setBranchReasoning] = (0, react.useState)();
	const [tools, setTools] = (0, react.useState)([]);
	const [toolQuery, setToolQuery] = (0, react.useState)("");
	const [toolFilter, setToolFilter] = (0, react.useState)("all");
	const [loading, setLoading] = (0, react.useState)(false);
	const [busy, setBusy] = (0, react.useState)(false);
	const busyLockRef = (0, react.useRef)(false);
	const [error, setError] = (0, react.useState)();
	const [notice, setNotice] = (0, react.useState)();
	const [query, setQuery] = (0, react.useState)("");
	const [memoryQuery, setMemoryQuery] = (0, react.useState)("");
	const [memoryLayout, setMemoryLayout] = (0, react.useState)(() => {
		try {
			const saved = localStorage.getItem("sm-panel-mem-layout");
			if (saved === "card" || saved === "list" || saved === "compact") return saved;
		} catch {}
		return "card";
	});
	const [setsQuery, setSetsQuery] = (0, react.useState)("");
	const [reply, setReply] = (0, react.useState)("");
	const [summaryDraft, setSummaryDraft] = (0, react.useState)();
	const [summaryTagsDraft, setSummaryTagsDraft] = (0, react.useState)();
	const [editingMemory, setEditingMemory] = (0, react.useState)();
	const [titleEditor, setTitleEditor] = (0, react.useState)();
	const [titleDraft, setTitleDraft] = (0, react.useState)("");
	const [titleError, setTitleError] = (0, react.useState)("");
	const [titleBusy, setTitleBusy] = (0, react.useState)(false);
	const [editingTool, setEditingTool] = (0, react.useState)();
	const [confirmDeleteTool, setConfirmDeleteTool] = (0, react.useState)();
	const [expandedTool, setExpandedTool] = (0, react.useState)();
	const [confirmDeleteMemory, setConfirmDeleteMemory] = (0, react.useState)();
	const [expandedVersion, setExpandedVersion] = (0, react.useState)();
	const [presets, setPresets] = (0, react.useState)([]);
	const [catalog, setCatalog] = (0, react.useState)();
	const [permissions, setPermissions] = (0, react.useState)();
	const [workspacePath, setWorkspacePath] = (0, react.useState)("");
	const [workspaceId, setWorkspaceId] = (0, react.useState)("");
	const [launchPreset, setLaunchPreset] = (0, react.useState)("");
	const [launchModel, setLaunchModel] = (0, react.useState)("");
	const [launchPermission, setLaunchPermission] = (0, react.useState)("");
	const [launchSets, setLaunchSets] = (0, react.useState)([]);
	const [launchSelected, setLaunchSelected] = (0, react.useState)([]);
	const [launchNewTitle, setLaunchNewTitle] = (0, react.useState)("");
	const [launching, setLaunching] = (0, react.useState)(false);
	const [composerText, setComposerText] = (0, react.useState)("");
	const [showNewSet, setShowNewSet] = (0, react.useState)(false);
	const [receipt, setReceipt] = (0, react.useState)();
	const [hubs, setHubs] = (0, react.useState)([]);
	const [hubBranches, setHubBranches] = (0, react.useState)([]);
	const [chatBranches, setChatBranches] = (0, react.useState)([]);
	const [allSets, setAllSets] = (0, react.useState)([]);
	const [allBranches, setAllBranches] = (0, react.useState)([]);
	const [branchFilter, setBranchFilter] = (0, react.useState)("");
	const [branchQuery, setBranchQuery] = (0, react.useState)("");
	const [branchDetail, setBranchDetail] = (0, react.useState)();
	const [branchDetailLoading, setBranchDetailLoading] = (0, react.useState)(false);
	const [expandedDispatches, setExpandedDispatches] = (0, react.useState)(() => /* @__PURE__ */ new Set());
	const [resumeModel, setResumeModel] = (0, react.useState)("");
	const [ignoreConfirm, setIgnoreConfirm] = (0, react.useState)();
	const [createdSet, setCreatedSet] = (0, react.useState)();
	const [chatData, setChatData] = (0, react.useState)();
	const [chatDraft, setChatDraft] = (0, react.useState)("");
	const [chatSending, setChatSending] = (0, react.useState)(false);
	const [chatError, setChatError] = (0, react.useState)();
	const workspaces = props.useWorkspaces((state) => state.items);
	const sessionId = props.useSessions((state) => {
		for (const session of Object.values(state.byId)) if ((session.retainedBy?.mainView ?? 0) > 0) return session.id;
		return "";
	});
	const sessionCwd = props.useSessions((state) => {
		for (const session of Object.values(state.byId)) if ((session.retainedBy?.mainView ?? 0) > 0) return String(session.header?.cwd ?? "");
		return "";
	});
	const selectedWorkspace = (0, react.useMemo)(() => workspaces.find((workspace) => workspaceIdentityOf(workspace) === workspaceId), [workspaces, workspaceId]);
	const cwd = (0, react.useMemo)(() => selectedWorkspace?.path || workspacePath || sessionCwd || workspaces[0]?.path || "", [
		selectedWorkspace,
		workspacePath,
		sessionCwd,
		workspaces
	]);
	const launchWorkspaceId = workspaceId || (selectedWorkspace ? workspaceIdentityOf(selectedWorkspace) : "");
	(0, react.useEffect)(() => {
		if (workspaceId) {
			const current = workspaces.find((workspace) => workspaceIdentityOf(workspace) === workspaceId);
			if (current) {
				if (current.path !== workspacePath) setWorkspacePath(current.path);
				return;
			}
		}
		if (workspacePath) {
			const current = workspaces.find((workspace) => workspace.path === workspacePath);
			if (current) {
				const id = workspaceIdentityOf(current);
				if (id !== workspaceId) setWorkspaceId(id);
				return;
			}
			if (workspaces.length === 0) return;
		}
		let rememberedId = "";
		let rememberedPath = "";
		try {
			rememberedId = localStorage.getItem("sm-panel-ws-id") || "";
			rememberedPath = localStorage.getItem("sm-panel-ws") || "";
		} catch {}
		const next = resolveWorkspaceSelection(workspaces, {
			sessionId,
			sessionCwd,
			rememberedId,
			rememberedPath
		});
		if (next.workspaceId !== workspaceId) setWorkspaceId(next.workspaceId);
		if (next.path && next.path !== workspacePath) setWorkspacePath(next.path);
	}, [
		sessionId,
		sessionCwd,
		workspaceId,
		workspacePath,
		workspaces
	]);
	const [lastSessionId, setLastSessionId] = (0, react.useState)("");
	(0, react.useEffect)(() => {
		if (!sessionId || sessionId === lastSessionId) return;
		if (workspaces.length === 0) return;
		const owner = workspaces.find((workspace) => Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId));
		if (owner) {
			setWorkspaceId(workspaceIdentityOf(owner));
			setWorkspacePath(owner.path);
		} else if (sessionCwd) {
			setWorkspaceId("");
			setWorkspacePath(sessionCwd);
		}
		setLastSessionId(sessionId);
	}, [
		sessionId,
		sessionCwd,
		workspaces,
		lastSessionId
	]);
	const changeWorkspace = (0, react.useCallback)((identity) => {
		const item = workspaces.find((workspace) => workspaceIdentityOf(workspace) === identity) ?? workspaces.find((workspace) => workspace.path === identity);
		const nextPath = item?.path ?? identity;
		const nextId = item ? workspaceIdentityOf(item) : "";
		if (!nextPath || nextPath === workspacePath && nextId === workspaceId) return;
		setWorkspaceId(nextId);
		setWorkspacePath(nextPath);
		try {
			localStorage.setItem("sm-panel-ws", nextPath);
			if (nextId) localStorage.setItem("sm-panel-ws-id", nextId);
		} catch {}
		setHub(void 0);
		setHubs([]);
		setHubBranches([]);
		setChatBranches([]);
		setAllSets([]);
		setAllBranches([]);
		setBranchFilter("");
		setBranchQuery("");
		setSetsQuery("");
		setMemoryQuery("");
		setQuery("");
		setToolQuery("");
		setToolFilter("all");
		setLaunchSelected([]);
		setLaunchSets([]);
		setReceipt(void 0);
		setCreatedSet(void 0);
		setTools([]);
		setEditingTool(void 0);
		setConfirmDeleteTool(void 0);
		setExpandedTool(void 0);
		setMemoryCollections([]);
		setCollectionMemories([]);
		setMemoryDetail(void 0);
		setEditingMemory(void 0);
		setConfirmDeleteMemory(void 0);
		setExpandedVersion(void 0);
		setHubPolicy(void 0);
		setHubPolicyDraft(void 0);
		setHubPolicyCustom("");
		setHubPolicyQuery("");
		setModelDefaults(void 0);
		setHubModelDraft("");
		setBranchModelDraft("");
		setHubEffortDraft("");
		setBranchEffortDraft("");
		setHubReasoning(void 0);
		setBranchReasoning(void 0);
		setNotice(void 0);
		setError(void 0);
		setChatData(void 0);
		setChatDraft("");
		setChatError(void 0);
		setBranchDetail(void 0);
		setResumeModel("");
		setView({ kind: "hub" });
	}, [
		workspaceId,
		workspacePath,
		workspaces
	]);
	const changeMemoryLayout = (0, react.useCallback)((next) => {
		setMemoryLayout(next);
		try {
			localStorage.setItem("sm-panel-mem-layout", next);
		} catch {}
	}, []);
	const switchView = (0, react.useCallback)((next) => {
		setError(void 0);
		setNotice(void 0);
		setConfirmDeleteTool(void 0);
		setConfirmDeleteMemory(void 0);
		setEditingTool(void 0);
		setIgnoreConfirm(void 0);
		if (next.kind === "memory-collection") setQuery("");
		const nextBranchId = next.kind === "branch-detail" ? next.id : "";
		branchDetailSeqRef.current += 1;
		setBranchDetail(void 0);
		setBranchDetailLoading(nextBranchId !== "");
		if (nextBranchId === "") setResumeModel("");
		viewRef.current = next;
		setView(next);
	}, []);
	const refreshLaunchSets = (0, react.useCallback)(async () => {
		if (!cwd) return;
		try {
			const rows = await api.loadTopicSets(cwd);
			setLaunchSets(rows);
			setLaunchSelected((current) => current.filter((id) => rows.some((row) => row.id === id)));
		} catch {
			setLaunchSets([]);
		}
	}, [api, cwd]);
	const refreshBranches = (0, react.useCallback)(async () => {
		if (!cwd) return;
		try {
			const [branchRows, setRows] = await Promise.all([api.listAllBranches(cwd, void 0, 100).then((rows) => rows, () => []), api.listAllTopicSets(cwd).then((rows) => rows, () => [])]);
			setAllBranches(branchRows);
			setAllSets(setRows);
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const refreshCatalogs = (0, react.useCallback)(async () => {
		const [presetRows, catalogView, permissionView] = await Promise.all([
			api.listAgentPresets().catch(() => void 0),
			api.listModelCatalog().catch(() => void 0),
			api.listPermissions().catch(() => void 0)
		]);
		if (presetRows) setPresets(presetRows);
		if (catalogView) setCatalog(catalogView);
		if (permissionView) setPermissions(permissionView);
	}, [api]);
	const activeHubId = view.kind === "hub" && view.id ? view.id : sessionId;
	const refreshHub = (0, react.useCallback)(async () => {
		if (!cwd) return;
		setLoading(true);
		setError(void 0);
		try {
			const [state, hubRows, branchRows, setRows, allBranchRows] = await Promise.all([
				api.loadHub(cwd, activeHubId),
				api.listHubSessions(cwd).then((rows) => rows, () => []),
				activeHubId ? api.listHubBranches(cwd, activeHubId).then((rows) => rows, () => []) : Promise.resolve([]),
				api.listAllTopicSets(cwd).then((rows) => rows, () => []),
				api.listAllBranches(cwd, void 0, 100).then((rows) => rows, () => [])
			]);
			setHub(state);
			setHubs(hubRows);
			setHubBranches(branchRows);
			setAllSets(setRows);
			setAllBranches(allBranchRows);
			api.invalidateBadges();
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		} finally {
			setLoading(false);
		}
	}, [
		api,
		cwd,
		activeHubId,
		t
	]);
	const refreshBranchDetail = (0, react.useCallback)(async (branchSessionId) => {
		if (!cwd || !branchSessionId) return;
		const target = viewRef.current;
		if (target.kind !== "branch-detail" || target.id !== branchSessionId) return;
		const seq = ++branchDetailSeqRef.current;
		setBranchDetailLoading(true);
		try {
			const detail = await api.getBranchDetail(cwd, branchSessionId);
			if (seq !== branchDetailSeqRef.current) return;
			const current = viewRef.current;
			if (current.kind !== "branch-detail" || current.id !== branchSessionId) return;
			if (detail && detail.branchSessionId !== branchSessionId) return;
			setBranchDetail(detail);
			refreshCatalogs();
		} catch (loadError) {
			if (seq !== branchDetailSeqRef.current) return;
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		} finally {
			if (seq === branchDetailSeqRef.current) setBranchDetailLoading(false);
		}
	}, [
		api,
		cwd,
		t,
		refreshCatalogs
	]);
	const refreshMemoryCollections = (0, react.useCallback)(async () => {
		if (!cwd) return;
		try {
			setMemoryCollections(await api.listMemoryCollections(cwd));
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const refreshCollectionMemories = (0, react.useCallback)(async (collectionId) => {
		if (!cwd) return;
		try {
			setCollectionMemories(await api.listMemoriesByCollection(cwd, collectionId, query.trim() || void 0));
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		query,
		t
	]);
	const refreshMemoryDetail = (0, react.useCallback)(async (id) => {
		if (!cwd) return;
		try {
			setMemoryDetail(await api.getMemoryDetail(cwd, id));
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const loadModelReasoning = (0, react.useCallback)(async (value, setter) => {
		const slash = value.indexOf("/");
		if (slash <= 0) {
			setter(void 0);
			return;
		}
		try {
			setter(await api.getModelReasoning(value.slice(0, slash), value.slice(slash + 1)));
		} catch {
			setter(void 0);
		}
	}, [api]);
	const refreshModelDefaults = (0, react.useCallback)(async () => {
		if (!cwd) return;
		try {
			const next = await api.getModelDefaults(cwd);
			setModelDefaults(next);
			const hubValue = next.hub ? `${next.hub.provider}/${next.hub.model}` : "";
			const branchValue = next.branch ? `${next.branch.provider}/${next.branch.model}` : "";
			setHubModelDraft(hubValue);
			setBranchModelDraft(branchValue);
			setHubEffortDraft(next.hub?.reasoningEffort ?? "");
			setBranchEffortDraft(next.branch?.reasoningEffort ?? "");
			loadModelReasoning(hubValue, setHubReasoning);
			loadModelReasoning(branchValue, setBranchReasoning);
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t,
		loadModelReasoning
	]);
	const refreshHubPolicy = (0, react.useCallback)(async () => {
		if (!cwd) return;
		try {
			const next = await api.getHubPolicy(cwd);
			setHubPolicy(next);
			setHubPolicyDraft({
				tools: [...next.tools],
				prefixes: [...next.prefixes]
			});
			setHubPolicyCustom("");
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const refreshHubPolicyCatalog = (0, react.useCallback)(async (showNotice = false) => {
		if (!cwd) return;
		try {
			const next = await api.getHubPolicy(cwd);
			setHubPolicy(next);
			setHubPolicyDraft((draft) => draft ?? {
				tools: [...next.tools],
				prefixes: [...next.prefixes]
			});
			if (showNotice) setNotice(t("hubPolicy.refreshed"));
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const refreshMemoryViews = (0, react.useCallback)(async () => {
		const tasks = [refreshHub(), refreshMemoryCollections()];
		if (view.kind === "memory-collection") tasks.push(refreshCollectionMemories(view.id));
		else if (view.kind === "memory-detail") tasks.push(refreshMemoryDetail(view.id));
		await Promise.all(tasks);
	}, [
		view,
		refreshCollectionMemories,
		refreshMemoryDetail,
		refreshMemoryCollections,
		refreshHub
	]);
	const openMemoryDetail = (0, react.useCallback)((id) => {
		setExpandedVersion(void 0);
		setMemoryDetail(void 0);
		switchView({
			kind: "memory-detail",
			id
		});
	}, [switchView]);
	const backFromMemoryDetail = (0, react.useCallback)(() => {
		setExpandedVersion(void 0);
		switchView({
			kind: "memory-collection",
			id: memoryDetail?.view.collectionId ?? ""
		});
	}, [memoryDetail, switchView]);
	const refreshTools = (0, react.useCallback)(async () => {
		if (!cwd) return;
		try {
			setTools(await api.listTools(cwd));
		} catch (loadError) {
			setError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const refreshCurrentView = (0, react.useCallback)(async (quiet = false) => {
		if (!cwd) return;
		const tasks = [refreshHub()];
		if (view.kind === "hub" || view.kind === "sets" || view.kind === "topic") tasks.push(refreshLaunchSets(), refreshTools());
		else if (view.kind === "branches") tasks.push(refreshBranches());
		else if (view.kind === "branch-detail") tasks.push(refreshBranchDetail(view.id));
		else if (view.kind === "memories") tasks.push(refreshMemoryCollections());
		else if (view.kind === "memory-collection") tasks.push(refreshCollectionMemories(view.id), refreshMemoryCollections());
		else if (view.kind === "memory-detail") tasks.push(refreshMemoryDetail(view.id));
		else if (view.kind === "tools") tasks.push(refreshTools());
		else if (view.kind === "settings") {
			tasks.push(quiet ? refreshHubPolicyCatalog(false) : refreshHubPolicy());
			if (!quiet) tasks.push(refreshModelDefaults(), refreshCatalogs());
		}
		await Promise.all(tasks);
	}, [
		cwd,
		view,
		refreshHub,
		refreshLaunchSets,
		refreshTools,
		refreshBranches,
		refreshBranchDetail,
		refreshMemoryCollections,
		refreshCollectionMemories,
		refreshMemoryDetail,
		refreshHubPolicy,
		refreshHubPolicyCatalog,
		refreshModelDefaults,
		refreshCatalogs
	]);
	(0, react.useEffect)(() => {
		if (view.kind === "hub") {
			refreshHub();
			refreshLaunchSets();
			refreshTools();
		} else if (view.kind === "sets" || view.kind === "topic") {
			refreshHub();
			refreshLaunchSets();
		} else if (view.kind === "branches") refreshBranches();
		else if (view.kind === "branch-detail") refreshBranchDetail(view.id);
		else if (view.kind === "memories") refreshMemoryCollections();
		else if (view.kind === "memory-collection") refreshCollectionMemories(view.id);
		else if (view.kind === "memory-detail") refreshMemoryDetail(view.id);
		else if (view.kind === "tools") {
			refreshTools();
			refreshHub();
		} else if (view.kind === "settings") {
			refreshHubPolicy();
			refreshModelDefaults();
			refreshCatalogs();
		}
	}, [
		view,
		refreshHub,
		refreshLaunchSets,
		refreshBranches,
		refreshBranchDetail,
		refreshMemoryCollections,
		refreshCollectionMemories,
		refreshMemoryDetail,
		refreshTools,
		refreshHubPolicy,
		refreshModelDefaults,
		refreshCatalogs
	]);
	const lastFocusRefreshRef = (0, react.useRef)(0);
	(0, react.useEffect)(() => {
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const trigger = () => {
			if (document.hidden) return;
			const now = Date.now();
			if (now - lastFocusRefreshRef.current < 2500) return;
			lastFocusRefreshRef.current = now;
			refreshCurrentView(true);
		};
		window.addEventListener("focus", trigger);
		document.addEventListener("visibilitychange", trigger);
		return () => {
			window.removeEventListener("focus", trigger);
			document.removeEventListener("visibilitychange", trigger);
		};
	}, [refreshCurrentView]);
	(0, react.useEffect)(() => {
		const show = (incoming) => {
			setView({ kind: "hub" });
			setReceipt(incoming);
			refreshHub();
		};
		const unsubscribe = subscribeHubReceipt(show);
		const pending = takePendingHubReceipt();
		if (pending) show(pending);
		return unsubscribe;
	}, [refreshHub]);
	(0, react.useEffect)(() => {
		const navigate = (target) => {
			setView({ kind: target });
		};
		const unsubscribe = subscribePanelNav(navigate);
		const pendingTarget = takePendingPanelNav();
		if (pendingTarget) navigate(pendingTarget);
		return unsubscribe;
	}, []);
	const loadChat = (0, react.useCallback)(async (id) => {
		try {
			const [data, branches] = await Promise.all([api.readSessionMessages(id, 80), cwd ? api.listHubBranches(cwd, id).then((rows) => rows, () => []) : Promise.resolve([])]);
			setChatData(data);
			setChatBranches(branches);
			setChatError(void 0);
		} catch (loadError) {
			setChatError(`${t("error.load")}: ${String(loadError instanceof Error ? loadError.message : loadError)}`);
		}
	}, [
		api,
		cwd,
		t
	]);
	const openChat = (0, react.useCallback)((id, returnTo) => {
		setChatData(void 0);
		setChatDraft("");
		setChatError(void 0);
		switchView({
			kind: "chat",
			id,
			...returnTo ? { returnTo } : {}
		});
	}, [switchView]);
	const toggleDispatch = (0, react.useCallback)((dispatchId) => {
		setExpandedDispatches((prev) => {
			const next = new Set(prev);
			if (next.has(dispatchId)) next.delete(dispatchId);
			else next.add(dispatchId);
			return next;
		});
	}, []);
	const openBranchDetail = (0, react.useCallback)((id, returnTo) => {
		setBranchDetail(void 0);
		setBranchDetailLoading(true);
		setExpandedDispatches(/* @__PURE__ */ new Set());
		setResumeModel("");
		setIgnoreConfirm(void 0);
		switchView({
			kind: "branch-detail",
			id,
			...returnTo ? { returnTo } : {}
		});
	}, [switchView]);
	const selectHub = (0, react.useCallback)((id) => {
		switchView({
			kind: "hub",
			id
		});
	}, [switchView]);
	(0, react.useEffect)(() => {
		if (view.kind !== "chat") return;
		const id = view.id;
		loadChat(id);
		const timer = setInterval(() => {
			if (typeof document === "undefined" || !document.hidden) loadChat(id);
		}, 2500);
		return () => clearInterval(timer);
	}, [loadChat, view]);
	const sendChat = async (id) => {
		const text = chatDraft.trim();
		if (!text) return;
		setChatSending(true);
		setChatError(void 0);
		try {
			const result = await api.sendSessionMessage(id, text);
			if (result.status === "ok") {
				setChatDraft("");
				await loadChat(id);
			} else setChatError(result.message);
		} catch (sendError) {
			setChatError(`${t("error.generic")}: ${String(sendError instanceof Error ? sendError.message : sendError)}`);
		} finally {
			setChatSending(false);
		}
	};
	const openTitleEditor = (targetSessionId, current, kind) => {
		setTitleEditor({
			sessionId: targetSessionId,
			current,
			kind
		});
		setTitleDraft(current);
		setTitleError("");
	};
	const refreshAfterTitle = () => {
		refreshHub();
		if (view.kind === "chat") loadChat(view.id);
		if (view.kind === "branch-detail") refreshBranchDetail(view.id);
	};
	const saveTitle = async () => {
		if (!titleEditor) return;
		const value = titleDraft.trim();
		const bytes = titleBytes(value);
		if (!value) {
			setTitleError(t("title.empty"));
			return;
		}
		if (bytes > 80) {
			setTitleError(t("title.bytes.over", { bytes }));
			return;
		}
		setTitleBusy(true);
		setTitleError("");
		try {
			const result = await api.renameSessionTitle(cwd, titleEditor.sessionId, value);
			if (result.status !== "ok") {
				setTitleError(result.message);
				return;
			}
			setNotice(result.message);
			setTitleEditor(void 0);
			refreshAfterTitle();
		} catch (actionError) {
			setTitleError(t("title.failed", { message: String(actionError instanceof Error ? actionError.message : actionError) }));
		} finally {
			setTitleBusy(false);
		}
	};
	const resetTitle = async (targetSessionId) => {
		if (!(typeof window === "undefined" || typeof window.confirm !== "function" || window.confirm(t("title.reset.confirm")))) return;
		setNotice(void 0);
		setError(void 0);
		try {
			const result = await api.resetSessionTitle(cwd, targetSessionId);
			if (result.status === "ok") {
				setNotice(result.message);
				refreshAfterTitle();
			} else setError(result.message);
		} catch (actionError) {
			setError(t("title.failed", { message: String(actionError instanceof Error ? actionError.message : actionError) }));
		}
	};
	const repairTitle = async (targetSessionId) => {
		setNotice(void 0);
		setError(void 0);
		try {
			const result = await api.repairSessionTitle(cwd, targetSessionId);
			if (result.status === "ok") {
				setNotice(result.message);
				if (!result.needsOpen) refreshAfterTitle();
			} else setError(result.message);
		} catch (actionError) {
			setError(t("title.failed", { message: String(actionError instanceof Error ? actionError.message : actionError) }));
		}
	};
	(0, react.useEffect)(() => {
		refreshCatalogs();
	}, [refreshCatalogs]);
	const launchCwd = cwd;
	const launchCreateSet = async () => {
		const title = launchNewTitle.trim();
		if (!title || !launchCwd) return;
		setError(void 0);
		try {
			const created = await api.createTopicSet(launchCwd, title);
			if (created.status !== "ok" || !created.id) {
				setError(created.message);
				return;
			}
			const id = created.id;
			setLaunchNewTitle("");
			const rows = await api.loadTopicSets(launchCwd);
			setLaunchSets(rows);
			setLaunchSelected((current) => current.includes(id) ? current : [...current, id]);
			const createdRow = rows.find((row) => row.id === id);
			setCreatedSet(createdRow ? {
				title: createdRow.title,
				tags: createdRow.tags
			} : {
				title: created.message,
				tags: []
			});
			refreshHub();
		} catch (createError) {
			setError(`${t("error.generic")}: ${String(createError instanceof Error ? createError.message : createError)}`);
		}
	};
	const createHubNow = (0, react.useCallback)(async () => {
		if (!launchCwd) {
			setError(t("launch.needWorkspace"));
			return;
		}
		setLaunching(true);
		setError(void 0);
		setNotice(void 0);
		try {
			const result = await api.createHubSession(launchCwd, launchWorkspaceId ? { workspaceId: launchWorkspaceId } : {}, "");
			if (result.status === "ok" && result.id) {
				setView({ kind: "hub" });
				setReceipt({
					id: result.id,
					message: result.message,
					kind: "hub"
				});
				setComposerText("");
				refreshHub();
			} else setError(result.message);
		} catch (createError) {
			setError(`${t("error.generic")}: ${String(createError instanceof Error ? createError.message : createError)}`);
		} finally {
			setLaunching(false);
		}
	}, [
		api,
		launchCwd,
		launchWorkspaceId,
		refreshHub,
		t
	]);
	const startLaunch = async (mode = "chat") => {
		if (!launchCwd) {
			setError(t("launch.needWorkspace"));
			return;
		}
		const text = composerText.trim();
		if (mode === "chat" && !text) return;
		setLaunching(true);
		setError(void 0);
		setNotice(void 0);
		try {
			const options = launchWorkspaceId ? { workspaceId: launchWorkspaceId } : {};
			if (launchPreset) options.agentPreset = launchPreset;
			if (launchModel) {
				const slash = launchModel.indexOf("/");
				if (slash > 0) options.model = {
					provider: launchModel.slice(0, slash),
					model: launchModel.slice(slash + 1)
				};
			}
			if (launchPermission) options.permission = launchPermission;
			const ids = launchSelected;
			const opening = mode === "chat" ? text : "";
			const result = ids.length > 0 ? await api.createTopicSetSession(launchCwd, ids, options, opening) : await api.createHubSession(launchCwd, options, opening);
			if (result.status === "ok" && result.id) {
				setComposerText("");
				setReceipt({
					id: result.id,
					message: result.message,
					kind: ids.length > 0 ? "sets" : "hub"
				});
				refreshHub();
			} else setError(result.message);
		} catch (launchError) {
			setError(`${t("error.generic")}: ${String(launchError instanceof Error ? launchError.message : launchError)}`);
		} finally {
			setLaunching(false);
		}
	};
	const filteredBranchRows = (0, react.useMemo)(() => {
		const needle = branchQuery.trim().toLowerCase();
		return allBranches.filter((row) => {
			if (branchFilter && row.topicSetId !== branchFilter) return false;
			if (!needle) return true;
			return [
				row.title,
				row.branchSessionId,
				row.topicSetTitle ?? "",
				...row.tags ?? []
			].join(" ").toLowerCase().includes(needle);
		});
	}, [
		allBranches,
		branchFilter,
		branchQuery
	]);
	const filteredSets = (0, react.useMemo)(() => {
		const needle = setsQuery.trim().toLowerCase();
		const rows = hub?.topicSets ?? [];
		if (!needle) return rows;
		const inIndex = (topicSet) => topicSet.title.toLowerCase().includes(needle) || topicSet.tags.some((tag) => tag.toLowerCase().includes(needle));
		return [...rows.filter(inIndex), ...rows.filter((topicSet) => !inIndex(topicSet) && topicSet.summary.toLowerCase().includes(needle))];
	}, [hub, setsQuery]);
	const filteredCollections = (0, react.useMemo)(() => {
		const needle = memoryQuery.trim().toLowerCase();
		if (!needle) return memoryCollections;
		return memoryCollections.filter((collection) => collection.title.toLowerCase().includes(needle) || collection.tags.some((tag) => tag.toLowerCase().includes(needle)));
	}, [memoryCollections, memoryQuery]);
	const currentTopicSet = view.kind === "topic" ? hub?.topicSets.find((topicSet) => topicSet.id === view.id) : void 0;
	const currentCollection = view.kind === "memory-collection" ? memoryCollections.find((collection) => collection.id === view.id) : void 0;
	const run = async (action, after) => {
		await runSingleFlight(busyLockRef, async () => {
			setBusy(true);
			setNotice(void 0);
			setError(void 0);
			try {
				const result = await action();
				if (result === true) {
					setNotice(t("ok.saved"));
					await after?.();
					return;
				}
				if (result && result.status === "ok") {
					setNotice(result.message);
					api.invalidateBadges();
					await after?.();
				} else if (result) setError(result.message);
			} catch (actionError) {
				setError(`${t("error.generic")}: ${String(actionError instanceof Error ? actionError.message : actionError)}`);
			} finally {
				setBusy(false);
			}
		});
	};
	const tabActive = (kind) => {
		if (view.kind === kind) return true;
		if (kind === "hub") return view.kind === "chat" && view.returnTo?.kind !== "branch-detail";
		if (kind === "sets") return view.kind === "topic";
		if (kind === "branches") return view.kind === "branch-detail" || view.kind === "chat" && view.returnTo?.kind === "branch-detail";
		if (kind === "memories") return view.kind === "memory-collection" || view.kind === "memory-detail";
		return false;
	};
	const tabProps = (kind) => ({
		"data-active": String(tabActive(kind)),
		className: "sm-tab",
		onClick: () => switchView(kind === "hub" ? { kind: "hub" } : kind === "sets" ? { kind: "sets" } : kind === "branches" ? { kind: "branches" } : kind === "memories" ? { kind: "memories" } : kind === "settings" ? { kind: "settings" } : { kind: "tools" })
	});
	const requestIgnoreFailure = (0, react.useCallback)((branchSessionId) => {
		setIgnoreConfirm(branchSessionId);
		setNotice(void 0);
		setError(void 0);
	}, []);
	const cancelIgnoreFailure = (0, react.useCallback)(() => {
		setIgnoreConfirm(void 0);
	}, []);
	const ignoreBranchFailureAction = (branchSessionId) => {
		setIgnoreConfirm(void 0);
		run(async () => api.ignoreBranchFailure(cwd, branchSessionId), async () => {
			const tasks = [refreshBranches(), refreshHub()];
			if (view.kind === "branch-detail" && view.id === branchSessionId) tasks.push(refreshBranchDetail(branchSessionId));
			await Promise.all(tasks);
		});
	};
	const wsOptions = workspaces.map((workspace) => ({
		key: workspaceIdentityOf(workspace),
		path: workspace.path,
		label: workspace.title || workspace.path
	}));
	if (cwd && !wsOptions.some((option) => option.path === cwd)) wsOptions.unshift({
		key: cwd,
		path: cwd,
		label: cwd
	});
	const selectedWorkspaceKey = resolveSelectedWorkspaceKey(wsOptions, workspaceId, cwd);
	const currentHubRow = activeHubId ? hubs.find((row) => row.sessionId === activeHubId) : void 0;
	const hubView = renderHubTab({
		t,
		sessionId: activeHubId,
		isSelectedFromRail: view.kind === "hub" && Boolean(view.id && view.id !== sessionId),
		workspaces,
		launchCwd,
		launchWorkspaceKey: selectedWorkspaceKey,
		changeWorkspace,
		presets,
		catalog,
		permissions,
		launchPreset,
		setLaunchPreset,
		launchModel,
		setLaunchModel,
		launchPermission,
		setLaunchPermission,
		launchSets,
		launchSelected,
		toggleLaunchSet: (id) => setLaunchSelected((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]),
		showNewSet,
		toggleShowNewSet: () => setShowNewSet((value) => !value),
		launchNewTitle,
		setLaunchNewTitle,
		onLaunchCreateSet: () => {
			launchCreateSet();
		},
		createdSet,
		composerText,
		setComposerText,
		launching,
		onStartLaunch: (mode) => {
			startLaunch(mode);
		},
		receipt,
		onOpenSession: (id) => api.openSession(id),
		onDismissReceipt: () => setReceipt(void 0),
		hubBranches,
		onOpenBranch: (id) => openBranchDetail(id, view),
		onBrowseHubChat: (id) => openChat(id, view),
		currentHubRow,
		onRefreshHub: () => {
			refreshHub();
		},
		onOpenTitleEditor: openTitleEditor,
		onResetTitle: (id) => {
			resetTitle(id);
		},
		onRepairTitle: (id) => {
			repairTitle(id);
		},
		busy,
		ignoreConfirmId: ignoreConfirm,
		onIgnoreRequest: requestIgnoreFailure,
		onIgnoreCancel: cancelIgnoreFailure,
		onIgnoreBranchFailure: ignoreBranchFailureAction
	});
	const branchesView = [
		(0, react.createElement)("div", {
			key: "filters",
			className: "sm-toolbar"
		}, (0, react.createElement)("label", {
			key: "set",
			className: "sm-opt"
		}, (0, react.createElement)("span", {
			key: "text",
			className: "sm-opt-label"
		}, t("hub.allBranches.filter")), (0, react.createElement)("select", {
			key: "select",
			className: "sm-opt-select",
			value: branchFilter,
			onChange: (event) => setBranchFilter(event.target.value)
		}, (0, react.createElement)("option", {
			key: "all",
			value: ""
		}, t("hub.allBranches.allSets")), allSets.map((topicSet) => (0, react.createElement)("option", {
			key: topicSet.id,
			value: topicSet.id
		}, topicSet.title)))), (0, react.createElement)("input", {
			key: "search",
			className: "sm-input",
			value: branchQuery,
			placeholder: t("branches.search"),
			onChange: (event) => setBranchQuery(event.target.value)
		}), branchFilter || branchQuery ? (0, react.createElement)(Button, {
			key: "clear",
			label: t("sets.clear"),
			onClick: () => {
				setBranchFilter("");
				setBranchQuery("");
			}
		}) : null, (0, react.createElement)(Button, {
			key: "refresh",
			label: t("hub.refresh"),
			onClick: () => {
				refreshBranches();
			}
		})),
		(0, react.createElement)("div", {
			key: "stats",
			className: "sm-stats-line"
		}, (0, react.createElement)("span", { key: "count" }, t("branches.stats", {
			shown: filteredBranchRows.length,
			loaded: allBranches.length
		}), allBranches.length >= 100 ? ` ${t("branches.stats.capped", { limit: 100 })}` : "")),
		(0, react.createElement)("div", {
			key: "list",
			className: "sm-list"
		}, filteredBranchRows.length === 0 ? (0, react.createElement)(EmptyState, {
			key: "empty",
			label: t("hub.allBranches.empty"),
			hint: t("hub.allBranches.hint")
		}) : filteredBranchRows.map((row) => (0, react.createElement)("div", {
			key: row.branchSessionId,
			className: "sm-item",
			title: `${row.title} · ${row.branchSessionId}`,
			...clickableRowProps(() => openBranchDetail(row.branchSessionId, { kind: "branches" }))
		}, (0, react.createElement)("div", {
			key: "row",
			className: "sm-row"
		}, (0, react.createElement)("span", {
			key: "title",
			className: "sm-title"
		}, row.title), (0, react.createElement)("span", {
			key: "state",
			className: "sm-badge",
			"data-state": row.status
		}, t(branchStatusKey(row.status))), row.sealed ? (0, react.createElement)("span", {
			key: "sealed",
			className: "sm-badge",
			"data-tone": "warn",
			title: t("branch.sealed.tip")
		}, t("branch.sealed")) : null, row.shared ? (0, react.createElement)("span", {
			key: "shared",
			className: "sm-badge",
			"data-tone": "accent",
			title: row.hubs.join(", ")
		}, t("branches.shared", { count: row.hubs.length - 1 })) : null, row.groupId ? (0, react.createElement)("span", {
			key: "grp",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("branches.group")) : null), (0, react.createElement)("div", {
			key: "meta",
			className: "sm-row-between"
		}, (0, react.createElement)("span", {
			key: "info",
			className: "sm-sub"
		}, `${row.topicSetTitle ? t("branches.set", { title: row.topicSetTitle }) : t("branches.noSet")} · ${branchAgo(row.lastActivityAt, t)} · ${t("branches.dispatches", { count: row.dispatches })}`), (0, react.createElement)("span", {
			key: "id",
			className: "sm-id-mono"
		}, row.branchSessionId.slice(-12))), row.tags && row.tags.length > 0 ? tagChips(row.tags) : null, (0, react.createElement)("div", {
			key: "title-actions",
			className: "sm-actions"
		}, row.status === "failed" ? ignoreConfirm === row.branchSessionId ? (0, react.createElement)("span", {
			key: "ignore-confirm",
			className: "sm-ignore-confirm",
			onClick: (event) => event.stopPropagation()
		}, (0, react.createElement)("span", {
			key: "text",
			className: "sm-desc"
		}, t("branch.failure.ignore.confirm")), (0, react.createElement)("span", {
			key: "acts",
			className: "sm-actions"
		}, (0, react.createElement)(Button, {
			key: "yes",
			size: "sm",
			variant: "danger",
			label: t("branch.failure.ignore.confirmAction"),
			disabled: busy,
			onClick: () => ignoreBranchFailureAction(row.branchSessionId)
		}), (0, react.createElement)(Button, {
			key: "no",
			size: "sm",
			label: t("memory.cancel"),
			onClick: cancelIgnoreFailure
		}))) : (0, react.createElement)("span", {
			key: "ignore",
			onClick: (event) => event.stopPropagation()
		}, (0, react.createElement)(Button, {
			key: "b",
			size: "sm",
			label: t("branch.failure.ignore"),
			title: t("branch.failure.ignoreTip"),
			disabled: busy,
			onClick: () => requestIgnoreFailure(row.branchSessionId)
		})) : null, (0, react.createElement)("span", {
			key: "rename",
			onClick: (event) => event.stopPropagation()
		}, (0, react.createElement)(Button, {
			key: "b",
			size: "sm",
			label: t("title.rename"),
			onClick: () => openTitleEditor(row.branchSessionId, row.title, "branch")
		})), row.titleState === "user-locked" ? (0, react.createElement)("span", {
			key: "reset",
			onClick: (event) => event.stopPropagation()
		}, (0, react.createElement)(Button, {
			key: "b",
			size: "sm",
			label: t("title.reset"),
			onClick: () => void resetTitle(row.branchSessionId)
		})) : null))))
	];
	const resumeBranchAction = (branchSessionId) => {
		const options = {};
		const failure = branchDetail?.branchSessionId === branchSessionId ? branchDetail.failure : void 0;
		if (resumeModel) {
			const slash = resumeModel.indexOf("/");
			if (slash > 0) {
				options.provider = resumeModel.slice(0, slash);
				options.model = resumeModel.slice(slash + 1);
			}
		} else if (failure && failure.retryable && !mustSwitchModelOf(failure)) options.retrySameModel = true;
		run(async () => api.resumeBranch(cwd, branchSessionId, options), async () => {
			await Promise.all([
				refreshBranchDetail(branchSessionId),
				refreshBranches(),
				refreshHub()
			]);
		});
	};
	const branchDetailView = view.kind === "branch-detail" ? renderBranchDetail({
		t,
		branchSessionId: view.id,
		detail: branchDetail,
		loading: branchDetailLoading,
		busy,
		catalog,
		resumeModel,
		setResumeModel,
		onRefreshCatalogs: () => {
			refreshCatalogs();
		},
		ignoreConfirm: ignoreConfirm === view.id,
		onIgnoreRequest: () => requestIgnoreFailure(view.id),
		onIgnoreCancel: cancelIgnoreFailure,
		onBack: () => {
			setBranchDetail(void 0);
			setBranchDetailLoading(false);
			setIgnoreConfirm(void 0);
			switchView(view.returnTo ?? { kind: "branches" });
		},
		onRefresh: () => {
			refreshBranchDetail(view.id);
		},
		onBrowseFull: (id) => api.openNativeBranch(id),
		onOpenDsh: (id) => api.openSession(id),
		onOpenTopic: (topicSetId) => switchView({
			kind: "topic",
			id: topicSetId
		}),
		onRename: (id, title) => openTitleEditor(id, title, "branch"),
		onResetTitle: (id) => {
			resetTitle(id);
		},
		onResumeBranch: resumeBranchAction,
		onIgnoreFailure: ignoreBranchFailureAction,
		expandedDispatches,
		onToggleDispatch: toggleDispatch
	}) : null;
	const setsView = renderSetsTab({
		t,
		setsQuery,
		setSetsQuery,
		filteredSets,
		totalSets: hub?.topicSets.length ?? 0,
		onRefresh: () => {
			refreshHub();
			refreshLaunchSets();
		},
		onOpenTopic: (id) => {
			switchView({
				kind: "topic",
				id
			});
			setSummaryDraft(void 0);
			setSummaryTagsDraft(void 0);
			setReply("");
		}
	});
	const topicView = renderTopicDetail({
		t,
		topicSet: currentTopicSet,
		reply,
		setReply,
		summaryDraft,
		setSummaryDraft,
		summaryTagsDraft,
		setSummaryTagsDraft,
		onBack: () => switchView({ kind: "sets" }),
		onOpenBranch: (branchSessionId) => openBranchDetail(branchSessionId, view),
		onSelectHub: selectHub,
		onSendFollowup: (id, text) => {
			run(async () => api.followupTopicSet(cwd, id, text), async () => {
				setReply("");
				await refreshHub();
			});
		},
		onSaveSummary: (id, summary, tags) => {
			run(async () => api.updateTopicSetSummary(id, summary, tags), async () => {
				setSummaryDraft(void 0);
				setSummaryTagsDraft(void 0);
				await Promise.all([refreshHub(), refreshLaunchSets()]);
			});
		}
	});
	const memoriesView = renderMemoriesTab({
		t,
		layout: memoryLayout,
		onLayoutChange: changeMemoryLayout,
		memoryQuery,
		setMemoryQuery,
		filteredCollections,
		onRefreshCollections: () => {
			refreshMemoryCollections();
			refreshHub();
		},
		onOpenCollection: (id) => switchView({
			kind: "memory-collection",
			id
		})
	});
	const memoryCollectionView = renderMemoryCollection({
		t,
		layout: memoryLayout,
		onLayoutChange: changeMemoryLayout,
		collectionId: view.kind === "memory-collection" ? view.id : "",
		collectionTitle: currentCollection?.title,
		query,
		setQuery,
		memories: collectionMemories,
		confirmDeleteMemory,
		setConfirmDeleteMemory,
		onBack: () => switchView({ kind: "memories" }),
		onRefresh: () => {
			if (view.kind === "memory-collection") refreshCollectionMemories(view.id);
		},
		onOpenDetail: openMemoryDetail,
		onOpenSession: (id) => api.openSession(id),
		onEdit: (draft) => setEditingMemory(draft),
		onToggleStatus: (id, nextStatus) => {
			run(async () => api.setMemoryStatus(cwd, id, nextStatus), async () => {
				await refreshMemoryViews();
			});
		},
		onDelete: (id) => {
			run(async () => api.deleteMemory(cwd, id), async () => {
				setConfirmDeleteMemory(void 0);
				await refreshMemoryViews();
			});
		}
	});
	const memoryDetailView = renderMemoryDetail({
		t,
		detail: memoryDetail,
		query,
		expandedVersion,
		setExpandedVersion,
		confirmDeleteMemory,
		setConfirmDeleteMemory,
		onBack: backFromMemoryDetail,
		onEdit: (draft) => setEditingMemory(draft),
		onToggleStatus: (id, nextStatus) => {
			run(async () => api.setMemoryStatus(cwd, id, nextStatus), async () => {
				await refreshMemoryViews();
			});
		},
		onDelete: (id, collectionId) => {
			run(async () => api.deleteMemory(cwd, id), async () => {
				setConfirmDeleteMemory(void 0);
				setView({
					kind: "memory-collection",
					id: collectionId
				});
				await Promise.all([
					refreshMemoryCollections(),
					refreshCollectionMemories(collectionId),
					refreshHub()
				]);
			});
		}
	});
	const hubPolicySelected = (name, prefix = false) => {
		if (!hubPolicyDraft) return false;
		return prefix ? hubPolicyDraft.prefixes.includes(name) : hubPolicyDraft.tools.includes(name);
	};
	const hubPolicyToggle = (name, prefix = false) => {
		if (!hubPolicyDraft) return;
		if (prefix) {
			const has = hubPolicyDraft.prefixes.includes(name);
			setHubPolicyDraft({
				...hubPolicyDraft,
				prefixes: has ? hubPolicyDraft.prefixes.filter((entry) => entry !== name) : [...hubPolicyDraft.prefixes, name]
			});
			return;
		}
		const has = hubPolicyDraft.tools.includes(name);
		setHubPolicyDraft({
			...hubPolicyDraft,
			tools: has ? hubPolicyDraft.tools.filter((entry) => entry !== name) : [...hubPolicyDraft.tools, name]
		});
	};
	const hubPolicyAddCustom = () => {
		const name = hubPolicyCustom.trim();
		if (!name || !hubPolicyDraft) return;
		if (!hubPolicyDraft.tools.includes(name)) setHubPolicyDraft({
			...hubPolicyDraft,
			tools: [...hubPolicyDraft.tools, name]
		});
		setHubPolicyCustom("");
	};
	const hubPolicyPrefixCovered = (name) => Boolean(hubPolicyDraft && !hubPolicyDraft.tools.includes(name) && hubPolicyDraft.prefixes.some((prefix) => prefix.length > 0 && name.startsWith(prefix)));
	const hubPolicyGroupLabel = (group) => {
		if (group.id === "stale") return t("hubPolicy.group.stale");
		if (group.id === "source:supermemory") return t("hubPolicy.source.supermemory");
		if (group.id === "source:composite") return t("hubPolicy.source.composite");
		if (group.id === "source:schedule") return t("hubPolicy.source.schedule");
		if (group.id === "source:session") return t("hubPolicy.source.session");
		if (group.id === "source:host-session") return t("hubPolicy.source.hostSession");
		if (group.id === "source:host") return t("hubPolicy.source.host");
		if (group.id.startsWith("source:mcp:")) return t("hubPolicy.source.mcp", { server: group.id.slice(11) });
		return group.label;
	};
	const hubPolicyCount = hubPolicyDraft ? hubPolicyDraft.tools.length + hubPolicyDraft.prefixes.length : 0;
	const hubPolicyNeedle = hubPolicyQuery.trim().toLowerCase();
	const hubPolicyFiltered = (hubPolicy?.catalog ?? []).map((group) => {
		const label = hubPolicyGroupLabel(group);
		return {
			group,
			items: hubPolicyNeedle.length > 0 && (label.toLowerCase().includes(hubPolicyNeedle) || group.label.toLowerCase().includes(hubPolicyNeedle)) ? group.items : group.items.filter((item) => hubPolicyNeedle.length === 0 || item.name.toLowerCase().includes(hubPolicyNeedle) || (item.description ?? "").toLowerCase().includes(hubPolicyNeedle))
		};
	}).filter((row) => row.items.length > 0);
	const toggleHubPolicyGroup = (id) => {
		setHubPolicyCollapsed((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]);
	};
	const hubPolicyDirty = Boolean(hubPolicy && hubPolicyDraft && ([...hubPolicy.tools].sort().join("\0") !== [...hubPolicyDraft.tools].sort().join("\0") || [...hubPolicy.prefixes].sort().join("\0") !== [...hubPolicyDraft.prefixes].sort().join("\0")));
	const cleanHubPolicyStale = () => void run(async () => {
		if (!hubPolicyDraft) return {
			status: "error",
			message: t("hubPolicy.loading")
		};
		const saved = await api.setHubPolicy(cwd, {
			tools: hubPolicyDraft.tools,
			prefixes: hubPolicyDraft.prefixes
		});
		if (saved.status !== "ok") return saved;
		return api.cleanupStaleHubPolicy(cwd);
	}, async () => {
		await refreshHubPolicy();
	});
	const hubPolicySwitch = (entry) => {
		const locked = entry.locked === true || (hubPolicy?.locked ?? []).includes(entry.name);
		const prefixCovered = !locked && entry.prefix !== true && hubPolicyPrefixCovered(entry.name);
		const checked = locked || prefixCovered || hubPolicySelected(entry.name, entry.prefix === true);
		const disabled = locked || prefixCovered;
		const title = locked ? t("hubPolicy.locked.tip") : prefixCovered ? t("hubPolicy.viaPrefix.tip") : entry.risk === true ? t("hubPolicy.risk.tip") : entry.description;
		return (0, react.createElement)("label", {
			key: `${entry.source}:${entry.name}`,
			className: "sm-policy-row",
			"data-locked": String(disabled),
			title
		}, (0, react.createElement)("input", {
			key: "box",
			type: "checkbox",
			checked,
			disabled,
			onChange: () => hubPolicyToggle(entry.name, entry.prefix === true)
		}), (0, react.createElement)("div", {
			key: "main",
			className: "sm-policy-main"
		}, (0, react.createElement)("div", {
			key: "top",
			className: "sm-row"
		}, (0, react.createElement)("span", {
			key: "name",
			className: "sm-policy-name"
		}, entry.prefix === true ? `${entry.name}*` : entry.name), locked ? (0, react.createElement)("span", {
			key: "lock",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("hubPolicy.locked")) : null, entry.noteKey === "capabilityDoc" ? (0, react.createElement)("span", {
			key: "capdoc",
			className: "sm-badge",
			"data-tone": "success",
			title: t("hubPolicy.note.capabilityDoc.tip")
		}, t("hubPolicy.note.capabilityDoc")) : null, entry.noteKey === "capabilityExecDenied" ? (0, react.createElement)("span", {
			key: "capexec",
			className: "sm-badge",
			"data-tone": "danger",
			title: t("hubPolicy.note.capabilityExecDenied.tip")
		}, t("hubPolicy.note.capabilityExecDenied")) : null, entry.noteKey === "sessionReadonly" ? (0, react.createElement)("span", {
			key: "sessionro",
			className: "sm-badge",
			"data-tone": "success",
			title: t("hubPolicy.note.sessionReadonly.tip")
		}, t("hubPolicy.note.sessionReadonly")) : null, prefixCovered ? (0, react.createElement)("span", {
			key: "prefix",
			className: "sm-badge",
			"data-tone": "accent"
		}, t("hubPolicy.viaPrefix")) : null, entry.risk === true ? (0, react.createElement)("span", {
			key: "risk",
			className: "sm-badge",
			"data-tone": "warn"
		}, t("hubPolicy.risk")) : null, entry.synthetic === true ? (0, react.createElement)("span", {
			key: "synthetic",
			className: "sm-badge",
			title: t("hubPolicy.synthetic.tip")
		}, t("hubPolicy.synthetic")) : null, entry.stale === true ? (0, react.createElement)("span", {
			key: "stale",
			className: "sm-badge",
			"data-tone": "danger"
		}, t("hubPolicy.stale.badge")) : null), entry.noteKey === "pluginManager" && !locked ? (0, react.createElement)("div", {
			key: "note",
			className: "sm-sub"
		}, t("hubPolicy.note.pluginManager")) : null, entry.description ? (0, react.createElement)("div", {
			key: "desc",
			className: "sm-desc"
		}, entry.description) : null));
	};
	const hubPolicyGroupCard = (group, items) => {
		const collapsed = hubPolicyCollapsed.includes(group.id);
		const enabled = group.items.filter((item) => item.locked === true || hubPolicySelected(item.name, item.prefix === true) || item.prefix !== true && hubPolicyPrefixCovered(item.name)).length;
		const isStale = group.kind === "stale";
		return (0, react.createElement)("div", {
			key: group.id,
			className: "sm-card sm-form-col"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-row-between"
		}, (0, react.createElement)("div", {
			key: "left",
			className: "sm-row"
		}, (0, react.createElement)("button", {
			key: "chev",
			type: "button",
			className: "sm-chevbtn",
			title: collapsed ? t("hubPolicy.group.expand") : t("hubPolicy.group.collapse"),
			onClick: () => toggleHubPolicyGroup(group.id)
		}, collapsed ? "▸" : "▾"), (0, react.createElement)("h3", { key: "title" }, hubPolicyGroupLabel(group)), group.inferred ? (0, react.createElement)("span", {
			key: "inferred",
			className: "sm-badge",
			title: t("hubPolicy.inferred.tip")
		}, t("hubPolicy.inferred")) : null, group.synthetic === true ? (0, react.createElement)("span", {
			key: "synthetic",
			className: "sm-badge",
			title: t("hubPolicy.synthetic.tip")
		}, t("hubPolicy.synthetic")) : null), (0, react.createElement)("div", {
			key: "right",
			className: "sm-row"
		}, (0, react.createElement)("span", {
			key: "count",
			className: "sm-badge"
		}, hubPolicyNeedle.length > 0 ? t("hubPolicy.group.match", {
			count: items.length,
			total: group.total
		}) : t("hubPolicy.group.count", { count: group.total })), (0, react.createElement)("span", {
			key: "enabled",
			className: "sm-badge",
			"data-tone": enabled > 0 ? "accent" : void 0
		}, t("hubPolicy.group.enabled", { enabled })), isStale ? (0, react.createElement)(Button, {
			key: "clean",
			size: "sm",
			variant: "danger",
			label: t("hubPolicy.stale.clean", { count: group.items.length }),
			title: t("hubPolicy.stale.tip"),
			disabled: busy || group.items.every((item) => item.locked === true),
			onClick: () => cleanHubPolicyStale()
		}) : null)), group.hint && !collapsed ? (0, react.createElement)("div", {
			key: "hint",
			className: "sm-muted"
		}, group.hint) : null, collapsed ? null : (0, react.createElement)("div", {
			key: "rows",
			className: "sm-list"
		}, items.map(hubPolicySwitch)));
	};
	const hubPolicyView = !hubPolicy || !hubPolicyDraft ? (0, react.createElement)(EmptyState, {
		key: "loading",
		label: t("hubPolicy.loading"),
		hint: t("hubPolicy.loading.hint")
	}) : (0, react.createElement)("div", {
		key: "hp",
		className: "sm-list"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-card sm-form-col"
	}, (0, react.createElement)("div", {
		key: "line",
		className: "sm-row-between"
	}, (0, react.createElement)("div", {
		key: "left",
		className: "sm-row"
	}, (0, react.createElement)("span", {
		key: "model",
		className: "sm-title"
	}, t("hubPolicy.model", { count: hubPolicyCount })), (0, react.createElement)("span", {
		key: "source",
		className: "sm-badge",
		"data-tone": hubPolicy.source === "stored" ? "accent" : void 0
	}, hubPolicy.source === "stored" ? t("hubPolicy.source.stored") : t("hubPolicy.source.default")), (0, react.createElement)("span", {
		key: "mode",
		className: "sm-badge",
		"data-tone": hubPolicy.catalogMeta.mode === "fallback" ? "warn" : "success"
	}, hubPolicy.catalogMeta.mode === "fallback" ? t("hubPolicy.catalog.fallback") : t("hubPolicy.catalog.dynamic")), hubPolicyDirty ? (0, react.createElement)("span", {
		key: "dirty",
		className: "sm-badge",
		"data-tone": "warn"
	}, t("hubPolicy.dirty")) : null), (0, react.createElement)("div", {
		key: "actions",
		className: "sm-row"
	}, (0, react.createElement)(Button, {
		key: "reset",
		size: "sm",
		label: t("hubPolicy.reset"),
		disabled: busy,
		onClick: () => void run(async () => api.setHubPolicy(cwd, { reset: true }), async () => {
			await refreshHubPolicy();
		})
	}), (0, react.createElement)(Button, {
		key: "save",
		size: "sm",
		variant: "primary",
		label: t("hubPolicy.save"),
		disabled: busy,
		onClick: () => void run(async () => api.setHubPolicy(cwd, {
			tools: hubPolicyDraft.tools,
			prefixes: hubPolicyDraft.prefixes
		}), async () => {
			await refreshHubPolicy();
		})
	}))), (0, react.createElement)("div", {
		key: "meta",
		className: "sm-muted"
	}, t("hubPolicy.catalog.meta", {
		tools: hubPolicy.catalogMeta.toolCount,
		groups: hubPolicy.catalogMeta.groupCount
	}), hubPolicy.catalogMeta.syntheticCount > 0 ? " · " + t("hubPolicy.catalog.synthetic", { count: hubPolicy.catalogMeta.syntheticCount }) : "", " · ", t("hubPolicy.lastRefresh", { time: fmtTime(hubPolicy.catalogMeta.generatedAt) })), hubPolicy.catalogMeta.warning ? (0, react.createElement)("div", {
		key: "warning",
		className: "sm-warnbox"
	}, hubPolicy.catalogMeta.warning) : null, (0, react.createElement)("div", {
		key: "hint",
		className: "sm-desc"
	}, t("hubPolicy.hint")), (0, react.createElement)("div", {
		key: "search",
		className: "sm-toolbar"
	}, (0, react.createElement)("input", {
		key: "searchInput",
		className: "sm-input",
		value: hubPolicyQuery,
		placeholder: t("hubPolicy.search.placeholder"),
		onChange: (event) => setHubPolicyQuery(event.target.value)
	}), hubPolicyQuery ? (0, react.createElement)(Button, {
		key: "clearSearch",
		label: t("sets.clear"),
		onClick: () => setHubPolicyQuery("")
	}) : null, (0, react.createElement)(Button, {
		key: "refresh",
		label: t("hubPolicy.refresh"),
		onClick: () => void refreshHubPolicyCatalog(true)
	})), (0, react.createElement)("div", {
		key: "add",
		className: "sm-toolbar"
	}, (0, react.createElement)("input", {
		key: "input",
		className: "sm-input",
		value: hubPolicyCustom,
		placeholder: t("hubPolicy.custom.placeholder"),
		onChange: (event) => setHubPolicyCustom(event.target.value),
		onKeyDown: (event) => {
			if (event.key === "Enter") hubPolicyAddCustom();
		}
	}), (0, react.createElement)(Button, {
		key: "addBtn",
		label: t("hubPolicy.custom.add"),
		disabled: !hubPolicyCustom.trim(),
		onClick: () => hubPolicyAddCustom()
	}))), hubPolicyFiltered.length === 0 ? (0, react.createElement)(EmptyState, {
		key: "noMatch",
		label: t("hubPolicy.empty"),
		hint: t("hubPolicy.empty.hint")
	}) : (0, react.createElement)("div", {
		key: "groups",
		className: "sm-list"
	}, hubPolicyFiltered.map((row) => hubPolicyGroupCard(row.group, row.items))));
	const pendingTools = (0, react.useMemo)(() => tools.filter((tool) => tool.kind === "proposal"), [tools]);
	const capabilityItems = (0, react.useMemo)(() => tools.filter((tool) => tool.kind !== "proposal"), [tools]);
	const filteredCapabilityItems = (0, react.useMemo)(() => {
		const needle = toolQuery.trim().toLowerCase();
		return capabilityItems.filter((tool) => {
			const retired = tool.enabled === false || tool.status === "retired";
			if (toolFilter === "capability" && (tool.kind !== "capability" || retired)) return false;
			if (toolFilter === "knowledge" && (tool.kind !== "knowledge" || retired)) return false;
			if (toolFilter === "retired" && !retired) return false;
			if (!needle) return true;
			return [
				tool.title,
				tool.name,
				tool.logicalName ?? "",
				tool.description,
				tool.entry ?? "",
				...tool.tags ?? []
			].join(" ").toLowerCase().includes(needle);
		});
	}, [
		capabilityItems,
		toolFilter,
		toolQuery
	]);
	const filteredPendingTools = (0, react.useMemo)(() => {
		const needle = toolQuery.trim().toLowerCase();
		if (!needle) return pendingTools;
		return pendingTools.filter((tool) => [
			tool.title,
			tool.name,
			tool.logicalName ?? "",
			tool.description,
			...tool.tags ?? []
		].join(" ").toLowerCase().includes(needle));
	}, [pendingTools, toolQuery]);
	const renderToolCard = (tool) => {
		const isProposal = tool.kind === "proposal";
		const isRetired = !isProposal && (tool.enabled === false || tool.status === "retired");
		const isExpanded = expandedTool === tool.id;
		const runCount = tool.runCount ?? tool.useCount ?? 0;
		const loadCount = tool.loadCount ?? 0;
		const refreshToolsAndHub = async () => {
			await Promise.all([refreshTools(), refreshHub()]);
		};
		return (0, react.createElement)("div", {
			key: tool.id,
			className: "sm-item",
			"data-proposal": isProposal ? "true" : void 0,
			"data-retired": isRetired ? "true" : void 0
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-row",
			"data-clickable": "true",
			title: t("tool.detail.toggle"),
			style: { cursor: "pointer" },
			onClick: () => setExpandedTool(isExpanded ? void 0 : tool.id)
		}, (0, react.createElement)("span", {
			key: "caret",
			className: "sm-caret"
		}, isExpanded ? "▾" : "▸"), (0, react.createElement)("span", {
			key: "title",
			className: "sm-title"
		}, tool.title || tool.name), (0, react.createElement)("span", {
			key: "kind",
			className: "sm-badge",
			"data-tone": isProposal ? "warn" : tool.kind === "capability" ? "accent" : void 0
		}, kindLabel(tool.kind, t)), tool.source === "auto" ? (0, react.createElement)("span", {
			key: "auto",
			className: "sm-badge"
		}, t("tool.badge.auto")) : null, tool.entryDraft && !tool.entryVerified ? (0, react.createElement)("span", {
			key: "draft",
			className: "sm-badge",
			"data-tone": "warn"
		}, t("tool.badge.draft")) : null, (0, react.createElement)("span", {
			key: "status",
			className: "sm-badge",
			"data-tone": isProposal ? "warn" : isRetired ? void 0 : "success"
		}, isProposal ? t("tool.status.pending") : isRetired ? t("tool.status.retired") : t("tool.status.active")), tool.kind === "capability" ? (0, react.createElement)("span", {
			key: "live",
			className: "sm-badge",
			"data-tone": tool.live ? "success" : void 0
		}, tool.live ? t("tool.live") : t("tool.offline")) : null), tagChips(tool.tags), editingTool && editingTool.id === tool.id ? (0, react.createElement)("div", {
			key: "edit",
			className: "sm-form-col"
		}, (0, react.createElement)("div", {
			key: "title",
			className: "sm-form-row"
		}, (0, react.createElement)("input", {
			key: "t",
			className: "sm-input",
			value: editingTool.title,
			placeholder: t("memory.title.placeholder"),
			onChange: (event) => setEditingTool({
				...editingTool,
				title: event.target.value
			})
		}), (0, react.createElement)("input", {
			key: "tags",
			className: "sm-input",
			value: editingTool.tags.join("，"),
			placeholder: t("memory.tags.placeholder"),
			onChange: (event) => setEditingTool({
				...editingTool,
				tags: splitTags(event.target.value)
			})
		})), (0, react.createElement)("textarea", {
			key: "input",
			className: "sm-textarea",
			value: editingTool.description,
			onChange: (event) => setEditingTool({
				...editingTool,
				description: event.target.value
			})
		}), (0, react.createElement)("div", { className: "sm-form-label" }, t("tool.body.label")), (0, react.createElement)("textarea", {
			key: "body",
			className: "sm-textarea",
			value: editingTool.body,
			rows: 10,
			placeholder: t("tool.body.placeholder"),
			onChange: (event) => setEditingTool({
				...editingTool,
				body: event.target.value
			})
		}), (0, react.createElement)("div", { className: "sm-actions" }, (0, react.createElement)(Button, {
			key: "save",
			size: "sm",
			variant: "primary",
			label: t("tool.desc.save"),
			disabled: busy,
			onClick: () => void run(async () => api.editTool(tool.id, {
				title: editingTool.title,
				tags: editingTool.tags,
				description: editingTool.description
			}), async () => {
				setEditingTool(void 0);
				await refreshToolsAndHub();
			})
		}), (0, react.createElement)(Button, {
			key: "saveBody",
			size: "sm",
			label: t("tool.body.save"),
			disabled: busy,
			onClick: () => void run(async () => api.editTool(tool.id, { body: editingTool.body }), async () => {
				setEditingTool(void 0);
				await refreshToolsAndHub();
			})
		}), (0, react.createElement)(Button, {
			key: "cancel",
			size: "sm",
			label: t("memory.cancel"),
			onClick: () => setEditingTool(void 0)
		}))) : (0, react.createElement)("div", {
			key: "desc",
			className: "sm-body-text",
			"data-open": isExpanded ? "true" : void 0
		}, tool.description || "—"), !isProposal ? (0, react.createElement)("div", {
			key: "metrics",
			className: "sm-metrics"
		}, (0, react.createElement)("span", {
			key: "runs",
			className: "sm-metric"
		}, t("tool.metric.runs"), (0, react.createElement)("strong", null, String(runCount))), (0, react.createElement)("span", {
			key: "s1",
			className: "sm-metric-sep"
		}, "·"), (0, react.createElement)("span", {
			key: "loads",
			className: "sm-metric"
		}, t("tool.metric.loads"), (0, react.createElement)("strong", null, String(loadCount))), (0, react.createElement)("span", {
			key: "s2",
			className: "sm-metric-sep"
		}, "·"), (0, react.createElement)("span", {
			key: "conv",
			className: "sm-metric"
		}, t("tool.metric.conversion"), (0, react.createElement)("strong", null, fmtPct(tool.loadsToRuns, loadCount > 0))), (0, react.createElement)("span", {
			key: "s3",
			className: "sm-metric-sep"
		}, "·"), (0, react.createElement)("span", {
			key: "succ",
			className: "sm-metric"
		}, t("tool.metric.successRate"), (0, react.createElement)("strong", null, fmtPct(tool.successRate, runCount > 0))), tool.version !== void 0 ? [(0, react.createElement)("span", {
			key: "s4",
			className: "sm-metric-sep"
		}, "·"), (0, react.createElement)("span", {
			key: "ver",
			className: "sm-metric"
		}, t("tool.metric.version"), (0, react.createElement)("strong", null, `v${tool.version}`))] : null, tool.usage?.lastStatus ? [(0, react.createElement)("span", {
			key: "s5",
			className: "sm-metric-sep"
		}, "·"), (0, react.createElement)("span", {
			key: "last",
			className: "sm-metric"
		}, `${t("tool.detail.last")} `, (0, react.createElement)("strong", null, `${tool.usage.lastStatus === "completed" ? t("tool.detail.ok") : t("tool.detail.failed")}${tool.usage.lastDryRun ? `（${t("tool.detail.preview")}）` : ""}`))] : null, tool.entry ? [(0, react.createElement)("span", {
			key: "s6",
			className: "sm-metric-sep"
		}, "·"), (0, react.createElement)("code", {
			key: "entry",
			className: "sm-code"
		}, tool.entry)] : null) : tool.expiresAt !== void 0 ? (0, react.createElement)("div", {
			key: "exp",
			className: "sm-sub"
		}, `${t("tool.detail.expires")}：${fmtTime(tool.expiresAt)}`) : null, isExpanded ? (0, react.createElement)("div", {
			key: "detail",
			className: "sm-detail"
		}, capabilityDetail(tool, t)) : null, !(editingTool && editingTool.id === tool.id) ? (0, react.createElement)("div", {
			key: "actions",
			className: "sm-actions"
		}, isProposal ? (0, react.createElement)(Button, {
			key: "accept",
			size: "sm",
			variant: "primary",
			label: t("tool.accept"),
			disabled: busy,
			onClick: () => void run(async () => api.acceptProposal(cwd, tool.id), refreshToolsAndHub)
		}) : null, isProposal ? (0, react.createElement)(Button, {
			key: "decline",
			size: "sm",
			label: t("tool.decline"),
			disabled: busy,
			onClick: () => void run(async () => api.declineProposal(cwd, tool.id), refreshToolsAndHub)
		}) : null, tool.kind === "capability" && tool.entry ? (0, react.createElement)(Button, {
			key: "preview",
			size: "sm",
			label: t("tool.preview"),
			disabled: busy,
			onClick: () => void run(async () => {
				const result = await api.runTool(tool.id);
				const detail = [
					result.summary,
					result.stdout ? result.stdout.slice(0, 1200) : "",
					result.stderr ? result.stderr.slice(0, 800) : ""
				].filter(Boolean).join("\n");
				return {
					status: result.status === "failed" ? "error" : "ok",
					message: detail
				};
			}, async () => {
				await refreshTools();
			})
		}) : null, tool.entryDraft && !tool.entryVerified ? (0, react.createElement)(Button, {
			key: "enableRun",
			size: "sm",
			variant: "primary",
			label: t("tool.enableRun"),
			disabled: busy,
			onClick: () => void run(async () => api.editTool(tool.id, {
				entry: tool.entryDraft,
				changelog: "人工启用执行（入口草稿已验证）"
			}), refreshToolsAndHub)
		}) : null, !isProposal ? (0, react.createElement)(Button, {
			key: "edit",
			size: "sm",
			label: t("tool.desc.edit"),
			disabled: busy,
			onClick: () => setEditingTool({
				id: tool.id,
				title: tool.title,
				tags: tool.tags,
				description: tool.description,
				body: tool.body ?? ""
			})
		}) : null, !isProposal ? !isRetired ? (0, react.createElement)(Button, {
			key: "retire",
			size: "sm",
			variant: "danger",
			label: t("tool.retire"),
			disabled: busy,
			onClick: () => void run(async () => api.editTool(tool.id, { status: "retired" }), refreshToolsAndHub)
		}) : (0, react.createElement)(Button, {
			key: "enable",
			size: "sm",
			variant: "primary",
			label: t("tool.enable"),
			disabled: busy,
			onClick: () => void run(async () => api.editTool(tool.id, { status: "active" }), refreshToolsAndHub)
		}) : null, confirmDeleteTool === tool.id ? (0, react.createElement)(Button, {
			key: "delYes",
			size: "sm",
			variant: "danger",
			label: t("tool.deleteConfirm"),
			disabled: busy,
			onClick: () => void run(async () => api.deleteTool(tool.id), async () => {
				setConfirmDeleteTool(void 0);
				await refreshToolsAndHub();
			})
		}) : (0, react.createElement)(Button, {
			key: "del",
			size: "sm",
			variant: "danger",
			label: t("tool.delete"),
			disabled: busy,
			onClick: () => setConfirmDeleteTool(tool.id)
		}), confirmDeleteTool === tool.id ? (0, react.createElement)(Button, {
			key: "delNo",
			size: "sm",
			label: t("memory.cancel"),
			onClick: () => setConfirmDeleteTool(void 0)
		}) : null) : null);
	};
	const toolsView = [
		(0, react.createElement)("div", {
			key: "toolbar",
			className: "sm-toolbar"
		}, (0, react.createElement)("input", {
			key: "search",
			className: "sm-input",
			value: toolQuery,
			placeholder: t("tool.search"),
			onChange: (event) => setToolQuery(event.target.value)
		}), toolQuery ? (0, react.createElement)(Button, {
			key: "clear",
			label: t("sets.clear"),
			onClick: () => setToolQuery("")
		}) : null, (0, react.createElement)(Button, {
			key: "refresh",
			label: t("hub.refresh"),
			onClick: () => {
				refreshTools();
				refreshHub();
			}
		})),
		(0, react.createElement)("div", {
			key: "filters",
			className: "sm-stats-line"
		}, (0, react.createElement)("div", {
			key: "pills",
			className: "sm-filter-pills"
		}, [
			"all",
			"capability",
			"knowledge",
			"retired"
		].map((kind) => (0, react.createElement)("button", {
			key: kind,
			type: "button",
			className: "sm-chip",
			"data-active": String(toolFilter === kind),
			onClick: () => setToolFilter(kind)
		}, t(`tool.filter.${kind}`)))), (0, react.createElement)("span", { key: "count" }, t("tool.stats.summary", {
			shown: filteredPendingTools.length + filteredCapabilityItems.length,
			total: tools.length
		}))),
		filteredPendingTools.length > 0 ? (0, react.createElement)("div", {
			key: "proposals",
			className: "sm-list"
		}, (0, react.createElement)("div", {
			key: "phead",
			className: "sm-section-head"
		}, (0, react.createElement)("span", {
			key: "title",
			className: "sm-section-title"
		}, t("tool.section.proposals"), (0, react.createElement)("span", {
			key: "cnt",
			className: "sm-badge",
			"data-tone": "warn"
		}, String(filteredPendingTools.length))), (0, react.createElement)("span", {
			key: "hint",
			className: "sm-section-hint"
		}, t("tool.section.proposals.hint"))), filteredPendingTools.map(renderToolCard)) : null,
		(0, react.createElement)("div", {
			key: "caps",
			className: "sm-list"
		}, pendingTools.length > 0 ? (0, react.createElement)("div", {
			key: "chead",
			className: "sm-section-head"
		}, (0, react.createElement)("span", {
			key: "title",
			className: "sm-section-title"
		}, t("tool.section.capabilities"), (0, react.createElement)("span", {
			key: "cnt",
			className: "sm-badge"
		}, String(filteredCapabilityItems.length)))) : null, filteredCapabilityItems.length === 0 && filteredPendingTools.length === 0 ? (0, react.createElement)(EmptyState, {
			key: "empty",
			label: t("tool.empty"),
			hint: t("tool.empty.hint")
		}) : filteredCapabilityItems.map(renderToolCard))
	];
	const chatView = view.kind === "chat" ? renderChatView({
		t,
		sessionId: view.id,
		chatData,
		chatBranches,
		chatDraft,
		setChatDraft,
		chatSending,
		chatError,
		backLabel: view.returnTo?.kind === "branch-detail" ? t("chat.backToBranch") : view.returnTo?.kind === "hub" ? t("chat.backToHub") : t("chat.back"),
		onBack: view.returnTo ? () => switchView(view.returnTo) : void 0,
		onRefresh: () => {
			loadChat(view.id);
		},
		onOpenSession: (id) => api.openSession(id),
		onOpenBranch: (id) => openBranchDetail(id, view),
		onSend: () => {
			sendChat(view.id);
		},
		onOpenTitleEditor: openTitleEditor,
		onResetTitle: (id) => {
			resetTitle(id);
		},
		busy,
		ignoreConfirmId: ignoreConfirm,
		onIgnoreRequest: requestIgnoreFailure,
		onIgnoreCancel: cancelIgnoreFailure,
		onIgnoreFailure: ignoreBranchFailureAction
	}) : null;
	const saveModelDefaults = () => void run(async () => {
		const parse = (text, effort) => {
			const slash = text.indexOf("/");
			if (slash <= 0) return null;
			return {
				provider: text.slice(0, slash),
				model: text.slice(slash + 1),
				...effort.trim() ? { reasoningEffort: effort.trim() } : {}
			};
		};
		return api.setModelDefaults(cwd, {
			hub: hubModelDraft ? parse(hubModelDraft, hubEffortDraft) : null,
			branch: branchModelDraft ? parse(branchModelDraft, branchEffortDraft) : null
		});
	}, () => void refreshModelDefaults());
	const settingsView = (0, react.createElement)("div", {
		key: "settings",
		className: "sm-list"
	}, renderModelDefaultsCard({
		t,
		cwd,
		catalog,
		modelDefaults,
		hubModelDraft,
		onHubModelChange: (next) => {
			setHubModelDraft(next);
			setHubEffortDraft("");
			loadModelReasoning(next, setHubReasoning);
		},
		hubEffortDraft,
		setHubEffortDraft,
		hubReasoning,
		branchModelDraft,
		onBranchModelChange: (next) => {
			setBranchModelDraft(next);
			setBranchEffortDraft("");
			loadModelReasoning(next, setBranchReasoning);
		},
		branchEffortDraft,
		setBranchEffortDraft,
		branchReasoning,
		onSave: saveModelDefaults,
		onReset: () => {
			run(async () => api.setModelDefaults(cwd, { reset: true }), async () => {
				await refreshModelDefaults();
			});
		}
	}), (0, react.createElement)("div", {
		key: "policyTitle",
		className: "sm-section-title"
	}, t("settings.policy.title")), hubPolicyView);
	const body = view.kind === "hub" ? hubView : view.kind === "sets" ? setsView : view.kind === "topic" ? topicView : view.kind === "branches" ? branchesView : view.kind === "branch-detail" ? branchDetailView : view.kind === "memories" ? memoriesView : view.kind === "memory-collection" ? memoryCollectionView : view.kind === "memory-detail" ? memoryDetailView : view.kind === "settings" ? settingsView : view.kind === "chat" ? chatView : toolsView;
	const sideRail = renderSideRail({
		t,
		hubs,
		view,
		sessionId,
		launching,
		onSelectHub: selectHub,
		onOpenTitleEditor: openTitleEditor,
		onCreateHubNow: () => {
			createHubNow();
		}
	});
	const bodyScroll = (0, react.createElement)("div", {
		key: "body",
		className: "sm-body"
	}, (0, react.createElement)("div", {
		key: "inner",
		className: "sm-body-inner"
	}, loading ? (0, react.createElement)("div", {
		key: "loading",
		className: "sm-muted"
	}, "…") : null, error ? (0, react.createElement)("div", {
		key: "error",
		className: "sm-banner sm-error"
	}, (0, react.createElement)("span", {
		key: "text",
		className: "sm-banner-text"
	}, error), (0, react.createElement)("button", {
		key: "close",
		type: "button",
		className: "sm-banner-close",
		title: t("action.dismiss"),
		onClick: () => setError(void 0)
	}, "×")) : null, notice ? (0, react.createElement)("div", {
		key: "notice",
		className: "sm-banner sm-ok"
	}, (0, react.createElement)("span", {
		key: "text",
		className: "sm-banner-text"
	}, notice), (0, react.createElement)("button", {
		key: "close",
		type: "button",
		className: "sm-banner-close",
		title: t("action.dismiss"),
		onClick: () => setNotice(void 0)
	}, "×")) : null, body));
	const memoryModal = renderMemoryModal({
		t,
		draft: editingMemory,
		setDraft: setEditingMemory,
		onSave: (draft) => {
			run(async () => api.updateMemory(cwd, draft.id, draft.text, draft.key, draft.title, draft.tags), async () => {
				setEditingMemory(void 0);
				await refreshMemoryViews();
			});
		}
	});
	const titleModal = renderTitleModal({
		t,
		editor: titleEditor,
		draft: titleDraft,
		setDraft: setTitleDraft,
		error: titleError,
		setError: setTitleError,
		busy: titleBusy,
		onClose: () => setTitleEditor(void 0),
		onSave: () => {
			saveTitle();
		}
	});
	const main = (0, react.createElement)("main", {
		key: "main",
		className: "sm-main"
	}, (0, react.createElement)("div", {
		key: "head",
		className: "sm-head"
	}, (0, react.createElement)("span", {
		key: "brand",
		className: "sm-brand"
	}, t("panel.title")), wsOptions.length > 0 ? (0, react.createElement)("label", {
		key: "ws",
		className: "sm-ws"
	}, (0, react.createElement)("span", {
		key: "label",
		className: "sm-opt-label"
	}, t("workspace.label")), (0, react.createElement)("select", {
		key: "select",
		className: "sm-ws-select",
		value: selectedWorkspaceKey,
		title: cwd,
		onChange: (event) => changeWorkspace(event.target.value)
	}, wsOptions.map((option) => (0, react.createElement)("option", {
		key: option.key,
		value: option.key,
		title: option.path
	}, option.label)))) : hub ? (0, react.createElement)("span", {
		key: "sub",
		className: "sm-head-sub"
	}, hub.workspaceKey) : null, (0, react.createElement)("div", {
		key: "pills",
		className: "sm-pills"
	}, hub ? [
		(0, react.createElement)("button", {
			key: "sets",
			type: "button",
			className: "sm-pill",
			onClick: () => switchView({ kind: "sets" })
		}, t("tab.sets"), (0, react.createElement)("strong", null, String(hub.topicSets.length))),
		(0, react.createElement)("button", {
			key: "mem",
			type: "button",
			className: "sm-pill",
			onClick: () => switchView({ kind: "memories" })
		}, t("tab.memories"), (0, react.createElement)("strong", null, String(hub.counts.memories))),
		(0, react.createElement)("button", {
			key: "tools",
			type: "button",
			className: "sm-pill",
			onClick: () => switchView({ kind: "tools" })
		}, t("tab.tools"), (0, react.createElement)("strong", null, String(hub.counts.tools)))
	] : null, (0, react.createElement)(Button, {
		key: "refreshAll",
		size: "sm",
		label: t("hub.refresh"),
		title: t("action.refreshAll"),
		disabled: loading || busy,
		onClick: () => {
			refreshCurrentView(false);
		}
	}))), (0, react.createElement)("div", {
		key: "tabs",
		className: "sm-tabs"
	}, (0, react.createElement)("button", {
		key: "hub",
		...tabProps("hub")
	}, t("tab.hub")), (0, react.createElement)("button", {
		key: "sets",
		...tabProps("sets")
	}, t("tab.sets"), hub && hub.topicSets.length > 0 ? (0, react.createElement)("span", {
		key: "c",
		className: "sm-tab-count"
	}, String(hub.topicSets.length)) : null), (0, react.createElement)("button", {
		key: "branches",
		...tabProps("branches")
	}, t("tab.branches"), allBranches.length > 0 ? (0, react.createElement)("span", {
		key: "c",
		className: "sm-tab-count"
	}, allBranches.length >= 100 ? `${allBranches.length}+` : String(allBranches.length)) : null), (0, react.createElement)("button", {
		key: "memories",
		...tabProps("memories")
	}, t("tab.memories"), hub && hub.counts.memories > 0 ? (0, react.createElement)("span", {
		key: "c",
		className: "sm-tab-count"
	}, String(hub.counts.memories)) : null), (0, react.createElement)("button", {
		key: "tools",
		...tabProps("tools")
	}, t("tab.tools"), pendingTools.length > 0 ? (0, react.createElement)("span", {
		key: "p",
		className: "sm-tab-count",
		"data-tone": "warn"
	}, String(pendingTools.length)) : hub && hub.counts.tools > 0 ? (0, react.createElement)("span", {
		key: "c",
		className: "sm-tab-count"
	}, String(hub.counts.tools)) : null), (0, react.createElement)("button", {
		key: "settings",
		...tabProps("settings")
	}, t("tab.settings"))), bodyScroll);
	return (0, react.createElement)("div", {
		className: "sm-panel",
		"data-sm-panel": "true"
	}, (0, react.createElement)("div", {
		key: "shell",
		className: "sm-shell"
	}, sideRail, main), memoryModal, titleModal);
}
// src/client/badge-cache.ts
/** A `none` observation is re-read after this delay; positive evidence never expires. */
const NEGATIVE_BADGE_TTL_MS = 8e3;
const BADGE_RETRY_BASE_MS = 1e3;
const badgeCache = /* @__PURE__ */ new Map();
/** Ids whose next look MUST re-read (refresh / mutation), without blanking. */
const dirtyBadges = /* @__PURE__ */ new Set();
/** Mounted rows subscribe here so invalidateBadge() asks them to revalidate. */
const listeners = /* @__PURE__ */ new Set();
/** Is this observation POSITIVE (durable) evidence? */
function isDurableBadge(badge) {
	return badge !== void 0 && badge.kind !== "none" && badge.kind !== "unknown";
}
/**
* Pure revalidation decision. A row re-reads when it was marked dirty, has no
* observation yet, or holds a `none` older than the negative TTL. A positive
* observation is used as-is (stale-while-revalidate: it keeps rendering while
* any re-read is in flight, and only a real answer replaces it).
*/
function shouldRevalidate(input) {
	if (input.dirty) return true;
	if (!input.entry) return true;
	if (isDurableBadge(input.entry.badge)) return false;
	return input.now - input.entry.at >= (input.ttlMs ?? 8e3);
}
/** Pure bounded backoff: `undefined` means "stop retrying". */
function nextRetryDelay(failures, baseMs = BADGE_RETRY_BASE_MS) {
	if (failures <= 0) return baseMs;
	if (failures > 3) return void 0;
	return baseMs * 2 ** (failures - 1);
}
/**
* Pure merge of one read into the cache entry. `undefined` = rejection;
* `{kind:'unknown'}` = the host could not read (store not ready / table threw).
* Both KEEP the previous entry — a failed read must never fabricate or erase a
* badge — while a real answer (including a real `none`) replaces it.
*/
function applyBadgeRead(previous, result, now) {
	if (!result || result.kind === "unknown") return { failed: true };
	return {
		entry: {
			badge: result,
			at: previous && previous.badge.kind === result.kind && JSON.stringify(previous.badge) === JSON.stringify(result) ? previous.at : now
		},
		failed: false
	};
}
/** Read the cached observation (never consumes the dirty flag). */
function peekBadgeEntry(sessionId) {
	return badgeCache.get(sessionId);
}
/** Consume the dirty flag for one id (a re-read is about to start). */
function takeBadgeDirty(sessionId) {
	return dirtyBadges.delete(sessionId);
}
/**
* Invalidate the badge of one session (or every session) WITHOUT blanking it.
*
* Called after a panel hub refresh, after a dispatch receipt and after a real
* membership mutation. The mounted rows re-read in the background; their
* current badge keeps rendering until (and unless) a different answer arrives.
*/
function invalidateBadge(sessionId) {
	if (sessionId) dirtyBadges.add(sessionId);
	else for (const id of badgeCache.keys()) dirtyBadges.add(id);
	for (const listener of [...listeners]) try {
		listener(sessionId);
	} catch {}
}
/** Write one observation into the cache (a real answer only). */
function writeBadgeEntry(sessionId, entry) {
	badgeCache.set(sessionId, entry);
}
/** Subscribe a mounted row; returns the disposer. */
function subscribeBadge(listener) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
/** Test seam: forget every observation and dirty mark. */
function resetBadgeCache() {
	badgeCache.clear();
	dirtyBadges.clear();
}
// src/client/plugin-state.ts
let pluginActive = true;
const activeListeners = /* @__PURE__ */ new Set();
/** Whether the host SuperMemory plugin is currently active. */
function isPluginActive() {
	return pluginActive;
}
/** Update the active state and notify all subscribers when it changes. */
function setPluginActive(next) {
	const value = Boolean(next);
	if (pluginActive === value) return;
	pluginActive = value;
	for (const listener of [...activeListeners]) try {
		listener(value);
	} catch {}
}
/** Subscribe to active-state transitions; returns the unsubscribe disposer. */
function subscribePluginActive(listener) {
	activeListeners.add(listener);
	return () => {
		activeListeners.delete(listener);
	};
}
// src/client/new-session.tsx
/**
* New-session entry (需求①: 「新会话」 must have an immediate, visible effect).
*
* The click on the shell's 新建会话 control (sidebar header / sidebar new-session
* row / a workspace row's 新会话 action) now CREATES a hub session right away
* with host defaults — current workspace, default agent preset / model /
* permission, no topic set (a hub session owns no set; the panel's dispatch
* card still picks the sticky/auto set when dispatching) — and hands the
* receipt to the panel, which renders it in place (message + session id +
* 「打开会话」). No choice dialog, no type picker, no waiting for a form: one
* click, one session.
*
* Why an interceptor instead of a slot: this shell exposes no "new session
* action" slot to replace (the verified vocabulary is sidebar.panellist /
* sidebar.session.row.leading / sidebar.workspaces.session.row.action /
* sidebar.footer.action — the sidebar's own 新建会话 row renders
* `sidebar.session.action`, which ADDS a control instead of replacing it), so
* the entry lives in `shell.overlay` (a global render slot) and installs a
* capture-phase document listener that matches the control by accessible name
* (aria-label / title / text). Capture runs before the shell's own bubble
* handler, so a matched click never creates the shell's plain session behind
* the panel.
*
* Degradation is explicit and never a dead button: without the panel api, a
* resolvable workspace, or a matching label, the click is NOT prevented and the
* shell's own new-session flow runs untouched. If the session was created but
* the panel could not be revealed (no layout service), the created session is
* opened directly so the click still has a visible result.
*
* R43 ①: two surfaces are skipped because they are OUR OWN and merely contain
* matching text — the panel (`[data-sm-panel]`, whose in-panel controls act
* locally) and a SuperMemory chat card (`[data-supermemory-card]`), whose head
* button's accessible name is 「来自 <来源会话> 的执行请求」 and therefore
* matches the pattern whenever the source session is named 「新会话」.
* @module supermemory/client/new-session
*/
/** The New-session entry: an interceptor that renders nothing. */
function NewSessionChoice(props) {
	const api = props.api;
	const cwd = props.cwd;
	const workspaceId = props.workspaceId;
	const selectPanel = props.selectPanel;
	const creatingRef = (0, react.useRef)(false);
	(0, react.useEffect)(() => {
		if (typeof document === "undefined") return;
		const onCapture = (event) => {
			if (!isPluginActive()) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (target.closest("[data-sm-panel]") !== null) return;
			if (target.closest("[data-supermemory-card]") !== null) return;
			if (target.closest("[data-slot=\"sidebar.workspaces\"], [data-slot^=\"conversation.\"]") !== null) return;
			const control = target.closest("button, [role=\"button\"], a");
			if (control === null) return;
			const candidates = [
				control.getAttribute("aria-label"),
				control.getAttribute("title"),
				control.textContent
			].filter((value) => typeof value === "string" && value.trim().length > 0);
			if (candidates.length === 0) return;
			if (candidates.some((value) => isPerWorkspaceNewSessionAction(value))) return;
			if (!candidates.some((value) => isNewSessionControl(value))) return;
			if (typeof api?.createHubSession !== "function") return;
			const workspace = typeof cwd === "function" ? String(cwd() ?? "") : "";
			if (!workspace) return;
			const targetWorkspaceId = typeof workspaceId === "function" ? String(workspaceId() ?? "").trim() : "";
			event.preventDefault();
			event.stopPropagation();
			if (creatingRef.current) return;
			creatingRef.current = true;
			launchNewHubSession({
				api,
				workspace,
				...targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {},
				selectPanel,
				onCreated: (id) => {
					invalidateBadge(id);
				}
			}).finally(() => {
				creatingRef.current = false;
			});
		};
		document.addEventListener("click", onCapture, true);
		return () => document.removeEventListener("click", onCapture, true);
	}, [
		api,
		cwd,
		workspaceId,
		selectPanel
	]);
	return null;
}
// src/client/session-badge.tsx
/**
* Sidebar session-row badge (GUI 问题③, R31 需求②): marks the sessions this
* plugin knows about, so a hub session, the branches it dispatched to and a
* topic-set hub stay distinguishable in the left sidebar.
*
* Seated in `sidebar.session.row.trailing`. The host gates that cell by
* `!row.blank` only (upstream in dsh-client-ui-workspace's Rows component:
* the trailing `rowResting` span wraps the time label, the slot render and the
* pin mark, all inside `{!row.blank && …}`), so the badge stays visible while
* the session runs and in approval states. It USED to sit in
* `sidebar.session.row.leading`, whose gate is
* `!row.archived && !row.blank && (showStatus ? <SessionStatusDots/> : renderSlot(...))`
* with `showStatus = primary status is not idle` — a busy row kept its status
* dot in that cell and the badge disappeared (the 「运行中隐藏」 report). The
* trailing slot has no other registrant in the host bundle (verified in
* app.asar). Known limitation, unchanged by the move: a blank row (no first
* message) renders neither cell, so a brand-new empty hub session shows no
* badge until it has a message.
*
* R19 需求③④ + R31 需求②: four kinds are projected by the host
* `sessionBadge()` and rendered here —
* - `branch` (a plugin-minted `branch-*`/`fork-*` session, or a fork member):
*   the work branch badge. A fresh dispatch is recorded as `kind:'root'`, so
*   the id prefix — not the member kind — decides this case;
* - `hub-set` (a HOST session that is the set's root member, e.g. the session
*   `createTopicSetSession` created): a 「话题集」 badge carrying the set name,
*   so a topic-set hub is no longer mislabelled as a branch (the R18
*   conflation) and is not left unmarked;
* - `hub` (R31 需求②; R35 tightened): a session with a POSITIVE `hub_sessions`
*   record — the same mark resolveRole trusts. The old `session-*` id-shape
*   guess is gone (a stale/foreign session-* id must not claim 「中枢」);
* - `none` (R31 需求②: a plugin branch that has not joined a set yet, an
*   ordinary session, or an id the plugin cannot classify): renders nothing.
* The badge is a projection of host membership and positive hub records; it
* never fabricates one when the read fails.
* @module supermemory/client/session-badge
*/
const BADGE_CSS = [
	".sm-sb-badge{display:inline-flex;align-items:center;gap:3px;flex:none;box-sizing:border-box;height:16px;padding:0 6px 0 4px;border-radius:99px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#cfd3d6);font-size:10px;line-height:14px;opacity:.8;cursor:default;user-select:none;vertical-align:middle}",
	".sm-sb-badge:hover{opacity:1}",
	".sm-sb-badge[data-kind=\"hub-set\"]{color:var(--dsw-alias-link,#7aaaff);border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 45%,transparent)}",
	".sm-sb-badge[data-kind=\"hub\"]{color:var(--dsw-alias-state-done-primary,#8b5cf6);border-color:color-mix(in srgb,var(--dsw-alias-state-done-primary,#8b5cf6) 45%,transparent)}",
	".sm-sb-badge svg{display:block;flex:none}"
].join("\n");
let cssInstalled = false;
function installCss() {
	if (cssInstalled || typeof document === "undefined") return;
	cssInstalled = true;
	const style = document.createElement("style");
	style.setAttribute("data-plugin", "dsh-supermemory");
	style.textContent = BADGE_CSS;
	document.head.append(style);
}
/**
* Render the badge for one session row.
*
* 需求⑤ state machine (stale-while-revalidate):
*   1. the module cache is the single source of truth: every render derives the
*      badge from `peekBadgeEntry(sessionId)`, so a row REUSED for a different
*      session can never show the previous id's badge;
*   2. an effect re-reads only when `shouldRevalidate` says so (dirty / absent /
*      stale `none`); a positive cached badge keeps rendering during the read;
*   3. a failed (or `unknown`) read keeps the cache entry and arms ONE bounded
*      retry timer; every timer is cleared on unmount, on a new re-read and on
*      a sessionId change, so no timer or promise can leak or cross rows;
*   4. a stale `none` arms a timer for its TTL expiry and then re-reads, so a
*      backfilled `none→hub` upgrades WITHOUT remounting the row.
* @returns the badge for a topic-set branch / topic-set hub / plugin hub,
* null for an explicit `none`, an `unknown` with no earlier value, or a row
* whose first read is still in flight (never a fabricated badge).
*/
function SupermemorySessionBadge(props) {
	installCss();
	const t = typeof props.t === "function" ? props.t : (key) => key;
	const { api, sessionId } = props;
	const [, setTick] = (0, react.useState)(0);
	const bump = (0, react.useCallback)(() => {
		setTick((value) => value + 1);
	}, []);
	const retryRef = (0, react.useRef)({
		sessionId,
		failures: 0
	});
	(0, react.useEffect)(() => {
		const offBadge = subscribeBadge((target) => {
			if (!target || target === sessionId) bump();
		});
		const offActive = subscribePluginActive(() => {
			bump();
		});
		return () => {
			offBadge();
			offActive();
		};
	}, [sessionId, bump]);
	const active = isPluginActive();
	(0, react.useEffect)(() => {
		if (!active) return;
		let cancelled = false;
		let timer;
		const arm = (delay) => {
			if (cancelled) return;
			timer = setTimeout(() => {
				if (!cancelled) bump();
			}, Math.max(1, delay));
		};
		const state = retryRef.current.sessionId === sessionId ? retryRef.current : retryRef.current = {
			sessionId,
			failures: 0
		};
		const entry = peekBadgeEntry(sessionId);
		if (!shouldRevalidate({
			entry,
			dirty: takeBadgeDirty(sessionId),
			now: Date.now()
		})) {
			if (entry && !isDurableBadge(entry.badge)) arm(entry.at + NEGATIVE_BADGE_TTL_MS - Date.now());
			return () => {
				cancelled = true;
				if (timer !== void 0) clearTimeout(timer);
			};
		}
		const fail = () => {
			state.failures += 1;
			const delay = nextRetryDelay(state.failures);
			if (delay !== void 0) arm(delay);
		};
		try {
			api.sessionBadge(sessionId).then((result) => {
				if (cancelled) return;
				const outcome = applyBadgeRead(peekBadgeEntry(sessionId), result, Date.now());
				if (outcome.entry) {
					writeBadgeEntry(sessionId, outcome.entry);
					state.failures = 0;
				} else {
					fail();
					return;
				}
				bump();
			}, () => {
				if (!cancelled) fail();
			});
		} catch {
			fail();
		}
		return () => {
			cancelled = true;
			if (timer !== void 0) clearTimeout(timer);
		};
	}, [
		active,
		api,
		sessionId,
		bump
	]);
	if (!active) return null;
	const badge = peekBadgeEntry(sessionId)?.badge;
	if (!badge || badge.kind === "none" || badge.kind === "unknown") return null;
	const isBranch = badge.kind === "branch";
	const isHub = badge.kind === "hub";
	const stop = (event) => {
		event.stopPropagation();
	};
	const glyph = isBranch ? (0, react.createElement)("svg", {
		key: "glyph",
		width: 12,
		height: 12,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.8,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": true,
		focusable: false
	}, (0, react.createElement)("path", {
		key: "a",
		d: "M6 3v12"
	}), (0, react.createElement)("circle", {
		key: "b",
		cx: 18,
		cy: 6,
		r: 3
	}), (0, react.createElement)("circle", {
		key: "c",
		cx: 6,
		cy: 18,
		r: 3
	}), (0, react.createElement)("path", {
		key: "d",
		d: "M18 9a9 9 0 0 1-9 9"
	})) : isHub ? (0, react.createElement)("svg", {
		key: "glyph",
		width: 12,
		height: 12,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.8,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": true,
		focusable: false
	}, (0, react.createElement)("circle", {
		key: "a",
		cx: 12,
		cy: 12,
		r: 2.4
	}), (0, react.createElement)("path", {
		key: "b",
		d: "M12 3.2v2.6"
	}), (0, react.createElement)("path", {
		key: "c",
		d: "M12 18.2v2.6"
	}), (0, react.createElement)("path", {
		key: "d",
		d: "M3.2 12h2.6"
	}), (0, react.createElement)("path", {
		key: "e",
		d: "M18.2 12h2.6"
	}), (0, react.createElement)("path", {
		key: "f",
		d: "M5.8 5.8l1.9 1.9"
	}), (0, react.createElement)("path", {
		key: "g",
		d: "M16.3 16.3l1.9 1.9"
	}), (0, react.createElement)("path", {
		key: "h",
		d: "M18.2 5.8l-1.9 1.9"
	}), (0, react.createElement)("path", {
		key: "i",
		d: "M7.7 16.3l-1.9 1.9"
	})) : (0, react.createElement)("svg", {
		key: "glyph",
		width: 12,
		height: 12,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.8,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": true,
		focusable: false
	}, (0, react.createElement)("path", {
		key: "a",
		d: "M4 7a8 5 0 1 0 16 0 8 5 0 1 0-16 0"
	}), (0, react.createElement)("path", {
		key: "b",
		d: "M4 7v6a8 5 0 0 0 16 0V7"
	}));
	return (0, react.createElement)("span", {
		key: "badge",
		className: "sm-sb-badge",
		"data-kind": badge.kind,
		title: isBranch ? t("badge.tip", { title: badge.topicSetTitle }) : isHub ? t("badge.hub.tip") : t("badge.hubSet.tip", { title: badge.topicSetTitle }),
		onClick: stop
	}, glyph, (0, react.createElement)("span", { key: "text" }, isBranch ? t("badge.branch") : isHub ? t("badge.hub") : t("badge.hubSet")));
}
function record(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}
function text(value) {
	return typeof value === "string" ? value : "";
}
/** Last four characters of an id (the documented title fallback). */
function idTail(id) {
	const value = text(id).trim();
	return value.length > 4 ? value.slice(-4) : value;
}
/** Parse the plugin's source marker; null for every message the card must not own. */
function cardMetaOf(source) {
	const shaped = record(source);
	if (!shaped) return null;
	const form = text(shaped.form);
	const isRelay = text(shaped.kind) === "supermemory" && form === "relay";
	if (!isRelay && !(form === "supermemory-dispatch")) return null;
	const rawKind = text(shaped.fromKind);
	return {
		kind: rawKind === "hub" || rawKind === "branch" || rawKind === "group" || rawKind === "system" ? rawKind : isRelay ? "branch" : "hub",
		fromSessionId: text(shaped.fromSessionId),
		fromTitle: text(shaped.fromTitle),
		task: text(shaped.task),
		topicSetTitle: text(shaped.topicSetTitle),
		capability: text(shaped.capability),
		dispatchId: text(shaped.dispatchId),
		groupId: text(shaped.groupId),
		status: text(shaped.status)
	};
}
/**
* The source label the card title uses: the sender's session title, else the
* id's last four characters, else a neutral placeholder (never an empty title).
*/
function cardSourceLabel(meta) {
	const title = text(meta.fromTitle).trim();
	if (title) return title;
	return idTail(meta.fromSessionId) || "未知会话";
}
// src/client/chat-card.tsx
/**
* R32 需求③——render hub↔branch requests as ONE collapsible card in both
* directions, titled "来自 <来源会话> 的执行请求".
*
* Why a client slot and not just the host card:
*   - the host's turn-trigger card derives its title only from \`source.kind\`
*     ("收到执行请求") and a branch's first dispatch input is a \`user\` message
*     (R25 recency), so neither direction carries the sender's name;
*   - the plugin owns the messages that carry its marker (\\`chat-card.ts\\`), so it
*     shadows the two keyed cells (\`user\`, \`turn-trigger\`) at priority -100 and
*     delegates EVERY other message back to the host's shipped renderer via
*     \`entries()\`. Other triggers (goal/subagent/schedule/...) are untouched.
*
* The slot machinery is DSH's documented replacement path for a keyed cell;
* only the client bundle is replaced here, the host checkout is never edited.
* @module supermemory/client/chat-card
*/
/**
* The host locale namespace the keyed chat cells are registered under. The
* shipped renderers' `t` comes from the registration's `locale` option, so a
* shadowing cell that omits it hands the host renderer `t === undefined`.
*/
const CHAT_LOCALE_NS = "chat";
/**
* Delegation props for the host's shipped renderer.
*
* The shipped UserMessageNodeView needs `t` (from `locale`), `renderSlotChain`
* (`conversation.chat.user.before`) and — starting in DSH 0.3 — `renderSlot`
* (`conversation.chat.user-actions` when `node.kind === 'user'` and
* `data.messageId !== undefined`); `UserStyleBubble` also calls
* `renderFactorySlot`. The host injects them through our registration, but a
* shell that binds our cell without the locale/child face must not throw on an
* ordinary user message — throwing causes DSH's SlotCore to abdicate our
* shadowing `'user'` cell, turning every branch dispatch card back into a
* plain conversation bubble. Fill the missing helpers defensively.
*/
function delegationProps(props, env) {
	const next = { ...props };
	if (typeof next.t !== "function" && env) next.t = env.t;
	if (typeof next.renderSlotChain !== "function") next.renderSlotChain = () => null;
	if (typeof next.renderSlot !== "function") next.renderSlot = () => null;
	if (typeof next.renderFactorySlot !== "function") next.renderFactorySlot = () => null;
	return next;
}
const CSS_ID = "supermemory-chat-card-css";
/** One translator bound at render time (locale switches take effect). */
function translator(ctx) {
	return (key, params) => {
		try {
			return ctx.locale.bind(NS)(key, params);
		} catch {
			return key;
		}
	};
}
/** Find the host's shipped renderer for one keyed cell (skip our own entry). */
function findOriginal(ctx, key, ours) {
	try {
		const candidates = (ctx.slots.entries?.("conversation.chat.node") ?? []).filter((entry) => entry.options?.key === key && entry.options?.id !== ours && entry.component !== void 0).sort((left, right) => (left.options?.priority ?? 0) - (right.options?.priority ?? 0));
		if (candidates.length > 0) return candidates[0].component;
	} catch {}
}
/** The text of a message's content blocks (the model-facing body). */
function contentText(content) {
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const block of content) {
		if (typeof block !== "object" || block === null) continue;
		const shaped = block;
		if (shaped.type === "text" && typeof shaped.text === "string" && shaped.text) parts.push(shaped.text);
	}
	return parts.join("\n");
}
/** Clock label for the card header (never a locale-dependent title). */
function clockText(time) {
	if (typeof time !== "number" || !Number.isFinite(time)) return "";
	try {
		return new Date(time).toLocaleTimeString([], {
			hour: "2-digit",
			minute: "2-digit"
		});
	} catch {
		return "";
	}
}
/** One field row, rendered only when the source actually carries it. */
function fieldRow(label, value, key) {
	if (!value) return null;
	return (0, react.createElement)("div", {
		key,
		className: "sm-chat-card-field"
	}, (0, react.createElement)("dt", {
		key: "k",
		className: "sm-chat-card-field-k"
	}, label), (0, react.createElement)("dd", {
		key: "v",
		className: "sm-chat-card-field-v"
	}, value));
}
/** The collapsible card itself. */
function SupermemoryCard(props) {
	const { meta, node, env } = props;
	const [open, setOpen] = (0, react.useState)(false);
	const t = env?.t ?? ((key) => key);
	const title = t("chat.card.from", { session: cardSourceLabel(meta) });
	const kind = t("chat.card.kind." + meta.kind);
	const body = contentText(node?.data?.content);
	const time = clockText(node?.data?.time);
	const receipt = [meta.dispatchId, meta.status].filter(Boolean).join(" · ");
	const toggle = (event) => {
		try {
			event?.stopPropagation?.();
		} catch {}
		setOpen((value) => !value);
	};
	return (0, react.createElement)("section", {
		className: "sm-chat-card",
		"data-supermemory-card": meta.kind
	}, (0, react.createElement)("button", {
		key: "head",
		type: "button",
		className: "sm-chat-card-head",
		"aria-expanded": String(open),
		"aria-label": t(open ? "chat.card.collapse" : "chat.card.expand"),
		onClick: toggle
	}, (0, react.createElement)("span", {
		key: "dot",
		className: "sm-chat-card-dot",
		"aria-hidden": "true"
	}, "↔"), (0, react.createElement)("span", {
		key: "title",
		className: "sm-chat-card-title"
	}, title), (0, react.createElement)("span", {
		key: "kind",
		className: "sm-chat-card-badge"
	}, kind), time ? (0, react.createElement)("time", {
		key: "time",
		className: "sm-chat-card-time"
	}, time) : null, (0, react.createElement)("span", {
		key: "chevron",
		className: "sm-chat-card-chevron",
		"aria-hidden": "true"
	}, open ? "▴" : "▾")), open ? (0, react.createElement)("div", {
		key: "body",
		className: "sm-chat-card-body"
	}, (0, react.createElement)("dl", {
		key: "fields",
		className: "sm-chat-card-fields"
	}, fieldRow(t("chat.card.task"), meta.task, "task"), fieldRow(t("chat.card.topicSet"), meta.topicSetTitle, "set"), fieldRow(t("chat.card.capability"), meta.capability, "cap"), fieldRow(t("chat.card.dispatch"), receipt, "receipt"), meta.groupId ? fieldRow(t("chat.card.kind.group"), meta.groupId, "group") : null, fieldRow(t("chat.card.sourceId"), meta.fromSessionId, "source")), body ? (0, react.createElement)("pre", {
		key: "text",
		className: "sm-chat-card-text"
	}, body) : (0, react.createElement)("div", {
		key: "empty",
		className: "sm-chat-card-empty"
	}, t("chat.card.empty"))) : null);
}
/**
* Build the keyed-cell component for one host node kind.
* Card-marked messages render the card; everything else is delegated to the
* host's shipped renderer, so no other user/trigger message changes.
*/
function createCardComponent(key, ours) {
	return function SupermemoryChatNodeCard(props) {
		const [active, setActive] = (0, react.useState)(() => isPluginActive());
		(0, react.useEffect)(() => subscribePluginActive(setActive), []);
		const env = props.smCardEnv;
		const node = props.node;
		const meta = active ? cardMetaOf(node?.data?.source) : void 0;
		if (!meta) {
			const Original = env?.findOriginal(key, ours);
			if (Original !== void 0) return (0, react.createElement)(Original, delegationProps(props, env));
			const fallback = contentText(node?.data?.content);
			return fallback ? (0, react.createElement)("div", {
				key: "fallback",
				className: "sm-chat-card-fallback"
			}, (0, react.createElement)("pre", {
				key: "text",
				className: "sm-chat-card-text"
			}, fallback)) : null;
		}
		return (0, react.createElement)(SupermemoryCard, {
			meta,
			env,
			node
		});
	};
}
/** Register one cell (called for both directions). */
function registerCell(ctx, key) {
	const id = "supermemory-chat-card-" + key;
	return ctx.slots.register({
		name: "conversation.chat.node",
		key,
		id,
		priority: -100,
		locale: CHAT_LOCALE_NS,
		inject: () => ({
			smCardEnv: {
				t: translator(ctx),
				findOriginal: (target, ours) => findOriginal(ctx, target, ours)
			},
			...key === "user" || key === "steering" ? {
				renderSlotChain: () => null,
				renderSlot: () => null
			} : {}
		})
	}, createCardComponent(key, id));
}
/** Inject the card stylesheet once per page. */
function ensureCss() {
	if (typeof document === "undefined") return;
	if (document.getElementById(CSS_ID)) return;
	const style = document.createElement("style");
	style.id = CSS_ID;
	style.textContent = `
.sm-chat-card{margin:6px 0;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:10px;background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.03));overflow:hidden;font-size:12.5px}
.sm-chat-card-head{display:flex;align-items:center;gap:8px;width:100%;padding:8px 12px;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.sm-chat-card-head:hover{background:rgba(255,255,255,.04)}
.sm-chat-card-dot{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.08));font-size:11px;opacity:.85}
.sm-chat-card-title{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-chat-card-badge{flex:none;font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));opacity:.8}
.sm-chat-card-time{flex:none;margin-left:auto;font-size:11px;opacity:.55}
.sm-chat-card-chevron{flex:none;font-size:11px;opacity:.6}
.sm-chat-card-body{padding:0 12px 10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-chat-card-fields{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:8px 0}
.sm-chat-card-field{display:contents}
.sm-chat-card-field-k{opacity:.6;white-space:nowrap}
.sm-chat-card-field-v{min-width:0;word-break:break-word}
.sm-chat-card-text{margin:0;padding:8px;border-radius:8px;background:rgba(0,0,0,.18);white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:1.5}
.sm-chat-card-empty{opacity:.6;padding:6px 0}
.sm-chat-card-fallback{margin:6px 0}
`;
	document.head.append(style);
}
/**
* Mount the two shadowing card cells.
*
* If the shell does not expose raw registrations, the plugin deliberately does
* NOT shadow anything: replacing a cell without a way to delegate would blank
* every ordinary user message. That degradation is logged (never silent).
* @param ctx - browser root context.
*/
function attachChatCards(ctx) {
	if (typeof ctx.slots.entries !== "function") {
		console.warn("supermemory: conversation.chat.node entries() unavailable; hub/branch chat card not mounted");
		return () => {};
	}
	ensureCss();
	const dispose = ctx.slots.inject("conversation.chat.node", () => {
		const disposers = [
			"user",
			"steering",
			"turn-trigger",
			"context"
		].map((cell) => registerCell(ctx, cell));
		return () => {
			for (const off of disposers) try {
				off();
			} catch {}
		};
	});
	return typeof dispose === "function" ? dispose : () => {};
}
// src/client/right-sidebar.tsx
/** Unique provider/slot key for the right-sidebar tab body. */
const RIGHT_BRANCHES_ID = "@frogmoo/dsh-supermemory/running-branches";
/** Tab kind passed to `ctx.sidebarRight.openTab(...)`. */
const RIGHT_BRANCHES_KIND = "supermemory-running-branches";
/** Built-in DSH 0.3 resource URI that renders a native conversation inside the right sidebar. */
function nativeSidebarChatAddress(sessionId) {
	return `dsh-resource://subagentchat/session/${encodeURIComponent(sessionId)}`;
}
const RIGHT_CSS_ID = "dsh-supermemory-right-sidebar-css";
const ACTIVE_POLL_MS = 2500;
const IDLE_POLL_MS = 1e4;
const RECENT_WINDOW_MS = 6e5;
const RIGHT_SIDEBAR_CSS = `
@keyframes sm-rb-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}

/* ---- session header utility trigger ---- */
.sm-rb-hdr-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);font-family:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease,border-color .12s ease}
.sm-rb-hdr-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-hdr-btn[data-active="true"]{color:var(--dsw-alias-label-primary,#f9fafb);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 10%,transparent)}
.sm-rb-hdr-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-state-success-primary,#22c55e);animation:sm-rb-pulse 1.6s ease-in-out infinite}
.sm-rb-hdr-dot[data-muted="true"]{background:var(--dsw-alias-link,#7aaaff);animation:none;opacity:.85}
.sm-rb-hdr-count{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;font-size:10.5px;font-weight:650;line-height:1;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 22%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.sm-rb-hdr-count[data-muted="true"]{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.1));color:var(--dsw-alias-label-secondary,#a1a1aa)}

/* ---- right sidebar tab root ---- */
.sm-rb-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary,#f9fafb);background:var(--dsw-alias-bg-base,#151517);font-size:12.5px;line-height:1.45;-webkit-font-smoothing:antialiased}
.sm-rb-root *{box-sizing:border-box}
.sm-rb-top{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-base,#151517);flex:none}
.sm-rb-top-row{display:flex;align-items:center;gap:6px;min-width:0}
.sm-rb-title{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-rb-grow{flex:1;min-width:4px}
.sm-rb-seg{display:inline-flex;align-items:center;padding:2px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));background:var(--dsw-alias-bg-layer-1,#1f1f21);gap:2px;width:100%}
.sm-rb-seg-btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);padding:4px 8px;font-size:11.5px;font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}
.sm-rb-seg-btn:hover{color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-seg-btn[data-active="true"]{background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-primary,#f9fafb);font-weight:650}
.sm-rb-seg-num{font-size:10.5px;padding:0 5px;border-radius:999px;background:rgba(255,255,255,.08);color:inherit;line-height:15px}

.sm-rb-summary-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-rb-summary-pills{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.sm-rb-stamp{font-size:10.5px;color:var(--dsw-alias-label-secondary,#a1a1aa);opacity:.78;font-variant-numeric:tabular-nums;white-space:nowrap}

.sm-rb-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:7px;background:var(--dsw-alias-bg-layer-1,#1f1f21);color:var(--dsw-alias-label-primary,#f9fafb);padding:4px 8px;font-size:11.5px;font-weight:500;font-family:inherit;line-height:1.25;cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease}
.sm-rb-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.26));background:var(--dsw-alias-bg-layer-2,#2c2c2e)}
.sm-rb-btn:disabled{opacity:.5;cursor:not-allowed}
.sm-rb-btn[data-variant="primary"]{background:var(--dsw-alias-link,#3b82f6);border-color:transparent;color:#fff;font-weight:600}
.sm-rb-btn[data-variant="primary"]:hover:not(:disabled){filter:brightness(1.08)}
.sm-rb-btn[data-variant="ghost"]{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-rb-btn[data-variant="ghost"]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-btn[data-variant="danger"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 45%,transparent);color:var(--dsw-alias-state-error-primary,#f87171);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 10%,transparent)}

.sm-rb-body{flex:1;min-height:0;overflow:auto;padding:10px 12px 18px;display:flex;flex-direction:column;gap:10px}
.sm-rb-group{display:flex;flex-direction:column;gap:8px}
.sm-rb-group + .sm-rb-group{margin-top:4px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08))}
.sm-rb-section-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;font-weight:650;color:var(--dsw-alias-label-secondary,#a1a1aa);padding:2px 2px}
.sm-rb-section-toggle{display:flex;align-items:center;gap:6px;width:100%;padding:4px 5px;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#a1a1aa);font-family:inherit;font-size:11.5px;font-weight:650;cursor:pointer;text-align:left;transition:background .12s ease,color .12s ease}
.sm-rb-section-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-chevron{display:inline-block;width:12px;text-align:center;font-size:10px;transition:transform .14s ease}
.sm-rb-chevron[data-open="true"]{transform:rotate(90deg)}

.sm-rb-card{display:flex;flex-direction:column;gap:6px;padding:10px 11px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:var(--dsw-alias-bg-layer-1,#1f1f21);cursor:pointer;transition:border-color .14s ease,background .14s ease,box-shadow .14s ease}
.sm-rb-card:hover{border-color:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 60%,transparent);box-shadow:0 2px 10px rgba(0,0,0,.16)}
.sm-rb-card:focus-visible{outline:2px solid var(--dsw-alias-link,#7aaaff);outline-offset:2px}
.sm-rb-card[data-state="working"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 35%,transparent)}
.sm-rb-card[data-state="failed"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 38%,transparent)}
.sm-rb-card-head{display:flex;align-items:center;gap:6px;min-width:0}
.sm-rb-card-title{flex:1;min-width:0;font-weight:650;font-size:12.5px;color:var(--dsw-alias-label-primary,#f9fafb);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-rb-task{font-size:12px;color:var(--dsw-alias-label-secondary,#a1a1aa);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;line-height:1.45}
.sm-rb-meta-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.sm-rb-pill{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:550;line-height:16px;background:var(--dsw-alias-bg-layer-2,#2c2c2e);color:var(--dsw-alias-label-secondary,#a1a1aa);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sm-rb-pill[data-tone="working"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 18%,transparent);color:var(--dsw-alias-state-success-primary,#22c55e)}
.sm-rb-pill[data-tone="done"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 14%,transparent);color:var(--dsw-alias-state-success-primary,#4ade80)}
.sm-rb-pill[data-tone="failed"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 18%,transparent);color:var(--dsw-alias-state-error-primary,#f87171)}
.sm-rb-pill[data-tone="accent"]{background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 16%,transparent);color:var(--dsw-alias-link,#7aaaff)}
.sm-rb-elapsed{font-size:11px;color:var(--dsw-alias-state-success-primary,#4ade80);font-variant-numeric:tabular-nums;white-space:nowrap}
.sm-rb-ago{font-size:11px;color:var(--dsw-alias-label-secondary,#a1a1aa);white-space:nowrap}
.sm-rb-err-line{font-size:11.5px;color:var(--dsw-alias-state-error-primary,#f87171);line-height:1.4;word-break:break-word}

.sm-rb-empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:22px 14px;border:1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,.12));border-radius:10px;color:var(--dsw-alias-label-secondary,#a1a1aa)}
.sm-rb-empty-title{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-empty-hint{font-size:11.5px;line-height:1.5}
.sm-rb-switch-hint{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 12%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-link,#7aaaff) 30%,transparent);font-size:11.5px;color:var(--dsw-alias-label-primary,#f9fafb)}
.sm-rb-banner{padding:6px 9px;border-radius:8px;font-size:11.5px;line-height:1.4;background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#22c55e) 14%,transparent);color:var(--dsw-alias-state-success-primary,#4ade80)}
.sm-rb-banner[data-tone="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ef4444) 14%,transparent);color:var(--dsw-alias-state-error-primary,#f87171)}

/* ---- narrow-pane adjustments when rendering shared renderBranchDetail ---- */
.sm-rb-detail{flex:1;min-height:0;overflow:auto;padding:10px 12px 18px;display:flex;flex-direction:column;gap:10px}
.sm-rb-detail .sm-card,.sm-rb-detail .sm-failure-card{padding:11px 12px;border-radius:10px}
.sm-rb-detail .sm-meta-grid{grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:6px}
.sm-rb-detail .sm-crumb{gap:6px;padding-bottom:6px}
.sm-rb-rename-bar{display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));background:var(--dsw-alias-bg-layer-1,#1f1f21)}
.sm-rb-rename-input{flex:1;min-width:0;padding:5px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));background:var(--dsw-alias-bg-base,#151517);color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12px;outline:none}
.sm-rb-rename-input:focus{border-color:var(--dsw-alias-link,#7aaaff)}
`;
function installRightSidebarCss() {
	if (typeof document === "undefined") return;
	if (document.getElementById(RIGHT_CSS_ID)) return;
	const style = document.createElement("style");
	style.id = RIGHT_CSS_ID;
	style.textContent = RIGHT_SIDEBAR_CSS;
	document.head.appendChild(style);
}
/** Human-readable running duration (`已运行 1 分 24 秒`). */
function formatElapsed(startedAt, now, t) {
	const sec = Math.max(0, Math.floor((now - startedAt) / 1e3));
	if (sec < 60) return t("rightSidebar.elapsed.sec", { count: sec });
	const totalMin = Math.floor(sec / 60);
	const remSec = sec % 60;
	if (totalMin < 60) return t("rightSidebar.elapsed.min", {
		min: totalMin,
		sec: remSec
	});
	return t("rightSidebar.elapsed.hour", {
		hour: Math.floor(totalMin / 60),
		min: totalMin % 60
	});
}
function fmtClock(ms) {
	if (!Number.isFinite(ms) || ms <= 0) return "";
	const d = new Date(ms);
	const pad = (n) => String(n).padStart(2, "0");
	return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function useResolvedContext(props) {
	const propSessionId = String(props.sessionId ?? "");
	const hookSessionInfo = typeof props.useSessions === "function" ? props.useSessions((state) => {
		const byId = state?.byId ?? {};
		if (propSessionId) {
			const direct = byId[propSessionId];
			const directCwd = direct?.cwd ?? direct?.header?.cwd;
			if (typeof directCwd === "string" && directCwd) return `${propSessionId}\0${directCwd}`;
		}
		for (const row of Object.values(byId)) {
			if ((row?.retainedBy?.mainView ?? 0) <= 0) continue;
			const sid = String(row?.id ?? propSessionId);
			const rowCwd = row?.cwd ?? row?.header?.cwd;
			if (typeof rowCwd === "string" && rowCwd) return `${sid}\0${rowCwd}`;
		}
		return `${propSessionId}\0`;
	}) : `${propSessionId}\0`;
	const sep = hookSessionInfo.indexOf("\0");
	const hubSessionId = (sep >= 0 ? hookSessionInfo.slice(0, sep) : propSessionId) || propSessionId;
	const sessionCwd = sep >= 0 ? hookSessionInfo.slice(sep + 1) : "";
	const workspaceCwd = typeof props.useWorkspaces === "function" ? props.useWorkspaces((state) => resolveWorkspaceCwdFromSnapshot(hubSessionId, state)) : "";
	return {
		hubSessionId,
		cwd: sessionCwd || workspaceCwd || props.resolveCwd(hubSessionId) || ""
	};
}
const snapshotPool = /* @__PURE__ */ new Map();
function notifyEntry(entry) {
	for (const listener of entry.listeners) try {
		listener();
	} catch {}
}
function scheduleNextPoll(entry) {
	if (entry.timer) {
		clearTimeout(entry.timer);
		entry.timer = void 0;
	}
	if (entry.listeners.size === 0) return;
	if (typeof document !== "undefined" && document.hidden) return;
	const delay = (entry.snapshot?.workspaceRunning.length ?? 0) > 0 ? ACTIVE_POLL_MS : IDLE_POLL_MS;
	entry.timer = setTimeout(() => {
		entry.timer = void 0;
		fetchSnapshot(entry, false);
	}, delay);
}
async function fetchSnapshot(entry, manual) {
	if (entry.listeners.size === 0) return;
	if (entry.inFlight) {
		if (manual) {
			entry.pendingRefresh = true;
			entry.refreshing = true;
			notifyEntry(entry);
		}
		return;
	}
	if (entry.timer) {
		clearTimeout(entry.timer);
		entry.timer = void 0;
	}
	if (!entry.cwd) {
		entry.loading = false;
		entry.refreshing = false;
		entry.snapshot = void 0;
		entry.error = void 0;
		notifyEntry(entry);
		return;
	}
	entry.inFlight = true;
	if (manual) {
		entry.refreshing = true;
		notifyEntry(entry);
	}
	try {
		entry.snapshot = await entry.api.listRunningBranches(entry.cwd, entry.hubSessionId || void 0, RECENT_WINDOW_MS);
		entry.error = void 0;
		entry.lastRefreshedAt = Date.now();
	} catch (error) {
		entry.error = error instanceof Error ? error.message : String(error);
	} finally {
		entry.inFlight = false;
		entry.loading = false;
		const runAgain = entry.pendingRefresh && entry.listeners.size > 0;
		entry.pendingRefresh = false;
		if (!runAgain) entry.refreshing = false;
		notifyEntry(entry);
		if (runAgain) fetchSnapshot(entry, true);
		else scheduleNextPoll(entry);
	}
}
function subscribeRunningSnapshot(api, cwd, hubSessionId, onChange) {
	const key = `${cwd}\0${hubSessionId}`;
	let entry = snapshotPool.get(key);
	if (!entry) {
		entry = {
			key,
			cwd,
			hubSessionId,
			api,
			loading: Boolean(cwd),
			refreshing: false,
			lastRefreshedAt: 0,
			inFlight: false,
			pendingRefresh: false,
			listeners: /* @__PURE__ */ new Set()
		};
		if (typeof document !== "undefined") {
			const handler = () => {
				if (!document.hidden && entry && entry.listeners.size > 0) fetchSnapshot(entry, false);
			};
			entry.visibilityHandler = handler;
			document.addEventListener("visibilitychange", handler);
		}
		snapshotPool.set(key, entry);
	} else entry.api = api;
	entry.listeners.add(onChange);
	if (!entry.snapshot && !entry.inFlight) fetchSnapshot(entry, false);
	else if (!entry.timer) scheduleNextPoll(entry);
	return {
		get: () => ({
			snapshot: entry.snapshot,
			loading: entry.loading,
			refreshing: entry.refreshing,
			lastRefreshedAt: entry.lastRefreshedAt,
			error: entry.error
		}),
		refresh: (manual = true) => {
			fetchSnapshot(entry, manual);
		},
		dispose: () => {
			entry.listeners.delete(onChange);
			if (entry.listeners.size === 0) {
				if (entry.timer) clearTimeout(entry.timer);
				if (entry.visibilityHandler && typeof document !== "undefined") document.removeEventListener("visibilitychange", entry.visibilityHandler);
				snapshotPool.delete(key);
			}
		}
	};
}
function useRunningBranches(api, cwd, hubSessionId) {
	const [, bump] = (0, react.useState)(0);
	const subRef = (0, react.useRef)(void 0);
	(0, react.useEffect)(() => {
		const sub = subscribeRunningSnapshot(api, cwd, hubSessionId, () => bump((n) => n + 1));
		subRef.current = sub;
		bump((n) => n + 1);
		return () => {
			sub.dispose();
			if (subRef.current === sub) subRef.current = void 0;
		};
	}, [
		api,
		cwd,
		hubSessionId
	]);
	const state = subRef.current?.get() ?? {
		snapshot: void 0,
		loading: Boolean(cwd),
		refreshing: false,
		lastRefreshedAt: 0,
		error: void 0
	};
	const refresh = (0, react.useCallback)((manual = true) => {
		subRef.current?.refresh(manual);
	}, []);
	return {
		...state,
		refresh
	};
}
function RunningBranchesHeaderButton(props) {
	(0, react.useEffect)(() => {
		installRightSidebarCss();
	}, []);
	const [active, setActive] = (0, react.useState)(() => isPluginActive());
	(0, react.useEffect)(() => subscribePluginActive(setActive), []);
	const { hubSessionId, cwd } = useResolvedContext(props);
	const { snapshot } = useRunningBranches(props.api, active ? cwd : "", active ? hubSessionId : "");
	if (!active) return null;
	const hubCount = snapshot?.hubRunning.length ?? 0;
	const wsCount = snapshot?.workspaceRunning.length ?? 0;
	const hasHubRunning = hubCount > 0;
	const hasWsOnly = !hasHubRunning && wsCount > 0;
	const title = hasHubRunning ? props.t("rightSidebar.headerBtn.running", { count: hubCount }) : hasWsOnly ? props.t("rightSidebar.headerBtn.wsRunning", { count: wsCount }) : props.t("rightSidebar.headerBtn.tip");
	return (0, react.createElement)("button", {
		type: "button",
		className: "sm-rb-hdr-btn",
		"data-active": hasHubRunning ? "true" : void 0,
		title,
		"aria-label": title,
		onClick: props.openTab
	}, (0, react.createElement)(SupermemoryIcon, {
		size: 14,
		active: hasHubRunning
	}), (0, react.createElement)("span", { key: "lbl" }, props.t("rightSidebar.headerBtn")), hasHubRunning ? (0, react.createElement)("span", {
		key: "dot",
		className: "sm-rb-hdr-dot",
		"aria-hidden": true
	}) : hasWsOnly ? (0, react.createElement)("span", {
		key: "dot-m",
		className: "sm-rb-hdr-dot",
		"data-muted": "true",
		"aria-hidden": true
	}) : null, hasHubRunning ? (0, react.createElement)("span", {
		key: "cnt",
		className: "sm-rb-hdr-count"
	}, String(hubCount)) : hasWsOnly ? (0, react.createElement)("span", {
		key: "cnt-m",
		className: "sm-rb-hdr-count",
		"data-muted": "true"
	}, String(wsCount)) : null);
}
function itemFailureReason(item, t) {
	if (!item.failureReason && !item.failureReasonKey) return "";
	return failureReasonText({
		reason: item.failureReason ?? "",
		reasonKey: item.failureReasonKey,
		reasonParams: item.failureReasonParams
	}, t);
}
function RunningBranchesSidebarTab(props) {
	(0, react.useEffect)(() => {
		installCss$1();
		installRightSidebarCss();
	}, []);
	const [active, setActive] = (0, react.useState)(() => isPluginActive());
	(0, react.useEffect)(() => subscribePluginActive(setActive), []);
	const { api, t, openBranchInSidebar } = props;
	const { hubSessionId, cwd } = useResolvedContext(props);
	const [scope, setScope] = (0, react.useState)("hub");
	const [completedOpenOverride, setCompletedOpenOverride] = (0, react.useState)(void 0);
	const [clockMs, setClockMs] = (0, react.useState)(() => Date.now());
	const [actionBusyId, setActionBusyId] = (0, react.useState)("");
	const quickActionLock = (0, react.useRef)(false);
	const [ignoreConfirmId, setIgnoreConfirmId] = (0, react.useState)("");
	const [notice, setNotice] = (0, react.useState)(void 0);
	const [selectedBranchId, setSelectedBranchId] = (0, react.useState)("");
	const [branchDetail, setBranchDetail] = (0, react.useState)(void 0);
	const [branchDetailLoading, setBranchDetailLoading] = (0, react.useState)(false);
	const [catalog, setCatalog] = (0, react.useState)(void 0);
	const [resumeModel, setResumeModel] = (0, react.useState)("");
	const [detailIgnoreConfirm, setDetailIgnoreConfirm] = (0, react.useState)(false);
	const [expandedDispatches, setExpandedDispatches] = (0, react.useState)(() => /* @__PURE__ */ new Set());
	const [renameDraft, setRenameDraft] = (0, react.useState)(void 0);
	const [detailBusy, setDetailBusy] = (0, react.useState)(false);
	const detailBusyLock = (0, react.useRef)(false);
	const detailSeqRef = (0, react.useRef)(0);
	const selectedBranchRef = (0, react.useRef)("");
	(0, react.useEffect)(() => {
		selectedBranchRef.current = selectedBranchId;
	}, [selectedBranchId]);
	const { snapshot, loading, refreshing, lastRefreshedAt, error, refresh } = useRunningBranches(api, active ? cwd : "", active ? hubSessionId : "");
	const refreshDetailCatalog = (0, react.useCallback)(async () => {
		try {
			const next = await api.listModelCatalog();
			setCatalog(next);
		} catch {}
	}, [api]);
	const loadBranchDetail = (0, react.useCallback)(async (branchId, silent = false) => {
		await loadBranchDetailGuarded({
			branchId,
			cwd,
			silent,
			seqRef: detailSeqRef,
			selectedRef: selectedBranchRef,
			t,
			fetchDetail: (targetCwd, targetId) => api.getBranchDetail(targetCwd, targetId),
			onDetail: setBranchDetail,
			onLoading: setBranchDetailLoading,
			onNotice: setNotice,
			needsCatalog: (next) => Boolean(next?.failure?.canResume),
			onNeedsCatalog: () => {
				refreshDetailCatalog();
			}
		});
	}, [
		api,
		cwd,
		refreshDetailCatalog,
		t
	]);
	const openDetail = (0, react.useCallback)((branchId) => {
		selectedBranchRef.current = branchId;
		lastSnapSigRef.current = {
			branchId,
			sig: ""
		};
		setSelectedBranchId(branchId);
		setBranchDetail(void 0);
		setBranchDetailLoading(Boolean(cwd));
		setResumeModel("");
		setDetailIgnoreConfirm(false);
		setExpandedDispatches(/* @__PURE__ */ new Set());
		setRenameDraft(void 0);
		setNotice(cwd ? void 0 : {
			text: t("rightSidebar.empty.noWorkspace"),
			tone: "error"
		});
	}, [cwd, t]);
	(0, react.useEffect)(() => {
		if (!selectedBranchId) return;
		loadBranchDetail(selectedBranchId, false);
	}, [selectedBranchId, loadBranchDetail]);
	const selectedSnapSig = (0, react.useMemo)(() => {
		if (!selectedBranchId || !snapshot) return "";
		return branchSnapshotSignature([
			...snapshot.workspaceRunning,
			...snapshot.workspaceFailed ?? [],
			...snapshot.workspaceCompleted ?? []
		].find((item) => item.branchSessionId === selectedBranchId));
	}, [selectedBranchId, snapshot]);
	const lastSnapSigRef = (0, react.useRef)({
		branchId: "",
		sig: ""
	});
	(0, react.useEffect)(() => {
		if (!selectedBranchId || !selectedSnapSig) return;
		const prev = lastSnapSigRef.current;
		if (prev.branchId === selectedBranchId && prev.sig && prev.sig !== selectedSnapSig) loadBranchDetail(selectedBranchId, true);
		lastSnapSigRef.current = {
			branchId: selectedBranchId,
			sig: selectedSnapSig
		};
	}, [
		selectedBranchId,
		selectedSnapSig,
		loadBranchDetail
	]);
	const toggleDispatch = (0, react.useCallback)((dispatchId) => {
		setExpandedDispatches((prev) => {
			const next = new Set(prev);
			if (next.has(dispatchId)) next.delete(dispatchId);
			else next.add(dispatchId);
			return next;
		});
	}, []);
	const onDetailResume = (0, react.useCallback)((branchId) => {
		if (!cwd) return;
		runSingleFlight(detailBusyLock, async () => {
			setDetailBusy(true);
			setNotice(void 0);
			try {
				const failure = branchDetail?.failure;
				const options = {};
				if (resumeModel) {
					const slash = resumeModel.indexOf("/");
					if (slash > 0) {
						options.provider = resumeModel.slice(0, slash);
						options.model = resumeModel.slice(slash + 1);
					}
				} else if (failure && failure.retryable && !mustSwitchModelOf(failure)) options.retrySameModel = true;
				const res = await api.resumeBranch(cwd, branchId, options);
				if (res.status === "ok") {
					setNotice({
						text: res.message || t("rightSidebar.preview.resumed"),
						tone: "ok"
					});
					setResumeModel("");
					refresh(true);
					await loadBranchDetail(branchId, true);
				} else setNotice({
					text: res.message || t("error.generic"),
					tone: "error"
				});
			} catch (err) {
				setNotice({
					text: err instanceof Error ? err.message : String(err),
					tone: "error"
				});
			} finally {
				setDetailBusy(false);
			}
		});
	}, [
		api,
		branchDetail?.failure,
		cwd,
		loadBranchDetail,
		refresh,
		resumeModel,
		t
	]);
	const onDetailIgnore = (0, react.useCallback)((branchId) => {
		if (!cwd) return;
		runSingleFlight(detailBusyLock, async () => {
			setDetailBusy(true);
			setNotice(void 0);
			try {
				const res = await api.ignoreBranchFailure(cwd, branchId);
				if (res.status === "ok") {
					setDetailIgnoreConfirm(false);
					setNotice({
						text: res.message || t("rightSidebar.preview.ignored"),
						tone: "ok"
					});
					refresh(true);
					await loadBranchDetail(branchId, true);
				} else setNotice({
					text: res.message || t("error.generic"),
					tone: "error"
				});
			} catch (err) {
				setNotice({
					text: err instanceof Error ? err.message : String(err),
					tone: "error"
				});
			} finally {
				setDetailBusy(false);
			}
		});
	}, [
		api,
		cwd,
		loadBranchDetail,
		refresh,
		t
	]);
	const onDetailSaveRename = (0, react.useCallback)(() => {
		if (!cwd || !renameDraft) return;
		const nextTitle = renameDraft.value.trim();
		if (!nextTitle) return;
		const targetId = renameDraft.id;
		runSingleFlight(detailBusyLock, async () => {
			setDetailBusy(true);
			setNotice(void 0);
			try {
				const res = await api.renameSessionTitle(cwd, targetId, nextTitle);
				if (res.status === "ok") {
					setRenameDraft(void 0);
					setNotice({
						text: res.message || t("ok.saved"),
						tone: "ok"
					});
					refresh(true);
					await loadBranchDetail(targetId, true);
				} else setNotice({
					text: res.message || t("error.generic"),
					tone: "error"
				});
			} catch (err) {
				setNotice({
					text: err instanceof Error ? err.message : String(err),
					tone: "error"
				});
			} finally {
				setDetailBusy(false);
			}
		});
	}, [
		api,
		cwd,
		loadBranchDetail,
		refresh,
		renameDraft,
		t
	]);
	const onDetailResetTitle = (0, react.useCallback)((branchId) => {
		if (!cwd) return;
		runSingleFlight(detailBusyLock, async () => {
			setDetailBusy(true);
			setNotice(void 0);
			try {
				const res = await api.resetSessionTitle(cwd, branchId);
				if (res.status === "ok") {
					setNotice({
						text: res.message || t("ok.saved"),
						tone: "ok"
					});
					refresh(true);
					await loadBranchDetail(branchId, true);
				} else setNotice({
					text: res.message || t("error.generic"),
					tone: "error"
				});
			} catch (err) {
				setNotice({
					text: err instanceof Error ? err.message : String(err),
					tone: "error"
				});
			} finally {
				setDetailBusy(false);
			}
		});
	}, [
		api,
		cwd,
		loadBranchDetail,
		refresh,
		t
	]);
	const runningItems = (0, react.useMemo)(() => scope === "hub" ? snapshot?.hubRunning ?? [] : snapshot?.workspaceRunning ?? [], [scope, snapshot]);
	const failedItems = (0, react.useMemo)(() => {
		if (!snapshot) return [];
		if (scope === "hub") return snapshot.hubFailed ?? snapshot.hubRecent.filter((r) => r.status === "failed");
		return snapshot.workspaceFailed ?? snapshot.workspaceRecent.filter((r) => r.status === "failed");
	}, [scope, snapshot]);
	const completedItems = (0, react.useMemo)(() => {
		if (!snapshot) return [];
		if (scope === "hub") return snapshot.hubCompleted ?? snapshot.hubRecent.filter((r) => r.status !== "failed");
		return snapshot.workspaceCompleted ?? snapshot.workspaceRecent.filter((r) => r.status !== "failed");
	}, [scope, snapshot]);
	const hubTotal = (snapshot?.hubRunning.length ?? 0) + (snapshot?.hubFailed?.length ?? 0) + (snapshot?.hubCompleted?.length ?? 0);
	const wsTotal = (snapshot?.workspaceRunning.length ?? 0) + (snapshot?.workspaceFailed?.length ?? 0) + (snapshot?.workspaceCompleted?.length ?? 0);
	const scopedTotal = runningItems.length + failedItems.length + completedItems.length;
	(0, react.useEffect)(() => {
		if (runningItems.length === 0) return;
		setClockMs(Date.now());
		const id = setInterval(() => setClockMs(Date.now()), 1e3);
		return () => clearInterval(id);
	}, [runningItems.length]);
	const quickActions = (0, react.useMemo)(() => createQuickBranchActions({
		api,
		cwd,
		lockRef: quickActionLock,
		t,
		onBusyChange: setActionBusyId,
		onNotice: setNotice,
		onClearIgnoreConfirm: () => setIgnoreConfirmId(""),
		onRefresh: () => refresh(true)
	}), [
		api,
		cwd,
		refresh,
		t
	]);
	const onQuickResume = (0, react.useCallback)((branchId) => {
		quickActions.quickResume(branchId);
	}, [quickActions]);
	const onIgnoreFailure = (0, react.useCallback)((branchId) => {
		quickActions.ignoreFailure(branchId);
	}, [quickActions]);
	const completedOpen = completedOpenOverride ?? true;
	if (!active) return null;
	if (selectedBranchId) return (0, react.createElement)("div", { className: "sm-rb-root" }, (0, react.createElement)("div", {
		key: "detail-wrap",
		className: "sm-rb-detail"
	}, notice ? (0, react.createElement)("div", {
		key: "notice",
		className: "sm-rb-banner",
		"data-tone": notice.tone
	}, notice.text) : null, renameDraft ? (0, react.createElement)("div", {
		key: "rename",
		className: "sm-rb-rename-bar"
	}, (0, react.createElement)("input", {
		key: "in",
		className: "sm-rb-rename-input",
		value: renameDraft.value,
		disabled: detailBusy,
		onChange: (event) => setRenameDraft({
			id: renameDraft.id,
			value: event.target.value
		}),
		onKeyDown: (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				onDetailSaveRename();
			}
			if (event.key === "Escape") {
				event.preventDefault();
				setRenameDraft(void 0);
			}
		}
	}), (0, react.createElement)("button", {
		key: "save",
		type: "button",
		className: "sm-rb-btn",
		"data-variant": "primary",
		disabled: detailBusy || !renameDraft.value.trim(),
		onClick: onDetailSaveRename
	}, t("memory.save")), (0, react.createElement)("button", {
		key: "cancel",
		type: "button",
		className: "sm-rb-btn",
		"data-variant": "ghost",
		disabled: detailBusy,
		onClick: () => setRenameDraft(void 0)
	}, t("memory.cancel"))) : null, renderBranchDetail({
		t,
		branchSessionId: selectedBranchId,
		detail: branchDetail,
		loading: branchDetailLoading,
		busy: detailBusy,
		catalog,
		resumeModel,
		setResumeModel,
		onRefreshCatalogs: () => {
			refreshDetailCatalog();
		},
		ignoreConfirm: detailIgnoreConfirm,
		onIgnoreRequest: () => setDetailIgnoreConfirm(true),
		onIgnoreCancel: () => setDetailIgnoreConfirm(false),
		onBack: () => {
			setSelectedBranchId("");
			setBranchDetail(void 0);
			setBranchDetailLoading(false);
			setDetailIgnoreConfirm(false);
			setRenameDraft(void 0);
			setNotice(void 0);
		},
		onRefresh: () => {
			refresh(true);
			loadBranchDetail(selectedBranchId, false);
		},
		onBrowseFull: (id) => openBranchInSidebar(id),
		onOpenDsh: (id) => api.openSession(id),
		onRename: (id, currentTitle) => setRenameDraft({
			id,
			value: currentTitle
		}),
		onResetTitle: onDetailResetTitle,
		onResumeBranch: onDetailResume,
		onIgnoreFailure: onDetailIgnore,
		expandedDispatches,
		onToggleDispatch: toggleDispatch,
		compact: true
	})));
	const renderCard = (item) => {
		const isWorking = item.status === "working";
		const isFailed = item.status === "failed";
		const errText = isFailed ? itemFailureReason(item, t) : "";
		const busyThis = actionBusyId === item.branchSessionId;
		return (0, react.createElement)("div", {
			key: item.branchSessionId,
			className: "sm-rb-card",
			"data-state": isWorking ? "working" : isFailed ? "failed" : "idle",
			role: "button",
			tabIndex: 0,
			onClick: (event) => {
				if (isInteractiveClickTarget(event?.target, event?.currentTarget)) return;
				openDetail(item.branchSessionId);
			},
			onKeyDown: (event) => {
				if (event.target !== event.currentTarget) return;
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					openDetail(item.branchSessionId);
				}
			}
		}, (0, react.createElement)("div", {
			key: "h",
			className: "sm-rb-card-head"
		}, isWorking ? (0, react.createElement)("span", {
			key: "dot",
			className: "sm-rb-hdr-dot",
			"aria-hidden": true
		}) : null, (0, react.createElement)("span", {
			key: "title",
			className: "sm-rb-card-title",
			title: item.title
		}, item.title), isWorking ? (0, react.createElement)("span", {
			key: "el",
			className: "sm-rb-elapsed"
		}, formatElapsed(item.startedAt, clockMs, t)) : (0, react.createElement)("span", {
			key: "st",
			className: "sm-rb-pill",
			"data-tone": isFailed ? "failed" : "done"
		}, isFailed ? t("rightSidebar.recent.failed") : t("rightSidebar.recent.done"))), item.task ? (0, react.createElement)("div", {
			key: "task",
			className: "sm-rb-task"
		}, item.task) : null, errText ? (0, react.createElement)("div", {
			key: "err",
			className: "sm-rb-err-line"
		}, errText) : null, (0, react.createElement)("div", {
			key: "meta",
			className: "sm-rb-meta-row"
		}, item.topicSetTitle ? (0, react.createElement)("span", {
			key: "ts",
			className: "sm-rb-pill",
			"data-tone": "accent"
		}, item.topicSetTitle) : null, item.groupId ? (0, react.createElement)("span", {
			key: "grp",
			className: "sm-rb-pill",
			"data-tone": "accent"
		}, t("branches.group")) : null, item.shared ? (0, react.createElement)("span", {
			key: "sh",
			className: "sm-rb-pill"
		}, t("branches.shared", { count: item.hubs.length - 1 })) : null, !isWorking ? (0, react.createElement)("span", {
			key: "ago",
			className: "sm-rb-ago"
		}, branchAgo(item.lastActivityAt, t)) : null, (0, react.createElement)("span", {
			key: "grow",
			className: "sm-rb-grow"
		}), (0, react.createElement)("button", {
			key: "native",
			type: "button",
			className: "sm-rb-btn",
			"data-variant": "ghost",
			onClick: (event) => {
				event.stopPropagation();
				openBranchInSidebar(item.branchSessionId);
			}
		}, t("rightSidebar.openNative")), (0, react.createElement)("button", {
			key: "open",
			type: "button",
			className: "sm-rb-btn",
			"data-variant": "ghost",
			onClick: (event) => {
				event.stopPropagation();
				api.openSession(item.branchSessionId);
			}
		}, t("rightSidebar.preview.openMain"))), isFailed ? (0, react.createElement)("div", {
			key: "fail-acts",
			className: "sm-rb-meta-row"
		}, item.canQuickResume ? (0, react.createElement)("button", {
			key: "res",
			type: "button",
			className: "sm-rb-btn",
			"data-variant": "primary",
			disabled: Boolean(actionBusyId),
			onClick: (event) => {
				event.stopPropagation();
				onQuickResume(item.branchSessionId);
			}
		}, t("rightSidebar.preview.resume")) : null, ignoreConfirmId !== item.branchSessionId ? (0, react.createElement)("button", {
			key: "ign",
			type: "button",
			className: "sm-rb-btn",
			"data-variant": "danger",
			disabled: Boolean(actionBusyId),
			onClick: (event) => {
				event.stopPropagation();
				setIgnoreConfirmId(item.branchSessionId);
			}
		}, t("rightSidebar.preview.ignore")) : [(0, react.createElement)("button", {
			key: "ign-ok",
			type: "button",
			className: "sm-rb-btn",
			"data-variant": "danger",
			disabled: busyThis,
			onClick: (event) => {
				event.stopPropagation();
				onIgnoreFailure(item.branchSessionId);
			}
		}, t("rightSidebar.preview.ignoreConfirm")), (0, react.createElement)("button", {
			key: "ign-cancel",
			type: "button",
			className: "sm-rb-btn",
			"data-variant": "ghost",
			disabled: busyThis,
			onClick: (event) => {
				event.stopPropagation();
				setIgnoreConfirmId("");
			}
		}, t("action.dismiss"))]) : null);
	};
	return (0, react.createElement)("div", { className: "sm-rb-root" }, (0, react.createElement)("div", {
		key: "top",
		className: "sm-rb-top"
	}, (0, react.createElement)("div", {
		key: "r1",
		className: "sm-rb-top-row"
	}, (0, react.createElement)(SupermemoryIcon, {
		size: 15,
		active: runningItems.length > 0
	}), (0, react.createElement)("span", {
		key: "title",
		className: "sm-rb-title"
	}, t("rightSidebar.title")), runningItems.length > 0 ? (0, react.createElement)("span", {
		key: "cnt",
		className: "sm-rb-pill",
		"data-tone": "working"
	}, t("rightSidebar.running.count", { count: runningItems.length })) : null, (0, react.createElement)("span", {
		key: "grow",
		className: "sm-rb-grow"
	}), (0, react.createElement)("button", {
		key: "ref",
		type: "button",
		className: "sm-rb-btn",
		"data-variant": "ghost",
		disabled: refreshing,
		onClick: () => {
			setNotice(void 0);
			refresh(true);
		}
	}, refreshing ? t("rightSidebar.refreshing") : t("hub.refresh")), (0, react.createElement)("button", {
		key: "panel",
		type: "button",
		className: "sm-rb-btn",
		"data-variant": "ghost",
		onClick: () => {
			if (!props.selectPanel("branches")) setNotice({
				text: t("rightSidebar.openPanel.failed"),
				tone: "error"
			});
		}
	}, t("rightSidebar.openPanel"))), (0, react.createElement)("div", {
		key: "seg",
		className: "sm-rb-seg",
		role: "tablist"
	}, (0, react.createElement)("button", {
		key: "hub",
		type: "button",
		role: "tab",
		"aria-selected": scope === "hub",
		className: "sm-rb-seg-btn",
		"data-active": scope === "hub" ? "true" : void 0,
		onClick: () => setScope("hub")
	}, (0, react.createElement)("span", { key: "l" }, t("rightSidebar.scope.hub")), (0, react.createElement)("span", {
		key: "n",
		className: "sm-rb-seg-num"
	}, String(hubTotal))), (0, react.createElement)("button", {
		key: "ws",
		type: "button",
		role: "tab",
		"aria-selected": scope === "workspace",
		className: "sm-rb-seg-btn",
		"data-active": scope === "workspace" ? "true" : void 0,
		onClick: () => setScope("workspace")
	}, (0, react.createElement)("span", { key: "l" }, t("rightSidebar.scope.workspace")), (0, react.createElement)("span", {
		key: "n",
		className: "sm-rb-seg-num"
	}, String(wsTotal)))), cwd ? (0, react.createElement)("div", {
		key: "sum",
		className: "sm-rb-summary-bar"
	}, (0, react.createElement)("div", {
		key: "pills",
		className: "sm-rb-summary-pills"
	}, (0, react.createElement)("span", {
		key: "all",
		className: "sm-rb-pill"
	}, t("rightSidebar.stats.total", { count: scopedTotal })), runningItems.length > 0 ? (0, react.createElement)("span", {
		key: "run",
		className: "sm-rb-pill",
		"data-tone": "working"
	}, t("rightSidebar.stats.running", { count: runningItems.length })) : null, completedItems.length > 0 ? (0, react.createElement)("span", {
		key: "done",
		className: "sm-rb-pill",
		"data-tone": "done"
	}, t("rightSidebar.stats.completed", { count: completedItems.length })) : null, failedItems.length > 0 ? (0, react.createElement)("span", {
		key: "fail",
		className: "sm-rb-pill",
		"data-tone": "failed"
	}, t("rightSidebar.stats.failed", { count: failedItems.length })) : null), lastRefreshedAt > 0 ? (0, react.createElement)("span", {
		key: "at",
		className: "sm-rb-stamp"
	}, t("rightSidebar.refreshedAt", { time: fmtClock(lastRefreshedAt) })) : null) : null), (0, react.createElement)("div", {
		key: "body",
		className: "sm-rb-body"
	}, notice ? (0, react.createElement)("div", {
		key: "notice",
		className: "sm-rb-banner",
		"data-tone": notice.tone
	}, notice.text) : null, error ? (0, react.createElement)("div", {
		key: "err",
		className: "sm-rb-banner",
		"data-tone": "error"
	}, error) : null, !cwd ? (0, react.createElement)("div", {
		key: "no-ws",
		className: "sm-rb-empty"
	}, (0, react.createElement)("div", { className: "sm-rb-empty-title" }, t("rightSidebar.empty.noWorkspace"))) : loading && scopedTotal === 0 ? (0, react.createElement)("div", {
		key: "load",
		className: "sm-rb-empty"
	}, (0, react.createElement)("div", { className: "sm-rb-empty-hint" }, t("rightSidebar.preview.loading"))) : scopedTotal === 0 ? [(0, react.createElement)("div", {
		key: "empty",
		className: "sm-rb-empty"
	}, (0, react.createElement)("div", { className: "sm-rb-empty-title" }, scope === "hub" ? t("rightSidebar.empty.hubAll") : t("rightSidebar.empty.workspaceAll")), (0, react.createElement)("div", { className: "sm-rb-empty-hint" }, scope === "hub" ? t("rightSidebar.empty.hubHint") : t("rightSidebar.empty.workspaceHint"))), scope === "hub" && wsTotal > 0 ? (0, react.createElement)("div", {
		key: "ws-hint",
		className: "sm-rb-switch-hint"
	}, (0, react.createElement)("span", { key: "txt" }, t("rightSidebar.empty.wsAllHint", { count: wsTotal })), (0, react.createElement)("button", {
		key: "sw",
		type: "button",
		className: "sm-rb-btn",
		"data-variant": "primary",
		onClick: () => setScope("workspace")
	}, t("rightSidebar.empty.switchWs"))) : null] : [
		runningItems.length > 0 ? (0, react.createElement)("div", {
			key: "grp-run",
			className: "sm-rb-group"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-rb-section-head"
		}, (0, react.createElement)("span", { key: "l" }, t("rightSidebar.running.heading")), (0, react.createElement)("span", {
			key: "c",
			className: "sm-rb-pill",
			"data-tone": "working"
		}, String(runningItems.length))), ...runningItems.map(renderCard)) : null,
		failedItems.length > 0 ? (0, react.createElement)("div", {
			key: "grp-fail",
			className: "sm-rb-group"
		}, (0, react.createElement)("div", {
			key: "head",
			className: "sm-rb-section-head"
		}, (0, react.createElement)("span", { key: "l" }, t("rightSidebar.failed.heading")), (0, react.createElement)("span", {
			key: "c",
			className: "sm-rb-pill",
			"data-tone": "failed"
		}, String(failedItems.length))), ...failedItems.map(renderCard)) : null,
		completedItems.length > 0 ? (0, react.createElement)("div", {
			key: "grp-done",
			className: "sm-rb-group"
		}, (0, react.createElement)("button", {
			key: "toggle",
			type: "button",
			className: "sm-rb-section-toggle",
			"aria-expanded": completedOpen,
			onClick: () => setCompletedOpenOverride(!completedOpen)
		}, (0, react.createElement)("span", {
			key: "ch",
			className: "sm-rb-chevron",
			"data-open": completedOpen ? "true" : void 0
		}, "▸"), (0, react.createElement)("span", { key: "l" }, t("rightSidebar.completed.heading")), (0, react.createElement)("span", {
			key: "grow",
			className: "sm-rb-grow"
		}), (0, react.createElement)("span", {
			key: "c",
			className: "sm-rb-pill",
			"data-tone": "done"
		}, String(completedItems.length))), ...completedOpen ? completedItems.map(renderCard) : []) : null
	]));
}
function registerIntoScope(scope, tabs, sidebarRight, options) {
	const { api, t, resolveCwd, selectPanel } = options;
	const openTab = () => {
		try {
			sidebarRight.openTab(RIGHT_BRANCHES_KIND);
		} catch (error) {
			console.error("supermemory: failed to open right-sidebar tab", error);
		}
	};
	const openBranchInSidebar = (branchSessionId) => {
		api.openNativeBranch(branchSessionId);
	};
	const disposers = [];
	const track = (disposer) => {
		if (typeof disposer === "function") disposers.push(disposer);
	};
	track(tabs.register({
		id: RIGHT_BRANCHES_ID,
		kind: RIGHT_BRANCHES_KIND,
		multiple: false,
		priority: "extension",
		title: () => t("rightSidebar.title"),
		guide: [{
			id: "running-branches",
			order: 45,
			title: () => t("rightSidebar.guideTitle"),
			description: () => t("rightSidebar.guideDesc"),
			icon: SupermemoryIcon
		}]
	}));
	track(scope.slots.inject("sidebar.right.pane.tab", () => scope.slots.register({
		name: "sidebar.right.pane.tab",
		key: RIGHT_BRANCHES_ID,
		locale: NS,
		inject: () => ({
			api,
			resolveCwd,
			selectPanel,
			openBranchInSidebar
		})
	}, RunningBranchesSidebarTab)));
	track(scope.slots.inject("conversation.session.header.utilities", () => scope.slots.register({
		name: "conversation.session.header.utilities",
		id: "supermemory-running-branches",
		order: 20,
		locale: NS,
		inject: () => ({
			api,
			resolveCwd,
			openTab
		})
	}, RunningBranchesHeaderButton)));
	let disposed = false;
	const disposeAll = () => {
		if (disposed) return;
		disposed = true;
		for (let i = disposers.length - 1; i >= 0; i -= 1) try {
			disposers[i]();
		} catch {}
		disposers.length = 0;
	};
	if (typeof scope.effect === "function") scope.effect(() => disposeAll, "supermemory: right-sidebar bundle");
	return disposeAll;
}
/**
* Mount the right-sidebar tab and session-header utility button when running on
* a DSH 0.3 shell that provides `sidebarRight` and `sidebarRightTabs`.
* On DSH 0.2 (where those services do not exist), this is a clean no-op.
* Returns a disposer that tears down the scope and every registered surface.
*/
function attachRightSidebar(ctx, options) {
	const injectable = ctx;
	let disposed = false;
	const disposers = [];
	if (typeof injectable.inject === "function") {
		const handle = injectable.inject(["sidebarRight", "sidebarRightTabs"], (scope) => {
			if (disposed) return;
			const tabs = scope.get("sidebarRightTabs") ?? scope.sidebarRightTabs;
			const sidebarRight = scope.get("sidebarRight") ?? scope.sidebarRight;
			if (!tabs || !sidebarRight) return;
			disposers.push(registerIntoScope(scope, tabs, sidebarRight, options));
		});
		return () => {
			if (disposed) return;
			disposed = true;
			for (let i = disposers.length - 1; i >= 0; i -= 1) try {
				disposers[i]();
			} catch {}
			disposers.length = 0;
			if (typeof handle === "function") try {
				handle();
			} catch {}
			else if (handle && typeof handle.dispose === "function") try {
				Promise.resolve(handle.dispose()).catch(() => {});
			} catch {}
		};
	}
	const tabs = ctx.get("sidebarRightTabs") ?? ctx.sidebarRightTabs;
	const sidebarRight = ctx.get("sidebarRight") ?? ctx.sidebarRight;
	if (!tabs || !sidebarRight) return () => {};
	return registerIntoScope(ctx, tabs, sidebarRight, options);
}
// src/client/index.ts
const name = "dsh-supermemory-client";
/** Services this client half needs. */
const inject = [
	"slots",
	"locale",
	"remote",
	"uiWorkspace"
];
/** The panel id shared by the sidebar launcher and the main-slot key. */
const PANEL_ID = "supermemory";
/** Unwrap one RemoteResult, throwing a readable error on failure. */
function unwrap(result) {
	if (result.ok) return result.value;
	const failure = result.error;
	throw new Error(failure?.message ?? "remote call failed");
}
function readPanelNamespace(ctx) {
	try {
		return ctx.get("remote:supermemoryPanel") ?? ctx.get("remote.supermemoryPanel");
	} catch {
		return;
	}
}
/**
* Build the panel API the components use: every host-panel call goes through
* the mounted remote namespace; navigation goes through uiWorkspace.
*/
function buildApi(ctx, openNativeBranch, onTransportFailure) {
	const initialNamespace = readPanelNamespace(ctx);
	if (!initialNamespace) return void 0;
	const call = async (method, ...args) => {
		const fn = (readPanelNamespace(ctx) ?? initialNamespace)[method];
		if (typeof fn !== "function") throw new Error(`supermemoryPanel.${method} unavailable`);
		try {
			const result = await fn(...args);
			if (!result || result.ok !== true) onTransportFailure?.();
			return unwrap(result);
		} catch (error) {
			onTransportFailure?.();
			throw error;
		}
	};
	return {
		loadHub: (cwd, sessionId) => call("hubState", cwd, sessionId),
		listMemories: (cwd, query) => call("listMemories", cwd, query, 200),
		createMemory: (cwd, text, key, title, tags) => call("createMemory", cwd, text, key, title, tags),
		updateMemory: (cwd, id, text, key, title, tags) => call("updateMemory", cwd, id, text, key, title, tags),
		deleteMemory: (cwd, id) => call("deleteMemory", cwd, id),
		setMemoryStatus: (cwd, id, status) => call("setMemoryStatus", cwd, id, status),
		listMemoryCollections: (cwd) => call("listMemoryCollections", cwd),
		listMemoriesByCollection: (cwd, collectionId, query) => call("listMemoriesByCollection", cwd, collectionId, query, 200),
		getMemoryDetail: (cwd, id) => call("getMemoryDetail", cwd, id),
		getHubPolicy: (cwd) => call("getHubPolicy", cwd),
		setHubPolicy: (cwd, patch) => call("setHubPolicy", cwd, patch),
		cleanupStaleHubPolicy: (cwd) => call("cleanupStaleHubPolicy", cwd),
		getModelDefaults: (cwd) => call("getModelDefaults", cwd),
		setModelDefaults: (cwd, patch) => call("setModelDefaults", cwd, patch),
		getModelReasoning: (provider, model) => call("getModelReasoning", provider, model),
		listSkills: (cwd) => call("listSkills", cwd),
		updateSkill: (cwd, name, patch) => call("updateSkill", cwd, name, patch),
		createTopicSet: (cwd, title, tags, summary) => call("createTopicSet", cwd, title, tags, summary),
		listHubSessions: (cwd) => call("listHubSessions", cwd),
		renameSessionTitle: (cwd, sessionId, title) => call("renameSessionTitle", cwd, sessionId, title),
		resetSessionTitle: (cwd, sessionId) => call("resetSessionTitle", cwd, sessionId),
		repairSessionTitle: (cwd, sessionId) => call("repairSessionTitle", cwd, sessionId),
		listHubBranches: (cwd, hubSessionId, limit) => call("listHubBranches", cwd, hubSessionId, limit),
		listAllTopicSets: (cwd) => call("listAllTopicSets", cwd),
		listAllBranches: (cwd, topicSetId, limit) => call("listAllBranches", cwd, topicSetId, limit),
		listRunningBranches: (cwd, hubSessionId, recentWindowMs) => call("listRunningBranches", cwd, hubSessionId, recentWindowMs),
		getBranchDetail: (cwd, branchSessionId) => call("getBranchDetail", cwd, branchSessionId),
		resumeBranch: (cwd, branchSessionId, options) => call("resumeBranch", cwd, branchSessionId, options),
		ignoreBranchFailure: (cwd, branchSessionId) => call("ignoreBranchFailure", cwd, branchSessionId),
		readSessionMessages: (sessionId, limit) => call("readSessionMessages", sessionId, limit),
		sendSessionMessage: (sessionId, text) => call("sendSessionMessage", sessionId, text),
		suggestMemoryShape: (text) => call("suggestMemoryShape", text),
		invalidateBadges: (sessionId) => {
			invalidateBadge(sessionId);
		},
		updateTopicSetSummary: (id, summary, tags) => call("updateTopicSetSummary", id, summary, tags),
		createTopicSetSession: (cwd, ids, options, firstMessage) => call("createTopicSetSession", cwd, ids, options, firstMessage),
		createHubSession: (cwd, options, firstMessage) => call("createHubSession", cwd, options, firstMessage),
		followupTopicSet: (cwd, topicSetId, text) => call("followupTopicSet", cwd, topicSetId, text),
		listTools: (cwd) => call("listTools", cwd),
		editTool: (id, patch) => call("editTool", id, patch),
		deleteTool: (id) => call("deleteTool", id),
		runTool: (id, options) => call("runTool", id, options),
		acceptProposal: (cwd, id) => call("acceptProposal", cwd, id),
		declineProposal: (cwd, id) => call("declineProposal", cwd, id),
		listAgentPresets: () => call("listAgentPresets"),
		listModelCatalog: () => call("listModelCatalog"),
		listPermissions: () => call("listPermissions"),
		sessionBadge: (sessionId) => call("sessionBadge", sessionId),
		openSession: (sessionId) => {
			try {
				const ui = ctx.get("uiWorkspace");
				if (typeof ui?.openSession !== "function") return false;
				ui.openSession(sessionId);
				return true;
			} catch {
				return false;
			}
		},
		openNativeBranch,
		startSession: () => {
			ctx.get("uiWorkspace")?.startSession();
		},
		loadTopicSets: (cwd) => call("listTopicSets", cwd)
	};
}
/**
* Resolve the workspace a click-created hub session should live in.
*
* The MAIN-VIEW session's own cwd wins: with more than one workspace open,
* `workspaces.items[0].path` points the session (and every later write) at the
* wrong project. When no main-view session is active (e.g. welcome view or
* panel visible), we mirror DSH 0.4's `recentWorkspace` (most recently updated
* session / workspace) and the panel's remembered workspace selection instead
* of reading non-existent snapshot fields.
*/
function resolveWorkspaceTarget(ctx, targetSessionId) {
	let cwd = "";
	let sessionId = targetSessionId || "";
	const panelVisible = !targetSessionId && typeof document !== "undefined" && typeof document.querySelector === "function" && document.querySelector("[data-sm-panel]") !== null;
	let sessionsById = {};
	try {
		sessionsById = ctx.get("sessions")?.list?.getSnapshot?.()?.byId ?? {};
		if (!panelVisible) {
			if (targetSessionId) {
				const direct = sessionsById[targetSessionId];
				const directCwd = direct?.cwd ?? direct?.header?.cwd;
				if (typeof directCwd === "string" && directCwd) cwd = directCwd;
			}
			if (!cwd) for (const [id, session] of Object.entries(sessionsById)) {
				if ((session?.retainedBy?.mainView ?? 0) <= 0) continue;
				if (!sessionId) sessionId = String(session.id ?? id);
				const found = session.cwd ?? session.header?.cwd;
				if (typeof found === "string" && found) {
					cwd = found;
					break;
				}
			}
		}
	} catch {}
	try {
		const items = (ctx.get("workspaces")?.list?.getSnapshot?.())?.items ?? [];
		if (sessionId) {
			const matched = items.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId));
			if (matched) return {
				cwd: cwd || (typeof matched.path === "string" ? matched.path : ""),
				workspaceId: workspaceIdentityOf(matched)
			};
			if (items.length === 1 && typeof items[0]?.path === "string" && items[0].path) return {
				cwd: cwd || items[0].path,
				workspaceId: workspaceIdentityOf(items[0])
			};
			return {
				cwd,
				workspaceId: ""
			};
		}
		const readRemembered = () => {
			try {
				if (typeof localStorage === "undefined") return void 0;
				const rememberedId = (localStorage.getItem("sm-panel-ws-id") || "").trim();
				const rememberedPath = (localStorage.getItem("sm-panel-ws") || "").trim();
				const remembered = (rememberedId ? items.find((item) => workspaceIdentityOf(item) === rememberedId) : void 0) ?? (rememberedPath ? items.find((item) => item.path === rememberedPath) : void 0);
				if (remembered && typeof remembered.path === "string" && remembered.path) return {
					cwd: remembered.path,
					workspaceId: workspaceIdentityOf(remembered)
				};
			} catch {}
		};
		if (panelVisible) {
			const remembered = readRemembered();
			if (remembered) return remembered;
		}
		const recent = recentWorkspaceOf(items, sessionsById);
		if (recent) return {
			cwd: recent.path,
			workspaceId: recent.workspaceId
		};
		const remembered = readRemembered();
		if (remembered) return remembered;
		for (const item of items) if (typeof item?.path === "string" && item.path) return {
			cwd: item.path,
			workspaceId: workspaceIdentityOf(item)
		};
	} catch {}
	return {
		cwd,
		workspaceId: ""
	};
}
function resolveCwd(ctx, targetSessionId) {
	return resolveWorkspaceTarget(ctx, targetSessionId).cwd;
}
function selectSuperPanel(ctx, injectedLayout, targetTab) {
	try {
		const holder = ctx;
		const layout = injectedLayout ?? holder.layout ?? ctx.get("layout") ?? holder.root?.layout ?? holder.root?.get?.("layout");
		const select = layout?.selectPanel;
		if (typeof select !== "function") return false;
		if (targetTab) publishPanelNav(targetTab);
		Promise.resolve(select.call(layout, PANEL_ID)).catch(() => {
			if (targetTab) clearPendingPanelNav();
			try {
				ctx.get("uiWorkspace")?.startSession();
			} catch {}
		});
		return true;
	} catch {
		if (targetTab) clearPendingPanelNav();
		return false;
	}
}
function disposeHandle(handle) {
	if (typeof handle === "function") try {
		Promise.resolve(handle()).catch(() => {});
	} catch {}
	else if (handle && typeof handle.dispose === "function") try {
		Promise.resolve(handle.dispose()).catch(() => {});
	} catch {}
}
const ACTIVE_PROBE_MS = 3e3;
const INACTIVE_PROBE_MS = 5e3;
const CONFIRM_FAILURE_MS = 500;
const FAST_PROBE_MS = 200;
const FAILURE_THRESHOLD = 2;
/**
* Register the SuperMemory surfaces. Every registration is defensive: a
* failure in one contribution must not take down the others (or the boot).
*
* Host-liveness sync: DSH builds the client bundle graph once at startup, so
* disabling the host plugin (via Plugin Manager or `config.enabled = false`)
* unregisters the host `supermemoryPanel` service without necessarily stopping
* this browser fiber. A lightweight `ping` watchdog dynamically unmounts ALL
* client UI surfaces (sidebar launcher, 「中枢/分支/话题集」 badges, main panel,
* new-session interceptor, chat cards, right sidebar + header button) when the
* host plugin is off, and cleanly remounts them if re-enabled.
* @param ctx - browser root context.
*/
async function apply(ctx) {
	ctx.effect(() => ctx.locale.register(NS, {
		zh,
		en
	}), "supermemory: dictionaries");
	let unmountRemote;
	try {
		const remote = ctx.get("remote");
		if (remote && typeof remote.$mount === "function") unmountRemote = await remote.$mount(PANEL_REMOTE);
	} catch (error) {
		console.error("supermemory: panel remote mount failed", error);
	}
	let sidebarRightService;
	const openNativeBranch = (branchSessionId) => {
		const id = String(branchSessionId ?? "").trim();
		if (!id) return;
		const sr = sidebarRightService ?? ctx.sidebarRight ?? ctx.get("sidebarRight");
		if (sr && typeof sr.openResource === "function") {
			const mountedSnapshot = sr.mounted?.getSnapshot?.();
			if (!sr.mounted || mountedSnapshot !== void 0) try {
				sr.openResource(nativeSidebarChatAddress(id), { kind: "subagentchat" });
				return;
			} catch (error) {
				console.error("supermemory: native right-sidebar conversation open failed; falling back to openSession", error);
			}
		}
		ctx.get("uiWorkspace")?.openSession(id);
	};
	let scheduleFastProbe;
	const api = buildApi(ctx, openNativeBranch, () => {
		scheduleFastProbe?.();
	});
	if (!api) {
		console.error("supermemory: panel remote unavailable; the panel stays empty");
		setPluginActive(false);
		resetBadgeCache();
		disposeHandle(unmountRemote);
		return;
	}
	const t = (key, params) => {
		return ctx.locale.bind(NS)(key, params);
	};
	let layoutService;
	const serviceHandles = [];
	const injectable = ctx;
	if (typeof injectable.inject === "function") {
		try {
			serviceHandles.push(injectable.inject(["layout"], (scope) => {
				const found = scope.layout ?? scope.get("layout");
				layoutService = found;
				scope.effect(() => () => {
					if (layoutService === found) layoutService = void 0;
				}, "supermemory: layout ref");
			}));
		} catch (error) {
			console.error("supermemory: layout binding registration failed", error);
		}
		try {
			serviceHandles.push(injectable.inject(["sidebarRight"], (scope) => {
				const found = scope.sidebarRight ?? scope.get("sidebarRight");
				sidebarRightService = found;
				scope.effect(() => () => {
					if (sidebarRightService === found) sidebarRightService = void 0;
				}, "supermemory: sidebarRight ref");
			}));
		} catch (error) {
			console.error("supermemory: sidebarRight binding registration failed", error);
		}
	}
	/**
	* Mount every client UI surface independently and return a single disposer
	* that cleanly tears them all down when the host plugin is disabled.
	*/
	const mountSurfaces = () => {
		const disposers = [];
		const contribute = (label, attach) => {
			try {
				const handle = attach();
				if (handle !== void 0) disposers.push(() => disposeHandle(handle));
			} catch (error) {
				console.error(`supermemory: ${label} registration failed`, error);
			}
		};
		contribute("chat card", () => attachChatCards(ctx));
		contribute("panel launcher", () => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
			name: "sidebar.panellist",
			id: PANEL_ID,
			order: 25,
			locale: NS,
			label: () => t("panel")
		}, SupermemoryIcon)));
		contribute("panel page", () => ctx.slots.inject("main", () => ctx.slots.register({
			name: "main",
			key: PANEL_ID,
			locale: NS,
			inject: () => ({ api })
		}, SupermemoryPanelPage)));
		contribute("new-session entry", () => ctx.slots.inject("shell.overlay", () => ctx.slots.register({
			name: "shell.overlay",
			id: "supermemory-new-session",
			order: 30,
			locale: NS,
			inject: () => ({
				api,
				cwd: () => resolveCwd(ctx),
				workspaceId: () => resolveWorkspaceTarget(ctx).workspaceId,
				selectPanel: () => selectSuperPanel(ctx, layoutService)
			})
		}, NewSessionChoice)));
		contribute("session badge", () => {
			const dispose = ctx.slots.inject("sidebar.session.row.trailing", () => ctx.slots.register({
				name: "sidebar.session.row.trailing",
				id: "supermemory-branch",
				order: 30,
				locale: NS,
				inject: () => ({ api })
			}, SupermemorySessionBadge));
			invalidateBadge();
			return dispose;
		});
		contribute("right sidebar running branches", () => attachRightSidebar(ctx, {
			api,
			t,
			resolveCwd: (sessionId) => resolveCwd(ctx, sessionId),
			selectPanel: (targetTab) => selectSuperPanel(ctx, layoutService, targetTab)
		}));
		let cleaned = false;
		return () => {
			if (cleaned) return;
			cleaned = true;
			for (let i = disposers.length - 1; i >= 0; i -= 1) try {
				disposers[i]();
			} catch {}
			disposers.length = 0;
		};
	};
	/** Probe whether the host SuperMemory plugin is currently active. */
	const probeHost = async () => {
		const ping = readPanelNamespace(ctx)?.ping;
		if (typeof ping !== "function") return false;
		try {
			const result = await ping();
			if (!result || result.ok !== true) return false;
			return result.value?.enabled !== false;
		} catch {
			return false;
		}
	};
	let disposed = false;
	let mountedDisposer;
	let consecutiveFailures = 0;
	let probeTimer;
	let probing = false;
	let pendingFastProbe = false;
	const clearProbeTimer = () => {
		if (probeTimer !== void 0) {
			if (typeof clearTimeout === "function") clearTimeout(probeTimer);
			probeTimer = void 0;
		}
	};
	const activate = () => {
		if (disposed || mountedDisposer) return;
		setPluginActive(true);
		mountedDisposer = mountSurfaces();
	};
	const deactivate = () => {
		setPluginActive(false);
		resetBadgeCache();
		const current = mountedDisposer;
		mountedDisposer = void 0;
		if (current) try {
			current();
		} catch {}
	};
	const scheduleProbe = (delayMs) => {
		if (disposed || typeof setTimeout !== "function") return;
		clearProbeTimer();
		probeTimer = setTimeout(() => {
			probeTimer = void 0;
			runProbe();
		}, Math.max(1, delayMs));
		const unrefable = probeTimer;
		if (typeof unrefable.unref === "function") unrefable.unref();
	};
	const runProbe = async () => {
		if (disposed) return;
		if (probing) {
			pendingFastProbe = true;
			return;
		}
		if (typeof document !== "undefined" && document.hidden) {
			scheduleProbe(mountedDisposer ? ACTIVE_PROBE_MS : INACTIVE_PROBE_MS);
			return;
		}
		probing = true;
		try {
			const alive = await probeHost();
			if (disposed) return;
			if (alive) {
				consecutiveFailures = 0;
				activate();
				scheduleProbe(ACTIVE_PROBE_MS);
			} else if (mountedDisposer) {
				consecutiveFailures += 1;
				if (consecutiveFailures >= FAILURE_THRESHOLD) {
					deactivate();
					scheduleProbe(INACTIVE_PROBE_MS);
				} else scheduleProbe(CONFIRM_FAILURE_MS);
			} else scheduleProbe(INACTIVE_PROBE_MS);
		} finally {
			probing = false;
			if (!disposed && pendingFastProbe) {
				pendingFastProbe = false;
				scheduleProbe(FAST_PROBE_MS);
			}
		}
	};
	scheduleFastProbe = () => {
		if (disposed || !mountedDisposer) return;
		if (probing) {
			pendingFastProbe = true;
			return;
		}
		scheduleProbe(FAST_PROBE_MS);
	};
	const onWake = () => {
		if (disposed) return;
		if (typeof document !== "undefined" && document.hidden) return;
		scheduleProbe(FAST_PROBE_MS);
	};
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("focus", onWake);
	if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", onWake);
	ctx.effect(() => () => {
		disposed = true;
		scheduleFastProbe = void 0;
		clearProbeTimer();
		if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("focus", onWake);
		if (typeof document !== "undefined" && typeof document.removeEventListener === "function") document.removeEventListener("visibilitychange", onWake);
		deactivate();
		for (let i = serviceHandles.length - 1; i >= 0; i -= 1) disposeHandle(serviceHandles[i]);
		serviceHandles.length = 0;
		disposeHandle(unmountRemote);
		unmountRemote = void 0;
	}, "supermemory: client lifecycle");
	const initialAlive = await probeHost();
	if (disposed) return;
	if (initialAlive) {
		activate();
		scheduleProbe(ACTIVE_PROBE_MS);
	} else {
		deactivate();
		scheduleProbe(INACTIVE_PROBE_MS);
	}
}
exports.apply = apply;
exports.inject = inject;
exports.name = name;

return module.exports}});
