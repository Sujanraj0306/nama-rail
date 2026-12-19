# Offline tracking e2e (g1-offline): a trip running now, GPS replayed along its route (?simulateGps=1, localhost only),
# the network cut: the train marker must keep moving with "Estimate from GPS" and "your station is coming" fires on the
# phone; back online the marker goes back to the server's place, and going offline again repeats no alert. The replay
# starts 12 km before the get-down station (&simKmLeft=12 at 60 km/h), so the arrival alert is about 12 min away by GPS
# while the server's timetable puts it 90+ min away (the server cannot have sent it). Runs in its own browser context.
import math, re

# A train running now: the 2016 timetable's NDLS -> HWH trains today or yesterday (IST); else the searched times alone.
FIND_AND_CREATE = """async () => {
  const now = Date.now(), ist = (t) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10);
  let pick = null;
  for (const date of [ist(now), ist(now - 86400e3)]) {
    const r = await fetch(`/api/search?from=NDLS&to=HWH&date=${date}&pax=1&cls=SL&changes=0&fares=0`).then((x) => x.json()).catch(() => null);
    pick = (r?.direct ?? []).find((o) => o.dep <= now - 20 * 60e3 && o.arr >= now + 90 * 60e3);
    if (pick) break;
  }
  const t = pick ? { trainNo: pick.trainNo, from: pick.from, to: pick.to, dep: pick.dep, arr: pick.arr, source: 'timetable' }
                 : { trainNo: '12301', from: 'NDLS', to: 'HWH', dep: now - 60 * 60e3, arr: now + 16 * 3600e3, source: 'timetable' };
  const res = await fetch('/api/trips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trains: [{ ...t, date: ist(t.dep) }], route: true }) });
  const j = await res.json();
  return { token: j.token, trainNo: t.trainNo, searched: !!pick, error: j.error };
}"""


