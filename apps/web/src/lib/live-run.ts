// The page's side of a live run: start one, read its events line by line, remember them for a reload, and read the
// result straight from the ledger when the connection was lost.
import type { LiveCase, LiveEvent } from '@shortpaid/live/events';
import { HORIZON } from './evidence';

export type { LiveCase, LiveEvent };
export interface StoredRun {
  case: LiveCase;
  pressedAt: number;
  events: LiveEvent[];
}

const KEY = 'shortpaid-live-run';
const EXPLORER = 'https://stellar.expert/explorer/testnet';
export const txPage = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const accountPage = (address: string) => `${EXPLORER}/account/${address}`;

export const isOver = (events: LiveEvent[]) =>
  events.some((e) => e.type === 'result' || e.type === 'unavailable' || e.type === 'failed');

export function loadRun(): StoredRun | null {
  try {
    const r = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as StoredRun | null;
    return r && Array.isArray(r.events) && typeof r.pressedAt === 'number' ? r : null;
  } catch {
    return null;
  }
}
export function saveRun(r: StoredRun | null): void {
  try {
    if (r) sessionStorage.setItem(KEY, JSON.stringify(r));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode: a reload then simply starts empty */
  }
}

/** The server answered, but did not start a run (too many at once, for example). */
export class NotStarted extends Error {}

/** Start one run and pass on its events. Resolves when the stream ends, whether or not the run had finished. */
export async function startRun(which: LiveCase, onEvent: (e: LiveEvent) => void): Promise<void> {
  const r = await fetch('/api/live', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ case: which }),
  });
  if (!r.ok || !r.body) {
    const j = (await r.json().catch(() => null)) as { detail?: string } | null;
    throw new NotStarted(j?.detail ?? `The server answered with an error (HTTP ${r.status}).`);
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as LiveEvent);
  }
}

/** A run saved earlier from this page, for when Testnet is down. */
export async function savedRun(which: LiveCase): Promise<LiveEvent[]> {
  const r = await fetch(`/evidence/live/${which}.jsonl`);
  if (!r.ok) throw new Error('no saved run');
  return (await r.text())
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as LiveEvent);
}

/** Payments that left an account, read by this browser from Stellar Testnet. Null when it cannot be read. */
export async function paymentsFrom(address: string): Promise<string[] | null> {
  try {
    const r = await fetch(`${HORIZON}/accounts/${address}/payments?order=asc&limit=200`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 404) return []; // the account was not even created
    if (!r.ok) return null;
    const j = (await r.json()) as {
      _embedded: { records: { from?: string; transaction_hash: string }[] };
    };
    return j._embedded.records.filter((x) => x.from === address).map((x) => x.transaction_hash);
  } catch {
    return null;
  }
}
