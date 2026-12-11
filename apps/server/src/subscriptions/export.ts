import { spreadsheetXml } from '../lib/stats.js';
import type { EffectReport } from './types.ts';

export function effectWorkbook(report: EffectReport): string {
  const { subscription: s, cost, measurement: m, coverage: c, totals: t } = report;
  const money = (fen: number | null) => fen === null ? '—' : Number((fen / 100).toFixed(4));
  const rate = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(2)}%`;
  return spreadsheetXml([
    { name: '口径与周期', header: ['项目', '内容'], rows: [
      ['来源', '商户自填成本，不是收款凭据；不扣积分或钱包'],
      ['周期', `${s.startDay} 至 ${s.endDay}（结束日不含，北京时间）`],
      ['录入总额（元）', money(s.amountFen)], ['月均（元）', money(cost.monthlyAverageFen)],
      ['日均（元）', money(cost.dailyAverageFen)], ['已分摊（元）', money(cost.consumedFen)],
      ['剩余（元）', money(cost.remainingFen)], ['曝光说明', m.warning],
      ['当前在架款', c.currentDisplayGarments], ['查询期间已曝光的当前在架款', c.exposedDisplayGarments],
      ['当前在架款曝光覆盖率', rate(c.rate)],
      ['范围', report.range ? `${report.range.from} 至 ${report.range.to}` : '无交集'],
      ['核销说明', '按核销发生日统计，不代表同日曝光转化或销售利润'],
    ] },
    { name: '完整日汇总', header: ['费用（元）', '有曝光采集的费用（元）', '曝光', '原始点击', '有点击曝光', '点击率', '核销件数',
      '单次曝光成本（元）', '单次点击成本（元）', '单件核销成本（元）'], rows: [[
      money(t.costFen), money(t.exposureCostFen), t.impressions ?? '未采集', t.clicks, t.clickedImpressions ?? '未采集',
      rate(t.ctr), t.redeems, money(t.costPerImpressionFen), money(t.costPerClickFen), money(t.costPerRedeemFen),
    ]] },
    { name: '每日对照', header: ['日期', '日结状态', '预计费用（元）', '已分摊费用（元）', '累计已分摊（元）', '剩余（元）',
      '曝光', '原始点击', '有点击曝光', '点击率', '核销件数', '单次曝光成本（元）', '单次点击成本（元）', '单件核销成本（元）'],
      rows: report.daily.map(d => [d.day, d.closed ? '已结日' : '今日未结日', money(d.plannedCostFen), money(d.costFen),
        money(d.consumedFen), money(d.remainingFen), d.impressions ?? '未采集', d.clicks, d.clickedImpressions ?? '未采集',
        rate(d.ctr), d.redeems, money(d.costPerImpressionFen), money(d.costPerClickFen), money(d.costPerRedeemFen)]) },
  ]);
}
