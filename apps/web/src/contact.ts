/** Contact card for "Save contact": the WhatsApp number from /api/config as a vCard named "Nama Rail". */
export function vcard(number: string, url = ''): string {
  const d = number.replace(/\D/g, '');
  return [
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Nama Rail', 'N:;Nama Rail;;;', 'ORG:Nama Rail',
    `TEL;TYPE=CELL;waid=${d}:+${d}`, ...(url ? [`URL:${url}`] : []), 'NOTE:Train trip status and alerts on WhatsApp', 'END:VCARD',
  ].join('\r\n') + '\r\n';
}

/** https://wa.me/<digits>?text=… */
export const waLink = (number: string, text: string) => `https://wa.me/${number.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;

export function downloadVcf(number: string, url: string) {
  const blob = new Blob([vcard(number, url)], { type: 'text/vcard' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'Nama Rail.vcf';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
