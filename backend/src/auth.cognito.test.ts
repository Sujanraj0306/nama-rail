import { beforeEach, describe, expect, it, vi } from 'vitest';

// Production path with a simulated Cognito: it calls the real trigger handler the way Cognito does,
// so this checks the nonce hand-off between the API and handlers/authTriggers.ts.
process.env.LOCAL_DB = '1'; // in-memory table only; Cognito mode comes from COGNITO_POOL_ID
process.env.COGNITO_POOL_ID = 'ap-south-1_test';
process.env.COGNITO_CLIENT_ID = 'client123';
const store = new Map<string, any>();
vi.mock('./db', () => ({
  ACTIVE: 'ACTIVE', ttl: () => 0,
  put: async (i: any) => { store.set(i.pk + '|' + i.sk, structuredClone(i)); },
  get: async (pk: string, sk: string) => structuredClone(store.get(pk + '|' + sk)),
  del: async (pk: string, sk: string) => { store.delete(pk + '|' + sk); },
  query: async (pk: string, prefix?: string) => [...store.values()].filter((i) => i.pk === pk && (!prefix || i.sk.startsWith(prefix))).map((i) => structuredClone(i)),
}));
vi.mock('./whatsapp', async (orig) => ({ ...(await orig<any>()), sendText: async () => true, sendTemplate: async () => true }));

const fake = vi.hoisted(() => ({ users: new Map<string, string>(), calls: [] as string[], revoked: new Set<string>(), trigger: null as null | ((e: any) => Promise<any>), stealNonce: false }));
vi.mock('@aws-sdk/client-cognito-identity-provider', () => {
  const err = (name: string) => Object.assign(new Error(name), { name });
  const cmd = (name: string) => class { name = name; constructor(public input: any) {} };
  const ev = (triggerSource: string, userName: string, request: any) => ({ triggerSource, userName, request: { userAttributes: {}, ...request }, response: {} });
  async function send(c: { name: string; input: any }) {
    fake.calls.push(c.name);
    const i = c.input, t = fake.trigger!;
    switch (c.name) {
      case 'AdminGetUser': if (!fake.users.has(i.Username)) throw err('UserNotFoundException'); return { UserStatus: fake.users.get(i.Username) };
      case 'AdminCreateUser': if (i.MessageAction !== 'SUPPRESS') throw new Error('would send a Cognito message'); fake.users.set(i.Username, 'FORCE_CHANGE_PASSWORD'); return { User: { UserStatus: 'FORCE_CHANGE_PASSWORD' } };
      case 'AdminSetUserPassword': if (!i.Permanent || i.Password.length < 30) throw err('InvalidPasswordException'); fake.users.set(i.Username, 'CONFIRMED'); return {};
      case 'AdminInitiateAuth': {
        if (i.AuthFlow !== 'CUSTOM_AUTH') throw err('InvalidParameterException');
        const d = await t(ev('DefineAuthChallenge_Authentication', i.AuthParameters.USERNAME, { session: [], userNotFound: !fake.users.has(i.AuthParameters.USERNAME) }));
        if (d.response.failAuthentication) throw err('NotAuthorizedException');
        await t(ev('CreateAuthChallenge_Authentication', i.AuthParameters.USERNAME, { challengeName: 'CUSTOM_CHALLENGE', session: [] }));
        return { ChallengeName: d.response.challengeName, Session: 'sess-' + i.AuthParameters.USERNAME };
      }
      case 'AdminRespondToAuthChallenge': {
        const user = i.ChallengeResponses.USERNAME;
        if (fake.stealNonce) await t(ev('VerifyAuthChallengeResponse_Authentication', user, { challengeAnswer: i.ChallengeResponses.ANSWER, privateChallengeParameters: {} })); // replayed first
        const v = await t(ev('VerifyAuthChallengeResponse_Authentication', user, { challengeAnswer: i.ChallengeResponses.ANSWER, privateChallengeParameters: {} }));
        const d = await t(ev('DefineAuthChallenge_Authentication', user, { session: [{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: v.response.answerCorrect }] }));
        if (!d.response.issueTokens) throw err('NotAuthorizedException');
        if (fake.users.get(user) === 'FORCE_CHANGE_PASSWORD') return { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 'x' }; // what real Cognito does
        return { AuthenticationResult: { IdToken: `id.${user}`, AccessToken: `acc.${user}`, RefreshToken: `rt.${user}`, ExpiresIn: 3600 } };
      }
      case 'InitiateAuth': if (fake.revoked.has(i.AuthParameters.REFRESH_TOKEN)) throw err('NotAuthorizedException'); return { AuthenticationResult: { IdToken: 'id2', AccessToken: 'acc2', ExpiresIn: 3600 } };
      case 'RevokeToken': fake.revoked.add(i.Token); return {};
      case 'AdminUserGlobalSignOut': return {};
      case 'AdminDeleteUser': fake.users.delete(i.Username); return {};
    }
    throw new Error('unexpected ' + c.name);
  }
  return {
    CognitoIdentityProviderClient: class { send = send; },
    AdminGetUserCommand: cmd('AdminGetUser'), AdminCreateUserCommand: cmd('AdminCreateUser'), AdminInitiateAuthCommand: cmd('AdminInitiateAuth'),
    AdminRespondToAuthChallengeCommand: cmd('AdminRespondToAuthChallenge'), AdminSetUserPasswordCommand: cmd('AdminSetUserPassword'), InitiateAuthCommand: cmd('InitiateAuth'), RevokeTokenCommand: cmd('RevokeToken'),
    AdminUserGlobalSignOutCommand: cmd('AdminUserGlobalSignOut'), AdminDeleteUserCommand: cmd('AdminDeleteUser'),
  };
});

