/**
 * @file 故事连续性系统 — 解决"环节割裂、前后事实矛盾"。
 *
 * 机制:
 *  - NPC 名册:登记每个出场人物的姓名/职务/关系,要求 LLM 复用既有人物而非每次换新人;
 *  - 运行摘要:引擎自动从时间线压缩出剧情摘要(无需额外 LLM 调用);
 *  - 上一事件全文 + 玩家所选进入下一提示词,并要求 LLM 输出【剧情衔接】字段;
 *  - 未决线索(threads):重大事件后登记,提示 LLM 收束伏笔;
 *  - 幕结构(arcs):生涯切分为 1-3 年的「幕」,同案最多陪玩家 3 年——
 *    幕内强制承接、换幕强制另起新线,杜绝一案贯穿整个生涯的审美疲劳。
 */

import type { GameState, GameEvent, NPC, ThreadInfo } from './types.ts';

/** NPC 名册容量:超过则淘汰最久未出场者。 */
const NPC_CAPACITY = 12;

/** 提示词中展示的 NPC 数量上限。 */
const NPC_PROMPT_LIMIT = 6;

/** 未决线索存活步数:登记后最多再陪 3 步(含登记步),到期不再注入提示词。 */
export const THREAD_TTL_STEPS = 3;

/**
 * 24 步的幕长计划(每幕 1-3 步,同一事件线最多陪玩家 3 年)。
 * 对 maxSteps 超过 24 的对局按此数组循环延展。
 */
export const ARC_PLAN = [2, 3, 1, 2, 3, 2, 2, 3, 1, 2, 3];

export interface ArcInfo {
  /** 第几幕(1 起)。 */
  arcIndex: number;
  /** 本幕第几步(1 起)。 */
  arcStep: number;
  /** 本幕总步数(1-3)。 */
  arcLen: number;
  /** 本幕起始步(1 起)。 */
  arcStartStep: number;
}

/** 计算某一步(1 起)落在哪一幕、幕内第几年。纯函数,不消耗随机流。 */
export function arcInfoAt(step: number): ArcInfo {
  let arcIndex = 0;
  let covered = 0;
  let len = 0;
  while (covered < step) {
    len = ARC_PLAN[arcIndex % ARC_PLAN.length];
    covered += len;
    arcIndex++;
  }
  return {
    arcIndex,
    arcStep: step - (covered - len),
    arcLen: len,
    arcStartStep: covered - len + 1,
  };
}

/** 从"出场人物"字段解析人物列表,元素格式如 "王建国(县政府办公室主任)"。 */
export function parseNPCField(raw: string): Array<{ name: string; title: string; relation: string }> {
  if (!raw) return [];
  const out: Array<{ name: string; title: string; relation: string }> = [];
  for (const line of raw.split(/[;；\n]/)) {
    const entry = line.trim();
    if (!entry) continue;
    const m = entry.match(/^([一-龥·]{2,4})[（(]([^）)]{2,30})[）)]/);
    if (m) {
      out.push({ name: m[1], title: m[2], relation: guessRelation(m[2]) });
    }
  }
  return out;
}

/** 从职务推断与玩家的关系(用于名册展示,不必精确)。 */
function guessRelation(title: string): string {
  if (/(书记|常委)/.test(title)) return '核心领导';
  if (/(长|主任|部长|主席)(?!助理)/.test(title) && /(副|常务)/.test(title)) return '上级';
  if (/(局长|主任|部长|书记|处长|科长)$/.test(title)) return '上级';
  if (/(科员|办事员|书记员|助手|秘书)$/.test(title)) return '同事/下属';
  return '关系人';
}

/** 将本次事件的出场人物合入名册(按姓名合并)。 */
export function mergeNPCs(state: GameState, event: GameEvent, step: number): void {
  for (const raw of event.npcs) {
    const parsed = parseNPCField(raw);
    for (const p of parsed) {
      const existing = state.npcs.find((n) => n.name === p.name);
      if (existing) {
        existing.lastStep = step;
        existing.appearances++;
        if (p.title && p.title !== existing.title) existing.title = p.title;
      } else {
        state.npcs.push({
          name: p.name,
          title: p.title,
          relation: p.relation,
          firstStep: step,
          lastStep: step,
          appearances: 1,
        });
      }
    }
  }
  // 淘汰最久未出场者,保持名册容量。
  if (state.npcs.length > NPC_CAPACITY) {
    state.npcs.sort((a, b) => b.lastStep - a.lastStep || b.appearances - a.appearances);
    state.npcs = state.npcs.slice(0, NPC_CAPACITY);
  }
}

