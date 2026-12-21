// Shortpaid private runner CLI. Writes are testnet-only and fail closed.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonicalJson, formatStroops } from '@shortpaid/core';
import { shareReport } from '@shortpaid/receipts';
import { FixtureProviderClient } from '@shortpaid/provider';
import { HorizonClient } from '@shortpaid/stellar';
import { Store, migrate, openDb } from '@shortpaid/store';
import { loadEnvFile, parseConfig } from './config.ts';
import { Reconciler } from './reconciler.ts';
import { caseView, startOperatorServer } from './server.ts';

const USAGE = `usage: shortpaid <command> [args]
  migrate                         create/upgrade the SQLite schema
  scan                            read the provider and the ledger, evaluate every intent
  inspect [intent-id]             show cases (or one case with its evidence and audit trail)
  propose <intent-id>             record the reviewable proposal (read-only for the provider)
  approve <intent-id> --confirm <intent-id> --network testnet --operator-token <token>
                                  one-time approval, then execute
  renew <intent-id> --confirm <intent-id> --network testnet --operator-token <token>
                                  renew an approval that expired after the provider claim and before
                                  anything was signed (fresh evidence is re-checked), then execute
  ack-retry <intent-id>           ask the provider again to acknowledge a confirmed payout (also after a dead letter)
  health                          mode, coverage watermark, provider freshness, unsettled outcomes
  report <intent-id> [--shared]   canonical exception report (--shared: allowlisted projection, salts to stderr)
  receipt <intent-id>             resolution receipt, signed when RECEIPT_ISSUER_SECRET is set
                                  (check it with: node scripts/receipt-verify.ts <file>)
  resume                          continue any approved, unfinished recovery (never builds a second envelope)
  serve                           private operator API on 127.0.0.1 (token required)`;

const json = (v: unknown) =>
  console.log(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2));

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === 'help') {
    console.log(USAGE);
    return cmd ? 0 : 2;
  }
  loadEnvFile();
  const config = parseConfig(process.env);
  mkdirSync(dirname(config.dbPath), { recursive: true });
  const db = openDb(config.dbPath);
  migrate(db);
  const store = new Store(db);
  if (cmd === 'migrate') {
    console.log(`schema ready at ${config.dbPath}`);
    return 0;
  }
  const crashAt =
    process.env.SHORTPAID_ALLOW_FAULT_INJECTION === '1' ? process.env.SHORTPAID_CRASH_AT : undefined;
  const r = new Reconciler({
    store,
    horizon: new HorizonClient({ baseUrl: config.horizonUrl }),
    provider: new FixtureProviderClient(config.providerUrl, config.providerToken),
    config,
    ...(crashAt
      ? {
          crash: (p) => {
            if (p === crashAt) {
              console.error(`FAULT INJECTION: dying at ${p}`);
              process.exit(137);
            }
          },
        }
      : {}),
  });
  const flag = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const id = rest.find((a) => !a.startsWith('--') && rest[rest.indexOf(a) - 1]?.startsWith('--') !== true);

  switch (cmd) {
    case 'scan': {
      const s = await r.scan();
      json({
        ledger: s.ledger,
        ledgerDetail: s.ledgerDetail,
        providerOk: s.providerOk,
        pages: s.pages,
        inserted: s.inserted,
        verdicts: s.verdicts.map((v) => ({
          intent: v.intentId,
          classification: v.classification,
          reason: v.reason,
          proposal: v.proposal,
          hold: v.hold,
          operations: v.operationIds,
        })),
      });
      return 0;
    }
    case 'inspect': {
      if (id) {
        const v = caseView(r, id);
        if (!v) return (console.error('unknown intent'), 1);
        json(v);
      } else
        json(
          store.listIntents().map((i) => ({
            id: i.id,
            amount: formatStroops(i.amountStroops),
            providerState: i.providerState,
            match: store.getMatch(i.id)?.classification ?? null,
            reason: store.getMatch(i.id)?.reason ?? null,
            recovery: store.getRecovery(i.id)?.state ?? null,
          })),
        );
      return 0;
    }
    case 'propose': {
      if (!id) return (console.error(USAGE), 2);
      const out = await r.propose(id);
      json({
        created: out.created,
        state: out.recovery.state,
        payload: JSON.parse(out.recovery.proposalPayload),
      });
      return 0;
    }
    case 'approve': {
      if (!id) return (console.error(USAGE), 2);
      if (flag('network') !== 'testnet')
        return (console.error('refused: pass --network testnet (writes are testnet-only)'), 2);
      if (flag('confirm') !== id)
        return (console.error('refused: --confirm must repeat the intent id exactly'), 2);
      const tok = flag('operator-token') ?? '';
      if (tok !== config.operatorToken) {
        store.audit('unauthenticated', 'APPROVAL_DENIED', id, { denial: 'BAD_OPERATOR_TOKEN' });
        return (console.error('refused: operator token rejected'), 3);
      }
      const a = await r.approve(id, 'operator');
      if (!a.ok) return (json(a), 4);
      json(await r.execute(id));
      return 0;
    }
    case 'renew': {
      if (!id) return (console.error(USAGE), 2);
      if (flag('network') !== 'testnet')
        return (console.error('refused: pass --network testnet (writes are testnet-only)'), 2);
      if (flag('confirm') !== id)
        return (console.error('refused: --confirm must repeat the intent id exactly'), 2);
      if ((flag('operator-token') ?? '') !== config.operatorToken) {
        store.audit('unauthenticated', 'RENEWAL_DENIED', id, { denial: 'BAD_OPERATOR_TOKEN' });
        return (console.error('refused: operator token rejected'), 3);
      }
      const n = await r.renewApproval(id, 'operator');
      if (!n.ok) return (json(n), 4);
      json(await r.execute(id));
      return 0;
    }
    case 'ack-retry': {
      if (!id) return (console.error(USAGE), 2);
      json({
        outcome: await r.retryAcknowledgement(id, 'operator'),
        status: store.acknowledgementStatus(id),
      });
      return 0;
    }
    case 'health': {
      json(r.health());
      return 0;
    }
    case 'report': {
      if (!id) return (console.error(USAGE), 2);
      const rep = r.report(id);
      if (!rep) return (console.error('unknown intent'), 1);
      if (rest.includes('--shared')) {
        const { shared, salts } = shareReport(rep);
        console.log(canonicalJson(shared));
        // the salts open the commitments; they go to the operator, never into the shared file
        console.error(`salts (keep private): ${JSON.stringify(salts)}`);
      } else console.log(canonicalJson(rep));
      return 0;
    }
    case 'receipt': {
      if (!id) return (console.error(USAGE), 2);
      const rc = r.receipt(id);
      if (!rc) return (console.error('no recovery for this intent'), 1);
      console.log(canonicalJson(rc));
      return 0;
    }
    case 'resume': {
      json(await r.resumeAll());
      return 0;
    }
    case 'serve': {
      const srv = await startOperatorServer(r, {
        token: config.operatorToken,
        ...(flag('port') ? { port: Number(flag('port')) } : {}),
      });
      console.log(`operator API on ${srv.url} (loopback, bearer token required)`);
      await new Promise<void>((res) => {
        process.on('SIGTERM', res);
        process.on('SIGINT', res);
      });
      await srv.close();
      return 0;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`error: ${(e as Error).message}`);
    process.exit(1);
  },
);
