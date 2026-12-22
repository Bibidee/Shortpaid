// Shortpaid private runner CLI. Writes are testnet-only and fail closed.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonicalJson, formatStroops } from '@shortpaid/core';
import { shareReport } from '@shortpaid/receipts';
import { HorizonClient } from '@shortpaid/stellar';
import { Store, backupDatabase, migrate, openDb, restoreDatabase } from '@shortpaid/store';
import { loadEnvFile, parseConfig } from './config.ts';
import { doctor, writeEnvTemplate, type ProviderKind } from './onboarding.ts';
import { openProvider } from './providers.ts';
import { Reconciler } from './reconciler.ts';
import { caseView, safeEqual, startOperatorServer } from './server.ts';

const USAGE = `usage: shortpaid <command> [args]
  init [--provider fixture|sep24|import] [--file .env.local]
                                  write a configuration template (never overwrites; tokens generated, keys blank)
  doctor                          check the configuration against Horizon, the account and the provider (read-only)
  migrate                         create/upgrade the SQLite schema (refuses a database from a newer release)
  backup <file>                   consistent online copy + manifest (<file>.json: schema version, sha256)
  restore <file> --original-stopped
                                  replace the database with a verified backup; the replaced file is kept.
                                  Only after every process using the database has stopped (docs/operations.md)
  scan                            read the provider and the ledger, evaluate every intent
  inspect [intent-id]             show cases (or one case with its evidence and audit trail)
  propose <intent-id>             record the reviewable proposal (read-only for the provider)
  approve <intent-id> --confirm <intent-id> --network testnet --operator-token <token>
                                  one-time approval, then execute
  renew <intent-id> [--original-stopped] --confirm <intent-id> --network testnet --operator-token <token>
                                  renew an approval that expired after the provider claim and before
                                  anything was signed (fresh evidence is re-checked), then execute
  close-review <intent-id> --confirm <intent-id> --note <text> --operator-token <token>
  release-claim <intent-id> --confirm <intent-id> --note <text> --operator-token <token> [--manual]
                                  [--original-stopped]  release a closed case's provider claim after ledger checks;
                                  --manual records a release made at a provider that cannot release
                                  close a REVIEW case as "no payout" (refused while the stored envelope could
                                  still apply or is on the ledger); a provider claim stays with the provider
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
  const flag = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (cmd === 'init') {
    const kind = (flag('provider') ?? 'fixture') as ProviderKind;
    if (!['fixture', 'sep24', 'import'].includes(kind)) return (console.error(USAGE), 2);
    const file = flag('file') ?? '.env.local';
    writeEnvTemplate(file, kind);
    console.log(`wrote ${file} (${kind}); fill in the blank values, then run: pnpm shortpaid doctor`);
    return 0;
  }
  loadEnvFile();
  if (cmd === 'doctor') {
    let checks;
    try {
      checks = await doctor(parseConfig(process.env), { envFile: '.env.local' });
    } catch (e) {
      checks = [{ name: 'configuration', status: 'FAIL' as const, detail: (e as Error).message }];
    }
    for (const c of checks) console.log(`${c.status.padEnd(4)}  ${c.name}: ${c.detail}`);
    return checks.some((c) => c.status === 'FAIL') ? 1 : 0;
  }
  const parsed = parseConfig(process.env);
  const config = parsed;
  mkdirSync(dirname(config.dbPath), { recursive: true });
  if (cmd === 'restore') {
    const file = rest.find((a) => !a.startsWith('--'));
    if (!file) return (console.error(USAGE), 2);
    const out = restoreDatabase(file, config.dbPath, {
      originalStopped: rest.includes('--original-stopped'),
    });
    json({ restored: config.dbPath, from: file, ...out });
    return 0;
  }
  const db = openDb(config.dbPath);
  migrate(db);
  const store = new Store(db);
  if (cmd === 'migrate') {
    console.log(`schema ready at ${config.dbPath}`);
    return 0;
  }
  if (cmd === 'backup') {
    const file = rest.find((a) => !a.startsWith('--'));
    if (!file) return (console.error(USAGE), 2);
    json(backupDatabase(db, file));
    return 0;
  }
  const { port, policy } = await openProvider(parsed);
  const crashAt =
    process.env.SHORTPAID_ALLOW_FAULT_INJECTION === '1' ? process.env.SHORTPAID_CRASH_AT : undefined;
  const r = new Reconciler({
    store,
    horizon: new HorizonClient({ baseUrl: config.horizonUrl }),
    provider: port,
    config: { ...config, policy },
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
  const id = rest.find((a) => !a.startsWith('--') && rest[rest.indexOf(a) - 1]?.startsWith('--') !== true);

  switch (cmd) {
    case 'scan': {
      const s = await r.scan();
      const blocker = r.proposalBlocker();
      json({
        // set when this runner may not propose (observe mode, or a provider policy that supports no recovery)
        proposalBlocker: blocker,
        ledger: s.ledger,
        ledgerDetail: s.ledgerDetail,
        providerOk: s.providerOk,
        pages: s.pages,
        inserted: s.inserted,
        verdicts: s.verdicts.map((v) => ({
          intent: v.intentId,
          classification: v.classification,
          reason: v.reason,
          // the evidence supports a proposal AND this runner may record it; otherwise `escalate` says why not
          proposal: v.proposal && blocker === null,
          ...(v.proposal && blocker ? { escalate: blocker } : {}),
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
      if (!safeEqual(tok, config.operatorToken)) {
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
      if (!safeEqual(flag('operator-token') ?? '', config.operatorToken)) {
        store.audit('unauthenticated', 'RENEWAL_DENIED', id, { denial: 'BAD_OPERATOR_TOKEN' });
        return (console.error('refused: operator token rejected'), 3);
      }
      const n = await r.renewApproval(id, 'operator', {
        originalStopped: rest.includes('--original-stopped'),
      });
      if (!n.ok) return (json(n), 4);
      json(await r.execute(id));
      return 0;
    }
    case 'close-review': {
      if (!id) return (console.error(USAGE), 2);
      if (flag('confirm') !== id)
        return (console.error('refused: --confirm must repeat the intent id exactly'), 2);
      const note = flag('note') ?? '';
      if (note.trim().length < 3) return (console.error('refused: --note must say why (it is audited)'), 2);
      if (!safeEqual(flag('operator-token') ?? '', config.operatorToken)) {
        store.audit('unauthenticated', 'REVIEW_CLOSE_DENIED', id, { denial: 'BAD_OPERATOR_TOKEN' });
        return (console.error('refused: operator token rejected'), 3);
      }
      const out = await r.resolveReview(id, 'operator', note.slice(0, 500));
      json(out);
      return out.ok ? 0 : 4;
    }
    case 'release-claim': {
      if (!id) return (console.error(USAGE), 2);
      if (flag('confirm') !== id)
        return (console.error('refused: --confirm must repeat the intent id exactly'), 2);
      const note = flag('note') ?? '';
      if (note.trim().length < 3) return (console.error('refused: --note must say why (it is audited)'), 2);
      if (!safeEqual(flag('operator-token') ?? '', config.operatorToken)) {
        store.audit('unauthenticated', 'CLAIM_RELEASE_DENIED', id, { denial: 'BAD_OPERATOR_TOKEN' });
        return (console.error('refused: operator token rejected'), 3);
      }
      const out = await r.releaseClaim(id, 'operator', note.slice(0, 500), {
        manual: rest.includes('--manual'),
        inheritedAcknowledged: rest.includes('--original-stopped'),
      });
      json(out);
      return out.ok ? 0 : 4;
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
