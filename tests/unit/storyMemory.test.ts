import { describe, expect, it } from 'vitest';
import {
  parseNPCField,
  mergeNPCs,
  buildSummary,
  addThread,
  buildContinuityContext,
  arcInfoAt,
  ARC_PLAN,
  THREAD_TTL_STEPS,
} from '../../src/engine/storyMemory.ts';
import { createGame } from '../../src/engine/gameEngine.ts';
import { SeededRandom } from '../../src/engine/rng.ts';
import type { GameEvent, GameState, TimelineEntry } from '../../src/engine/types.ts';

function mkEvent(npcs: string[] = [], title = '测试事件'): GameEvent {
  return {
    id: 'evt_test', tag: 'daily', tagLabel: '日常政务', title, desc: '描述',
    hint: '', continuity: '', npcs, choices: [], aiGenerated: true, repairs: [],
  };
}

function freshState(): GameState {
  return createGame('jiwei', 'normal', new SeededRandom(1));
}

describe('NPC 名册(故事连续性:人物复用而非每次换新人)', () => {
  it('解析 "姓名(职务)" 格式并推断关系', () => {
    const list = parseNPCField('王建国(县住建局局长)；李芳(办公室科员)\n张三(县纪委书记)');
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ name: '王建国', title: '县住建局局长' });
    expect(list[0].relation).toBeTruthy();
  });

  it('格式不符的行被忽略', () => {
    expect(parseNPCField('路人甲；王建国(局长)；X(长)')).toHaveLength(1);
  });

  it('同名 NPC 合并并累计出场次数', () => {
    const s = freshState();
    mergeNPCs(s, mkEvent(['王建国(副局长)']), 1);
    mergeNPCs(s, mkEvent(['王建国(副局长)']), 2);
    expect(s.npcs).toHaveLength(1);
    expect(s.npcs[0].appearances).toBe(2);
    expect(s.npcs[0].lastStep).toBe(2);
  });

  it('名册超过 12 人时淘汰最久未出场者', () => {
    const s = freshState();
    // NPC 姓名须为 2-4 个汉字(解析规则),用中文数字编号。
    const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五'];
    for (let i = 0; i < 15; i++) {
      mergeNPCs(s, mkEvent([`测${cn[i]}(科员)`]), i);
    }
    expect(s.npcs.length).toBeLessThanOrEqual(12);
    // 最后出场的人物必须在册。
    expect(s.npcs.some((n) => n.name === '测十五')).toBe(true);
    // 最早且未再出场的人物被淘汰。
    expect(s.npcs.some((n) => n.name === '测一')).toBe(false);
  });
});

describe('运行摘要与未决线索', () => {
  function tl(n: number): TimelineEntry[] {
    return Array.from({ length: n }, (_, i) => ({
      step: i + 1, year: 2015 + i, title: `事件${i + 1}`, tagLabel: '日常政务',
      choice: '稳妥处理', effects: { politics: 1, execute: 1, network: 0, integrity: 1, promotion: 0 },
      attrsAfter: { politics: 50, execute: 50, network: 50, integrity: 50 },
      rankAfter: 0, promoted: false,
    }));
  }

  it('空时间线 → 开局占位摘要', () => {
    expect(buildSummary(freshState())).toContain('刚踏上官途');
  });

  it('摘要包含最近 5 条且早期被压缩', () => {
    const s = freshState();
    s.timeline = tl(10);
    const summary = buildSummary(s);
    expect(summary).toContain('事件10');
    expect(summary).toContain('事件6');
    expect(summary).not.toContain('「事件1」');
    expect(summary).toContain('5次考验');
  });

  it('廉洁受损与晋升在摘要中有标注', () => {
    const s = freshState();
    s.timeline = tl(2);
    s.timeline[0].effects.integrity = -5;
    s.timeline[1].promoted = true;
    const summary = buildSummary(s);
    expect(summary).toContain('廉洁受损');
    expect(summary).toContain('获得晋升');
  });

  it('未决线索最多保留 4 条,并携带出生步', () => {
    const s = freshState();
    for (let i = 0; i < 7; i++) addThread(s, `线索${i}`);
    expect(s.threads).toHaveLength(4);
    expect(s.threads[0]).toMatchObject({ text: '线索3' });
    expect(s.threads[3]).toMatchObject({ text: '线索6' });
    expect(s.threads.every((t) => typeof t.bornStep === 'number')).toBe(true);
  });
});

