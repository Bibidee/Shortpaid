import { Link } from 'react-router-dom';
import { Badge, Section, useAsync } from '../components.tsx';
import { loadManifest } from '../lib/evidence.ts';

export function Home() {
  const m = useAsync(loadManifest, []);
  const counted = m.data?.runs.filter((r) => r.counted) ?? [];
  const sum = (f: (r: (typeof counted)[number]) => number) => counted.reduce((a, r) => a + f(r), 0);
  return (
    <>
      <div className="hero">
        <div>
          <span className="eyebrow">Stellar testnet · recovery with a lock on it</span>
          <h1>
            A payment the provider missed. One recovery. <em>Never two.</em>
          </h1>
          <p className="lead">
            Shortpaid spots a real Stellar <strong>testnet</strong> payment that a provider&apos;s callback
            never reported, proves it from the public ledger, and lets one authorized operator run{' '}
            <strong>exactly one</strong> recovery. Replays, double clicks and two operators racing cannot
            produce a second payout, and the reason is shown.
          </p>
          <p className="row">
            <Link className="btn" to="/demo">
              Start the 5-step walkthrough
            </Link>
            <Link className="btn secondary" to="/verify">
              Verify a transaction yourself
            </Link>
          </p>
          <p className="foot">No wallet · no sign-in · read-only</p>
        </div>
        <aside className="receipt" aria-label="The protocol in four lines">
          <h2>Shape of one recovery</h2>
          <ol>
            <li>
              <span className="t">T+0 s</span>
              <span>Payment lands on the ledger</span>
              <span className="ok">✓</span>
            </li>
            <li>
              <span className="t">T+30 s</span>
              <span>Provider still says pending, grace over, flagged</span>
              <span className="no">!</span>
            </li>
            <li>
              <span className="t">approve</span>
              <span>One operator, one recovery transaction</span>
              <span className="ok">✓</span>
            </li>
            <li>
              <span className="t">replay</span>
              <span>Second approval refused, reason recorded</span>
              <span className="no">✗</span>
            </li>
          </ol>
          <p className="tot">
            <span>Payouts per obligation</span>
            <span>1</span>
          </p>
        </aside>
      </div>

      <div className="section-head">
        <span className="eyebrow">Recorded results</span>
        <h2>What the live testnet runs show</h2>
      </div>
      {m.loading && <p>Loading the saved evidence manifest…</p>}
      {m.error && <p role="alert">Could not load evidence: {m.error}</p>}
      {m.data && (
        <>
          <div className="grid">
            <div className="stat good">
              {sum((r) => r.summary.detection_tp)} / {sum((r) => r.summary.eligible_missed)}
              <small>missed payments flagged (counted runs)</small>
            </div>
            <div className="stat good">
              {sum((r) => r.summary.healthy_false_proposals)} / {sum((r) => r.summary.healthy_controls)}
              <small>healthy payments wrongly proposed</small>
            </div>
            <div className="stat good">
              {sum((r) => r.summary.duplicate_payouts)} duplicates
              <small>among {sum((r) => r.summary.recoveries_confirmed)} confirmed recoveries</small>
            </div>
            <div className="stat">
              {m.data.mutation ? `${m.data.mutation.caught}/${m.data.mutation.mutants}` : 'n/a'}
              <small>deliberately broken safety guards caught by tests</small>
            </div>
          </div>
          <p className="note">
            <Badge kind="fixture" /> Small finite sample ({sum((r) => r.summary.cases)} live cases in{' '}
            {counted.length} counted runs), one developer, expected values written by the same author as the
            code. These numbers show the mechanism works end to end; they say nothing about prevalence,
            production safety or adoption.
          </p>
        </>
      )}

      <div className="section-head">
        <span className="eyebrow">No wallet needed</span>
        <h2>Check it without trusting us</h2>
      </div>
      <div className="cols">
        <Section title="Replay the decision" badge={<Badge kind="replay" />}>
          <p>
            The real matcher runs in your browser over saved raw ledger records. It flags the missed payment
            only after the 30 s grace, and leaves healthy ones alone.
          </p>
          <Link to="/demo">Open the walkthrough →</Link>
        </Section>
        <Section title="Read the ledger yourself" badge={<Badge kind="live" />}>
          <p>
            Paste any transaction hash. Your browser asks the public testnet directly and compares what it
            finds to what we claim.
          </p>
          <Link to="/verify">Verify a transaction →</Link>
        </Section>
        <Section title="Browse every run">
          <p>
            All batches, cases, operator probes, the crash-and-restart run and the append-only audit log, with
            downloads.
          </p>
          <Link to="/record">Open the record →</Link>
        </Section>
      </div>

      <Section title="What this is not">
        <ul>
          <li>Not an official Stellar Anchor Platform run: the provider is a fixture we control.</li>
          <li>Not fiat or bank delivery: the recovery is a testnet XLM payment standing in for a payout.</li>
          <li>Not on mainnet, not holding anyone&apos;s money, not production-hardened.</li>
        </ul>
      </Section>
    </>
  );
}
