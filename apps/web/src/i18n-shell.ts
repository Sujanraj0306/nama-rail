import type { Lang } from './i18n';

/** Labels for the app shell (header, bottom tabs, trip tabs, bottom sheets, placeholder pages), English and Hindi. */
const en = {
  appName: 'Nama Rail', mainNav: 'Main', home: 'Home', trips: 'My trips', alerts: 'Alerts', account: 'Account',
  back: 'Back', tryDemo: 'Try demo', demoWait: 'Opening…', langTo: 'हिंदी', langTitle: 'Change language to Hindi',
  close: 'Close', dragHint: 'Drag down to close',
  tripTabs: 'Trip sections', overview: 'Overview', map: 'Map', tickets: 'Tickets', more: 'More', journeyTools: 'Journey tools',
  trip: 'Trip', travelOptions: 'Travel options', signIn: 'Sign in', privacy: 'Privacy',
  alertsTitle: 'Alerts', alertsSub: 'Alerts for your trips and the reminder switches for each trip.',
  alertsEmpty: 'Open a trip to see its alerts and switch reminders on or off.',
  accountTitle: 'Account', accountSub: 'Sign in, your saved mobile number, settings, privacy and your data.',
};
export type ShellDict = typeof en;
const hi: ShellDict = {
  appName: 'Nama Rail', mainNav: 'मुख्य', home: 'होम', trips: 'मेरी यात्राएँ', alerts: 'अलर्ट', account: 'खाता',
  back: 'वापस', tryDemo: 'डेमो देखें', demoWait: 'खुल रहा है…', langTo: 'English', langTitle: 'भाषा अंग्रेज़ी में बदलें',
  close: 'बंद करें', dragHint: 'बंद करने के लिए नीचे खींचें',
  tripTabs: 'यात्रा के हिस्से', overview: 'सारांश', map: 'नक्शा', tickets: 'टिकट', more: 'और', journeyTools: 'यात्रा टूल',
  trip: 'यात्रा', travelOptions: 'यात्रा के विकल्प', signIn: 'साइन इन', privacy: 'प्राइवेसी',
  alertsTitle: 'अलर्ट', alertsSub: 'आपकी यात्राओं के अलर्ट और हर यात्रा के रिमाइंडर स्विच।',
  alertsEmpty: 'अलर्ट देखने और रिमाइंडर चालू या बंद करने के लिए कोई यात्रा खोलें।',
  accountTitle: 'खाता', accountSub: 'साइन इन, आपका सेव मोबाइल नंबर, सेटिंग, प्राइवेसी और आपका डेटा।',
};
export const shellText = (lang: Lang): ShellDict => (lang === 'hi' ? hi : en);
