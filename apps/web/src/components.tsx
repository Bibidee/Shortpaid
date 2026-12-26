import { useEffect, useRef, useState, type ReactNode } from 'react';
import { short, txUrl } from './lib/evidence.ts';

const BADGES = {
  replay: ['REPLAY', 'Saved raw evidence re-evaluated in your browser by the real matcher. Not a live read.'],
  live: [
    'LIVE TESTNET VERIFICATION',
    'Read directly from the public Stellar testnet Horizon by your browser, now.',
  ],
  run: [
    'REAL RUN ON STELLAR TESTNET',
    'The real product, running now on public Stellar Testnet with test money.',
  ],
  saved: ['SAVED RUN', 'A recording of a real Stellar Testnet run made earlier from this page.'],
  fixture: [
    'CONTROLLED PROVIDER FIXTURE',
    'The provider here is a fixture we control. Not an official anchor.',
  ],
  anchor: [
    'INDEPENDENT TESTNET ANCHOR · SNAPSHOT',
    "Records produced by SDF's public testnet reference anchor (not our code), saved at the run. Read-only: Shortpaid takes no action against it.",
  ],
} as const;

export function Badge({ kind }: { kind: keyof typeof BADGES }) {
  const [label, title] = BADGES[kind];
  return (
    <span className={`badge badge-${kind}`} title={title}>
      {label}
    </span>
  );
}

export function Hash({ h }: { h: string }) {
  return (
    <a className="mono" href={txUrl(h)} target="_blank" rel="noreferrer noopener" title={h}>
      {short(h)}
    </a>
  );
}

export function Logo({ size = 34 }: { size?: number }) {
  // Two bars: the full amount, and the one that came up short.
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="30" height="30" rx="9" fill="#0e7c7b" stroke="#1b1f2a" strokeWidth="2" />
      <rect x="7" y="8.5" width="18" height="6" rx="2" fill="#ffffff" />
      <rect x="7" y="17.5" width="10" height="6" rx="2" fill="#ff8a65" />
    </svg>
  );
}

/** Adds the class "in" when the element scrolls into view (motion only; content is always visible). */
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      el?.classList.add('in');
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) e.target.classList.add('in');
      },
      { threshold: 0.15 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return ref;
}

/** Shows the final value; counts up from zero once when it scrolls into view. */
export function CountUp({ value }: { value: number }) {
  const [n, setN] = useState(value);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!el || reduce || typeof IntersectionObserver === 'undefined' || value === 0) return;
    let raf = 0;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        io.disconnect();
        const t0 = performance.now();
        const step = (t: number) => {
          const k = Math.min(1, (t - t0) / 900);
          setN(Math.round(value * (1 - Math.pow(1 - k, 3))));
          if (k < 1) raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [value]);
  return <span ref={ref}>{n}</span>;
}

/** Illustrative timeline of one recovery under the frozen protocol (30 s grace). Not a data feed. */
export function ProofTimeline() {
  return (
    <figure className="pt" aria-label="Illustrative timeline of one recovery" tabIndex={0}>
      <figcaption className="pt-head">
        <span>One recovery, start to finish</span>
        <span>illustrative · 30 s grace · see the walkthrough for a real run</span>
      </figcaption>
      <div className="pt-grid">
        <span className="pt-lane">Ledger</span>
        <span className="pt-ev land">payment lands ✓</span>
        <span className="pt-lane">Provider</span>
        <span className="pt-ev silent">still says pending_sender, the callback never comes</span>
        <span className="pt-lane">Shortpaid</span>
        <span className="pt-ev grace">grace 30 s</span>
        <span className="pt-ev flag">MATCHED → proposal</span>
        <span className="pt-lane">Operators</span>
        <span className="pt-ev ok">A approves → 1 payout</span>
        <span className="pt-ev no">B approves → refused, ALREADY_RECOVERED</span>
        <div className="pt-play" aria-hidden="true" />
      </div>
      <div className="pt-axis" aria-hidden="true">
        <span />
        {[0, 10, 20, 30, 40, 50, 60, 70, 80].map((t) => (
          <span key={t}>{t}s</span>
        ))}
      </div>
    </figure>
  );
}

export function Section({
  title,
  badge,
  step,
  live,
  children,
}: {
  title: string;
  badge?: ReactNode;
  step?: number;
  live?: boolean;
  children: ReactNode;
}) {
  const ref = useReveal<HTMLElement>();
  return (
    <section ref={ref} className={live ? 'sect rv live-step' : 'sect rv'} data-step={step}>
      <h2>
        {title} {badge}
      </h2>
      {children}
    </section>
  );
}

export function Scroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={label}>
      {children}
    </div>
  );
}

export function Status({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  const cls = ok === null ? 'warn' : ok ? 'ok' : 'bad';
  const mark = ok === null ? '?' : ok ? '✓' : '✗';
  return (
    <span className={`status ${cls}`}>
      <span aria-hidden="true">{mark}</span> {children}
    </span>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    fn().then(
      (data) => live && setState({ data, loading: false }),
      (e: Error) => live && setState({ error: e.message, loading: false }),
    );
    return () => {
      live = false;
    };
  }, deps);
  return state;
}
