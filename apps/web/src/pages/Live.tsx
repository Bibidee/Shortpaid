import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge } from '../components.tsx';
import {
  NotStarted,
  accountPage,
  isOver,
  loadRun,
  paymentsFrom,
  saveRun,
  savedRun,
  startRun,
  txPage,
  type LiveCase,
  type LiveEvent,
  type StoredRun,
} from '../lib/live-run.ts';

type Of<T extends LiveEvent['type']> = Extract<LiveEvent, { type: T }>;

const CASES: { id: LiveCase; title: string; text: string; expect: string }[] = [
  {
    id: 'missed',
    title: 'The provider missed the payment',
    text: 'The customer paid. The provider’s record never noticed. Two operators approve at the same moment.',
    expect: 'One payout, not two',
  },
  {
    id: 'wrong-amount',
    title: 'The customer paid the wrong amount',
    text: 'The request was for 2 XLM. The customer sends 1.5 XLM.',
    expect: 'No payout. A person decides',
  },
  {
    id: 'already-paid',
    title: 'The provider already paid',
    text: 'The provider paid the customer but forgot to update its record, so the record asks for a second payout.',
    expect: 'No payout. The earlier one is shown',
  },
];
const ROLES: Record<string, string> = {
  customer: 'The customer, who pays',
  deposit: 'The provider’s account for incoming payments',
  recipient: 'The customer’s account for the payout',
  payout: 'Shortpaid’s payout account',
  'provider-payout': 'The provider’s own payout account',
};
const isCase = (v: string | null): v is LiveCase => CASES.some((c) => c.id === v);
const shortKey = (k: string) => `${k.slice(0, 6)}…${k.slice(-4)}`;
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false });

function TxLink({ tx }: { tx: { label: string; hash: string } }) {
  return (
    <a className="lv-tx" href={txPage(tx.hash)} target="_blank" rel="noreferrer noopener" title={tx.hash}>
      {tx.label} <span className="mono">{tx.hash.slice(0, 8)}…</span> ↗
    </a>
  );
}

/** Seconds left, counted against the ledger time of the customer's payment. */
function Countdown({ e, running }: { e: Of<'countdown'>; running: boolean }) {
  const [now, setNow] = useState(Date.now());
  const until = Date.parse(e.until);
  const left = running ? Math.min(e.seconds, Math.max(0, Math.ceil((until - now) / 1000))) : 0;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [running]);
  return (
    <li className={left > 0 ? 'lv-wait on' : 'lv-wait'}>
      <b className="lv-count" aria-hidden="true">
        {left}
      </b>
      <div>
        <strong>{left > 0 ? 'Waiting for the provider to catch up' : 'The 30-second wait is over'}</strong>
        <p>
          {e.seconds} seconds from the moment the payment landed. This is the product’s normal waiting period.
        </p>
        <progress max={e.seconds} value={e.seconds - left} aria-label="Waiting period" />
      </div>
    </li>
  );
}

function Operators({ e }: { e: Of<'operators'> }) {
  return (
    <li className="lv-ops">
      <strong>{e.title}</strong>
      <div className="lv-pair">
        {e.results.map((r) => (
          <div key={r.name} className={r.accepted ? 'lv-op yes' : r.tx ? 'lv-op same' : 'lv-op no'}>
            <span className="lv-op-name">{r.name}</span>
            <b>{r.accepted ? 'Approved' : r.tx ? 'Same payout' : 'Refused'}</b>
            <p>{r.text}</p>
            {r.tx && <TxLink tx={r.tx} />}
            <code>{r.code}</code>
          </div>
        ))}
      </div>
    </li>
  );
}

function Step({ e, running }: { e: Of<'step'>; running: boolean }) {
  const state = e.state === 'doing' && !running ? 'cut' : e.state;
  const mark = { doing: '', done: '✓', refused: '✕', stopped: '■', cut: '?' }[state];
  return (
    <li className={`lv-step ${state}`}>
      <span className="lv-mark" aria-hidden="true">
        {mark}
      </span>
      <div>
        <strong>{e.title}</strong>
        {e.detail && <p>{e.detail}</p>}
        {e.tx && <TxLink tx={e.tx} />}
      </div>
      <time dateTime={e.at}>{clock(e.at)}</time>
    </li>
  );
}