/** 由时间线自动生成运行摘要(不调用 LLM)。 */
export function buildSummary(state: GameState): string {
  const tl = state.timeline;
  if (tl.length === 0) return '（刚踏上官途）';
  const lines: string[] = [];
  // 早期经历压缩为一行。
  if (tl.length > 6) {
    lines.push(`此前你经历了${tl.length - 5}次考验，从${tl[0].title}一路走到现在`);
  }
  for (const t of tl.slice(-5)) {
    const effect =
      t.effects.integrity < -3 ? '（廉洁受损）' : t.promoted ? '（获得晋升）' : '';
    lines.push(`${t.year}年「${t.title}」中你${t.choice}${effect}`);
  }
  return lines.join('；');
}

/** 登记一条未决线索(重大事件后调用,由 gameEngine 触发)。 */
export function addThread(state: GameState, thread: string): void {
  state.threads.push({ text: thread, bornStep: state.step });
  if (state.threads.length > 4) state.threads.shift();
}

/** 构建注入下一提示词的连续性上下文。 */
export function buildContinuityContext(state: GameState, lastEvent: GameEvent | null): string {
  const parts: string[] = [];
  // 正在生成的是第 state.step + 1 步;幕结构由该步决定。
  const arc = arcInfoAt(state.step + 1);
  const isNewArc = arc.arcStep === 1 && state.step > 0;

  parts.push('## 剧情摘要(必须保持一致的事实基线)');
  parts.push(state.summary || '（开局阶段）');

  // 名册:换幕时只保留本幕人物(干净开场);幕内优先复用当前幕人物,
  // 但保留前幕人物作背景(跨幕老面孔不宜在换幕第一步立即重用)。
  // 注意 NPC.lastStep 为「事件步-1」(mergeNPCs 在 step 自增前调用),与幕的
  // 1 起始步对齐须减一。
  if (state.npcs.length > 0) {
    const currentArcNPCs = state.npcs.filter((n) => n.lastStep >= arc.arcStartStep - 1);
    const rosterSrc = isNewArc
      ? currentArcNPCs
      : [...currentArcNPCs, ...state.npcs.filter((n) => n.lastStep < arc.arcStartStep - 1)];
    if (rosterSrc.length > 0) {
      const roster = rosterSrc
        .slice()
        .sort((a, b) => b.lastStep - a.lastStep)
        .slice(0, NPC_PROMPT_LIMIT)
        .map((n: NPC) => `${n.name}(${n.title},${n.relation},出场${n.appearances}次)`)
        .join('；');
      parts.push('');
      parts.push('## 已出场人物名册(优先复用这些人物,不要凭空新增重复角色)');
      parts.push(roster);
    } else if (isNewArc) {
      parts.push('');
      parts.push('## 已出场人物名册:本幕为全新开场,应引入本幕新人物,严禁沿用上一幕的人物名单');
    }
  }

  if (lastEvent) {
    const lastChoice = state.timeline[state.timeline.length - 1];
    parts.push('');
    if (isNewArc) {
      // 换幕:上一幕只留一句话收束,严禁新幕延续其案件/人物——
      // 否则一案会贯穿整个生涯(实测「阳光村」一案陪了玩家 20 年)。
      parts.push(`## 上一幕已收束(第${arc.arcIndex - 1}幕,仅作履历背景,本幕严禁延续其中案件、地名或人物)`);
      parts.push(`标题:${lastEvent.title}`);
      if (lastChoice) {
        parts.push(`玩家当年的选择:${lastChoice.choice}(后果已沉淀入履历,不必重提)`);
      }
    } else {
      parts.push(`## 上一事件全文(本幕第${arc.arcStep}/${arc.arcLen}年,本事件必须自然承接它${arc.arcStep === arc.arcLen ? ',且须给出本幕事件的阶段性了结' : ''})`);
      parts.push(`标题:${lastEvent.title}`);
      parts.push(lastEvent.desc);
      if (lastChoice) {
        parts.push(`玩家的选择:${lastChoice.choice}`);
      }
    }
  }

  // 未决线索:TTL 内才注入;换幕第一步不注入(新幕干净开场)。
  const aliveThreads = state.threads.filter((t: ThreadInfo) => state.step - t.bornStep < THREAD_TTL_STEPS);
  if (aliveThreads.length > 0 && !isNewArc) {
    parts.push('');
    parts.push('## 未决剧情线索(应择机呼应或收束)');
    parts.push(
      aliveThreads
        .map((t: ThreadInfo, i: number) => {
          const remain = THREAD_TTL_STEPS - (state.step - t.bornStep);
          return `${i + 1}. ${t.text}(还剩${remain}步应收束)`;
        })
        .join('\n'),
    );
  }

  return parts.join('\n');
}
