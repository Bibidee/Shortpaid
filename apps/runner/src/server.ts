import { shareReport } from '@shortpaid/receipts';
import { WORKSPACE_ASSETS } from './workspace.ts';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { formatStroops } from '@shortpaid/core';
import { schemaStatus } from '@shortpaid/store';
import { AlreadyPaidError, type Reconciler } from './reconciler.ts';

/**
 * Private operator API: loopback only, bearer token, no CORS, origin-restricted, bounded bodies and safe error
 * codes. Mutating routes need the operator token; nothing here ever returns a secret.
 */
export interface OperatorServer {
  url: string;
  close(): Promise<void>;
}

/** intent ids: the fixture's ext-…, and scoped ids of independent providers (import:<name>:<id>, sep24:<uuid>) */
const ID = /^[\w.:-]{1,160}$/;
/** the id segment of a case path, decoded (clients encode ':' as %3A); null if it is not a valid id */
const caseId = (seg: string): string | null => {
  try {
    const id = decodeURIComponent(seg);
    return ID.test(id) ? id : null;
  } catch {
    return null;
  }
};

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function caseView(r: Reconciler, id: string) {
  const intent = r.store.getIntent(id);
  if (!intent) return null;
  const match = r.store.getMatch(id) ?? null;
  const recovery = r.store.getRecovery(id) ?? null;
  const op = match?.operationId
    ? r.store.getOperation(match.network as string, match.operationId)
    : undefined;
  return {
    intent: {
      ...intent,
      amount: formatStroops(intent.amountStroops),
      amountStroops: intent.amountStroops.toString(),
    },
    match,
    incoming: op
      ? { ...op, amount: formatStroops(op.amountStroops), amountStroops: op.amountStroops.toString() }
      : null,
    recovery: recovery && {
      ...recovery,
      // the signed envelope is public chain data once submitted, but the API only exposes its hash
      signedEnvelopeXdr: undefined,
    },
    // the customer was already paid: the transaction that says so, and when it was found
    earlierPayment: r.earlierPayment(id),
    audit: r.store.listAudit(id),
  };
}

