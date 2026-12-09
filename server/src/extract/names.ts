/**
 * Normalizes a name for alias matching: accents, case, apostrophes,
 * punctuation and a leading article don't matter.
 * "The Grovekeeper" -> "grovekeeper", "Alroyzo’s Academy" -> "alroyzos academy".
 */
export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^(the|a|an) /, "")
    .trim();
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * Two normalized names a letter or two apart: "jarril" vs "jarrill". The
 * difference has to sit inside one word long enough for a typo to be likely,
 * so "fire giants" vs "ice giants" (different short words) doesn't count.
 */
export function isNearSpelling(a: string, b: string): boolean {
  if (!a || !b || a === b) return false;
  const wordsA = a.split(" ");
  const wordsB = b.split(" ");
  if (wordsA.length !== wordsB.length) return false;
  const differing = wordsA.flatMap((word, i) => (word === wordsB[i] ? [] : [[word, wordsB[i]!] as const]));
  if (differing.length !== 1) return false;
  const [x, y] = differing[0]!;
  const shorter = Math.min(x.length, y.length);
  const limit = shorter >= 8 ? 2 : shorter >= 5 ? 1 : 0;
  return limit > 0 && editDistance(x, y) <= limit;
}

/** Every word of the shorter name appears in the longer one: "khorda" vs "khorda bloodfist". */
export function sharesAllWords(a: string, b: string): boolean {
  if (!a || !b || a === b) return false;
  const tokensA = a.split(" ").filter((t) => t.length >= 3);
  const tokensB = b.split(" ").filter((t) => t.length >= 3);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];
  return shorter.every((t) => longer.includes(t));
}

/**
 * True when two different normalized names in the same category probably mean
 * the same thing, so a new entity should be flagged as a possible duplicate
 * (never merged automatically).
 *
 * For characters and creatures a partial name is a strong signal ("Khorda" vs
 * "Khorda Bloodfist"). For places, items and battlemaps it isn't: names nest
 * ("The Library at Alroyzo's Academy" vs "Alroyzo's Academy"), so only
 * near-identical spellings count there.
 */
export function looksLikeSameName(a: string, b: string, category: string): boolean {
  const individuals = category === "portrait" || category === "creature";
  return isNearSpelling(a, b) || (individuals && sharesAllWords(a, b));
}

/**
 * Whether `candidate` is a fuller form of `current` that's safe to rename to:
 * it starts with the current name and only adds proper-name words.
 * "Curtis" -> "Curtis Aberdee" and "Uramaz" -> "Uramaz the Terrible" qualify;
 * "The Warden" -> "the spirit of the Warden" and
 * "The Fellgate Key" -> "the key to Fellgate prison" don't.
 */
export function isFullerName(current: string, candidate: string): boolean {
  const strip = (s: string) => s.normalize("NFC").replace(/[’`]/g, "'").trim().replace(/^(the|a|an)\s+/i, "");
  const cur = strip(current);
  const full = strip(candidate);
  if (full.length <= cur.length || !full.toLowerCase().startsWith(`${cur.toLowerCase()} `)) return false;
  const rest = full.slice(cur.length).trim();
  // The added words must include a capitalized one, led by either a
  // capitalized word or a small connector ("the Terrible", "of Zenis-Takam").
  return /^\p{Lu}/u.test(rest) || (/^(the|of|de|du|von|van|al|el)\s+\p{Lu}/iu.test(rest));
}

/** Entity names always start with a capital: "the outcast angel" -> "The outcast angel". */
export function capitalizeFirst(name: string): string {
  const trimmed = name.trim();
  return trimmed.charAt(0).toLocaleUpperCase() + trimmed.slice(1);
}
