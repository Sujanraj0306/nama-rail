import { Level, rank } from './types';

/**
 * Alert state for one connection. Worse levels apply at once; better levels must hold
 * for `holdChecks` consecutive checks before the level moves down. One alert per change.
 */
export interface AlertState {
  level: Level | null;
  pending?: { level: Level; count: number };
}

export interface AlertDecision {
  state: AlertState;
  alert?: { from: Level | null; to: Level; kind: 'worse' | 'better' };
}

export function step(state: AlertState, computed: Level, holdChecks = 2): AlertDecision {
  const cur = state.level;
  if (cur === null) {
    // First reading: alert only if it is already a problem.
    return { state: { level: computed }, alert: rank(computed) >= rank('amber') ? { from: null, to: computed, kind: 'worse' } : undefined };
  }
  if (computed === cur) return { state: { level: cur } };
  if (rank(computed) > rank(cur)) return { state: { level: computed }, alert: { from: cur, to: computed, kind: 'worse' } };
  // better: need consecutive confirmations at the same or better level
  const p = state.pending && rank(computed) <= rank(cur) ? state.pending : undefined;
  const count = p ? p.count + 1 : 1;
  const target = p && rank(p.level) < rank(computed) ? computed : computed; // move to the latest better level
  if (count >= holdChecks) return { state: { level: target }, alert: { from: cur, to: target, kind: 'better' } };
  return { state: { level: cur, pending: { level: target, count } } };
}
