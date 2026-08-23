/**
 * @file 晋升体系 — 绩效点数驱动,替代旧的纯随机晋升。
 *
 * 用户反馈:选了半天级别不变,体验不到升官的快乐。
 * 新机制:
 *  - 每次选择按表现获得晋升绩效点(表现好 3-6 分,差 0-2 分);
 *  - 每 3 步一次"年度考核",点数达标即晋升并清扣点数;
 *  - 标注"晋升:1"的突出选项立即触发考核;
 *  - 廉洁度过低会被"暂缓提拔";部门晋升星级影响成本;
 *  - 副厅级及以上政绩产出有加成(平台越大,成绩越显眼);
 *  - 副部级/正部级实行"提名制":点数够、廉洁达标后仍要过概率关,
 *    运气差则提名落空,点数保留来年再试(2026-08-24 E5 部级阶梯扩展)。
 *  期望节奏:24 步一局,普通玩家升 2-3 级,优秀玩家升 4-5 级,
 *  easy 难度+最优玩法有约五成机会摸到部级(组织部可至正部级)。
 */

import type { ChoiceEffect, EventTag, GameState, PromotionRecord } from './types.ts';
import type { RNG } from './rng.ts';
import { MathRandom } from './rng.ts';

/**
 * 各职级晋升所需基准点数(索引=当前职级,覆盖非部级晋升)。
 * 前 4 级 [12,18,26,36] 与 E4 时代完全一致(hard 均衡锚点:★5 部门第 4 次
 * 累计 97 ≤ 预算 101、★4 部门 104 > 101 的星级分层依赖它);正处级起成本
 * 封顶为 48(2026-08-24 E5 部级阶梯扩展):厅级以上的难度重心从「点数成本」
 * 转移到「高层收入竞争 + 部级提名概率」,点数曲线在处级走平。
 */
export const PROMOTION_COSTS = [12, 18, 26, 36, 48, 48];

/**
 * 部级晋升(副部级/正部级)的提名保证金基准点数(索引 0=副部级,1=正部级)。
 * 只在提名通过时扣除;提名落空点数全保留。数额刻意小于处级成本——部级的
 * 真正门槛是概率提名(MINISTERIAL_NOMINATION_CHANCE)与抵达厅级顶格的
 * 时间,而不是攒点。
 */
export const MINISTERIAL_COSTS = [12, 18];

/** 考核间隔:每 N 步一次年度考核。 */
export const REVIEW_INTERVAL = 3;

/**
 * 难度成本系数。hard 由 1.3 调至 1.2(2026-08-22 晋升平衡分析,见
 * docs/experiments/exp-promotion-balance.md):19,500 人 rollout 证实 1.3 时
 * hard 下最优/good 玩家点数预算恒 101,而 ≥5 级阶梯部门第 4 次晋升累计成本
 * ≥106 —— 完美发挥也差 5 点,所有 tall 部门 good 一律 3 次封顶,晋升星级
 * 失去区分度(与"优秀玩家升 4-5 级"的设计期望不符)。1.2 时五星部门
 * (系数 0.88)第 4 次累计 97 ≤ 101 可达、四星及以下仍不可达,星级重新分层。
 */
export const DIFFICULTY_FACTOR = { easy: 0.8, normal: 1.0, hard: 1.2 };

/** 廉洁度低于此值暂缓提拔。 */
const INTEGRITY_GATE = 35;

/**
 * 副厅级(秩 5)起,每高一级政绩点产出加成比例 —— 职务越高平台越大,
 * 出成绩越显眼。hard 下预算(≈101)到不了副厅级,该加成对 hard 均衡无影响;
 * normal 下 ★5 部门恰在第 24 步踩线升副厅,加成几乎不参与;真正兑现的是
 * easy 的高层冲刺(为部级提名攒保证金)。
 */
export const HIGH_RANK_POINT_BONUS = 0.15;

/** 高层加成从哪个职级秩开始(5 = 副厅级)。 */
export const HIGH_RANK_FROM = 5;

/**
 * 部级提名通过概率(按难度)。点数够、廉洁达标后,晋升副部级/正部级还要
 * 过这道概率关:组织考察、差额提名,运气差就再等一年(点数保留)。
 * easy 0.5 / normal 0.45 / hard 0.3 —— easy 下最优玩法 P(副部级)≈50%,
 * 正部级为组织部专属的「双提名」彩蛋(P(正部)≈28.5% 理论 / 24.8% v5 实测),
 * 与 19,500 人 v5 rollout 实测对齐(见 docs/experiments/exp-ministerial-ranks.md)。
 */
export const MINISTERIAL_NOMINATION_CHANCE: Record<GameState['difficulty'], number> = {
  easy: 0.5,
  normal: 0.45,
  hard: 0.3,
};

/** 职级名是否属于部级(提名制适用范围)。 */
export function isMinisterialRank(rankTitle: string): boolean {
  return rankTitle === '副部级' || rankTitle === '正部级';
}

/**
 * 高层政绩加成系数(副厅级起每级 ×(1+0.15×超出数))。
 * 导出供模拟脚本与模拟器同源复算。
 */
export function highRankIncomeFactor(rank: number): number {
  return 1 + HIGH_RANK_POINT_BONUS * Math.max(0, rank - (HIGH_RANK_FROM - 1));
}

/**
 * 一次选择能获得的绩效点。rank 为当前职级秩(高层加成用)。
 */
