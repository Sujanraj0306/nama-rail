import { useState } from 'react';
import { navigate } from './nav';
import type { Lang } from './i18n';
import { acct } from './i18n-account';
import { Icon } from './Icon';
import { DeleteAccount } from './Menu';
import { useSession } from './session';
import './account.css';
import './screens-account.css';

// Where the backend runs. One place to change if the stack is deployed to another region.
const REGION = { en: 'Sydney, Australia', hi: 'सिडनी, ऑस्ट्रेलिया' };
const CONTACT = 'https://github.com/Sujanraj0306/nama-rail/issues';

type Item = [string, string];
const P: Record<Lang, { title: string; updated: string; short: string; storeH: string; store: Item[]; longH: string; long: Item[]; whoH: string; who: Item[]; neverH: string; never: string[]; deleteH: string; deleteIn: string; deleteOut: string; signIn: string; contactH: string; contact: string; contactLink: string }> = {
  en: {
    title: 'Privacy', updated: 'Last updated 19 December 2026',
    short: 'We keep only what we need to look after your journey, for as long as the journey needs it. You can use Nama Rail without an account.',
    storeH: 'What we store, and why',
    store: [
      ['Your phone number', 'Only if you sign in. It is your account. On screens and in our logs we show only the last 4 digits. Sign-in codes are kept only in scrambled (hashed) form and expire after 5 to 10 minutes.'],
      ['Your email address', 'Only if you sign in by email. It only delivers your 6-digit sign-in code: Amazon Cognito keeps it and sends the email (from no-reply@verificationemail.com). We keep a scrambled (hashed) form to check that the same email signs in to the number, and show it as a***@gmail.com. Never in our logs, never used for anything else.'],
      ['A random device code', 'Made by this phone, without your name or number, so trips added here and their alerts work without an account. It is never shown to anyone.'],
      ['Bug reports you send', 'Only when you send one (Account, Report a bug). What you write, an email if you give one, a screenshot if you add one, and the page, app version, browser and last error. Trip links are cut out. Deleted after 90 days.'],
      ['Your trips and PNRs', 'Train numbers, stations, times and the PNR, so we can check your train and work out your connections. We do not keep passenger names, coach or berth numbers.'],
      ['Push subscription', 'If you turn on alerts, your browser gives us an address to send notifications to this phone, for this trip and for later trips added on this phone.'],
      ['WhatsApp messages you send us', 'WhatsApp updates are coming soon. The assistant is built and is pending Meta business verification. Until then, alerts reach you as notifications from this app. When it is switched on, we use your messages to answer you (trip status, your options) and to sign you in, and keep the link between your number and your trip.'],
      ['Anonymous train position (optional)', 'Only if you turn on "Help others on this train": the train\'s position from your phone, with a random device code and no name or number. Other passengers on the same train see a better estimate.'],
      ['Ticket text or picture', 'Used once to find the PNR. We keep the PNR, not the picture.'],
    ],
    longH: 'How long we keep it',
    long: [
      ['Trips', 'Until 30 days after the journey ends, then deleted automatically.'],
      ['Account', 'Until you delete it (button below).'],
      ['Shared train positions', 'One day.'],
      ['Sign-in codes', 'Five minutes (WhatsApp) or ten minutes (email).'],
    ],
    whoH: 'Who processes it for us',
    who: [
      ['Amazon Web Services (AWS)', `Runs the app, the database and sign-in (Amazon Cognito, which also sends the sign-in code email), in ${REGION.en}.`],
      ['RailKit (via RapidAPI)', 'Timetables, live running status, fares, seats and PNR status. We send train numbers, station codes, dates and your PNR.'],
      ['OpenStreetMap', 'Maps (OpenFreeMap) and hotels near a station (Overpass). We send station locations, nothing about you.'],
      ['Google Maps (Places)', 'Hotels near a station, when it is switched on. We send the station\'s name and location, nothing about you.'],
      ['Tavily (web search)', 'Finds room listings near a station for "Stay the night". We send the station\'s name, nothing about you.'],
      ['Anthropic, or Amazon Bedrock (Claude)', 'Reads a ticket you paste or photograph to find the PNR, and writes the short plan B text.'],
      ['Meta (WhatsApp)', 'WhatsApp updates are coming soon. The assistant is built and is pending Meta business verification. Until then, alerts reach you as notifications from this app.'],
      ['Twilio (voice calls)', 'Only if you turn on "Call me before my station" for a trip: we send your mobile number and the station name so Twilio can place the reminder call. Twilio keeps its own call records.'],
      ['Twilio (WhatsApp)', 'Sends "WhatsApp updates" for a trip when you turn them on (limited testing; off by default), and passes your replies to us. We send your phone number and the alert text (never your PNR, berth or name). Send STOP to stop them.'],
      ['Your browser\'s push service', 'Google, Apple or Mozilla deliver the notifications.'],
    ],
    neverH: 'What we never do',
    never: ['Sell or rent your data.', 'Show ads or track you across other sites.', 'Put your PNR, berth or name in WhatsApp replies.', 'Charge a stranded passenger.'],
    deleteH: 'Delete your data',
    deleteIn: 'This deletes your phone number, your email, your list of trips, your sign-in sessions and WhatsApp alerts at once.',
    deleteOut: 'Without an account we hold no phone number. Remove a trip from this phone with "Remove" in My trips; on our side it is deleted 30 days after the journey. If you signed in on another phone, sign in here to delete your account.',
    signIn: 'Sign in to delete my account',
    contactH: 'Contact', contact: 'Questions or a request about your data:', contactLink: 'open an issue on GitHub',
  },
  hi: {
    title: 'प्राइवेसी', updated: 'अपडेट: 19 दिसंबर 2026',
    short: 'हम सिर्फ़ उतना रखते हैं जितना आपकी यात्रा के लिए ज़रूरी है, और उतने ही समय तक। Nama Rail बिना अकाउंट के भी चलता है।',
    storeH: 'हम क्या रखते हैं, और क्यों',
    store: [
      ['आपका फ़ोन नंबर', 'सिर्फ़ तब जब आप साइन इन करें। यही आपका अकाउंट है। स्क्रीन और हमारे लॉग में सिर्फ़ आख़िरी 4 अंक दिखते हैं। साइन-इन कोड सिर्फ़ बदले हुए (hash) रूप में रखे जाते हैं और 5 से 10 मिनट में खत्म हो जाते हैं।'],
      ['आपका ईमेल पता', 'सिर्फ़ तब जब आप ईमेल से साइन इन करें। यह सिर्फ़ आपका 6 अंकों का साइन-इन कोड पहुँचाता है: Amazon Cognito इसे रखता है और ईमेल भेजता है (no-reply@verificationemail.com से)। यह जाँचने के लिए कि उसी ईमेल से नंबर में साइन इन हो, हम इसका बदला हुआ (hash) रूप रखते हैं, और इसे a***@gmail.com जैसा दिखाते हैं। हमारे लॉग में कभी नहीं, किसी और काम के लिए कभी नहीं।'],
      ['एक रैंडम डिवाइस कोड', 'यह फ़ोन बनाता है, बिना आपके नाम या नंबर के, ताकि यहाँ जोड़ी यात्राएँ और उनके अलर्ट बिना अकाउंट के चलें। यह किसी को नहीं दिखाया जाता।'],
      ['आपकी भेजी बग रिपोर्ट', 'सिर्फ़ जब आप भेजें (अकाउंट, बग की रिपोर्ट करें)। आपका लिखा, ईमेल अगर दें, स्क्रीनशॉट अगर जोड़ें, और पेज, ऐप वर्ज़न, ब्राउज़र और आख़िरी एरर। यात्रा लिंक हटा दिए जाते हैं। 90 दिन बाद मिटा दी जाती है।'],
      ['आपकी यात्राएँ और PNR', 'ट्रेन नंबर, स्टेशन, समय और PNR, ताकि हम आपकी ट्रेन और कनेक्शन देख सकें। हम यात्रियों के नाम, कोच या बर्थ नंबर नहीं रखते।'],
      ['पुश सब्सक्रिप्शन', 'अगर आप अलर्ट चालू करते हैं, तो आपका ब्राउज़र हमें इस फ़ोन पर सूचना भेजने का एक पता देता है, इस यात्रा के लिए और इस फ़ोन पर बाद में जोड़ी यात्राओं के लिए।'],
      ['आपके भेजे WhatsApp मैसेज', 'WhatsApp अपडेट जल्द आ रहे हैं। असिस्टेंट तैयार है और Meta के बिज़नेस वेरिफ़िकेशन का इंतज़ार है। तब तक अलर्ट इस ऐप की सूचनाओं (नोटिफ़िकेशन) से आप तक पहुँचते हैं। चालू होने पर हम आपके मैसेज जवाब देने (यात्रा की स्थिति, आपके विकल्प) और साइन इन के लिए इस्तेमाल करते हैं, और आपके नंबर और यात्रा का जुड़ाव रखते हैं।'],
      ['ट्रेन की गुमनाम जगह (अपनी मर्ज़ी से)', 'सिर्फ़ तब जब आप "इस ट्रेन के यात्रियों की मदद करें" चालू करें: आपके फ़ोन से ट्रेन की जगह, एक रैंडम डिवाइस कोड के साथ, बिना नाम या नंबर के।'],
      ['टिकट का टेक्स्ट या फ़ोटो', 'PNR ढूँढने के लिए एक बार इस्तेमाल होता है। हम PNR रखते हैं, फ़ोटो नहीं।'],
    ],
    longH: 'कितने समय तक',
    long: [
      ['यात्राएँ', 'यात्रा खत्म होने के 30 दिन बाद तक, फिर अपने आप मिट जाती हैं।'],
      ['अकाउंट', 'जब तक आप उसे न मिटाएँ (नीचे बटन)।'],
      ['ट्रेन की साझा जगह', 'एक दिन।'],
      ['साइन-इन कोड', 'पाँच मिनट (WhatsApp) या दस मिनट (ईमेल)।'],
    ],
    whoH: 'हमारे लिए कौन प्रोसेस करता है',
    who: [
      ['Amazon Web Services (AWS)', `ऐप, डेटाबेस और साइन इन (Amazon Cognito, जो साइन-इन कोड का ईमेल भी भेजता है) चलाता है, ${REGION.hi} में।`],
      ['RailKit (RapidAPI के ज़रिए)', 'टाइमटेबल, ट्रेन की लाइव स्थिति, किराया, सीट और PNR स्थिति। हम ट्रेन नंबर, स्टेशन कोड, तारीख और आपका PNR भेजते हैं।'],
      ['OpenStreetMap', 'नक्शे (OpenFreeMap) और स्टेशन के पास होटल (Overpass)। हम स्टेशन की जगह भेजते हैं, आपके बारे में कुछ नहीं।'],
      ['Google Maps (Places)', 'स्टेशन के पास होटल, जब यह चालू हो। हम स्टेशन का नाम और जगह भेजते हैं, आपके बारे में कुछ नहीं।'],
      ['Tavily (वेब खोज)', '"रात में रुकें" के लिए स्टेशन के पास कमरों की सूची ढूँढता है। हम स्टेशन का नाम भेजते हैं, आपके बारे में कुछ नहीं।'],
      ['Anthropic, या Amazon Bedrock (Claude)', 'आपके पेस्ट किए या फ़ोटो वाले टिकट से PNR पढ़ता है, और छोटा प्लान B लिखता है।'],
      ['Meta (WhatsApp)', 'WhatsApp अपडेट जल्द आ रहे हैं। असिस्टेंट तैयार है और Meta के बिज़नेस वेरिफ़िकेशन का इंतज़ार है। तब तक अलर्ट इस ऐप की सूचनाओं (नोटिफ़िकेशन) से आप तक पहुँचते हैं।'],
      ['Twilio (वॉइस कॉल)', 'सिर्फ़ तब, जब आप किसी यात्रा के लिए "स्टेशन से पहले मुझे कॉल करें" चालू करें: हम आपका मोबाइल नंबर और स्टेशन का नाम भेजते हैं ताकि Twilio याद दिलाने वाली कॉल कर सके। Twilio अपने कॉल रिकॉर्ड खुद रखता है।'],
      ['Twilio (WhatsApp)', 'जब आप किसी यात्रा के "WhatsApp अपडेट" चालू करते हैं (सीमित टेस्टिंग; शुरू में बंद), तो यह उन्हें भेजता है और आपके जवाब हम तक पहुँचाता है। हम आपका फ़ोन नंबर और अलर्ट का टेक्स्ट भेजते हैं (आपका PNR, बर्थ या नाम कभी नहीं)। रोकने के लिए STOP भेजें।'],
      ['आपके ब्राउज़र की पुश सेवा', 'Google, Apple या Mozilla सूचनाएँ पहुँचाते हैं।'],
    ],
    neverH: 'हम कभी नहीं करते',
    never: ['आपका डेटा बेचना या किराये पर देना।', 'विज्ञापन दिखाना या दूसरी साइटों पर आपको ट्रैक करना।', 'WhatsApp जवाब में आपका PNR, बर्थ या नाम लिखना।', 'फँसे हुए यात्री से पैसे लेना।'],
    deleteH: 'अपना डेटा मिटाएँ',
    deleteIn: 'इससे आपका फ़ोन नंबर, ईमेल, यात्राओं की सूची, साइन-इन सेशन और WhatsApp अलर्ट एक साथ मिट जाते हैं।',
    deleteOut: 'बिना अकाउंट के हमारे पास कोई फ़ोन नंबर नहीं है। मेरी यात्राएँ में "हटाएँ" से इस फ़ोन से यात्रा हटाएँ; हमारी तरफ़ वह यात्रा के 30 दिन बाद मिट जाती है। अगर आपने किसी दूसरे फ़ोन पर साइन इन किया था, तो अकाउंट मिटाने के लिए यहाँ साइन इन करें।',
    signIn: 'अकाउंट मिटाने के लिए साइन इन करें',
    contactH: 'संपर्क', contact: 'आपके डेटा के बारे में सवाल या अनुरोध:', contactLink: 'GitHub पर issue खोलें',
  },
};

