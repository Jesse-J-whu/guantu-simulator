# 实验总览

官途模拟器上线前的七组核心实验:大规模用户模拟、真实 LLM 多样性、压测与容量修复、晋升平衡调优、部级阶梯扩展、玩法体验修复、叙事人称修复。
各实验报告按统一结构撰写——**用什么、怎么做的、结果如何、我如何查看**——
每个数字都可回溯到 `data/` 下的 JSON/SQLite,或按文中给出的命令自行复跑取数。

## 七个实验一览

| # | 实验 | 验证什么 | 规模 | 核心结论 | 报告 |
| --- | --- | --- | --- | --- | --- |
| E1 | 19,500 玩家大规模 rollout | 生产全链路(真实引擎 + 生产 HTTP + 双 SQLite)下,六大产品诉求是否每局每步成立 | 13 部门 × 3 难度 × 500 玩家 = 19,500 局 / 468,000 步 | 19,500/19,500 完成;11 项违例计数全 0;driver↔独立复核 drift=0;994,501 请求 0 错误;39/39 组合审计 PASS | [exp-rollout-19500.md](./exp-rollout-19500.md) |
| E2 | 真实 GLM 多样性验证 | 真模型(glm-4-flash)沿生产路径生成时,局内文案重复 / 衔接 / 属性 / 职级是否达标 | 三轮共 29 局真 API 全流程(13+8+8 局,约 1,300 次上游调用) | 局内标题 / 选项 / 正文重复收敛到 0(选项重复 17→3→0);解析、衔接、属性非零均 100%;职级残留 0 | [exp-diversity-realglm.md](./exp-diversity-realglm.md) |
| E3 | 压测与容量修复 | 单机生产形态服务的容量余量,以及压测能暴露的真实缺陷 | 4 场景共 891,378 请求(autocannon,200/500 并发,8 worker) | 全场景 0 错误;发现并修复 stats() 冷聚合阻塞事件循环(10s TTL 缓存,S3 吞吐 1,188 → 186,651,约 156 倍) | [exp-loadtest.md](./exp-loadtest.md) |
| E4 | 晋升平衡分析与调优 | hard 难度晋升上界与终局分布是否合理(用户反馈「十分难以晋升」) | 确定性上界模拟 39 组合 × 200 种子 × 5 策略 + 19,500 人全量重跑前后对照 | 「hard good 恒 3.00」属实且是机制死局(预算 101 < 五星累计成本 106);hard 成本系数 1.3→1.2 后五星部门 good 3.00→4.00、星级分层恢复,六诉求 0 违例 | [exp-promotion-balance.md](./exp-promotion-balance.md) |
| E5 | 部级阶梯扩展 | 上限拉到正部级且最优解约五成可达、高官晋升有概率性、normal/hard 存量均衡零破坏 | 200 种子理论推演 + 19,500 人 v5 全量重跑 + v4 备份逐字段零漂移比对 | 五部门(组织部 L9 顶=正部,委办/纪委/发改/政法 L8 顶=副部)easy+good P(部级)=0.448~0.536(理论 0.5),提名落空点数保留可来年再试;normal/hard 及未扩部门晋升均值逐比特等于 v4(146 组 Δ=0) | [exp-ministerial-ranks.md](./exp-ministerial-ranks.md) |
| E6 | 玩法体验修复 | 六项玩家反馈逐条证伪/证实再修复:A 位偏置、选项原型单调、最优解结构、同案 20 余年陪伴、过场无聊、顶栏对齐 | mock 全库扫描 + 真 GLM 6 局 144 事件改前/改后对照 + 200 种子护栏 + 19,500 人 v6 重跑 | 改前实测:A 位 argmax 82.6%(真 GLM)/29-30(mock),同案连续 4~11 年,请示族 16.3%;修复(展示位轮换+角色制 mock+提示词新规+幕结构 1-3 步/幕)后全部达标,E4/E5 锚点保持 | [exp-gameplay-polish.md](./exp-gameplay-polish.md) |
| E7 | 叙事人称修复 | 玩家反馈「游戏中主角有时被第三人称称呼」:事件叙述层人称漂移的发生率、根因与修复 | 真 GLM 6 局 144 事件改前/改后同口径扫描(离线分析器 `person-scan.py` 与引擎规则同口径) | 证实:12.5%(18/144)的【事件描述】叙述层全程无「你」(起名/职务第三人称、第一人称自述),幕内传染(府办一局漂 8 步);根因=事件提示词无人称约束;双层修复(提示词硬规则+引擎 `checkNarrativePerson` 重试护栏)后 **0/144**,`person-fallback` 0;E6 指标 argmax/请示族/结构回归达标,同案指标在修正分析器(复位+运行最大+弯引号,修 scan-analyze.py 两处历史 bug)下暴露 5 年跨幕续写残留(§5.1,v6 重算 3 不变) | [exp-person-voice.md](./exp-person-voice.md) |

**七者的分工**(为什么缺一不可):

- E1 用 mock LLM 换取规模——真实 GLM 单次 ~20 秒,19,500 局约 48.75 万次调用不可行;
- E2 用真 GLM 换取文案层真实性——mock 的罐装场景无法证明模型行为的多样性;
- E3 用 mock LLM 隔离出服务器本身的容量——真 API 延迟会掩盖一切服务端问题;
- E4 用与 E1 同构的 mock 管线换取**确定性**——点数预算与成本可精确推导,把「感觉难升」定位成可复算的数学事实,再改动、再全量重跑闭环;
- E5 在 E4 的锚点约束下改机制而非系数——「处级封顶+部级提名制」,用 v4 整目录备份证明随机流零漂移,把「改了什么」与「没改什么」同时说清;
- E6 是「玩家可感」层:用改前/改后同口径扫描把主观体验反馈变成可测量指标(位置偏置/原型占比/同案年限),mock 与真实提示词双层修复,v6 全量重跑守住数值均衡;
- E7 是「叙事视角」层:人称漂移(第三人称小说体/第一人称自述)是 LLM 语料先验,离线分析器与引擎校验同口径,改前 12.5% → 改后 0/144,并顺带暴露跨幕摘要泄漏的残留观察。

