# E5 部级阶梯图表(docs/experiments/exp-ministerial-ranks.md 引用)。
# 数据源(全部脚本可复现,无手造数据):
#   1) 理论推演:data/ministerial/ceiling-v5.json(scripts/promotion-ceiling.mts 200 种子)
#      与 data/promo-balance/ceiling-hard1.2.json(E4 时代旧成本曲线,作对照)
#   2) 实测分布:data/rollout.db(v5 全量重跑)与 data/rollout-v4/rollout.db(v4 备份)
# 运行:python3 scripts/docs-gen/gen_ministerial_charts.py(rollout v5 完成后)
import json
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(__file__))
from chartlib import ASSETS, DEPT_ORDER, save  # noqa: E402

import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
V5_CEIL = os.path.join(ROOT, 'data', 'ministerial', 'ceiling-v5.json')
V4_CEIL = os.path.join(ROOT, 'data', 'promo-balance', 'ceiling-hard1.2.json')
V5_DB = os.path.join(ROOT, 'data', 'rollout.db')
V4_DB = os.path.join(ROOT, 'data', 'rollout-v4', 'rollout.db')
OUT_DIR = 'experiments/ministerial-ranks'

DEPT_ZH = {
    'weiban': '委办', 'fuban': '府办', 'zuzhiB': '组织部', 'jiwei': '纪委', 'fagaB': '发改委',
    'caizhi': '财政', 'xuanchuanB': '宣传部', 'tongzhan': '统战', 'zhengfaB': '政法',
    'jiaoyu': '教育', 'keji': '科技', 'zhengxie': '政协', 'renda': '人大',
}
EXTENDED = ['zuzhiB', 'weiban', 'jiwei', 'fagaB', 'zhengfaB']
DIFF_ZH = {'easy': '简单', 'normal': '普通', 'hard': '困难'}
C_VICE = '#7c3aed'   # 副部级
C_ZHENG = '#b91c1c'  # 正部级
C_V4 = '#94a3b8'
C_V5 = '#2563eb'


def load_json(fp):
    with open(fp, encoding='utf-8') as f:
        return json.load(f)


def good_prom_by_combo(db):
    """rollout.db → {(dept, diff): good 玩家晋升次数列表}。"""
    con = sqlite3.connect(db)
    con.row_factory = sqlite3.Row
    out = {}
    for r in con.execute("SELECT dept_id, difficulty, promotions, COUNT(*) n FROM players WHERE policy='good' "
                         'GROUP BY dept_id, difficulty, promotions'):
        out.setdefault((r['dept_id'], r['difficulty']), []).extend([r['promotions']] * r['n'])
    con.close()
    return out


# ---------------------------------------------------------------- m1 成本曲线
def m1_cost_curve(v5, v4):
    """组织部(★5)easy 有效累计成本:v4 攒点曲线 vs v5 处级封顶+部级保证金。"""
    z5 = next(c for c in v5['combos'] if c['deptId'] == 'zuzhiB' and c['difficulty'] == 'easy')
    z4 = next(c for c in v4['combos'] if c['deptId'] == 'zuzhiB' and c['difficulty'] == 'easy')
    cum5, cum4 = z5['cumCosts'], z4['cumCosts']
    n = max(len(cum5), len(cum4))
    fig, ax = plt.subplots(figsize=(8.4, 4.6))
    ax.plot(range(1, len(cum4) + 1), cum4, 'o-', color=C_V4, label=f"v4 攒点曲线(预算≈{z4['good_points']:.0f})")
    ax.plot(range(1, len(cum5) + 1), cum5, 'o-', color=C_V5, label=f"v5 封顶+保证金(预算≈{z5['good_points']:.0f})")
    ax.axhline(z4['good_points'], color=C_V4, ls=':', lw=1)
    ax.axhline(z5['good_points'], color=C_V5, ls=':', lw=1)
    # 标注阶梯含义
    ax.annotate('处级成本封顶 48', xy=(6, cum5[5]), xytext=(4.1, cum5[5] + 22),
                fontsize=9, color=C_V5, arrowprops=dict(arrowstyle='->', color=C_V5, lw=0.8))
    ax.annotate('副部级保证金 8\n(提名率 easy 0.5)', xy=(7, cum5[6]), xytext=(6.6, cum5[6] - 36),
                fontsize=9, color=C_VICE, arrowprops=dict(arrowstyle='->', color=C_VICE, lw=0.8))
    ax.annotate('正部级保证金 13', xy=(8, cum5[7]), xytext=(7.0, cum5[7] + 26),
                fontsize=9, color=C_ZHENG, arrowprops=dict(arrowstyle='->', color=C_ZHENG, lw=0.8))
    ax.set_xticks(range(1, n + 1))
    ax.set_xticklabels(['科员→副科', '→正科', '→副处', '→正处', '→副厅', '→正厅', '→副部', '→正部'][:n], fontsize=8.5)
    ax.set_ylabel('累计晋升成本(点,含星级/难度系数)')
    ax.set_title('组织部(★5)easy:晋升成本曲线 v4 → v5\n厅级以上难度从「攒点」转移到「概率提名」')
    ax.legend(fontsize=9)
    save(fig, os.path.join(OUT_DIR, 'm1-cost-curve.png'))


