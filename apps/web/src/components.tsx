import { useEffect, useState, type ReactNode } from 'react';
import { short, txUrl } from './lib/evidence.ts';

const BADGES = {
  replay: ['REPLAY', 'Saved raw evidence re-evaluated in your browser by the real matcher. Not a live read.'],
  live: [
    'LIVE TESTNET VERIFICATION',
    'Read directly from the public Stellar testnet Horizon by your browser, now.',
  ],
  fixture: [
    'CONTROLLED PROVIDER FIXTURE',
    'The provider here is a fixture we control. Not an official anchor.',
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

export function Logo({ size = 32 }: { size?: number }) {
  // Two bars: the full amount, and the one that came up short.
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="#c8ff3d" />
      <rect x="7" y="9" width="18" height="5.5" rx="2" fill="#0a0f05" />
      <rect x="7" y="17.5" width="10.5" height="5.5" rx="2" fill="#0a0f05" />
    </svg>
  );
}

export function Meter({ on, total, bad }: { on: number; total: number; bad?: boolean }) {
  const n = Math.min(total, 24);
  return (
    <div className={bad ? 'meter bad' : 'meter'} aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className={i < on ? 'on' : ''} />
      ))}
    </div>
  );
}

/** Decorative: a payment orbits the ledger, the provider callback ring is broken, one recovery. */
export function Orbit() {
  return (
    <svg
      className="orbit"
      viewBox="0 0 420 420"
      role="img"
      aria-label="Illustration: a payment orbits the ledger; the provider callback ring is broken; Shortpaid makes one recovery and refuses a second."
    >
      <circle className="ring dash" cx="210" cy="210" r="200" />
      <circle className="ring broken" cx="210" cy="210" r="160" />
      <circle className="ring" cx="210" cy="210" r="112" />
      <circle className="halo" cx="210" cy="210" r="44" />
      <circle className="core" cx="210" cy="210" r="44" />
      <text className="big" x="210" y="219" textAnchor="middle">
        ×1
      </text>
      <text x="210" y="236" textAnchor="middle" className="lime">
        payout
      </text>
      <g className="spin-a">
        <circle className="pay" cx="322" cy="210" r="8" />
        <circle className="ring" cx="322" cy="210" r="14" />
      </g>
      <g className="spin-b">
        <circle className="cb" cx="210" cy="50" r="7" />
      </g>
      <g className="tag bad">
        <rect x="2" y="64" width="140" height="28" rx="14" />
        <text x="16" y="82" className="coral">
          callback lost ✕
        </text>
      </g>
      <g className="tag good">
        <rect x="282" y="338" width="136" height="28" rx="14" />
        <text x="296" y="356" className="lime">
          ledger ✓ paid
        </text>
      </g>
      <g className="tag bad">
        <rect x="2" y="372" width="196" height="28" rx="14" />
        <text x="16" y="390" className="coral">
          2nd approval refused
        </text>
      </g>
    </svg>
  );
}

export function Ticker({ items }: { items: string[] }) {
  const [paused, setPaused] = useState(false);
  const group = items.map((t) => <span key={t}>{t}</span>);
  return (
    <div className={paused ? 'ticker paused' : 'ticker'} role="region" aria-label="Key results, scrolling">
      <div className="ticker-view">
        <div className="ticker-track">
          <div className="ticker-group">{group}</div>
          <div className="ticker-group" aria-hidden="true">
            {group}
          </div>
        </div>
      </div>
      <button type="button" aria-pressed={paused} onClick={() => setPaused((p) => !p)}>
        {paused ? 'Play' : 'Pause'}
      </button>
    </div>
  );
}

export function Section({
  title,
  badge,
  step,
  live,
  hover,
  warn,
  children,
}: {
  title: string;
  badge?: ReactNode;
  step?: number;
  live?: boolean;
  hover?: boolean;
  warn?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={['card', live && 'live-step', hover && 'hover', warn && 'warnbox'].filter(Boolean).join(' ')}
      data-step={step}
    >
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
