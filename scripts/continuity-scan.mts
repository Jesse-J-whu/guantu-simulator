/**
 * E6 前置验证:真实 GLM 下「六项玩家反馈」中的 #3/#4/#5/#6 证据采集。
 *
 * #3 选项位置偏差:记录每步各选项效果向量,事后算 argmax(净收益) 落在 A/B/C/D 的分布;
 * #4 选项模板单调:记录选项原文,事后按「请示/讨论/搁置」等原型正则分类;
 * #5 最优解结构:最优选项是否「均衡增长」、其余是否「专精+代价」(每项都合理);
 * #6 同一案陪伴整个生涯:记录每步标题/描述/衔接/NPC/threads,事后找跨步锚点
 *    (如「阳光村」)的最长连续出现年数与覆盖率。
 *
 * 用法:set -a; source .env; set +a; npx tsx scripts/continuity-scan.mts   # GAMES/CONCURRENCY 可环境变量覆盖
 * 输出:test-results/continuity-scan.json
 */

import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createGame, generateBackground, nextEvent, applyChoice } from '../src/engine/gameEngine.ts';
import { DEPARTMENTS } from '../src/engine/departments.ts';
import type { LLMClient, LLMOptions } from '../src/engine/types.ts';
import { SeededRandom } from '../src/engine/rng.ts';

const ROOT = resolve(import.meta.dirname, '..');
const GAMES = parseInt(process.env.GAMES || '6', 10);
const CONCURRENCY = parseInt(process.env.CONCURRENCY || '3', 10);
const MAX_STEPS = 24;
const PORT = parseInt(process.env.SCAN_PORT || '3397', 10);
const BASE = `http://127.0.0.1:${PORT}`;

if (!process.env.GLM_API_KEY) {
  console.error('缺少 GLM_API_KEY 环境变量');
  process.exit(1);
}

const DB_PATH = resolve(ROOT, 'data', 'continuity.db');
for (const s of ['', '-shm', '-wal']) {
  try { rmSync(DB_PATH + s); } catch { /* 不存在则忽略 */ }
}
console.log(`[scan] 启动生产路径服务:PORT=${PORT} LLM=real(GLM)`);
const serverProc = spawn('node', ['server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), WORKERS: '1', LLM_MODE: 'real', DB_PATH },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
serverProc.stdout.on('data', (d) => { serverLog += d; });
serverProc.stderr.on('data', (d) => { serverLog += d; });

async function waitServer(tries = 60): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok && (await r.json()).mode === 'real') return true;
    } catch { /* 未就绪 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

class ProxyHttpLLM implements LLMClient {
  async generate(prompt: string, opts: LLMOptions = {}): Promise<string> {
    const resp = await fetch(`${BASE}/api/llm-proxy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        max_tokens: opts.maxTokens ?? 1600,
        temperature: opts.temperature ?? 0.85,
        top_p: opts.topP ?? 0.9,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}) as { error?: string });
      throw new Error(err.error || `Proxy error ${resp.status}`);
    }
    const data = (await resp.json()) as { content?: string };
    return data.content || '';
  }
}

class RetryLLM implements LLMClient {
  retries = 0;
  constructor(private readonly inner: LLMClient) {}
  async generate(prompt: string, opts: LLMOptions = {}): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.inner.generate(prompt, opts);
      } catch (e) {
        const msg = String((e as Error).message || e);
        const retriable = /429|5\d\d|408|fetch failed|ECONNRESET|timeout|terminated|abort/i.test(msg);
        if (!retriable || attempt >= 4) throw e;
        this.retries++;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
      }
    }
  }
}

interface StepRecord {
  step: number;
  year: number;
  title: string;
  desc: string;
  continuity: string;
  choices: Array<{ text: string; hint?: string; effect: Record<string, number> }>;
  npcs: string[];
  /** 该步生成前已登记的未决线索(state.threads 为 string[],无出生步)。 */
  threads: string[];
  chosenIdx: number;
  latencyMs: number;
  /** 引擎修复审计(rank-fix/dedup-retry/effect-rebalance/parse-fallback)。 */
  repairs: string[];
}

interface GameRecord {
  gameId: number;
  deptId: string;
  deptName: string;
  difficulty: string;
  steps: StepRecord[];
  finalRank: string;
  llmRetries: number;
}

