import type { Lang } from './i18n';
const T = {
  en: {
    title: 'Report a bug', sub: 'Tell us what went wrong. It helps us fix it quickly.',
    what: 'What happened?', whatPh: 'For example: the map stopped moving after Tiruppur', steps: 'What were you doing? (optional)', stepsPh: 'For example: opened my trip, went offline, opened the Map tab',
    contact: 'Email for a reply (optional)', shot: 'Add a screenshot (optional)', shotDone: 'Screenshot added', removeShot: 'Remove',
    details: 'Technical details sent with the report', detailsNote: 'The page, the app version, your browser and the last error. Never your PNR or trip link.',
    send: 'Send report', sending: 'Sending…', thanks: (id: string) => `Thank you. Your report ${id} was sent.`, again: 'Report another bug', back: 'Back to the app',
    needWhat: 'Tell us what happened (a few words are enough).', crashFill: 'The app crashed.',
    crashTitle: 'Something went wrong', crashSub: 'The app hit an error. Your trips are safe. You can reload, or tell us what happened so we can fix it.',
    reportThis: 'Report this bug', reload: 'Reload the app', toast: 'Something went wrong.', toastBtn: 'Report bug',
    rowTitle: 'Report a bug', rowSub: 'Something not working? Tell us', open: 'Report', helpH: 'Help',
  },
  hi: {
    title: 'बग की रिपोर्ट करें', sub: 'बताइए क्या गड़बड़ हुई। इससे हम इसे जल्दी ठीक कर पाते हैं।',
    what: 'क्या हुआ?', whatPh: 'जैसे: तिरुप्पुर के बाद नक्शा चलना बंद हो गया', steps: 'आप क्या कर रहे थे? (वैकल्पिक)', stepsPh: 'जैसे: यात्रा खोली, ऑफ़लाइन हुआ, नक्शा टैब खोला',
    contact: 'जवाब के लिए ईमेल (वैकल्पिक)', shot: 'स्क्रीनशॉट जोड़ें (वैकल्पिक)', shotDone: 'स्क्रीनशॉट जुड़ गया', removeShot: 'हटाएँ',
    details: 'रिपोर्ट के साथ जाने वाली तकनीकी जानकारी', detailsNote: 'पेज, ऐप का वर्ज़न, आपका ब्राउज़र और आख़िरी एरर। आपका PNR या यात्रा लिंक कभी नहीं।',
    send: 'रिपोर्ट भेजें', sending: 'भेज रहे हैं…', thanks: (id: string) => `धन्यवाद। आपकी रिपोर्ट ${id} भेज दी गई।`, again: 'एक और बग बताएँ', back: 'ऐप पर लौटें',
    needWhat: 'बताइए क्या हुआ (कुछ शब्द काफ़ी हैं)।', crashFill: 'ऐप क्रैश हो गया।',
    crashTitle: 'कुछ गड़बड़ हो गई', crashSub: 'ऐप में एरर आया। आपकी यात्राएँ सुरक्षित हैं। ऐप फिर से लोड करें, या बताइए क्या हुआ ताकि हम इसे ठीक कर सकें।',
    reportThis: 'इस बग की रिपोर्ट करें', reload: 'ऐप फिर से लोड करें', toast: 'कुछ गड़बड़ हो गई।', toastBtn: 'बग बताएँ',
    rowTitle: 'बग की रिपोर्ट करें', rowSub: 'कुछ काम नहीं कर रहा? हमें बताइए', open: 'बताएँ', helpH: 'मदद',
  },
};
export const reportText = (l: Lang) => T[l];
