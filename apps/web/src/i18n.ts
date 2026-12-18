import type { Level } from '@nama/engine';

export type Lang = 'en' | 'hi';
const D = {
  en: {
    tagline: 'Your whole train journey, looked after.',
    eyebrow: 'Connection watch for Indian Railways', lede: 'Add your ticket once. We watch every change of trains and tell you only when something changes.',
    points: ['Alerts only when the risk changes', 'Keeps working without network', 'A plan B ready if you miss a train'], or: 'or', spare: 'to spare', short: 'short',
    paste: 'Paste your ticket', pasteHint: 'Booking SMS, e-ticket text, or 10-digit PNRs. Paste several at once if you have them.',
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
    // trip flow: search, tickets, my trips, live (web-flow)
    navTrips: 'My trips', searchTitle: 'Search trains', searchSub: 'Direct trains and routes with one change, with how safe each change is.',
    from: 'From', to: 'To', date: 'Date', passengers: 'Passengers', cls: 'Class', stationPh: 'City or station code', swap: 'Swap stations',
    fewer: 'Fewer passengers', more: 'More passengers', clsNames: { SL: 'Sleeper', '3A': 'AC 3 tier', '2A': 'AC 2 tier' } as Record<string, string>,
    searchBtn: 'Search trains', searching: 'Searching…', pickStation: 'Pick both stations from the list.', noStations: 'No station found',
    direct: 'Direct trains', oneChange: 'With one change', noDirect: 'No direct train on this date.', noChange: 'No good route with one change.',
    trackTrip: 'Track this trip', fareOnIrctc: 'Fare on IRCTC', daysUnknown: 'Running days not known', notRunning: 'Does not run on this date',
    nextDay: 'next day', perPerson: (x: string) => `about ${x} per person`, forPeople: (n: number) => (n === 1 ? 'for 1 person' : `for ${n} people`),
    showAll: (n: number) => `Show all ${n}`, resultsFor: 'Trains on', changeTime: 'to change',
    addTickets: 'Add your tickets', addTicketsSub: 'One ticket or many. Trains that connect become one trip.',
    tabPaste: 'Paste', tabPhoto: 'Screenshot', tabTrain: 'Train no.',
    photoHint: 'A screenshot of your e-ticket. We read the PNR from it.', photoPick: 'Choose a screenshot', photoReading: 'Reading your ticket…',
    trainHint: 'No PNR yet? Add the train by its number and date.', trainNo: 'Train number', boardAt: 'Get on at', getOffAt: 'Get off at', addTrain: 'Add this train',
    orByNumber: 'Add it by train number instead', orByPnr: 'Add it by PNR instead',
    noTrips: 'No trips yet. Search for trains or add a ticket above.', pastTrips: 'Past trips', trainN: (n: number) => `Train ${n}`,
    splitHere: 'Split here', joinNext: 'Join with the next trip', startTracking: 'Start tracking', trackingOn: 'Tracking',
    trackingFrom: (w: string) => `Live checks start ${w}, 2 h before departure.`, open: 'Open', loading: 'Loading…', demoTag: 'Demo',
    schedSrc: { railkit: 'Current timetable', timetable2016: 'Old timetable (2016), check times', live: 'Live', demo: 'Sample data' } as Record<string, string>,
    details: 'Details', hideDetails: 'Hide details', optionsAt: (n: string) => `Options at ${n}`, gettingDown: 'Getting down',
    sample: 'sample', removeHere: 'Remove from this phone', notFound: 'This trip is no longer available.', checkTimes: 'Check times',
    noOnward: 'No trains found from the live source. Check IRCTC directly.', noBack: 'No return trains found from the live source.',
    noLive: 'No live data yet', cancelled: 'Cancelled',
  },
  hi: {
    tagline: 'आपकी पूरी रेल यात्रा, हमारी नज़र में।',
    eyebrow: 'भारतीय रेल के लिए कनेक्शन वॉच', lede: 'एक बार टिकट जोड़ें। हर ट्रेन बदलने पर हम नज़र रखते हैं और बदलाव होने पर ही बताते हैं।',
    points: ['जोखिम बदलने पर ही अलर्ट', 'बिना नेटवर्क भी चलता है', 'ट्रेन छूटे तो प्लान B तैयार'], or: 'या', spare: 'बचा', short: 'कम',
    paste: 'अपना टिकट पेस्ट करें', pasteHint: 'बुकिंग SMS, ई-टिकट, या 10 अंकों के PNR। कई हों तो एक साथ पेस्ट करें।',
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
    navTrips: 'मेरी यात्राएँ', searchTitle: 'ट्रेन खोजें', searchSub: 'सीधी ट्रेनें और एक बदलाव वाले रास्ते, हर बदलाव कितना सुरक्षित है, साथ में।',
    from: 'कहाँ से', to: 'कहाँ तक', date: 'तारीख़', passengers: 'यात्री', cls: 'क्लास', stationPh: 'शहर या स्टेशन कोड', swap: 'स्टेशन बदलें',
    fewer: 'कम यात्री', more: 'ज़्यादा यात्री', clsNames: { SL: 'स्लीपर', '3A': 'AC 3 टियर', '2A': 'AC 2 टियर' } as Record<string, string>,
    searchBtn: 'ट्रेन खोजें', searching: 'खोज रहे हैं…', pickStation: 'दोनों स्टेशन सूची से चुनें।', noStations: 'कोई स्टेशन नहीं मिला',
    direct: 'सीधी ट्रेनें', oneChange: 'एक बदलाव के साथ', noDirect: 'इस तारीख़ को कोई सीधी ट्रेन नहीं।', noChange: 'एक बदलाव वाला कोई अच्छा रास्ता नहीं मिला।',
    trackTrip: 'यह यात्रा ट्रैक करें', fareOnIrctc: 'किराया IRCTC पर', daysUnknown: 'चलने के दिन पता नहीं', notRunning: 'इस तारीख़ को नहीं चलती',
    nextDay: 'अगले दिन', perPerson: (x: string) => `प्रति व्यक्ति लगभग ${x}`, forPeople: (n: number) => `${n} यात्री के लिए`,
    showAll: (n: number) => `सभी ${n} दिखाएँ`, resultsFor: 'ट्रेनें', changeTime: 'बदलने का समय',
    addTickets: 'अपने टिकट जोड़ें', addTicketsSub: 'एक या कई टिकट। जुड़ने वाली ट्रेनें एक यात्रा बनती हैं।',
    tabPaste: 'पेस्ट', tabPhoto: 'स्क्रीनशॉट', tabTrain: 'ट्रेन नंबर',
    photoHint: 'अपने ई-टिकट का स्क्रीनशॉट। हम उसमें से PNR पढ़ते हैं।', photoPick: 'स्क्रीनशॉट चुनें', photoReading: 'टिकट पढ़ रहे हैं…',
    trainHint: 'अभी PNR नहीं? ट्रेन नंबर और तारीख़ से जोड़ें।', trainNo: 'ट्रेन नंबर', boardAt: 'कहाँ चढ़ेंगे', getOffAt: 'कहाँ उतरेंगे', addTrain: 'यह ट्रेन जोड़ें',
    orByNumber: 'ट्रेन नंबर से जोड़ें', orByPnr: 'PNR से जोड़ें',
    noTrips: 'अभी कोई यात्रा नहीं। ऊपर ट्रेन खोजें या टिकट जोड़ें।', pastTrips: 'पिछली यात्राएँ', trainN: (n: number) => `ट्रेन ${n}`,
    splitHere: 'यहाँ अलग करें', joinNext: 'अगली यात्रा से जोड़ें', startTracking: 'ट्रैकिंग शुरू करें', trackingOn: 'ट्रैकिंग चालू',
    trackingFrom: (w: string) => `लाइव जाँच ${w} से, रवानगी से 2 घंटे पहले।`, open: 'खोलें', loading: 'लोड हो रहा है…', demoTag: 'डेमो',
    schedSrc: { railkit: 'मौजूदा टाइमटेबल', timetable2016: 'पुराना टाइमटेबल (2016), समय जाँच लें', live: 'लाइव', demo: 'नमूना डेटा' } as Record<string, string>,
    details: 'विवरण', hideDetails: 'विवरण छिपाएँ', optionsAt: (n: string) => `${n} पर विकल्प`, gettingDown: 'उतरना है',
    sample: 'नमूना', removeHere: 'इस फ़ोन से हटाएँ', notFound: 'यह यात्रा अब उपलब्ध नहीं है।', checkTimes: 'समय जाँच लें',
    noOnward: 'लाइव स्रोत से कोई ट्रेन नहीं मिली। सीधे IRCTC पर देखें।', noBack: 'लाइव स्रोत से वापसी की कोई ट्रेन नहीं मिली।',
    noLive: 'लाइव जानकारी अभी नहीं', cancelled: 'रद्द',
  },
};
export type Dict = typeof D.en;
/** Compile-time check: Hindi has every English key with the same type. */
const ALL: Record<Lang, Dict> = D;
export const dict = (l: Lang): Dict => ALL[l];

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
