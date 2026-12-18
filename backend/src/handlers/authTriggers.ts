import { createHash } from 'node:crypto';
import type { CreateAuthChallengeTriggerEvent, DefineAuthChallengeTriggerEvent, VerifyAuthChallengeResponseTriggerEvent } from 'aws-lambda';
import { del, get } from '../db';

/**
 * Cognito custom auth for phone sign-in. The backend proves the phone first (WhatsApp message or code), then signs the user in
 * through Cognito with a one-time nonce it wrote to the table. This function only checks that nonce: it never sees codes.
 * It must not reference the user pool (the pool references it), so it gets no pool id.
 */
export const nonceKey = (nonce: string) => `AUTHNONCE#${createHash('sha256').update(nonce).digest('hex')}`;

type Event = DefineAuthChallengeTriggerEvent | CreateAuthChallengeTriggerEvent | VerifyAuthChallengeResponseTriggerEvent;

export async function handler(event: Event): Promise<Event> {
  switch (event.triggerSource) {
    case 'DefineAuthChallenge_Authentication': {
      const s = event.request.session ?? [];
      const last = s[s.length - 1];
      event.response.issueTokens = false;
      event.response.failAuthentication = false;
      if (event.request.userNotFound || s.length > 1) event.response.failAuthentication = true; // one try only
      else if (last?.challengeName === 'CUSTOM_CHALLENGE' && last.challengeResult === true) event.response.issueTokens = true;
      else if (last) event.response.failAuthentication = true;
      else event.response.challengeName = 'CUSTOM_CHALLENGE';
      return event;
    }
    case 'CreateAuthChallenge_Authentication':
      event.response.publicChallengeParameters = { kind: 'nonce' };
      event.response.privateChallengeParameters = { kind: 'nonce' };
      event.response.challengeMetadata = 'NONCE';
      return event;
    case 'VerifyAuthChallengeResponse_Authentication': {
      const answer = String(event.request.challengeAnswer ?? '');
      let ok = false;
      if (answer.length >= 16) {
        const key = nonceKey(answer);
        const n = await get<{ phone: string; exp: number }>(key, 'META');
        if (n) await del(key, 'META'); // one use, whatever the result
        ok = !!n && n.exp > Date.now() && n.phone === event.userName;
      }
      event.response.answerCorrect = ok;
      return event;
    }
  }
  return event;
}
