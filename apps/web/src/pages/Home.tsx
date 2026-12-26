import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, CountUp, ProofTimeline, useAsync, useReveal } from '../components.tsx';
import { loadManifest } from '../lib/evidence.ts';

function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useReveal<HTMLDivElement>();
  return (
    <div ref={ref} className={`rv ${className}`}>
      {children}
    </div>
  );
}

const HEADLINE = ['A', 'payment', 'the', 'provider', 'missed.', 'One', 'recovery.'];

export function Home() {
  const nav = useNavigate();
  const [hash, setHash] = useState('');
  const go = (e: FormEvent) => {
    e.preventDefault();
    const h = hash.trim();
    nav(h ? `/verify?tx=${encodeURIComponent(h)}` : '/verify');
  };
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
  const anchor = m.data?.anchor_runs?.at(-1);

  return (
    <>
      <section className="hero-top">
        <div className="blobs" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <span className="chip in-up">
          <span className="dot" aria-hidden="true" /> Stellar Hacks: Full Orbit · testnet
        </span>
        <h1>
          {HEADLINE.map((w) => (
            <span key={w}>
              <span className="w">{w}</span>{' '}
            </span>
          ))}
          <span className="w">
            <mark>Never two.</mark>
          </span>
        </h1>
        <div className="hero-row">
          <div>
            <p className="lead in-up d2">
              A customer pays on Stellar. The payment company&apos;s record still says &ldquo;waiting&rdquo;,
              so its team is about to send the payout by hand. Shortpaid checks the public ledger first, and
              then lets one operator send <strong>one payout</strong>. If the amount is wrong, or the customer
              has already been paid, it stops and says why.
            </p>
            <p className="row cta-row in-up d3">
              <Link className="btn" to="/live">
                Try it live →
              </Link>
              <Link className="btn secondary" to="/watch">
                ▶ Watch the 2-minute film
              </Link>
            </p>
            <p className="note in-up d3">
              No wallet, no sign-in. It runs on Stellar Testnet with test money and takes under a minute.
            </p>
          </div>
          <form className="hash-bar in-up d3" onSubmit={go}>
            <label htmlFor="home-hash">Got a transaction hash? Check it on testnet</label>
            <div className="in">
              <input
                id="home-hash"
                value={hash}
                onChange={(e) => setHash(e.target.value)}
                placeholder="paste 64 hex characters"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit">Verify →</button>
            </div>
          </form>
        </div>
        <ol className="story in-up d3" aria-label="The claim in five steps, each with its proof">
          <li>
            <b>A payment exists on Stellar.</b> <Link to="/verify">Read it on testnet yourself</Link>
          </li>
          <li>
            <b>The provider&apos;s record doesn&apos;t show it.</b>{' '}
            <Link to="/provider">Seen at SDF&apos;s real test anchor</Link>
          </li>
          <li>
            <b>Shortpaid finds the gap.</b> <Link to="/demo">Replay the decision</Link>
          </li>
          <li>
            <b>Two operators approve; one payout is sent.</b> <Link to="/live?case=missed">Run it live</Link>
          </li>
          <li>
            <b>Already paid? It stops.</b> <Link to="/live?case=already-paid">Run it live</Link>
          </li>
        </ol>
        <Reveal className="pt-wrap">
          <ProofTimeline />
        </Reveal>
      </section>

      <Reveal className="section-head">
        <span className="eyebrow">01 · What the live runs show</span>
      </Reveal>
      {m.loading && <p>Loading the saved evidence manifest…</p>}
      {m.error && <p role="alert">Could not load evidence: {m.error}</p>}
      {m.data && (
        <Reveal>
          <p className="statement">
            On the public testnet, Shortpaid flagged{' '}
            <span className="stat">
              <CountUp value={tp} />/{eligible}
            </span>{' '}
            missed payments, wrongly proposed{' '}
            <span className="stat warm">
              <CountUp value={fp} />/{healthy}
            </span>{' '}
            healthy ones, made{' '}
            <span className="stat warm">
              <CountUp value={dup} />
            </span>{' '}
            duplicate payouts in {rec} recoveries, and caught{' '}
            <span className="stat">{mut ? `${mut.caught}/${mut.mutants}` : 'n/a'}</span> deliberately broken
            safety guards.
          </p>
          <p className="note">
            <Badge kind="fixture" /> Small finite sample ({sum((r) => r.summary.cases)} live cases in{' '}
            {counted.length} counted runs), one developer, expected values written by the same author as the
            code. These numbers show the mechanism works end to end; they say nothing about prevalence,
            production safety or adoption.
          </p>
          {anchor && (
            <p className="statement small">
              Against SDF&apos;s <Link to="/provider">real testnet anchor</Link>, which we don&apos;t control:{' '}
              <span className="stat">
                {anchor.metrics.healthy_untouched}/{anchor.metrics.healthy_cases}
              </span>{' '}
              healthy payments left alone,{' '}
              <span className="stat warm">{anchor.metrics.refused_for_review}</span> records that didn&apos;t
              reflect money on the ledger sent to review,{' '}
              <span className="stat warm">{anchor.metrics.proposals}</span> guesses.
            </p>
          )}
        </Reveal>
      )}

      <div className="split section-head">
        <div className="sticky">
          <span className="eyebrow">02 · How it works</span>
          <h2 className="big-h">Four steps. One payout at most.</h2>
          <Reveal className="print">
            <aside className="term" aria-label="Shape of one recovery, illustrative">
              <div className="term-bar">recovery.log · testnet · illustrative</div>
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
          </Reveal>
        </div>
        <div className="how">
          <Reveal>
            <h3>See the ledger</h3>
            <p>
              Shortpaid reads the receiving account&apos;s payments straight from Horizon, independent of
              whatever the provider says.
            </p>
          </Reveal>
          <Reveal>
            <h3>Match exactly</h3>
            <p>
              Network, destination, asset, exact amount in stroops, memo and time window must all match.
              Anything close-but-not-exact goes to human review, never to recovery.
            </p>
          </Reveal>
          <Reveal>
            <h3>Propose after 30 s</h3>
            <p>
              If the provider&apos;s record still hasn&apos;t moved when the waiting period ends, and the
              customer has not been paid the same amount already, a proposal appears for an operator.
            </p>
          </Reveal>
          <Reveal>
            <h3>Recover once</h3>
            <p>
              One operator approves once. The signed transaction is stored before it is sent; replays, double
              clicks and a second operator are refused with a recorded reason.
            </p>
          </Reveal>
        </div>
      </div>

      <div className="section-head">
        <span className="eyebrow">03 · Who it is for</span>
      </div>
      <Reveal className="limits">
        <p className="statement small">
          The anchor or payout company that sends the payouts. When its own payment watcher or status update
          misses a deposit, its team has to work out by hand whether it is safe to pay. Wallets can use the
          read-only mode to see the same evidence without sending anything.
        </p>
      </Reveal>

      <div className="section-head">
        <span className="eyebrow">04 · Check it without trusting us</span>
      </div>
      <Reveal className="rows">
        <Link className="rowlink" to="/demo">
          <h3>
            Replay the decision <Badge kind="replay" />
          </h3>
          <p>
            The real matcher runs in your browser over saved raw ledger records. Slide past 30 s and watch the
            missed payment become a proposal.
          </p>
          <span className="go" aria-hidden="true">
            →
          </span>
        </Link>
        <Link className="rowlink" to="/verify">
          <h3>
            Read the ledger yourself <Badge kind="live" />
          </h3>
          <p>Paste any hash. Your browser asks the public testnet directly and compares it to our claim.</p>
          <span className="go" aria-hidden="true">
            →
          </span>
        </Link>
        <Link className="rowlink" to="/record">
          <h3>Browse every run</h3>
          <p>
            Batches, cases, operator probes, the crash-and-restart run and the append-only audit log, with
            downloads.
          </p>
          <span className="go" aria-hidden="true">
            →
          </span>
        </Link>
      </Reveal>

      <div className="section-head">
        <span className="eyebrow">05 · Straight talk</span>
      </div>
      <Reveal className="limits">
        <ul>
          <li>
            The promise is <strong>at most one Shortpaid payout per customer payment</strong>. It needs one
            running copy per payout account, or a provider that refuses a second claim.
          </li>
          <li>
            Payouts run only with a test provider we wrote. SDF&apos;s real test anchor is only read:
            Shortpaid never acts on it.
          </li>
          <li>
            Not cash or bank delivery: the payout is testnet XLM standing in for one. Shortpaid cannot see a
            payout made by bank, or for a different amount.
          </li>
          <li>Not on mainnet, not holding anyone&apos;s money, not production-hardened.</li>
        </ul>
      </Reveal>
    </>
  );
}
