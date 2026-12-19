import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Hash, Scroll, Section, Status, useAsync } from '../components.tsx';
import { loadAnchorRun, loadManifest, short, type AnchorCase } from '../lib/evidence.ts';
import { readTx } from '../lib/horizon.ts';

const WHAT: Record<string, string> = {
  H: 'Paid the exact amount with the right memo',
  W: 'Paid the exact amount with the wrong memo',
  A: 'Paid 1.5 XLM instead of 2 (right memo)',
  D: 'Paid the same withdrawal twice',
  N: 'Did not pay',
};

type Check = { state: 'idle' | 'busy' | 'done'; ok?: boolean | null; detail?: string };

async function checkCase(c: AnchorCase, user: string): Promise<{ ok: boolean | null; detail: string }> {
  if (c.payments.length === 0) return { ok: true, detail: 'no payment declared, nothing to read' };
  const parts: string[] = [];
  let ok: boolean | null = true;
  for (const p of c.payments) {
    const t = await readTx(p.hash);
    if (t.unavailable) return { ok: null, detail: `testnet unreachable: ${t.unavailable}` };
    if (!t.found) return { ok: false, detail: `${short(p.hash)} not found on testnet` };
    const op = t.ops?.find((o) => o.type === 'payment');
    const good =
      t.successful === true &&
      t.source === user &&
      op?.to === c.anchor_record_raw.withdraw_anchor_account &&
      op?.asset === 'XLM' &&
      `${t.memoType}:${t.memo ?? ''}` === p.memo;
    if (!good) ok = false;
    parts.push(
      `${op?.amount ?? '?'} XLM, memo ${t.memoType}${t.memoType === 'text' ? ` "${t.memo}"` : ''}, ledger ${t.ledger}`,
    );
  }
  return { ok, detail: parts.join(' · ') };
}

