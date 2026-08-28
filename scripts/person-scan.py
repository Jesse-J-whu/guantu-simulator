#!/usr/bin/env python3
"""E7 主角人称检测:真 GLM 扫描全文本中主角被第三人称称呼的发生率与位置。
口径:desc/continuity/choice 里「你」缺位 + 出现第三人称指代候选;
「他/她」可能合法指 NPC,故同时输出人工复核样本。
用法: python3 scripts/person-scan.py [data/continuity-scan-v6.json]"""
import json, re, sys
from collections import Counter

path = sys.argv[1] if len(sys.argv) > 1 else 'data/continuity-scan-v6.json'
games = json.load(open(path, encoding='utf-8'))['games']

TA = re.compile(r'你')                       # 第二人称
THIRD = re.compile(r'他(?![们们])|她(?!们)')  # 第三人称代词(单数)
# 主角职务称呼(职级前缀+姓 或 职务单称出现在主语位置)
RANKISH = re.compile(r'(科长|处长|主任|局长|厅长|部长|书记|科员|股长|队长|州长|市长|县长|乡长|镇长)')
SAMPLES = []
per_field = Counter(); total = Counter()
zero_you = 0; events = 0

for g in games:
    for s in g['steps']:
        events += 1
        desc = s.get('desc') or ''
        cont = s.get('continuity') or ''
        chs = [c.get('text') or '' for c in (s.get('choices') or [])]
        d_you = len(TA.findall(desc)); d_3rd = len(THIRD.findall(desc))
        if d_you == 0:
            zero_you += 1
            SAMPLES.append(('desc无你', g['deptName'], g['difficulty'], s['step'], s.get('title'), desc[:120], d_3rd))
        total['desc'] += 1
        if d_you == 0 and d_3rd > 0: per_field['desc_3rd'] += 1
        if d_you > 0 and d_3rd >= d_you: per_field['desc_3rd_heavy'] += 1
        if not TA.search(cont) and THIRD.search(cont): per_field['cont_3rd'] += 1
        for i, ch in enumerate(chs):
            total['choice'] += 1
            if not TA.search(ch) and THIRD.search(ch):
                per_field['choice_3rd'] += 1
                if len(SAMPLES) < 40:
                    SAMPLES.append(('选项无你+他/她', g['deptName'], g['difficulty'], s['step'], s.get('title'), ch[:60], None))

print(f'事件数 {events}, 选项数 {total["choice"]}')
print('desc 全程无「你」:', zero_you, f'({zero_you/events:.1%})' if events else '')
print('指标:', dict(per_field))
print('--- 样本(前 25) ---')
for row in SAMPLES[:25]:
    print(row[0], '|', row[1], row[2], 'step', row[3], '|', row[4], '|', row[5], '| 他/她:', row[6])
