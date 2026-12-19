// Places one real test call (Twilio REST) and prints only status, error code and message. Secrets never printed.
const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM, to = process.env.TEST_CALL_TO;
const mask = (n) => '••••' + String(n ?? '').slice(-4);
console.log('from is +17372508034:', from === '+17372508034', '| to', mask(to), '| to is E.164:', /^\+\d{10,15}$/.test(to ?? ''));
const text = 'Hello, this is Nama Rail. Your train is about fifteen minutes from Erode Junction. Please collect your luggage and get ready to get down. Have a safe journey.';
const tries = [
  ['Polly.Aditi en-IN with xml header', `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Aditi" language="en-IN">${text}</Say><Say voice="Polly.Aditi" language="en-IN">${text}</Say><Hangup/></Response>`],
  ['Polly.Aditi en-IN, no xml header', `<Response><Say voice="Polly.Aditi" language="en-IN">${text}</Say><Say voice="Polly.Aditi" language="en-IN">${text}</Say><Hangup/></Response>`],
  ['alice en-IN, no xml header', `<Response><Say voice="alice" language="en-IN">${text}</Say><Say voice="alice" language="en-IN">${text}</Say><Hangup/></Response>`],
];
for (const [name, twiml] of tries) {
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: to, From: from, Twiml: twiml }) });
  const j = await r.json().catch(() => ({}));
  console.log(`${name}: HTTP ${r.status} code=${j.code ?? '-'} message=${String(j.message ?? '').replace(/\+?\d{6,}/g, (m) => mask(m))} status=${j.status ?? '-'}`);
  if (r.ok) break;
}
