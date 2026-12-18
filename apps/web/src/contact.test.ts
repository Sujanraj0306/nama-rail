import { describe, expect, it } from 'vitest';
import { vcard, waLink } from './contact';

describe('WhatsApp contact', () => {
  it('vCard named Nama Rail with the WhatsApp number; wa.me link', () => {
    const v = vcard('+1 555 646 5795', 'https://example.test');
    expect(v).toContain('FN:Nama Rail\r\n');
    expect(v).toContain('TEL;TYPE=CELL;waid=15556465795:+15556465795\r\n');
    expect(v).toContain('URL:https://example.test\r\n');
    expect(v.startsWith('BEGIN:VCARD\r\nVERSION:3.0')).toBe(true);
    expect(v.endsWith('END:VCARD\r\n')).toBe(true);
    expect(waLink('+1 (555) 646-5795', 'Hi')).toBe('https://wa.me/15556465795?text=Hi');
  });
});
