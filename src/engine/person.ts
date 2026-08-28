/**
 * 叙事人称校验 —— 主角必须以第二人称「你」出现在事件叙述里。
 *
 * 背景(E7,2026-08-28):真 GLM 6 局 144 事件扫描实测 12.5%(18/144)的
 * 【事件描述】全程无「你」——glm-4-flash 会把主角当小说人物写:
 *   - 起名第三人称:「小陈接到任务…他在收集资料时发现…」
 *   - 职务第三人称:「府办副主任坐在会议桌的主位…」
 *   - 第一人称自述:「今天,我作为综合科科员…」
 * 且幕内「自然承接上一事件」会把漂移文风传染给后续步骤(府办一局 24 步
 * 漂了 8 步)。修复双层:提示词硬规则(供给端)+ 本校验挂入 gameEngine
 * 重试管线(校验端,失败携 avoidNote 重试,耗尽则放行并记修复)。
 *
 * 口径(与 scripts/person-scan.py 对齐,误报实测 0/144):
 *   规则1 剥离引语后「你/您」出现 0 次 → 拦截(引语里的「你」是 NPC 对玩家
 *        说话,不能证明叙述视角);
 *   规则2 剥离引语与机构性「我局/我市」等后,「我」≥2 次且多于「你」→
 *        拦截(第一人称混述)。NPC 对白中的「我」在引号内,已被剥离。
 */

/** 引语(直述对话/引文):里面的你我都是人物口吻,不代表叙述视角。 */
const QUOTE_RE = /["“‘「『][^"”’」』]*["”’」』]/g;
/** 机构性第一人称:文件用语「经我局研究」「我院」等,非主角自述
 *  (reviewer P4:院/所/队/司/组在法院/派出所/公司语境真实会出)。 */
const WO_RE = /我(?!们|国|市|省|县|局|部|委|办|校|军|团|区|厅|处|科|院|所|队|司|组)/g;
const NI_RE = /[你您]/g;

export interface PersonCheck {
  ok: boolean;
  reason: string;
}

export function checkNarrativePerson(desc: string): PersonCheck {
  const narration = desc.replace(QUOTE_RE, '');
  const niCount = (narration.match(NI_RE) || []).length;
  if (niCount === 0) {
    return {
      ok: false,
      reason: '叙述全程没有用「你」称呼主角(第三人称或第一人称漂移)',
    };
  }
  const woCount = (narration.match(WO_RE) || []).length;
  if (woCount >= 2 && woCount > niCount) {
    return { ok: false, reason: '叙述以「我」自述为主(第一人称混述)' };
  }
  return { ok: true, reason: '' };
}
