/** Levenshtein distance over Unicode code points. A result of 3 means more than two edits. */
export function wordDistanceWithinTwo(left: readonly string[], right: readonly string[]): number {
  const maximum = 2;
  const outside = maximum + 1;
  if (Math.abs(left.length - right.length) > maximum) return outside;

  let previous = Array.from({ length: right.length + 1 }, (_, i) => Math.min(i, outside));
  let current = new Array<number>(right.length + 1);
  for (let i = 1; i <= left.length; i++) {
    const start = Math.max(1, i - maximum);
    const end = Math.min(right.length, i + maximum);
    current[start - 1] = start === 1 ? i : outside;
    current[end + 1] = outside;
    let rowMinimum = current[start - 1];
    for (let j = start; j <= end; j++) {
      const distance = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + Number(left[i - 1] !== right[j - 1]),
      );
      current[j] = distance;
      rowMinimum = Math.min(rowMinimum, distance);
    }
    if (rowMinimum > maximum) return outside;
    [previous, current] = [current, previous];
  }
  return Math.min(previous[right.length], outside);
}
