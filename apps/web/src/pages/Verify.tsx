import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { parseStroops } from '@shortpaid/core';
import { Scroll, Badge, Hash, Section, Status, useAsync } from '../components.tsx';
import { loadManifest, loadRun, txUrl, type RunJson } from '../lib/evidence.ts';
import { networkPassphrase, readTx, TESTNET_PASSPHRASE, type LiveTx } from '../lib/horizon.ts';
import { checkClaim, checkRunPayment } from '../lib/verify-payment.ts';

type Outcome = 'pass' | 'fail' | 'unavailable';

export function Verify() {
  const [params] = useSearchParams();
  const [hash, setHash] = useState(params.get('tx') ?? '');
  const [claimAmount, setClaimAmount] = useState('');
  const [claimTo, setClaimTo] = useState('');
  const [tx, setTx] = useState<LiveTx | null>(null);
  const [busy, setBusy] = useState(false);
  const manifest = useAsync(loadManifest, []);

  async function check(h = hash) {
    setBusy(true);
    setTx(null);
    setTx(await readTx(h.trim().toLowerCase()));
    setBusy(false);
  }
  useEffect(() => {
    const q = params.get('tx');
    if (q) {
      setHash(q);
      void check(q);
    }
  }, [params]);

  const claimMismatch = tx ? checkClaim(tx, { amount: claimAmount, to: claimTo }) : [];

  return (
    <>
      <header className="page-head">
        <span className="eyebrow">Live check</span>
        <h1>Verify against the public ledger</h1>
        <p className="lead">
          Paste a Stellar <strong>testnet</strong> transaction hash. Your browser asks the public Horizon
          server directly; Shortpaid&apos;s own code is not in the path. Optionally state what you expect and
          see it fail when it is wrong.
        </p>
      </header>
      <Section title="Check one transaction" badge={<Badge kind="live" />}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <label htmlFor="tx">Transaction hash (64 hex characters)</label>
          <input
            id="tx"
            className="mono wide"
            value={hash}
            onChange={(e) => setHash(e.target.value)}
            spellCheck={false}
          />
          <div className="row">
            <div>
              <label htmlFor="amt">Claimed amount in XLM (optional, e.g. 1.5000000)</label>
              <input id="amt" value={claimAmount} onChange={(e) => setClaimAmount(e.target.value)} />
            </div>
            <div>
              <label htmlFor="to">Claimed destination (optional)</label>
              <input id="to" className="mono" value={claimTo} onChange={(e) => setClaimTo(e.target.value)} />
            </div>
            <button type="submit" disabled={busy}>
              {busy ? 'Reading…' : 'Check on testnet'}
            </button>
          </div>
        </form>
        <div aria-live="polite">
          {tx && !tx.found && (
            <p>
              <Status ok={tx.unavailable ? null : false}>
                {tx.unavailable
                  ? `Could not confirm: ${tx.unavailable}`
                  : 'Transaction not found on the current testnet.'}
              </Status>
              {!tx.unavailable && (
                <span className="note">
                  {' '}
                  (Testnet is periodically reset; an old saved hash may no longer exist. That is a “historical
                  snapshot”, not a verification.)
                </span>
              )}
            </p>
          )}
          {tx?.found && (
            <>
              <p>
                <Status ok={tx.successful === true}>
                  {tx.successful ? 'Found, successful' : 'Found, FAILED on ledger'}
                </Status>{' '}
                in ledger {tx.ledger}, closed {tx.createdAt}. Memo:{' '}
                <span className="mono">{tx.memoType === 'none' ? '(none)' : tx.memo}</span>.{' '}
                <a href={txUrl(hash.trim())} target="_blank" rel="noreferrer noopener">
                  Open on Horizon
                </a>
              </p>
              <Scroll label="Operations table">
                <table>
                  <thead>
                    <tr>
                      <th>Operation</th>
                      <th>Type</th>
                      <th>From</th>
                      <th>To</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tx.ops?.map((o) => (
                      <tr key={o.id}>
                        <td className="mono">{o.id}</td>
                        <td>{o.type}</td>
                        <td className="mono">{o.from?.slice(0, 8)}…</td>
                        <td className="mono">{o.to}</td>
                        <td>
                          {o.amount} {o.asset}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Scroll>
              {(claimAmount || claimTo) && (
                <p role="status">
                  {claimMismatch.length === 0 ? (
                    <Status ok>Your claim matches the ledger</Status>
                  ) : (
                    <Status ok={false}>Your claim does NOT match: {claimMismatch.join('; ')}</Status>
                  )}
                </p>
              )}
            </>
          )}
        </div>
      </Section>

      {manifest.data?.receipt_runs && manifest.data.receipt_runs.length > 0 && (
        <Section title="Resolution receipts" badge={<Badge kind="fixture" />}>
          <p className="note">
            Each run is one testnet recovery for an obligation whose provider callback was dropped on purpose
            (the provider is our controlled fixture). The receipt is signed by the issuer. Its payout is a
            testnet XLM transfer, not fiat. Check a payout here, or run the independent verifier, which
            imports nothing from Shortpaid. A signature proves who signed, not that the statement is true. The
            verifier checks the facts against the ledger.
          </p>
          {manifest.data.receipt_runs.map((r) => (
            <div key={r.run_id}>
              <h3>
                {r.run_id} · <span className="mono">{r.receipt_schema}</span> · {r.disposition}
              </h3>
              <p>
                <Status ok={r.pass}>{r.pass ? 'Run passed' : 'Run failed'}</Status> Verifier exit{' '}
                {r.verification_exit_code} (0 = every checkable claim verified). Doctored copy exit{' '}
                {r.doctored_copy_exit_code} (1 = contradiction found).{' '}
                {r.payout_tx && (
                  <>
                    Payout <Hash h={r.payout_tx} />{' '}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setHash(r.payout_tx!);
                        void check(r.payout_tx!);
                      }}
                    >
                      Check this payout on testnet
                    </button>
                  </>
                )}
              </p>
              {r.refusals.length > 0 && (
                <Scroll label={`Refusals in ${r.run_id}`}>
                  <table>
                    <caption>
                      Refusals on the real ledger in the same run (nothing was paid for these)
                    </caption>
                    <thead>
                      <tr>
                        <th>Case</th>
                        <th>What Shortpaid did</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.refusals.map((x) => (
                        <tr key={x.case}>
                          <td>{x.case}</td>
                          <td className="mono">{x.result}</td>
                          <td>
                            <Status ok={x.pass}>{x.pass ? 'refused as required' : 'FAILED'}</Status>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Scroll>
              )}
              <p className="note">
                Verify it yourself: <code className="mono">{r.how_to_check}</code>
              </p>
            </div>
          ))}
        </Section>
      )}

      <Section title="Check every transaction a saved run declares" badge={<Badge kind="live" />}>
        {manifest.data && <RunVerifier ids={manifest.data.runs.map((r) => r.run_id)} />}
      </Section>
    </>
  );
}

function RunVerifier({ ids }: { ids: string[] }) {
  const [id, setId] = useState(ids[ids.length - 1] ?? '');
  const [rows, setRows] = useState<{ label: string; hash: string; outcome: Outcome; detail: string }[]>([]);
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    setRows([]);
    let run: RunJson;
    try {
      run = await loadRun(id);
    } catch (e) {
      setRows([{ label: 'run', hash: '', outcome: 'unavailable', detail: (e as Error).message }]);
      setBusy(false);
      return;
    }
    const pass = await networkPassphrase();
    const out: typeof rows = [
      {
        label: 'network',
        hash: '',
        outcome: pass === null ? 'unavailable' : pass === TESTNET_PASSPHRASE ? 'pass' : 'fail',
        detail: pass ?? 'Horizon unreachable',
      },
    ];
    setRows([...out]);
    for (const c of run.cases) {
      const t = await readTx(c.customer_tx.hash);
      const want = parseStroops(c.expected_amount) - (c.kind === 'adverse_amount' ? 1n : 0n);
      const cust = checkRunPayment(t, {
        source: run.accounts.customer,
        destination: run.accounts.receiving,
        amountStroops: want,
      });
      out.push({
        label: `${c.case} customer payment`,
        hash: c.customer_tx.hash,
        outcome: cust.ok === null ? 'unavailable' : cust.ok ? 'pass' : 'fail',
        detail: cust.detail,
      });
      if (c.recovery) {
        const p = await readTx(c.recovery.outbound_tx_hash);
        const rec = checkRunPayment(p, {
          source: run.accounts.payout,
          destination: run.accounts.recipient,
          amountStroops: parseStroops(c.expected_amount),
          onlyOperation: true,
          memoPrefix: 'sp:',
        });
        out.push({
          label: `${c.case} recovery payment`,
          hash: c.recovery.outbound_tx_hash,
          outcome: rec.ok === null ? 'unavailable' : rec.ok ? 'pass' : 'fail',
          detail: rec.detail,
        });
      }
      setRows([...out]);
    }
    setBusy(false);
  }

  const fails = rows.filter((r) => r.outcome === 'fail').length;
  const unav = rows.filter((r) => r.outcome === 'unavailable').length;
  return (
    <>
      <div className="row">
        <div>
          <label htmlFor="runsel">Run</label>
          <select id="runsel" value={id} onChange={(e) => setId(e.target.value)}>
            {ids.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </div>
        <button onClick={() => void go()} disabled={busy}>
          {busy ? 'Reading Horizon…' : 'Verify this run now'}
        </button>
      </div>
      {rows.length > 0 && (
        <Scroll label="Run verification results">
          <table>
            <thead>
              <tr>
                <th>Check</th>
                <th>Transaction</th>
                <th>Result</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td>{r.hash ? <Hash h={r.hash} /> : '—'}</td>
                  <td>
                    <Status ok={r.outcome === 'pass' ? true : r.outcome === 'fail' ? false : null}>
                      {r.outcome === 'unavailable' ? 'unavailable' : r.outcome}
                    </Status>
                  </td>
                  <td>{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!busy && (
            <p>
              <strong>
                {fails > 0
                  ? `MISMATCH: ${fails} check(s) failed`
                  : unav > 0
                    ? 'Historical snapshot: the live chain could not confirm everything'
                    : 'Live verified: every declared transaction matches the ledger'}
              </strong>
            </p>
          )}
        </Scroll>
      )}
    </>
  );
}
