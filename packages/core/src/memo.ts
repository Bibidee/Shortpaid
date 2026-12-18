import type { Memo } from './types.ts';

const B64 = /^[A-Za-z0-9+/]{43}=$/;
const HEX64 = /^[0-9a-fA-F]{64}$/;
const UINT64_MAX = 18_446_744_073_709_551_615n;

function b64ToHex(b64: string): string {
  const bin = atob(b64);
  let hex = '';
  for (let i = 0; i < bin.length; i++) hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
  return hex;
}

/**
 * Canonical memo identity, or null when the memo cannot serve as an identity.
 * text: byte-exact; id: unsigned 64-bit decimal without leading zeros; hash: 32 raw bytes as lower-case hex
 * (accepts hex in any case or base64). `none` and `return` never form an identity.
 */
export function memoIdentity(memo: Memo): string | null {
  switch (memo.type) {
    case 'text':
      return memo.value.length > 0 ? `text:${memo.value}` : null;
    case 'id': {
      if (!/^\d{1,20}$/.test(memo.value)) return null;
      const n = BigInt(memo.value);
      return n <= UINT64_MAX ? `id:${n.toString()}` : null;
    }
    case 'hash': {
      if (HEX64.test(memo.value)) return `hash:${memo.value.toLowerCase()}`;
      if (B64.test(memo.value)) return `hash:${b64ToHex(memo.value)}`;
      return null;
    }
    default:
      return null;
  }
}

/** Memo identity usable as a matching key: text/id/hash only. */
export function memoUsableForMatching(memo: Memo): boolean {
  return memoIdentity(memo) !== null;
}
