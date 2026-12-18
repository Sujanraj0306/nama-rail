/**
 * My trips ↔ the account (session.ts). Signing in is optional: signed out, My trips shows the trips saved on this phone only.
 * accountTrips waits for the stored session to load (IndexedDB), so a reload of /trips still lists the account's trips.
 */
import { session, type AccountTrip, type createSession } from './session';

export type { AccountTrip };
type S = Pick<ReturnType<typeof createSession>, 'ready' | 'isSignedIn' | 'accountTrips' | 'subscribe'>;

export function makeBridge(s: S) {
  return {
    isSignedIn: (): boolean => s.isSignedIn(),
    /** The account's trips (GET /me/trips), or [] when signed out or offline. */
    async accountTrips(): Promise<AccountTrip[]> {
      await s.ready;
      if (!s.isSignedIn()) return [];
      return s.accountTrips().catch(() => []);
    },
    /** Calls `f` when the phone signs in or out (not on a silent token refresh). Returns the unsubscribe. */
    onAccountChange(f: () => void): () => void {
      let was = s.isSignedIn();
      return s.subscribe(() => { const now = s.isSignedIn(); if (now !== was) { was = now; f(); } });
    },
  };
}

export const { isSignedIn, accountTrips, onAccountChange } = makeBridge(session);