# ------------------------------------------------------------ m2 理论部级概率
def m2_theory_prob(v5):
    """200 种子理论推演:5 个扩阶梯部门 × 3 难度,good 玩家部级命中率。"""
    fig, axes = plt.subplots(1, 3, figsize=(11.5, 4.2), sharey=True)
    for ax, diff in zip(axes, ['easy', 'normal', 'hard']):
        rows = [next(c for c in v5['combos'] if c['deptId'] == d and c['difficulty'] == diff) for d in EXTENDED]
        x = np.arange(len(rows))
        vice = [r['good_pViceMin'] for r in rows]
        zheng = [r['good_pZhengMin'] for r in rows]
        ax.bar(x, vice, 0.55, color=C_VICE, label='止步副部级')
        ax.bar(x, zheng, 0.55, bottom=vice, color=C_ZHENG, label='升至正部级')
        ax.axhline(0.5, color='#dc2626', ls='--', lw=1)
        ax.text(0.02, 0.52, '50% 目标线', color='#dc2626', fontsize=8.5, transform=ax.get_yaxis_transform())
        ax.set_xticks(x)
        ax.set_xticklabels([f"{DEPT_ZH[r['deptId']]}\nL{r['ladderLen']}" for r in rows], fontsize=8.5)
        ax.set_title(f"{DIFF_ZH[diff]}(预算≈{rows[0]['good_points']:.0f} 点)", fontsize=10)
        for i, (v, z) in enumerate(zip(vice, zheng)):
            if v + z > 0:
                ax.text(i, v + z + 0.015, f'{v + z:.2f}', ha='center', fontsize=8.5)
    axes[0].set_ylabel('good 玩家部级命中率')
    axes[0].legend(fontsize=9, loc='upper right')
    fig.suptitle('部级命中率理论推演(promotion-ceiling.mts,200 种子,good=最优玩法)', fontsize=11)
    save(fig, os.path.join(OUT_DIR, 'm2-theory-prob.png'))


# ------------------------------------------------------- m3 组织部终局职级分布
def m3_rank_shift(v4r, v5r):
    """组织部 easy good 玩家终局职级分布:v4 vs v5。"""
    titles = ['科员', '副科级', '正科级', '副处级', '正处级', '副厅级', '正厅级', '副部级', '正部级']
    d4 = v4r.get(('zuzhiB', 'easy'), [])
    d5 = v5r.get(('zuzhiB', 'easy'), [])
    n4, n5 = len(d4) or 1, len(d5) or 1
    dist4 = [d4.count(k) / n4 for k in range(len(titles))]
    dist5 = [d5.count(k) / n5 for k in range(len(titles))]
    x = np.arange(len(titles))
    fig, ax = plt.subplots(figsize=(8.8, 4.4))
    ax.bar(x - 0.2, dist4, 0.38, color=C_V4, label='v4(上限副厅级)')
    ax.bar(x + 0.2, dist5, 0.38, color=C_V5, label='v5(上限正部级)')
    ax.set_xticks(x)
    ax.set_xticklabels(titles, fontsize=8.5, rotation=20)
    ax.set_ylabel('占比')
    ax.set_title('组织部 easy·good 玩家终局职级分布(每格 500 人)\nv5:约五成入部,其中正部级为「双提名」彩蛋')
    ax.legend(fontsize=9)
    for i, (a, b) in enumerate(zip(dist4, dist5)):
        if b >= 0.02:
            ax.text(i + 0.2, b + 0.01, f'{b:.2f}', ha='center', fontsize=8, color=C_V5)
    save(fig, os.path.join(OUT_DIR, 'm3-rank-shift.png'))


# ---------------------------------------------------------- m4 均衡护栏(零漂移)
def m4_equilibrium_guard(v4r, v5r):
    """normal/hard 全 13 部门 good 均值:v4 vs v5 逐点对照(应全部落在对角线上)。"""
    fig, axes = plt.subplots(1, 2, figsize=(10.5, 4.4), sharex=True, sharey=True)
    for ax, diff in zip(axes, ['normal', 'hard']):
        xs, ys, names = [], [], []
        for d in DEPT_ORDER:
            a, b = v4r.get((d, diff), []), v5r.get((d, diff), [])
            if not a or not b:
                continue
            xs.append(np.mean(a))
            ys.append(np.mean(b))
            names.append(DEPT_ZH[d])
        lim = [1.5, 5.5]
        ax.plot(lim, lim, '-', color='#16a34a', lw=1, label='零变化对角线')
        ax.plot(xs, ys, 'o', color=C_V5, ms=6)
        for x, y, nm in zip(xs, ys, names):
            if abs(x - y) > 0.02:
                ax.annotate(nm, (x, y), fontsize=8, color='#dc2626')
        ax.set_xlim(lim)
        ax.set_ylim(lim)
        ax.set_title(f'{DIFF_ZH[diff]}', fontsize=10)
        ax.set_xlabel('v4 good 人均晋升')
        ax.legend(fontsize=8.5, loc='upper left')
    axes[0].set_ylabel('v5 good 人均晋升')
    fig.suptitle('均衡护栏:normal/hard 全部门 good 人均晋升 v4 → v5 零漂移\n(部级预算不可达:组织部 normal 副厅踩线即止,hard 第 4 次后封顶)', fontsize=11)
    save(fig, os.path.join(OUT_DIR, 'm4-equilibrium-guard.png'))


def main():
    v5c, v4c = load_json(V5_CEIL), load_json(V4_CEIL)
    m1_cost_curve(v5c, v4c)
    m2_theory_prob(v5c)
    if os.path.exists(V5_DB) and os.path.exists(V4_DB):
        v5r, v4r = good_prom_by_combo(V5_DB), good_prom_by_combo(V4_DB)
        if v5r:
            m3_rank_shift(v4r, v5r)
            m4_equilibrium_guard(v4r, v5r)
    print('E5 图表已生成 →', os.path.join(ASSETS, OUT_DIR))


if __name__ == '__main__':
    main()
