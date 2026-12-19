// Strings for sign-in, the menu, the WhatsApp pop-up and the station banner (web-account unit), English and Hindi.
// Kept apart from i18n.ts so the two web units do not edit the same block.
import type { Lang } from './i18n';

const D = {
  en: {
    menu: 'Menu', close: 'Close', signIn: 'Sign in', signInWa: 'Sign in with WhatsApp', signOut: 'Sign out',
    signedInAs: 'Signed in', signInWhy: 'Keep your trips on every phone and get alerts on WhatsApp. Optional.',
    waSetup: 'WhatsApp setup', privacy: 'Privacy', deleteData: 'Delete my data',
    deleteAsk: 'Delete your account?',
    deleteSub: 'This deletes your phone number, your list of trips and WhatsApp alerts. Trip links you shared keep working until 30 days after the journey.',
    deleteYes: 'Yes, delete', cancel: 'Cancel', deleted: 'Your account data is deleted.', deleting: 'Deleting…',
    // login
    loginTitle: 'Sign in with WhatsApp', loginSub: 'Your phone number is your account. No password: one WhatsApp message proves the number is yours.',
    phoneLabel: 'Mobile number', phoneBad: 'Enter a 10-digit mobile number, like 98765 43210.',
    continueWa: 'Continue with WhatsApp', optional: 'Optional. Everything works without signing in.',
    agree: 'How we use your number:', notNow: 'Not now',
    waitTitle: 'Send the message on WhatsApp', step1: 'WhatsApp opens with this message:', step2: 'Tap send.',
    step3: 'Come back here. We sign you in automatically.', openWa: 'Open WhatsApp', waiting: 'Waiting for your message',
    codeAsk: 'Got a 6-digit code from us on WhatsApp? Type it here.', codeLabel: 'Code', verify: 'Sign in',
    otherNumber: 'Use a different number', tryAgain: 'Try again',
    timeout: 'We did not get your message in 3 minutes.', expired: 'This sign-in has expired. Start again.',
    locked: 'Too many tries. Wait 15 minutes and try again.', tooMany: 'Too many sign-ins for this number. Try again in 10 minutes.',
    wrongCode: (left: number) => `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.`,
    offline: 'No network. Connect and try again.', welcome: 'You are signed in',
    // onboarding
    obTitle: 'Save Nama Rail on WhatsApp', obLine: "Get your trip status there when you can't open the app.",
    saveContact: 'Save contact', sayHi: 'Say hi on WhatsApp', waTip: 'Tap Say hi to open the chat. If WhatsApp says the saved number is not on WhatsApp, the Say hi button still works.', waOptIn: 'Send my trip alerts on WhatsApp too',
    waOptInSub: 'Only when the risk to a connection changes. Reply STOP to end.', skip: 'Skip', done: 'Done',
    noWa: 'WhatsApp is not set up on this server yet. You can do this later from the menu.',
    // station banner
    stationSoon: 'Your station is coming', dismiss: 'Hide',
    footer: 'Train data: RailKit. Maps: OpenStreetMap.',
  },
  hi: {
    menu: 'मेन्यू', close: 'बंद करें', signIn: 'साइन इन', signInWa: 'WhatsApp से साइन इन', signOut: 'साइन आउट',
    signedInAs: 'साइन इन है', signInWhy: 'अपनी यात्राएँ हर फ़ोन पर रखें और WhatsApp पर अलर्ट पाएँ। ज़रूरी नहीं।',
    waSetup: 'WhatsApp सेटअप', privacy: 'प्राइवेसी', deleteData: 'मेरा डेटा मिटाएँ',
    deleteAsk: 'अपना अकाउंट मिटाएँ?',
    deleteSub: 'इससे आपका फ़ोन नंबर, यात्राओं की सूची और WhatsApp अलर्ट मिट जाएँगे। आपके भेजे यात्रा लिंक यात्रा के 30 दिन बाद तक चलते रहेंगे।',
    deleteYes: 'हाँ, मिटाएँ', cancel: 'रद्द करें', deleted: 'आपके अकाउंट का डेटा मिटा दिया गया।', deleting: 'मिटा रहे हैं…',
    loginTitle: 'WhatsApp से साइन इन', loginSub: 'आपका फ़ोन नंबर ही आपका अकाउंट है। कोई पासवर्ड नहीं: एक WhatsApp मैसेज से पता चलता है कि नंबर आपका है।',
    phoneLabel: 'मोबाइल नंबर', phoneBad: '10 अंकों का मोबाइल नंबर लिखें, जैसे 98765 43210।',
    continueWa: 'WhatsApp से आगे बढ़ें', optional: 'ज़रूरी नहीं। साइन इन के बिना भी सब चलता है।',
    agree: 'हम आपके नंबर का क्या करते हैं:', notNow: 'अभी नहीं',
    waitTitle: 'WhatsApp पर मैसेज भेजें', step1: 'WhatsApp यह मैसेज लेकर खुलेगा:', step2: 'भेजें दबाएँ।',
    step3: 'यहाँ वापस आएँ। हम आपको अपने आप साइन इन कर देंगे।', openWa: 'WhatsApp खोलें', waiting: 'आपके मैसेज का इंतज़ार',
    codeAsk: 'WhatsApp पर हमसे 6 अंकों का कोड मिला? यहाँ लिखें।', codeLabel: 'कोड', verify: 'साइन इन',
    otherNumber: 'दूसरा नंबर डालें', tryAgain: 'फिर कोशिश करें',
    timeout: '3 मिनट में आपका मैसेज नहीं मिला।', expired: 'यह साइन इन पुराना हो गया। फिर से शुरू करें।',
    locked: 'बहुत ज़्यादा कोशिशें। 15 मिनट बाद फिर कोशिश करें।', tooMany: 'इस नंबर से बहुत ज़्यादा साइन इन। 10 मिनट बाद कोशिश करें।',
    wrongCode: (left: number) => `गलत कोड। ${left} कोशिश बाकी।`,
    offline: 'नेटवर्क नहीं है। जुड़ने के बाद फिर कोशिश करें।', welcome: 'आप साइन इन हैं',
    obTitle: 'Nama Rail को WhatsApp पर सेव करें', obLine: 'ऐप न खुले तब भी वहाँ अपनी यात्रा की स्थिति पाएँ।',
    saveContact: 'कॉन्टैक्ट सेव करें', sayHi: 'WhatsApp पर Hi भेजें', waTip: 'चैट खोलने के लिए Hi भेजें दबाएँ। अगर WhatsApp कहे कि सेव किया नंबर WhatsApp पर नहीं है, तब भी Hi भेजें बटन काम करता है।', waOptIn: 'मेरे यात्रा अलर्ट WhatsApp पर भी भेजें',
    waOptInSub: 'सिर्फ़ तब जब कनेक्शन का जोखिम बदले। बंद करने के लिए STOP भेजें।', skip: 'छोड़ें', done: 'हो गया',
    noWa: 'इस सर्वर पर अभी WhatsApp चालू नहीं है। आप बाद में मेन्यू से कर सकते हैं।',
    stationSoon: 'आपका स्टेशन आने वाला है', dismiss: 'छिपाएँ',
    footer: 'ट्रेन डेटा: RailKit। नक्शे: OpenStreetMap।',
  },
};
export type AccountDict = typeof D.en;
export const acct = (l: Lang): AccountDict => D[l] as AccountDict;
