/** Pull 10-digit PNRs out of pasted booking SMS or ticket text. */
export function extractPnrs(text: string): string[] {
  const out: string[] = [];
  const re = /(?:PNR(?:\s*(?:No\.?|Number|:|-))*\s*[:\-]?\s*)?\b(\d{10})\b/gi;
  for (const m of text.matchAll(re)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

export const maskPnr = (p: string) => '••••' + p.slice(-2);
