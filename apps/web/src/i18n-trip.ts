// Strings for the trip screen's train cards, change lines, reliability and map markers (g3-trip), English and Hindi.
// Kept apart from i18n.ts so parallel web units do not edit the same block.
import type { Lang } from './i18n';

const D = {
  en: {
    trains: 'Your trains', trainN: (n: number) => `Train ${n}`,
    onTime: 'On time', lateBy: (d: string) => `Late by ${d}`, earlyBy: (d: string) => `${d} early`, cancelled: 'Cancelled', noReading: 'No live reading yet',
    estimate: 'estimate', expected: (at: string) => `expected ${at}`,
    lastStn: (name: string) => `Last station: ${name}`, checked: (at: string) => `checked ${at}`,
    board: 'Board', getDown: 'Get down', platform: (no: string) => `Platform ${no}`, platformTt: (no: string) => `Platform ${no} (timetable)`,
    changeAt: (name: string) => `Change at ${name}`, toChange: (d: string) => `${d} to change`, arriveAfter: (d: string) => `arrive ${d} after it leaves`,
    onTimePct: (p: number) => `On time ${p}%`, avgLast: (d: string, n: number) => `average delay ${d}, last ${n} runs`,
    atStation: (name: string) => `at ${name}`, avgOver: (d: string, n: number) => `Average delay ${d} over ${n} runs (3 months)`,
    reliability: 'Reliability', sample: 'Sample', rating: (r: number) => `rated ${r} of 5`,
    claimTdr: 'Claim refund (TDR)',
    mapStart: 'Start', mapEnd: 'End', mapChange: 'Change',
  },
  hi: {
    trains: 'आपकी ट्रेनें', trainN: (n: number) => `ट्रेन ${n}`,
    onTime: 'समय पर', lateBy: (d: string) => `${d} देर से`, earlyBy: (d: string) => `${d} जल्दी`, cancelled: 'रद्द', noReading: 'अभी लाइव जानकारी नहीं',
    estimate: 'अनुमान', expected: (at: string) => `अनुमानित ${at}`,
    lastStn: (name: string) => `पिछला स्टेशन: ${name}`, checked: (at: string) => `${at} पर जाँचा`,
    board: 'चढ़ें', getDown: 'उतरें', platform: (no: string) => `प्लेटफ़ॉर्म ${no}`, platformTt: (no: string) => `प्लेटफ़ॉर्म ${no} (टाइमटेबल)`,
    changeAt: (name: string) => `${name} पर ट्रेन बदलें`, toChange: (d: string) => `बदलने के लिए ${d}`, arriveAfter: (d: string) => `अगली ट्रेन जाने के ${d} बाद पहुँचेंगे`,
    onTimePct: (p: number) => `${p}% बार समय पर`, avgLast: (d: string, n: number) => `औसत देरी ${d}, पिछली ${n} यात्राएँ`,
    atStation: (name: string) => `${name} पर`, avgOver: (d: string, n: number) => `पिछले 3 महीनों की ${n} यात्राओं में औसत देरी ${d}`,
    reliability: 'भरोसा', sample: 'नमूना', rating: (r: number) => `रेटिंग ${r}/5`,
    claimTdr: 'रिफ़ंड का दावा करें (TDR)',
    mapStart: 'शुरू', mapEnd: 'अंत', mapChange: 'बदलें',
  },
};
export type TripDict = typeof D.en;
/** Compile-time check: Hindi has every English key with the same type. */
const ALL: Record<Lang, TripDict> = D;
export const tripText = (l: Lang): TripDict => ALL[l];