function cleanScore(e: Record<string, number>): number {
  return e.politics + e.execute + e.network + e.integrity * 1.5;
}

async function runGame(gameId: number): Promise<GameRecord> {
  const dept = DEPARTMENTS[gameId % DEPARTMENTS.length];
  const difficulty = gameId % 2 === 0 ? 'easy' : 'normal';
  const rng = new SeededRandom(20260824 * 1000 + gameId);
  const llm = new RetryLLM(new ProxyHttpLLM());

  let state = createGame(dept.id, difficulty, rng);
  const rec: GameRecord = {
    gameId, deptId: dept.id, deptName: dept.name, difficulty,
    steps: [], finalRank: '', llmRetries: 0,
  };

  try {
    state = await generateBackground(state, llm);
  } catch (e) {
    console.log(`[game ${gameId}] 背景失败(兜底): ${String((e as Error).message).slice(0, 80)}`);
  }

  for (let step = 0; step < MAX_STEPS; step++) {
    const threadsBefore = [...state.threads];
    const t0 = Date.now();
    try {
      const next = await nextEvent(state, llm, null, rng);
      const event = next.currentEvent!;
      const ev: StepRecord = {
        step: state.step + 1,
        year: state.year,
        title: event.title,
        desc: event.desc,
        continuity: event.continuity || '',
        choices: event.choices.map((c) => ({ text: c.text, hint: c.hint, effect: { ...c.effect } })),
        npcs: event.npcs,
        threads: threadsBefore,
        chosenIdx: -1,
        latencyMs: Date.now() - t0,
        repairs: event.repairs.map((r) => r.kind),
      };
      // good 策略:净收益(含廉洁×1.5)最高
      let best = 0, bestScore = -Infinity;
      ev.choices.forEach((c, i) => {
        const s = cleanScore(c.effect);
        if (s > bestScore) { bestScore = s; best = i; }
      });
      ev.chosenIdx = best;
      state = next;
      state = applyChoice(state, best).state;
      rec.steps.push(ev);
    } catch (e) {
      console.log(`[game ${gameId} step ${step + 1}] 失败: ${String((e as Error).message).slice(0, 120)}`);
      break;
    }
  }

  rec.finalRank = state.dept.ranks[Math.min(state.rank, state.dept.ranks.length - 1)];
  rec.llmRetries = llm.retries;
  console.log(`[game ${gameId}] ${dept.name}/${difficulty} → steps=${rec.steps.length} rank=${rec.finalRank} retries=${llm.retries}`);
  return rec;
}

if (!(await waitServer())) {
  console.error('服务未能以 real 模式就绪。服务日志:\n' + serverLog.slice(-1500));
  serverProc.kill('SIGKILL');
  process.exit(1);
}
console.log('[scan] 服务就绪,开始模拟\n');

const t0 = Date.now();
const queue = Array.from({ length: GAMES }, (_, i) => i);
const records: GameRecord[] = [];
let inFlight = 0;
await new Promise<void>((done) => {
  const launch = () => {
    while (inFlight < CONCURRENCY && queue.length) {
      const id = queue.shift()!;
      inFlight++;
      runGame(id)
        .then((r) => records.push(r))
        .catch((e) => console.log(`[game ${id}] 崩溃: ${String((e as Error).message).slice(0, 120)}`))
        .finally(() => { inFlight--; if (!queue.length && !inFlight) done(); launch(); });
    }
  };
  launch();
});

serverProc.kill('SIGKILL');
// 输出目录可用 SCAN_OUT 覆盖;默认 data/scan/(test-results/ 会被 Playwright 清空)。
const outDir = resolve(ROOT, process.env.SCAN_OUT_DIR || 'data', process.env.SCAN_OUT_DIR ? '' : 'scan');
mkdirSync(outDir, { recursive: true });
const outPath = resolve(outDir, `continuity-scan${process.env.SCAN_TAG ? '-' + process.env.SCAN_TAG : ''}.json`);
writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), games: records }, null, 2));
console.log(`\n[scan] 完成:${records.length}/${GAMES} 局,用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
console.log(`[scan] 输出:${outPath}`);
process.exit(0);
