import { describe, expect, it } from 'vitest';
import {
  gainPromotionPoints,
  promotionCost,
  promotionProgress,
  isReviewStep,
  tryPromote,
  PROMOTION_COSTS,
  MINISTERIAL_COSTS,
  REVIEW_INTERVAL,
} from '../../src/engine/promotion.ts';
import { createGame } from '../../src/engine/gameEngine.ts';
import { SeededRandom } from '../../src/engine/rng.ts';
import type { RNG } from '../../src/engine/rng.ts';
import { getDeptById } from '../../src/engine/departments.ts';
import {
  tryPromoteChain,
  isMinisterialRank,
  highRankIncomeFactor,
  MINISTERIAL_NOMINATION_CHANCE,
} from '../../src/engine/promotion.ts';
import type { ChoiceEffect, GameState } from '../../src/engine/types.ts';

function zeroEffect(e: Partial<ChoiceEffect> = {}): ChoiceEffect {
  return { politics: 0, execute: 0, network: 0, integrity: 0, promotion: 0, ...e };
}

/** 取一个可变游戏状态副本。 */
function freshState(overrides: Partial<GameState> = {}): GameState {
  const base = createGame('jiwei', 'normal', new SeededRandom(1));
  return { ...base, ...overrides } as GameState;
}

/** 脚本随机源:按序吐出预置值,精确控制部级提名骰子。 */
class ScriptedRng implements RNG {
  draws = 0;
  private readonly values: number[];
  constructor(values: number[]) {
    this.values = values;
  }
  next(): number {
    return this.values[Math.min(this.draws++, this.values.length - 1)];
  }
  int(min: number, _max: number): number {
    return min;
  }
  pick<T>(arr: readonly T[]): T {
    return arr[0];
  }
  shuffle<T>(arr: readonly T[]): T[] {
    return [...arr];
  }
}

/** 站在部级门槛上的状态:委办 easy,正厅级(秩6),下一级副部级。 */
function stateAtMinisterialGate(): GameState {
  const s = freshState({ difficulty: 'easy', attrs: { politics: 50, execute: 50, network: 50, integrity: 60 } });
  s.dept = getDeptById('weiban');
  s.rank = 6;
  s.promotionPoints = 50;
  return s;
}

describe('晋升绩效点(用户反馈:选了半天级别不变)', () => {
  it('好表现(净正+廉洁)得分高于坏表现(净负)', () => {
    const good = gainPromotionPoints(zeroEffect({ politics: 4, execute: 3, integrity: 5 }), 'daily', 'normal');
    const bad = gainPromotionPoints(zeroEffect({ politics: -4, integrity: -5 }), 'crisis', 'normal');
    expect(good).toBeGreaterThan(bad);
    expect(good).toBeGreaterThanOrEqual(3);
    expect(bad).toBeLessThanOrEqual(1);
  });

  it('机遇类事件加分;hard 难度打折、easy 加成', () => {
    const eff = zeroEffect({ politics: 3, execute: 2 });
    const base = gainPromotionPoints(eff, 'daily', 'normal');
    expect(gainPromotionPoints(eff, 'opportunity', 'normal')).toBeGreaterThan(base);
    expect(gainPromotionPoints(eff, 'daily', 'easy')).toBeGreaterThan(base);
    expect(gainPromotionPoints(eff, 'daily', 'hard')).toBeLessThan(base);
  });

  it('得分非负且粒度为 0.5', () => {
    const p = gainPromotionPoints(zeroEffect({ integrity: -10, politics: -10 }), 'crisis', 'hard');
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p * 2).toBe(Math.round(p * 2));
  });
});

