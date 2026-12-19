# A PNR that cannot be checked never dead-ends the passenger (19 Dec: a real Current Booking failed "right now" on
# every try). Local mode has no RailKit key, so every PNR lookup is "unavailable": (1) an IRCTC booking SMS for 12676
# CBE -> ED builds the trip from the text, labelled "From your ticket. PNR details not confirmed yet."; (2) a bare PNR
# shows the owner's message and "Add the train by number", which opens the Train no. tab, and that train makes the
# trip (the PNR kept, never shown); (3) no error text suggests the demo. Runs in its own browser context.
# The PNRs here are made up.
import re
from datetime import datetime, timedelta, timezone

PENDING = "We couldn't check this PNR yet (new bookings can take a while to appear). Add the train by number instead."


def run(b, BASE, step, OUT, errs, TOMORROW):
    if re.search(r'execute-api|cloudfront|amazonaws', BASE):
        print('  (PNR fallback steps use made-up PNRs: local only, skipped for', BASE + ')')
        return
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    p = ctx.new_page()
    p.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n: p.screenshot(path=f'{OUT}/{n}.png', full_page=True)
    y, m, d = TOMORROW.split('-')
    sms = f'PNR:4512345629,TRN:12676,DOJ:{d}-{m}-{y[2:]},2S,CBE-ED,DP:15:15,Boarding at CBE only.\nRAVI K,D3 45,Fare:105'

    def no_demo(text, where):
        if re.search(r'demo|try again in a minute', text, re.I): raise Exception(f'{where}: error suggests the demo or a retry: {text}')

    def sms_trip():
        p.goto(BASE); p.locator('input[name=pnr]').wait_for()
        p.get_by_role('button', name='Paste SMS').click(); p.fill('textarea', sms); p.get_by_role('button', name='Watch my trip').click()
        # the "Ticket found" sheet: the train, the PNR never in full; Done opens the trip
        d = p.get_by_role('dialog', name='Ticket found'); d.wait_for(timeout=30000)
        d.get_by_text(re.compile('12676')).first.wait_for(timeout=20000); d.get_by_text('PNR not checked yet').wait_for()
        if '4512345629' in d.inner_text(): raise Exception('the PNR is shown in full in the Ticket found sheet')
        d.get_by_role('button', name='Add connecting train').wait_for(); shot('29-ticket-found')
        d.get_by_role('button', name='Done').click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+'), timeout=30000)
        p.get_by_text('From your ticket. PNR details not confirmed yet', exact=False).first.wait_for(timeout=20000)
        p.get_by_text(re.compile('Kovai', re.I)).first.wait_for()
        body = p.inner_text('body')
        if '4512345629' in body: raise Exception('the PNR is shown in full on the trip screen')
        shot('30-pnr-from-ticket')
    step('PNR not checkable: the booking SMS builds the trip, labelled "From your ticket"', sms_trip)

    def bare_pnr():
        p.goto(BASE); p.locator('input[name=pnr]').wait_for()
        p.fill('input[name=pnr]', '4512345678'); p.get_by_role('button', name='Find my ticket').click()
        p.get_by_role('dialog', name='Ticket not found yet').wait_for(timeout=30000)  # the same sheet, never a dead end
        err = p.locator('.add .error'); err.wait_for(timeout=30000)
        text = err.inner_text()
        if text.strip() != PENDING: raise Exception(f'expected the owner\'s message, saw: {text}')
        no_demo(text, 'bare PNR')
        shot('31-pnr-pending')
        p.get_by_role('button', name='Add the train by number').click()
        p.locator('input[name=trainNo]').wait_for(timeout=5000)  # the train form opened (the sheet closed)
        if p.get_by_role('dialog').count(): raise Exception('the sheet stayed open over the train form')
        p.get_by_text(re.compile(r'PNR ••••78 is kept')).wait_for()
        # the day after: the SMS trip above is this train tomorrow, and the same train again would open that trip (duplicate)
        day2 = (datetime.strptime(TOMORROW, '%Y-%m-%d') + timedelta(days=1)).strftime('%Y-%m-%d')
        p.fill('input[name=trainNo]', '12676'); p.fill('input[name=trainDate]', day2)
        p.fill('input[name=boardAt]', 'CBE'); p.get_by_role('option', name=re.compile('CBE')).first.click()
        p.fill('input[name=getOffAt]', 'ED'); p.get_by_role('option', name=re.compile(r'\bED\b')).first.click()
        p.get_by_role('button', name='Add this train').click()
        p.wait_for_url(re.compile(r'/t/[A-Za-z0-9]+'), timeout=30000)
        p.get_by_text('PNR not checked yet', exact=False).first.wait_for(timeout=20000)
        if '4512345678' in p.inner_text('body'): raise Exception('the PNR is shown in full on the trip screen')
        shot('32-pnr-by-number')
    step('bare PNR: the owner\'s message, "Add the train by number" opens Train no., and the train makes the trip', bare_pnr)

    def errors_never_demo():
        # the other real-ticket errors (nothing found in the text, a picture with reading off) never point at the demo
        p.goto(BASE); p.fill('input[name=pnr]', 'my ticket is for tomorrow'); p.get_by_role('button', name='Find my ticket').click()
        e = p.locator('.add .error'); e.wait_for(timeout=20000); no_demo(e.inner_text(), 'no PNR')
        p.set_input_files('.add input[type=file]', files=[{'name': 'ticket.pdf', 'mimeType': 'application/pdf', 'buffer': b'%PDF-1.4\n%made up\n'}])
        e = p.locator('.add .error').filter(has_text=re.compile('not available right now')); e.wait_for(timeout=20000)
        if 'Train no.' not in e.inner_text(): raise Exception(f'picture error does not name the Train no. tab: {e.inner_text()}')
        no_demo(e.inner_text(), 'picture')
    step('real-ticket errors never suggest the demo; a PDF e-ticket is accepted and the error names the Train no. tab', errors_never_demo)
    ctx.close()
