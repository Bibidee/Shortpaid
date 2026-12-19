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

export function Logo({ size = 30 }: { size?: number }) {
  // Two bars: the full amount, and the one that came up short.
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="#12171a" />
      <rect x="7" y="9" width="18" height="5" rx="1.5" fill="#f5f3ec" />
      <rect x="7" y="18" width="11" height="5" rx="1.5" fill="#5fe0a8" />
    </svg>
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
  return (
    <section className={live ? 'card live-step' : 'card'} data-step={step}>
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
