/** Exact integer amounts. 1 XLM (or 1 unit of an issued asset) = 10_000_000 stroops. */
export const STROOPS_PER_UNIT = 10_000_000n;
export const INT64_MAX = 9_223_372_036_854_775_807n;

const DECIMAL = /^(\d{1,19})(?:\.(\d{1,7}))?$/;

/** Parse a non-negative decimal string with at most 7 fractional digits. Throws on anything else. */
export function parseStroops(decimal: string): bigint {
  const m = DECIMAL.exec(decimal);
  if (!m) throw new RangeError(`invalid amount: ${JSON.stringify(decimal)}`);
  const whole = BigInt(m[1] as string);
  const frac = BigInt((m[2] ?? '').padEnd(7, '0') || '0');
  const total = whole * STROOPS_PER_UNIT + frac;
  if (total > INT64_MAX) throw new RangeError('amount exceeds int64 stroops');
  return total;
}

/** Decimal rendering with exactly 7 fractional digits (display only; never parse this back for math). */
export function formatStroops(stroops: bigint): string {
  if (stroops < 0n) throw new RangeError('negative amount');
  const whole = stroops / STROOPS_PER_UNIT;
  const frac = (stroops % STROOPS_PER_UNIT).toString().padStart(7, '0');
  return `${whole}.${frac}`;
}
