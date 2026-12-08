export const defaultRetention = 0.9;
export const defaultRecallTargets = Object.freeze({ newWordTarget: 20, reviewTarget: 100 });
export const consolidationGap = 3;

export function validRetention(value: unknown): value is number {
  return typeof value === 'number' && value >= 0.8 && value <= 0.95;
}
