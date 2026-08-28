#!/usr/bin/env python3
"""E6 改后扫描分析:argmax 落位/请示族/结构/锚点连续年数/NPC 跨度/修复审计。
用法: python3 scripts/scan-analyze.py [data/scan/continuity-scan-v6.json]"""
import json, re, sys
from collections import Counter, defaultdict

path = sys.argv[1] if len(sys.argv) > 1 else 'data/scan/continuity-scan-v6.json'
games = json.load(open(path, encoding='utf-8'))['games']

def clean(eff):
    return eff.get('politics', 0) + eff.get('execute', 0) + eff.get('network', 0) + 1.5 * eff.get('integrity', 0)

ASK_RE = re.compile(r'请示|汇报上级|向上级|报请|集体研究|开会研究|商量|讨论后再|观望|搁置|暂缓|再议|等待.*指示|听候')

slot = Counter(); fam = 0; fam_n = 0
bal_opt = 0; spec_beat = 0; ev_n = 0
anchor_worst = 0; npc_worst = 0
repairs = Counter()
per_game = []

ANCHOR_RE = re.compile(r'《([^》]{2,14})》|「([^」]{2,14})」|“([^”]{2,14})”')

for g in games:
    steps = g['steps']
    g_anchor = 0; g_max = 0; prev_keys = None
    npc_seen = {}
    g_slots = Counter()
    for s in steps:
        chs = s['choices']
        if len(chs) >= 2:
            ev_n += 1
            scores = [clean(c['effect']) for c in chs]
            best = max(range(len(chs)), key=lambda i: scores[i])
            slot[best] += 1; g_slots[best] += 1
            # 均衡型最优:四维全 ≥0(无受损维)
            bo = chs[best]['effect']
            if all(bo.get(k, 0) >= 0 for k in ('politics', 'execute', 'network', 'integrity')):
                bal_opt += 1
            # 非最优在某维压过最优
            beat = False
            for i, c in enumerate(chs):
                if i == best: continue
                for k in ('politics', 'execute', 'network', 'integrity'):
                    if c['effect'].get(k, 0) > bo.get(k, 0):
                        beat = True; break
                if beat: break
            spec_beat += 1 if beat else 0
            for c in chs:
                fam_n += 1
                if ASK_RE.search(c['text']): fam += 1
        # 锚点:书名号/引号包裹的具体项目/案件名 连续出现
        keys = set()
        for m in ANCHOR_RE.finditer(s['title'] + ' ' + s['desc'][:120]):
            keys.add(m.group(1) or m.group(2) or m.group(3))
        # 两个历史 bug 的修正(E7 reviewer P3-1 + 复核发现):
        #  1) 换新锚点(与上一步无交集)必须重置——旧实现 max(g_anchor,1)
        #     不复位,不同案件的链式事件会跨段累加高估;
        #  2) 必须在循环内取运行最大——旧实现只在循环后取终值,局中峰值
        #     被结尾短链掩盖(实测委办局中 5、结尾 2,旧算法报 2)。
        # 无锚点步保留 prev_keys:该步可能只是没写书名号,按「链未证伪」
        # 保持严格方向(高估安全,要求 ≤3 是护栏)。
        if prev_keys and keys & prev_keys:
            g_anchor += 1
        elif keys:
            g_anchor = 1
        g_max = max(g_max, g_anchor)
        prev_keys = keys if keys else prev_keys
        # NPC 跨度
        for npc in s['npcs']:
            name = npc.split('(')[0]
            npc_seen.setdefault(name, [s['step'], s['step']])
            npc_seen[name][1] = s['step']
        for r in s.get('repairs', []):
            repairs[r] += 1
    g_anchor = g_max
    anchor_worst = max(anchor_worst, g_anchor)
    g_npc = max((b - a for a, b in npc_seen.values()), default=0)
    npc_worst = max(npc_worst, g_npc)
    per_game.append((g['deptName'], g['difficulty'], len(steps), dict(sorted(g_slots.items())), g_anchor, g_npc))

print('局数(完整):', sum(1 for _, _, n, *_ in per_game if n == 24), '/', len(games))
for name, diff, n, slots, anc, npc in per_game:
    print(f'  {name}/{diff}: steps={n} argmax槽位={slots} 同案连续={anc} NPC最大跨度={npc}')
total = sum(slot.values()) or 1
print('argmax 落位(A/B/C/D):', {chr(65+k): f'{v/total:.1%}' for k, v in sorted(slot.items())})
print(f'请示族占比: {fam}/{fam_n} = {fam/fam_n:.1%}')
print(f'最优为均衡型: {bal_opt}/{ev_n} = {bal_opt/ev_n:.1%}')
print(f'存在非最优在某维压过最优: {spec_beat}/{ev_n} = {spec_beat/ev_n:.1%}')
print('全局同案最长连续(年):', anchor_worst, ' (要求 ≤3)')
print('全局 NPC 最大跨度(年):', npc_worst, ' (改前 24)')
print('引擎修复审计:', dict(repairs) or '无')
