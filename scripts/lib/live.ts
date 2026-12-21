// Helpers for LIVE testnet runs (scripts only; never imported by vitest or the web app).
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { HorizonClient } from '@shortpaid/stellar';
import {
  TESTNET_HORIZON,
  buildMultiPayment,
  buildPayout,
  friendbotFund,
  generateWallet,
  loadSequence,
  lookupTransaction,
  submitEnvelope,
  type Wallet,
} from '@shortpaid/stellar';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const stamp = () => new Date().toISOString();

export interface Wallets {
  customer: Wallet;
  receiving: Wallet;
  payout: Wallet;
  recipient: Wallet;
}

/** Fresh dedicated testnet accounts, funded only by the official Friendbot. Secrets stay in ignored var/. */
export async function createFundedWallets(
  h: HorizonClient,
  saveTo: string,
  log: (m: string) => void,
): Promise<Wallets> {
  const w: Wallets = {
    customer: generateWallet(),
    receiving: generateWallet(),
    payout: generateWallet(),
    recipient: generateWallet(),
  };
  mkdirSync(dirname(saveTo), { recursive: true });
  writeFileSync(saveTo, JSON.stringify(w, null, 2), { mode: 0o600 });
  chmodSync(saveTo, 0o600);
  for (const [role, wallet] of Object.entries(w)) {
    for (let attempt = 1; ; attempt++) {
      try {
        await friendbotFund(wallet.publicKey);
        break;
      } catch (e) {
        if (attempt >= 4) throw e;
        log(`friendbot retry for ${role}: ${(e as Error).message}`);
        await sleep(2000 * attempt);
      }
    }
    for (let i = 0; i < 20; i++) {
      try {
        await loadSequence(h, wallet.publicKey);
        break;
      } catch {
        await sleep(1000);
      }
    }
    log(`funded ${role} ${wallet.publicKey}`);
  }
  return w;
}

export interface Sent {
  txHash: string;
  ledger: number;
  closedAt: string;
}

/** Customer-side payment(s) in ONE transaction with a text memo; waits until the ledger shows it. */
export async function sendCustomerTx(
  h: HorizonClient,
  customer: Wallet,
  payments: { destination: string; amountStroops: bigint }[],
  memoText: string,
): Promise<Sent> {
  const currentSequence = await loadSequence(h, customer.publicKey);
  const spec = {
    secret: customer.secret,
    memoText,
    currentSequence,
    validForSeconds: 120,
    nowSeconds: Math.floor(Date.now() / 1000),
  };
  const built =
    payments.length === 1
      ? buildPayout({
          ...spec,
          destination: (payments[0] as { destination: string }).destination,
          amountStroops: (payments[0] as { amountStroops: bigint }).amountStroops,
        })
      : buildMultiPayment({ ...spec, payments });
  const res = await submitEnvelope(h, built.xdr);
  if (res.status === 'rejected') throw new Error(`customer tx rejected: ${res.codes.join(',')}`);
  for (let i = 0; i < 30; i++) {
    const found = await lookupTransaction(h, built.txHash).catch(
      () => ({ found: false }) as { found: false },
    );
    if (found.found && 'successful' in found) {
      if (!found.successful) throw new Error('customer tx failed on ledger');
      return { txHash: built.txHash, ledger: found.ledger as number, closedAt: found.createdAt as string };
    }
    await sleep(1000);
  }
  throw new Error('customer tx not visible on the ledger after 30 s');
}

export interface ProviderProcess {
  url: string;
  providerToken: string;
  adminToken: string;
  /** public key of the fixture's acknowledgement signer */
  signingKey: string;
  child: ChildProcess;
  stop(): Promise<void>;
}

/** Start the controlled provider fixture as an ordinary Node process on loopback; read its session credentials once. */
export async function startProviderProcess(opts: {
  receivingAccount: string;
  dbPath: string;
  horizonUrl?: string;
  signingSecret?: string;
}): Promise<ProviderProcess> {
  mkdirSync(dirname(opts.dbPath), { recursive: true });
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'packages/provider/src/main.ts'],
    {
      env: {
        ...process.env,
        PROVIDER_RECEIVING_ACCOUNT: opts.receivingAccount,
        PROVIDER_DB_PATH: opts.dbPath,
        STELLAR_HORIZON_URL: opts.horizonUrl ?? TESTNET_HORIZON,
        PROVIDER_POLL_MS: '2000',
        PROVIDER_COMPLETION_MS: '3000',
        ...(opts.signingSecret ? { PROVIDER_SIGNING_SECRET: opts.signingSecret } : {}),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const creds = await new Promise<{
    url: string;
    providerToken: string;
    adminToken: string;
    signingKey: string;
  }>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('provider did not start in 20 s')), 20_000);
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(buf.slice(0, nl)));
        } catch (e) {
          reject(e);
        }
      }
    });
    child.on('exit', (c) => reject(new Error(`provider exited early (${c})`)));
  });
  return {
    ...creds,
    child,
    stop: async () => {
      child.removeAllListeners('exit');
      child.kill('SIGTERM');
      await new Promise<void>((r) => {
        const t = setTimeout(() => (child.kill('SIGKILL'), r()), 4000);
        child.on('exit', () => (clearTimeout(t), r()));
      });
    },
  };
}
