import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Scroll, Badge, Hash, Section, Status, useAsync } from '../components.tsx';
import { loadManifest, loadRun, type CaseRecord, type RunJson } from '../lib/evidence.ts';
import { Sandbox } from './Sandbox.tsx';
import { amountText, loadReplay, providerAt, replayAt, type Replay } from '../lib/replay.ts';

const EXPLAIN: Record<string, string> = {
  MATCHED:
    'The ledger holds a successful payment that satisfies this intent exactly, and the provider still says it is unpaid.',
  ALREADY_PROCESSED: 'The provider already moved past “pending”. Nothing to recover.',
  WAITING: 'No matching payment seen yet.',
  REVIEW: 'A human must look: something is close but not exact. Never auto-proposed.',
  INCONCLUSIVE: 'Evidence is unavailable or inconsistent. Shortpaid refuses to guess.',
};

export function Demo() {
  const manifest = useAsync(loadManifest, []);
  const [params, setParams] = useSearchParams();
  const counted = manifest.data?.runs.filter((r) => r.counted) ?? [];
  const runId = params.get('run') ?? counted[counted.length - 1]?.run_id ?? '';
  // Until the manifest has loaded there is no run id yet: wait quietly instead of reporting an error.
  const noRun = !manifest.loading && !runId;
  const run = useAsync(
    () =>
      runId
        ? loadRun(runId)
        : noRun
          ? Promise.reject(new Error('no counted run in the evidence manifest'))
          : new Promise<never>(() => {}),
    [runId, noRun],
  );
  const caseId = params.get('case') ?? run.data?.cases.find((c) => c.kind === 'missed')?.case ?? '';
  const c = run.data?.cases.find((x) => x.case === caseId);

  return (
    <>
      <header className="page-head">
        <span className="eyebrow">Five steps · no wallet</span>
        <h1>Follow one missed payment, end to end</h1>
        <p className="lead">
          Everything below comes from a real run on the public Stellar testnet; step 3 re-runs the real
          matcher in your browser, and step 5 lets you re-read the ledger yourself.
        </p>
      </header>
      <div className="panel row">
        <div>
          <label htmlFor="run">Run</label>
          <select id="run" value={runId} onChange={(e) => setParams({ run: e.target.value })}>
            {counted.map((r) => (
              <option key={r.run_id} value={r.run_id}>
                {r.run_id} ({r.batch})
              </option>
            ))}
          </select>
        </div>
        {run.data && (
          <div>
            <label htmlFor="case">Case</label>
            <select
              id="case"
              value={caseId}
              onChange={(e) => setParams({ run: runId, case: e.target.value })}
            >
              {run.data.cases.map((x) => (
                <option key={x.case} value={x.case}>
                  {x.case}: {x.kind}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {(manifest.loading || run.loading) && <p>Loading saved evidence…</p>}
      {(manifest.error || (run.error && !manifest.loading)) && (
        <p role="alert">Could not load evidence: {manifest.error ?? run.error}</p>
      )}
      {run.data && c && <Case run={run.data} c={c} key={`${runId}/${caseId}`} />}
    </>
  );
}

function Case({ run, c }: { run: RunJson; c: CaseRecord }) {
  const replay = useAsync(() => loadReplay(run, c), [run.run_id, c.case]);
  return (
    <>
      {replay.error && <p role="alert">Could not load raw evidence for replay: {replay.error}</p>}
      <div className="timeline">
        <ProviderStep c={c} replay={replay.data} />
        <LedgerStep c={c} replay={replay.data} receiving={run.accounts.receiving} />
        {replay.data && <DecisionStep c={c} r={replay.data} graceS={run.parameters.grace_s} />}
        <RecoveryStep c={c} run={run} />
        <Section step={5} live title="Check it yourself, live" badge={<Badge kind="live" />}>
          <p>
            Your browser can ask the public testnet directly whether these transactions exist and say what we
            claim.
          </p>
          <p className="row">
            <Link className="btn" to={`/verify?tx=${c.customer_tx.hash}`}>
              Verify the customer payment
            </Link>
            {c.recovery && (
              <Link className="btn secondary" to={`/verify?tx=${c.recovery.outbound_tx_hash}`}>
                Verify the recovery payment
              </Link>
            )}
          </p>
        </Section>
      </div>
    </>
  );
}

function ProviderStep({ c, replay }: { c: CaseRecord; replay?: Replay }) {
  const cb = replay?.provider.callbacks[0];
  const pending = c.baseline.samples.filter((s) => s.state === 'pending_sender').length;
  return (
    <Section step={1} title="What the provider said" badge={<Badge kind="fixture" />}>
      <p>
        Provider intent <span className="mono">{c.intent_id}</span> expects{' '}
        <strong>{c.expected_amount} XLM</strong> with memo <span className="mono">{c.memo}</span>.
      </p>
      <ul>
        <li>
          Provider state sampled every ~5 s after the payment:{' '}
          <strong>
            pending_sender in {pending} of {c.baseline.samples.length}
          </strong>{' '}
          samples.{' '}
          {c.baseline.recovered_within_window
            ? 'It later moved on by itself.'
            : 'It never recovered by itself.'}
        </li>
        {cb ? (
          <li>
            Status update for operation <span className="mono">{cb.operation_id}</span>:{' '}
            <strong>{cb.status}</strong> after {cb.attempts} attempt(s).
          </li>
        ) : (
          <li>No status update was attempted for this case.</li>
        )}
      </ul>
    </Section>
  );
}

function LedgerStep({ c, replay, receiving }: { c: CaseRecord; replay?: Replay; receiving: string }) {
  const toReceiving = replay?.ops.filter((o) => o.txHash === c.customer_tx.hash) ?? [];
  return (
    <Section step={2} title="What the ledger says" badge={<Badge kind="replay" />}>
      <p>
        Transaction <Hash h={c.customer_tx.hash} /> in ledger {c.customer_tx.ledger}, closed{' '}
        {c.customer_tx.closed_at}. Payments to the receiving account{' '}
        <span className="mono">{receiving.slice(0, 8)}…</span> in it:
      </p>
      <Scroll label="Ledger operations table">
        <table>
          <thead>
            <tr>
              <th>Operation</th>
              <th>Amount</th>
              <th>Memo</th>
              <th>Success</th>
            </tr>
          </thead>
          <tbody>
            {toReceiving.map((o) => (
              <tr key={o.operationId}>
                <td className="mono">{o.operationId}</td>
                <td>{amountText(o.amountStroops)}</td>
                <td className="mono">{o.memo.value || '(none)'}</td>
                <td>{o.success ? 'yes' : 'no'}</td>
              </tr>
            ))}
            {!replay && (
              <tr>
                <td colSpan={4}>Loading…</td>
              </tr>
            )}
          </tbody>
        </table>
      </Scroll>
      {c.kind === 'multiop' && (
        <p className="note">
          This one transaction carries two payments under one memo (0.5 and 0.75 XLM). Only the operation that
          equals the intent exactly may be recovered, and only for its own amount.
        </p>
      )}
    </Section>
  );
}

function DecisionStep({ c, r, graceS }: { c: CaseRecord; r: Replay; graceS: number }) {
  const [t, setT] = useState(graceS + 1);
  const at = r.closedAtMs + t * 1000;
  const live = useMemo(() => replayAt(r, at), [r, at]);
  const v = live.verdict;
  const recorded = useMemo(
    () =>
      c.shortpaid_timeline.map((e) => {
        const x = replayAt(r, Date.parse(e.at)).verdict;
        return {
          at: e.at,
          rec: e,
          now: x,
          same:
            x.classification === e.classification &&
            x.reason === e.reason &&
            x.proposal === e.proposal &&
            x.hold === e.hold,
        };
      }),
    [c, r],
  );
  const same = recorded.filter((x) => x.same).length;
  return (
    <Section step={3} title="What Shortpaid decided" badge={<Badge kind="replay" />}>
      <p>
        The real matcher is evaluated in your browser over the saved raw ledger records and the saved provider
        history. Move the slider to see the {graceS} second grace period: before it, a missed payment is only
        held.
      </p>
      <label htmlFor="t">
        Evaluate at <strong>{t} s</strong> after the ledger closed the payment (
        {new Date(at).toISOString().slice(11, 19)} UTC)
      </label>
      <input id="t" type="range" min={0} max={120} value={t} onChange={(e) => setT(Number(e.target.value))} />
      <p aria-live="polite">
        Provider says <strong>{live.provider.state}</strong>. Shortpaid says{' '}
        <strong>{v.classification}</strong>
        {v.reason ? ` (${v.reason})` : ''}
        {v.hold ? `, hold: ${v.hold}` : ''}, proposal: <strong>{v.proposal ? 'yes' : 'no'}</strong>.
      </p>
      <p className="note">{EXPLAIN[v.classification] ?? ''}</p>
      <p className="note">
        What-if times other than the recorded ones are replays, not recorded observations. Observation started{' '}
        {c.shortpaid_timeline[0]
          ? Math.round((Date.parse(c.shortpaid_timeline[0].at) - r.closedAtMs) / 1000)
          : '?'}{' '}
        s after the payment closed.
      </p>
      <details>
        <summary>
          Recorded evaluations reproduced by the replay: {same} of {recorded.length}{' '}
          <Status ok={same === recorded.length}>{same === recorded.length ? 'all match' : 'MISMATCH'}</Status>
        </summary>
        <Scroll label="Recorded and replayed evaluations">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Recorded</th>
                <th>Replayed now</th>
              </tr>
            </thead>
            <tbody>
              {recorded.map((x) => (
                <tr key={x.at}>
                  <td className="mono">{x.at.slice(11, 23)}</td>
                  <td>
                    {x.rec.classification}
                    {x.rec.proposal ? ' (proposal)' : ''}
                  </td>
                  <td>
                    {x.now.classification}
                    {x.now.proposal ? ' (proposal)' : ''} {x.same ? '✓' : '✗'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      </details>
      <p className="note">
        Provider history at the end of the run:{' '}
        {r.provider.history.map((h) => `${h.state}@v${h.version}`).join(' → ')}. State when evaluated:{' '}
        {providerAt(r.provider, at).state}.
      </p>
    </Section>
  );
}

function RecoveryStep({ c, run }: { c: CaseRecord; run: RunJson }) {
  const rec = c.recovery;
  return (
    <Section step={4} title="The one recovery, and why there is never a second">
      {!rec && (
        <p>
          <Status ok>No recovery was made</Status> for this case ({c.actual.classification}
          {c.actual.reason ? ` / ${c.actual.reason}` : ''}). That is the expected, safe outcome:{' '}
          {EXPLAIN[c.actual.classification] ?? ''}
        </p>
      )}
      {rec && (
        <>
          <ul>
            <li>
              Authorized by <strong>{rec.approved_by}</strong> at {rec.approved_at.slice(11, 19)} UTC; final
              state <strong>{rec.state}</strong>.
            </li>
            <li>
              Recovery payment: <Hash h={rec.outbound_tx_hash} />, {c.expected_amount} XLM to the recipient.
              Outbound operations found on the ledger for this obligation:{' '}
              <strong>{rec.confirmed_outbound_operations_on_chain}</strong>.
            </li>
            <li>
              Approval attempts recorded:{' '}
              {c.recovery_run?.approvals.map((a, i) => (
                <span key={i} className="mono">
                  {a.ok ? 'APPROVED' : a.denial}
                  {i < c.recovery_run!.approvals.length - 1 ? ', ' : ''}
                </span>
              ))}
            </li>
          </ul>
          {c.replay && (
            <p>
              Then we replayed it: a second approval was{' '}
              <strong>{c.replay.secondApproval.ok ? 'ACCEPTED (!)' : 'refused'}</strong>
              {c.replay.secondApproval.denial ? ` (${c.replay.secondApproval.denial})` : ''}; asking to
              execute again returned the <em>same</em> transaction hash ({c.replay.secondExecute.status});
              proposing again created nothing new (
              {String(c.replay.secondPropose.created ?? c.replay.secondPropose.error)}).
            </p>
          )}
          <Sandbox txHash={rec.outbound_tx_hash} intentId={c.intent_id} />
          <p className="note">
            Why: one database row per ledger operation (unique), a compare-and-set approval, a fenced
            execution lease, a signed transaction stored before it is sent, and a provider-side claim. Source
            of the run: <Link to={`/record/${run.run_id}`}>{run.run_id}</Link>.
          </p>
        </>
      )}
    </Section>
  );
}
