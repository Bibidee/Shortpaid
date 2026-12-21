// Controlled provider fixture as an ordinary Node process. Prints ONE JSON line with its session credentials
// to stdout (read only by the parent process) and then serves on 127.0.0.1 until it receives SIGTERM.
import { HorizonClient, TESTNET_HORIZON } from '@shortpaid/stellar';
import { startProvider } from './server.ts';

const receivingAccount = process.env.PROVIDER_RECEIVING_ACCOUNT ?? '';
if (!/^G[A-Z2-7]{55}$/.test(receivingAccount)) {
  console.error('PROVIDER_RECEIVING_ACCOUNT must be a public key');
  process.exit(2);
}
const horizonUrl = process.env.STELLAR_HORIZON_URL ?? TESTNET_HORIZON;
const handle = await startProvider({
  dbPath: process.env.PROVIDER_DB_PATH ?? 'var/provider.sqlite',
  receivingAccount,
  horizon: new HorizonClient({ baseUrl: horizonUrl }),
  pollMs: Number(process.env.PROVIDER_POLL_MS ?? 2000),
  completionMs: Number(process.env.PROVIDER_COMPLETION_MS ?? 3000),
  // acknowledgement signing key (signs statements only, never funded); generated per process when unset
  ...(process.env.PROVIDER_SIGNING_SECRET ? { signingSecret: process.env.PROVIDER_SIGNING_SECRET } : {}),
});
console.log(
  JSON.stringify({
    url: handle.url,
    providerToken: handle.providerToken,
    adminToken: handle.adminToken,
    signingKey: handle.signingKey,
  }),
);
const stop = () => void handle.close().then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
