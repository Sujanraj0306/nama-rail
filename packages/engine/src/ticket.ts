/**
 * Read a ticket's own details from pasted text: the IRCTC booking SMS and the e-ticket (PDF copied as text).
 * Regex only, deterministic: a field that is not in the text stays undefined, nothing is guessed. A trip can be built
 * from the result only when trainNo, date, from and to are all there (`complete`).
 */
import { currentCode } from './cities';

export interface TicketFields {
  pnr?: string;
  trainNo?: string;
  trainName?: string;
  /** journey date at the boarding station, YYYY-MM-DD */
  date?: string;
  /** boarding and get-down stations, current codes */
  from?: string;
  to?: string;
  /** departure from `from`, 'HH:MM' (IST), when the ticket gives it */
  dep?: string;
  /** arrival at `to`, 'HH:MM', and its date when the ticket gives them (e-ticket) */
  arr?: string;
  arrDate?: string;
  cls?: string;
}
export type CompleteTicket = TicketFields & { trainNo: string; date: string; from: string; to: string };
export const complete = (f: TicketFields | null | undefined): f is CompleteTicket => !!(f && f.trainNo && f.date && f.from && f.to && f.from !== f.to);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CLASSES = ['1A', '2A', '3A', '3E', 'SL', 'CC', 'EC', '2S', 'FC', 'EA', 'EV', 'VS'];
/** Short words in brackets that are not stations (quota and class codes). */
const NOT_STATION = new Set([...CLASSES, 'GN', 'TQ', 'PT', 'LD', 'SS', 'HP', 'DF', 'CK', 'PH', 'YU', 'RS', 'RAC', 'WL', 'CNF', 'GNWL', 'RLWL', 'PQWL', 'IRCTC', 'PNR', 'GST', 'INR', 'ERS']);

const valid = (y: number, m: number, d: number) => {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : undefined;
};
/** '19-12-26', '19/12/2026', '19-Dec-2026', '19 Dec 2026', '19Dec26' (SMS), 'Dec 19, 2026', '2026-12-19' -> 'YYYY-MM-DD' */
export function ticketDate(s: string): string | undefined {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/.exec(t);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[-\s]*([A-Za-z]{3})[A-Za-z]*\.?[-\s,]*(\d{2}|\d{4})\b/.exec(t);
  if (m) { const mo = MONTHS.indexOf(m[2].toLowerCase()); return mo < 0 ? undefined : valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], mo + 1, +m[1]); }
  m = /^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(t);
  if (m) { const mo = MONTHS.indexOf(m[1].toLowerCase()); return mo < 0 ? undefined : valid(+m[3], mo + 1, +m[2]); }
  return undefined;
}
const DATE = String.raw`(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-\s]?[A-Za-z]{3,9}\.?[-\s,]*\d{2,4}|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})`;
const TIME = String.raw`([01]?\d|2[0-3])[:.]([0-5]\d)`;
const hm = (h: string, m: string) => `${h.padStart(2, '0')}:${m}`;

/**
 * One ticket's details from text. `isStation` (optional) tells real station codes apart from other short words; without
 * it any 2-5 letter code is taken where the layout says a station stands.
 */
