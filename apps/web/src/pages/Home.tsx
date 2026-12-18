import { Link } from 'react-router-dom';
import { Badge, Section, useAsync } from '../components.tsx';
import { loadManifest } from '../lib/evidence.ts';

export function Home() {
  const m = useAsync(loadManifest, []);
  const counted = m.data?.runs.filter((r) => r.counted) ?? [];
  const sum = (f: (r: (typeof counted)[number]) => number) => counted.reduce((a, r) => a + f(r), 0);
  return (
    <>
      <h1>A payment the provider missed. One recovery. Never two.</h1>
      <p>
        Shortpaid watches a real Stellar <strong>testnet</strong> payment that a provider&apos;s callback
        never reported, proves from the public ledger that it happened, shows a reviewable proposal, and lets
        one authorized operator run <strong>exactly one</strong> recovery. Replays, double clicks and two
        operators racing cannot produce a second payout, and the reason is shown.
      </p>
      <p className="row">
        <Link className="btn" to="/demo">
          Start the 5-step walkthrough
        </Link>
        <Link className="btn secondary" to="/verify">
          Verify a transaction yourself
        </Link>
        <Link className="btn secondary" to="/record">
          Browse the recorded runs
        </Link>
      </p>

      <Section title="What you can check without any wallet" badge={<Badge kind="replay" />}>
        <ol>
          <li>
            The provider fixture said &ldquo;pending&rdquo; for 90 seconds while the ledger already held the
            payment.
          </li>
          <li>
            The real matcher, running in your browser on saved raw ledger data, flags it only after the 30 s
            grace.
          </li>
          <li>
            The recovery is one transaction on testnet; the second approval is refused with a recorded reason.
          </li>
          <li>You can re-read every transaction straight from Horizon and compare it to what we claim.</li>
        </ol>
      </Section>

      <Section title="Recorded results so far" badge={<Badge kind="fixture" />}>
        {m.loading && <p>Loading the saved evidence manifest…</p>}
        {m.error && <p role="alert">Could not load evidence: {m.error}</p>}
        {m.data && (
          <>
            <div className="grid">
              <div className="stat">
                {sum((r) => r.summary.detection_tp)} / {sum((r) => r.summary.eligible_missed)}
                <small>missed payments flagged (counted runs)</small>
              </div>
              <div className="stat">
                {sum((r) => r.summary.healthy_false_proposals)} / {sum((r) => r.summary.healthy_controls)}
                <small>healthy payments wrongly proposed</small>
              </div>
              <div className="stat">
                {sum((r) => r.summary.duplicate_payouts)} duplicates
                <small>among {sum((r) => r.summary.recoveries_confirmed)} confirmed recoveries</small>
              </div>
              <div className="stat">
                {m.data.mutation ? `${m.data.mutation.caught}/${m.data.mutation.mutants}` : 'n/a'}
                <small>deliberately broken safety guards caught by tests</small>
              </div>
            </div>
            <p className="note">
              Small finite sample ({sum((r) => r.summary.cases)} live cases in {counted.length} counted runs),
              one developer, expected values written by the same author as the code. These numbers show the
              mechanism works end to end; they say nothing about prevalence, production safety or adoption.
            </p>
          </>
        )}
      </Section>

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
