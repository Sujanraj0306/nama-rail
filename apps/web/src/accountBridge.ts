/**
 * Bridge to the account unit (session.ts, built in parallel). These no-op defaults keep My trips working with
 * device trips only; the integrator re-exports the real isSignedIn / accountTrips from './session' here.
 */
export interface AccountTrip { token: string; title: string; firstDep: number; lastArr: number; legs: number }
export const isSignedIn = (): boolean => false;
export const accountTrips = async (): Promise<AccountTrip[]> => [];
