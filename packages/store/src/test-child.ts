// Child process used by the concurrency tests: waits for a start file, then races an operation.
import { existsSync } from 'node:fs';
import { migrate, openDb, Store } from './index.ts';

const [, , dbPath, startFile, op, intentId, actor, version] = process.argv as string[];
const db = openDb(dbPath as string);
migrate(db);
const store = new Store(db);
const deadline = Date.now() + 20_000;
while (!existsSync(startFile as string) && Date.now() < deadline) {
  /* spin: release all children together */
}
if (op === 'authorize') {
  const out = store.authorize({
    intentId: intentId as string,
    actor: actor as string,
    expectedDecisionVersion: Number(version),
    immutablePayload: { to: 'GRECIPIENT', stroops: 100_000_000n, by: actor },
  });
  console.log(JSON.stringify(out.ok ? { ok: true } : out));
}
db.close();
