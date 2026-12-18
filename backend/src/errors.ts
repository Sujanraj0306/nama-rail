/** An error the user can fix; the API returns its message with this status. */
export class UserError extends Error { constructor(msg: string, public status = 400) { super(msg); } }
