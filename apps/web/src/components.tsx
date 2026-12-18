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

export function Section({
  title,
  badge,
  children,
}: {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card">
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