export function parseTicketText(text: string, isStation: (code: string) => boolean = () => true): TicketFields {
  const s = String(text ?? '').replace(/\r/g, '').slice(0, 20_000);
  const f: TicketFields = {};
  const stn = (c: string | undefined) => { if (!c) return undefined; const k = currentCode(c); return /^[A-Z]{1,5}$/.test(k) && !NOT_STATION.has(k) && isStation(k) ? k : undefined; };

  const pnr = /PNR\s*(?:No\.?|Number)?\s*[:\-.]?\s*(\d{10})\b/i.exec(s) ?? /\b(\d{10})\b/.exec(s);
  if (pnr) f.pnr = pnr[1];

  // train: "TRN:12676", "Train No: 12676", "Train No./Name 12676/KOVAI SF EXP", "12676/KOVAI SF EXP"
  const named = /\b(\d{5})\s*\/\s*([A-Z][A-Z0-9 .\-]{2,40}?)(?=\s{2,}|\n|\t|$|\s+(?:SECOND|SLEEPER|AC |THIRD|FIRST|CHAIR|EXEC|GENERAL|TATKAL|\())/m.exec(s);
  const trn = /\b(?:TRN|TRAIN(?:\s*(?:NO|NUMBER)\.?)?(?:\s*\/\s*NAME)?)\s*[:\-.#]?\s*(\d{5})\b/i.exec(s);
  if (trn) f.trainNo = trn[1];
  else if (named) f.trainNo = named[1];
  if (named && named[1] === f.trainNo) f.trainName = named[2].trim();

  // date at the boarding station: e-ticket "Departure* 15:15 19-Dec-2026" first, then DOJ / Date of Journey, then Start Date
  const depLine = new RegExp(String.raw`Departure\s*\*?\s*[:\-]?\s*${TIME}\s+${DATE}`, 'i').exec(s);
  const doj = new RegExp(String.raw`\b(?:DOJ|Date\s+of\s+Journey|Journey\s+Date|Dt)\s*[:\-.]?\s*${DATE}`, 'i').exec(s);
  const start = new RegExp(String.raw`Start\s+Date\s*\*?\s*[:\-]?\s*${DATE}`, 'i').exec(s);
  if (depLine) { f.dep = hm(depLine[1], depLine[2]); f.date = ticketDate(depLine[3]); }
  if (!f.date && doj) f.date = ticketDate(doj[1]);
  if (!f.date && start) f.date = ticketDate(start[1]);
  const arrLine = new RegExp(String.raw`Arrival\s*\*?\s*[:\-]?\s*${TIME}\s+${DATE}`, 'i').exec(s);
  if (arrLine) { f.arr = hm(arrLine[1], arrLine[2]); f.arrDate = ticketDate(arrLine[3]); }

  // departure time: "DP:15:15", "SCH DEP:15:15", "Dep 15:15", "TIME:15:15"
  if (!f.dep) {
    const dp = new RegExp(String.raw`\b(?:SCH\.?\s*DEP|DEP(?:ARTURE)?|DP|TIME)\s*\*?\s*[:\-.]?\s*${TIME}\b`, 'i').exec(s);
    if (dp) f.dep = hm(dp[1], dp[2]);
  }

  // class: "CLS:2S", "Class: SL", "SECOND SITTING (2S)", or a bare class token between commas in the SMS
  const cls = new RegExp(String.raw`(?:\bCLS|\bCLASS)\s*[:\-.]?\s*(${CLASSES.join('|')})\b`, 'i').exec(s)
    ?? new RegExp(String.raw`\((${CLASSES.join('|')})\)`).exec(s)
    ?? new RegExp(String.raw`(?:^|[,\s])(${CLASSES.join('|')})(?=,)`).exec(s);
  if (cls) f.cls = cls[1].toUpperCase();

  // stations. E-ticket labels ("Boarding At COIMBATORE JN (CBE)", "To ERODE JN (ED)", on one line or in columns), then
  // the SMS pair ("CBE-ED", "FROM-CBE TO-ED", "Frm CBE to ED"); "Boarding at CBE" names the boarding point.
  const board = /Boarding[ \t]+(?:At|Point|Stn|Station)[ \t]*[:\-]?[ \t]*(?:[A-Z][A-Za-z .]*?)?\(([A-Z]{1,5})\)/.exec(s) ?? /Boarding[ \t]+(?:[Aa][Tt]|[Pp]oint|POINT)[ \t]*[:\-]?[ \t]*([A-Z]{2,5})\b/.exec(s);
  const toLbl = /(?:^|\n|[ \t]{2,})(?:To|Reservation[ \t]+Upto|Destination)[ \t]*[:\-]?[ \t]*[A-Z][A-Za-z .]*?\(([A-Z]{1,5})\)/.exec(s);
  const fromLbl = /(?:Booked[ \t]+)?From[ \t]*[:\-]?[ \t]*[A-Z][A-Za-z .]*?\(([A-Z]{1,5})\)/.exec(s);
  const pair = /(?:FROM|FRM)\s*[:\-]?\s*([A-Z]{2,5})\s*[,\s]+TO\s*[:\-]?\s*([A-Z]{2,5})\b/i.exec(s);
  const dash = [...s.matchAll(/(?:^|[,\s:])([A-Z]{2,5})\s*-\s*([A-Z]{2,5})(?=[,\s.]|$)/g)].find((m) => stn(m[1]) && stn(m[2]));
  let from = stn(fromLbl?.[1]), to = stn(toLbl?.[1]);
  if (!from || !to) {
    // column layout: labels on one line, "NAME (CODE)" values under them in the same order (From, Boarding At, To)
    // (the first line with two or more station codes in brackets: never codes from the passenger table further down)
    for (const line of s.split('\n')) {
      const codes = [...line.matchAll(/\(([A-Z]{2,5})\)/g)].map((m) => stn(m[1])).filter((c): c is string => !!c);
      if (codes.length >= 2) { from ??= codes[0]; to ??= codes[codes.length - 1]; break; }
    }
  }
  if (!from && pair) from = stn(pair[1]);
  if (!to && pair) to = stn(pair[2]);
  if (!from && dash) from = stn(dash[1]);
  if (!to && dash) to = stn(dash[2]);
  const boarding = stn(board?.[1]);
  if (boarding) from = boarding;
  if (from) f.from = from;
  if (to && to !== from) f.to = to;
  return f;
}

/**
 * Every ticket in a paste: text with several PNRs is cut before each "PNR" so each SMS is read on its own. Tickets
 * without any of the four needed fields are left out.
 */
export function parseTickets(text: string, isStation?: (code: string) => boolean): CompleteTicket[] {
  const s = String(text ?? '');
  const starts = [...s.matchAll(/PNR\s*(?:No\.?|Number)?\s*[:\-.]?\s*\d{10}\b/gi)].map((m) => m.index!);
  const parts = starts.length > 1 ? starts.map((at, i) => s.slice(i === 0 ? 0 : at, starts[i + 1] ?? s.length)) : [s];
  const out: CompleteTicket[] = [];
  for (const p of parts) { const f = parseTicketText(p, isStation); if (complete(f) && !out.some((x) => x.pnr && x.pnr === f.pnr)) out.push(f); }
  return out.slice(0, 8);
}