export function gainPromotionPoints(
  effect: ChoiceEffect,
  tag: EventTag,
  difficulty: GameState['difficulty'],
  rank = 0,
): number {
  const net = effect.politics + effect.execute + effect.network + effect.integrity;
  // 表现分:净效果 -20..+25 映射到 0..5。
  let points = Math.max(0, Math.min(5, 2 + net / 8));
  // 廉洁行为加分。
  if (effect.integrity > 0) points += 1;
  // 机遇类事件更可能带来提拔。
  if (tag === 'opportunity') points += 1;
  // 难度修正:hard 更难升,easy 更容易。
  points *= difficulty === 'easy' ? 1.2 : difficulty === 'hard' ? 0.8 : 1.0;
  // 高层加成:副厅级起平台越大,产出越高。
  points *= highRankIncomeFactor(rank);
  return Math.max(0, Math.round(points * 2) / 2);
}

/** 部级阶梯序(副部级=0,正部级=1);非部级返回 -1。 */
function ministerialIndex(rankTitle: string): number {
  if (rankTitle === '副部级') return 0;
  if (rankTitle === '正部级') return 1;
  return -1;
}

/** 晋升到下一级所需点数(含部门星级与难度修正);已到顶返回 Infinity。 */
export function promotionCost(state: GameState): number {
  const ladderLen = state.dept.ranks.length;
  if (state.rank >= ladderLen - 1) return Infinity;
  const target = state.dept.ranks[state.rank + 1];
  const mIdx = ministerialIndex(target);
  const base = mIdx >= 0 ? MINISTERIAL_COSTS[mIdx] : PROMOTION_COSTS[Math.min(state.rank, PROMOTION_COSTS.length - 1)];
  const diff = DIFFICULTY_FACTOR[state.difficulty];
  // 部门晋升星级:5星便宜 12%,2星贵 6%。
  const deptFactor = 1 - (state.dept.ratings.promotion - 3) * 0.06;
  return Math.max(6, Math.round(base * diff * deptFactor));
}

/** 晋升进度 0-1(当前点数 / 下一级成本);已到顶为 1。 */
export function promotionProgress(state: GameState): number {
  const cost = promotionCost(state);
  if (!isFinite(cost)) return 1;
  return Math.max(0, Math.min(1, state.promotionPoints / cost));
}

/** 是否处于考核步(每 REVIEW_INTERVAL 步)。 */
export function isReviewStep(step: number): boolean {
  return step > 0 && step % REVIEW_INTERVAL === 0;
}

/** tryPromote 的结果:晋升记录或未晋升原因。 */
export interface PromoteOutcome {
  record: PromotionRecord | null;
  /** 未晋升原因:points=点数不足;integrity=廉洁暂缓;nomination=部级提名落空;top=已到顶。 */
  deferred?: 'top' | 'points' | 'integrity' | 'nomination';
}

/**
 * 尝试晋升。点数够、廉洁达标即晋升;目标是部级(副部级/正部级)时
 * 还需通过概率提名(rng 决定,提名落空点数保留)。
 * @param reason 触发原因:考核年度或突出表现选项。
 * @param rng 提名骰子源(缺省用生产随机源;测试/模拟须传种子实现保证可复现)。
 */
export function tryPromote(
  state: GameState,
  reason: PromotionRecord['reason'],
  rng: RNG = new MathRandom(),
): PromoteOutcome {
  const ladder = state.dept.ranks;
  if (state.rank >= ladder.length - 1) return { record: null, deferred: 'top' };
  const cost = promotionCost(state);
  if (state.promotionPoints < cost) return { record: null, deferred: 'points' };
  // 廉洁度不足,暂缓提拔(点数保留)。
  if (state.attrs.integrity < INTEGRITY_GATE) return { record: null, deferred: 'integrity' };

  // 部级提名制:概率不中,点数保留来年再试。
  if (isMinisterialRank(ladder[state.rank + 1]) && rng.next() >= MINISTERIAL_NOMINATION_CHANCE[state.difficulty]) {
    return { record: null, deferred: 'nomination' };
  }

  const record: PromotionRecord = {
    step: state.step,
    year: state.year,
    fromRank: ladder[state.rank],
    toRank: ladder[state.rank + 1],
    reason,
  };
  state.rank += 1;
  state.promotionPoints -= cost;
  state.promotionPointsSpent += cost;
  state.promotions.push(record);
  return { record, deferred: undefined };
}

/**
 * 晋升并连环提名部级:一次触发(考核/突出表现)晋升成功后,若新位置的
 * 下一级仍是部级(副部级→正部级)且条件满足,当场连试 —— 届末集中调整、
 * 破格提拔。任何一环落空即止,点数保留;rng 只在实际掷骰时消耗。
 * 返回 record=最后一次成功晋升(若无则 null),deferred=终环未过原因。
 */
export function tryPromoteChain(
  state: GameState,
  reason: PromotionRecord['reason'],
  rng: RNG = new MathRandom(),
): PromoteOutcome {
  let outcome = tryPromote(state, reason, rng);
  let lastRecord = outcome.record;
  while (outcome.record && isMinisterialRank(state.dept.ranks[state.rank + 1] ?? '')) {
    outcome = tryPromote(state, reason, rng);
    if (outcome.record) lastRecord = outcome.record;
  }
  return { record: lastRecord, deferred: outcome.deferred };
}