function Receipt({ e }: { e: Of<'result'> }) {
  const url = useMemo(
    () => URL.createObjectURL(new Blob([JSON.stringify(e.receipt)], { type: 'application/json' })),
    [e.receipt],
  );
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <div className="lv-receipt">
      <h3>Check the receipt without us</h3>
      <p>
        <a className="btn secondary" href={url} download="receipt.json">
          Download the signed receipt
        </a>
      </p>
      <p>Then run the verifier we published on npm. It reads Stellar Testnet itself. It needs Node 22.</p>
      <pre tabIndex={0}>
        <code>
          npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json \{'\n'} --issuer-key {e.issuerKey}{' '}
          \{'\n'} --provider-key {e.providerKey}
        </code>
      </pre>
    </div>
  );
}

const HEAD: Record<Of<'result'>['outcome'], string> = {
  'one-payout': 'The customer was paid once.',
  'sent-to-a-person': 'Nothing was paid. A person decides.',
  'already-paid': 'Shortpaid stopped. Nobody was paid twice.',
};

function Result({ e }: { e: Of<'result'> }) {
  return (
    <section className="lv-result" aria-label="Result">
      <div className="lv-big">
        <b>{e.payoutsOnLedger}</b>
        <span>
          {e.payoutsOnLedger === 1 ? 'payout' : 'payouts'} from Shortpaid’s account, counted on the ledger
        </span>
      </div>
      <div>
        <h2>{HEAD[e.outcome]}</h2>
        <p>{e.reason}</p>
        {e.payout && (
          <p>
            <TxLink tx={e.payout} />
          </p>
        )}
        {e.earlier && (
          <p>
            The earlier payment: {e.earlier.amount} from {shortKey(e.earlier.from)} at {clock(e.earlier.at)}.{' '}
            <TxLink tx={e.earlier.tx} />
          </p>
        )}
        <p>
          <a href={accountPage(e.payoutAccount)} target="_blank" rel="noreferrer noopener">
            Count the payouts yourself on a public explorer ↗
          </a>
        </p>
      </div>
    </section>
  );
}

function SavedLink({ which }: { which: LiveCase }) {
  return (
    <a className="btn secondary" href={`/live?saved=${which}`}>
      See a saved run of this case
    </a>
  );
}

