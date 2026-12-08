const isAscii = /^[\x00-\x7f]+$/;
const assigned = /\p{Assigned}/u;
let alternatives: Promise<Map<string, string[]>> | undefined;

function firstCodePoint(value: string): string {
  return String.fromCodePoint(value.codePointAt(0)!);
}

async function loadLeadingAlternatives(): Promise<Map<string, string[]>> {
  const byBase = new Map<string, string[]>();
  for (let point = 0; point <= 0x10ffff; point++) {
    if (point !== 0 && point % 65536 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const character = String.fromCodePoint(point);
    if (!assigned.test(character) || character.normalize('NFC') !== character) continue;
    const base = firstCodePoint(character.toLowerCase().normalize('NFD'));
    if (base !== character) {
      const others = byBase.get(base) ?? [];
      others.push(character);
      byBase.set(base, others);
    }
  }
  return byBase;
}

/** Limit non-ASCII key lookups to possible leading characters, then compare the full case-folded word. */
export async function prepareCaseKeySearch(keys: readonly string[]) {
  const ascii = keys.filter((key) => isAscii.test(key));
  const nonAscii = keys.filter((key) => !isAscii.test(key));
  const prefixes = new Set<string>();
  if (nonAscii.length) {
    // This cache depends only on the runtime's Unicode rules, never on stored words.
    const byBase = await (alternatives ??= loadLeadingAlternatives());
    for (const key of nonAscii) {
      const base = firstCodePoint(key.normalize('NFD'));
      prefixes.add(base);
      for (const other of byBase.get(base) ?? []) prefixes.add(other);
    }
  }
  return { ascii, prefixes: [...prefixes] };
}