export async function startOperatorServer(
  r: Reconciler,
  opts: { token: string; port?: number },
): Promise<OperatorServer> {
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  };
  let selfOrigin = '';
  const readBody = async (req: IncomingMessage): Promise<string> => {
    const parts: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > 4096) throw Object.assign(new Error('too large'), { code: 'BODY_TOO_LARGE' });
      parts.push(c as Buffer);
    }
    return Buffer.concat(parts).toString('utf8');
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== selfOrigin)
          return send(res, 403, { code: 'ORIGIN_NOT_ALLOWED' });
        // the workspace page and its assets carry no data; every data call below needs the token
        if (req.method === 'GET') {
          const asset = WORKSPACE_ASSETS[new URL(req.url ?? '/', 'http://localhost').pathname];
          if (asset) {
            res.writeHead(200, {
              'content-type': asset.type,
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
              'x-frame-options': 'DENY',
              'referrer-policy': 'no-referrer',
              'content-security-policy':
                "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
            });
            return void res.end(asset.body);
          }
        }
        // readiness for a supervisor: no data, no counts; ready only with the database usable at this code's schema
        if (req.method === 'GET' && new URL(req.url ?? '/', 'http://localhost').pathname === '/readyz') {
          let ready = false;
          try {
            const st = schemaStatus(r.store.db);
            ready = !st.ahead && !st.behind;
          } catch {
            ready = false;
          }
          return send(res, ready ? 200 : 503, { ready });
        }
        const h = req.headers.authorization ?? '';
        const token = h.startsWith('Bearer ') ? h.slice(7) : '';
        if (!safeEqual(token, opts.token)) return send(res, 401, { code: 'UNAUTHORIZED' });
        const body = await readBody(req);
        const url = new URL(req.url ?? '/', 'http://localhost');
        const path = url.pathname;
        const actor = 'operator';

        if (req.method === 'GET' && path === '/api/health')
          return send(res, 200, { ok: true, ...r.health() });
        if (req.method === 'GET' && path === '/api/cases')
          return send(res, 200, {
            cases: r.store.listIntents().map((i) => ({
              id: i.id,
              amount: formatStroops(i.amountStroops),
              providerState: i.providerState,
              match: r.store.getMatch(i.id)?.classification ?? null,
              recovery: r.store.getRecovery(i.id)?.state ?? null,
            })),
          });
        if (req.method === 'POST' && path === '/api/scan') {
          const s = await r.scan();
          const blocker = r.proposalBlocker();
          return send(res, 200, {
            proposalBlocker: blocker,
            ledger: s.ledger,
            providerOk: s.providerOk,
            pages: s.pages,
            inserted: s.inserted,
            verdicts: s.verdicts.map((v) => ({
              intentId: v.intentId,
              classification: v.classification,
              reason: v.reason,
              proposal: v.proposal && blocker === null,
              ...(v.proposal && blocker ? { escalate: blocker } : {}),
              hold: v.hold,
            })),
          });
        }
        let m = /^\/api\/cases\/([^/]{1,480})$/.exec(path);
        if (req.method === 'GET' && m) {
          const cid = caseId(m[1] as string);
          if (!cid) return send(res, 404, { code: 'NOT_FOUND' });
          const v = caseView(r, cid);
          return v ? send(res, 200, v) : send(res, 404, { code: 'NOT_FOUND' });
        }
        m = /^\/api\/cases\/([^/]{1,480})\/(report|shared-report|receipt)$/.exec(path);
        if (req.method === 'GET' && m) {
          const id = caseId(m[1] as string);
          if (!id) return send(res, 404, { code: 'NOT_FOUND' });
          if (m[2] === 'receipt') {
            const rc = r.receipt(id);
            return rc ? send(res, 200, rc) : send(res, 404, { code: 'NO_RECOVERY' });
          }
          const rep = r.report(id);
          if (!rep) return send(res, 404, { code: 'NOT_FOUND' });
          // the shared view only: the salts that open its commitments are not sent anywhere
          return send(res, 200, m[2] === 'report' ? rep : shareReport(rep).shared);
        }
        m =
          /^\/api\/cases\/([^/]{1,480})\/(propose|approve|renew|acknowledge|resume|close-review|release-claim)$/.exec(
            path,
          );
        const pid = m ? caseId(m[1] as string) : null;
        if (req.method === 'POST' && m && pid) {
          const id = pid;
          if (!r.store.getIntent(id)) return send(res, 404, { code: 'NOT_FOUND' });
          if (m[2] === 'close-review') {
            let note = '';
            try {
              note = String((JSON.parse(body || '{}') as { note?: unknown }).note ?? '').trim();
            } catch {
              return send(res, 400, { code: 'BAD_JSON' });
            }
            if (note.length < 3) return send(res, 400, { code: 'NOTE_REQUIRED' });
            const out = await r.resolveReview(id, actor, note.slice(0, 500));
            return send(res, out.ok ? 200 : 409, out);
          }
          if (m[2] === 'release-claim') {
            let b: { note?: unknown; manual?: unknown; originalStopped?: unknown };
            try {
              b = JSON.parse(body || '{}') as typeof b;
            } catch {
              return send(res, 400, { code: 'BAD_JSON' });
            }
            const note = String(b.note ?? '').trim();
            if (note.length < 3) return send(res, 400, { code: 'NOTE_REQUIRED' });
            const out = await r.releaseClaim(id, actor, note.slice(0, 500), {
              manual: b.manual === true,
              inheritedAcknowledged: b.originalStopped === true,
            });
            return send(res, out.ok ? 200 : 409, out);
          }
          if (m[2] === 'propose') {
            try {
              const out = await r.propose(id);
              return send(res, out.created ? 201 : 200, { created: out.created, state: out.recovery.state });
            } catch (e) {
              if (e instanceof AlreadyPaidError)
                return send(res, 409, {
                  code: 'CUSTOMER_ALREADY_PAID',
                  detail: e.message,
                  earlierPayment: e.payment,
                });
              return send(res, 409, { code: 'NO_PROPOSAL', detail: (e as Error).message.slice(0, 200) });
            }
          }
          if (m[2] === 'approve') {
            const a = await r.approve(id, actor);
            return a.ok
              ? send(res, 200, { approved: true, state: a.recovery.state })
              : send(res, 409, { approved: false, denial: a.denial });
          }
          if (m[2] === 'acknowledge') return send(res, 200, await r.retryAcknowledgement(id, actor));
          if (m[2] === 'renew') {
            let originalStopped = false;
            try {
              originalStopped =
                (JSON.parse(body || '{}') as { originalStopped?: unknown }).originalStopped === true;
            } catch {
              return send(res, 400, { code: 'BAD_JSON' });
            }
            const n = await r.renewApproval(id, actor, { originalStopped });
            return n.ok
              ? send(res, 200, { renewed: true, notAfter: n.notAfter })
              : send(res, 409, { renewed: false, denial: n.denial, detail: n.detail ?? null });
          }
          return send(res, 200, await r.execute(id));
        }
        return send(res, 404, { code: 'NOT_FOUND' });
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === 'BODY_TOO_LARGE') return send(res, 413, { code });
        return send(res, 500, { code: 'INTERNAL' });
      }
    })();
  });
  await new Promise<void>((ok) => server.listen(opts.port ?? 0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  selfOrigin = url;
  return {
    url,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}
