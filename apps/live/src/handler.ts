// POST /api/live {"case":"missed" | "wrong-amount" | "already-paid"}: starts one run and streams its events, one JSON
// object per line. There is no other input: no address, amount, network or key can be supplied.
import { waitUntil } from '@vercel/functions';
import { LIVE_CASES, type LiveCase, type LiveEvent } from './events.ts';
import { runLive, type LiveDeps } from './run.ts';

const HOUR = 3_600_000;
export const LIMITS = {
  /** at the same time, on one server */
  running: 8,
  /** at the same time, from one address */
  runningPerVisitor: 2,
  /** per hour, from one address */
  perHour: 30,
};

const problem = (status: number, code: string, detail: string, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify({ code, detail }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  });

export interface HandlerOptions {
  run?: (which: LiveCase, emit: (e: LiveEvent) => void, deps: LiveDeps) => Promise<void>;
  now?: () => number;
  /** outage drills exist to test the outage messages on a preview deployment; production refuses them */
  allowOutage?: boolean;
}

/** The limits are counted in this server's memory: they slow repeated use down, they are not a security control. */
export function createHandler(o: HandlerOptions = {}): (request: Request) => Promise<Response> {
  const run = o.run ?? runLive;
  const now = o.now ?? Date.now;
  const allowOutage =
    o.allowOutage ?? (process.env.VERCEL_ENV === undefined || process.env.VERCEL_ENV === 'preview');
  const starts = new Map<string, number[]>();
  const running = new Map<string, number>();
  const total = () => [...running.values()].reduce((x, y) => x + y, 0);

  return async (request) => {
    if (request.method !== 'POST')
      return problem(405, 'METHOD', 'Start a run with the button on /live.', { allow: 'POST' });
    const origin = request.headers.get('origin');
    const host = request.headers.get('host') ?? new URL(request.url).host;
    if (origin !== null && origin !== `https://${host}` && origin !== `http://${host}`)
      return problem(403, 'ORIGIN', 'Runs start only from this site.');

    const text = (await request.text()).slice(0, 201);
    let body: Record<string, unknown> = {};
    try {
      const j = JSON.parse(text) as unknown;
      if (text.length <= 200 && j !== null && typeof j === 'object') body = j as Record<string, unknown>;
    } catch {
      /* answered below */
    }
    const which = LIVE_CASES.find((c) => c === body.case);
    const outage = body.outage;
    const known = Object.keys(body).every((k) => k === 'case' || (k === 'outage' && allowOutage));
    if (!which || !known || (outage !== undefined && outage !== 'testnet' && outage !== 'friendbot'))
      return problem(400, 'REQUEST', `Send {"case": "${LIVE_CASES.join('" | "')}"} and nothing else.`);

    const visitor = request.headers.get('x-real-ip') ?? 'local';
    const recent = (starts.get(visitor) ?? []).filter((t) => now() - t < HOUR);
    if ((running.get(visitor) ?? 0) >= LIMITS.runningPerVisitor)
      return problem(429, 'ALREADY_RUNNING', 'You already have two runs going. Wait for one to finish.', {
        'retry-after': '60',
      });
    if (total() >= LIMITS.running)
      return problem(429, 'BUSY', 'Too many people are running this at once. Try again in a minute.', {
        'retry-after': '60',
      });
    if (recent.length >= LIMITS.perHour)
      return problem(429, 'TOO_MANY', 'That is a lot of runs for one hour. Try again later.', {
        'retry-after': '1800',
      });
    starts.set(visitor, [...recent, now()]);
    if (starts.size > 5000) starts.delete(starts.keys().next().value as string);
    running.set(visitor, (running.get(visitor) ?? 0) + 1);

    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const write = (line: string) => {
      try {
        controller?.enqueue(encoder.encode(line));
      } catch {
        controller = null; // the page was closed or reloaded: the run still finishes, nobody is listening
      }
    };
    const stream = new ReadableStream<Uint8Array>({
      start: (c) => void (controller = c),
      cancel: () => void (controller = null),
    });
    const began = now();
    let last = 'none';
    const alive = setInterval(() => write('\n'), 5000);
    const job = run(
      which,
      (e) => {
        last = e.type;
        write(JSON.stringify(e) + '\n');
      },
      outage ? { outage: outage as 'testnet' | 'friendbot' } : {},
    )
      .catch(() => void (last = 'crashed'))
      .finally(() => {
        clearInterval(alive);
        const left = (running.get(visitor) ?? 1) - 1;
        if (left > 0) running.set(visitor, left);
        else running.delete(visitor);
        // the only log line of a run: no address, hash, key or token
        console.log(`live run: ${which} ended with ${last} after ${Math.round((now() - began) / 1000)} s`);
        try {
          controller?.close();
        } catch {
          /* already closed */
        }
      });
    // a reload must not stop a run half way: keep this server going until the run has finished
    waitUntil(job);
    return new Response(stream, {
      headers: {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
      },
    });
  };
}

export default { fetch: createHandler() };
