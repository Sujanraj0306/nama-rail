/**
 * My trips ↔ the account (session.ts). Signing in is optional: signed out, My trips shows the trips saved on this phone only.
 * accountTrips waits for the stored session to load (IndexedDB), so a reload of /trips still lists the account's trips.
 */
import { session, type AccountTrip, type createSession } from './session';

export type { AccountTrip };
type S = Pick<ReturnType<typeof createSession>, 'ready' | 'isSignedIn' | 'accountTrips' | 'subscribe'> & Partial<Pick<ReturnType<typeof createSession>, 'removeTrip'>>;

export function makeBridge(s: S) {
  return {
    isSignedIn: (): boolean => s.isSignedIn(),
    /** The account's trips (GET /me/trips), or [] when signed out or offline. */
    async accountTrips(): Promise<AccountTrip[]> {
      await s.ready;
      if (!s.isSignedIn()) return [];
      return s.accountTrips().catch(() => []);
    },
    /** Takes a trip out of the account (signed in only); signed out, nothing to do. */
    async removeAccountTrip(token: string): Promise<void> {
      await s.ready;
      if (s.isSignedIn() && s.removeTrip) await s.removeTrip(token);
    },
    /** Calls `f` when the phone signs in or out (not on a silent token refresh). Returns the unsubscribe. */
    onAccountChange(f: () => void): () => void {
      let was = s.isSignedIn();
      return s.subscribe(() => { const now = s.isSignedIn(); if (now !== was) { was = now; f(); } });
    },
  };
}

export const { isSignedIn, accountTrips, onAccountChange, removeAccountTrip } = makeBridge(session);

/**
 * Trips to offer to move into the account after sign-in: this phone's own trips (not the demo, not copied in from an
 * account) that the account does not have yet. Nothing moves without the user's Move (MoveTrips.tsx).
 */
export function tripsToMove(local: { token: string; demo?: boolean; fromAccount?: boolean }[], inAccount: Iterable<string>): string[] {
  const have = new Set(inAccount);
  return local.filter((x) => !x.fromAccount && !x.demo && !have.has(x.token)).map((x) => x.token);
}
