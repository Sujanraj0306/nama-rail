import { describe, expect, it } from 'vitest';
import { complete, parseTicketText, parseTickets, ticketDate } from './ticket';

// made-up PNRs and names: never a real passenger's
const KNOWN = new Set(['CBE', 'ED', 'TUP', 'MAS', 'LKO', 'DBG', 'NDLS', 'CSMT', 'MAQ', 'SBC']);
const isStation = (c: string) => KNOWN.has(c);

describe('ticketDate', () => {
  it('reads the date shapes tickets use', () => {
    expect(ticketDate('19-12-26')).toBe('2026-12-19');
    expect(ticketDate('19/12/2026')).toBe('2026-12-19');
    expect(ticketDate('19-Dec-2026')).toBe('2026-12-19');
    expect(ticketDate('19 Dec 2026')).toBe('2026-12-19');
    expect(ticketDate('Dec 19, 2026')).toBe('2026-12-19');
    expect(ticketDate('2026-12-19')).toBe('2026-12-19');
  });
  it('rejects impossible dates', () => {
    expect(ticketDate('31-02-26')).toBeUndefined();
    expect(ticketDate('19-Foo-2026')).toBeUndefined();
  });
});

describe('IRCTC booking SMS', () => {
  it('reads the usual SMS (12676 CBE-ED, 2S, Current Booking)', () => {
    const f = parseTicketText('PNR:4512345678,TRN:12676,DOJ:19-12-26,2S,CBE-ED,DP:15:15,Boarding at CBE only.\nRAVI K,D3 45,Fare:105,SC:0+PG CHGS. -IRCTC', isStation);
    expect(f).toMatchObject({ pnr: '4512345678', trainNo: '12676', date: '2026-12-19', from: 'CBE', to: 'ED', dep: '15:15', cls: '2S' });
    expect(complete(f)).toBe(true);
  });
  it('reads the SCH DEP / CLS variant', () => {
    const f = parseTicketText('PNR-4512345678 TRAIN-12676 DOJ-19-12-2026 SCH DEP-15:15 CLS-2S FROM-CBE TO-ED Current Booking', isStation);
    expect(f).toMatchObject({ pnr: '4512345678', trainNo: '12676', date: '2026-12-19', from: 'CBE', to: 'ED', dep: '15:15', cls: '2S' });
  });
  it('reads SMS dates without separators ("Dt 19Dec26")', () => {
    const f = parseTicketText('PNR 4512345678 Trn 12676 Dt 19Dec26 Frm CBE to ED Cls 2S', isStation);
    expect(f).toMatchObject({ trainNo: '12676', date: '2026-12-19', from: 'CBE', to: 'ED' });
    expect(parseTicketText('PNR 4512345678 Trn 12676 Dt 19DECEMBER2026 Frm CBE to ED', isStation)?.date).toBe('2026-12-19');
  });
  it('reads "Frm X to Y" and "Dt"', () => {
    const f = parseTicketText('PNR 4512345678 Trn 12676 Dt 19/12/2026 Frm CBE to ED Cls 2S', isStation);
    expect(f).toMatchObject({ trainNo: '12676', date: '2026-12-19', from: 'CBE', to: 'ED', cls: '2S' });
  });
  it('the boarding point wins over the booked-from station', () => {
    const f = parseTicketText('PNR:4512345678,TRN:12676,DOJ:19-12-26,SL,MAS-ED,DP:06:15,Boarding at TUP only.', isStation);
    expect(f.from).toBe('TUP');
    expect(f.to).toBe('ED');
  });
  it('a bare PNR is not a ticket', () => {
    const f = parseTicketText('4512345678', isStation);
    expect(f.pnr).toBe('4512345678');
    expect(complete(f)).toBe(false);
  });
  it('never takes unknown codes as stations', () => {
    const f = parseTicketText('PNR:4512345678,TRN:12676,DOJ:19-12-26,2S,XYZ-ABC', isStation);
    expect(f.from).toBeUndefined();
    expect(complete(f)).toBe(false);
  });
  it('reads several SMS pasted together, each on its own', () => {
    const t = parseTickets('PNR:4512345678,TRN:12676,DOJ:19-12-26,2S,CBE-ED,DP:15:15\nPNR:4598765432,TRN:12601,DOJ:20-12-26,SL,MAS-SBC,DP:20:10', isStation);
    expect(t.map((x) => [x.pnr, x.trainNo, x.from, x.to, x.date])).toEqual([['4512345678', '12676', 'CBE', 'ED', '2026-12-19'], ['4598765432', '12601', 'MAS', 'SBC', '2026-12-20']]);
  });
});

describe('IRCTC e-ticket text', () => {
  it('reads the column layout (codes in brackets, Departure line)', () => {
    const txt = [
      'Electronic Reservation Slip (ERS)',
      'Booked From          Boarding At          To',
      'COIMBATORE JN (CBE)  COIMBATORE JN (CBE)  ERODE JN (ED)',
      'Start Date* 19-Dec-2026     Departure* 15:15 19-Dec-2026     Arrival* 16:40 19-Dec-2026',
      'PNR          Train No./Name          Class',
      '4512345678   12676/KOVAI SF EXP      SECOND SITTING (2S)',
      'Quota GENERAL (GN)   Distance 101 KM   Booking Date 19-Dec-2026 13:37:00 HRS',
      'Passenger Details',
      '1. RAVI K  34  M  (MAQ)  CNF/D3/45',
    ].join('\n');
    const f = parseTicketText(txt, isStation);
    expect(f).toMatchObject({ pnr: '4512345678', trainNo: '12676', trainName: 'KOVAI SF EXP', date: '2026-12-19', from: 'CBE', to: 'ED', dep: '15:15', arr: '16:40', arrDate: '2026-12-19', cls: '2S' });
  });
  it('reads labels on one line each', () => {
    const txt = 'Train No./Name: 12676/KOVAI SF EXP\nDate of Journey: 19-Dec-2026\nBoarding At: COIMBATORE JN (CBE)\nTo: ERODE JN (ED)\nClass: 2S';
    expect(parseTicketText(txt, isStation)).toMatchObject({ trainNo: '12676', date: '2026-12-19', from: 'CBE', to: 'ED', cls: '2S' });
  });
  it('old station codes become current ones', () => {
    const f = parseTicketText('PNR:4512345678,TRN:12138,DOJ:20-12-26,3A,CSTM-NDLS,DP:22:10', (c) => c === 'CSMT' || c === 'NDLS');
    expect(f.from).toBe('CSMT');
  });
});