/** /privacy: plain language, English and Hindi. Reachable directly (the server sends index.html for unknown paths). */
export function Privacy({ lang }: { lang: Lang }) {
  const p = P[lang], t = acct(lang);
  const s = useSession();
  const [note, setNote] = useState('');
  return (
    <main className="account privacy">
      <header className="privacy-head">
        <span className="wa-badge blue"><Icon name="lock" size={22} /></span>
        <h1>{p.title}</h1>
        <p className="small muted">{p.updated}</p>
        <p className="lede">{p.short}</p>
      </header>
      <section className="card"><h2>{p.storeH}</h2><dl className="facts">{p.store.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
      <section className="card"><h2>{p.longH}</h2><dl className="facts two">{p.long.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
      <section className="card"><h2>{p.whoH}</h2><dl className="facts">{p.who.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
      <section className="card"><h2>{p.neverH}</h2><ul className="never">{p.never.map((x) => <li key={x}><Icon name="x" size={15} />{x}</li>)}</ul></section>
      <section className="card" id="delete">
        <h2>{p.deleteH}</h2>
        {note && <p className="ok small" role="status"><Icon name="check" size={15} /> {note}</p>}
        {/* just deleted: the confirmation only, not a sign-in button asking to delete the account again */}
        {s ? <><p className="small">{p.deleteIn}</p><DeleteAccount lang={lang} className="danger-btn wide" onDone={setNote} /></>
          : note ? <p className="small muted">{p.deleteOut.split(/(?<=30 days after the journey\.|यात्रा के 30 दिन बाद मिट जाती है।)/)[0]}</p>
          : <><p className="small">{p.deleteOut}</p><button className="secondary wide" onClick={() => navigate('/login?next=/privacy')}>{p.signIn}</button></>}
      </section>
      <section className="card slim"><h2>{p.contactH}</h2><p className="small">{p.contact} <a href={CONTACT} target="_blank" rel="noopener">{p.contactLink}</a>.</p></section>
      <p className="small muted center">{t.footer}</p>
    </main>
  );
}
