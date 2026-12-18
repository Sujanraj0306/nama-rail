/**
 * An error the user can fix; the API returns its message with this status. `code` (and `params`) name the error for the
 * app, so it can show it in the user's language (apps/web/src/i18n.ts errText); the message stays the English text.
 */
export class UserError extends Error {
  constructor(msg: string, public status = 400, public code?: string, public params?: Record<string, string>) { super(msg); }
}
