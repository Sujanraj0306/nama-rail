// Reads our WhatsApp phone number's status from the Graph API. Runs in GitHub Actions with WA_TOKEN (never printed).
const id = process.env.WA_PHONE_ID || '1590480854138212';
const fields = 'display_phone_number,verified_name,status,code_verification_status,quality_rating,name_status,account_mode,platform_type,is_official_business_account,throughput';
const r = await fetch(`https://graph.facebook.com/v25.0/${id}?fields=${fields}`, { headers: { authorization: `Bearer ${process.env.WA_TOKEN ?? ''}` } });
const body = await r.json().catch(() => ({}));
console.log(`HTTP ${r.status}`);
console.log(JSON.stringify(body, null, 2));
const tpl = (await import('node:fs')).readFileSync('template.yaml', 'utf8').match(/WaNumber: \{ Type: String, Default: '([^']+)'/)?.[1] ?? '';
const digits = (s) => String(s ?? '').replace(/\D/g, '');
console.log(`template WA_NUMBER ${tpl} matches display_phone_number: ${digits(tpl) === digits(body.display_phone_number)}`);
