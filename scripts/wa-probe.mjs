// Reads our WhatsApp phone number's status from the Graph API (read-only). Runs in GitHub Actions with WA_TOKEN (never printed).
const id = process.env.WA_PHONE_ID || '1590480854138212';
const ask = async (fields) => {
  const r = await fetch(`https://graph.facebook.com/v25.0/${id}?fields=${fields}`, { headers: { authorization: `Bearer ${process.env.WA_TOKEN ?? ''}` } });
  const body = await r.json().catch(() => ({}));
  console.log(`\n=== ${fields}\nHTTP ${r.status}\n${JSON.stringify(body, null, 2)}`);
  return body;
};
const base = await ask('display_phone_number,verified_name,status,code_verification_status,quality_rating,name_status,account_mode,platform_type,is_official_business_account,throughput');
await ask('health_status');
await ask('messaging_limit_tier,last_onboarded_time');
const tpl = (await import('node:fs')).readFileSync('template.yaml', 'utf8').match(/WaNumber: \{ Type: String, Default: '([^']+)'/)?.[1] ?? '';
const digits = (s) => String(s ?? '').replace(/\D/g, '');
console.log(`template WA_NUMBER ${tpl} matches display_phone_number: ${digits(tpl) === digits(base.display_phone_number)}`);
