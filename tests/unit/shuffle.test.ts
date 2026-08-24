/** 展示顺序轮换(消除「最优解固定在 A 位」的位置记忆)。 */

import { describe, expect, it } from 'vitest';
import { detShuffle, shuffleChoicesForDisplay } from '../../src/engine/shuffle.ts';
import type { Choice } from '../../src/engine/types.ts';

function mkChoices(): Choice[] {
  return [0, 1, 2, 3].map((i) => ({
    text: `选项${i}`,
    hint: '',
    effect: { politics: i, execute: 0, network: 0, integrity: 0, promotion: 0 },
  }));
}

describe('确定性轮换 detShuffle', () => {
  it('是排列:元素多重集不变', () => {
    const arr = mkChoices();
    const out = detShuffle([...arr], 's_test:1');
    expect(out).toHaveLength(4);
    expect(out.map((c) => c.text).sort()).toEqual(['选项0', '选项1', '选项2', '选项3']);
    // 效果与文本绑定关系不被拆散。
    for (const c of out) expect(c.effect.politics).toBe(Number(c.text.slice(2)));
  });

  it('同种子同结果(确定性,不依赖 Math.random)', () => {
    const a = detShuffle(mkChoices(), 's_abc:7');
    const b = detShuffle(mkChoices(), 's_abc:7');
    expect(a.map((c) => c.text)).toEqual(b.map((c) => c.text));
  });

  it('不同步数顺序基本不同', () => {
    const orders = new Set<string>();
    for (let step = 1; step <= 24; step++) {
      orders.add(shuffleChoicesForDisplay(mkChoices(), 's_abc', step).map((c) => c.text).join(','));
    }
    // 24 次均匀抽样(4!=24 种排列)的期望去重数 ≈ 15.3,下限 12 已排除
    // 「顺序基本不变」的退化情形(退化时去重数 ≤ 3)。
    expect(orders.size).toBeGreaterThanOrEqual(12);
  });

  it('分布近似均匀:最优选项落在每个位置的比例 ∈ [15%, 35%]', () => {
    // 模拟「最优选项原在第 0 位」的 200 个会话 × 24 步。
    const slotCount = [0, 0, 0, 0];
    const N = 200;
    for (let g = 0; g < N; g++) {
      const sid = `s_game${g}`;
      for (let step = 1; step <= 24; step++) {
        const out = shuffleChoicesForDisplay(mkChoices(), sid, step);
        slotCount[out.findIndex((c) => c.text === '选项0')]++;
      }
    }
    const total = N * 24;
    for (const n of slotCount) {
      const ratio = n / total;
      expect(ratio).toBeGreaterThan(0.15);
      expect(ratio).toBeLessThan(0.35);
    }
  });
});
