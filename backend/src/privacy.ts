/** Phone numbers: one E.164 form everywhere, and only the last 4 digits in logs and on screen. */

/**
 * Normalise a phone number to E.164 (+<country><number>), or null if it is not one.
 * Indian mobile numbers may be typed without the country code: 98765 43210, 098765 43210, 91 98765 43210.
 * Other countries need the leading + (or 00).
 */
export function normalisePhone(input: unknown): string | null {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let s = String(input).trim().replace(/[\s().\-\u00a0]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!/^\+?\d+$/.test(s)) return null;
  if (!s.startsWith('+')) {
    if (/^[6-9]\d{9}$/.test(s)) return '+91' + s; // 10-digit Indian mobile
    if (/^0[6-9]\d{9}$/.test(s)) return '+91' + s.slice(1); // with the trunk 0
    if (/^91[6-9]\d{9}$/.test(s)) return '+' + s; // country code without + (WhatsApp sends numbers like this)
    return null;
  }
  if (s.startsWith('+91')) return /^\+91[6-9]\d{9}$/.test(s) ? s : null;
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : null;
}

/** "••••••3210": safe for logs and screens. */
export function maskPhone(phone: string | null | undefined): string {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d.length < 4 ? '••••' : '••••••' + d.slice(-4);
}

/**
 * An email address in one form (trimmed, lower case), or null if it is not one. Only used to deliver sign-in codes:
 * the account is still the phone number.
 */
export function normaliseEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (s.length > 254 || !/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s) || s.includes('..')) return null;
  return s;
}

/** "a***@gmail.com": the first letter and the domain, safe for logs and screens. */
export function maskEmail(email: string | null | undefined): string {
  const s = String(email ?? '');
  const at = s.lastIndexOf('@');
  if (at < 1) return '***';
  return `${s[0]}***${s.slice(at)}`;
}
