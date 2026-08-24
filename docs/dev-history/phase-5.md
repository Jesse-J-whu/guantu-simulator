# Phase 5 — E6 玩法体验修复:六项玩家反馈闭环(feat/e6-gameplay-polish)

> 时间:2026-08-24 · 基线:`5171a15`(Phase 4 合入点)
> 起因:用户试玩后六项反馈——①顶栏/事件卡未对齐;②过场无聊(想看上一选项变化、
> 当前属性、为官之道短句);③A 选项常是最优、排布疑似固定;④「询问上级/同级讨论/
> 搁置」类选项反复出现;⑤「最优=均衡增长、其余=专精+代价」的结构是否真是设计;
> ⑥纪委一局 20 余年围绕阳光村同一案,要求**同案最多 3 年、先大规模验证再修**。
> 流程:逐项取证(mock 全库扫描 + 真 GLM 6 局 144 事件改前扫描)→ 四层修复
> (UI/引擎/mock/提示词)→ 200 种子均衡护栏 → **19,500 人 v6 全量重跑 + 改后
> 真 GLM 6 局扫描**(含一次 GLM「丢标题」缺陷的定点诊断与解析器兜底)。
> 测试地基:vitest **175**(Phase 4 收官 156,+19)+ typecheck + build + E2E 3/3。

## 目录

