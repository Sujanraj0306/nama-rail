import { createHash } from 'node:crypto';
import type { CreateAuthChallengeTriggerEvent, DefineAuthChallengeTriggerEvent, VerifyAuthChallengeResponseTriggerEvent } from 'aws-lambda';
import { DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, del, get } from '../db';

/**
 * Cognito custom auth for phone sign-in. The backend proves the phone first (WhatsApp message or code), then signs the user in
 * through Cognito with a one-time nonce it wrote to the table. This function only checks that nonce: it never sees codes.
 * It must not reference the user pool (the pool references it), so it gets no pool id.
 */
export const nonceKey = (nonce: string) => `AUTHNONCE#${createHash('sha256').update(nonce).digest('hex')}`;

type Event = DefineAuthChallengeTriggerEvent | CreateAuthChallengeTriggerEvent | VerifyAuthChallengeResponseTriggerEvent;
type Nonce = { phone: string; exp: number };

/** Read and delete in one step: a nonce works once. DynamoDB returns the deleted item from the leader, so a nonce written
 *  a few milliseconds earlier is always seen (a plain read could miss it). */
async function takeNonce(pk: string): Promise<Nonce | undefined> {
  if (process.env.LOCAL_DB) { const n = await get<Nonce>(pk, 'META'); if (n) await del(pk, 'META'); return n; }
  const r = await ddb.send(new DeleteCommand({ TableName: process.env.TABLE ?? 'nama-rail', Key: { pk, sk: 'META' }, ReturnValues: 'ALL_OLD' }));
  return r.Attributes as Nonce | undefined;
}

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
        const n = await takeNonce(nonceKey(answer));
        ok = !!n && n.exp > Date.now() && n.phone === event.userName;
      }
      event.response.answerCorrect = ok;
      return event;
    }
  }
  return event;
}
