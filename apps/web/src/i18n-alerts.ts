import type { Lang } from './i18n';

/** Labels for the Alerts tab and the Account tab (settings), English and Hindi. */
const en = {
  latest: 'Latest alerts', latestSub: 'Only when a level changes, or your station is coming.',
  noAlerts: 'No alerts yet. We tell you only when something changes.',
  noTrips: 'No trips yet. Add a ticket or search trains to get alerts.', findTrains: 'Search trains',
  loading: 'Loading your trips…', loadFailed: 'Could not load this trip. Check your network.',
  perTrip: 'Reminders for each trip', perTripSub: 'Each trip has its own switches. A new trip starts with them off.',
  openTrip: 'Open trip', sample: 'Sample', ended: 'Trip over',
  pushTitle: 'Trip alerts', pushOn: 'Alerts are on for this trip on this phone.', pushOff: 'Notifications on this phone when a level changes.',
  pushInstall: 'Add Nama Rail to your home screen for alerts',
  settings: 'Settings', keepOn: 'Keep the screen on while tracking', keepOnSub: 'A locked phone or a closed app pauses tracking.',
  offlineTitle: 'Offline save', offlineSub: 'Times and the map along the route are saved by themselves when you open a trip.',
  offlineCount: (n: number) => (n === 1 ? 'Map saved for 1 trip on this phone.' : `Maps saved for ${n} trips on this phone.`),
  offlineNone: 'No map saved yet: open a trip while online.',
  privacyData: 'Privacy and your data', privacySub: 'What we keep, for how long, and who helps us.', open: 'Open',
  profile: 'Profile', mobile: 'Mobile number', email: 'Email',
};
export type AlertsDict = typeof en;
const hi: AlertsDict = {
  latest: 'हाल के अलर्ट', latestSub: 'सिर्फ़ तब, जब स्तर बदले या आपका स्टेशन आने वाला हो।',
  noAlerts: 'अभी कोई अलर्ट नहीं। कुछ बदलने पर ही हम बताते हैं।',
  noTrips: 'अभी कोई यात्रा नहीं। अलर्ट के लिए टिकट जोड़ें या ट्रेन खोजें।', findTrains: 'ट्रेन खोजें',
  loading: 'आपकी यात्राएँ लोड हो रही हैं…', loadFailed: 'यह यात्रा लोड नहीं हुई। नेटवर्क जाँचें।',
  perTrip: 'हर यात्रा के रिमाइंडर', perTripSub: 'हर यात्रा के अपने स्विच हैं। नई यात्रा में ये बंद रहते हैं।',
  openTrip: 'यात्रा खोलें', sample: 'नमूना', ended: 'यात्रा पूरी',
  pushTitle: 'यात्रा अलर्ट', pushOn: 'इस फ़ोन पर इस यात्रा के अलर्ट चालू हैं।', pushOff: 'स्तर बदलने पर इस फ़ोन पर सूचना।',
  pushInstall: 'अलर्ट के लिए Nama Rail को होम स्क्रीन पर जोड़ें',
  settings: 'सेटिंग', keepOn: 'ट्रैक करते समय स्क्रीन चालू रखें', keepOnSub: 'फ़ोन लॉक होने या ऐप बंद होने पर ट्रैकिंग रुक जाती है।',
  offlineTitle: 'ऑफ़लाइन सेव', offlineSub: 'यात्रा खोलने पर समय और रास्ते का नक्शा अपने आप सेव हो जाते हैं।',
  offlineCount: (n: number) => `इस फ़ोन पर ${n} यात्रा का नक्शा सेव है।`,
  offlineNone: 'अभी कोई नक्शा सेव नहीं: ऑनलाइन रहते हुए कोई यात्रा खोलें।',
  privacyData: 'प्राइवेसी और आपका डेटा', privacySub: 'हम क्या रखते हैं, कितने समय तक, और कौन मदद करता है।', open: 'खोलें',
  profile: 'प्रोफ़ाइल', mobile: 'मोबाइल नंबर', email: 'ईमेल',
};
export const alertsText = (lang: Lang): AlertsDict => (lang === 'hi' ? hi : en);
