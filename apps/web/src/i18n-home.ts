import type { Lang } from './i18n';

/** Labels for the redesigned Home, My trips cards and the "Ticket found" sheet, English and Hindi. */
const en = {
  pnrTitle: 'Add your ticket', pnrSub: 'Enter your PNR, scan the ticket, paste the SMS or add the train number.', byNumberOpt: 'Train number',
  pnrLabel: 'PNR number', pnrPh: 'Enter 10-digit PNR', findPnr: 'Find my ticket', scanImage: 'Scan image', pasteSms: 'Paste SMS',
  pasteClose: 'Close', searchOpen: 'Search trains', byNumber: 'Add by train number', byNumberTitle: 'Add a train by number',
  viewAll: 'View all', noTripsHome: 'No trips yet. Enter your PNR above, or try the demo trip (sample data).',
  onBoard: 'On board', today: 'Today', tomorrow: 'Tomorrow', finished: 'Finished',
  trainsN: (n: number) => (n === 1 ? '1 train' : `${n} trains`),
  pnrEnding: (d: string) => `PNR ending ${d}`, pnrUnchecked: 'PNR not checked yet',
  trackTrain: 'Track train', viewTicket: 'View ticket', setAlert: 'Set alert', del: 'Delete', share: 'Share', calendar: 'Calendar',
  shareCopied: 'Family link copied', shareTitle: 'Follow my train on Nama Rail',
  ticketFound: 'Ticket found', edit: 'Edit', changingAt: (s: string) => `Changing trains at ${s}?`,
  changingSub: 'Add your next ticket to track both trains.', addConnecting: 'Add connecting train', done: 'Done',
  lookupFailed: 'Ticket not found yet', lookupSub: 'You can still track the train: add it by its number and date.',
  loadingTrip: 'Loading your trip…', savedTrips: (n: number) => `Saved as ${n} trips.`,
};
export type HomeDict = typeof en;
const hi: HomeDict = {
  pnrTitle: 'अपना टिकट जोड़ें', pnrSub: 'अपना PNR लिखें, टिकट स्कैन करें, SMS पेस्ट करें या ट्रेन नंबर डालें।', byNumberOpt: 'ट्रेन नंबर',
  pnrLabel: 'PNR नंबर', pnrPh: '10 अंकों का PNR लिखें', findPnr: 'मेरा टिकट खोजें', scanImage: 'फ़ोटो स्कैन करें', pasteSms: 'SMS पेस्ट करें',
  pasteClose: 'बंद करें', searchOpen: 'ट्रेन खोजें', byNumber: 'ट्रेन नंबर से जोड़ें', byNumberTitle: 'ट्रेन नंबर से जोड़ें',
  viewAll: 'सभी देखें', noTripsHome: 'अभी कोई यात्रा नहीं। ऊपर अपना PNR लिखें, या डेमो यात्रा देखें (नमूना डेटा)।',
  onBoard: 'ट्रेन में', today: 'आज', tomorrow: 'कल', finished: 'पूरी हुई',
  trainsN: (n: number) => `${n} ट्रेन`,
  pnrEnding: (d: string) => `PNR के आख़िरी अंक ${d}`, pnrUnchecked: 'PNR की जाँच अभी नहीं हुई',
  trackTrain: 'ट्रेन ट्रैक करें', viewTicket: 'टिकट देखें', setAlert: 'अलर्ट लगाएँ', del: 'मिटाएँ', share: 'शेयर', calendar: 'कैलेंडर',
  shareCopied: 'परिवार का लिंक कॉपी हुआ', shareTitle: 'Nama Rail पर मेरी ट्रेन देखें',
  ticketFound: 'टिकट मिल गया', edit: 'बदलें', changingAt: (s: string) => `${s} पर ट्रेन बदलनी है?`,
  changingSub: 'दोनों ट्रेनें ट्रैक करने के लिए अगला टिकट जोड़ें।', addConnecting: 'अगली ट्रेन जोड़ें', done: 'हो गया',
  lookupFailed: 'टिकट अभी नहीं मिला', lookupSub: 'आप फिर भी ट्रेन ट्रैक कर सकते हैं: उसका नंबर और तारीख़ डालकर जोड़ें।',
  loadingTrip: 'आपकी यात्रा लोड हो रही है…', savedTrips: (n: number) => `${n} अलग यात्राओं के रूप में सेव हुआ।`,
};
export const homeText = (lang: Lang): HomeDict => (lang === 'hi' ? hi : en);
