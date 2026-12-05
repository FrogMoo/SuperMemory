import { _ as updateMember, a as dropNote, i as clipWithNote, m as setTopicSetModel, t as charCount } from "./clip-Bp1U8s7K.js";
// src/injection-titles.ts
/**
* R56/R57: the ONE registry of context-injection card names.
*
* Every card this plugin injects into a model context carries TWO visible names,
* and both come from the same registry entry:
*
*   1. 卡片标题（宿主「上下文注入 <label>」行的 label）= 注入消息的 source.kind
*      = injectionLabel(kind)（不带方括号）。
*   2. 内容首行标题 = [label] = injectionTitle(kind)（带方括号）。
*
* 宿主证据（DSH 0.2.2，详见 DEV-NOTES §70.2）：
*   - dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts:60
*     `contextProducer(source)` 的 default 分支 label = source.kind（宿主注释
*     明确「keep an unknown producer visible by its durable kind」）；
*   - dsh-client-ui-chat/src/client/chat/ContextInjectionRow.tsx:57 折叠行标题是
*     固定的「上下文注入」（locale `message.contextInjection`，role 'recall' 时
*     为「跨会话召回」）；
*   - 同文件 :69 把 producer.label 渲染成标题里的来源段；:70-73 只对
*     form='notice' 再追加 source.summary。
* 因此「让每类注入用不同卡片标题」= 让每类注入的 source.kind 不同。
*
* ## 命名约定（新增注入卡必须遵守）
*
* 1. 所有上下文注入卡名字以 supermemory- 开头。
* 2. 相关内容类用 supermemory-相关<主题>（话题 / 记忆 / 分支会话 / 能力…）：
*    同族前缀 + 卡片所讲的主题；话题候选是相关话题族的子卡。
* 3. 功能性卡用 supermemory-<功能>（小写 kebab，如 hub-role / plugin-prompt /
*    notice），保持 ASCII——约定测试锁定
*    ^\[supermemory-(相关.+|[a-z][a-z-]*)\]$ 与同形裸名正则。
* 4. 禁止在渲染处手写标题字符串：一律 injectionTitle(kind)（枚举用
*    injectionTitles()）；注入 source 一律 injectionSource(kind, form?)
*    （src/source.ts）——手写 `kind: 'supermemory'` 作为卡片 label 就是回归，
*    R57 冒烟会扫描 prestep.ts / route.ts 判失败。
* 5. 新增注入卡必须「先登记」：本文件加常量与 kind，再渲染、再测试（精确匹配 +
*    约定正则 + source.kind 断言）、最后写文档——登记 → 渲染 → 测试 → 文档。
*
* ## 例外：relay / 消息传输前缀不是注入卡
*
* [supermemory-relay <branch>]、[supermemory-group-relay <group>]、
* [supermemory-dispatch <id>]、[supermemory-resume <id>]、
* [supermemory-questions]、[supermemory-panel-reply]、[supermemory-topic-set]
* 是消息头：在会话之间传输，relay 管线会解析它们并携带 id/载荷。它们不经过本
* 注册表、不改名，改了会破坏回送。见 DEV-NOTES §69.2。
*
* relay 消息的 source.kind 也保持 'supermemory'（observe.ts 用
* source.deliveryId + kind 'supermemory' 确认投递）——那些卡由插件自己的
* 客户端卡片渲染，不走宿主的「上下文注入 <label>」行。
* @module supermemory/injection-titles
*/
/** 卡片种类 → 裸名（不带方括号）。新增卡片在这里登记一个 kind。 */
const INJECTION_TITLES = {
	/** 相关话题集（激活话题集的上下文卡）。 */
	topic: "supermemory-相关话题",
	/** 候选话题集——只提示、从不切换（相关话题族的子卡）。 */
	topicCandidate: "supermemory-相关话题候选",
	/** 相关记忆（开场召回卡）。 */
	memory: "supermemory-相关记忆",
	/** 同一请求内后补的相关记忆（过程内补充卡）。 */
	memoryRepeat: "supermemory-相关记忆补充",
	/** 关联分支会话：中枢的分支 + 命中话题集的分支清单。 */
	branch: "supermemory-相关分支会话",
	/** 固化能力精简索引（正文用 sm_cap_doc 按需读取）。 */
	capability: "supermemory-相关能力",
	/** 中枢角色提示（功能性卡）。 */
	hubRole: "supermemory-hub-role",
	/** 插件记忆使用约定（功能性卡）。 */
	pluginPrompt: "supermemory-plugin-prompt",
	/** 中断任务公告（功能性卡）。 */
	notice: "supermemory-notice"
};
/** 带方括号的卡片标题（内容首行），例如 [supermemory-相关记忆]。 */
function injectionTitle(kind) {
	return "[" + INJECTION_TITLES[kind] + "]";
}
/**
* 按码点裁剪到最多 `max` 个码点；超长时保留前 `max-1` 个码点并以省略号收尾。
* 与 `String.slice` 的区别：不会把 emoji / 罕用汉字的代理对切成孤立半区。
*/
function clipCodepoints(text, max, ellipsis = "…") {
	const chars = Array.from(String(text ?? ""));
	if (max <= 0) return "";
	if (chars.length <= max) return chars.join("");
	if (max === 1) return Array.from(ellipsis)[0] ?? "";
	return chars.slice(0, max - 1).join("") + ellipsis;
}
/** 按码点硬截断（不追加省略号）——标签这类短索引不适合出现「…」。 */
function truncateCodepoints(text, max) {
	const chars = Array.from(String(text ?? ""));
	return chars.length <= max ? chars.join("") : chars.slice(0, Math.max(0, max)).join("");
}
/** 行首的 Markdown / 列表编号标记（逐层剥离，允许叠加）。 */
const LINE_MARKERS = [
	/^#{1,6}\s*/,
	/^>\s*/,
	/^[-*+]\s+/,
	/^\d{1,3}[.)、]\s*/
];
/**
* 剥掉行首标记。只剥行首（行内的 `#`/`-` 是正文），且允许多层叠加
* （例如 `> 1. 结论`）。
*/
function stripLineMarkers(line) {
	let value = String(line ?? "");
	let changed = true;
	let guard = 0;
	while (changed && guard < 8) {
		changed = false;
		guard += 1;
		for (const pattern of LINE_MARKERS) {
			const next = value.replace(pattern, "");
			if (next !== value) {
				value = next;
				changed = true;
			}
		}
	}
	return value;
}
/** 空白压缩（含全角空格），用于标题/标签的格式归一。 */
function collapseWhitespace(text) {
	return String(text ?? "").replace(/[\s\u3000]+/g, " ").trim();
}
/**
* 标题来源行：**先取第一个非空行**，再剥标记、压空白。
*
* 旧实现先 `replace(/\s+/g,' ')` 把换行压成空格，`\n` 的句界因此永久消失，
* 首行信息被后续内容稀释。先按行取首行是 Q01/A1 的第一步。
*/
function firstTitleLine(text) {
	const lines = String(text ?? "").split(/\r?\n/);
	for (const line of lines) {
		const stripped = collapseWhitespace(stripLineMarkers(line));
		if (stripped) return stripped;
	}
	return "";
}
/** CJK 句读终止符（总在句界处切分）。 */
const CJK_SENTENCE_END = /* @__PURE__ */ new Set([
	"。",
	"！",
	"？",
	"；"
]);
/** ASCII 句读终止符：只有后面跟着空白或行尾时才当句界，避免切坏 v1.2.3 / file.txt。 */
const ASCII_SENTENCE_END = /* @__PURE__ */ new Set([
	".",
	"!",
	"?",
	";"
]);
/**
* 一行里的首个句/分句。中文标点直接切；ASCII 标点要求后面是空白或行尾，
* 因此 `v1.2.3 发布` / `a.b` 不会被切成 `v1`。
*/
function firstClause(line) {
	const value = String(line ?? "");
	const chars = Array.from(value);
	for (let index = 0; index < chars.length; index += 1) {
		const char = chars[index];
		if (CJK_SENTENCE_END.has(char)) return chars.slice(0, index).join("").trim();
		if (ASCII_SENTENCE_END.has(char)) {
			const next = chars[index + 1];
			if (next === void 0 || /\s/.test(next)) return chars.slice(0, index).join("").trim();
		}
	}
	return value.trim();
}
/** 标题的格式归一键：压空白 + 去首尾 + 大小写折叠（纯格式差异不产生新版本）。 */
function titleFormatKey(text) {
	return collapseWhitespace(String(text ?? "")).toLowerCase();
}
/** 正文的格式归一键：与标题同一套（空白折叠 + 大小写折叠 + 去首尾）。 */
function textFormatKey(text) {
	return collapseWhitespace(String(text ?? "")).toLowerCase();
}
/** 标签去重键：去前导 `#`、压空白、大小写折叠（`Git` 与 `git` 视为同一个）。 */
function tagKey(tag) {
	return collapseWhitespace(String(tag ?? "")).replace(/^#+/, "").trim().toLowerCase();
}
/**
* 无语义标识：轮次令牌、派发/分支/并行组 id、版本号、步骤编号。它们适合出现在
* 任务文本里，但作为检索标签只会污染索引（Q02「过滤轮次/dispatch/group 等标识」）。
* 注意：只匹配整条标签，不做子串匹配（`R30` 过滤，`R3000 端口` 不过滤）。
*/
const NOISE_TAG = /^(?:r\d{1,3}(?:-[a-z]{1,3})?|dsp[-_][a-z0-9][a-z0-9_-]*|branch[-_][a-z0-9][a-z0-9_-]*|fork[-_][a-z0-9][a-z0-9_-]*|grp[-_][a-z0-9][a-z0-9_-]*|v?\d+(?:\.\d+)+|第?\d+轮|step[-_]?\d+)$/i;
/** 是否是「无语义标识」标签。 */
function isNoiseTag(tag) {
	const value = collapseWhitespace(String(tag ?? "")).replace(/^#+/, "").trim();
	if (!value) return true;
	return NOISE_TAG.test(value);
}
/**
* 自动补位标签的质量门槛（**显式标签不过这道门**）：
* - 至少 2 个码点（单字/单符号不构成索引）；
* - 至少含一个字母、数字或汉字（纯标点、纯符号丢弃）；
* - 不是纯数字/版本号；
* - 不是轮次/派发/分支这类无语义标识。
*/
function isQualityAutoTag(tag) {
	const value = collapseWhitespace(String(tag ?? "")).replace(/^#+/, "").trim();
	if (!value) return false;
	if (Array.from(value).length < 2) return false;
	if (isNoiseTag(value)) return false;
	if (!/[a-z0-9\u4e00-\u9fff]/i.test(value)) return false;
	if (/^[\d.\-_+#]+$/.test(value)) return false;
	return true;
}
/**
* 短事实守卫：标题与正文是同一段文字时，标题不应再被算一次分（Q01/A4-1）。
*
* 判定宽松但保守：
* - 归一后完全相同 → 冗余；
* - 正文以标题开头且余下内容很短（≤ {@link REDUNDANT_TITLE_SLACK} 码点）→ 视作
*   「标题是正文的缩写复述」，同样冗余。
* 只提供判定，是否据此调整打分由调用方（recall 侧，另案）决定。
*/
const REDUNDANT_TITLE_SLACK = 8;
/** 标题是否不携带正文之外的额外信号（短事实）。 */
function isTitleRedundant(title, text) {
	const titleKey = titleFormatKey(title);
	const textKey = textFormatKey(text);
	if (!titleKey || !textKey) return false;
	if (titleKey === textKey) return true;
	if (!textKey.startsWith(titleKey)) return false;
	const rest = Array.from(textKey).length - Array.from(titleKey).length;
	return rest >= 0 && rest <= REDUNDANT_TITLE_SLACK;
}
/** 标题打分权重：冗余时为 0，否则为 1（整数，调用方自行乘算）。 */
function titleSignalWeight(title, text) {
	return isTitleRedundant(title, text) ? 0 : 1;
}
// src/extract.ts
/**
* Rule-based fact extraction from user text (P0: no LLM in the loop).
*
* Conservative on purpose: only explicit "remember this" instructions and
* clear "X 是 Y" definitions become memories. Everything else stays out of the
* memories table — a wrong fact is worse than a missing one, and the hub model
* can always call memory_remember explicitly.
*
* R27 需求④.3 净化（防垃圾再生）：自动抽取曾经把派发包装文本、纯命令行和用户
* 疑问句写进记忆，标签还是 CJK 双字滑窗的碎片（「本任/务是/是并」）。本模块
* 因此加了三层守卫：{@link isNonConclusion} 跳过非结论文本，
* {@link subjectUsable} 要求定义主语有实质字符，{@link keywordsOf} 的 CJK
* 取词从「逐字双字滑窗」改为「功能字切段取词」。
* @module supermemory/extract
*/
const REMEMBER_PATTERNS = [/(?:记住|记一下|请记住|帮忙记住|牢记)[:：\s]+(.{2,200})/, /(?:remember|note that|don'?t forget|keep in mind)\b[:：\s]+(.{2,200})/i];
const DEFINITION_PATTERNS = [/^([\w\u4e00-\u9fff][\w\u4e00-\u9fff \-_/.]{1,30}?)(?:是|为|等于)(.{4,200})$/, /^([\w\u4e00-\u9fff][\w\u4e00-\u9fff \-_/.]{1,30}?)\s+(?:is|are)\s+(.{4,200})$/i];
const STOP_WORDS = /* @__PURE__ */ new Set([
	"the",
	"a",
	"an",
	"is",
	"are",
	"and",
	"or",
	"of",
	"to",
	"in",
	"on",
	"for",
	"with",
	"这个",
	"那个",
	"这些",
	"那些",
	"一下",
	"什么",
	"怎么",
	"如何",
	"请",
	"帮我把",
	"记得",
	"可以",
	"需要",
	"已经",
	"还有",
	"以及",
	"之后",
	"之前",
	"如果",
	"因为",
	"所以",
	"但是",
	"而且",
	"并且",
	"或者",
	"对于",
	"关于",
	"通过",
	"根据",
	"按照",
	"其中",
	"其它",
	"其他",
	"是否",
	"能否",
	"我们",
	"你们",
	"他们",
	"的一",
	"是一",
	"是不",
	"不是"
]);
/**
* CJK 功能字：CJK 关键词按这些字切段（替代逐字双字滑窗）。滑窗会跨词产出
* 「本任/务是/是并」式碎片，切段取词至少保证每个关键词落在一个词的内部。
*/
const CJK_STOP_CHARS = /* @__PURE__ */ new Set([..."的了和是在与及或等之于为以对这那又还就都也只再没不很被把将从向让其呢吗吧呀啊哦之乎者也"]);
/**
* M1（Q03）: 段长上限从 4 提到 8。旧实现把所有 ≥4 字的段一律砍成「前 4 字」，
* 像「记忆版本控制」会被截成「记忆版本」——一个并不存在的词。先按语义边界
* （功能字 + 标点 + 拉丁/数字）切段，段本身 ≤8 码点时整段保留；只有确实过长
* （>8 码点，通常是整句无标点）才截到 8，不再是「一刀切 4 字」。
*/
const CJK_PHRASE_MAX = 8;
/** CJK 关键词只从前 N 个汉字里取（限制来源，长文不无限产出标签）。 */
const CJK_SOURCE_CHARS = 120;
/** CJK 关键词数量上限。 */
const CJK_KEYWORD_MAX = 8;
/**
* 把正文里的 CJK 连续段切出来（M1/Q03）。
*
* 与旧实现的差别：旧实现先 `match(/[\u4e00-\u9fff]/g)` 把标点与拉丁字母全部
* 丢掉再拼接，于是「……是 X，先装依赖」和下一句会被粘成一段，切词跨句。
* 这里按**原文顺序**扫描，遇到功能字 / 标点 / 拉丁 / 数字就断段，跨句碎片
* 因此在源头消失；同时统计频次用于排序（专有词即使只出现一次也会保留，
* 频次只影响先后，不是入选门槛）。
*/
function cjkSegments(text) {
	const stats = /* @__PURE__ */ new Map();
	const chars = Array.from(String(text ?? ""));
	let segment = "";
	let seenChars = 0;
	let order = 0;
	const flush = () => {
		if (segment) {
			const codepoints = Array.from(segment);
			if (codepoints.length >= 2) {
				const value = codepoints.length > CJK_PHRASE_MAX ? codepoints.slice(0, CJK_PHRASE_MAX).join("") : segment;
				const existing = stats.get(value);
				if (existing) existing.count += 1;
				else {
					stats.set(value, {
						value,
						count: 1,
						first: order
					});
					order += 1;
				}
			}
		}
		segment = "";
	};
	for (const char of chars) {
		if (seenChars >= CJK_SOURCE_CHARS) break;
		if (/[\u4e00-\u9fff]/.test(char)) {
			seenChars += 1;
			if (CJK_STOP_CHARS.has(char)) flush();
			else segment += char;
			continue;
		}
		flush();
	}
	flush();
	return [...stats.values()];
}
/**
* 派发/续跑的包装文本与元数据：这些行是插件自己的信封，不是用户结论。
* （命中任意一条即整条跳过，不再进入任何 pattern。）
*/
const WRAPPER_PATTERNS = [
	/本任务是并行组/i,
	/并行组的一员/i,
	/只负责这一个任务/i,
	/全部成员到达终态/i,
	/原派发\s*dsp-/i,
	/派发Id/i,
	/dispatchId/i,
	/\bdsp-[a-z0-9]{4,}/i,
	/\bbranch-[a-z0-9]{4,}/i,
	/分支会话[:：]/,
	/supermemory-dispatch/i,
	/越界请汇报/i
];
/** 命令行头（纯命令行/版本行判定：整行无汉字且以这些词开头）。 */
const COMMAND_HEADS = /^(?:git|pnpm|npm|npx|node|python3?|pip3?|cmd|powershell?|bash|sh|zsh|docker|kubectl|adb|tsc|eslint|prettier|vitest|jest|make|curl|wget|ssh|scp|rsync|sudo|cd|ls|cat|echo|grep|find|rm|cp|mv|mkdir|touch|chmod|chown|export|set|source)\b/i;
/** 纯版本行：v1.2.3 / 1.2.3。 */
const VERSION_LINE = /^\s*v?\d+(?:\.\d+)+\s*$/;
/** 疑问句尾巴。 */
const QUESTION_END = /[？?]\s*$/;
/** 疑问句开头（且句中没有任何陈述动词时才算疑问）。 */
const QUESTION_HEAD = /^(?:怎么|怎样|如何|为什么|为啥|啥|哪些|哪个|哪几|是否|能不能|可不可以|可不可|请问|我想问|想问|问一下|帮忙问|有没有|是不是)/;
const STATEMENT_MARK = /(?:是|为|等于|应该是|应当|应该|需要|必须|可以|要用|使用|采用|默认|约定|禁止|不要|支持|一律|务必)/;
/** 定义主语必须至少有 2 个汉字或 3 个以上拉丁字符（避免 "1"/"12" 当标题）。 */
function subjectUsable(subject) {
	if ((subject.match(/[\u4e00-\u9fff]/g) ?? []).length >= 2) return true;
	return (subject.match(/[a-z0-9]/gi) ?? []).length >= 3;
}
/** 纯命令行 / 版本行：去掉可选的行首编号后整行是 ASCII 且以命令词开头。 */
function isCommandLine(line) {
	const stripped = line.replace(/^\s*\d{1,2}[.)、]\s*/, "");
	return COMMAND_HEADS.test(stripped) && !/[\u4e00-\u9fff]/.test(stripped);
}
/** 非结论文本：派发包装、纯命令行/版本行、疑问句——一律不进记忆。 */
function isNonConclusion(clean) {
	if (WRAPPER_PATTERNS.some((pattern) => pattern.test(clean))) return true;
	if (isCommandLine(clean)) return true;
	if (VERSION_LINE.test(clean)) return true;
	if (QUESTION_END.test(clean)) return true;
	return QUESTION_HEAD.test(clean.trim()) && !STATEMENT_MARK.test(clean);
}
/**
* Extract keywords from a fact text (latin words + CJK segment words).
*
* R27: CJK 取词从「逐字双字滑窗」改为「功能字切段取词」——滑窗会跨功能字产出
* 「本任/务是」式碎片；切段后每个关键词都落在一个词的内部，并限制来源长度
* （前 {@link CJK_SOURCE_CHARS} 个汉字）与数量（{@link CJK_KEYWORD_MAX} 个）。
*/
function keywordsOf(text) {
	const body = String(text ?? "");
	const latin = [];
	const seenLatin = /* @__PURE__ */ new Set();
	const lower = body.toLowerCase();
	for (const m of lower.matchAll(/[a-z0-9_+#.\-]{2,}/g)) {
		const word = m[0];
		if (STOP_WORDS.has(word)) continue;
		if (isNoiseTag(word)) continue;
		if (seenLatin.has(word)) continue;
		seenLatin.add(word);
		latin.push(word);
	}
	const segments = cjkSegments(body);
	const kept = [];
	for (const segment of segments) {
		if (STOP_WORDS.has(segment.value)) continue;
		if (isNoiseTag(segment.value)) continue;
		kept.push(segment);
	}
	const cjk = kept.filter((segment) => !kept.some((other) => other !== segment && Array.from(other.value).length > Array.from(segment.value).length && other.value.includes(segment.value))).sort((left, right) => right.count - left.count || left.first - right.first).slice(0, CJK_KEYWORD_MAX).map((segment) => segment.value);
	return [.../* @__PURE__ */ new Set([...latin.slice(0, 12), ...cjk])].slice(0, 24);
}
/**
* Extract memory-worthy facts from one user message.
* @param text - the user message's plain text.
* @returns zero or more facts; empty when nothing is memory-worthy.
*/
function extractFacts(text) {
	const facts = [];
	const seen = /* @__PURE__ */ new Set();
	const push = (raw) => {
		const clean = raw.trim().replace(/\s+/g, " ").replace(/["'」』]+$/, "").slice(0, 300);
		if (clean.length < 2) return;
		if (isNonConclusion(clean)) return;
		const key = clean.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		facts.push({
			text: clean,
			keywords: keywordsOf(clean)
		});
	};
	for (const pattern of REMEMBER_PATTERNS) {
		const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
		for (const m of text.matchAll(new RegExp(pattern.source, flags))) push(m[1]);
	}
	for (const line of text.split(/\n+/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.length > 80) continue;
		for (const pattern of DEFINITION_PATTERNS) {
			const m = trimmed.match(pattern);
			if (m && subjectUsable(m[1])) push(`${m[1].trim()}是${m[2].trim()}`);
		}
	}
	return facts;
}
/**
* R19 需求⑧: a memory is a CONCLUSION, not a transcript.
*
* The write path is the last line of defence after the tool description and
* the hub/system prompts: a body above {@link MEMORY_TEXT_MAX} characters, one
* that is a wall of numbered steps/commands, or a long fenced command dump is
* rejected with an actionable message. Everything else (a multi-line
* conclusion, a bulleted decision list) is accepted — the heuristic is
* deliberately conservative so a legitimate fact is never lost.
*/
const MEMORY_TEXT_MAX = 1500;
/** Step-line markers that signal a process log rather than a conclusion. */
const STEP_LINE = /^\s*(?:步骤\s*\d+|第[一二三四五六七八九十0-9]+步|step\s*\d+|\d{1,2}[.)、]\s+)/i;
/** Classify one memory body before it is written. */
function assessConclusion(input) {
	const text = String(input ?? "").trim();
	if (!text) return {
		ok: false,
		message: "正文不能为空。"
	};
	if (Array.from(text).length > 1500) return {
		ok: false,
		message: `正文过长（${Array.from(text).length} 字，上限 ${MEMORY_TEXT_MAX}）：记忆只存结论，请压缩为可复用的事实/决策；过程步骤请留在会话里。`
	};
	const lines = text.split(/\r?\n/);
	if (lines.filter((line) => STEP_LINE.test(line)).length >= 3) return {
		ok: false,
		message: "这段内容像过程流水账（多条编号步骤）：记忆只存结论性、可复用的事实/决策，请改写为结论。"
	};
	if (lines.length >= 25) return {
		ok: false,
		message: `正文行数过多（${lines.length} 行）：请只保留结论性事实/决策，过程记录不必写入记忆。`
	};
	if (text.includes("```") && Array.from(text).length > 700) return {
		ok: false,
		message: "长代码块看起来是过程材料：记忆只存结论（命令结论、约定、决策），不要粘贴大段输出。"
	};
	return { ok: true };
}
/**
* Derive a human title from a body when the caller supplied none.
*
* M1（Q01/A1）: the order of operations is the fix.
* 1. **先取第一个非空行**（`\r?\n` 切行）——旧实现先压空白，换行句界永久消失，
*    首行信息被后续内容稀释；
* 2. 剥行首 Markdown 标记与列表编号（`#`、`>`、`- `、`1.`）；
* 3. 压空白；
* 4. 取首个句/分句（中文标点直接切；ASCII 标点要求后面是空白，`v1.2.3` 不被切坏）；
* 5. 按 **Unicode 码点** 裁剪到 {@link TITLE_MAX}，超长以省略号收尾（不会切开代理对）；
* 6. 空输入回落到 fallback（同样按码点裁剪，与正文路径同一套规则）。
*/
function deriveTitle(body, fallback = "") {
	const line = firstTitleLine(body);
	const title = clipCodepoints(firstClause(line) || line, 48);
	if (title) return title;
	return clipCodepoints(collapseWhitespace(String(fallback ?? "")), 48);
}
/**
* Normalise whatever a caller passed as tags (array, comma text, undefined).
*
* M1（Q02）: dedupe is **case-insensitive** (`Git` / `git` / `GIT` are one tag)
* while the FIRST spelling is kept for display; every tag is truncated by
* Unicode code points, and the cap stays {@link TAG_MAX}.
*/
function normalizeTags(input) {
	const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,，、;；|\s]+/) : [];
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const entry of raw) {
		const tag = collapseWhitespace(String(entry ?? "")).replace(/^#+/, "").trim();
		if (!tag) continue;
		const capped = truncateCodepoints(tag, 24);
		const key = tagKey(capped);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		out.push(capped);
		if (out.length >= 12) break;
	}
	return out;
}
/** 显式标签之外最多补位几条正文关键词（「少而准」，不硬凑数量）。 */
const AUTO_FILL_MAX = 3;
/** 完全没有显式标签时，正文关键词最多取几条作为索引。 */
const AUTO_ONLY_MAX = 8;
/**
* The record's tag list: the caller's explicit tags first, then a BOUNDED number
* of high-quality body keywords.
*
* M1（Q02）: the old rule was all-or-nothing — any explicit tag suppressed the
* body vocabulary entirely, so a single hand-written tag left the index nearly
* empty. The new rule is asymmetric on purpose:
* - explicit tags always win and are never filtered (the caller knows best);
* - body keywords may fill up to {@link AUTO_FILL_MAX} extra slots, and only if
*   they pass {@link isQualityAutoTag} (no round/dispatch/group identifiers,
*   no single characters, no pure numbers);
* - there is **no minimum count**: a record with one good tag keeps one tag —
*   「少而准」beats「硬凑 3–8 个」;
* - with no explicit tags at all the body vocabulary is the index (capped at
*   {@link AUTO_ONLY_MAX}).
*/
function mergeTags(tags, autoKeywords) {
	const explicit = normalizeTags(tags);
	const out = [...explicit];
	const seen = new Set(explicit.map((tag) => tagKey(tag)));
	const limit = explicit.length > 0 ? Math.min(12, explicit.length + AUTO_FILL_MAX) : Math.min(12, AUTO_ONLY_MAX);
	for (const keyword of autoKeywords) {
		if (out.length >= limit) break;
		const rawTag = collapseWhitespace(String(keyword ?? "")).replace(/^#+/, "").trim();
		if (!rawTag || !isQualityAutoTag(rawTag)) continue;
		const capped = truncateCodepoints(rawTag, 24);
		const key = tagKey(capped);
		if (!key || seen.has(key)) continue;
		if (out.some((tag) => {
			const existing = tagKey(tag);
			return existing.includes(key) || key.includes(existing);
		})) continue;
		seen.add(key);
		out.push(capped);
	}
	return out;
}
/** 短事实阈值：正文不到这么多码点时，不做自动关键词补位（避免正文复述）。 */
const SHORT_FACT_MAX = 16;
/**
* Tags of a free-form body, normalised (used when a record carries none).
*
* M1（Q02）: the body vocabulary is an INDEX, so only quality auto tags pass
* (no round/dispatch identifiers, no single characters, no pure numbers).
*
* 短事实守卫：关键词就是整段正文时（正文只有一个词/一句），它不构成索引——
* 正文本身已经可被检索，把它再记成标签只是「正文复述」，还会让短事实的
* 标签看起来像正文的拷贝（与 Q01/A4-1 的 title===text 同源）。
*
* R63 integration: shortFactGuard:false is for TOPIC-SET text (title + summary),
* not a memory body. A set is a container whose own title is part of the index;
* treating the union as a "short fact" left a new set index-less, which
* contradicts "omitted tags are derived from title/body". Memory bodies keep the
* guard (the default).
*/
function tagsOfBody(body, options = {}) {
	const guard = options.shortFactGuard !== false;
	const bodyKey = textFormatKey(body);
	if (guard && Array.from(bodyKey).length < SHORT_FACT_MAX) return [];
	return normalizeTags(keywordsOf(body).filter((tag) => {
		if (!isQualityAutoTag(tag)) return false;
		return tagKey(tag) !== bodyKey;
	}));
}
/**
* The card line every UI and the model-facing render share.
*
* R22 需求④: an entry may name its memory collection — the collection is part of
* the record's context (like a topic set for episodes), so the line carries it
* only when the caller knows it. Existing callers pass nothing and are unchanged.
*/
function renderRecordLine(record) {
	const title = record.title?.trim();
	const tags = (record.tags ?? []).filter(Boolean);
	const head = title && title !== record.text.trim() ? `【${title}】` : "";
	const tail = tags.length > 0 ? ` ｜标签: ${tags.join("、")}` : "";
	const collection = record.collection?.trim() ? ` ｜集合: ${record.collection.trim()}` : "";
	return `${head}${record.text}${tail}${collection}`;
}
// src/recall.ts
/**
* Rule-based recall: keyword overlap plus time decay (P0 简化版).
*
* Tokenisation handles mixed Chinese/Latin text: ASCII word tokens plus CJK
* character bigrams, so 「构建命令」 and "build command" both produce matchable
* units without any LLM call. LLM failure can never degrade this path because
* there is no LLM in it.
* @module supermemory/recall
*/
/**
* Field weights for one record's token bag (R10).
*
* The whole point of the title + tags + body shape is that a query can be
* answered from the index: a title hit is worth four body hits, a tag hit
* three, so an exact title/tag match outranks a record that merely mentions
* the word once deep in its prose.
*/
const TITLE_WEIGHT = 4;
const TAG_WEIGHT = 3;
const BODY_WEIGHT = 1;
const LATIN = /[a-zA-Z0-9_+#.\-]{2,}/g;
const CJK_RUN = /[\u4e00-\u9fff]+/g;
/** Split text into matchable tokens (latin words + boundary-safe CJK bigrams). */
function tokenize(text) {
	const tokens = [];
	const lower = text.toLowerCase();
	for (const m of lower.matchAll(LATIN)) tokens.push(m[0]);
	for (const run of lower.matchAll(CJK_RUN)) {
		const chars = [...run[0]];
		if (chars.length === 1) {
			tokens.push(chars[0]);
			continue;
		}
		for (let index = 0; index + 1 < chars.length; index += 1) tokens.push(chars[index] + chars[index + 1]);
	}
	return tokens;
}
function decay(createdAt, now, halfLifeDays) {
	const ageDays = Math.max(0, (now - createdAt) / 864e5);
	return Math.pow(.5, ageDays / Math.max(1, halfLifeDays));
}
/**
* Raw match score of one memory against weighted query tokens (no decay).
* `minScore: 1` therefore means "at least one matched token", independent of
* the record's age — decay only reorders the survivors.
*/
function rawScore(memory, queryTokens) {
	if (memory.status !== "active") return 0;
	const fold = (text) => {
		const bag = /* @__PURE__ */ new Map();
		for (const token of tokenize(text)) bag.set(token, (bag.get(token) ?? 0) + 1);
		return bag;
	};
	const titleBag = fold(memory.title ?? "");
	const tagBag = fold((memory.keywords ?? []).join(" "));
	const bodyBag = fold(memory.text ?? "");
	if (titleBag.size + tagBag.size + bodyBag.size === 0) return 0;
	const titleWeight = titleSignalWeight(memory.title, memory.text);
	let raw = 0;
	for (const [token, weight] of queryTokens) {
		const titleHits = titleBag.get(token) ?? 0;
		const tagHits = tagBag.get(token) ?? 0;
		const bodyHits = bodyBag.get(token) ?? 0;
		raw += weight * titleWeight * TITLE_WEIGHT * Math.min(titleHits, 2);
		raw += weight * TAG_WEIGHT * Math.min(tagHits, 2);
		raw += weight * BODY_WEIGHT * Math.min(bodyHits, 2);
	}
	return raw;
}
/** Query token weights: tokens rarer in the query corpus weigh more. */
function queryWeights(query) {
	const tokens = tokenize(query);
	const counts = /* @__PURE__ */ new Map();
	for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
	const weights = /* @__PURE__ */ new Map();
	for (const [token, count] of counts) weights.set(token, 1 / Math.sqrt(count));
	return weights;
}
/** Rank active memories of one workspace against a query. */
function recallMemories(memories, query, options) {
	const weights = queryWeights(query);
	if (weights.size === 0) return [];
	const scored = [];
	for (const [memoryId, memory] of memories) {
		const raw = rawScore(memory, weights);
		if (raw < options.minScore) continue;
		scored.push({
			memoryId,
			title: memory.title ?? "",
			text: memory.text,
			score: raw * decay(memory.createdAt, options.now, options.halfLifeDays),
			createdAt: memory.createdAt,
			keywords: memory.keywords
		});
	}
	scored.sort((a, b) => b.score - a.score || b.createdAt - a.createdAt);
	return scored.slice(0, options.limit);
}
/**
* R19 需求⑧: when a user need matches memories, surface the topic set those
* conclusions belong to, so the hub can answer from — or activate — the right
* set immediately instead of searching again.
*
* Matching is the same index-weighted rule as memory recall (title ×3, tags ×2,
* body ×1), and archived sets are ignored. It is pure and LLM-free.
*/
function matchTopicSets(topicSets, query, limit = 3) {
	const weights = queryWeights(query);
	if (weights.size === 0) return [];
	const matches = [];
	for (const [id, topicSet] of topicSets) {
		if (topicSet.status && topicSet.status !== "active") continue;
		const fold = (text) => {
			const bag = /* @__PURE__ */ new Map();
			for (const token of tokenize(text)) bag.set(token, (bag.get(token) ?? 0) + 1);
			return bag;
		};
		const titleBag = fold(topicSet.title ?? "");
		const tagBag = fold((topicSet.keywords ?? []).join(" "));
		const bodyBag = fold(topicSet.summary ?? "");
		let score = 0;
		for (const [token, weight] of weights) {
			score += weight * 3 * Math.min(titleBag.get(token) ?? 0, 2);
			score += weight * 2 * Math.min(tagBag.get(token) ?? 0, 2);
			score += weight * 1 * Math.min(bodyBag.get(token) ?? 0, 2);
		}
		if (score <= 0) continue;
		matches.push({
			id,
			title: topicSet.title,
			tags: [...topicSet.keywords ?? []],
			score
		});
	}
	matches.sort((a, b) => b.score - a.score);
	return matches.slice(0, Math.max(1, Math.min(limit, 8)));
}
/** The topic-set hint is kept only while this much room remains for records. */
const HINT_MIN_ROOM = 96;
/** Build the model-facing recall card text (温和起步, injectStyle 可配置).
*
* R47 需求②: `options.budget` makes the card budget-aware instead of letting
* the caller hard-`slice` it (the old `.slice(0, maxChars)` in prestep.ts cut
* mid-sentence, mid-tag, with no sign that anything was missing). Degradation
* is by PRIORITY, never mid-body:
*   1. the header is paid for first; the topic-set hint is kept only while it
*      still leaves room for a record — a card must not become all preamble;
*   2. records are kept whole while they fit (score order = relevance order);
*   3. a record that no longer fits whole has its BODY clipped at a sentence
*      boundary with an explicit omission note (title/tags stay whole);
*   4. a record whose remaining share cannot hold a meaningful body
*      (`RECALL_BODY_MIN`) is dropped WHOLE, and a later, smaller record may
*      still take its place;
*   5. the card ends with `…（已省略 k 项…）` when anything was dropped.
*
* Accounting counts CODE POINTS and reserves one newline per line, so the
* assembled card never exceeds `options.budget`; the note is budgeted too (an
* overflow retries with the note's real length reserved, bounded attempts).
*/
function renderRecallCard(items, style, topicSets = [], options = {}) {
	if (items.length === 0) return "";
	const budget = options.budget && options.budget > 0 ? Math.floor(options.budget) : 0;
	const header = style === "plain" ? [injectionTitle("memory")] : [
		injectionTitle("memory"),
		"以下记忆可能与本话题相关，仅供参考；与当前指令冲突时以当前指令为准。",
		"记忆只存结论性事实/决策（不是过程流水账）。"
	];
	const hints = topicSets.length > 0 ? [`相关话题集：${topicSets.map((topicSet) => topicSet.title).join("、")}（命中记忆时可直接激活或派发到该集）`] : [];
	if (!budget) {
		const lines = items.map((item, index) => `${index + 1}. ${renderRecordLine({
			title: item.title,
			text: item.text,
			tags: item.keywords
		})}`);
		return [
			...header,
			...lines,
			...hints
		].join("\n");
	}
	const minimal = [injectionTitle("memory")];
	if (budget - minimal.reduce((sum, line) => sum + charCount(line) + 1, 0) < 116) {
		header.length = 0;
		header.push(...minimal);
	}
	const headerCost = header.reduce((sum, line) => sum + charCount(line) + 1, 0);
	const hintCostAll = hints.reduce((sum, line) => sum + charCount(line) + 1, 0);
	const compose = (reserve, withHint = true) => {
		const hintLines = budget - headerCost - hintCostAll - reserve >= HINT_MIN_ROOM ? hints : [];
		const hintCost = hintLines.reduce((sum, line) => sum + charCount(line) + 1, 0);
		let remaining = budget - headerCost - hintCost - reserve;
		const lines = [];
		let dropped = 0;
		for (const [index, item] of items.entries()) {
			const prefix = `${index + 1}. `;
			const tail = item.keywords.length > 0 ? ` ｜标签: ${item.keywords.join("、")}` : "";
			const head = item.title && item.title !== item.text.trim() ? `【${item.title}】` : "";
			const overhead = charCount(prefix) + charCount(head) + charCount(tail) + 1;
			const whole = `${prefix}${head}${item.text}${tail}`;
			const wholeCost = charCount(whole) + 1;
			if (wholeCost <= remaining) {
				lines.push(whole);
				remaining -= wholeCost;
				continue;
			}
			const bodyShare = remaining - overhead;
			if (bodyShare >= 64) {
				const line = `${prefix}${head}${clipWithNote(item.text, bodyShare, item.title ? `复取：memory_recall 「${item.title}」` : void 0)}${tail}`;
				lines.push(line);
				remaining -= charCount(line) + 1;
				if (remaining <= 0) {
					dropped += items.length - index - 1;
					break;
				}
				continue;
			}
			dropped += 1;
		}
		const note = dropNote(dropped, withHint ? options.hint : void 0);
		return {
			text: [
				...header,
				...hintLines,
				...lines,
				...note ? [note] : []
			].join("\n"),
			note,
			count: dropped
		};
	};
	let pass = compose(0);
	for (let attempt = 0; attempt < 3 && pass.note; attempt += 1) {
		if (charCount(pass.text) <= budget) break;
		pass = compose(charCount(pass.note) + 1);
	}
	if (charCount(pass.text) > budget && pass.count > 0) {
		pass = compose(charCount(dropNote(pass.count)) + 1, false);
		if (charCount(pass.text) > budget) return "";
	}
	return pass.text;
}
// src/model.ts
/** The host LLM runtime, or undefined when the service is absent. */
function llmRuntime(ctx) {
	try {
		return ctx.get?.("llm");
	} catch {
		return;
	}
}
/**
* R61: ask the host for the reasoning efforts of one exact model route.
*
* `undefined` means "metadata unavailable" (older host / adapter without the
* seam). An EMPTY efforts array is a real answer: the model exposes no selectable
* effort, so a non-empty override must be rejected rather than faked.
*/
async function resolveModelReasoning(ctx, provider, model) {
	const llm = llmRuntime(ctx);
	if (!llm || typeof llm.resolveModelInfo !== "function") return void 0;
	if (!provider || !model) return void 0;
	try {
		const reasoning = (await llm.resolveModelInfo(provider, model))?.reasoning;
		if (!reasoning) return { efforts: [] };
		const efforts = [];
		for (const raw of reasoning.efforts ?? []) {
			if (!raw || typeof raw !== "object") continue;
			const row = raw;
			const id = String(row.id ?? "").trim();
			if (!id) continue;
			efforts.push({
				id,
				name: String(row.name ?? id),
				...typeof row.description === "string" && row.description ? { description: row.description } : {}
			});
		}
		return {
			efforts,
			...typeof reasoning.defaultEffort === "string" && reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}
		};
	} catch {
		return;
	}
}
/**
* Reject an effort the exact route does not expose. Empty effort always passes
* (it means "the model's own default"). Unknown metadata also passes: the plugin
* must not claim a model list it could not read, and the request itself remains
* the final authority.
*/
async function validateReasoningEffort(ctx, selection) {
	const effort = String(selection.reasoningEffort ?? "").trim();
	if (!effort) return { ok: true };
	const info = await resolveModelReasoning(ctx, selection.provider, selection.model);
	if (!info) return { ok: true };
	const allowed = info.efforts.map((row) => row.id);
	if (allowed.length === 0) return {
		ok: false,
		allowed,
		message: "模型 " + selection.provider + "/" + selection.model + " 未暴露可选择的思考强度；请留空使用模型默认强度。"
	};
	if (!allowed.includes(effort)) return {
		ok: false,
		allowed,
		message: "模型 " + selection.provider + "/" + selection.model + " 不支持思考强度「" + effort + "」；可用：" + allowed.join(" / ") + "。"
	};
	return {
		ok: true,
		info
	};
}
/** The hub agent's current selection, when readable. */
function hubSelection(agent) {
	const current = agent?.model?.current?.();
	if (current?.provider && current?.model) return {
		provider: current.provider,
		model: current.model,
		...current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}
	};
}
/** Runtime enumeration of provider/model options for the question UI. */
async function enumerateModels(ctx) {
	let llm;
	try {
		llm = ctx.get?.("llm");
	} catch {
		llm = void 0;
	}
	if (!llm) return {
		providers: [],
		models: []
	};
	const providers = llm.listProviders();
	const models = [];
	for (const provider of providers) try {
		const list = await llm.listModels(provider.id);
		for (const m of list) models.push({
			provider: m.provider || provider.id,
			id: m.id,
			name: m.name || m.id
		});
	} catch {}
	return {
		providers,
		models
	};
}
/**
* Ask for a topic-set default model. Falls back to the hub model when the
* question channel is unavailable (headless / no client).
*/
async function askDefaultModel(deps, agent) {
	const { ctx, logger } = deps;
	const hub = hubSelection(agent);
	try {
		const { models } = await enumerateModels(ctx);
		const options = [...hub ? [{
			label: "跟随中枢模型",
			description: `${hub.provider}/${hub.model}`
		}] : [], ...models.slice(0, 12).map((m) => ({
			label: `${m.provider}/${m.id}`,
			description: m.name
		}))];
		if (options.length === 0) {
			const answer = await ctx.userQuestions.ask({
				questions: [{
					id: "supermemory-model",
					header: "默认模型",
					question: "该话题集使用哪个默认模型？当前没有可用目录，请直接输入 provider 与 model（如 step step-5-preview）。"
				}],
				...agent ? { agent } : {}
			});
			return parseFreeInput(answer?.answers?.[0]?.custom ?? answer?.answers?.[0]?.selected?.[0]);
		}
		const answer = await ctx.userQuestions.ask({
			questions: [{
				id: "supermemory-model",
				header: "默认模型",
				question: "该话题集使用哪个默认模型？",
				options
			}],
			...agent ? { agent } : {}
		});
		const selected = answer?.answers?.[0]?.selected?.[0] ?? "";
		const custom = answer?.answers?.[0]?.custom;
		if (selected === "跟随中枢模型" && hub) return { ...hub };
		const fromSelected = selected.includes("/") ? selected.split("/", 2) : void 0;
		if (fromSelected) return {
			provider: fromSelected[0],
			model: fromSelected[1]
		};
		return parseFreeInput(custom) ?? (hub ? { ...hub } : void 0);
	} catch (error) {
		logger.warn(`supermemory: default-model question unavailable: ${String(error).slice(0, 160)}`);
		return hub ? { ...hub } : void 0;
	}
}
function parseFreeInput(raw) {
	if (!raw) return void 0;
	const parts = raw.trim().split(/[\s,，/]+/).filter(Boolean);
	if (parts.length >= 2) return {
		provider: parts[0],
		model: parts[1]
	};
}
/** The topic set that lists one session as a branch (undefined when none). */
function findMemberTopicSet(store, sessionId) {
	for (const [topicSetId, record] of store.topicsets.entries()) if (record.members.some((member) => member.sessionId === sessionId)) return topicSetId;
}
/** Apply a model selection to a live agent and/or persist it as an override. */
async function applyModelSelection(deps, target, selection) {
	const { ctx, store, logger } = deps;
	const validated = await validateReasoningEffort(ctx, selection);
	if (!validated.ok) return {
		applied: "",
		live: false,
		error: validated.message
	};
	let live = false;
	if (target.branchSessionId) {
		const agent = ctx.agents.get(target.branchSessionId);
		const owner = (target.topicSetId && store.topicsets.get(target.topicSetId) ? target.topicSetId : void 0) ?? findMemberTopicSet(store, target.branchSessionId);
		if (!agent && !owner) return {
			applied: "",
			live: false
		};
		if (agent) {
			agent.model.select(selection);
			live = true;
		}
		if (owner) {
			await updateMember(store, owner, target.branchSessionId, {
				model: `${selection.provider}/${selection.model}`,
				modelOverridden: true
			});
			await updateMember(store, owner, target.branchSessionId, { reasoningEffort: selection.reasoningEffort ?? "" });
		}
		return {
			applied: target.branchSessionId,
			live
		};
	}
	if (target.topicSetId) {
		if (!store.topicsets.get(target.topicSetId)) return {
			applied: "",
			live: false
		};
		await setTopicSetModel(store, target.topicSetId, { ...selection });
		const topicSet = store.topicsets.get(target.topicSetId);
		for (const member of topicSet?.members ?? []) {
			if (member.modelOverridden) continue;
			const agent = ctx.agents.get(member.sessionId);
			if (agent) {
				agent.model.select(selection);
				live = true;
			}
			await updateMember(store, target.topicSetId, member.sessionId, { model: `${selection.provider}/${selection.model}` });
			await updateMember(store, target.topicSetId, member.sessionId, { reasoningEffort: selection.reasoningEffort ?? "" });
		}
		return {
			applied: target.topicSetId,
			live
		};
	}
	logger.warn("supermemory: applyModelSelection without target");
	return {
		applied: "",
		live
	};
}
// src/retrieval-vocab.ts
/**
* Retrieval vocabulary (R63 / Q01/Q06-Q11/Q18).
*
* 单一来源的检索词法约定，供 recall / retrieval-plan / memory-collections 共用：
* - 通用词黑名单：一个通用词命中不得单独构成「相关」，也不得推动集合复用；
* - 流程令牌（dsp-、branch-、grp-、R\d+ 前缀）不参与查询匹配；
* - 注入信封剥离：pre-step 的 userText 可能夹带 dispatch 包装或记忆卡；
* - token 估算：预算统一用 token，不再各条链路各算一套字符数。
*
* Host-free：smoke 可直接在 Node 类型剥离下运行。
* @module supermemory/retrieval-vocab
*/
/** 通用词：命中它们不代表主题相关（中文按 bigram 形态收录）。 */
const GENERIC_TERMS = /* @__PURE__ */ new Set([
	"记忆",
	"问题",
	"任务",
	"更新",
	"修复",
	"修改",
	"命令",
	"构建",
	"测试",
	"配置",
	"系统",
	"项目",
	"工作",
	"需要",
	"可以",
	"这个",
	"那个",
	"一下",
	"进行",
	"使用",
	"通过",
	"支持",
	"相关",
	"内容",
	"文件",
	"代码",
	"方案",
	"结果",
	"信息",
	"时间",
	"用户",
	"不是",
	"没有",
	"以及",
	"或者",
	"如果",
	"因为",
	"所以",
	"现在",
	"然后",
	"已经",
	"还是",
	"就是",
	"什么",
	"怎么",
	"如何",
	"为何",
	"哪些",
	"哪个",
	"一个",
	"一些",
	"这种",
	"那种",
	"时候",
	"地方",
	"东西",
	"部分",
	"方面",
	"过程",
	"步骤",
	"方式",
	"方法",
	"情况",
	"要求",
	"注意",
	"检查",
	"查看",
	"看看",
	"告诉",
	"知道",
	"觉得",
	"可能",
	"应该",
	"必须",
	"继续",
	"开始",
	"完成",
	"实现",
	"保证",
	"的",
	"了",
	"是",
	"在",
	"和",
	"与",
	"或",
	"也",
	"都",
	"很",
	"把",
	"被",
	"让",
	"the",
	"and",
	"for",
	"with",
	"this",
	"that",
	"from",
	"into",
	"about",
	"after",
	"before",
	"when",
	"then",
	"than",
	"all",
	"any",
	"some",
	"not",
	"but",
	"can",
	"could",
	"should",
	"would",
	"will",
	"must",
	"need",
	"use",
	"using",
	"make",
	"get",
	"set",
	"run",
	"task",
	"tasks",
	"work",
	"file",
	"files",
	"code",
	"issue",
	"fix",
	"update",
	"add",
	"remove",
	"change",
	"problem",
	"question",
	"feature",
	"memory",
	"recall",
	"test",
	"tests",
	"build",
	"command",
	"commands",
	"please"
]);
/** 单字虚词/疑问词：由它们组成的 bigram 同样是通用碎片。 */
const GENERIC_CHARS = /* @__PURE__ */ new Set([
	"这",
	"个",
	"那",
	"些",
	"什",
	"么",
	"怎",
	"样",
	"问",
	"题",
	"的",
	"了",
	"是",
	"在",
	"和",
	"与",
	"或",
	"也",
	"都",
	"很",
	"把",
	"被",
	"让",
	"吗",
	"呢",
	"吧",
	"啊",
	"呀",
	"哦",
	"嗯",
	"我",
	"你",
	"他",
	"它",
	"们",
	"此",
	"该",
	"其",
	"之",
	"就",
	"还",
	"又",
	"再",
	"太",
	"更",
	"最",
	"不",
	"没",
	"有",
	"无",
	"可",
	"能",
	"要",
	"会",
	"应",
	"需",
	"得",
	"到",
	"过",
	"着",
	"地",
	"所",
	"以",
	"因",
	"为",
	"如",
	"果",
	"但",
	"而",
	"并",
	"且",
	"者",
	"随",
	"后",
	"前",
	"改",
	"修",
	"复",
	"做",
	"用",
	"跑",
	"看",
	"解",
	"决",
	"处",
	"理"
]);
/** 问句/结构标记：只在极短查询里作为“无意图”的证据。 */
const STOP_TERMS = /* @__PURE__ */ new Set([
	"吗",
	"呢",
	"吧",
	"啊",
	"呀",
	"哦",
	"嗯",
	"请",
	"帮我",
	"帮忙",
	"看看",
	"能否",
	"是否",
	"这里",
	"那里",
	"我们",
	"你们",
	"他们",
	"它",
	"其",
	"之"
]);
const FLOW_PATTERNS = [
	/^(?:dsp|branch|grp|session|dispatch|hub|msg|evt|task)-[a-z0-9][a-z0-9-]*$/i,
	/^r\d+$/i,
	/^v\d+(?:\.\d+)*$/i,
	/^[0-9a-f]{7,40}$/i,
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
];
/** 是否流程令牌（不参与检索匹配，也不占查询 token 预算）。 */
function isFlowToken(token) {
	const value = String(token ?? "").trim();
	if (!value) return true;
	return FLOW_PATTERNS.some((pattern) => pattern.test(value));
}
/** 是否通用词（通用词不得单独构成相关，也不得推动集合复用）。 */
function isGenericTerm(token) {
	const value = String(token ?? "").trim().toLowerCase();
	if (!value) return true;
	if (GENERIC_TERMS.has(value) || STOP_TERMS.has(value)) return true;
	if (/^[\u4e00-\u9fff]$/.test(value)) return true;
	if (/^[\u4e00-\u9fff]{2}$/.test(value) && [...value].every((char) => GENERIC_CHARS.has(char))) return true;
	if (/^[a-z0-9]$/i.test(value)) return true;
	return false;
}
const ENVELOPE_LINE_PATTERNS = [
	/^\s*\[supermemory/i,
	/^\s*\[SuperMemory/i,
	/^\s*\[系统提示/i,
	/^\s*<\/?system-reminder>/i,
	/^\s*<\/?available_skills>/i,
	/^\s*Current working directory:/i,
	/^\s*当前工作目录[:：]/,
	/^\s*Current DSH file policy:/i,
	/^\s*当前 DSH 文件策略[:：]/,
	/^\s*Time sampled/i,
	/^\s*时间[:：]\s*\d{4}-\d{2}-\d{2}/,
	/^\s*任务集[:：]/,
	/^\s*话题集[:：]\s*[^。]{0,60}$/,
	/^\s*分支会话[:：]\s*[a-z0-9-]+$/i,
	/^\s*中枢会话[:：]\s*[a-z0-9-]+$/i,
	/^\s*本任务是并行组/,
	/^\s*你是该话题集的一个工作分支/,
	/^\s*提问约定（必须遵守）/,
	/^\s*本轮能力边界[:：]/,
	/^\s*遇到分歧按「最合理解释」/,
	/^\s*以下是交付物/,
	/^\s*相关话题集[:：]/,
	/^\s*以下记忆可能与本话题相关/,
	/^\s*记忆只存结论性事实/,
	/^\s*记忆采用两级检索/
];
/**
* Strip injected envelopes from a user text before query planning. It removes
* WHOLE envelope lines only; the actual user task/body is preserved.
*/
function stripEnvelope(text) {
	return String(text ?? "").split(/\r?\n/).filter((line) => !ENVELOPE_LINE_PATTERNS.some((pattern) => pattern.test(line))).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
/** Collapse whitespace (query/body normal form). */
function normalizeSpace(text) {
	return String(text ?? "").replace(/\s+/g, " ").trim();
}
const CJK_RE = /[\u4e00-\u9fff]/;
/**
* Estimate tokens consistently across the retrieval stack:
* one CJK char = 1 token; Latin words = ceil(chars / 4); punctuation = 0.
* Deterministic and intentionally conservative (used for budget, not billing).
*/
function estimateTokens(text) {
	const value = String(text ?? "");
	if (!value) return 0;
	let tokens = 0;
	let latinChars = 0;
	for (const char of value) {
		if (CJK_RE.test(char)) {
			tokens += 1;
			if (latinChars > 0) {
				tokens += Math.ceil(latinChars / 4);
				latinChars = 0;
			}
			continue;
		}
		if (/[A-Za-z0-9]/.test(char)) {
			latinChars += 1;
			continue;
		}
		if (latinChars > 0) {
			tokens += Math.ceil(latinChars / 4);
			latinChars = 0;
		}
	}
	if (latinChars > 0) tokens += Math.ceil(latinChars / 4);
	return tokens;
}
/** 短确定性 hash（诊断只落 id/hash，不落正文）。 */
function hashText(text, length = 8) {
	let hash = 2166136261;
	const value = String(text ?? "");
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash.toString(36).padStart(Math.max(1, Math.min(8, length)), "0").slice(0, length);
}
/** Split a text into path/error/symbol evidence (tool output as SECONDARY evidence). */
const EVIDENCE_PATH_RE = /(?:[A-Za-z]:[\\/]|(?:^|[\s"'`(]))(?:[\w.@+-]+[\\/])+[\w.@+-]+|\b[\w.-]+\.(?:ts|tsx|js|mjs|cjs|json|md|yml|yaml|sh|ps1|py|go|rs|java|kt)\b/g;
const EVIDENCE_ERROR_RE = /(?:error|exception|failed|failure|fatal|ENOENT|EACCES|EPERM|TypeError|ReferenceError|SyntaxError|错误|失败|异常|报错)/i;
const EVIDENCE_SYMBOL_RE = /`[^`\n]{2,80}`|\b[A-Za-z_$][A-Za-z0-9_$]{2,}(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+/g;
/**
* Tool output is evidence, not intent: keep only paths, symbols and error
* lines. A 10KB stdout log must not become ten thousand query terms.
*/
function extractToolEvidence(text, maxChars = 600) {
	const raw = String(text ?? "");
	if (!raw) return "";
	const out = [];
	const paths = raw.match(EVIDENCE_PATH_RE) ?? [];
	out.push(...paths.slice(0, 12));
	const symbols = raw.match(EVIDENCE_SYMBOL_RE) ?? [];
	out.push(...symbols.slice(0, 12));
	for (const line of raw.split(/\r?\n/)) {
		if (!EVIDENCE_ERROR_RE.test(line)) continue;
		const clean = normalizeSpace(line);
		if (clean) out.push(clean.slice(0, 140));
		if (out.length >= 24) break;
	}
	return [...new Set(out)].join("\n").slice(0, Math.max(0, maxChars)).trim();
}
export { isTitleRedundant as A, mergeTags as C, extractFacts as D, tagsOfBody as E, injectionTitle as F, titleFormatKey as M, titleSignalWeight as N, keywordsOf as O, INJECTION_TITLES as P, deriveTitle as S, renderRecordLine as T, recallMemories as _, isGenericTerm as a, MEMORY_TEXT_MAX as b, applyModelSelection as c, hubSelection as d, resolveModelReasoning as f, rawScore as g, queryWeights as h, isFlowToken as i, textFormatKey as j, isQualityAutoTag as k, askDefaultModel as l, matchTopicSets as m, extractToolEvidence as n, normalizeSpace as o, validateReasoningEffort as p, hashText as r, stripEnvelope as s, estimateTokens as t, enumerateModels as u, renderRecallCard as v, normalizeTags as w, assessConclusion as x, tokenize as y };