## 公共说明

### 脚本全部入库,可复现

| 脚本 | 作用 |
| --- | --- |
| `scripts/mass-rollout.mts` | E1 driver:19,500 玩家全流程,随跑随算合规 |
| `scripts/rollout-recheck.mts` | E1 独立复核:从 JSONL 轨迹重算全部指标(不信任 driver) |
| `scripts/rollout-audit-collect.mjs` | E1 审计汇总:39 组合结论 → audits 表 + summary JSON |
| `scripts/diversity-scan.mts` | E2 扫描:起真实服务(LLM=real)跑 N 局并汇总 |
| `scripts/loadtest.mjs` | E3 压测:自包含四场景(`npm run loadtest`) |
| `scripts/promotion-ceiling.mts` | E4/E5/E6 上界模拟:确定性推算各组合点数预算、晋升成本上界与部级命中率(E6 重推即 ceiling-v6) |
| `scripts/continuity-scan.mts` | E6 改前/改后真 GLM 扫描:6 局逐事件记录(选项效果/文案/NPC/线索),供位置偏置/原型/同案年限分析 |
| `scripts/scan-analyze.py` | E6 扫描分析:argmax 落位/请示族/均衡-专精结构/同案连续年数/NPC 跨度/引擎修复审计,六项指标复算 |
| `scripts/person-scan.py` | E7 人称扫描:desc/衔接/选项层的「你」缺位与第三人称指代统计,输出人工复核样本(与引擎 `checkNarrativePerson` 同口径) |
| `scripts/docs-gen/gen_global_charts.py` | 全部图表(g02-g10)生成,与文字同源 |
| `scripts/docs-gen/gen_promo_balance.py` | E4 图表(pb01-pb04)生成,与文字同源 |
| `scripts/docs-gen/gen_ministerial_charts.py` | E5 图表(m1-m4)生成,与文字同源 |

每篇报告末节给出完整复现命令与环境要求;报告"如何查看"一节的命令均经实测并注明预期输出。

### 数据分层:什么在 git 里,什么只在本地

- **不入 git**(`.gitignore:32-37` 排除 `data/*.db*` 与 `data/rollout-traj/`):
  E1 重数据约 1GB——`rollout.db`(38MB,players/steps/audits)、`rollout-server.db`(465MB,
  生产路径留存)、`rollout-traj/`(39 文件 526MB 全量轨迹)。**本文档写作时这些文件仍在
  本地 `data/` 下,可按 E1"如何查看"一节的 SQL/命令直接查询**;克隆仓库后若 data/ 为空,
  相应查询需先复跑实验。
- **已入库**:`data/rollout-summary.json`(v6 重算口径)、`data/rollout-audit-summary.json`(E1/v3 审计汇总)、
  `data/final-scan-13games.json`、`data/confirm-scan-8games.json`、`data/final-confirm-scan.json`(E2)、
  `data/loadtest-report.json`(E3),以及 39 组合审计结论 `data/rollout-audit/`(78 文件,E1/v3 归档)、
  E4 定点审计 `data/rollout-audit-v4/` 与 E5 定点审计 `data/rollout-audit-v5/`;
  E4 的对照数据 `data/promo-balance/`(旧分布聚合 CSV + SQL 结论 + 新旧两份上界 JSON)——
  E4 重跑覆盖旧库,「改前」数字只能靠这份快照回溯,故随仓库保存;E5 的
  `data/ministerial/ceiling-v5.json`(200 种子部级命中率推演)同理;E6 的
  `data/ministerial/ceiling-v6.json`(重定基线后的护栏)与
  `data/continuity-scan-v6.json`(改后真 GLM 6 局全记录)同理;E7 的
  `data/continuity-scan-e7.json`(人称修复后真 GLM 6 局全记录,`person-scan.py`
  可直接复算)同理。

### 数字一致性原则

1. 各篇报告中的每个数字,或直接抄自上述 data/*.json 的 summary 字段,
   或由撰写者对 SQLite 直查 / 命令实测得出(报告内注明口径与命令);
2. 与三份原始报告(`docs/rollout-report.md`、`docs/diversity-report.md`、
   `docs/loadtest-report.md`)一致;若有出入,以 `data/*.json` 为准;
3. 图表(PNG 位于 `docs/assets/global/`,各篇按相对路径 `../assets/global/…` 嵌入)
   由 `gen_global_charts.py` 从同一批 JSON 生成,与文字同源。

### 公共环境

- Node v24.14.0(`node:sqlite` 需 `--experimental-sqlite` 标志)、Linux 5.15;
- SQLite 三库均 WAL 模式;driver/压测客户端与服务同机、本机回环(延迟数字不含真实网络);
- LLM:E1/E3 用 `LLM_MODE=mock`,E2 用 `LLM_MODE=real`(glm-4-flash,Key 仅经 `.env`
  的 `GLM_API_KEY` 注入项目内使用,不入库、不出现在任何文档)。

### 快速入口(最常见的三个问题)

- "这次大规模测试到底过没过?" → E1 第 1 节关键数字表 + 第 4.1 节;
- "AI 生成的文案会不会翻来覆去那几句?" → E2 第 4.1 节三轮收敛表;
- "服务器扛得住多少人?" → E3 文首四场景表 + 第 5.2 节容量修复故事。
