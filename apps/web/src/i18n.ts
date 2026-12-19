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
    addTickets: 'Add your tickets (PNR)', addTicketsSub: 'One ticket or many. Trains that connect become one trip.',
    tabPaste: 'Paste', tabPhoto: 'Screenshot', tabTrain: 'Train no.',
    photoHint: 'A screenshot of your e-ticket. We read the PNR from it.', photoPick: 'Choose a screenshot', photoReading: 'Reading your ticket…',
    trainHint: 'No PNR yet? Add the train by its number and date.', trainNo: 'Train number', boardAt: 'Get on at', getOffAt: 'Get off at', addTrain: 'Add this train',
    orByNumber: 'Add it by train number instead', orByPnr: 'Add it by PNR instead',
    noTrips: 'No trips yet. Add your tickets or search for trains on the home page.', pastTrips: 'Past trips', trainN: (n: number) => `Train ${n}`,
    splitHere: 'Split here', joinNext: 'Join with the next trip', startTracking: 'Start tracking', trackingOn: 'Tracking',
    trackingFrom: (w: string) => `Live checks start ${w}, 2 h before departure.`, open: 'Open', loading: 'Loading…', demoTag: 'Demo',
    schedSrc: { railkit: 'Current timetable', timetable2016: 'Old timetable (2016), check times', live: 'Live', demo: 'Sample data' } as Record<string, string>,
    details: 'Details', hideDetails: 'Hide details', optionsAt: (n: string) => `Options at ${n}`, gettingDown: 'Getting down',
    sample: 'sample', removeHere: 'Remove from this phone', notFound: 'This trip is no longer available.', checkTimes: 'Check times',
    noOnward: 'No trains found from the live source. Check IRCTC directly.', noBack: 'No return trains found from the live source.',
    noLive: 'No live data yet', cancelled: 'Cancelled',
    retiringSub: 'Inside the station · booked with your PNR', walk: (m: number, min: number) => `${m} m · ${min} min walk`, priceOn: 'Price on Booking.com',
    refundFrom: "3 h from the first train's arrival", tdrBtn: 'IRCTC refund (TDR)',
    refundLinkNote: "This refund needs the two PNRs to be linked as a connecting journey on IRCTC. Tickets from some third-party apps can't use this reason.",
    refundStarts: (name: string, at: string) => `The 3 hours start when your train reaches ${name} (about ${at}).`,
    recordLine: (typical: string, onTime: number, runs: number) => `usually ${typical} late · on time ${onTime}/${runs}`,
    reviewTags: { 'On time': 'On time', Clean: 'Clean', Crowded: 'Crowded', 'Good food': 'Good food', 'Safe at night': 'Safe at night' } as Record<string, string>,
    todayRule: '', tatkal: '', stayNote: '', refundSteps: (_trainNo: string): string[] => [], demoLink: 'See a 2-minute demo',
    allOnTrack: 'All connections are on track.', back: 'Back', arrives: 'arrives',
    // stay the night at any station (ui-stay): station buttons, rooms online, hotel cards
    gmapsHotels: 'Hotels on Google Maps', searchNear: 'Search hotels near the station',
    roomsOnline: 'Rooms online', roomsOnlineSub: 'From a web search. Prices as each site shows them.',
    findingRooms: 'Finding rooms online…', roomsNone: 'No room listings found online for this station. Use the buttons above.',
    roomsOff: 'Online room search is not available right now. Use the buttons above.',
    seePrice: 'See price on site', priceAsShown: 'as shown on the site, check before booking', openBook: 'Open and book',
    call: 'Call', directions: 'Directions', bookHotel: 'Book', openNow: 'Open now', closedNow: 'Closed now',
    orMmt: 'or MakeMyTrip', hotelsFailed: 'Could not load the hotel list right now. Use the buttons above.', departed: 'Departed',
    allDeparted: 'Every train listed has already left today. Try tomorrow’s date.',
    ratings: (n: number) => (n === 1 ? '1 rating' : `${n.toLocaleString('en-IN')} ratings`), walkMins: (min: number) => `${min} min walk`,
    dataGoogle: 'Hotel data from Google Maps', dataOsm: 'Hotel data from OpenStreetMap',
    hotelsNoneGoogle: 'No hotels found near this station on Google Maps.',
    hotelsSlow: 'The hotel list is taking longer than usual. Use the buttons above to see hotels now.',
    stayRule: 'Retiring rooms are inside the station and need a confirmed or RAC PNR. Prices are on the booking sites.',
    // search across India (ui-stay): one-change routes on demand, impossible changes
    showChanges: 'Show routes with one change', findingChanges: 'Finding routes with one change…',
    changesSkipped: '3 or more direct trains run, so routes with one change were not looked up.',
    changesVia: (list: string) => `Changes looked for at ${list}.`,
    directOld: 'Live direct trains could not be checked right now. These are from the 2016 timetable: check times on IRCTC.',
    directFailed: 'Direct trains could not be checked right now. Check IRCTC.',
    liveDown: 'Live train search is unavailable right now',
    liveDownSub: 'We could only find trains in the old 2016 timetable. Trains, times and running days may have changed since then. Check on IRCTC before you plan.',
    showOld: (n: number) => `Show ${n} result${n === 1 ? '' : 's'} from the 2016 timetable`, hideOld: 'Hide the 2016 timetable results',
    confirmOld: 'These times come from the 2016 timetable and may be wrong. Alerts will use them until live data is back. Track anyway?',
    trackOld: 'Track with 2016 times', cancelOld: 'Cancel',
    noClass: (c: string) => `No ${c} on this train`,
    notPossible: 'Not possible', diffCities: 'Not possible: different cities',
    diffCitiesWhy: (a: string, b: string) => `${a} and ${b} are in different cities, so this change cannot be made. Check the tickets.`,
    // a change between two different stations by road (transfer card between the trains, search route chips)
    trByRoad: 'Change stations by road', trLine: (km: string, d: string) => `about ${km} · about ${d} by road`, trEstimate: 'estimate',
    trAllow: (d: string) => `We allow ${d}, with getting out and in at the stations.`, trAllowCity: (d: string) => `We allow ${d} to cross town.`,
    trMode: { cab: 'Cab', auto: 'Auto', bus: 'Bus' } as Record<'cab' | 'auto' | 'bus', string>, trFares: 'Fares', trApprox: 'approx.',
    trFareNote: 'Approx. fares from typical rates. Agree the fare before you set off.', trOpensMaps: 'opens Google Maps',
    trChip: (d: string) => `about ${d} by road`,
    trLineKm: (km: string) => `about ${km} by road`, trChipCity: (d: string) => `${d} to cross town`,
    // weather watch along the route (WeatherWatch.tsx)
    wxTitle: 'Weather watch', wxLevel: { watch: 'Watch', warning: 'Warning' } as Record<string, string>,
    wxRisk: 'A risk, not a certain delay. Your connection status above comes from train times only.',
    wxChecked: (at: string) => `Forecast checked at ${at}`, wxCredit: 'Weather data by Open-Meteo.com',
    wxSample: 'Sample data', wxCreditSample: 'Sample weather for the demo. Real trips use Open-Meteo.com',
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
    addTickets: 'अपने टिकट जोड़ें (PNR)', addTicketsSub: 'एक या कई टिकट। जुड़ने वाली ट्रेनें एक यात्रा बनती हैं।',
    tabPaste: 'पेस्ट', tabPhoto: 'स्क्रीनशॉट', tabTrain: 'ट्रेन नंबर',
    photoHint: 'अपने ई-टिकट का स्क्रीनशॉट। हम उसमें से PNR पढ़ते हैं।', photoPick: 'स्क्रीनशॉट चुनें', photoReading: 'टिकट पढ़ रहे हैं…',
    trainHint: 'अभी PNR नहीं? ट्रेन नंबर और तारीख़ से जोड़ें।', trainNo: 'ट्रेन नंबर', boardAt: 'कहाँ चढ़ेंगे', getOffAt: 'कहाँ उतरेंगे', addTrain: 'यह ट्रेन जोड़ें',
    orByNumber: 'ट्रेन नंबर से जोड़ें', orByPnr: 'PNR से जोड़ें',
    noTrips: 'अभी कोई यात्रा नहीं। होम पेज पर टिकट जोड़ें या ट्रेन खोजें।', pastTrips: 'पिछली यात्राएँ', trainN: (n: number) => `ट्रेन ${n}`,
    splitHere: 'यहाँ अलग करें', joinNext: 'अगली यात्रा से जोड़ें', startTracking: 'ट्रैकिंग शुरू करें', trackingOn: 'ट्रैकिंग चालू',
    trackingFrom: (w: string) => `लाइव जाँच ${w} से, रवानगी से 2 घंटे पहले।`, open: 'खोलें', loading: 'लोड हो रहा है…', demoTag: 'डेमो',
    schedSrc: { railkit: 'मौजूदा टाइमटेबल', timetable2016: 'पुराना टाइमटेबल (2016), समय जाँच लें', live: 'लाइव', demo: 'नमूना डेटा' } as Record<string, string>,
    details: 'विवरण', hideDetails: 'विवरण छिपाएँ', optionsAt: (n: string) => `${n} पर विकल्प`, gettingDown: 'उतरना है',
    sample: 'नमूना', removeHere: 'इस फ़ोन से हटाएँ', notFound: 'यह यात्रा अब उपलब्ध नहीं है।', checkTimes: 'समय जाँच लें',
    noOnward: 'लाइव स्रोत से कोई ट्रेन नहीं मिली। सीधे IRCTC पर देखें।', noBack: 'लाइव स्रोत से वापसी की कोई ट्रेन नहीं मिली।',
    noLive: 'लाइव जानकारी अभी नहीं', cancelled: 'रद्द',
    retiringSub: 'स्टेशन के अंदर · आपके PNR से बुक होता है', walk: (m: number, min: number) => `${m} मी · ${min} मिनट पैदल`, priceOn: 'Booking.com पर कीमत',
    refundFrom: 'पहली ट्रेन के पहुँचने से 3 घंटे', tdrBtn: 'IRCTC रिफ़ंड (TDR)',
    refundLinkNote: 'इस रिफ़ंड के लिए दोनों PNR IRCTC पर कनेक्टिंग यात्रा के रूप में जुड़े होने चाहिए। कुछ थर्ड-पार्टी ऐप के टिकट यह कारण नहीं ले सकते।',
    refundStarts: (name: string, at: string) => `${name} पहुँचने पर 3 घंटे शुरू होंगे (लगभग ${at})।`,
    recordLine: (typical: string, onTime: number, runs: number) => `आमतौर पर ${typical} देर · ${runs} में ${onTime} बार समय पर`,
    reviewTags: { 'On time': 'समय पर', Clean: 'साफ़', Crowded: 'भीड़', 'Good food': 'अच्छा खाना', 'Safe at night': 'रात में सुरक्षित' } as Record<string, string>,
    todayRule: 'चार्ट बनने के बाद, रवानगी से लगभग 30 मिनट पहले तक, उसी दिन की सीटें करंट बुकिंग में मिलती हैं।',
    tatkal: 'तत्काल यात्रा से एक दिन पहले खुलता है (AC सुबह 10:00, नॉन-AC सुबह 11:00)। कल की ट्रेनों के लिए रिमाइंडर लगाएँ।',
    stayNote: 'रिटायरिंग रूम स्टेशन के अंदर हैं और कन्फ़र्म या RAC PNR चाहिए। होटल सूची OpenStreetMap से; कीमत बुकिंग साइट पर।',
    refundSteps: (trainNo: string): string[] => ['IRCTC खोलें → My Transactions → File TDR', `ट्रेन ${trainNo} का टिकट चुनें`, 'कारण: “पहली ट्रेन देर से चलने के कारण कनेक्टिंग ट्रेन छूटना”'],
    demoLink: '2 मिनट का डेमो देखें', allOnTrack: 'सभी कनेक्शन समय पर हैं।', back: 'वापस', arrives: 'पहुँचे',
    gmapsHotels: 'Google Maps पर होटल', searchNear: 'स्टेशन के पास होटल खोजें',
    roomsOnline: 'ऑनलाइन कमरे', roomsOnlineSub: 'वेब खोज से। कीमतें वैसी जैसी हर साइट दिखाती है।',
    findingRooms: 'ऑनलाइन कमरे खोज रहे हैं…', roomsNone: 'इस स्टेशन के लिए ऑनलाइन कोई कमरा नहीं मिला। ऊपर के बटन इस्तेमाल करें।',
    roomsOff: 'ऑनलाइन कमरा खोज अभी उपलब्ध नहीं। ऊपर के बटन इस्तेमाल करें।',
    seePrice: 'कीमत साइट पर देखें', priceAsShown: 'साइट पर दिखाई गई कीमत, बुक करने से पहले जाँच लें', openBook: 'खोलें और बुक करें',
    call: 'कॉल करें', directions: 'रास्ता', bookHotel: 'बुक करें', openNow: 'अभी खुला', closedNow: 'अभी बंद',
    orMmt: 'या MakeMyTrip', hotelsFailed: 'होटल सूची अभी लोड नहीं हो सकी। ऊपर के बटन इस्तेमाल करें।', departed: 'जा चुकी',
    allDeparted: 'सूची की हर ट्रेन आज जा चुकी है। कल की तारीख़ आज़माएँ।',
    ratings: (n: number) => `${n.toLocaleString('en-IN')} रेटिंग`, walkMins: (min: number) => `${min} मिनट पैदल`,
    dataGoogle: 'होटल जानकारी Google Maps से', dataOsm: 'होटल जानकारी OpenStreetMap से',
    hotelsNoneGoogle: 'Google Maps पर इस स्टेशन के पास कोई होटल नहीं मिला।',
    hotelsSlow: 'होटल सूची में सामान्य से ज़्यादा समय लग रहा है। अभी होटल देखने के लिए ऊपर के बटन इस्तेमाल करें।',
    stayRule: 'रिटायरिंग रूम स्टेशन के अंदर हैं और कन्फ़र्म या RAC PNR चाहिए। कीमतें बुकिंग साइट पर।',
    showChanges: 'एक बदलाव वाले रास्ते दिखाएँ', findingChanges: 'एक बदलाव वाले रास्ते खोज रहे हैं…',
    changesSkipped: '3 या ज़्यादा सीधी ट्रेनें चलती हैं, इसलिए एक बदलाव वाले रास्ते नहीं खोजे गए।',
    changesVia: (list: string) => `${list} पर बदलाव खोजे गए।`,
    directOld: 'लाइव सीधी ट्रेनें अभी जाँची नहीं जा सकीं। ये 2016 के टाइमटेबल से हैं: समय IRCTC पर जाँच लें।',
    directFailed: 'सीधी ट्रेनें अभी जाँची नहीं जा सकीं। IRCTC पर देखें।',
    liveDown: 'लाइव ट्रेन खोज अभी उपलब्ध नहीं है',
    liveDownSub: 'ट्रेनें सिर्फ़ 2016 के पुराने टाइमटेबल में मिलीं। तब से ट्रेनें, समय और चलने के दिन बदल सकते हैं। योजना बनाने से पहले IRCTC पर जाँच लें।',
    showOld: (n: number) => `2016 टाइमटेबल के ${n} नतीजे दिखाएँ`, hideOld: '2016 टाइमटेबल के नतीजे छिपाएँ',
    confirmOld: 'ये समय 2016 के टाइमटेबल से हैं और गलत हो सकते हैं। लाइव डेटा लौटने तक अलर्ट इन्हीं पर चलेंगे। फिर भी ट्रैक करें?',
    trackOld: '2016 के समय से ट्रैक करें', cancelOld: 'रद्द करें',
    noClass: (c: string) => `इस ट्रेन में ${c} नहीं`,
    notPossible: 'संभव नहीं', diffCities: 'संभव नहीं: अलग शहर',
    diffCitiesWhy: (a: string, b: string) => `${a} और ${b} अलग शहरों में हैं, यह बदलाव नहीं हो सकता। टिकट जाँच लें।`,
    trByRoad: 'सड़क से स्टेशन बदलें', trLine: (km: string, d: string) => `लगभग ${km} · सड़क से लगभग ${d}`, trEstimate: 'अनुमान',
    trAllow: (d: string) => `एक स्टेशन से निकलने और दूसरे में पहुँचने समेत हम ${d} मानते हैं।`, trAllowCity: (d: string) => `शहर पार करने के लिए हम ${d} मानते हैं।`,
    trMode: { cab: 'कैब', auto: 'ऑटो', bus: 'बस' } as Record<'cab' | 'auto' | 'bus', string>, trFares: 'किराया', trApprox: 'अनुमानित',
    trFareNote: 'आम दरों से अनुमानित किराया। चलने से पहले किराया तय कर लें।', trOpensMaps: 'Google Maps खुलेगा',
    trChip: (d: string) => `सड़क से लगभग ${d}`,
    trLineKm: (km: string) => `सड़क से लगभग ${km}`, trChipCity: (d: string) => `शहर पार करने के लिए ${d}`,
    wxTitle: 'मौसम पर नज़र', wxLevel: { watch: 'सावधान', warning: 'चेतावनी' } as Record<string, string>,
    wxRisk: 'यह एक जोखिम है, पक्की देरी नहीं। ऊपर का कनेक्शन स्टेटस सिर्फ़ ट्रेन के समय से है।',
    wxChecked: (at: string) => `पूर्वानुमान ${at} पर जाँचा गया`, wxCredit: 'मौसम डेटा Open-Meteo.com से',
    wxSample: 'नमूना डेटा', wxCreditSample: 'डेमो के लिए नमूना मौसम। असली यात्राओं में Open-Meteo.com',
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

