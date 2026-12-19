import { Link } from 'react-router-dom';
import { Badge, Meter, Orbit, Section, Ticker, useAsync } from '../components.tsx';
import { loadManifest } from '../lib/evidence.ts';

export function Home() {
  const m = useAsync(loadManifest, []);
  const counted = m.data?.runs.filter((r) => r.counted) ?? [];
  const sum = (f: (r: (typeof counted)[number]) => number) => counted.reduce((a, r) => a + f(r), 0);
  const tp = sum((r) => r.summary.detection_tp);
  const eligible = sum((r) => r.summary.eligible_missed);
  const fp = sum((r) => r.summary.healthy_false_proposals);
  const healthy = sum((r) => r.summary.healthy_controls);
  const dup = sum((r) => r.summary.duplicate_payouts);
  const rec = sum((r) => r.summary.recoveries_confirmed);
  const mut = m.data?.mutation;
  const crash = m.data?.crash_runs[m.data.crash_runs.length - 1];
  const ticker = m.data
    ? [
        `${tp}/${eligible} missed payments flagged`,
        `${dup} duplicate payouts in ${rec} recoveries`,
        `${fp}/${healthy} healthy payments wrongly proposed`,
        mut ? `${mut.caught}/${mut.mutants} broken guards caught` : '',
        crash
          ? `${crash.cases.length} process kills, ${crash.total_payout_payments_on_chain} payouts on chain`
          : '',
        'Stellar testnet only',
        'No wallet needed',
      ].filter(Boolean)
    : [];
  return (
    <>
      <div className="hero">
        <div>
          <span className="chip in-up">
            <span className="dot" aria-hidden="true" /> Stellar Hacks: Full Orbit
          </span>
          <h1 className="in-up d1">
            A payment the provider missed. One recovery. <mark>Never two.</mark>
          </h1>
          <p className="lead in-up d2">
            Shortpaid spots a real Stellar <strong>testnet</strong> payment that a provider&apos;s callback
            never reported, proves it from the public ledger, and lets one authorized operator run{' '}
            <strong>exactly one</strong> recovery. Replays, double clicks and two operators racing cannot
            produce a second payout, and the reason is shown.
          </p>
          <p className="row in-up d3">
            <Link className="btn" to="/demo">
              Start the 5-step walkthrough →
            </Link>
            <Link className="btn secondary" to="/verify">
              Verify a transaction yourself
            </Link>
          </p>
          <p className="foot">No wallet · No sign-in · Read-only</p>
        </div>
        <div className="orbit-wrap">
          <Orbit />
        </div>
      </div>

      {ticker.length > 0 && <Ticker items={ticker} />}

      <div className="section-head">
        <span className="eyebrow">Recorded results</span>
        <h2>Real testnet runs. Real hashes. Zero duplicates.</h2>
      </div>
      {m.loading && <p>Loading the saved evidence manifest…</p>}
      {m.error && <p role="alert">Could not load evidence: {m.error}</p>}
      {m.data && (
        <>
          <div className="grid">
            <div className="stat good">
              <span className="n">
                {tp}/{eligible}
              </span>
              <small>missed payments flagged (counted runs)</small>
              <Meter on={tp} total={eligible} />
            </div>
            <div className="stat">
              {fp}/{healthy}
              <small>healthy payments wrongly proposed</small>
              <Meter on={fp} total={healthy} bad />
            </div>
            <div className="stat">
              {dup}
              <small>duplicate payouts among {rec} confirmed recoveries</small>
              <Meter on={dup} total={rec} bad />
            </div>
            <div className="stat good">
              <span className="n">{mut ? `${mut.caught}/${mut.mutants}` : 'n/a'}</span>
              <small>deliberately broken safety guards caught by tests</small>
              {mut && <Meter on={mut.caught} total={mut.mutants} />}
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
        <span className="eyebrow">How it works</span>
        <h2>Four steps, exactly one payout</h2>
      </div>
      <div className="split">
        <div className="how">
          <div>
            <h3>See the ledger</h3>
            <p>Reads the receiving account&apos;s payments from Horizon, independent of the provider.</p>
          </div>
          <div>
            <h3>Match exactly</h3>
            <p>Amount, asset, memo and window must all match. Anything ambiguous goes to review.</p>
          </div>
          <div>
            <h3>Propose after 30 s</h3>
            <p>If the provider is still silent after the grace period, a reviewable proposal appears.</p>
          </div>
          <div>
            <h3>Recover once</h3>
            <p>One operator approves once. The signed transaction is stored first; replays are refused.</p>
          </div>
        </div>
        <aside className="term" aria-label="Shape of one recovery, illustrative">
          <div className="term-bar">
            <i />
            <i />
            <i />
            <span>recovery.log · testnet · illustrative</span>
          </div>
          <ol>
            <li>
              <span className="t">T+0 s</span>
              <span>
                <span className="g">ledger</span> payment lands, success
              </span>
            </li>
            <li>
              <span className="t">T+0 s</span>
              <span>
                <span className="k">provider</span> still says pending_sender
              </span>
            </li>
            <li>
              <span className="t">T+30 s</span>
              <span>
                <span className="g">shortpaid</span> grace over → MATCHED, proposal
              </span>
            </li>
            <li>
              <span className="t">approve</span>
              <span>
                <span className="g">operator-A</span> APPROVED → FINAL_CONFIRMED
              </span>
            </li>
            <li>
              <span className="t">replay</span>
              <span>
                <span className="r">operator-B</span> DENIED · ALREADY_RECOVERED
              </span>
            </li>
          </ol>
          <div className="term-foot">
            <span>
              payouts per obligation <span className="cursor" aria-hidden="true" />
            </span>
            <b>1</b>
          </div>
        </aside>
      </div>

      <div className="section-head">
        <span className="eyebrow">No wallet needed</span>
        <h2>Check it without trusting us</h2>
      </div>
      <div className="cols">
        <Section title="Replay the decision" badge={<Badge kind="replay" />} hover>
          <p>
            The real matcher runs in your browser over saved raw ledger records. It flags the missed payment
            only after the 30 s grace, and leaves healthy ones alone.
          </p>
          <Link to="/demo">Open the walkthrough →</Link>
        </Section>
        <Section title="Read the ledger yourself" badge={<Badge kind="live" />} hover>
          <p>
            Paste any transaction hash. Your browser asks the public testnet directly and compares what it
            finds to what we claim.
          </p>
          <Link to="/verify">Verify a transaction →</Link>
        </Section>
        <Section title="Browse every run" hover>
          <p>
            All batches, cases, operator probes, the crash-and-restart run and the append-only audit log, with
            downloads.
          </p>
          <Link to="/record">Open the record →</Link>
        </Section>
      </div>

      <div className="section-head">
        <span className="eyebrow">Straight talk</span>
        <h2>What this is not</h2>
      </div>
      <Section title="Limits we state up front" warn>
        <ul>
          <li>Not an official Stellar Anchor Platform run: the provider is a fixture we control.</li>
          <li>Not fiat or bank delivery: the recovery is a testnet XLM payment standing in for a payout.</li>
          <li>Not on mainnet, not holding anyone&apos;s money, not production-hardened.</li>
        </ul>
      </Section>
    </>
  );
}
