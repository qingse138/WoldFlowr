import type { WordId } from '../types';

export function consolidationOperationId(sessionId: string, position: number, wordId: WordId) {
  return JSON.stringify(['consolidation-v1', sessionId, position, wordId]);
}
