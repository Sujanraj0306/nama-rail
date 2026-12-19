# Offline tracking e2e (g1-offline): a trip running now, GPS replayed along its route (?simulateGps=1, localhost only),
# the network cut: the train marker must keep moving with "Estimate from GPS"; back online it corrects to the server's
# view and no alert shows twice. Runs in its own browser context (a second phone).
import re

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
    s = {}

    def offline_gps():
        p.goto(BASE); p.get_by_role('heading', name='Search trains').wait_for()
        made = p.evaluate(FIND_AND_CREATE)
        if not made.get('token'): raise Exception('could not create a running trip: ' + str(made.get('error')))
        print(f"  (train {made['trainNo']}, {'from the 2016 timetable' if made['searched'] else 'searched times only'})")
        p.goto(f"{BASE}/t/{made['token']}?simulateGps=1")
        mk.wait_for(timeout=20000)
        p.get_by_text('Tracking pauses if you close the app or lock the phone', exact=False).first.wait_for()
        p.get_by_role('switch', name=re.compile('Keep the screen on')).wait_for()
        p.get_by_text(re.compile('Saved for offline')).first.wait_for()
        p.wait_for_timeout(2000)  # a few replayed fixes while online (the marker stays on the server's view)
        ctx.set_offline(True)
        p.get_by_text(re.compile('No network')).wait_for(timeout=20000)
        p.locator('.map-label', has_text='Estimate from GPS').wait_for(timeout=20000)
        p.locator('.offpanel', has_text='Estimate from GPS').wait_for()
        if mk.get_attribute('data-kind') != 'gps': raise Exception('marker is not from GPS: ' + str(mk.get_attribute('data-kind')))
        a = pos(); p.wait_for_timeout(4000); c = pos()
        if not a[0] or a == c: raise Exception(f'marker did not move offline: {a} then {c}')
        p.get_by_text(re.compile('Get down at|Next station')).first.wait_for()
        p.get_by_text('Delay (estimate)').wait_for()
        s['moved'] = (a, c)
        shot('30-offline-gps')
    step('offline: replayed GPS moves the marker with "Estimate from GPS"', offline_gps)

    def reconnect():
        if 'moved' not in s: raise Exception('previous step failed')
        ctx.set_offline(False)
        p.locator('.map-label').filter(has_text=re.compile(r'^(Estimate|Live position · .+)$')).wait_for(timeout=20000)
        if p.get_by_text(re.compile('No network')).count(): raise Exception('still offline after reconnecting')
        if p.locator('.offpanel').count(): raise Exception('the offline panel stayed after reconnecting')
        if mk.get_attribute('data-kind') == 'gps': raise Exception('marker still from GPS online')
        sigs = p.evaluate("() => [...document.querySelectorAll('.alerts [data-sig]')].map((e) => e.dataset.sig)")
        if len(sigs) != len(set(sigs)): raise Exception(f'an alert is listed twice: {sigs}')
        shown = p.evaluate('() => window.__namaNotified || []')
        if len(shown) != len(set(shown)): raise Exception(f'an alert was shown twice: {shown}')
        shot('31-back-online')
    step('back online: corrects to the server, no alert twice', reconnect)
    ctx.close()
