/**
 * Backup and restore (post-takeover §18). A backup is a consistent online copy (`VACUUM INTO`) with a manifest: its
 * schema version and sha256. A restore verifies both, keeps the replaced database file, and records the restore in
 * the audit log. It does NOT make a restored copy safe to run beside the original: the caller must stop the
 * original first (docs/operations.md), because two live copies share approvals and claim keys.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { openDb, type Db } from './db.ts';
import { migrate, schemaStatus } from './schema.ts';

export interface BackupManifest {
  schema: 'shortpaid.backup/1';
  createdAt: string;
  schemaVersion: number;
  bytes: number;
  sha256: string;
}

const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

function integrityOk(path: string): boolean {
  const d = openDb(path);
  try {
    return String(d.get('PRAGMA integrity_check')?.integrity_check) === 'ok';
  } finally {
    d.close();
  }
}

export function backupDatabase(db: Db, dest: string, now = new Date().toISOString()): BackupManifest {
  if (existsSync(dest)) throw new Error(`${dest} already exists; a backup never overwrites`);
  db.run(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
  chmodSync(dest, 0o600);
  if (!integrityOk(dest)) throw new Error('the backup copy failed its integrity check');
  const m: BackupManifest = {
    schema: 'shortpaid.backup/1',
    createdAt: now,
    schemaVersion: schemaStatus(db).current,
    bytes: statSync(dest).size,
    sha256: sha256File(dest),
  };
  writeFileSync(`${dest}.json`, JSON.stringify(m, null, 2) + '\n', { mode: 0o600 });
  return m;
}

/**
 * Replace the database at `dbPath` with a verified backup. `originalStopped` must be asserted by the operator: no
 * process may still be using the database being replaced. The replaced file is kept beside it, never deleted.
 */
export function restoreDatabase(
  backup: string,
  dbPath: string,
  o: { originalStopped: boolean; actor?: string; now?: string },
): { manifest: BackupManifest; replacedFile: string | null } {
  if (!o.originalStopped)
    throw new Error('refused: stop every process using the database first, then confirm --original-stopped');
  const manifest = JSON.parse(readFileSync(`${backup}.json`, 'utf8')) as BackupManifest;
  if (manifest.schema !== 'shortpaid.backup/1') throw new Error('not a Shortpaid backup manifest');
  if (sha256File(backup) !== manifest.sha256)
    throw new Error('the backup does not match its manifest (sha256)');
  if (!integrityOk(backup)) throw new Error('the backup failed its integrity check');
  for (const ext of ['-wal', '-shm'])
    if (existsSync(dbPath + ext))
      throw new Error(`${dbPath + ext} exists: the database may still be open; stop its process first`);
  const now = o.now ?? new Date().toISOString();
  let replacedFile: string | null = null;
  if (existsSync(dbPath)) {
    replacedFile = `${dbPath}.replaced-${now.replace(/[:.]/g, '')}`;
    renameSync(dbPath, replacedFile);
  }
  copyFileSync(backup, dbPath);
  chmodSync(dbPath, 0o600);
  const db = openDb(dbPath);
  try {
    migrate(db);
    // release finding E: the restored file is a new deployment epoch; what it inherited cannot start a payout
    db.transaction(() => {
      const e = db.get('SELECT COALESCE(MAX(epoch), 0) + 1 AS e FROM deployment_epochs') as {
        e: number | bigint;
      };
      const detail = JSON.stringify({
        backupCreatedAt: manifest.createdAt,
        sha256: manifest.sha256,
        replacedFile,
      });
      db.run(
        'INSERT INTO deployment_epochs (epoch, at, reason, detail) VALUES (?, ?, ?, ?)',
        e.e,
        now,
        'restore',
        detail,
      );
      db.run(
        'INSERT INTO audit_events (at, actor, event, intent_id, details) VALUES (?, ?, ?, NULL, ?)',
        now,
        o.actor ?? 'operator',
        'RESTORED_FROM_BACKUP',
        JSON.stringify({
          epoch: Number(e.e),
          backupCreatedAt: manifest.createdAt,
          sha256: manifest.sha256,
          replacedFile,
        }),
      );
    });
  } finally {
    db.close();
  }
  return { manifest, replacedFile };
}
