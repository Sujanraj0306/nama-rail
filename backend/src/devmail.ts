/**
 * Local mode only (LOCAL_DB, no Cognito, not in Lambda): sign-in emails are not sent but kept here, newest per address,
 * so the e2e test can read the code with GET /api/dev/last-email?to=<address>. Never written to a log or the table.
 */
export interface DevMail { to: string; subject: string; text: string; at: number }
const box = new Map<string, DevMail>();

export const devMailOn = () => !!process.env.LOCAL_DB && !process.env.COGNITO_POOL_ID && !process.env.AWS_LAMBDA_FUNCTION_NAME;

/** The same words as the Cognito message (template.yaml VerificationMessageTemplate). */
export const signInMail = (code: string) => ({
  subject: 'Your Nama Rail sign-in code',
  text: `Your Nama Rail sign-in code is ${code}. If you did not ask for it, ignore this email.`,
});

export function devSend(to: string, code: string) {
  if (!devMailOn()) throw new Error('devmail: not in local mode');
  box.set(to, { to, ...signInMail(code), at: Date.now() });
}
export const devLast = (to: string): DevMail | undefined => (devMailOn() ? box.get(to.trim().toLowerCase()) : undefined);
