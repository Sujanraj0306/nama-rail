import { afterEach, describe, expect, it, vi } from 'vitest';

describe('whatsapp without a token (local mode)', () => {
  it('logs only the last 4 digits and the message type, never the number or the text', async () => {
    vi.stubEnv('WA_TOKEN', '');
    const { sendText } = await import('./whatsapp');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await sendText('919876543210', 'LOGIN 482913 signed in')).toBe(false);
    const line = log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(line).toBe('wa disabled ••••••3210 text');
    expect(line).not.toMatch(/9876543210|482913/);
    log.mockRestore(); vi.unstubAllEnvs();
  });
});

describe('Cloud API payloads', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; vi.unstubAllEnvs(); vi.resetModules(); });
  async function withGraph(status = 200) {
    vi.resetModules();
    vi.stubEnv('WA_TOKEN', 'test-token'); vi.stubEnv('WA_PHONE_ID', '123'); vi.stubEnv('WA_API_BASE', 'https://graph.test');
    const posts: { url: string; body: any }[] = [];
    globalThis.fetch = (async (url: string, init: any) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: status === 200, status, text: async () => '{"error":{"code":131047}}' }; }) as any;
    return { wa: await import('./whatsapp'), posts };
  }

  it('reply buttons: at most 3, titles cut to 20 characters, ids kept', async () => {
    const { wa, posts } = await withGraph();
    expect(await wa.sendButtons('919876543210', 'What would you like to do?', [{ id: 'menu:track', title: 'Track my trip' }, { id: 'a', title: 'A title that is far too long' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }])).toBe(true);
    expect(posts[0].url).toBe('https://graph.test/123/messages');
    const i = posts[0].body.interactive;
    expect(posts[0].body).toMatchObject({ messaging_product: 'whatsapp', to: '919876543210', type: 'interactive' });
    expect(i.type).toBe('button');
    expect(i.body.text).toBe('What would you like to do?');
    expect(i.action.buttons).toHaveLength(3);
    expect(i.action.buttons[0]).toEqual({ type: 'reply', reply: { id: 'menu:track', title: 'Track my trip' } });
    for (const b of i.action.buttons) expect(Array.from(b.reply.title).length).toBeLessThanOrEqual(20);
  });

  it('list: one section, at most 10 rows, titles 24 and descriptions 72 characters, button 20', async () => {
    const { wa, posts } = await withGraph();
    const rows = Array.from({ length: 12 }, (_, n) => ({ id: `trip:t${n}`, title: `New Delhi → Darbhanga Junction ${n}`, description: 'Fri 25 Dec, starts in 6 days. '.repeat(4) }));
    await wa.sendList('919876543210', 'Pick a trip to see its status.', 'Your trips and more words', rows, 'Your trips');
    const i = posts[0].body.interactive;
    expect(i.type).toBe('list');
    expect(i.action.button.length).toBeLessThanOrEqual(20);
    expect(i.action.sections).toHaveLength(1);
    expect(i.action.sections[0].title).toBe('Your trips');
    expect(i.action.sections[0].rows).toHaveLength(10);
    for (const r of i.action.sections[0].rows) {
      expect(Array.from(r.title).length).toBeLessThanOrEqual(24);
      expect(Array.from(r.description).length).toBeLessThanOrEqual(72);
      expect(r.id).toMatch(/^trip:t\d+$/);
    }
  });

  it('text keeps working, with old-style buttons too; a failed send returns false', async () => {
    const { wa, posts } = await withGraph();
    await wa.sendText('919876543210', 'hello https://x.test/t/abc');
    expect(posts[0].body.text).toEqual({ body: 'hello https://x.test/t/abc', preview_url: true });
    await wa.sendText('919876543210', 'pick', ['Status', 'My options']);
    expect(posts[1].body.interactive.action.buttons.map((b: any) => b.reply)).toEqual([{ id: 'b0', title: 'Status' }, { id: 'b1', title: 'My options' }]);
    const bad = await withGraph(400);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await bad.wa.sendText('919876543210', 'x')).toBe(false);
    expect(warn.mock.calls.map((c) => c.join(' ')).join('\n')).not.toContain('9876543210');
    warn.mockRestore();
  });

  it('templates: parameters without new lines; authentication templates get the copy-code button and their language', async () => {
    const { wa, posts } = await withGraph();
    await wa.sendTemplate('919876543210', 'trip_alert', ['🟠 At risk · LKO', 'Train 12554 is\n95 min late.\tDecide', '']);
    const t = posts[0].body.template;
    expect(t).toMatchObject({ name: 'trip_alert', language: { code: 'en' } });
    expect(t.components).toEqual([{ type: 'body', parameters: [{ type: 'text', text: '🟠 At risk · LKO' }, { type: 'text', text: 'Train 12554 is 95 min late. Decide' }, { type: 'text', text: '-' }] }]);
    await wa.sendTemplate('919876543210', 'login_code', ['482913'], { lang: 'en_US', copyCode: '482913' });
    expect(posts[1].body.template.language.code).toBe('en_US');
    expect(posts[1].body.template.components[1]).toEqual({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '482913' }] });
  });
});

describe('parseIncoming', () => {
  it('reads text, reply buttons, list rows and template buttons; skips statuses', async () => {
    const { parseIncoming } = await import('./whatsapp');
    const body = { entry: [{ changes: [{ value: {
      statuses: [{ id: 'wamid.s', status: 'delivered' }],
      messages: [
        { from: '919876543210', id: 'wamid.1', type: 'text', text: { body: 'hi' } },
        { from: '919876543210', id: 'wamid.2', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'menu:track', title: 'Track my trip' } } },
        { from: '919876543210', id: 'wamid.3', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'trip:abc', title: 'Delhi → Darbhanga', description: 'Fri 25 Dec' } } },
        { from: '919876543210', id: 'wamid.4', type: 'button', button: { payload: 'STOP', text: 'Stop alerts' } },
        { from: '919876543210', id: 'wamid.5', type: 'image', image: { id: 'm1' } },
        { id: 'wamid.6', type: 'text', text: { body: 'no sender' } },
      ],
    } }] }] };
    expect(parseIncoming(body)).toEqual([
      { from: '919876543210', id: 'wamid.1', text: 'hi' },
      { from: '919876543210', id: 'wamid.2', text: 'Track my trip', buttonId: 'menu:track' },
      { from: '919876543210', id: 'wamid.3', text: 'Delhi → Darbhanga', listId: 'trip:abc' },
      { from: '919876543210', id: 'wamid.4', text: 'Stop alerts', buttonId: 'STOP' },
      { from: '919876543210', id: 'wamid.5', text: '' },
    ]);
    expect(parseIncoming({})).toEqual([]);
    expect(parseIncoming(null)).toEqual([]);
  });
});
