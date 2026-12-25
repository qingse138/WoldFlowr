import type { ConsolidationSession } from '../types/consolidation';
import type { SpellingSession } from '../types/spelling';

export type ConsolidationSessionStatus = 'active' | 'completed' | 'abandoned';

export function isSpellingSessionActive(
  session: SpellingSession,
): session is Extract<SpellingSession, { status: 'active' }> {
  return session.status === 'active';
}

export function isSpellingSessionCompleted(
  session: SpellingSession,
): session is Extract<SpellingSession, { status: 'completed' }> {
  return session.status === 'completed';
}

export function isSpellingSessionAbandoned(
  session: SpellingSession,
): session is Extract<SpellingSession, { status: 'abandoned' }> {
  return session.status === 'abandoned';
}

export function isConsolidationSessionAbandoned(session: ConsolidationSession): boolean {
  return session.abandonedAt !== undefined;
}

export function isConsolidationSessionCompleted(session: ConsolidationSession): boolean {
  return session.completedAt !== null && session.abandonedAt === undefined;
}

export function isConsolidationSessionActive(session: ConsolidationSession): boolean {
  return session.completedAt === null && session.abandonedAt === undefined;
}

export function getConsolidationSessionStatus(
  session: ConsolidationSession,
): ConsolidationSessionStatus {
  if (isConsolidationSessionAbandoned(session)) return 'abandoned';
  if (isConsolidationSessionCompleted(session)) return 'completed';
  return 'active';
}
