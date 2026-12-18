import { describe, expect, it, vi } from 'vitest';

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
