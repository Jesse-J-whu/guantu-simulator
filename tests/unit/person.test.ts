import { describe, expect, it } from 'vitest';
import { checkNarrativePerson } from '../../src/engine/person.ts';

/**
 * 叙事人称校验(E7,用户反馈:游戏中主角有时被第三人称称呼)。
 * 样例取自真 GLM 6 局 144 事件扫描中实际出现的漂移形态。
 */
describe('叙事人称校验(E7:主角必须以「你」出现在叙述里)', () => {
  it('正常第二人称叙述放行', () => {
    const ok = checkNarrativePerson('凌晨一点,你接到值班电话:水库水位逼近警戒线。你翻出预案,手心出汗。');
    expect(ok.ok).toBe(true);
  });

  it('起名第三人称(真扫实测例:府办局)被拦截', () => {
    const bad = checkNarrativePerson('小陈接到任务后立刻赶往现场。他在收集资料时发现,台账与实际进度对不上,心中一沉。');
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain('第三人称');
  });

  it('职务第三人称指代主角被拦截', () => {
    const bad = checkNarrativePerson('府办副主任坐在会议桌的主位,环视全场。会议记录写到第三页,没有人愿意先表态。');
    expect(bad.ok).toBe(false);
  });

  it('第一人称自述(真扫实测例:委办局)被拦截', () => {
    const bad = checkNarrativePerson('今天,我作为综合科科员第一次列席班子会。我注意到,每位领导发言的顺序都别有深意。散会后我回到工位,你交给我的材料还摊在桌上。');
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain('第一人称');
  });

  it('引语里的「你」「我」是人物口吻,不计入叙述视角', () => {
    // NPC 对玩家说话 + 自称都在引号内——叙述本身是第二人称,必须放行。
    const ok = checkNarrativePerson('赵亚男把你请进办公室,泡了杯好茶:"我干了二十六年,有些经验想传给你。"你捧着茶杯,觉得另有深意。');
    expect(ok.ok).toBe(true);
  });

  it('机构性「我局/我市」不算主角自述', () => {
    const ok = checkNarrativePerson('文件要求我局一周内上报整改台账。你把任务拆成三块,分头去催。');
    expect(ok.ok).toBe(true);
  });

  it('机构性「我院/我所/我队/我司」不算主角自述(reviewer P4)', () => {
    const ok = checkNarrativePerson('判决书要求我院限期整改。你把任务拆成三块,分头去催。');
    expect(ok.ok).toBe(true);
  });

  it('「您」也算第二人称', () => {
    const ok = checkNarrativePerson('您面前的这份材料,明天就要报到省里。');
    expect(ok.ok).toBe(true);
  });

  it('纯场景无主角(真扫实测例:组织部局)被拦截', () => {
    const bad = checkNarrativePerson('会议室的空调嗡嗡作响。桌上摊着三份考察材料,茶杯里的水凉了又续,续了又凉。');
    expect(bad.ok).toBe(false);
  });
});
