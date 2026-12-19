// Places one real test call (Twilio REST) and prints only status, error code and message. Secrets never printed.
const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM, to = process.env.TEST_CALL_TO;
const mask = (n) => '••••' + String(n ?? '').slice(-4);
console.log('from is +17372508034:', from === '+17372508034', '| to', mask(to), '| to is E.164:', /^\+\d{10,15}$/.test(to ?? ''));
const text = 'Hello, this is Nama Rail. Your train is about fifteen minutes from Erode Junction. Please collect your luggage and get ready to get down. Have a safe journey.';
const url = 'https://lu58qruhgf.execute-api.ap-southeast-2.amazonaws.com/api/twilio/voice?s=Erode%20Junction&l=en';
const page = await fetch(url).then((r) => r.text()).catch((e) => String(e));
console.log('voice page:', page.slice(0, 120));
const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: to, From: from, Url: url }) });
const j = await r.json().catch(() => ({}));
console.log(`Url call (To, From, Url only): HTTP ${r.status} code=${j.code ?? '-'} message=${String(j.message ?? '').replace(/\+?\d{6,}/g, (m) => mask(m))} status=${j.status ?? '-'} sid=${String(j.sid ?? '').slice(0, 6)}…`);
