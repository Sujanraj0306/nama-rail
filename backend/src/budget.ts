/**
 * RailKit call budget. Every SDK call is counted per IST day and per IST month in DynamoDB (atomic ADD).
 * At 90% of the plan's monthly limit we stop calling; callers fall back to cache or timetable with an honest note.
 */
import { get, incr } from './db';

const PK = 'RAILKIT';
const istDate = (t: number) => new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10);

export const monthlyLimit = () => Number(process.env.RAILKIT_MONTHLY_LIMIT) || 20000;
/** Calls allowed per month: 90% of the plan, the rest is headroom for retries and probes. */
export const monthlyCap = () => Math.floor(monthlyLimit() * 0.9);

/** Calls allowed per IST day (RAILKIT_DAILY_LIMIT, else a tenth of the month): one bad day cannot use up the month. */
export const dailyCap = () => Number(process.env.RAILKIT_DAILY_LIMIT) || Math.max(Math.ceil(monthlyCap() / 10), Math.min(monthlyCap(), 100));
/** Station lookups by code or name: anyone can start one by typing, so they get their own small daily share. */
export const STATION_LOOKUPS_PER_DAY = 200;

/** Reserve one call. Returns the month's count including this call, or null when the day's or month's budget is used up. */
export async function takeCall(now = Date.now()): Promise<number | null> {
  const d = istDate(now);
  if ((await incr(PK, `D#${d}`, { below: dailyCap(), ttl: Math.floor(now / 1000) + 40 * 86400 })) === null) return null;
  return incr(PK, `M#${d.slice(0, 7)}`, { below: monthlyCap(), ttl: Math.floor(now / 1000) + 400 * 86400 });
}

/** Reserve one station lookup for today (on top of takeCall). False when today's share is used up. */
export async function takeStationLookup(now = Date.now()): Promise<boolean> {
  return (await incr(PK, `S#${istDate(now)}`, { below: STATION_LOOKUPS_PER_DAY, ttl: Math.floor(now / 1000) + 3 * 86400 })) !== null;
}

export async function usage(now = Date.now()) {
  const d = istDate(now);
  const [m, day] = await Promise.all([get<{ n: number }>(PK, `M#${d.slice(0, 7)}`), get<{ n: number }>(PK, `D#${d}`)]);
  return { month: m?.n ?? 0, day: day?.n ?? 0, limit: monthlyLimit(), cap: monthlyCap() };
}
