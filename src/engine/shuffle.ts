/**
 * @file 选项展示顺序轮换 — 消除「最优解总在 A 位」的位置记忆。
 *
 * 玩家反馈:选项与分数的排布固定,A 经常是最优解,看位置就能答题。
 * 这里在事件进入玩家视野前,对选项做一次确定性轮换:
 *  - 种子 = sessionId + step → 同一局内每步排列都不同,跨局也不同;
 *  - FNV-1a 哈希 + mulberry32:Fisher-Yates 全随机排列(4! 均匀覆盖);
 *  - 不消耗引擎 RNG 流:晋升骰子/效果放大的随机序列与改动前逐比特一致,
 *    且 argmax 类策略(好好玩家/腐败玩家)的选择结果与顺序无关,
 *    平衡口径不被破坏。
 */

import type { Choice } from './types.ts';

/** FNV-1a 32 位哈希。 */
function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32:32 位种子 → [0,1) 确定性伪随机。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 就地 Fisher-Yates(确定性)。
 * @param arr 待打乱数组
 * @param seedStr 种子字符串(如 "s_xxx:5")
 */
export function detShuffle<T>(arr: T[], seedStr: string): T[] {
  const rand = mulberry32(fnv1a(seedStr));
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 轮换事件选项的展示顺序(选项对象与效果绑定,只动顺序)。
 * @param choices 原始选项(按 LLM 输出顺序)
 * @param sessionId 对局会话 id
 * @param step 当前步数(1 起)
 */
export function shuffleChoicesForDisplay(choices: Choice[], sessionId: string, step: number): Choice[] {
  return detShuffle([...choices], `${sessionId}:${step}`);
}
