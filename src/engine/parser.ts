/**
 * @file LLM 结构化输出解析器。
 *
 * 约定 LLM 用【字段】标记输出(比 JSON 更抗语法错误)。
 * 解析失败抛出带原因的 Error,由上层决定重试或降级。
 */

import type { Choice, ChoiceEffect, EventTag, GameEvent } from './types.ts';
import { headlineFromDesc } from './dedup.ts';

/** 按【】标记切分字段。键名去除内部空白(容忍"选项 A"/"选项A"等变体)。 */
export function parseMarkerFields(content: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const markerRegex = /【([^】]+)】/g;
  const keys: Array<{ key: string; start: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = markerRegex.exec(content)) !== null) {
    keys.push({ key: match[1], start: match.index + match[0].length });
  }
  for (let i = 0; i < keys.length; i++) {
    const nextMarker = keys[i + 1]
      ? content.lastIndexOf(`【${keys[i + 1].key}】`, keys[i + 1].start)
      : content.length;
    const end = keys[i + 1] ? Math.max(keys[i].start, nextMarker) : content.length;
    fields[normalizeKey(keys[i].key)] = content.substring(keys[i].start, end).trim();
  }
  return fields;
}

/** 键名归一:去空白、全角/小写字母归一(选项A/选项 A/选项Ａ/选项a 同键)。 */
function normalizeKey(key: string): string {
  return key
    .replace(/\s+/g, '')
    .replace(/[Ａ-Ｄａ-ｄ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[a-d]/g, (c) => c.toUpperCase());
}

/** 错误消息附内容摘录,便于线上诊断(拒答/跑题/截断一眼可辨)。 */
function excerpt(content: string): string {
  const flat = content.replace(/\s+/g, ' ').slice(0, 60);
  return `(内容开头:"${flat}" 总长${content.length})`;
}

/**
 * 剥离混入选项正文的标签/模板回声前缀。真实输出偶发「选项A：xxx」
 * 「A. xxx」,glm-4-flash 更会把格式说明行原文抄进正文
 * (「选项文字描述：xxx」「这个选项的提示或暗示:xxx」,探针3实测),
 * 不剥掉会污染去重池、放大选项间相似度。
 */
function stripOptionLabel(text: string): string {
  return text
    .replace(/^\s*(?:选项)?\s*[A-DＡ-Ｄａ-ｄ]\s*[：:.、．]\s*/, '')
    .replace(/^[（(]\s*[A-DＡ-Ｄ]\s*[）)]\s*/, '')
    .replace(/^\s*(?:这个)?选项文字描述\s*[：:]\s*/, '')
    .replace(/^\s*(?:这个选项的)?提示或暗示\s*[：:]\s*/, '')
    .trim();
}

/** 解析 "政治嗅觉:+5 执行力:-3 ..." 效果串。 */
export function parseEffectString(effectStr: string): ChoiceEffect {
  const effect: ChoiceEffect = { politics: 0, execute: 0, network: 0, integrity: 0, promotion: 0 };
  if (!effectStr) return effect;
  const patterns: Array<[keyof ChoiceEffect, RegExp]> = [
    ['politics', /政治嗅觉\s*[:：]\s*([-+]?\d+(?:\.\d+)?)/],
    ['execute', /执行力\s*[:：]\s*([-+]?\d+(?:\.\d+)?)/],
    ['network', /人脉资源\s*[:：]\s*([-+]?\d+(?:\.\d+)?)/],
    ['integrity', /廉洁度\s*[:：]\s*([-+]?\d+(?:\.\d+)?)/],
    ['promotion', /晋升\s*[:：]\s*([-+]?\d+(?:\.\d+)?)/],
  ];
  for (const [key, pattern] of patterns) {
    const m = effectStr.match(pattern);
    if (m) effect[key] = Math.round(parseFloat(m[1])) || 0;
  }
  return effect;
}

const TAG_MAP: Record<string, EventTag> = {
  daily: 'daily',
  opportunity: 'opportunity',
  temptation: 'temptation',
  politics: 'politics',
  crisis: 'crisis',
  interpersonal: 'interpersonal',
};

const TAG_LABELS: Record<EventTag, string> = {
  daily: '日常政务',
  opportunity: '晋升机遇',
  temptation: '利益诱惑',
  politics: '政治站队',
  crisis: '危机应对',
  interpersonal: '人际关系',
};

/** 解析事件生成结果;字段缺失/选项不足时抛错。 */
export function parseEvent(content: string, step: number): GameEvent {
  const fields = parseMarkerFields(content);

  const choices: Choice[] = [];
  for (const letter of ['A', 'B', 'C', 'D']) {
    // 真实上游偶发把选项正文留空、把内容写进提示字段(风控安全重试的
    // 输出尤其常见)。正文缺失时回退用提示文字,保住可玩的事件。
    const rawText = fields[`选项${letter}`] || '';
    const hint = fields[`选项${letter}提示`] || '';
    const text = stripOptionLabel(rawText || hint);
    if (!text) continue;
    choices.push({
      text,
      hint: rawText ? stripOptionLabel(hint) : '',
      effect: parseEffectString(fields[`选项${letter}效果`] || ''),
    });
  }
  if (choices.length < 2) {
    throw new Error(`事件解析失败:仅解析到 ${choices.length} 个选项 ${excerpt(content)}`);
  }

  const rawTag = (fields['事件类型'] || 'daily').toLowerCase().trim();
  const tag = TAG_MAP[rawTag] || 'daily';
  const desc = fields['事件描述'] || '';
  const title = fields['事件标题'] || '';
  const repairs: GameEvent['repairs'] = [];
  if (!title) {
    // 真实上游偶发整段缺失【事件标题】但其余字段齐全(GLM 风控放行后的
    // 输出尤甚,E6 改后扫描实测 4 连缺、重试耗尽即整局报废)。此时从
    // 描述首句合成标题并记 parse-fallback;查重/套话治理由下游
    // checkEventFreshness → enforceFreshness 管线照常兜底。
    if (!desc) throw new Error(`事件解析失败:缺少【事件标题】与【事件描述】 ${excerpt(content)}`);
    const headline = headlineFromDesc(desc);
    if (!headline) throw new Error(`事件解析失败:缺少【事件标题】且描述无可摘短句 ${excerpt(content)}`);
    repairs.push({ kind: 'parse-fallback', detail: '缺失【事件标题】,已从描述首句合成标题' });
    return {
      id: `evt_${step}_${Date.now().toString(36)}`,
      tag,
      tagLabel: fields['类型标签'] || TAG_LABELS[tag],
      title: headline,
      desc,
      hint: fields['官场格言'] || '',
      continuity: fields['剧情衔接'] || '',
      npcs: (fields['出场人物'] || '')
        .split(/[;；\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
      choices: choices.slice(0, 4),
      aiGenerated: true,
      repairs,
    };
  }

  return {
    id: `evt_${step}_${Date.now().toString(36)}`,
    tag,
    tagLabel: fields['类型标签'] || TAG_LABELS[tag],
    title,
    desc: desc || '（事件描述缺失）',
    hint: fields['官场格言'] || '',
    continuity: fields['剧情衔接'] || '',
    npcs: (fields['出场人物'] || '')
      .split(/[;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
    choices: choices.slice(0, 4),
    aiGenerated: true,
    repairs: [],
  };
}

/** 解析开局背景。 */
export function parseBackground(content: string): {
  level: string;
  origin: string;
  background: string;
  openingText: string;
  rankTitle: string;
} {
  const fields = parseMarkerFields(content);
  const opening = fields['开场白'];
  if (!opening || opening.length < 30) {
    throw new Error(`背景解析失败:开场白缺失或过短 ${excerpt(content)}`);
  }
  return {
    level: fields['行政级别'] || '县级',
    origin: fields['入职方式'] || '公务员招考',
    background: fields['家庭背景'] || '普通家庭',
    openingText: opening,
    rankTitle: fields['初始职务'] || '科员',
  };
}
