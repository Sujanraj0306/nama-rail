/**
 * RailKit call budget. Every SDK call is counted per IST day and per IST month in DynamoDB (atomic ADD).
 * At 90% of the plan's monthly limit we stop calling; callers fall back to cache or timetable with an honest note.
 */
import { get, incr } from './db';

const PK = 'RAILKIT';
const istDate = (t: number) => new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10);

export const monthlyLimit = () => Number(process.env.RAILKIT_MONTHLY_LIMIT) || 10000;
/** Calls allowed per month: 90% of the plan, the rest is headroom for retries and probes. */
export const monthlyCap = () => Math.floor(monthlyLimit() * 0.9);

/** Reserve one call. Returns the month's count including this call, or null when the budget is used up. */
export async function takeCall(now = Date.now()): Promise<number | null> {
  const d = istDate(now);
  const month = await incr(PK, `M#${d.slice(0, 7)}`, { below: monthlyCap(), ttl: Math.floor(now / 1000) + 400 * 86400 });
  if (month === null) return null;
  await incr(PK, `D#${d}`, { ttl: Math.floor(now / 1000) + 40 * 86400 });
  return month;
}

export async function usage(now = Date.now()) {
  const d = istDate(now);
  const [m, day] = await Promise.all([get<{ n: number }>(PK, `M#${d.slice(0, 7)}`), get<{ n: number }>(PK, `D#${d}`)]);
  return { month: m?.n ?? 0, day: day?.n ?? 0, limit: monthlyLimit(), cap: monthlyCap() };
}
