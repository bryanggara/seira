const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;

function digitIndex(char: string | undefined): number {
  const index = char === undefined ? 0 : DIGITS.indexOf(char);
  if (index < 0) throw new Error(`Invalid order key digit: ${char}`);
  return index;
}

function validKey(key: string): boolean {
  return key.length > 0 && !key.endsWith("0") && [...key].every((char) => DIGITS.includes(char));
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let common = 0;
    while ((a[common] ?? "0") === b[common]) common += 1;
    if (common > 0) return b.slice(0, common) + midpoint(a.slice(common), b.slice(common));
  }
  const low = digitIndex(a[0]);
  const high = b === null ? BASE : digitIndex(b[0]);
  if (high - low > 1) return DIGITS[Math.round((low + high) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[low]! + midpoint(a.slice(1), null);
}

/** A key that sorts strictly between `a` and `b` by plain string compare. `null` means no bound on that side. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && !validKey(a)) throw new Error("Invalid order key");
  if (b !== null && !validKey(b)) throw new Error("Invalid order key");
  if (a !== null && b !== null && a >= b) throw new Error("Order keys must rise: a < b");
  return midpoint(a ?? "", b);
}

/** `n` keys that sort in order, all strictly between `a` and `b`. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [keyBetween(a, b)];
  if (a === null && b === null) return evenKeys(n);
  if (b === null) {
    const keys: string[] = [];
    let last = a;
    for (let i = 0; i < n; i += 1) {
      last = keyBetween(last, null);
      keys.push(last);
    }
    return keys;
  }
  if (a === null) {
    const keys: string[] = [];
    let last: string = b;
    for (let i = 0; i < n; i += 1) {
      last = keyBetween(null, last);
      keys.push(last);
    }
    return keys.reverse();
  }
  const half = Math.floor(n / 2);
  const middle = keyBetween(a, b);
  return [...keysBetween(a, middle, half), middle, ...keysBetween(middle, b, n - half - 1)];
}

function evenKeys(n: number): string[] {
  let length = 1;
  while (BASE ** length < 4 * (n + 1)) length += 1;
  const step = Math.floor(BASE ** length / (n + 1));
  return Array.from({ length: n }, (_, i) => {
    let value = (i + 1) * step + 1;
    if (value % BASE === 0) value += 1;
    let key = "";
    for (let d = 0; d < length; d += 1) {
      key = DIGITS[value % BASE]! + key;
      value = Math.floor(value / BASE);
    }
    return key;
  });
}
