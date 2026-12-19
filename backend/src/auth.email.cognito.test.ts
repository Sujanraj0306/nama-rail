import { beforeEach, describe, expect, it, vi } from 'vitest';

// Email sign-in in production with a simulated Cognito: the user gets the email as a verified attribute, ForgotPassword
// mails Cognito's own code (the default sender can send only that kind), ConfirmForgotPassword checks it, then custom
// auth with the nonce issues the tokens (the real trigger handler runs, as with WhatsApp).
process.env.LOCAL_DB = '1'; // in-memory table only; Cognito mode comes from COGNITO_POOL_ID
process.env.COGNITO_POOL_ID = 'ap-southeast-2_test';
process.env.COGNITO_CLIENT_ID = 'client123';
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
vi.mock('./whatsapp', async (orig) => ({ ...(await orig<any>()), sendText: async () => true, sendTemplate: async () => true }));

type U = { status: string; attrs: Record<string, string>; code?: string };
const fake = vi.hoisted(() => ({ users: new Map<string, U>(), calls: [] as { name: string; input: any }[], trigger: null as null | ((e: any) => Promise<any>), forgotError: '', confirmError: '' }));
vi.mock('@aws-sdk/client-cognito-identity-provider', () => {
  const err = (name: string) => Object.assign(new Error(name), { name });
  const cmd = (name: string) => class { name = name; constructor(public input: any) {} };
  const ev = (triggerSource: string, userName: string, request: any) => ({ triggerSource, userName, request: { userAttributes: {}, ...request }, response: {} });
  async function send(c: { name: string; input: any }) {
    fake.calls.push(c);
    const i = c.input, t = fake.trigger!;
    const u = fake.users.get(i.Username ?? i.AuthParameters?.USERNAME ?? i.ChallengeResponses?.USERNAME);
    switch (c.name) {
      case 'AdminGetUser': if (!u) throw err('UserNotFoundException'); return { UserStatus: u.status };
      case 'AdminCreateUser': {
        if (i.MessageAction !== 'SUPPRESS') throw new Error('would send a Cognito invitation');
        fake.users.set(i.Username, { status: 'FORCE_CHANGE_PASSWORD', attrs: Object.fromEntries(i.UserAttributes.map((a: any) => [a.Name, a.Value])) });
        return { User: { UserStatus: 'FORCE_CHANGE_PASSWORD' } };
      }
      case 'AdminSetUserPassword': if (!i.Permanent) throw err('InvalidPasswordException'); u!.status = 'CONFIRMED'; return {};
      case 'AdminUpdateUserAttributes': for (const a of i.UserAttributes) u!.attrs[a.Name] = a.Value; return {};
      case 'ForgotPassword': {
        if (fake.forgotError) throw err(fake.forgotError);
        if (!u) return {}; // PreventUserExistenceErrors
        if (u.status !== 'CONFIRMED') throw err('NotAuthorizedException'); // "cannot be reset in the current state"
        if (u.attrs.email_verified !== 'true') throw err('InvalidParameterException');
        u.code = String(Math.floor(100000 + Math.random() * 899999));
        return { CodeDeliveryDetails: { Destination: 'a***@g***', DeliveryMedium: 'EMAIL' } };
      }
      case 'ConfirmForgotPassword': {
        if (fake.confirmError) throw err(fake.confirmError);
        if (!u?.code || u.code !== i.ConfirmationCode) throw err('CodeMismatchException');
        if (String(i.Password).length < 30) throw err('InvalidPasswordException');
        u.code = undefined; return {};
      }
      case 'AdminInitiateAuth': {
        const d = await t(ev('DefineAuthChallenge_Authentication', i.AuthParameters.USERNAME, { session: [], userNotFound: !u }));
        if (d.response.failAuthentication) throw err('NotAuthorizedException');
        return { ChallengeName: d.response.challengeName, Session: 'sess' };
      }
      case 'AdminRespondToAuthChallenge': {
        const user = i.ChallengeResponses.USERNAME;
        const v = await t(ev('VerifyAuthChallengeResponse_Authentication', user, { challengeAnswer: i.ChallengeResponses.ANSWER, privateChallengeParameters: {} }));
        const d = await t(ev('DefineAuthChallenge_Authentication', user, { session: [{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: v.response.answerCorrect }] }));
        if (!d.response.issueTokens) throw err('NotAuthorizedException');
        return { AuthenticationResult: { IdToken: `id.${user}`, AccessToken: `acc.${user}`, RefreshToken: `rt.${user}`, ExpiresIn: 3600 } };
      }
    }
    throw new Error('unexpected ' + c.name);
  }
  return {
    CognitoIdentityProviderClient: class { send = send; },
    AdminGetUserCommand: cmd('AdminGetUser'), AdminCreateUserCommand: cmd('AdminCreateUser'), AdminInitiateAuthCommand: cmd('AdminInitiateAuth'),
    AdminRespondToAuthChallengeCommand: cmd('AdminRespondToAuthChallenge'), AdminSetUserPasswordCommand: cmd('AdminSetUserPassword'),
    AdminUpdateUserAttributesCommand: cmd('AdminUpdateUserAttributes'), ForgotPasswordCommand: cmd('ForgotPassword'), ConfirmForgotPasswordCommand: cmd('ConfirmForgotPassword'),
    InitiateAuthCommand: cmd('InitiateAuth'), RevokeTokenCommand: cmd('RevokeToken'), AdminUserGlobalSignOutCommand: cmd('AdminUserGlobalSignOut'), AdminDeleteUserCommand: cmd('AdminDeleteUser'),
  };
});

