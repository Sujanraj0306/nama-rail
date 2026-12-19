// Strings for "Call me before my station" and the in-app station alarm, English and Hindi.
import type { Lang } from './i18n';

const D = {
  en: {
    callTitle: 'Call me before my station',
    callSub: 'One phone call about 15 minutes before each station where you get down. For this trip only.',
    callNight: 'Also at night (11 pm to 5 am)',
    callTest: 'Test call now',
    callTestSent: 'Calling you now.',
    callSignIn: 'Sign in to turn this on',
    callLimited: "This number is not a verified test number for calls yet (call reminders are in limited testing). You'll get the in-app alarm instead.",
    callCap: "Today's call limit is reached. You'll get the in-app alarm instead.",
    callFailed: 'The call could not be placed. You will still get the in-app alarm.',
    callNoPhone: 'No mobile number is saved on your account. Sign in again with your number to get calls.',
    callService: 'The calling service is unavailable right now. You will still get the in-app alarm.',
    alarmIn: (name: string) => `${name} in 15 minutes`,
    alarmSub: 'Collect your luggage and get ready to get down.',
    alarmOk: 'OK, I am ready',
    reminders: 'Reminders: the call switch and the WhatsApp updates switch are set on each trip, and every new trip starts with both off. The in-app alarm rings 15 minutes before each station for everyone.',
  },
  hi: {
    callTitle: 'स्टेशन से पहले मुझे कॉल करें',
    callSub: 'जहाँ भी आप उतरते हैं, हर स्टेशन से लगभग 15 मिनट पहले एक कॉल। सिर्फ़ इस यात्रा के लिए।',
    callNight: 'रात में भी (रात 11 से सुबह 5 बजे)',
    callTest: 'अभी टेस्ट कॉल करें',
    callTestSent: 'अभी आपको कॉल कर रहे हैं।',
    callSignIn: 'इसे चालू करने के लिए साइन इन करें',
    callLimited: 'यह नंबर अभी कॉल के लिए वेरिफ़ाइड टेस्ट नंबर नहीं है (कॉल रिमाइंडर सीमित टेस्टिंग में हैं)। इसकी जगह आपको ऐप का अलार्म मिलेगा।',
    callCap: 'आज की कॉल सीमा पूरी हो गई। इसकी जगह आपको ऐप का अलार्म मिलेगा।',
    callFailed: 'कॉल नहीं हो सकी। ऐप का अलार्म फिर भी मिलेगा।',
    callNoPhone: 'आपके अकाउंट में मोबाइल नंबर सेव नहीं है। कॉल पाने के लिए अपने नंबर से फिर साइन इन करें।',
    callService: 'कॉल सेवा अभी उपलब्ध नहीं है। ऐप का अलार्म फिर भी मिलेगा।',
    alarmIn: (name: string) => `${name} 15 मिनट में`,
    alarmSub: 'अपना सामान संभालें और उतरने के लिए तैयार हो जाएँ।',
    alarmOk: 'ठीक है, मैं तैयार हूँ',
    reminders: 'रिमाइंडर: कॉल का स्विच और WhatsApp अपडेट का स्विच हर यात्रा पर अलग से चालू होते हैं, और हर नई यात्रा में दोनों बंद रहते हैं। ऐप का अलार्म सभी के लिए हर स्टेशन से 15 मिनट पहले बजता है।',
  },
};
export type CallDict = typeof D.en;
const ALL: Record<Lang, CallDict> = D;
export const callText = (l: Lang): CallDict => ALL[l];