export function Provider() {
  const m = useAsync(loadManifest, []);
  const runId = m.data?.anchor_runs?.at(-1)?.run_id;
  const run = useAsync(
    () => (runId ? loadAnchorRun(runId) : Promise.reject(new Error('no anchor run'))),
    [runId],
  );
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const verifyAll = async () => {
    if (!run.data) return;
    for (const c of run.data.results) {
      setChecks((s) => ({ ...s, [c.case]: { state: 'busy' } }));
      const r = await checkCase(c, run.data.user_account);
      setChecks((s) => ({ ...s, [c.case]: { state: 'done', ...r } }));
    }
  };
  const meta = m.data?.anchor_runs?.at(-1);
  const busy = Object.values(checks).some((c) => c.state === 'busy');

  return (
    <>
      <header className="page-head">
        <span className="eyebrow">Real provider · read-only</span>
        <h1>Checked against an anchor we don&apos;t control.</h1>
        <p className="lead">
          The Stellar Development Foundation runs a public reference anchor on testnet,{' '}
          <span className="mono nowrap">testanchor.stellar.org</span>. We opened eight real SEP-24 withdrawals
          there, paid them on the ledger as a user would (some correctly, some with deliberate mistakes), then
          compared the anchor&apos;s own records with the ledger using Shortpaid&apos;s unchanged matcher.
        </p>
      </header>

      {(m.loading || run.loading) && <p role="status">Loading the saved anchor run…</p>}
      {(m.error || (run.error && !run.loading && runId)) && (
        <p role="alert">Could not load the anchor run: {m.error ?? run.error}</p>
      )}

      {meta && run.data && (
        <>
          <Section title="What happened" step={1}>
            <p className="statement">
              <span className="stat">
                {meta.metrics.healthy_untouched}/{meta.metrics.healthy_cases}
              </span>{' '}
              healthy payments left alone,{' '}
              <span className="stat warm">{meta.metrics.refused_for_review}</span> records that did not
              reflect money on the ledger sent to review,{' '}
              <span className="stat warm">{meta.metrics.proposals}</span> guesses about ambiguous funds.
            </p>
            <p className="note">
              <Badge kind="anchor" /> Run <span className="mono">{meta.run_id}</span> · protocol{' '}
              {meta.protocol} written before the run · {meta.metrics.xlm_spent} testnet XLM ·{' '}
              {meta.all_pass ? 'all 8 cases as pre-registered' : 'NOT all cases as pre-registered'}. The
              anchor&apos;s records are saved snapshots: reading them again needs the run&apos;s throwaway
              login. The ledger side you can check yourself, below.
            </p>
          </Section>

          <Section title="Case by case" step={2} badge={<Badge kind="live" />} live>
            <div className="panel row">
              <button type="button" className="btn" onClick={verifyAll} disabled={busy}>
                {busy ? 'Reading testnet…' : 'Re-read every payment on testnet'}
              </button>
              <span className="note">Your browser asks Horizon directly. Nothing is sent anywhere else.</span>
            </div>
            <Scroll label="Anchor cases table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Case</th>
                    <th scope="col">What the user did</th>
                    <th scope="col">Ledger</th>
                    <th scope="col">Anchor record says</th>
                    <th scope="col">Shortpaid says</th>
                  </tr>
                </thead>
                <tbody>
                  {run.data.results.map((c) => {
                    const ck = checks[c.case];
                    return (
                      <tr key={c.case}>
                        <th scope="row">{c.case}</th>
                        <td>{WHAT[c.case[0] as string]}</td>
                        <td>
                          {c.payments.length === 0
                            ? '—'
                            : c.payments.map((p) => (
                                <div key={p.hash}>
                                  <Hash h={p.hash} />
                                </div>
                              ))}
                          {ck?.state === 'busy' && <div className="note">reading…</div>}
                          {ck?.state === 'done' && (
                            <div>
                              <Status ok={ck.ok ?? null}>{ck.detail}</Status>
                            </div>
                          )}
                        </td>
                        <td>
                          <span className="mono">{c.anchor_status_final}</span>
                          {c.anchor_stellar_transaction_id && (
                            <div className="note">
                              names <Hash h={c.anchor_stellar_transaction_id} />
                            </div>
                          )}
                        </td>
                        <td>
                          <strong>{c.verdict.classification}</strong>
                          {c.verdict.reason && <div className="mono">{c.verdict.reason}</div>}
                          <div className="note">{c.verdict.proposal ? 'proposal' : 'no proposal'}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Scroll>
          </Section>

          <Section title="What to take from it" step={3}>
            <ul>
              <li>
                <strong>W1, W2, A1:</strong> the user&apos;s money is on the anchor&apos;s account, yet the
                anchor&apos;s public record still says{' '}
                <span className="mono">pending_user_transfer_start</span>. Shortpaid surfaces that gap and
                refuses to guess which withdrawal the money was for.
              </li>
              <li>
                <strong>D1:</strong> the anchor completed the withdrawal and names one payment; the second,
                identical payment appears nowhere in its record. Shortpaid flags both as ambiguous.
              </li>
              <li>
                <strong>Measured:</strong> the anchor took{' '}
                {meta.latency_ms_until_anchor_left_pending
                  .filter((l) => l.case.startsWith('H') && l.ms !== null)
                  .map((l) => `${((l.ms as number) / 1000).toFixed(0)} s`)
                  .join(', ')}{' '}
                to record the healthy payments, longer than our 30 s grace. A real deployment needs a grace
                period fitted to each provider.
              </li>
              <li>
                <strong>Not shown:</strong> the anchor never lost a correct payment, so no recovery proposal
                was possible here, and Shortpaid never acts on a third party. Recovery is demonstrated only
                against our own fixture in the <Link to="/demo">walkthrough</Link>.
              </li>
            </ul>
            <p className="note">
              User account <span className="mono">{short(run.data.user_account)}</span> · anchor signing key{' '}
              <span className="mono">{short(run.data.anchor.signing_key)}</span> · code{' '}
              <span className="mono">{run.data.git_revision.slice(0, 7)}</span> · the anchor appears to run
              SDF&apos;s Anchor Platform, which is deprecated; it is used here as a test environment only.
            </p>
          </Section>
        </>
      )}
    </>
  );
}
