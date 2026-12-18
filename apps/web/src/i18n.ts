import type { Level } from '@nama/engine';

export type Lang = 'en' | 'hi';
const D = {
  en: {
    tagline: 'Your whole train journey, looked after.',
    eyebrow: 'Connection watch for Indian Railways', lede: 'Add your ticket once. We watch every change of trains and tell you only when something changes.',
    points: ['Alerts only when the risk changes', 'Keeps working without network', 'A plan B ready if you miss a train'], or: 'or', spare: 'to spare', short: 'short',
    paste: 'Paste your ticket', pasteHint: 'Booking SMS, e-ticket text, or just the 10-digit PNR',
    addTrip: 'Watch my trip', demo: 'Try a demo trip', demoHint: 'Replays a real-feeling foggy night, 30× faster',
    whole: 'Is this your whole trip?', wholeSub: 'Or do you change trains on the way?', yesWhole: 'That is my whole trip', change: 'I change trains',
    addNext: 'Add the next train', myTrips: 'Your trips', connAt: 'Connection at', options: 'See my options', alerts: 'Turn on alerts',
    alertsOn: 'Alerts are on', share: 'Share with family', copied: 'Link copied', whatsapp: 'Ask on WhatsApp', help: 'Help others on this train',
    helpSub: "Shares the train's position, never yours", offline: 'No network. Showing an estimate from your GPS and the saved timetable.',
    stale: 'Last update', minAgo: 'min ago', source: { feed: 'Railway feed', crowd: 'Passengers on board', gps: 'Your phone GPS', estimate: 'Estimate' },
    continue: 'Continue my journey', goBack: 'Go back', stay: 'Stay the night', refund: 'Get my money back', decideBy: 'Decide by',
    leaveToday: 'Leave today', leaveTomorrow: 'Leave tomorrow', book: 'Book on IRCTC', retiring: 'Station retiring room', hotels: 'Hotels near the station',
    fileWithin: 'File your refund within', calendar: 'Add to calendar', record: 'Track record', review: 'How was this train?', thanks: 'Thanks for rating',
    demoBadge: 'DEMO · sample data · 30× speed', remove: 'Remove', install: 'Add Nama Rail to your home screen for alerts',
    hotelsWait: 'Looking for hotels near the station. This can take a minute.', hotelsNone: 'No hotels found near this station on OpenStreetMap.',
    familyTitle: 'Shared journey · view only', planB: 'depends on plan B',
  },
  hi: {
    tagline: 'आपकी पूरी रेल यात्रा, हमारी नज़र में।',
    eyebrow: 'भारतीय रेल के लिए कनेक्शन वॉच', lede: 'एक बार टिकट जोड़ें। हर ट्रेन बदलने पर हम नज़र रखते हैं और बदलाव होने पर ही बताते हैं।',
    points: ['जोखिम बदलने पर ही अलर्ट', 'बिना नेटवर्क भी चलता है', 'ट्रेन छूटे तो प्लान B तैयार'], or: 'या', spare: 'बचा', short: 'कम',
    paste: 'अपना टिकट पेस्ट करें', pasteHint: 'बुकिंग SMS, ई-टिकट, या 10 अंकों का PNR',
    addTrip: 'मेरी यात्रा देखें', demo: 'डेमो यात्रा देखें', demoHint: 'कोहरे वाली रात का डेमो, 30 गुना तेज़',
    whole: 'क्या यही पूरी यात्रा है?', wholeSub: 'या रास्ते में ट्रेन बदलनी है?', yesWhole: 'यही पूरी यात्रा है', change: 'ट्रेन बदलनी है',
    addNext: 'अगली ट्रेन जोड़ें', myTrips: 'आपकी यात्राएँ', connAt: 'कनेक्शन', options: 'मेरे विकल्प देखें', alerts: 'अलर्ट चालू करें',
    alertsOn: 'अलर्ट चालू हैं', share: 'परिवार से साझा करें', copied: 'लिंक कॉपी हुआ', whatsapp: 'WhatsApp पर पूछें', help: 'इस ट्रेन के यात्रियों की मदद करें',
    helpSub: 'ट्रेन की जगह साझा होती है, आपकी नहीं', offline: 'नेटवर्क नहीं है। GPS और सेव किए टाइमटेबल से अनुमान।',
    stale: 'आख़िरी अपडेट', minAgo: 'मिनट पहले', source: { feed: 'रेलवे फ़ीड', crowd: 'ट्रेन के यात्री', gps: 'आपका GPS', estimate: 'अनुमान' },
    continue: 'यात्रा जारी रखें', goBack: 'वापस जाएँ', stay: 'रात में रुकें', refund: 'पैसे वापस पाएँ', decideBy: 'फ़ैसला करें',
    leaveToday: 'आज जाएँ', leaveTomorrow: 'कल जाएँ', book: 'IRCTC पर बुक करें', retiring: 'स्टेशन रिटायरिंग रूम', hotels: 'स्टेशन के पास होटल',
    fileWithin: 'रिफ़ंड के लिए समय बचा', calendar: 'कैलेंडर में जोड़ें', record: 'समय का रिकॉर्ड', review: 'यह ट्रेन कैसी रही?', thanks: 'धन्यवाद',
    demoBadge: 'डेमो · नमूना डेटा · 30× गति', remove: 'हटाएँ', install: 'अलर्ट के लिए Nama Rail को होम स्क्रीन पर जोड़ें',
    hotelsWait: 'स्टेशन के पास होटल खोज रहे हैं। इसमें एक मिनट लग सकता है।', hotelsNone: 'OpenStreetMap पर इस स्टेशन के पास कोई होटल नहीं मिला।',
    familyTitle: 'साझा यात्रा · केवल देखें', planB: 'प्लान B पर निर्भर',
  },
};
export type Dict = typeof D.en;
export const dict = (l: Lang): Dict => D[l] as Dict;

export const LEVEL_UI: Record<Level, { color: string; tint: string; ink: string; en: string; hi: string; enLine: string; hiLine: string }> = {
  green: { color: '#16A34A', tint: '#EAF8EF', ink: '#0E7A3C', en: 'On track', hi: 'समय पर', enLine: 'You will make your connection.', hiLine: 'आपका कनेक्शन मिल जाएगा।' },
  amber: { color: '#D97706', tint: '#FFF5E0', ink: '#9A5200', en: 'Tight', hi: 'कम समय', enLine: 'The buffer is shrinking. We are watching.', hiLine: 'समय कम हो रहा है। हम नज़र रख रहे हैं।' },
  orange: { color: '#EA580C', tint: '#FFEFE6', ink: '#B43E08', en: 'At risk', hi: 'खतरे में', enLine: 'You are likely to miss it. See your options.', hiLine: 'कनेक्शन छूट सकता है। विकल्प देखें।' },
  red: { color: '#DC2626', tint: '#FEECEC', ink: '#B42318', en: 'Missed', hi: 'छूट गई', enLine: 'Connection gone. Here is the best way on.', hiLine: 'कनेक्शन छूट गया। आगे का रास्ता देखें।' },
};

export function time(t: number): string {
  return new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}
export function dayTime(t: number): string {
  return new Date(t).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}
export function mins(m: number): string {
  const s = m < 0 ? '−' : ''; m = Math.abs(Math.round(m));
  const h = Math.floor(m / 60), r = m % 60;
  return s + (h ? `${h} h ${r} min` : `${r} min`);
}