describe('晋升成本与进度', () => {
  it('成本至正处级严格递增,处级以上走平(部级另由提名制把守)', () => {
    // E5 设计:点数成本曲线在处级封顶为 48(副厅、正厅同级成本),
    // 副部级/正部级改由 MINISTERIAL_NOMINATION_CHANCE 概率提名把守,
    // 保证金 MINISTERIAL_COSTS 反而更低——门槛是概率,不是攒点。
    for (let i = 1; i <= 4; i++) {
      expect(PROMOTION_COSTS[i]).toBeGreaterThan(PROMOTION_COSTS[i - 1]);
    }
    for (let i = 5; i < PROMOTION_COSTS.length; i++) {
      expect(PROMOTION_COSTS[i]).toBe(PROMOTION_COSTS[i - 1]);
    }
    expect(MINISTERIAL_COSTS[0]).toBeLessThan(PROMOTION_COSTS[PROMOTION_COSTS.length - 1]);
    expect(MINISTERIAL_COSTS[1]).toBeGreaterThan(MINISTERIAL_COSTS[0]);
  });

  it('晋升星级高的部门成本更低(组织部5星 vs 政协1星)', () => {
    const zuzhi = freshState();
    zuzhi.dept = { ...zuzhi.dept, ratings: { ...zuzhi.dept.ratings, promotion: 5 } };
    const zhengxie = freshState();
    zhengxie.dept = { ...zhengxie.dept, ratings: { ...zhengxie.dept.ratings, promotion: 1 } };
    expect(promotionCost(zuzhi)).toBeLessThan(promotionCost(zhengxie));
  });

  it('easy 成本低于 normal 低于 hard', () => {
    const easy = freshState({ difficulty: 'easy' });
    const normal = freshState({ difficulty: 'normal' });
    const hard = freshState({ difficulty: 'hard' });
    expect(promotionCost(easy)).toBeLessThan(promotionCost(normal));
    expect(promotionCost(normal)).toBeLessThan(promotionCost(hard));
  });

  it('hard 系数 1.2:五星部门前四级累计成本 97,落在最优预算 101 内(平衡回归锚点)', () => {
    // 委办(晋升5星,星级系数 0.88)hard 各级成本 = round(基数×1.2×0.88)。
    // 1.3 时代累计 106 > 预算 101,完美发挥也拿不到第 4 次晋升 → 调 1.2。
    // 注意:预算≈101 是收入侧(gainPromotionPoints/amplify 抽奖池/事件净和)的
    // 涌现属性,非代码常量——若改动收入公式或事件库,须重跑
    // `npx tsx scripts/promotion-ceiling.mts 200` 复核预算,再回头调整本锚点。
    const weibanHard = { ...createGame('weiban', 'hard', new SeededRandom(1)) } as GameState;
    const costs: number[] = [];
    for (let r = 0; r < 4; r++) {
      costs.push(promotionCost({ ...weibanHard, rank: r }));
    }
    expect(costs).toEqual([13, 19, 27, 38]);
    expect(costs.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(101);
  });

  it('hard 系数 1.2:四星部门(系数0.94)前四级累计 104 仍超预算,星级分层保留', () => {
    const fagaHard = { ...createGame('fagaB', 'hard', new SeededRandom(1)) } as GameState;
    let cum = 0;
    for (let r = 0; r < 4; r++) cum += promotionCost({ ...fagaHard, rank: r });
    expect(cum).toBe(104);
    expect(cum).toBeGreaterThan(101);
  });

  it('进度随点数增长,到顶为 1', () => {
    let s = freshState();
    const cost = promotionCost(s);
    s = { ...s, promotionPoints: cost / 2 };
    expect(promotionProgress(s)).toBeCloseTo(0.5, 5);
    // 登顶。
    s = { ...s, rank: s.dept.ranks.length - 1 };
    expect(promotionProgress(s)).toBe(1);
  });
});

describe('年度考核与晋升触发', () => {
  it(`每 ${REVIEW_INTERVAL} 步一次考核`, () => {
    expect(isReviewStep(0)).toBe(false);
    expect(isReviewStep(REVIEW_INTERVAL)).toBe(true);
    expect(isReviewStep(REVIEW_INTERVAL * 2)).toBe(true);
    expect(isReviewStep(REVIEW_INTERVAL + 1)).toBe(false);
  });

  it('点数不足 → 不晋升', () => {
    const s = freshState();
    s.promotionPoints = promotionCost(s) - 0.5;
    const out = tryPromote(s, 'year-review');
    expect(out.record).toBeNull();
    expect(out.deferred).toBe('points');
    expect(s.rank).toBe(0);
  });

  it('点数充足且廉洁达标 → 晋升并扣点', () => {
    const s = freshState({ attrs: { politics: 50, execute: 50, network: 50, integrity: 60 } });
    const cost = promotionCost(s);
    s.promotionPoints = cost + 3;
    const out = tryPromote(s, 'year-review');
    expect(out.deferred).toBeUndefined();
    expect(out.record).not.toBeNull();
    expect(out.record?.fromRank).toBe(s.dept.ranks[0]);
    expect(s.rank).toBe(1);
    expect(s.promotionPoints).toBeCloseTo(3, 5);
    expect(s.promotions).toHaveLength(1);
  });

  it('廉洁度低于门槛 → 暂缓提拔且点数保留', () => {
    const s = freshState({ attrs: { politics: 50, execute: 50, network: 50, integrity: 10 } });
    s.promotionPoints = promotionCost(s) + 10;
    const before = s.promotionPoints;
    const out = tryPromote(s, 'year-review');
    expect(out.record).toBeNull();
    expect(out.deferred).toBe('integrity');
    expect(s.rank).toBe(0);
    expect(s.promotionPoints).toBe(before);
  });

  it('已到顶级 → 不再晋升', () => {
    const s = freshState();
    s.rank = s.dept.ranks.length - 1;
    s.promotionPoints = 999;
    const out = tryPromote(s, 'merit');
    expect(out.record).toBeNull();
    expect(out.deferred).toBe('top');
  });
});

describe('部级提名制(E5:副部级/正部级)', () => {
  it('部级目标成本取自提名保证金(副部12/正部18基数),低于处级平台48', () => {
    const weiban = stateAtMinisterialGate();
    // 副部级:round(12 × 0.8 × 0.88) = 8。
    expect(promotionCost(weiban)).toBe(8);
    // 委办 L8 到副部级即顶;组织部 L9:正部级 round(18 × 0.8 × 0.88) = 13。
    const top = { ...weiban, rank: 7 } as GameState;
    expect(promotionCost(top)).toBe(Infinity);
    const zuzhiEasy = { ...weiban, dept: getDeptById('zuzhiB'), rank: 7 } as GameState;
    expect(promotionCost(zuzhiEasy)).toBe(13);
    // normal 系数 1.0:组织部正部保证金 round(18 × 1.0 × 0.88) = 16。
    const zuzhi = { ...weiban, dept: getDeptById('zuzhiB'), difficulty: 'normal', rank: 7 } as GameState;
    expect(promotionCost(zuzhi)).toBe(16);
  });

  it('提名骰子不过 → 点数全保留、职级不动、deferred=nomination', () => {
    const s = stateAtMinisterialGate();
    const rng = new ScriptedRng([0.99]); // ≥ easy 通过率 0.5 → 落空
    const out = tryPromote(s, 'year-review', rng);
    expect(out.record).toBeNull();
    expect(out.deferred).toBe('nomination');
    expect(s.rank).toBe(6);
    expect(s.promotionPoints).toBe(50);
    expect(rng.draws).toBe(1);
  });

  it('提名通过 → 晋升副部级并只扣保证金', () => {
    const s = stateAtMinisterialGate();
    const out = tryPromote(s, 'year-review', new ScriptedRng([0.1]));
    expect(out.deferred).toBeUndefined();
    expect(out.record?.toRank).toBe('副部级');
    expect(s.rank).toBe(7);
    expect(s.promotionPoints).toBe(50 - 8);
    expect(s.promotionPointsSpent).toBe(8);
  });

  it('今年落空来年再试 → 第二次通过(点数保留的价值)', () => {
    const s = stateAtMinisterialGate();
    const rng = new ScriptedRng([0.99, 0.2]);
    expect(tryPromote(s, 'year-review', rng).deferred).toBe('nomination');
    const out = tryPromote(s, 'year-review', rng);
    expect(out.record?.toRank).toBe('副部级');
    expect(s.rank).toBe(7);
  });

  it('组织部连环提名:两骰皆过 → 副部+正部一气呵成', () => {
    const s = stateAtMinisterialGate();
    s.dept = getDeptById('zuzhiB'); // L9:…正厅、副部、正部
    const out = tryPromoteChain(s, 'year-review', new ScriptedRng([0.1, 0.1]));
    expect(out.deferred).toBeUndefined();
    expect(out.record?.toRank).toBe('正部级');
    expect(s.rank).toBe(8);
    expect(s.promotionPoints).toBe(50 - 8 - 13);
  });

  it('连环中断:正部落空 → 副部到手、提示提名未过', () => {
    const s = stateAtMinisterialGate();
    s.dept = getDeptById('zuzhiB');
    const out = tryPromoteChain(s, 'year-review', new ScriptedRng([0.1, 0.99]));
    expect(out.record?.toRank).toBe('副部级');
    expect(out.deferred).toBe('nomination');
    expect(s.rank).toBe(7);
    expect(s.promotionPoints).toBe(50 - 8);
  });

  it('非部级晋升不掷提名骰(rng 零消耗,保证正常局随机流不变)', () => {
    const s = freshState({ attrs: { politics: 50, execute: 50, network: 50, integrity: 60 } });
    s.promotionPoints = 50;
    const rng = new ScriptedRng([]);
    const out = tryPromoteChain(s, 'year-review', rng);
    expect(out.record?.toRank).toBe('副科级');
    expect(s.rank).toBe(1);
    expect(rng.draws).toBe(0);
  });

  it('hard 部级提名率 0.3 < normal 0.45 < easy 0.5(难度越高运气越重要)', () => {
    expect(MINISTERIAL_NOMINATION_CHANCE.hard).toBeLessThan(MINISTERIAL_NOMINATION_CHANCE.normal);
    expect(MINISTERIAL_NOMINATION_CHANCE.normal).toBeLessThan(MINISTERIAL_NOMINATION_CHANCE.easy);
  });
});

describe('高层政绩加成(副厅级起)', () => {
  it('highRankIncomeFactor:处级及以下 1.0,副厅 1.15 起逐级 +0.15', () => {
    expect(highRankIncomeFactor(0)).toBe(1);
    expect(highRankIncomeFactor(4)).toBe(1);
    expect(highRankIncomeFactor(5)).toBeCloseTo(1.15, 5);
    expect(highRankIncomeFactor(6)).toBeCloseTo(1.3, 5);
    expect(highRankIncomeFactor(7)).toBeCloseTo(1.45, 5);
  });

  it('同一表现在副厅级得分高于正处级', () => {
    const eff = zeroEffect({ politics: 4, execute: 3, network: 1, integrity: 3 });
    expect(gainPromotionPoints(eff, 'daily', 'easy', 5)).toBeGreaterThan(
      gainPromotionPoints(eff, 'daily', 'easy', 4),
    );
  });

  it('部级职级名判定', () => {
    expect(isMinisterialRank('副部级')).toBe(true);
    expect(isMinisterialRank('正部级')).toBe(true);
    expect(isMinisterialRank('正厅级')).toBe(false);
    expect(isMinisterialRank('副厅级')).toBe(false);
  });
});
