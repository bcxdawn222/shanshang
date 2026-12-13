import { HttpError } from '../lib/http.js';
import { shanghaiDay } from '../lib/stats.js';
import type { Subscription } from './types.ts';

const DAY = 86400000;
export const dayString = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function dayTime(day: string): number {
  const value = Date.parse(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(value) || dayString(value) !== day)
    throw new HttpError(400, 'BAD_REQUEST', '日期格式不正确，应为 YYYY-MM-DD');
  return value;
}
export const shiftDay = (day: string, offset: number) => dayString(dayTime(day) + offset * DAY);
export const daysBetween = (from: string, to: string) => Math.round((dayTime(to) - dayTime(from)) / DAY);

export function endDay(start: string, months: number): string {
  const at = new Date(dayTime(start));
  const target = new Date(at);
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const last = new Date(target);
  last.setUTCMonth(last.getUTCMonth() + 1);
  last.setUTCDate(0);
  target.setUTCDate(Math.min(at.getUTCDate(), last.getUTCDate()));
  const result = dayString(target.getTime());
  dayTime(result);
  return result;
}

/** 每日金额取累计整数分的差值，任意周期总和严格等于录入金额。 */
export function allocated(subscription: Subscription, completedDays: number): number {
  const total = daysBetween(subscription.startDay, subscription.endDay);
  const elapsed = Math.min(total, Math.max(0, completedDays));
  return Math.floor(subscription.amountFen * elapsed / total);
}
export function subscriptionCost(subscription: Subscription, now: number) {
  const totalDays = daysBetween(subscription.startDay, subscription.endDay);
  const elapsedDays = Math.min(totalDays, Math.max(0, daysBetween(subscription.startDay, shanghaiDay(now))));
  const consumedFen = allocated(subscription, elapsedDays);
  return {
    totalFen: subscription.amountFen, monthlyAverageFen: subscription.amountFen / subscription.cycleMonths,
    dailyAverageFen: subscription.amountFen / totalDays, totalDays, elapsedDays,
    remainingDays: totalDays - elapsedDays, consumedFen, remainingFen: subscription.amountFen - consumedFen,
  };
}
