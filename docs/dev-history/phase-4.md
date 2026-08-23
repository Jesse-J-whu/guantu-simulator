# Phase 4 — E5 部级阶梯扩展:副部级/正部级与概率提名制(feat/ministerial-ranks)

> 时间:2026-08-24 · 基线:`c6e6ddf`(Phase 3 合入点)
> 起因:用户指出阶梯上限缺部级——「把上限拉到正部级,加上正部级副部级,但要难一点:
> 最优解之后约五成概率能上部级;很高的官员晋升存在概率,有时候运气差也升不上去」。
> 产出:机制设计(处级封顶 + 部级提名制)→ 实现 → 200 种子理论推演 →
> **19,500 人 v5 全量重跑** + 独立复核 + 3 组合定点审计 + v4 备份零漂移比对。
> 测试地基:vitest **156** 用例全绿(Phase 3 收官 143,+13)+ typecheck + build + Playwright E2E 3/3。

## 目录

- [阶段总览](#scale)
- [机制设计:为什么是「处级封顶 + 部级提名制」](#design)
- [实现与测试](#impl)
- [v5 全量重跑与零漂移证明](#v5)
- [如何验证本章](#verify)

<a id="scale"></a>
## 阶段总览

| 维度 | 数字 | 来源 |
|---|---|---|
| 阶梯扩展 | 组织部 L9(顶=**正部级**,全游戏唯一);委办/纪委/发改委/政法 L8(顶=**副部级**);其余 8 部门不变 | `src/engine/departments.ts` |
| 新机制 | 处级封顶(48)+ 部级提名保证金(副部 12/正部 18)+ 概率提名(easy 0.5/normal 0.45/hard 0.3)+ 连环提名 + 副厅起挣点 ×(1+0.15/级) | `src/engine/promotion.ts` |
| 理论推演 | 200 种子 × 39 组合:五部门 easy+good P(部级)=0.500(组织部 P(正部)=0.285);normal/hard 恒 0 | `data/ministerial/ceiling-v5.json` |
| v5 重跑 | **19,500/19,500** 达标(100%),11 项合规计数全 0,独立复核违例 0 | `data/rollout-summary.json` |
| 部级实测 | easy+good P(部级):组织部 0.472(含正部 0.248)/委办 0.448/纪委 0.488/发改 0.536/政法 0.472;bad/random 及 normal/hard 恒 0 | DB 实测(125 人/组) |
| 零漂移 | normal/hard + 未扩部门 + 扩展部门 bad/random 共 **146 组**晋升均值与 v4 逐比特相等(Δ=0.0000);tongzhan-hard 500 人逐字段比对 0 差异 | §v4 备份比对 |
| 口径外效应 | 12 名 random 玩家 MID→MID2(rankRatio 分母=阶梯长−1 变大,语义正确,无其他方向) | DB 实测 |
| 单元测试 | +13 用例(保证金/骰子不过点数保留/来年再试/连环一气呵成/连环中断/非部级零掷骰/高层加成数学/40 局集成锚点) | `tests/unit/promotion.test.ts` 等 |
| 定点审计 | 3 组合(组织部-easy 主通道/发改委-easy ★4 侧通道/统战-hard 对照)全 PASS | `data/rollout-audit-v5/` |

![组织部 easy 终局职级分布:v4 vs v5](../assets/experiments/ministerial-ranks/m3-rank-shift.png)

> 图(E5 的核心证据):组织部 easy 好好玩家 125 人的终局职级——v4 全员封顶正厅(L7 时代
> 上限);v5 分化为 正厅 66 / 副部 28 / **正部 31**——部级提名制让最优玩法「配得上之后,
> 交给骰子」:约五成摸到部级,其中过半再进一步到正部。

<a id="design"></a>
## 机制设计:为什么是「处级封顶 + 部级提名制」

用户需求四条硬指标:上限=正部、最优解约五成可达部级、高官晋升有概率性(运气差升不上去)、
整体更难。约束是 E4 的锚点不可破坏:hard 成本 [12,18,26,36] 骨架与 97≤101<104 星级分层、
normal 5.00/4.00 踩线,以及**随机流稳定**(mock 管线下同种子必须可复现)。

纯攒点曲线被证明是死路:组织部 L9 需 8 连升,递增成本下累计 ≈263 点,是 easy 预算
159 的 1.7 倍——E4 病根「上限存在但无人可达」会原样复发;压缩前四级又毁 hard 锚点。
三轮调参(promotion-ceiling.mts,200 种子)后采纳的方案把厅级以上的门槛从「点数」
换成「概率」:

- **处级封顶**:PROMOTION_COSTS=[12,18,26,36,48,48],正处之后副厅/正厅同价 48;
- **部级提名制**:副部/正部只收小额保证金(12/18 基数,通过才扣),但须过
  `MINISTERIAL_NOMINATION_CHANCE`(easy 0.5)骰子——不中则点数全保留、来年再试
  (UI 提示「部级提名未通过 · 点数保留,来年再试」);
- **连环提名**:同一考核内副部通过且点数够时当场连试正部(`tryPromoteChain`,
  「届末集中调整、破格提拔」)——没有它,正厅总在第 21 步才踩线,只剩一张提名票,
  P(正部) 恒 0(调参第 2 轮的死路);
- **高层加成**:副厅级起挣点每级 +15%,让 easy 后程收入撑得起两笔保证金。

RNG 纪律是零漂移的前提:部级骰子只在「目标为部级且点数/廉洁已过」时消耗一次随机数,
normal/hard 到不了部级 → 随机流与 v4 逐比特一致(单元测试「非部级零掷骰」+ v4 备份
比对双重证明)。

完整推导(含两次死路方案的数据)见 [experiments/exp-ministerial-ranks.md](../experiments/exp-ministerial-ranks.md)。

<a id="impl"></a>
## 实现与测试(f1184bd)

| 文件 | 改动 |
|------|------|
| `src/engine/departments.ts` | 5 部门阶梯扩展(组织部 +副部「中央组织部副部长」+正部「中央组织部部长」;委办顶=「省委秘书长(省委常委)」等),含职务/职责描述 |
| `src/engine/promotion.ts` | 常数块(PROMOTION_COSTS/MINISTERIAL_COSTS/MINISTERIAL_NOMINATION_CHANCE/HIGH_RANK_POINT_BONUS);`ministerialIndex`/`isMinisterialRank`/`highRankIncomeFactor`;`promotionCost` 部级走保证金口径;`tryPromote` 提名门;`tryPromoteChain` 连环 |
| `src/engine/gameEngine.ts` | `applyChoice` 接受注入 rng;考核/突出表现晋升改经 `tryPromoteChain`;返回 `nominationFailed` |
| `src/engine/types.ts` / `useGame.ts` / `AttrChangeToast.tsx` | 提名落空 UI 提示链路 |
| `src/engine/rankRules.ts` | 职级参照表补部级行(副部长/部长/副省长/省长/省委常委…) |
| `tests/unit/promotion.test.ts` | +11 用例:成本曲线新断言(至正处严格递增+处级走平)、保证金数学、骰子不过点数保留、来年再试、连环 [0.1,0.1]→+2、连环中断、非部级零掷骰、高层加成 1/1.15/1.3/1.45、提名率难度排序 |
| `tests/unit/gameEngine.test.ts` | 组织部 easy 全管线(SeededRandom 注入)40 局部级∈[8,32];normal 10 局部级=0 |
| `tests/unit/departments.test.ts` | 委办 8 级断言(顶=省委秘书长);越界取末级 |

全量 gate:vitest 156/156、typecheck、build、Playwright E2E 3/3。

<a id="v5"></a>
## v5 全量重跑与零漂移证明

重跑前把 v4 终态整目录备份到 `data/rollout-v4/`(db + summary + 528MB 轨迹),
再以 v5 引擎重跑 19,500 人,`rollout-recheck.mts` 从轨迹独立重算(口径升级:
promotions 按秩总增量重算,部级连环一步 +2 也被非法跳变校验接纳——终点必须是部级秩)。

- **部级命中率达标**:五部门 easy+good 0.448~0.536(围绕理论 0.5,±1σ 内);
  mixed 0~0.112;bad/random 及 normal/hard 恒 0;
- **零漂移**:146 组(normal/hard 全部 + 未扩 8 部门 + 扩展部门 bad/random)晋升均值
  Δ=0.0000——部级骰子零消耗的直接证据;tongzhan-hard 审计做字节级比对,剔除
  sessionId/durationMs 后 0 处差异;
- **已知口径外效应**:12 名 random 玩家 MID→MID2(扩展部门阶梯变长 → rankRatio
  分母变大),good/bad/mixed 结局零变化,语义正确并已记录;
- **文档全量同步**:E5 实验报告、latest 五篇(overview/engine/data-assets 等)、
  13 部门 Demo(6 篇 md + 14 图重生成)、全局图 g01-g10(v5 口径)、4 张新图 m1-m4。

<a id="verify"></a>
## 如何验证本章

```bash
git log --oneline --reverse c6e6ddf..main          # Phase 4 全部 commit
npm test                                           # 156 用例(含 E5 +13)
NODE_OPTIONS=--experimental-sqlite npx tsx scripts/promotion-ceiling.mts 200   # 理论推演

# v5 实测部级命中率(与 exp-ministerial-ranks.md §1 表对得上)
node --experimental-sqlite -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('data/rollout.db');
console.log(db.prepare(\"SELECT dept_id, SUM(final_rank IN ('副部级','正部级')) bu, COUNT(*) n FROM players WHERE policy='good' AND difficulty='easy' GROUP BY dept_id HAVING bu>0\").all());"

# 零漂移:v4 备份 vs v5(normal/hard 逐组相等)
node --experimental-sqlite -e "
const {DatabaseSync}=require('node:sqlite');
const v5=new DatabaseSync('data/rollout.db'), v4=new DatabaseSync('data/rollout-v4/rollout.db');
const q=(db)=>db.prepare('SELECT dept_id,difficulty,policy,ROUND(AVG(promotions),4) p FROM players GROUP BY 1,2,3').all();
const m=new Map(q(v4).map(r=>[r.dept_id+r.difficulty+r.policy,r.p]));
let bad=0; for(const r of q(v5)) if(['normal','hard'].includes(r.difficulty)&&m.get(r.dept_id+r.difficulty+r.policy)!==r.p) bad++;
console.log('normal/hard 不等组数(应为0):',bad);"

# 定点审计结论
cat data/rollout-audit-v5/summary.json
python3 scripts/docs-gen/gen_ministerial_charts.py   # m1-m4 图复现
```