def run(b, BASE, step, OUT, errs):
    if not re.match(r'^https?://(localhost|127\.0\.0\.1|[a-z0-9.-]+\.localhost)(:\d+)?', BASE):
        print('  (offline GPS replay runs on localhost only: skipped for', BASE + ')')
        return
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, geolocation={'latitude': 22.5, 'longitude': 88.3}, permissions=['geolocation'])
    p = ctx.new_page()
    p.on('pageerror', lambda e: errs.append(str(e)))
    shot = lambda n: p.screenshot(path=f'{OUT}/{n}.png', full_page=True)
    mk = p.locator('.mk-train')
    pos = lambda: (mk.get_attribute('data-lat'), mk.get_attribute('data-lon'))
    def km(a, b):
        (la1, lo1), (la2, lo2) = [(float(x[0]), float(x[1])) for x in (a, b)]
        r = math.pi / 180
        h = math.sin((la2 - la1) * r / 2) ** 2 + math.cos(la1 * r) * math.cos(la2 * r) * math.sin((lo2 - lo1) * r / 2) ** 2
        return 2 * 6371 * math.asin(math.sqrt(h))
    local_sigs = lambda: p.evaluate("() => [...document.querySelectorAll('.alerts .alert.local[data-sig]')].map((e) => e.dataset.sig)")
    server_sigs = lambda: p.evaluate("() => [...document.querySelectorAll('.alerts .alert:not(.local)[data-sig]')].map((e) => e.dataset.sig)")
    notified = lambda: p.evaluate('() => window.__namaNotified || []')
    s = {}

    def offline_gps():
        p.goto(BASE); p.get_by_role('heading', name='Search trains').wait_for()
        made = p.evaluate(FIND_AND_CREATE)
        if not made.get('token'): raise Exception('could not create a running trip: ' + str(made.get('error')))
        print(f"  (train {made['trainNo']}, {'from the 2016 timetable' if made['searched'] else 'searched times only'})")
        p.goto(f"{BASE}/t/{made['token']}?simulateGps=1&simKmLeft=12&simSpeed=60")
        mk.wait_for(timeout=20000)
        p.get_by_text('Tracking pauses if you close the app or lock the phone', exact=False).first.wait_for()
        p.get_by_role('switch', name=re.compile('Keep the screen on')).wait_for()
        p.get_by_text(re.compile('Saved for offline')).first.wait_for()
        p.wait_for_timeout(2000)  # a few replayed fixes while online (the marker stays on the server's view)
        if mk.get_attribute('data-kind') == 'gps': raise Exception('marker from GPS while online')
        s['online'] = pos()
        if any(x.startswith('arrive:') for x in server_sigs()): raise Exception('the server already sent the arrival alert: the test proves nothing')
        ctx.set_offline(True)
        p.get_by_text(re.compile('No network')).wait_for(timeout=20000)
        p.locator('.map-label', has_text='Estimate from GPS').wait_for(timeout=20000)
        p.locator('.offpanel', has_text='Estimate from GPS').wait_for()
        if mk.get_attribute('data-kind') != 'gps': raise Exception('marker is not from GPS: ' + str(mk.get_attribute('data-kind')))
        a = pos(); p.wait_for_timeout(4000); c = pos()
        if not a[0] or a == c: raise Exception(f'marker did not move offline: {a} then {c}')
        p.get_by_text(re.compile('Get down at|Next station')).first.wait_for()
        p.get_by_text('Delay (estimate)').wait_for()
        if km(s['online'], c) < 20: raise Exception(f"the GPS place is not where the replay is: {s['online']} then {c}")
        # "your station is coming" fired on the phone with no network, once, listed once
        p.wait_for_function("() => (window.__namaNotified || []).some((x) => x.startsWith('arrive:'))", timeout=15000)
        arr = [x for x in notified() if x.startswith('arrive:')]
        if len(set(arr)) != len(arr): raise Exception(f'an arrival alert was shown twice: {arr}')
        if not any(x.startswith('arrive:') for x in local_sigs()): raise Exception('the arrival alert is not in the alerts list')
        s['arrive'] = arr
        s['moved'] = (a, c)
        shot('30-offline-gps')
    step('offline: replayed GPS moves the marker with "Estimate from GPS" and "station coming" fires once', offline_gps)

    def reconnect():
        if 'moved' not in s: raise Exception('previous step failed')
        ctx.set_offline(False)
        p.locator('.map-label').filter(has_text=re.compile(r'^(Estimate|Live position · .+)$')).wait_for(timeout=20000)
        if p.get_by_text(re.compile('No network')).count(): raise Exception('still offline after reconnecting')
        if p.locator('.offpanel').count(): raise Exception('the offline panel stayed after reconnecting')
        if mk.get_attribute('data-kind') == 'gps': raise Exception('marker still from GPS online')
        # the marker is back at the server's place (timetable and last delay), not the last GPS place 12 km out
        back = pos()
        if km(back, s['moved'][1]) < 20: raise Exception(f"marker stayed at the GPS place: {back}")
        if km(back, s['online']) > 15: raise Exception(f"marker is not at the server's place: {back} vs {s['online']}")
        if local_sigs(): raise Exception('the phone\'s own alerts are still listed online')
        sigs = server_sigs()
        if len(sigs) != len(set(sigs)): raise Exception(f'an alert is listed twice: {sigs}')
        shot('31-back-online')
        # offline again: the arrival alert the phone already showed is not shown a second time
        ctx.set_offline(True)
        p.locator('.map-label', has_text='Estimate from GPS').wait_for(timeout=20000)
        p.wait_for_timeout(4000)
        shown = notified()
        if len(shown) != len(set(shown)): raise Exception(f'an alert was shown twice: {shown}')
        if [x for x in shown if x in s['arrive']] != s['arrive']: raise Exception(f'the arrival alert came again: {shown}')
        ctx.set_offline(False)
        p.locator('.map-label').filter(has_text=re.compile(r'^(Estimate|Live position · .+)$')).wait_for(timeout=20000)
    step('back online: the marker goes back to the server\'s place; offline again repeats no alert', reconnect)
    ctx.close()
