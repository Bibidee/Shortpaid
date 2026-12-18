/**
 * Canonical serialization `canon-1`: JSON with lexicographically sorted object keys, no whitespace,
 * bigint rendered as a decimal string, `undefined` members omitted, array order preserved.
 * A hash over these bytes proves the bytes are unchanged; it does not prove the data is true.
 */
export const CANON_VERSION = 'canon-1';

export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(normalize);
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = normalize(x);
    }
    return out;
  }
  return v;
}
