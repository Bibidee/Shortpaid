// Post-takeover §18: backup, restore, rollback and readiness. A backup is verified before it replaces anything; a
// restore keeps the replaced file and is audited; old code refuses a database written by a newer release; the
// readiness probe exposes nothing but a yes or no.
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { startOperatorServer, type OperatorServer } from '@shortpaid/runner';
import {
  LATEST_SCHEMA,
  Store,
  backupDatabase,
  migrate,
  openDb,
  restoreDatabase,
  schemaStatus,
} from '@shortpaid/store';
import { tmpPath } from './helpers/fixtures.ts';
import { World } from './helpers/world.ts';

let w: World | undefined;
let srv: OperatorServer | undefined;
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  await w?.close();
  w = undefined;
});

async function paidOut(world: World) {
  const s = await world.createIntent('2.0000000');
  await world.drop(s);
  world.customerPays(s);
  await world.runPastGrace();
  await world.recon.propose(s.intent.id);
  await world.recon.approve(s.intent.id, 'operator');
  expect((await world.recon.execute(s.intent.id)).status).toBe('CONFIRMED');
  return s.intent.id;
}

describe('backup and restore', () => {
  it('a backup is a verified copy with a manifest, and never overwrites', async () => {
    w = await World.create();
    const id = await paidOut(w);
    const dest = tmpPath('backup.sqlite');
    const m = backupDatabase(w.store.db, dest);
    expect(m).toMatchObject({ schema: 'shortpaid.backup/1', schemaVersion: LATEST_SCHEMA });
    expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
    // the database and its backup are readable by their owner only
    expect(statSync(w.dbPath).mode & 0o077).toBe(0);
    expect(statSync(dest).mode & 0o077).toBe(0);
    const copy = new Store(openDb(dest));
    expect(copy.getRecovery(id)?.state).toBe('FINAL_CONFIRMED');
    copy.db.close();
    expect(() => backupDatabase(w!.store.db, dest)).toThrow(/never overwrites/);
  });

  it('restore needs the original stopped, verifies the backup, keeps the replaced file and is audited', async () => {
    w = await World.create();
    const backup = tmpPath('before.sqlite');
    backupDatabase(w.store.db, backup);
    const id = await paidOut(w);
    w.store.db.close();
    (w as unknown as { store?: Store }).store = undefined;

    expect(() => restoreDatabase(backup, w!.dbPath, { originalStopped: false })).toThrow(
      /stop every process/,
    );
    // a tampered backup is refused
    const bad = tmpPath('bad.sqlite');
    backupDatabase(openDb(backup), bad);
    writeFileSync(bad, Buffer.from('not the same bytes'));
    expect(() => restoreDatabase(bad, w!.dbPath, { originalStopped: true })).toThrow(
      /does not match its manifest/,
    );

    const out = restoreDatabase(backup, w.dbPath, { originalStopped: true });
    expect(out.replacedFile).not.toBeNull();
    expect(existsSync(out.replacedFile!)).toBe(true);
    w.newReconciler();
    expect(w.store.getRecovery(id)).toBeUndefined();
    expect(w.store.listAudit().some((e) => e.event === 'RESTORED_FROM_BACKUP')).toBe(true);

    // the restored runner forgot the payout, but the ledger did not: the obligation is not paid again
    await w.recon.scan();
    const again = await w.recon.propose(id).then(
      async () => {
        await w!.recon.approve(id, 'operator');
        return w!.recon.execute(id);
      },
      (e: Error) => ({ status: 'NO_PROPOSAL', detail: e.message }),
    );
    expect(again.status).not.toBe('CONFIRMED');
    expect(w.payoutsOnLedger()).toBe(1);
  });
});

describe('rollback and readiness', () => {
  it('code refuses a database written by a newer release', () => {
    const p = tmpPath('newer.sqlite');
    const db = openDb(p);
    migrate(db);
    db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', LATEST_SCHEMA + 1, 'x');
    expect(schemaStatus(db)).toMatchObject({ ahead: true, current: LATEST_SCHEMA + 1 });
    expect(() => migrate(db)).toThrow(/newer than this code/);
    db.close();
  });

  it('/readyz answers without a token and without data; it fails when the schema is not this code', async () => {
    w = await World.create();
    srv = await startOperatorServer(w.recon, { token: 'o'.repeat(32) });
    const r = await fetch(srv.url + '/readyz');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ready: true });
    w.store.db.run(
      'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
      LATEST_SCHEMA + 1,
      'x',
    );
    const r2 = await fetch(srv.url + '/readyz');
    expect(r2.status).toBe(503);
    expect(await r2.json()).toEqual({ ready: false });
    // everything else still needs the token
    expect((await fetch(srv.url + '/api/health')).status).toBe(401);
  });
});
