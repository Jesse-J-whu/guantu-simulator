/**
 * 加载屏:天机推演动画 + 上一选项收获 + 当前属性 + 轮换的为官之道格言。
 *
 * 真实 GLM 一次推演要十几秒,原来只有一颗光球一行字,玩家无事可看。
 * 这里把「刚刚选了什么、得了什么、现在如何」放进等待期,并用古今中外
 * 的为官格言轮换填充——等待本身成为叙事的一部分。
 */

import { useEffect, useState } from 'react';
import type { Attrs, ChoiceEffect } from '../../engine/types.ts';
import { AttrBars } from '../game/AttrBars.tsx';

interface LoadingScreenProps {
  text: string;
  subtext: string;
  /** 上一选项的效果(开局背景生成时尚无,为 null 则隐藏该面板)。 */
  lastApply?: { effects: ChoiceEffect; pointsGained: number } | null;
  /** 当前四维属性。 */
  attrs?: Attrs | null;
}

const ROTATING_MESSAGES = [
  '朝中有人正在议事...',
  '新的机遇正在酝酿...',
  '组织正在考察你的表现...',
  '官场暗流涌动...',
  '命运的天平正在倾斜...',
  '有人正在提起你的名字...',
  '一封密函正在路上...',
  '风声渐紧,局势未明...',
];

/** 为官之道格言(古今中外,每 6 秒轮换一条)。 */
const WISDOM_QUOTES: Array<{ text: string; source: string }> = [
  { text: '为政以德,譬如北辰,居其所而众星共之。', source: '孔子《论语》' },
  { text: '政者,正也。子帅以正,孰敢不正?', source: '孔子《论语》' },
  { text: '吏不畏吾严而畏吾廉,民不服吾能而服吾公。公生明,廉生威。', source: '明·年富《官箴》' },
  { text: '当官之法,唯有三事:曰清、曰慎、曰勤。', source: '南宋·吕本中《官箴》' },
  { text: '些小吾曹州县吏,一枝一叶总关情。', source: '清·郑板桥《潍县署中画竹》' },
  { text: '先天下之忧而忧,后天下之乐而乐。', source: '宋·范仲淹《岳阳楼记》' },
  { text: '祸患常积于忽微,而智勇多困于所溺。', source: '宋·欧阳修《五代史伶官传序》' },
  { text: '纸上得来终觉浅,绝知此事要躬行。', source: '宋·陆游《冬夜读书示子聿》' },
  { text: '不受曰廉,不污曰洁。', source: '东汉·王逸《楚辞章句》' },
  { text: '尔俸尔禄,民膏民脂;下民易虐,上天难欺。', source: '宋《戒石铭》' },
  { text: '千里之堤,溃于蚁穴。', source: '《韩非子·喻老》' },
  { text: '道虽迩,不行不至;事虽小,不为不成。', source: '《荀子·修身》' },
  { text: '治大国若烹小鲜。', source: '老子《道德经》' },
  { text: '水则载舟,水则覆舟。', source: '《荀子·王制》' },
  { text: '修学好古,实事求是。', source: '《汉书·河间献王传》' },
  { text: '权力导致腐败,绝对权力导致绝对腐败。', source: '阿克顿勋爵(英国)' },
  { text: '几乎所有人在逆境中都能坚持,但要想检验一个人的品格,就给他权力。', source: '亚伯拉罕·林肯(美国)' },
  { text: '伟大的代价是责任。', source: '温斯顿·丘吉尔(英国)' },
  { text: '做得好比说得好更有分量。', source: '本杰明·富兰克林(美国)' },
];

const ATTR_LABELS: Record<string, string> = {
  politics: '政治嗅觉',
  execute: '执行力',
  network: '人脉资源',
  integrity: '廉洁度',
};

const QUOTE_PERIOD_MS = 6000;

export function LoadingScreen({ text, subtext, lastApply, attrs }: LoadingScreenProps) {
  // 格言轮换:初始取自时钟,之后每 6 秒前进一条(取模回绕)。
  const [quoteIdx, setQuoteIdx] = useState(() => Math.floor(Date.now() / QUOTE_PERIOD_MS) % WISDOM_QUOTES.length);
  useEffect(() => {
    const t = setInterval(
      () => setQuoteIdx((i) => (i + 1) % WISDOM_QUOTES.length),
      QUOTE_PERIOD_MS,
    );
    return () => clearInterval(t);
  }, []);

  const quote = WISDOM_QUOTES[quoteIdx];
  const deltaRows = lastApply
    ? (Object.keys(ATTR_LABELS) as Array<keyof ChoiceEffect>)
        .filter((k) => (lastApply.effects[k] ?? 0) !== 0)
        .map((k) => ({ label: ATTR_LABELS[k], value: lastApply.effects[k] }))
    : [];

  return (
    <div id="screen-loading" className="screen">
      <div className="loading-orb" />
      <div className="loading-text">{text}</div>
      <div className="loading-subtext">{subtext || ROTATING_MESSAGES[Date.now() % ROTATING_MESSAGES.length]}</div>

      {lastApply ? (
        <div className="loading-panel" data-testid="loading-panel">
          <div className="loading-panel-title">上一步的收获</div>
          <div className="loading-deltas">
            {deltaRows.length > 0 ? (
              deltaRows.map((r) => (
                <span key={r.label} className={`loading-delta-chip ${r.value > 0 ? 'pos' : 'neg'}`}>
                  {r.label} {r.value > 0 ? `+${r.value}` : r.value}
                </span>
              ))
            ) : (
              <span className="loading-delta-chip">属性无变化</span>
            )}
            <span className="loading-delta-chip gold">政绩点 +{lastApply.pointsGained}</span>
          </div>
          {attrs ? (
            <>
              <div className="loading-panel-title" style={{ marginTop: 18 }}>当前属性</div>
              <div className="attrs-grid" data-testid="loading-attrs">
                <AttrBars attrs={attrs} />
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="loading-quote" data-testid="loading-quote" key={quoteIdx}>
        <div className="loading-quote-text">「{quote.text}」</div>
        <div className="loading-quote-source">—— {quote.source}</div>
      </div>
    </div>
  );
}