const locale = (lang: Lang = 'en') => (lang === 'hi' ? 'hi-IN' : 'en-IN');
export function time(t: number, lang: Lang = 'en'): string {
  return new Date(t).toLocaleTimeString(locale(lang), { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}
export function dayTime(t: number, lang: Lang = 'en'): string {
  return new Date(t).toLocaleString(locale(lang), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}
export function mins(m: number, lang: Lang = 'en'): string {
  const s = m < 0 ? '−' : ''; m = Math.abs(Math.round(m));
  const h = Math.floor(m / 60), r = m % 60;
  const [uh, um] = lang === 'hi' ? ['घंटे', 'मिनट'] : ['h', 'min'];
  return s + (h ? `${h} ${uh} ${r} ${um}` : `${r} ${um}`);
}

/** Notes the backend sends as codes (search, trip, options): Hindi text here; in English the backend's own text is shown. */
const HI_NOTES: Record<string, string> = {
  timetable2016: 'लाइव जानकारी नहीं मिली, 2016 का टाइमटेबल दिखा रहे हैं। यात्रा से पहले समय जाँच लें।',
  nothing: 'इस तारीख़ को इन स्टेशनों के बीच कोई ट्रेन नहीं मिली। लाइव जानकारी शायद उपलब्ध नहीं; यात्रा से पहले IRCTC पर देखें।',
  partly: 'कुछ ट्रेन खोजें नहीं हो पाईं; सूची अधूरी हो सकती है। यात्रा से पहले IRCTC पर देखें।',
  sameCity: 'दोनों स्टेशन एक ही शहर में हैं: सिर्फ़ इन दो स्टेशनों के बीच की ट्रेनें दिखाई जाती हैं, और कोई नहीं मिली। शहर के अंदर सड़क या लोकल ट्रेन से जाना जल्दी है।',
  liveDown: 'लाइव जानकारी नहीं मिली, टाइमटेबल दिखा रहे हैं',
  tripTimetable2016: 'पुराना टाइमटेबल (2016), समय जाँच लें',
  recLiveDown: 'लाइव ट्रेन खोज अभी उपलब्ध नहीं। फ़ैसला करने से पहले IRCTC या NTES देखें।',
  recNoDirect: 'यहाँ से आगे आज या कल कोई सीधी ट्रेन नहीं मिली। बदलाव वाले रास्तों के लिए IRCTC देखें।',
  recPartly: 'कुछ ट्रेन खोजें नहीं हो पाईं; सूची अधूरी हो सकती है।',
};
export const noteText = (code: string | undefined, english: string | undefined, lang: Lang) => (lang === 'hi' && code && HI_NOTES[code]) || english || '';

/** API errors with a code (backend UserError): in Hindi from here, else the backend's English message. */
const HI_ERRORS: Record<string, (p: Record<string, string>) => string> = {
  'no-pnr': () => '10 अंकों का PNR नहीं मिला। बुकिंग SMS पेस्ट करें या PNR लिखें।',
  'vision-off': () => 'टिकट की तस्वीर अभी नहीं पढ़ी जा सकती। PNR लिखें या पेस्ट करें।',
  'no-pnr-picture': () => 'तस्वीर में 10 अंकों का PNR नहीं मिला। PNR लिखें या पेस्ट करें।',
  'train-not-found': (p) => `ट्रेन ${p.trainNo} ${p.from} से ${p.to} तक नहीं मिली।${p.stops ? ` यह इन स्टेशनों पर रुकती है: ${p.stops}।` : ' ट्रेन नंबर जाँचें।'}`,
  'not-running': (p) => `ट्रेन ${p.trainNo} ${p.date} को ${p.from} से नहीं चलती।${p.next ? ` अगली ${p.next} को है।` : ''}`,
  'not-connected': () => 'ये ट्रेनें आपस में नहीं जुड़तीं। इन्हें अलग यात्राएँ रखें।',
  'owner-only': () => 'इस यात्रा को बदलने के लिए उसी नंबर से साइन इन करें जिसकी यह यात्रा है।',
};
export function errText(e: unknown, lang: Lang): string {
  const x = e as { message?: string; code?: string; params?: Record<string, string> };
  return (lang === 'hi' && x?.code && HI_ERRORS[x.code]?.(x.params ?? {})) || x?.message || String(e);
}
