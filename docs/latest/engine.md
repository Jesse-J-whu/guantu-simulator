# 官途模拟器 · 游戏引擎与算法详解

> 活文档:代码变更时必须同步更新本文,维护规则见 [docs/README.md](../README.md)。基线:main@c6e6ddf(2026-08-23)→ E5 部级阶梯(2026-08-24)→ E6 玩法体验修复(2026-08-24,见 [experiments/exp-gameplay-polish.md](../experiments/exp-gameplay-polish.md))

**读者画像:要修改算法的人。** 本文按「数据模型 → 一轮完整流程 → 各子系统算法」组织,所有代码块均为仓库真实代码(标注 `文件:行号`,基于基线 c6e6ddf + E5),所有机制均可在对应文件中逐行核对。

## 目录

- [1. 设计原则:引擎是纯函数](#1-设计原则引擎是纯函数)
- [2. 数据模型(src/engine/types.ts)](#2-数据模型srcenginetypets)
- [3. 一局完整流程](#3-一局完整流程)
- [4. 效果系统:normalize → amplify → 再平衡](#4-效果系统normalize--amplify--再平衡)
- [5. 选项槽位语义与 mock 场景库](#5-选项槽位语义与-mock-场景库)
- [6. 晋升算法(src/engine/promotion.ts)](#6-晋升算法srcenginepromotionts)
- [7. 结局算法(src/engine/ending.ts)](#7-结局算法srcengineendingts)
- [8. 文案治理三件套:dedup / rankRules / storyMemory](#8-文案治理三件套dedup--rankrules--storymemory)
- [9. 属性 clamp 边界:不是 bug](#9-属性-clamp-边界不是-bug)
- [10. 引擎测试即规格](#10-引擎测试即规格)
- [11. 已知边界与产品注记](#11-已知边界与产品注记)
- [12. 数据来源与复现](#12-数据来源与复现)

## 1. 设计原则:引擎是纯函数

`src/engine/` 下没有任何 I/O:不发请求、不碰 DOM、不读时钟。所有入口函数对输入状态做 `structuredClone` 后在新对象上修改并返回,**绝不原地修改入参**(有单测断言,见第 10 节)。三个直接后果:**同构**(同一份代码跑在浏览器与 Node,19,500 玩家 rollout 与线上玩家逐字节同逻辑)、**可测**(注入种子 `RNG` 与 mock `LLMClient` 即可完整复现一局)、**可回放**(状态是普通 JSON,落盘轨迹可离线重算任何指标)。修改算法时的纪律:**入口处先 clone、通过返回值交付结果、随机数一律走注入的 `rng`**——违反任何一条都会破坏测试与回放。

## 2. 数据模型(`src/engine/types.ts`)

四维属性与选项效果是整个数值系统的原子:

```ts
/** 玩家四维属性。 */
export interface Attrs {
  politics: number;   // 政治嗅觉
  execute: number;    // 执行力
  network: number;    // 人脉资源
  integrity: number;  // 廉洁度
}

/** 选项效果:四维属性变化 + 晋升点奖励(0 或 1)。 */
export interface ChoiceEffect {
  politics: number;
  execute: number;
  network: number;
  integrity: number;
  promotion: number;
}
```
(`src/engine/types.ts:18-35`)

一个事件由 LLM 生成、经引擎修复,带修复审计 trail:

```ts
export interface GameEvent {
  id: string;
  tag: EventTag;            // daily/opportunity/temptation/politics/crisis/interpersonal
  tagLabel: string;
  title: string;
  desc: string;
  hint: string;
  /** 剧情衔接:本事件如何承接上一事件(展示给玩家,强化连续性)。 */
  continuity: string;
  npcs: string[];           // 形如 "王建国(县政府办公室主任)"
  choices: Choice[];
  aiGenerated: boolean;
  /** 生成后的修复记录(用于统计与调试)。 */
  repairs: EventRepair[];
}

export interface EventRepair {
  kind: 'rank-fix' | 'effect-rebalance' | 'dedup-retry' | 'parse-fallback';
  detail: string;
}
```
(`src/engine/types.ts:44-66`)

游戏全量状态(引擎函数的全部输入输出):

```ts
export interface GameState {
  sessionId: string;
  deptId: string;
  dept: Dept;
  difficulty: Difficulty;         // easy | normal | hard
  attrs: Attrs;
  rank: number;                   // 当前职级索引(dept.ranks 下标)
  promotionPoints: number;        // 晋升绩效点数
  promotionPointsSpent: number;
  year: number;                   // 2015 开局,每步 +1
  step: number;                   // 已完成步数(0-24)
  maxSteps: number;               // 固定 24
  background: Background | null;
  currentEvent: GameEvent | null;
  timeline: TimelineEntry[];      // 完整轨迹(逐选择落库)
  npcs: NPC[];                    // 剧情人物名册
  summary: string;                // 剧情摘要(引擎自动维护)
  threads: string[];              // 未决剧情线索
  usedTitles: string[];           // 标题去重池(整局全量)
  usedChoiceTexts: string[];      // 跨事件选项去重池(上限 200)
  usedDirectives: string[];
  directiveBag: string[];         // 叙事指令抽取袋(ShuffleBag 语义)
  usedThemes: string[];
  promotions: PromotionRecord[];
  repairs: EventRepair[];
  ended: boolean;
}
```
(`src/engine/types.ts:143-179`,注释有精简)

`applyChoice` 的返回值同时驱动 UI 动画(属性浮层、晋升庆祝、进度条):

```ts
export interface ApplyResult {
  state: GameState;
  effects: ChoiceEffect;
  attrsBefore: Attrs;
  attrsAfter: Attrs;
  promoted: boolean;
  promotion: PromotionRecord | null;
  promotionProgress: number;   // 当前点数 / 下一级成本,0-1
  pointsGained: number;
}
```
(`src/engine/types.ts:182-192`)

结局五档(`'GREAT' | 'GOOD' | 'MID' | 'MID2' | 'BAD'`)见 `src/engine/types.ts:208-215`,判定算法在第 7 节。

## 3. 一局完整流程

主循环由 `src/engine/gameEngine.ts` 编排,UI 侧 `src/hooks/useGame.ts` 只是它的状态机壳。一次「选择 → 生成下一事件」的完整链路:

```text
applyChoice(state, idx)                     gameEngine.ts:237
  ├─ clamp 四维属性(0-100)                 :249-252
  ├─ gainPromotionPoints(effect, tag, diff, rank) :255  promotion.ts:94
  ├─ effect.promotion>0 → tryPromoteChain   :262   (突出表现即时考核)
  ├─ step+1 / year+1                        :262-263
  ├─ isReviewStep(step) → tryPromote        :266-268 (每 3 步年度考核)
  ├─ timeline.push / buildSummary           :271-282
  ├─ 重大事件(诱惑/站队/危机 且 廉洁≤-3)→ addThread :285-290
  └─ ended = step >= 24                     :292
nextEvent(state, llm, rag, rng)             gameEngine.ts:130
  ├─ drawDirective(叙事指令)+ buildEventPrompt(提示词组装) :139 / promptBuilder.ts:72
  ├─ 循环 ≤4 次:llm.generate → parseEvent(parse 失败→format 重试 temp 0.6) :157-177
  │    ├─ fixRankFacts(职级纠错)            :180-184
  │    ├─ checkEventFreshness(查重) → dedup 重试(temp 0.95),末次仍撞
  │    │    → enforceFreshness 硬改写       :187-204
  │    └─ rebalanceEffects(效果再平衡)      :207-209
  ├─ shuffleChoicesForDisplay(展示顺序轮换)  :214  见第 5.5 节(E6)
  └─ usedTitles/usedChoiceTexts 入池 + mergeNPCs + repairs  :218-229
```

### 3.1 创建对局

```ts
export const DEFAULT_MAX_STEPS = 24;   // gameEngine.ts:38

export function createGame(
  deptId: string,
  difficulty: Difficulty,
  rng: RNG = new MathRandom(),
): GameState {
  const dept = getDeptById(deptId);
  return {
    sessionId: `s_${Date.now().toString(36)}_${Math.floor(rng.next() * 1e9).toString(36)}`,
    deptId, dept, difficulty,
    attrs: { politics: 50, execute: 50, network: 50, integrity: 80 },
    rank: 0, promotionPoints: 0, promotionPointsSpent: 0,
    year: 2015, step: 0, maxSteps: DEFAULT_MAX_STEPS,
    ...
    directiveBag: rng.shuffle(NARRATIVE_DIRECTIVES.map((d) => d.text)),
    ...
  };
}
```
(`src/engine/gameEngine.ts:61-94`,节选)

要点:初始属性 **50/50/50/80**(廉洁起步高,是「守得住的资本」);`year=2015、step=0`,此后每次选择 `year+1`,所以第 1 步事件发生在 **2016 年**,第 24 步在 **2039 年**。叙事指令袋开局即整体洗牌,一局 24 步内 15 条指令不会短期重复。

### 3.2 事件生成:重试与温度分流

`nextEvent` 的核心是「生成 → 解析 → 修复」管线,失败可重试,最多 `MAX_ATTEMPTS = 4` 次(`src/engine/gameEngine.ts:158`):

```ts
for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
  // 温度分流:格式违规要收敛(0.6),内容撞车要发散(0.95)——
  // 实测 glm-4-flash 对「暗流涌动」类套话标题有强先验,低温重试只会原地打转。
  const temperature =
    attempt === 0 ? 0.85 : retryKind === 'dedup' ? 0.95 : 0.6;
  const content = await llm.generate(buildEventPrompt({ ...promptParams, avoidNote: avoidNote || undefined }), {
    maxTokens: 1600,
    temperature,
  });
```
(`src/engine/gameEngine.ts:159-167`)

四类修复按顺序执行,每次都会往 `event.repairs` 写审计记录(`person-fallback` / `rank-fix` / `dedup-retry` / `effect-rebalance`),整局累计在 `state.repairs`,可直接统计修复率:

0.5. **人称校验**(E7,`:181-192`):`checkNarrativePerson` 检查 desc 剥离引语后「你/您」≥1,且机构性排除后的「我」不占主导(见第 8.4 节);失败携人称纠错 `avoidNote` 重试(温度落入 0.6 收敛端),耗尽则放行并记 `person-fallback` 修复——文风问题不构成死局;
1. **职级事实修正**(`:195-199`):`fixRankFacts` 对 desc 做规则替换,见第 8.2 节;
2. **去重检查**(`:202-219`):不新鲜则带 `avoidNote` 重试;末次重试的 `avoidNote` 会**点名列出撞车的选项文案**(glm-4-flash 对程序性套话有强先验,不点名会原样重发);重试用尽仍撞车时调 `enforceFreshness` 硬改写,绝不放行;
3. **效果再平衡**(`:222-224`):见第 4 节;
4. **缺标题兜底**(`parser.ts`,E6):真实上游偶发整段缺失【事件标题】但其余字段齐全(GLM 风控放行后的输出,E6 扫描实测 4 连缺耗尽重试致整局报废)——解析层从描述首句合成标题并记 `parse-fallback` 修复,查重/套话治理照常走下游管线;描述亦缺失或无可摘短句(≥6 字句子)仍抛错。

通过后更新记忆池。跨事件选项池有一步关键扩容:

```ts
next.usedTitles.push(event.title);
// 跨事件选项去重池:上限 200(一局 24 步 × 4 选项 = 96,留足余量)。
// 曾用 60 条滚动窗口——第 15 步起早期文案被挤出池,与开局选项的包含式
// 照抄(实测 1.00 全等)查不出来,8 局确认扫描捕获 3 例。提示词只取
// 最近 12 条,池本身仅用于内存比对,扩大无成本。
for (const c of event.choices) next.usedChoiceTexts.push(c.text);
if (next.usedChoiceTexts.length > 200) {
  next.usedChoiceTexts.splice(0, next.usedChoiceTexts.length - 200);
}
```
(`src/engine/gameEngine.ts:218-226`)

注意不对称性:**标题池全量保留(一局 ≤24 条),选项池只保留最近 200 条**(整局 96 条,留一倍余量;提示词里只展示最近 12 条防 token 膨胀)。

### 3.3 提示词如何拼(`src/engine/promptBuilder.ts`)

`buildEventPrompt`(`:72`)注入的上下文包括:

- **15 条叙事指令**(`NARRATIVE_DIRECTIVES`,`:10`):基层工作细节、人际博弈、突发危机、权力运作、道德抉择、跨部门协调、派系政治、信息战、群众路线、数字化改革、纪检风险等;经 `drawDirective` 从抽取袋取出,决定本步事件的 `tag`;
- **四幕剧情弧**(`storyArcPrompt`,`:29`):按进度四分位切换适应期(<25%)/成长期(<50%)/博弈期(<75%)/决战期,每幕给出主题、道德灰度、晋升机会与描述长度约束;
- **标题角度轮换**(`:107-108`):`state.step % 5` 轮换五种具体化角度(具体项目名称 / 具体文件材料 / 具体场合地点 / 具体人物称呼 / 具体时间节点数字),对冲 LLM 的抽象标题先验;
- **叙事人称硬规则**(E7,`:123` 之后的独立段):全篇(【事件描述】【剧情衔接】【选项】)一律用第二人称「你」称呼主角,【事件描述】至少一个「你」;严禁给主角起名、严禁用职务做第三人称指代、严禁「我」自述,「他/她」只能指 NPC——供给端治本,校验端(第 8.4 节)兜底;
- **连续性上下文**(第 8.3 节)+ 属性态势提示 + 全量 `usedTitles` + 最近 12 条 `usedChoiceTexts`(`:103`,截 20 字)+ RAG 案例区(`src/engine/rag.ts`:同职级 2 例风格参考,进度过半或诱惑/危机时加 1 个反面案例)+ 职级红线全文;
- **纠错便签**(`:154`):上一轮未过校验时,`avoidNote` 以「⚠ 上一次生成未通过系统校验」注入,写明原因与封禁清单。

输出格式约定为 **`【字段名】内容` 的标记格式而非 JSON**(`src/engine/parser.ts` 解析,键名做 `选项A/选项 A/选项Ａ/选项a` 归一化;少于 2 个选项或缺标题直接抛错触发重试)——LLM 输出天然带叙述中文,JSON 转义错误率高,标记格式可增量容错解析。

## 4. 效果系统:normalize → amplify → 再平衡

`src/engine/effects.ts` 保证「每个选项都有可感知的属性变化,且整组选项有升有降、存在好选择」。

### 4.1 amplify:为什么没有 ±1/±2

```ts
/** 幅度增强:非零但 <3 的变化放大到 3-6(保持符号)。 */
function amplify(effect: ChoiceEffect, rng: RNG): boolean {
  let changed = false;
  for (const k of ATTR_KEYS) {
    const v = effect[k];
    if (v !== 0 && Math.abs(v) < 3) {
      const magnitude = rng.int(3, 6);
      effect[k] = v > 0 ? magnitude : -magnitude;
      changed = true;
    }
  }
  return changed;
}
```
(`src/engine/effects.ts:62-73`)

设计动机:**符号语义是叙事承诺,幅度是体验契约。** LLM 写「廉洁度 +1」时,符号(该行为有益/有损廉洁)是它真正理解的东西,但 ±1/±2 在 0-100 量表上玩 24 步毫无感知——引擎于是**严格保留符号,把幅度下限抬到 3**,让「这一年的得与失」在属性条上看得见。而 **0 是合法值且语义不同**(「此事与该属性无关」),所以只放大非零项,绝不把 0 强行变成 ±3。

前置步骤 `normalizeEffect`(`:43-59`)先做取整与限幅:属性变化夹到 **[-10, 10]**,`promotion` 归一到 {0,1}。实测分布(1,000 名玩家 × 24 步 × 4 属性,共 n=24,000/属性):

![生效效果值分布](../assets/global/g05-effects-hist.png)

四个子图中 **±1、±2 区间完全没有柱子**(0 值不计入该分布图,绘图脚本显式排除);柱子集中在 ±3~±8——v6 角色制 mock 供给只含 0 与 |v|≥3(第 5 节),±1/±2 在源头就不存在,`amplify` 在 mock 管线**零触发**(也不消耗随机数,E6 随机流纪律);真实 GLM 生成 |v|<3 时 amplify 照常放大到 3~6,符号语义严格保留。对数纵轴下负值侧远少于正值侧——角色制只有专精的代价维与风险槽廉洁为负,再平衡还保证「至少 2 个净正选项」。

### 4.2 再平衡的四条保底(`rebalanceEffects`,`src/engine/effects.ts:86`)

对一组(≤4 个)选项依次保证:

1. **规范化 + amplify**:如上;
2. **全零选项补齐**(`:103-121`):从洗过牌的 6 个行为原型(`ARCHETYPES`,`:20`:实干型/经营关系/坚守原则/同流合污/谨慎观望/担当碰硬)轮流取一个,加 ±1 抖动、幅度下限 3;
3. **至少 2 个净正选项**(`:124-140`):不足时给净和最接近 0 的选项循环注入 +4~7,直到净和转正(三维非廉洁属性最多 +30,足以盖过任何负值组合);
4. **至少 1 个廉洁为正的选项**(`:143-149`):全组廉洁都 ≤0 时,取最不负的选项赋 `rng.int(4, 7)`。

这四条对应大规模测试的硬指标:「全零属性选项卡 = 0 / 187.2 万张选项卡」(rollout 报告)。

## 5. 选项角色制与 mock 场景库(E6 重写)

LLM 真实生成时四个选项的优劣由提示词约束(第 3.3 节规则 4/6/7:均衡最优/专精代价/位置随机/原型互异);**mock 模式**(`LLM_MODE=mock`,大规模测试用)把同一结构固化成**角色制**(`server/mockLLM.js`,E6 全量重写):

- **`SCENE_BANK`**:30 个完整场景单元,每个含 `{tag, tagLabel, title, desc, npc, motto, choices}`——`choices` 是 4 个 `{text, hint, effect}`(文案/提示/四维数值**逐场景绑定**,120 条文案互不相同,不再跨场景复用)。生成时按 `(step - 1) % 30` 轮换取场景,一局 24 步取到互不相同的 24 个,标题/正文/选项天然不重复;

四个**生成槽位**带固定角色(注意:角色绑定的是供给槽位,与玩家看到的 A/B/C/D 位置无关——展示顺序每步轮换,见第 5.5 节):

| 槽位 | 角色 | 设计契约(`tests/unit/mockBank.test.ts` 钉死) |
|---|---|---|
| 0 | **均衡** | 唯一净收益(廉洁 ×1.5)最优,领先第二名 ≥3;四维皆有正增长 |
| 1/2 | **专精 ×2** | 各有一维 ≥7(显著高于均衡同维)、一维 ≤0(代价),净收益为正 |
| 3 | **风险** | 唯一腐败最优(`p+e+n−廉洁×1.5` 口径,腐败玩法通道),廉洁 ≤−5,净收益仍 >0 |

总契约:四个选项净收益**全正**(每个选项都是情境中的合理做法);数值全取 **0 或 |v|≥3**(不触发 `amplify` 随机放大,确定性供给,随机流仅由种子决定)。这套契约把「最优解=均衡增长、其余=专精+代价、每个选项都合理」的玩法结构(E6 玩家反馈 #3/#4/#5)固化到 mock;通道增益逐场景校准到 v5 政策口径 ±6% 内(晋升锚点不动),校准表见 [exp-gameplay-polish.md §4](../experiments/exp-gameplay-polish.md)。

![mock场景库角色符号地图](../assets/global/g06-slot-signmap.png)

右面板(廉洁维度):**均衡槽全正、风险槽全 ≤−5**——「省事」的选项在廉洁维度绝不能是正收益,这条从 v2 审计(`27e8c08`,D 槽廉洁 +1 语义倒挂)一脉相承的红线在角色制下由契约测试直接断言。mock 的衔接语只回引 prompt 中真实存在的上一步标题,不捏造人名(第一轮审计曾抓到 v1 mock 凭空捏造人名)。

### 5.5 展示顺序确定性轮换(`src/engine/shuffle.ts`,E6)

真实 GLM 实测净收益最优选项 **82.6% 落在 A 位**(glm-4-flash 的位置先验);mock 旧槽位制更是 29/30 场景最优在首槽。修复:`nextEvent` 在效果再平衡之后调用

```ts
candidate.choices = shuffleChoicesForDisplay(candidate.choices, next.sessionId, next.step + 1);
```
(`src/engine/gameEngine.ts:214`;`shuffleChoicesForDisplay` = `fnv1a(sessionId + ":" + step)` → `mulberry32` → Fisher-Yates,`src/engine/shuffle.ts:57`)

三条纪律:**不消耗引擎 RNG**(种子取自 `sessionId`,晋升骰子/再平衡的随机流零位移——E5 RNG 纪律保持);**同局同年确定性**(回放一致,跨局不同,玩家无法背板);**策略与位置解耦**(argmax 类策略对顺序不敏感)。`tests/unit/shuffle.test.ts` 钉住:效果绑定不散、同种子确定、24 步 ≥12 种排列、200 局 × 24 步 argmax 四槽各 ∈[15%, 35%]。

## 6. 晋升算法(`src/engine/promotion.ts`)

设计目标(文件头注释):24 步一局,普通玩家升 2-3 级,优秀玩家升 4-5 级,消除「选了半天级别不变」的旧痛点。

```ts
export const PROMOTION_COSTS = [12, 18, 26, 36, 48, 48];      // :28 索引=当前职级,处级封顶走平
export const MINISTERIAL_COSTS = [12, 18];                    // :36 部级提名保证金(副部/正部)
export const REVIEW_INTERVAL = 3;                             // :39 每 3 步年度考核
export const DIFFICULTY_FACTOR = { easy: 0.8, normal: 1.0, hard: 1.2 }; // :49 成本系数(2026-08-22 hard 1.3→1.2,见下)
const INTEGRITY_GATE = 35;                                    // :52 廉洁门槛
export const HIGH_RANK_POINT_BONUS = 0.15;                    // :60 副厅级起每级政绩产出 +15%
export const MINISTERIAL_NOMINATION_CHANCE = { easy: 0.5, normal: 0.45, hard: 0.3 }; // :72 部级提名通过率
```

> **E5 部级阶梯**(2026-08-24):组织部阶梯扩至 9 级(顶 = **正部级**),委办/
> 纪委/发改/政法扩至 8 级(顶 = **副部级**)。厅级以上难度重心从「攒点」转移到
> 「提名概率」:点数成本曲线在处级封顶走平(48),部级晋升只收小额保证金
> (副部 12 / 正部 18 基数,提名通过才扣),但须过概率提名关——骰子不中则
> 点数全保留、来年再试;同一考核里副部通过且点数够时可**连环提名**正部
> (`tryPromoteChain`)。副厅级起政绩产出每级 +15%(平台越大成绩越显眼)。
> 200 种子理论推演:`easy+最优` P(副部级)≈50%、组织部 P(正部级)≈28.5%,
> normal/hard 点数预算(≈127/≈101)到不了正厅级,部级零命中,原均衡不动。
> 19,500 人 v5 实测:五部门 easy+good P(部级)=0.448~0.536(组织部含正部
> 0.248),bad/random 及 normal/hard 恒 0;normal/hard 与未扩部门晋升均值
> 与 v4 逐比特相等(部级骰子只在其可达时消耗随机数)。E6 角色制 v6 复测:
> 同口径 P(部级)=0.440~0.528(五部门合计 0.498,组织部含正部 0.232),
> bad/random 恒 0——均衡护栏在 mock 重写后原样保持(见
> [exp-gameplay-polish.md §4](../experiments/exp-gameplay-polish.md#4-数值校准与均衡护栏ceiling-v6))。
> 完整推导与 19,500 人实测见 [experiments/exp-ministerial-ranks.md](../experiments/exp-ministerial-ranks.md)。

> **hard 1.3→1.2 的调参依据**(2026-08-22 晋升平衡分析,完整推导见
> [experiments/exp-promotion-balance.md](../experiments/exp-promotion-balance.md)):
> mock 管线下 24 步点数预算按难度锁死(easy ≈151 / normal ≈127 / hard ≈101,
> good 玩家即最优玩法),1.3 时五星部门第 4 次晋升累计成本 106 > 101,完美发挥
> 也差 5 分 → hard 下 good 全部门恒 3.00 次、晋升星级失去区分度;1.2 时五星
> 累计 97 ≤ 101(勉强可达,险胜感),四星 104 / 三星 110 仍不可达,星级分层恢复。
> easy/normal 与 `ending.ts` 的落马难度系数(独立常量,仍 1.3)均不受影响。

**挣点**(`gainPromotionPoints`,`:94-112`):基础分 `max(0, min(5, 2 + net/8))`(net=四维净和,−20..+25 映射到 0..5);廉洁行为 +1;机遇类事件 +1;难度乘系数(easy ×1.2 / hard ×0.8);**副厅级起乘高层加成**(每级 ×(1+0.15),`highRankIncomeFactor`);四舍五入到 0.5。**清廉能吏的单步典型值约 3.5-7 分(基础封顶 5,廉洁与机遇加成、easy 乘数与高层加成可再抬高),和稀泥的 D 槽选项净和低且无廉洁加分,典型约 0-2.5 分。**

**成本**(`promotionCost`,`:122-132`):

```ts
const target = state.dept.ranks[state.rank + 1];
const mIdx = ministerialIndex(target);          // 副部级=0,正部级=1,其余 -1
const base = mIdx >= 0 ? MINISTERIAL_COSTS[mIdx] : PROMOTION_COSTS[Math.min(state.rank, PROMOTION_COSTS.length - 1)];
const diff = DIFFICULTY_FACTOR[state.difficulty];
// 部门晋升星级:5星便宜 12%,2星贵 6%。
const deptFactor = 1 - (state.dept.ratings.promotion - 3) * 0.06;
return Math.max(6, Math.round(base * diff * deptFactor));
```

部门星级真实生效:委办/组织部(晋升 5 星)升一级便宜 12%,政协/人大(2 星)贵 6%。已到阶梯顶端返回 `Infinity`。

**触发节奏**(编排在 `gameEngine.applyChoice` 里,见第 3 节流程图):

- 每次选择先挣点;`effect.promotion > 0` 的「突出表现」选项**立即**触发考核(`gameEngine.ts:262`);
- 否则每逢 `step % 3 === 0` 的年度考核步触发(`isReviewStep`;考核步为第 3/6/…/24 步);
- `tryPromote`(`:159-188`)依次检查:未到顶、点数够、**廉洁度 ≥ 35**——廉洁不足时**暂缓提拔且点数保留**,等廉洁回血后下一次考核照常晋升。审计曾逐例验证坏玩家的晋升在廉洁跌破 35 后「戛然而止」;
- 目标是部级时加一道**概率提名**(`MINISTERIAL_NOMINATION_CHANCE`,easy 0.5 / normal 0.45 / hard 0.3):骰子不中 → `deferred: 'nomination'`,点数保留来年再试(UI 提示「部级提名未通过 · 点数保留,来年再试」);
- 考核晋升由 `tryPromoteChain`(`:196-208`)驱动:通过部级提名后,若新位置的下一级仍是部级且点数够,当场连试——「届末集中调整、破格提拔」,组织部 easy 可一气呵成 副部→正部。非部级晋升不掷骰,随机流零消耗(v4 局随机序列不变)。

实测节奏(19,500 玩家,每格 1,625 人):

![人均晋升次数](../assets/global/g04-promotions.png)

同策略 easy > normal > hard、同难度 good > mixed > random > bad,两个效应都单调——难度系数(成本 ×0.8/×1.0/×1.2 与挣点 ×1.2/×1.0/×0.8)和策略(净效果与廉洁加分)各自真实生效。难度 × 策略均值(good/mixed/random/bad,v6 实测):easy 4.59/4.26/3.97/1.00、normal 3.85/3.62/3.49/1.00、hard 3.15/2.94/2.90/0.23——good 三档与 v5(4.59/3.85/3.16)逐格持平:E6 mock 角色制按 v5 政策通道 ±6% 逐场景校准,E4/E5 均衡原样保持;mixed/random 抬升 0.05~0.51(每个选项净收益全正后,非最优玩法也有正产出);bad 降至 1.00/1.00/0.23(风险槽廉洁确定性大损,跌破 35 门槛后晋升暂缓来得更早——腐败更不划算,方向正确)。位移机制推导与 v5 对照见 [exp-gameplay-polish.md §4](../experiments/exp-gameplay-polish.md#4-数值校准与均衡护栏ceiling-v6)。

## 7. 结局算法(`src/engine/ending.ts`)

`computeEnding`(`:8`)按**固定顺序**短路判定,先算两个派生量:

```ts
const totalScore = (attrs.politics + attrs.execute + attrs.network + attrs.integrity) / 4;
const rankRatio = rank / Math.max(1, dept.ranks.length - 1);
const diffFactor = difficulty === 'easy' ? 0.8 : difficulty === 'hard' ? 1.3 : 1.0;
const adjustedRisk = (100 - attrs.integrity) * diffFactor;
```
(`src/engine/ending.ts:10-14`)

五档判定顺序与阈值(逐行核对):

| 顺序 | 档位 | 条件 | 结局标题 | 图标 |
|---|---|---|---|---|
| 1 | **BAD 落马** | `adjustedRisk >= 75`(`:28`) | 落马——双规室里的人生终点 | ⚖️ |
| 2 | **GREAT 光荣退休** | `integrity >= 70 && totalScore >= 60 && rank >= 2`(`:38`) | 光荣退休 — {最终职级} | 🌟 |
| 3 | **GOOD 平稳落幕** | `integrity >= 50 && totalScore >= 45`(`:48`) | 平稳落幕 — {最终职级} | 📋 |
| 4 | **MID 调任闲职** | `integrity >= 35 \|\| rankRatio >= 0.5`(`:58`) | 调任闲职，颐养天年 | 🌿 |
| 5 | **MID2 受到处分** | 其余全部(`:68`) | 受到处分，仕途受阻 | ⚡ |

**为什么落马阈值是 75 而不是 65**(代码注释 `:26-27` 原文):若取 65,normal 难度下廉洁度 <35 必然 `(100−35)×1.0 = 65 ≥ 65` 落马,MID2(受处分但保住自由)在 normal/hard 永远不可触发。取 75 后 MID2 在 normal 可达——这是「档位可达性」优先于「落马更严」的一个显式取舍。

实测结局分布(19,500 玩家):

![结局分布](../assets/global/g03-ending-dist.png)

两个端点可以用阈值机制**逐项验算**:

- **堕落玩家 100% 落马(4,875/4,875)**:bad 策略每步最大化 `politics+execute+network−integrity×1.5`,持续选压廉洁的选项(v6 风险槽,廉洁恒 −6~−7)使廉洁在 24 步内归零。此时 `adjustedRisk = (100−0)×diffFactor`,easy ×0.8 = **80 ≥ 75**,normal = **100**,hard = **130**——三档难度全部过线,落马率必然 100%。这不是巧合而是不等式:`(100−0)×0.8 = 80 > 75`,只要廉洁接近归零,最便宜的 easy 也救不回来。
- **随机玩家落马 easy 1 → normal 5 → hard 29(各 1,625 人)**:落马等价于 `integrity ≤ 100 − 75/diffFactor`,即 easy 需 **廉洁 ≤ 6**(近乎归零)、normal 需 **≤ 25**、hard 需 **≤ 42**。v6 角色库里三槽廉洁非负(均衡 +3~+6、专精 0~+4),唯一的负通道是风险槽(25% 选中率、单次 −6~−7)——随机四选一的单步廉洁期望 **+0.51**,只有连续押中风险槽的倒霉蛋才会沉下去:easy 1 人跌到 ≤6,normal 5 人跌破 25,hard 门槛 42 下 29 人过线(v5 旧库有两个失廉洁槽,供给更密,三档为 0/11/66)。**难度系数不是玄学调参,而是直接平移落马的廉洁分界线。**

GREAT 的三重门槛(清廉 + 全能 + 至少升 2 级)让「光有能力不行,光有清廉也不行」;好好玩家 4,875/4,875 全 GREAT,mixed 玩家 99.94% GREAT/GOOD(仅 3 人 MID),与阈值结构一致。

## 8. 文案治理四件套:dedup / rankRules / storyMemory / person

### 8.1 防重复(`src/engine/dedup.ts`)

两套相似度口径,刻意不同:

```ts
/**
 * 文本相似度(0-1):bigram Jaccard 与字符重叠系数(inter/min)取较大者。
 * 用于选项文案:字符包含(「提出解决方案」⊂「…等待他人提出解决方案。」)
 * 也算照抄,必须抓住。
 */
export function similarity(a: string, b: string): number { ... }

/**
 * 标题相似度:只用词组级 bigram Jaccard。字符重叠会把「老城区改造项目
 * 会议」(7字)判成任何提到该项目的长标题的 1.0 子串——但围绕同一项目
 * 展开正是连续性系统的设计,不是重复文案。
 */
export function titleSimilarity(a: string, b: string): number {
  return jaccard(bigrams(a), bigrams(b));
}

export const TITLE_DUP_THRESHOLD = 0.55;   // :64
export const CHOICE_DUP_THRESHOLD = 0.8;   // :72
```
(`src/engine/dedup.ts:34-72`)

- **标题 0.55**:换尾缀仍算重复(「暗流涌动」vs「暗流涌动再现」= 0.60);同一条故事弧的不同事件(0.2-0.4)放行;
- **选项 0.8** 且取两口径较大值:只拦近乎照抄/包含,「向李明汇报这个问题」vs「主动向李明汇报核实情况」(0.6-0.7)是正常叙事,放行。

**泛化套话标题**单独一票否决(`:79-87`):

```ts
const GENERIC_TITLE_WORDS =
  /暗流|暗影|暗夜|深夜|午夜|抉择|邀约|来电|电话|诱惑|风波|疑云|博弈|考验|阴影/i;
const GENERIC_TITLE_MAX_LEN = 6;

export function isGenericTitle(title: string): boolean {
  const clean = cleanText(title);
  return clean.length <= GENERIC_TITLE_MAX_LEN && GENERIC_TITLE_WORDS.test(clean);
}
```

依据是真实 GLM 大规模扫描(312 事件)的实测:glm-4-flash 对短抽象标题有强先验,「暗流涌动」曾在 9 个不同部门复现 14 次。

`checkEventFreshness`(`:116`)做三查:标题 vs 历史、泛化标题、选项 vs 历史池 + 事件内两两互查。重试用尽后 `enforceFreshness`(`:157`)兜底改写:标题候选阶梯为「从 desc 首句摘 ≤18 字窗口内标点边界处的具体短句 → `{tagLabel}·第{N}幕` → `第{N}幕` → 变体」,**每个候选都要回头验证**(非空非套话、与历史 < 0.55);雷同选项剔除,干净选项不足 2 个时从两组互异骨架(`:251`,「从严处置」系/「暂缓观察」系)合成顶上,同样过验池。极端同质化测试(永远输出「暗流涌动」的顽固 LLM)下一局标题仍全局唯一(有单测,见第 10 节)。

### 8.2 职级事实(`src/engine/rankRules.ts`)

8 条正则规则(`RANK_RULES`,`:40`)编码中国公务员体系的层级事实,例如「县住建局是正科级单位,其内设办公室主任只能是股级」:

```ts
{
  id: 'county-bureau-internal-office',
  pattern: /(县|区)([一-龥]{1,10}?局)((?:办公室(?:主任|副主任)|[一-龥]{1,8}科(?:科长|副科长)))[（(]\s*(正科级|副处级|正处级|副厅级|正厅级)\s*[）)]/g,
  correctLevel: '股级',
  reason: '县/区直局为正科级单位，其内设办公室或科室的负责人是股级，不能是正科及以上',
}
```
(`src/engine/rankRules.ts:42-47`)

双层防御:`RANK_REFERENCE_TEXT`(`:131`,含单位级别对照表与 7 条职级逻辑红线)注入每条事件提示词做**事前预防**;`fixRankFacts`(`:116`)在解析后做**事后兜底**,替换括号内级别并写入 `rank-fix` 修复记录。实测 19,500 玩家 46.8 万步,引擎修正后残留违例 0。特别注意规则只匹配「X局/X厅」的内设机构——县委办/县政府办本身的办公室主任是单位正职(正科级合法),不能误伤。

### 8.3 剧情连续性(`src/engine/storyMemory.ts`)

五个机制,全部零额外 LLM 调用:

1. **NPC 名册**(`NPC_CAPACITY=12`、`NPC_PROMPT_LIMIT=6`,`:14-17`):`parseNPCField` 解析「王建国(县政府办公室主任)」格式,`guessRelation` 从职务推断关系(书记/常委→核心领导,副职→上级,科员/秘书→同事/下属);`mergeNPCs`(`:44`)按姓名合并、`appearances++`,超容量按 `lastStep` 淘汰最久未出场者;**E6 起:换幕后名册只注入当前幕人物**(过滤 `lastStep >= arcStartStep − 1`;注意 `lastStep` 是事件步 −1,`mergeNPCs` 先于 `step+1` 执行的口径差,单测钉住)——防止「阳光村」式人物陪跑整个生涯;
2. **运行摘要**(`buildSummary`,`:73`):早期经历压成一行「此前你经历了 N 次考验,从「X」一路走到现在」,最近 5 步逐条保留,廉洁受损(<−3)与获得晋升打上标注;
3. **未决线索**(`addThread`,`:90`):诱惑/站队/危机事件中做出压廉洁的选择时登记「「X」中你…,留下隐患」,最多 4 条挤掉最旧的;**E6 起:线索携带出生步(`ThreadInfo{text, bornStep}`),`THREAD_TTL_STEPS=3` 步未收束即不再注入**,注入时标注「还剩 N 步应收束」——伏笔有保质期,不再无限堆积;
4. **幕结构**(`ARC_PLAN=[2,3,1,2,3,2,2,3,1,2,3]`,`:28`;`arcInfoAt(step)` 纯函数,`:42`):**1-3 步一幕、和恰 24、超 24 循环**。这是 E6 对「同一案件陪伴 20 余年」(真 GLM 实测锚点案连续 4~11 年、NPC 跨度 24 年)的机制性回应——**任何案件/地名/人物的连续叙事上限 = 3 年 = 幕长上限**。换幕步(幕内第 1 年且非首事件)提示词注入「上一幕已收束,仅作履历背景,本幕**严禁延续**其中案件、地名或人物」,且**不注入上一事件全文与未决线索**,名册只给当前幕人物(三路供给同时掐断);幕内步注入上一事件全文 + `本幕第 X/Y 年`,幕末年强制「阶段性了结,不得悬而不决」;幕内连续性诉求(Phase 1 核心成果)不受损;
5. **连续性上下文**(`buildContinuityContext`,`:136`):按幕结构注入提示词段落——`## 剧情摘要(必须保持一致的事实基线)`、`## 已出场人物名册(当前幕优先)`、`## 上一事件全文(幕内才注入,附幕内进度)`、`## 未决剧情线索(TTL 内才注入)`。

同时提示词强制 LLM 输出 `【剧情衔接】` 字段(parser 解析进 `GameEvent.continuity`),衔接语缺失是硬伤——rollout 全量 468,000 步衔接缺失 0,衔接引用与真实上一步标题 11,500/11,500 精确一致(审计抽样核验)。

### 8.4 叙事人称(`src/engine/person.ts`,E7)

用户反馈「游戏中主角有时被第三人称称呼」。真 GLM 6 局 144 事件扫描实测 **12.5%(18/144)** 的【事件描述】全程无「你」,三种漂移形态:起名第三人称(「小陈接到任务…他发现…」)、职务第三人称(「府办副主任坐在主位…」)、第一人称自述(「今天,我作为综合科科员…」);且幕内承接会**传染**文风(府办一局 24 步漂 8 步——上一事件全文注入,LLM 延续漂移视角)。根因:事件提示词通篇无人称约束(仅开局背景提示词有第二人称规则),官场文学语料默认先验是第三人称。

```ts
const QUOTE_RE = /["“‘「『][^"”’」』]*["”’」』]/g;   // 引语里的人物口吻不算叙述视角
const WO_RE = /我(?!们|国|市|省|县|局|部|委|办|校|军|团|区|厅|处|科|院|所|队|司|组)/g; // 排除机构性「我局/我院」
const NI_RE = /[你您]/g;

export function checkNarrativePerson(desc: string): PersonCheck {
  const narration = desc.replace(QUOTE_RE, '');
  const niCount = (narration.match(NI_RE) || []).length;
  if (niCount === 0) return { ok: false, reason: '叙述全程没有用「你」称呼主角(第三人称或第一人称漂移)' };
  const woCount = (narration.match(WO_RE) || []).length;
  if (woCount >= 2 && woCount > niCount) return { ok: false, reason: '叙述以「我」自述为主(第一人称混述)' };
  return { ok: true, reason: '' };
}
```

两条规则在 144 事件上手标验证**误报 0**。挂入 `nextEvent` 管线(第 3.2 节 0.5 步):失败携人称纠错 `avoidNote` 重试,重试用尽放行并记 `person-fallback`——人称是文风问题,不构成死局,与 format(耗尽抛错)/dedup(耗尽硬改写)的兜底策略刻意不同。口径与离线分析器 `scripts/person-scan.py` 完全对齐,扫描 JSON 可直接复算。

## 9. 属性 clamp 边界:不是 bug

属性施加时夹取到 0-100:

```ts
next.attrs.politics = clamp(next.attrs.politics + effect.politics);
next.attrs.execute = clamp(next.attrs.execute + effect.execute);
next.attrs.network = clamp(next.attrs.network + effect.network);
next.attrs.integrity = clamp(next.attrs.integrity + effect.integrity);
```
(`src/engine/gameEngine.ts:249-252`;`clamp` 定义在 `:311-313`)

推论:**属性已顶在 100 时再加分、或已归 0 时再扣分,数值都不再变化——这是设计而非缺陷**。19,500 玩家 rollout 的 driver 初版曾把这判定为「属性未生效」,误报 **4,354 例**;逐例核查证实全部是 0/100 夹取边界(按 `clamp(prev+effect)` 数学验算 81,408 步 0 偏差),修正判定逻辑后为 0。该误报在 `docs/rollout-report.md` 中如实记录。**写统计/校验代码时,「应用前后属性相等」必须先排除夹取边界再下结论。**

## 10. 引擎测试即规格

`tests/unit/gameEngine.test.ts` 与 `tests/unit/storyMemory.test.ts` 用注入的 mock LLM + 种子 RNG 把引擎行为钉死——改算法前先读测试,它们就是行为规格(`npm test` 运行,当前全量 **186** 个用例,Phase 5 收官时 175):

| 测试(`gameEngine.test.ts`) | 钉死的行为 |
|---|---|
| `createGame:初始状态符合设计`(`:163`) | 属性 50/50/50/80、rank 0、step 0、24 步上限 |
| `generateBackground:LLM 失败 → 回退预设背景`(`:181`) | 背景生成失败不掉线,回退 `FALLBACK_BACKGROUNDS` |
| `nextEvent/applyChoice 不修改传入状态(纯函数)`(`:189`) | 第 1 节的纯函数纪律 |
| `错误路径:无事件/非法选项/已结束`(`:202`) | 三类非法输入必须抛错,不静默 |
| `第 0 步:"县住建局办公室主任(正科级)"被自动修正为股级`(`:212`) | rankRules 事后兜底 + `rank-fix` 修复记录 |
| `第 1 步:全零效果被再平衡补齐为非零`(`:221`) | 第 4.2 节保底 2 |
| `好玩家全流程:24步无重复标题、100%属性变化、≥3次晋升、优结局`(`:235`) | 24 个标题全唯一(Set size 24);每事件每选项非零、≥2 净正、≥1 廉洁正;职级违例 0;timeline 24 条全有属性变化;晋升 ≥3 次、rank ≥3;结局 ∈ {GREAT, GOOD};廉洁 ≥60;**year === 2039** |
| `坏玩家全流程:廉洁崩盘 → BAD 结局,晋升明显更少`(`:274`) | 廉洁 ≤30、BAD、晋升 ≤2 |
| `跨事件选项去重池覆盖整局:96条全程可查(60截断回归)`(`:282`) | 第 3.2 节的 200 上限回归(旧 60 截断窗口漏抓包含式照抄) |
| `格式违规自动重试:前两次输出损坏 → 第三次成功`(`:332`) | 损坏输出触发 format 重试,LLM 恰被调 3 次 |
| `格式违规连续三次 → 仍向上层抛出解析错误`(`:368`) | 不静默兜底劣质输出 |
| `顽固泛化标题 LLM(永远输出「暗流涌动」)→ 引擎兜底改写`(`:374`) | enforceFreshness 之后全局标题仍唯一,套话绝不放行 |
| `人称漂移自动重试:第三人称 → 纠错重试 → 第二人称被接受`(E7) | avoidNote 含人称错误与纠正指令,修复记录为 0 |
| `顽固第三人称 LLM → 耗尽放行并记 person-fallback`(E7) | 不因文风死局,事件本体不受影响 |

`storyMemory.test.ts`(17 例)钉住:名册超 12 人淘汰最久未出场、摘要只保留最近 5 步且早期被压缩、`(廉洁受损)/(获得晋升)` 标注、线索最多 4 条且携带出生步、连续性上下文段落齐全;**E6 幕结构 7 例**:ARC_PLAN 每幕 1-3 步且覆盖 24 步、`arcInfoAt` 幕边界/循环延展、换幕步不注入上一事件全文与未决线索、幕内步注入 `本幕第 X/Y 年`、幕末年了结要求、线索 TTL 过期不注入。另有 `shuffle.test.ts`(4 例,展示位轮换)与 `mockBank.test.ts`(5 例,角色制契约);E6 解析器兜底:缺【事件标题】时从描述首句合成并记 `parse-fallback` 修复(缺描述或首句过碎仍抛错;截断落在未闭合书名/引号内时 26 字内补全闭合、补不全退回括号前,不留半截书名。**E7 `person.test.ts`(9 例)**:正常第二人称/您放行,起名第三人称/职务第三人称/第一人称自述/纯场景无主角拦截,引语内你我不计入,机构性「我局/我院」不算自述——样例全部取自真 GLM 扫描的实际漂移输出。全量 186 例。)

## 11. 已知边界与产品注记

以下是大规模测试后**确认过、暂不修**的边界(详见 `docs/rollout-report.md` 审计员遗留观察与 `data/rollout-audit/*.md`),改算法前应知道:

1. **hard 难度 MID2 数学不可达**:MID2 要求廉洁 <35 且未落马;但 hard 下廉洁 <35 ⇒ `adjustedRisk ≥ (100−35)×1.3 = 84.6 ≥ 75` 必落马。要可达需把落马阈值提到 >84.6,代价是 easy 几乎无法落马——当前取舍保住「hard 必须严酷」。
2. **easy 难度属性顶格**:good/mixed 玩家中盘起四维常全满 100,且角色制使其**更普遍**——同口径下(第 12-24 步曾全满)fuban-easy 500 人 v5 219 人 → v6 248 人,终局仍全满 142 人 → 186 人(good 125 + mixed 57 + random 4);「净收益全正」的供给把更多玩家推到 clamp 边界(第 9 节),真实 GLM 分布更分散。
3. **mock 跨玩家叙事流相同**:同一部门同一难度的前 24 步场景按 `(step−1)%30` 轮转,跨玩家取景逐字节相同(mock 确定性取景,口径内豁免);E6 起选项文案/提示逐场景绑定(120 条互异),「提示语每步重复」的旧观察已随角色制重写消除,但场景本身仍不按玩家差异化。
4. **政协 3 级阶梯**晋升无区分度;`ending.ts` ≥4 晋升一律「平步青云」使 MID/GOOD 结局语调偶有矛盾。接真实 GLM 后应重点回归以上各项。

## 12. 数据来源与复现

本文撰写时执行过的核对(均可重跑):

```bash
git log -1 --format='%h %ad %s' --date=short   # e4fa8f5 2026-08-21(docs/full-docs 分支)
wc -l src/engine/*.ts tests/unit/*.test.ts     # 行号锚点的文件规模
grep -n "amplify\|rebalanceEffects" src/engine/effects.ts              # amplify → :62
grep -n "TITLE_DUP_THRESHOLD\|CHOICE_DUP_THRESHOLD" src/engine/dedup.ts
grep -n "PROMOTION_COSTS\|REVIEW_INTERVAL\|INTEGRITY_GATE" src/engine/promotion.ts
grep -n "adjustedRisk >= 75\|integrity >= 70\|integrity >= 50\|integrity >= 35" src/engine/ending.ts
grep -n "SCENE_BANK\|mockGenerate" server/mockLLM.js
grep -n "ARC_PLAN\|THREAD_TTL_STEPS\|arcInfoAt" src/engine/storyMemory.ts   # E6 幕结构
grep -n "shuffleChoicesForDisplay\|detShuffle" src/engine/shuffle.ts        # E6 展示位轮换
npm test                                       # vitest(rollout 报告记录 127/127 全绿)
python3 scripts/docs-gen/gen_global_charts.py  # 重绘本文四张图(数据源见下)
```

关键数字的出处:g03/g04 的分布与晋升均值见 `docs/rollout-report.md` 与 `data/rollout-summary.json`;g05 来自 `data/rollout-traj/weiban-easy.jsonl + keji-hard.jsonl`(1,000 玩家 × 24 步,绘图脚本显式排除 0 值桶);g06 是 `SCENE_BANK` 槽位符号扫描(27e8c08 修复的验证产物);4,354 例夹取误报见 rollout 报告「六大诉求核验」;bad/random 结局的阈值验算(80/100/130 与 6/25/42)可由第 7 节公式手工复算。

---

*本文基线为 `main@c6e6ddf` + E5 部级阶梯(feat/ministerial-ranks);修改 `src/engine/` 或 `server/mockLLM.js` 的任何行为变更,必须在同一 commit 更新本文对应小节并刷新基线。*