const { handler: trigger, nonceKey } = await import('./handlers/authTriggers');
fake.trigger = trigger as any;
const { startLogin, handleLoginMessage, verifyLogin, refreshSession, signOut } = await import('./auth');
const { deleteUser } = await import('./accounts');

async function login(phone10: string) {
  const s = await startLogin({ phone: phone10 });
  expect(await handleLoginMessage('91' + phone10, s.waText)).toBe(true);
  return verifyLogin({ loginId: s.loginId });
}

describe('auth with Cognito (simulated)', () => {
  beforeEach(() => { store.clear(); fake.users.clear(); fake.calls.length = 0; fake.revoked.clear(); fake.stealNonce = false; });

  it('creates the user once, signs in with a one-time nonce, and leaves no nonce behind', async () => {
    const r = await login('9876543210');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ idToken: 'id.+919876543210', accessToken: 'acc.+919876543210', refreshToken: 'rt.+919876543210', expiresIn: 3600, phoneMasked: '••••••3210' });
    expect(fake.calls).toEqual(['AdminGetUser', 'AdminCreateUser', 'AdminSetUserPassword', 'AdminInitiateAuth', 'AdminRespondToAuthChallenge']);
    expect(fake.users.get('+919876543210')).toBe('CONFIRMED');
    expect([...store.keys()].filter((k) => k.startsWith('AUTHNONCE#'))).toEqual([]);
    fake.calls.length = 0;
    expect((await login('9876543210')).status).toBe(200);
    expect(fake.calls).toEqual(['AdminGetUser', 'AdminInitiateAuth', 'AdminRespondToAuthChallenge']); // existing user: no create, no password
  });

  it('a used nonce is refused (replay), so Cognito issues no tokens', async () => {
    fake.stealNonce = true;
    await expect(login('9876543210')).rejects.toThrow(/NotAuthorized/);
  });

  it('trigger: nonce works once, only for its own user, only before it expires', async () => {
    const verify = (userName: string, answer: string) => trigger({ triggerSource: 'VerifyAuthChallengeResponse_Authentication', userName, request: { userAttributes: {}, challengeAnswer: answer, privateChallengeParameters: {} }, response: {} } as any) as Promise<any>;
    const nonce = 'n'.repeat(43);
    store.set(nonceKey(nonce) + '|META', { pk: nonceKey(nonce), sk: 'META', phone: '+919876543210', exp: Date.now() + 60_000 });
    expect((await verify('+919123456789', nonce)).response.answerCorrect).toBe(false); // other user: refused and burnt
    expect((await verify('+919876543210', nonce)).response.answerCorrect).toBe(false);
    store.set(nonceKey(nonce) + '|META', { pk: nonceKey(nonce), sk: 'META', phone: '+919876543210', exp: Date.now() + 60_000 });
    expect((await verify('+919876543210', nonce)).response.answerCorrect).toBe(true);
    expect((await verify('+919876543210', nonce)).response.answerCorrect).toBe(false); // second use
    store.set(nonceKey(nonce) + '|META', { pk: nonceKey(nonce), sk: 'META', phone: '+919876543210', exp: Date.now() - 1 });
    expect((await verify('+919876543210', nonce)).response.answerCorrect).toBe(false); // expired
    expect((await verify('+919876543210', 'short')).response.answerCorrect).toBe(false);
    const define = (session: any[], userNotFound = false) => trigger({ triggerSource: 'DefineAuthChallenge_Authentication', userName: 'x', request: { userAttributes: {}, session, userNotFound }, response: {} } as any) as Promise<any>;
    expect((await define([])).response).toMatchObject({ challengeName: 'CUSTOM_CHALLENGE', issueTokens: false, failAuthentication: false });
    expect((await define([{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: true }])).response).toMatchObject({ issueTokens: true, failAuthentication: false });
    expect((await define([{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: false }])).response).toMatchObject({ issueTokens: false, failAuthentication: true });
    expect((await define([], true)).response.failAuthentication).toBe(true);
  });

  it('refresh, signout (RevokeToken) and delete go to Cognito', async () => {
    const r: any = (await login('9876543210')).body;
    expect(await refreshSession({ refreshToken: r.refreshToken })).toEqual({ idToken: 'id2', accessToken: 'acc2', expiresIn: 3600 });
    await signOut({ refreshToken: r.refreshToken }, { headers: {} });
    await expect(refreshSession({ refreshToken: r.refreshToken })).rejects.toMatchObject({ status: 401 });
    await deleteUser('+919876543210');
    expect(fake.calls.slice(-2)).toEqual(['AdminUserGlobalSignOut', 'AdminDeleteUser']);
    expect(fake.users.has('+919876543210')).toBe(false);
  });
});
