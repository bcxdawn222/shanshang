import type { Db } from '../payments/types.ts';
import { spreadsheetXml } from '../lib/stats.js';

const LABELS = { hot: '热门推荐', male: '男装', female: '女装', kid: '童装', ai: 'AI推荐', fun: '趣味穿搭' };
interface EventGroup {
  garmentId: number; title: string; imageKey: string; gender: string; category: string | null;
  sourceKey: string; tryonCount: number; clickCount: number; deletedAt: number | null;
}
export function categoryReport(db: Db, merchantId: number, from: string, to: string) {
  const rows = db.prepare<EventGroup>(`SELECT e.garment_id garmentId,g.title,g.image_key imageKey,g.gender,
    d.name category,e.source_key sourceKey,g.deleted_at deletedAt,
    SUM(CASE WHEN e.type='tryon_start' THEN 1 ELSE 0 END) tryonCount,
    SUM(CASE WHEN e.type='garment_click' THEN 1 ELSE 0 END) clickCount
    FROM event e JOIN garment g ON g.id=e.garment_id LEFT JOIN dict_item d ON d.id=g.category_id
    WHERE e.merchant_id=? AND e.day BETWEEN ? AND ? AND e.counted=1 AND e.type IN ('tryon_start','garment_click')
    GROUP BY e.garment_id,e.source_key ORDER BY tryonCount DESC,e.garment_id`).all(merchantId, from, to);
  const groups = Object.entries(LABELS).map(([key, label]) => {
    const matching = rows.filter(row => ['male', 'female', 'kid'].includes(key) ? row.gender === key : row.sourceKey === key);
    const merged = new Map<number, EventGroup>();
    for (const row of matching) {
      const prev = merged.get(row.garmentId);
      if (prev) { prev.tryonCount += row.tryonCount; prev.clickCount += row.clickCount; }
      else merged.set(row.garmentId, { ...row });
    }
    const total = matching.reduce((sum, row) => sum + row.tryonCount, 0);
    return { key, label, count: total, items: [...merged.values()].sort((a, b) => b.tryonCount - a.tryonCount).map(row => ({
      garmentId: row.garmentId, title: row.title, imagePath: row.deletedAt ? '' : `media/${row.imageKey}`,
      gender: row.gender, category: row.category ?? '', deleted: row.deletedAt !== null,
      tryonCount: row.tryonCount, clickCount: row.clickCount, share: total ? row.tryonCount / total : 0,
    })) };
  });
  const hours = db.prepare<{ hour: number; value: number }>(`SELECT
    CAST(strftime('%H',ts/1000,'unixepoch','+8 hours') AS INTEGER) hour,COUNT(*) value FROM event
    WHERE merchant_id=? AND day BETWEEN ? AND ? AND type='tryon_start' AND counted=1 GROUP BY hour`)
    .all(merchantId, from, to);
  const days = db.prepare<{ day: string; tryonCount: number }>(`SELECT day,SUM(tryon_count) tryonCount FROM stat_daily
    WHERE merchant_id=? AND day BETWEEN ? AND ? GROUP BY day`).all(merchantId, from, to);
  const daily: { day: string; tryonCount: number }[] = [];
  for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86400000) {
    const day = new Date(at).toISOString().slice(0, 10);
    daily.push({ day, tryonCount: days.find(row => row.day === day)?.tryonCount ?? 0 });
  }
  return { range: { from, to }, groups, daily,
    hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, value: hours.find(row => row.hour === hour)?.value ?? 0 })) };
}
export function categoryWorkbook(report: ReturnType<typeof categoryReport>) {
  return spreadsheetXml([
    { name: '分类汇总', header: ['分类', '试穿次数'], rows: report.groups.map(g => [g.label, g.count]) },
    { name: '分类明细', header: ['分类', '款式ID', '款式名', '品类', '试穿次数', '点击次数', '占比'],
      rows: report.groups.flatMap(g => g.items.map(item => [g.label, item.garmentId, item.title, item.category,
        item.tryonCount, item.clickCount, `${(item.share * 100).toFixed(1)}%`])) },
    { name: '每日趋势', header: ['日期', '试穿次数'], rows: report.daily.map(day => [day.day, day.tryonCount]) },
    { name: '时段分布', header: ['北京时间（小时）', '试穿开始次数'], rows: report.hourly.map(hour => [hour.hour, hour.value]) },
  ]);
}
