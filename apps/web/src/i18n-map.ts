// Strings for the map's follow button and the "Next station" card under it (part 3: map), English and Hindi.
// Kept apart from i18n.ts so parallel web units do not edit the same block.
import type { Lang } from './i18n';

const D = {
  en: {
    nextStation: 'Next station', live: 'Live', estimate: 'Estimate', getDownHere: 'Get down here',
    km: (km: number) => (km < 1 ? 'under 1 km' : `${Math.round(km)} km`),
    expected: (at: string) => `expected ${at}`, then: (name: string) => `then ${name}`,
    passing: (name: string, km: string) => `Passes ${name} without stopping in ${km}`,
    platform: (no: string) => `Platform ${no}`, platformTt: (no: string) => `Platform ${no} (timetable)`,
    stopFollow: 'Stop following', recentre: 'Re-centre',
  },
  hi: {
    nextStation: 'अगला स्टेशन', live: 'लाइव', estimate: 'अनुमान', getDownHere: 'यहाँ उतरें',
    km: (km: number) => (km < 1 ? '1 किमी से कम' : `${Math.round(km)} किमी`),
    expected: (at: string) => `अनुमानित ${at}`, then: (name: string) => `फिर ${name}`,
    passing: (name: string, km: string) => `${km} में बिना रुके ${name} से गुज़रेगी`,
    platform: (no: string) => `प्लेटफ़ॉर्म ${no}`, platformTt: (no: string) => `प्लेटफ़ॉर्म ${no} (टाइमटेबल)`,
    stopFollow: 'ट्रेन के साथ चलना बंद', recentre: 'फिर ट्रेन पर लाएँ',
  },
};
export type MapDict = typeof D.en;
/** Compile-time check: Hindi has every English key with the same type. */
const ALL: Record<Lang, MapDict> = D;
export const mapText = (l: Lang): MapDict => ALL[l];