/** The page was reloaded, or the connection dropped, before the run said how it ended: ask the ledger. */
function CutOff({ run, events }: { run: StoredRun; events: LiveEvent[] }) {
  const payout = events
    .find((e): e is Of<'start'> => e.type === 'start')
    ?.accounts.find((a) => a.role === 'payout')?.address;
  const [sent, setSent] = useState<string[] | null | undefined>(undefined);
  const [age, setAge] = useState(Date.now() - run.pressedAt);
  const settled = age > 120_000;
  useEffect(() => {
    if (!payout) return;
    let on = true;
    const read = () => {
      void paymentsFrom(payout).then((r) => on && setSent(r));
      setAge(Date.now() - run.pressedAt);
    };
    read();
    const t = setInterval(() => (Date.now() - run.pressedAt > 130_000 ? clearInterval(t) : read()), 5000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [payout, run.pressedAt]);
  return (
    <section className="lv-note" role="status">
      <h2>This page lost touch with the run</h2>
      <p>
        That happens when the page is reloaded or the connection drops. The run finishes on the server by
        itself. It is never started a second time, so a reload cannot cause a second payout.
      </p>
      {!payout && <p>The run had not reached the ledger yet. You can start a new one.</p>}
      {payout && sent === undefined && <p>Reading the payout account from Stellar Testnet…</p>}
      {payout && sent === null && <p>Stellar Testnet could not be read just now. Trying again.</p>}
      {payout && sent && (
        <p>
          Read from the ledger just now: Shortpaid’s payout account has sent{' '}
          <strong>
            {sent.length} {sent.length === 1 ? 'payout' : 'payouts'}
          </strong>
          {settled ? '.' : ' so far.'}{' '}
          {sent.map((h) => (
            <TxLink key={h} tx={{ label: 'payout', hash: h }} />
          ))}
        </p>
      )}
    </section>
  );
}

export function Live() {
  const [params, setParams] = useSearchParams();
  const saved = params.get('saved');
  const [stored] = useState(() => (isCase(saved) ? null : loadRun()));
  const [which, setWhich] = useState<LiveCase>(
    isCase(saved)
      ? saved
      : isCase(params.get('case'))
        ? (params.get('case') as LiveCase)
        : (stored?.case ?? 'missed'),
  );
  const [run, setRun] = useState<StoredRun | null>(stored);
  const [running, setRunning] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [mode, setMode] = useState<'live' | 'restored' | 'saved'>(stored ? 'restored' : 'live');
  const panel = useRef<HTMLDivElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    if (!isCase(saved)) return;
    let on = true;
    savedRun(saved).then(
      (events) => {
        if (!on) return;
        setMode('saved');
        setWhich(saved);
        setRun({ case: saved, pressedAt: 0, events });
      },
      () => on && setRefused('The saved run could not be loaded.'),
    );
    return () => {
      on = false;
    };
  }, [saved]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);

  const events = run?.events ?? [];
  // keep the newest step in view, unless the reader has scrolled away from it
  useEffect(() => {
    const el = tail.current;
    if (!running || !el) return;
    const bottom = el.getBoundingClientRect().top;
    if (bottom > window.innerHeight && bottom < window.innerHeight + 420) el.scrollIntoView({ block: 'end' });
  }, [events.length, running]);

  const go = async () => {
    const current: StoredRun = { case: which, pressedAt: Date.now(), events: [] };
    if (saved) setParams({}, { replace: true });
    setMode('live');
    setRefused(null);
    setRunning(true);
    setRun(current);
    saveRun(current);
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'start' }));
    let got = 0;
    try {
      await startRun(which, (e) => {
        got++;
        current.events = [...current.events, e];
        saveRun(current);
        setRun({ ...current });
      });
    } catch (e) {
      if (e instanceof NotStarted || got === 0) {
        setRefused(
          e instanceof NotStarted
            ? e.message
            : 'The server could not be reached. Check your connection and try again.',
        );
        setRun(null);
        saveRun(null);
      }
    } finally {
      setRunning(false);
    }
  };

  // a later step with the same id replaces the earlier one, in its first position
  const shown = useMemo(() => {
    const at = new Map<string, number>();
    const out: LiveEvent[] = [];
    for (const e of events) {
      if (e.type === 'step') {
        const i = at.get(e.id);
        if (i !== undefined) {
          out[i] = e;
          continue;
        }
        at.set(e.id, out.length);
      }
      if (e.type === 'step' || e.type === 'operators' || e.type === 'countdown') out.push(e);
    }
    return out;
  }, [events]);
  const start = events.find((e): e is Of<'start'> => e.type === 'start');
  const result = events.find((e): e is Of<'result'> => e.type === 'result');
  const down = events.find((e): e is Of<'unavailable'> => e.type === 'unavailable');
  const failed = events.find((e): e is Of<'failed'> => e.type === 'failed');
  const cut = run !== null && !running && !isOver(events);
  const seconds = run && running ? Math.floor((Date.now() - run.pressedAt) / 1000) : 0;

  return (
    <>
      <header className="page-head">
        <span className="eyebrow">Real product · Stellar Testnet · no wallet · no sign-in</span>
        <h1>Try to make it pay twice.</h1>
        <p className="lead">
          Pick what went wrong and press the button. Shortpaid runs for real, with new test accounts and test
          money. A run takes under a minute.
        </p>
      </header>

      <form
        className="lv-pick"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <fieldset disabled={running}>
          <legend>What went wrong?</legend>
          <div className="lv-cases">
            {CASES.map((c) => (
              <label key={c.id} className={which === c.id ? 'lv-case on' : 'lv-case'}>
                <input
                  type="radio"
                  name="case"
                  value={c.id}
                  checked={which === c.id}
                  onChange={() => setWhich(c.id)}
                />
                <strong>{c.title}</strong>
                <span>{c.text}</span>
                <em>Expect: {c.expect}</em>
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" className="lv-go" disabled={running}>
          {running ? `Running on Testnet… ${seconds} s` : 'Run it on Stellar Testnet'}
        </button>
        {refused && (
          <p role="alert" className="lv-refused">
            {refused}
          </p>
        )}
      </form>

      <div ref={panel} className="lv-anchor" />
      {run && (shown.length > 0 || running) && (
        <section className="lv-run" aria-label="The run, step by step">
          <div className="lv-run-head">
            <h2>{CASES.find((c) => c.id === run.case)?.title}</h2>
            <Badge kind={mode === 'saved' ? 'saved' : 'run'} />
          </div>
          {mode === 'saved' && start && (
            <p className="note">
              This is a recording of a real run from {new Date(start.startedAt).toUTCString()}. Every link
              below still works.
            </p>
          )}
          {mode === 'restored' && !cut && !running && (
            <p className="note">This is the last run from this tab. Press the button for a new one.</p>
          )}
          <ol className="lv-steps" aria-live="polite">
            {shown.map((e, i) =>
              e.type === 'step' ? (
                <Step key={e.id} e={e} running={running} />
              ) : e.type === 'countdown' ? (
                <Countdown key="countdown" e={e} running={running} />
              ) : e.type === 'operators' ? (
                <Operators key={e.id} e={e} />
              ) : (
                <li key={i} />
              ),
            )}
          </ol>
          {start && (
            <details className="lv-accounts">
              <summary>The {start.accounts.length} Testnet accounts made for this run</summary>
              <ul>
                {start.accounts.map((a) => (
                  <li key={a.address}>
                    {ROLES[a.role]}:{' '}
                    <a
                      href={accountPage(a.address)}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="mono"
                    >
                      {shortKey(a.address)}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {result && <Result e={result} />}
      {result?.receipt !== undefined && result.issuerKey && <Receipt e={result} />}
      {down && run && (
        <section className="lv-note" role="alert">
          <h2>{down.service} is not answering</h2>
          <p>
            This page needs {down.service}, a public service we do not run. It is down or too slow right now,
            so this run stopped.{' '}
            {down.payoutPossible
              ? 'A payout may already have been sent. Shortpaid never sends a second one to find out.'
              : 'No payout was sent.'}
          </p>
          <p>
            <SavedLink which={run.case} />
          </p>
          <p className="note">What it said: {down.detail}</p>
        </section>
      )}
      {failed && run && (
        <section className="lv-note" role="alert">
          <h2>The run stopped early</h2>
          <p>
            {failed.payoutPossible
              ? 'A payout may already have been sent. Shortpaid never sends a second one to find out.'
              : 'No payout was sent.'}{' '}
            You can try again, or look at a saved run.
          </p>
          <p>
            <SavedLink which={run.case} />
          </p>
          <p className="note">The reason: {failed.detail}</p>
        </section>
      )}
      {cut && run && mode !== 'saved' && events.length > 0 && <CutOff run={run} events={events} />}
      {cut && run && mode !== 'saved' && events.length === 0 && !refused && (
        <p className="note">The last run in this tab was interrupted before it began.</p>
      )}
      <div ref={tail} />

      <section className="lv-honest">
        <h2>What is real here</h2>
        <ul>
          <li>
            <strong>Real:</strong> the accounts, the payments, the two approvals and the refusals. It is the
            same code as in the repository, and each operator has a separate database connection.
          </li>
          <li>
            <strong>Ours:</strong> the provider. We wrote it, and we make its status update fail on purpose.
            It is not a real anchor.
          </li>
          <li>
            <strong>Stand-in:</strong> test XLM takes the place of the payout. No real money moves, and at
            most 2 XLM is sent at a time.
          </li>
        </ul>
      </section>
    </>
  );
}
