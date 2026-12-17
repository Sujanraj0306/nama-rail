import { AlertState, step } from './alerts';
import { evaluateTrip, TripResult } from './risk';
import { Level, Observation, Options, Trip } from './types';

export interface MonitorState {
  conn: Record<string, AlertState>; // key: `${fromLegId}>${toLegId}`
}

export interface Alert {
  key: string;
  at: string;
  from: Level | null;
  to: Level;
  kind: 'worse' | 'better';
  reason: string;
  decideBy?: number;
  time: number;
}

export const emptyState = (): MonitorState => ({ conn: {} });

/** Evaluate a trip at `now` and decide which alerts to send. Pure: same inputs, same output. */
export function tick(trip: Trip, obs: Observation[], now: number, state: MonitorState, opt?: Options): { result: TripResult; state: MonitorState; alerts: Alert[] } {
  const result = evaluateTrip(trip, obs, now, opt);
  const next: MonitorState = { conn: { ...state.conn } };
  const alerts: Alert[] = [];
  for (const c of result.connections) {
    const key = `${trip.legs[c.index].id}>${trip.legs[c.index + 1].id}`;
    if (c.dependsOnPlanB) continue; // an earlier connection is already broken
    const d = step(next.conn[key] ?? { level: null }, c.alertLevel);
    next.conn[key] = d.state;
    if (d.alert) alerts.push({ key, at: c.at, ...d.alert, reason: c.reason, decideBy: c.decideBy, time: now });
  }
  return { result, state: next, alerts };
}