describe('幕结构(同一事件线最多陪玩家 3 年)', () => {
  it('ARC_PLAN 每幕 1-3 步且覆盖 24 步', () => {
    expect(ARC_PLAN.length).toBeGreaterThan(0);
    for (const len of ARC_PLAN) expect(len).toBeGreaterThanOrEqual(1), expect(len).toBeLessThanOrEqual(3);
    expect(ARC_PLAN.reduce((a, b) => a + b, 0)).toBe(24);
  });

  it('arcInfoAt 幕边界与幕内步号正确', () => {
    // ARC_PLAN = [2,3,1,...]:步 1-2 是第 1 幕,步 3-5 是第 2 幕,步 6 是第 3 幕。
    expect(arcInfoAt(1)).toMatchObject({ arcIndex: 1, arcStep: 1, arcLen: 2 });
    expect(arcInfoAt(2)).toMatchObject({ arcIndex: 1, arcStep: 2, arcLen: 2 });
    expect(arcInfoAt(3)).toMatchObject({ arcIndex: 2, arcStep: 1, arcLen: 3 });
    expect(arcInfoAt(5)).toMatchObject({ arcIndex: 2, arcStep: 3, arcLen: 3 });
    expect(arcInfoAt(6)).toMatchObject({ arcIndex: 3, arcStep: 1, arcLen: 1 });
  });

  it('超过 24 步按计划循环延展', () => {
    const full = ARC_PLAN.reduce((a, b) => a + b, 0);
    expect(arcInfoAt(full + 1).arcStep).toBe(1);
    expect(arcInfoAt(full + 1).arcIndex).toBe(ARC_PLAN.length + 1);
  });

  it('换幕第一步:不注入上一事件全文,注入收束与新幕要求', () => {
    const s = freshState();
    // 构造 state.step 使下一步(step+1)恰为某幕第 1 年且非开局:
    // ARC_PLAN=[2,...] → 步 3 开第 2 幕,故 state.step=2。
    s.step = 2;
    s.summary = '2016年「事件2」中你依法办理';
    const last = mkEvent([], '阳光村旧案');
    last.desc = '阳光村拆迁款的旧事。';
    s.timeline = [{
      step: 2, year: 2016, title: '阳光村旧案', tagLabel: '日常政务', choice: '依法办理',
      effects: { politics: 1, execute: 0, network: 0, integrity: 2, promotion: 0 },
      attrsAfter: { ...s.attrs }, rankAfter: 0, promoted: false,
    }];
    const ctx = buildContinuityContext(s, last);
    expect(ctx).toContain('上一幕已收束');
    expect(ctx).toContain('严禁延续其中案件、地名或人物');
    expect(ctx).not.toContain('本事件必须自然承接它');
    expect(ctx).not.toContain(last.desc);
  });

  it('幕内第二步:注入上一事件全文并标注幕内进度', () => {
    const s = freshState();
    s.step = 1; // 下一步是第 2 步 = 第 1 幘第 2 年
    const last = mkEvent([], '棚改资金审批');
    last.desc = '棚改资金审批的详细描述。';
    s.timeline = [{
      step: 1, year: 2015, title: '棚改资金审批', tagLabel: '日常政务', choice: '逐项核对',
      effects: { politics: 1, execute: 0, network: 0, integrity: 2, promotion: 0 },
      attrsAfter: { ...s.attrs }, rankAfter: 0, promoted: false,
    }];
    const ctx = buildContinuityContext(s, last);
    expect(ctx).toContain('上一事件全文');
    expect(ctx).toContain('本幕第2/2年');
    expect(ctx).toContain('阶段性了结');
    expect(ctx).toContain(last.desc);
  });

  it('未决线索 TTL:过期不再注入,幕内剩余步数标注', () => {
    const s = freshState();
    s.step = 4; // 下一步 5 = 第 2 幕第 3 年(幕内),线索 bornStep=2 → 剩 1 步
    addThread(s, '「旧案」中收了信封');
    s.threads[0].bornStep = 2;
    let ctx = buildContinuityContext(s, null);
    expect(ctx).toContain('旧案');
    expect(ctx).toContain(`还剩${THREAD_TTL_STEPS - 2}步应收束`);
    // 再过两步:线索过期,不再注入。
    s.step = 7;
    ctx = buildContinuityContext(s, null);
    expect(ctx).not.toContain('旧案');
  });

  it('换幕第一步不注入未决线索(新幕干净开场)', () => {
    const s = freshState();
    s.step = 2; // 下一步 3 = 第 2 幕第 1 年
    addThread(s, '「旧案」中收了信封');
    const ctx = buildContinuityContext(s, null);
    expect(ctx).not.toContain('未决剧情线索');
  });
});

describe('连续性上下文注入(下一提示词)', () => {
  it('包含摘要、名册、上一事件与玩家选择', () => {
    const s = freshState();
    s.summary = '2015年「事件1」中你稳妥处理';
    mergeNPCs(s, mkEvent(['王建国(副局长)']), 1);
    const last = mkEvent([], '上一事件标题');
    last.desc = '上一事件的详细描述。';
    s.timeline = [{
      step: 1, year: 2015, title: '上一事件标题', tagLabel: '日常政务', choice: '依法办理',
      effects: { politics: 1, execute: 0, network: 0, integrity: 2, promotion: 0 },
      attrsAfter: { ...s.attrs }, rankAfter: 0, promoted: false,
    }];
    const ctx = buildContinuityContext(s, last);
    expect(ctx).toContain('剧情摘要');
    expect(ctx).toContain('王建国');
    expect(ctx).toContain('上一事件标题');
    expect(ctx).toContain('依法办理');
  });

  it('未决线索被列入上下文', () => {
    const s = freshState();
    addThread(s, '「验收风波」中收了信封，留下隐患');
    const ctx = buildContinuityContext(s, null);
    expect(ctx).toContain('未决剧情线索');
    expect(ctx).toContain('验收风波');
  });
});