const { handler: trigger } = await import('./handlers/authTriggers');
fake.trigger = trigger as any;
const { startEmailLogin, verifyLogin } = await import('./auth');
const { devLast } = await import('./devmail');
const PHONE = '+919876543210';

describe('email sign-in with Cognito (simulated)', () => {
  beforeEach(() => { store.clear(); fake.users.clear(); fake.calls.length = 0; fake.forgotError = ''; fake.confirmError = ''; });

  it('new number: user made without any Cognito message, confirmed, email set verified, code mailed by ForgotPassword; tokens after the code', async () => {
    const s = await startEmailLogin({ phone: '9876543210', email: 'Asha@Gmail.com' });
    expect(s).toMatchObject({ via: 'email', emailMasked: 'a***@gmail.com', codeSent: true });
    expect(fake.calls.map((c) => c.name)).toEqual(['AdminGetUser', 'AdminCreateUser', 'AdminSetUserPassword', 'ForgotPassword']);
    const u = fake.users.get(PHONE)!;
    expect(u.attrs).toMatchObject({ phone_number: PHONE, email: 'asha@gmail.com', email_verified: 'true' });
    expect(u.attrs.phone_number_verified).toBeUndefined(); // the email proves the email, not the number
    expect(devLast('asha@gmail.com')).toBeUndefined(); // nothing in the local mailbox in Cognito mode
    const v = await verifyLogin({ loginId: s.loginId, code: u.code });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ idToken: `id.${PHONE}`, refreshToken: `rt.${PHONE}`, phoneMasked: '••••••3210' });
    expect(fake.calls.map((c) => c.name)).toContain('ConfirmForgotPassword');
  });

  it('a number made by WhatsApp gets the email as an attribute update', async () => {
    fake.users.set(PHONE, { status: 'CONFIRMED', attrs: { phone_number: PHONE, phone_number_verified: 'true' } });
    await startEmailLogin({ phone: PHONE, email: 'a@b.in' });
    expect(fake.calls.map((c) => c.name)).toEqual(['AdminGetUser', 'AdminUpdateUserAttributes', 'ForgotPassword']);
    expect(fake.users.get(PHONE)!.attrs).toMatchObject({ email: 'a@b.in', email_verified: 'true', phone_number_verified: 'true' });
  });

  it('wrong code counts against the login; Cognito saying expired or too many ends it', async () => {
    const s = await startEmailLogin({ phone: PHONE, email: 'a@b.in' });
    const code = fake.users.get(PHONE)!.code!;
    await expect(verifyLogin({ loginId: s.loginId, code: code === '123456' ? '654321' : '123456' })).rejects.toMatchObject({ status: 400, message: 'Wrong code. 3 tries left.' });
    fake.confirmError = 'ExpiredCodeException';
    await expect(verifyLogin({ loginId: s.loginId, code })).rejects.toMatchObject({ status: 410 });
    fake.confirmError = '';
    const s2 = await startEmailLogin({ phone: PHONE, email: 'a@b.in' });
    fake.confirmError = 'LimitExceededException';
    await expect(verifyLogin({ loginId: s2.loginId, code: '111111' })).rejects.toMatchObject({ status: 429 });
  });

  it('Cognito refusing to send (the ~50 a day of its own email, or delivery) is a clear error', async () => {
    fake.forgotError = 'LimitExceededException';
    await expect(startEmailLogin({ phone: PHONE, email: 'a@b.in' })).rejects.toMatchObject({ status: 429, code: 'email-limit' });
    fake.forgotError = 'CodeDeliveryFailureException';
    await expect(startEmailLogin({ phone: '9123456789', email: 'a@b.in' })).rejects.toMatchObject({ status: 502, code: 'email-delivery' });
  });
});
