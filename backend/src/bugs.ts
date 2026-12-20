/**
 * Bug reports from the app (POST /api/bugs). Kept 90 days in the table (pk BUG#<yyyy-mm>, sk <iso time>#<id>) for the team
 * to read with scripts/list-bugs.sh. The log line carries the id and the page path only: never the text, the contact
 * or the screenshot. A trip address in the page path is cut ( /t/<token> -> /t/… ): the token can change the trip.
 */
import { randomBytes } from 'node:crypto';
import { put } from './db';
import { UserError } from './errors';

export const BUG_KEEP_DAYS = 90;
/** a shrunk screenshot (the app sends a JPEG under ~250 KB); DynamoDB items stop at 400 KB */
const MAX_IMAGE = 300_000;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '');
/** /t/<token>, /f/<token> and ?token-like query values are cut from paths and error texts */
export const scrubPath = (s: string) => s.replace(/\/(t|f)\/[A-Za-z0-9]{6,}/g, '/$1/…').replace(/([?&](?:token|t|f)=)[^&#\s]+/g, '$1…');

export interface BugReport { id: string; at: number; what: string; steps?: string; contact?: string; page: string; version?: string; ua?: string; lang?: string; error?: string; image?: string }

/** Validates and stores a report; returns its id. Throws UserError (400) on bad input. */
export async function saveBug(body: any, now = Date.now()): Promise<string> {
  const what = str(body?.what, 2000);
  if (what.length < 5) throw new UserError('Tell us what happened (a few words are enough).');
  const contact = str(body?.contact, 120);
  if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact)) throw new UserError('The email address does not look right.');
  const image = typeof body?.image === 'string' && body.image ? body.image : '';
  if (image && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > MAX_IMAGE)) throw new UserError('The screenshot is too large or not a picture.');
  const id = randomBytes(5).toString('hex');
  const r: BugReport = {
    id, at: now, what, page: scrubPath(str(body?.page, 300)) || '/',
    ...(str(body?.steps, 2000) ? { steps: str(body.steps, 2000) } : {}),
    ...(contact ? { contact } : {}),
    ...(str(body?.version, 40) ? { version: str(body.version, 40) } : {}),
    ...(str(body?.ua, 300) ? { ua: str(body.ua, 300) } : {}),
    ...(body?.lang === 'hi' || body?.lang === 'en' ? { lang: body.lang } : {}),
    ...(str(body?.error, 2000) ? { error: scrubPath(str(body.error, 2000)) } : {}),
    ...(image ? { image } : {}),
  };
  const iso = new Date(now).toISOString();
  await put({ pk: `BUG#${iso.slice(0, 7)}`, sk: `${iso}#${id}`, ...r, ttl: Math.floor(now / 1000) + BUG_KEEP_DAYS * 86400 });
  console.log('bug', id, r.page, r.error ? 'with-error' : '', image ? 'with-image' : '');
  return id;
}
