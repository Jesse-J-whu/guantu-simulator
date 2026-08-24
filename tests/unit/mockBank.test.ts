/**
 * mock 场景库设计契约(E6 角色制)——把「玩家反馈 #3/#4/#5」的修复固化成断言:
 *  - 均衡选项是唯一净收益最优,且领先 ≥3(位置由引擎轮换,角色与位置解耦);
 *  - 风险选项是唯一腐败最优(腐败玩法通道);
 *  - 四个选项净收益全正(每个选项都「合理」);
 *  - 专精选项有一维 ≥7(显著高于均衡)且有一维 ≤0(有代价);
 *  - 数值全取 0 或 |v|≥3(不触发引擎随机放大,确定性供给);
 *  - 均衡/风险通道增益与 v5 实测口径偏差 <6%(晋升锚点不动)。
 */

import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// server/ 为 CommonJS(压测服务端),与 promotion-ceiling.mts 同一引入方式。
const { SCENE_BANK } = require('../../server/mockLLM.js') as {
  SCENE_BANK: Array<{
    tag: string;
    choices: Array<{ text: string; hint: string; effect: number[] }>;
  }>;
};

const clean = (v: number[]) => v[0] + v[1] + v[2] + 1.5 * v[3];
const corrupt = (v: number[]) => v[0] + v[1] + v[2] - 1.5 * v[3];
const net = (v: number[]) => v.reduce((a, b) => a + b, 0);

// v5(槽位制+随机放大)在 200 种子放大口径下的实测通道均值,见
// docs/experiments/exp-gameplay-polish.md §数值校准。
const V5_GOOD = { easy: 6.323, normal: 5.33, hard: 4.216 };
const V5_BAD = { easy: 3.257, normal: 2.768, hard: 2.168 };

function gain(v: number[], tag: string, diff: 'easy' | 'normal' | 'hard'): number {
  let p = Math.max(0, Math.min(5, 2 + net(v) / 8));
  if (v[3] > 0) p += 1;
  if (tag === 'opportunity') p += 1;
  p *= diff === 'easy' ? 1.2 : diff === 'hard' ? 0.8 : 1.0;
  return Math.max(0, Math.round(p * 2)) / 2;
}

describe('mock 场景库角色制契约(E6)', () => {
  it('30 个场景,每个 4 选项,文案/提示非空且互不相同', () => {
    expect(SCENE_BANK).toHaveLength(30);
    const allTexts = new Set<string>();
    for (const sc of SCENE_BANK) {
      expect(sc.choices).toHaveLength(4);
      for (const c of sc.choices) {
        expect(c.text.length).toBeGreaterThanOrEqual(6);
        expect(c.hint.length).toBeGreaterThanOrEqual(4);
        expect(allTexts.has(c.text)).toBe(false);
        allTexts.add(c.text);
      }
    }
  });

  it('均衡(槽0)是唯一净收益最优且领先 ≥3;风险(槽3)是唯一腐败最优', () => {
    for (let i = 0; i < SCENE_BANK.length; i++) {
      const effs = SCENE_BANK[i].choices.map((c) => c.effect);
      const cleans = effs.map(clean);
      const bestIdx = cleans.indexOf(Math.max(...cleans));
      expect(bestIdx, `scene${i}: 最优应在槽0`).toBe(0);
      const second = Math.max(...cleans.slice(1));
      expect(cleans[0] - second, `scene${i}: 领先须≥3`).toBeGreaterThanOrEqual(3);
      effs.forEach((v, j) => {
        if (j !== 3) {
          expect(corrupt(v) < corrupt(effs[3]), `scene${i}: 槽${j} 不得压过腐败最优`).toBe(true);
        }
      });
    }
  });

  it('每个选项都合理:净收益全正;专精选项有一维 ≥7 且一维 ≤0;风险廉洁 ≤ -5', () => {
    for (let i = 0; i < SCENE_BANK.length; i++) {
      const effs = SCENE_BANK[i].choices.map((c) => c.effect);
      for (const v of effs) expect(net(v), `scene${i}: 净收益须为正`).toBeGreaterThan(0);
      for (const v of effs.slice(1, 3)) {
        expect(Math.max(...v), `scene${i}: 专精维须≥7`).toBeGreaterThanOrEqual(7);
        expect(Math.min(...v), `scene${i}: 专精须有受损维`).toBeLessThanOrEqual(0);
      }
      expect(effs[3][3], `scene${i}: 风险廉洁须大损`).toBeLessThanOrEqual(-5);
    }
  });

  it('数值确定性:全为整数,|v|≤10,且不触发放大(非零即 |v|≥3)', () => {
    for (let i = 0; i < SCENE_BANK.length; i++) {
      SCENE_BANK[i].choices.forEach((c, j) => {
        for (const v of c.effect) {
          expect(Number.isInteger(v), `scene${i}.${j}`).toBe(true);
          expect(Math.abs(v), `scene${i}.${j}: 越界`).toBeLessThanOrEqual(10);
          if (v !== 0) expect(Math.abs(v), `scene${i}.${j}: 触发放大`).toBeGreaterThanOrEqual(3);
        }
      });
    }
  });

  it('通道增益与 v5 实测偏差 <6%(晋升锚点保持)', () => {
    for (const d of ['easy', 'normal', 'hard'] as const) {
      let good = 0, bad = 0;
      for (const sc of SCENE_BANK) {
        good += gain(sc.choices[0].effect, sc.tag, d);
        bad += gain(sc.choices[3].effect, sc.tag, d);
      }
      good /= SCENE_BANK.length;
      bad /= SCENE_BANK.length;
      expect(Math.abs(good - V5_GOOD[d]) / V5_GOOD[d], `${d} good 通道`).toBeLessThan(0.06);
      expect(Math.abs(bad - V5_BAD[d]) / V5_BAD[d], `${d} bad 通道`).toBeLessThan(0.06);
    }
  });
});