- [阶段总览](#scale)
- [验证优先:反馈逐项取证](#evidence)
- [修复设计四层](#fix)
- [插曲:GLM 丢标题与解析器兜底](#titlefix)
- [大规模验证](#verify-at-scale)
- [如何验证本章](#verify)

<a id="scale"></a>
## 阶段总览

| 维度 | 数字 | 来源 |
|---|---|---|
| 反馈取证 | mock:29/30 场景最优在槽 0、0/30 净收益全正、45 选项被支配;真 GLM:argmax 落 A **82.6%**、请示族 16.3%、同案连续 4~11 年、NPC 跨度 24 年 | `git show 5171a15:server/mockLLM.js` 扫描 + `scripts/continuity-scan.mts` 6 局 |
| 引擎新机制 | 选项展示位确定性轮换(`shuffle.ts`,零引擎 RNG 消耗);幕结构 1-3 步/幕(同案 ≤3 年)+ 换幕断供(不注入上一事件全文/线索,名册只留当前幕人物)+ 线索 TTL=3;解析器缺标题兜底 | `src/engine/shuffle.ts` `storyMemory.ts` `parser.ts` `dedup.ts` |
| mock 重写 | 30 场景 × 4 角色制(均衡唯一最优领先 ≥3 / 专精 ×2 一维 ≥7 一维 ≤0 / 风险唯一腐败最优廉洁 ≤−5),120 条文案逐场景绑定,净收益全正,数值不触发 amplify | `server/mockLLM.js` + `tests/unit/mockBank.test.ts` |
| 提示词新规 | 优劣排序随机禁固定 A 位(示例最优移 C);四选项思路分属不同原型,严禁「请示/集体研究/搁置」同义堆叠;最优均衡/其余专精代价明文化 | `src/engine/promptBuilder.ts` |
| 均衡护栏 | 200 种子:五星 normal good 5.000、hard 五星 103∈[97,104)、组织部 P(正部) 0.285→0.310、bad/random 部级恒 0;口径外设计位移 bad ↓(廉洁门槛更早卡住)、random ↑(每选项净正) | `data/ministerial/ceiling-v6.json` |
| UI | 顶栏 960px 对齐;加载屏三件套(上一选项变化 chips + 当前属性 + 19 条古今中外为官格言 6s 轮换) | `HUD.tsx` `LoadingScreen.tsx` `base.css` |
| 改后扫描(真 GLM 6 局) | argmax 四槽 **27.8/22.9/27.1/22.2%**、请示族 **8.5%**、同案连续 **≤3 年**、6/6 完整;3 例丢标题被解析器兜底救回 | `data/continuity-scan-v6.json` + `scripts/scan-analyze.py` |
| 19,500 人 v6 重跑 | 19,500/19,500 达标、11 项合规全 0、recheck 违例 0;good 三档晋升均值与 v5 逐格持平(4.59/3.85/3.15),bad 1.00/1.00/0.23 与 200 种子预测小数点后三位一致;五部门 easy good P(部级) 合计 0.498、组织部 P(正部) 0.232,bad/random 恒 0;**468,000 次选择的选中位四槽全 ~25%**(v5:good 69.9% 集中 B、bad 94.5% 集中 C) | `data/rollout.db` + `data/rollout-summary.json` |

<a id="evidence"></a>
## 验证优先:反馈逐项取证

用户要求「大规模测试验证之后解决它」——六条全部先实测证实再动手:

- **#3 位置偏置双源**:mock 是自找的(29/30 场景槽 0 即净收益最优,引擎原样展示);
  真 GLM 是模型先验(6 局 144 事件 argmax 落 A 82.6%,glm-4-flash 把最优放 A 位)。
  两个来源独立造成同一观感,必须双修;
- **#4/#5 结构错位**:真 GLM 结构本来就对(最优 96% 均衡、100% 事件存在专精替代
  方案在某维压过最优)——只需提示词明文+去位置偏置;mock 结构完全错误(0/30 净收益
  全正、45 选项被全面支配),需要重写成用户描述的角色制;
- **#6 同案陪跑**:锚点案件连续 4~11 年(老旧小区改造 11 年/新城区 8 年/智慧城市 7 年),
  「阳光村」一案 20 余年;根因是连续性供给(上一事件全文+NPC 名册+未决线索)从不
  过期——修复必须是机制性的(幕结构),不是提示词劝告。

<a id="fix"></a>
## 修复设计四层

1. **UI(#1/#2)**:`.game-topbar-inner`(960px)与事件卡同宽;加载屏放 `lastApply`
   四维变化 chips(+政绩点)、`AttrBars` 当前属性、19 条格言轮换——属性反馈不再随
   切屏丢失;
2. **引擎(#3)**:`shuffle.ts` 用 FNV-1a(sessionId:step)→mulberry32→Fisher-Yates
   洗展示序——零引擎 RNG 消耗(E5 随机流纪律保持)、同局回放确定、策略与位置解耦;
3. **引擎(#6)**:幕结构 `ARC_PLAN=[2,3,1,2,3,2,2,3,1,2,3]`(每幕 1-3 步,和=24)。
   换幕步三路断供(不注入上一事件全文/未决线索,名册只留当前幕人物)+「严禁延续
   上一幕案件、地名、人物」;幕内强制承接、幕末须了结;线索 TTL=3 步带「还剩 N 步」;
4. **mock(#3/#4/#5)**:角色制契约(见总览表)+ 契约测试 5 例;通道增益逐场景校准到
   v5 政策口径 ±6%;**提示词**同步加规则 6/7(位置随机、原型互异)。

<a id="titlefix"></a>
## 插曲:GLM 丢标题与解析器兜底

第一次改后扫描里发改委/easy 一局第 1 步 4 连缺失【事件标题】(其余字段齐全)耗尽
重试 → 整局报废。定点差分(直连 vs 代理、提示词四变体回退、top_p 有无、±1301 安全
后缀)证明与 E6 改动无关、与 GLM 账号风控状态相关(同提示词另一窗口 24/24 被 1301
拦截)。处置:`parser.ts` 缺标题时从描述首句合成标题(`headlineFromDesc` 与
`enforceFreshness` 共用量词)+ `parse-fallback` 修复记录;全量重跑扫描。完整叙事见
[experiments/exp-gameplay-polish.md §5.0](../experiments/exp-gameplay-polish.md)。

大规模验证按用户要求「先验证再修」的两段式执行:改前扫描/rollout 取证(见上),
修复后**全部重跑**。19,500 人 v6 重跑 4,734s(4 玩家/秒,LLM_MODE=mock 生产路径),
除 11 项合规计数与 recheck 独立重算外,position/difficulty×policy 通道、部级锚点、
结局分布逐项对照 v5 备份(`data/rollout-v5/`)——good 通道零位移证明 E4/E5 均衡
在 mock 重写后原样保持;bad/random/mixed 的位移与 200 种子 ceiling-v6 预测逐格吻合,
按「角色制设计驱动」口径记录(§4)。改后真 GLM 扫描 6 局 20.5 分钟零报废;GLM
「丢标题」缺陷的 3 次命中全部被解析器兜底接住(修复审计 `parse-fallback` 可查),
其中书名/引号补全规则在扫描后由真实样本反哺(6599614)。

<a id="verify"></a>
## 如何验证本章

```bash
git log --oneline --reverse 5171a15..main      # Phase 5 全部 commit
npm test                                       # 175 用例(E6 +19)
npx vitest run tests/unit/shuffle.test.ts tests/unit/storyMemory.test.ts tests/unit/mockBank.test.ts

# 均衡护栏(200 种子)
NODE_OPTIONS=--experimental-sqlite npx tsx scripts/promotion-ceiling.mts 200 | tail -5

# 改后真 GLM 扫描 + 六项指标复算(约 25 分钟)
set -a; source .env; set +a
SCAN_TAG=v6 GAMES=6 CONCURRENCY=3 npx tsx scripts/continuity-scan.mts
python3 scripts/scan-analyze.py data/continuity-scan-v6.json   # 入库副本(data/scan/ 不入库)

# 19,500 人 v6 独立复核 + v5/v6 通道对照
NODE_OPTIONS=--experimental-sqlite npx tsx scripts/rollout-recheck.mts
node --experimental-sqlite -e "
const {DatabaseSync}=require('node:sqlite');
const v6=new DatabaseSync('data/rollout.db'), v5=new DatabaseSync('data/rollout-v5/rollout.db');
const q=(db)=>db.prepare('SELECT difficulty,policy,ROUND(AVG(promotions),3) p FROM players GROUP BY 1,2').all();
console.table(q(v6)); console.table(q(v5));"
```

完整证据链与全部数字见 [experiments/exp-gameplay-polish.md](../experiments/exp-gameplay-polish.md)。
