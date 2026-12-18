import { Link, useParams } from 'react-router-dom';
import { Scroll, Badge, Hash, Section, Status, useAsync } from '../components.tsx';
import { loadAudit, loadManifest, loadRun } from '../lib/evidence.ts';

export function Record() {
  const m = useAsync(loadManifest, []);
  return (
    <>
      <h1>Recorded runs</h1>
      <p className="note">
        Every run below happened on the real public Stellar testnet. Run kinds: <strong>spike</strong> is
        exploratory (not counted), <strong>frozen</strong> is the development batch with expectations written
        before the run, <strong>holdout</strong> ran once on frozen code without tuning.
      </p>
      {m.loading && <p>Loading…</p>}
      {m.error && <p role="alert">Could not load evidence: {m.error}</p>}
      {m.data && (
        <Scroll label="Recorded runs table">
          <table>
            <caption className="note">Saved evidence manifest (read-only)</caption>
            <thead>
              <tr>
                <th>Run</th>
                <th>Kind</th>
                <th>Counted</th>
                <th>Cases</th>
                <th>Flagged</th>
                <th>False proposals</th>
                <th>Recoveries</th>
                <th>Duplicates</th>
                <th>Failed cases</th>
              </tr>
            </thead>
            <tbody>
              {m.data.runs.map((r) => (
                <tr key={r.run_id}>
                  <td>
                    <Link to={`/record/${r.run_id}`}>{r.run_id}</Link>
                  </td>
                  <td>{r.batch}</td>
                  <td>{r.counted ? 'yes' : 'no (exploratory)'}</td>
                  <td>{r.summary.cases}</td>
                  <td>
                    {r.summary.detection_tp}/{r.summary.eligible_missed}
                  </td>
                  <td>
                    {r.summary.healthy_false_proposals}/{r.summary.healthy_controls}
                  </td>
                  <td>{r.summary.recoveries_confirmed}</td>
                  <td>{r.summary.duplicate_payouts}</td>
                  <td>{r.summary.failed_cases.length === 0 ? 'none' : r.summary.failed_cases.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </>
  );
}

export function RecordRun() {
  const { runId = '' } = useParams();
  const run = useAsync(() => loadRun(runId), [runId]);
  const audit = useAsync(() => loadAudit(runId), [runId]);
  return (
    <>
      <p>
        <Link to="/record">← all runs</Link>
      </p>
      <h1>{runId}</h1>
      {run.loading && <p>Loading…</p>}
      {run.error && <p role="alert">Could not load this run: {run.error}</p>}
      {run.data && (
        <>
          <p>
            <Badge kind="fixture" /> code commit <span className="mono">{run.data.commit.slice(0, 10)}</span>,
            counted: {String(run.data.counted)}, grace {run.data.parameters.grace_s} s, observation window{' '}
            {run.data.parameters.window_s} s.
          </p>
          <Section title="Cases">
            <Scroll label="Cases table">
              <table>
                <thead>
                  <tr>
                    <th>Case</th>
                    <th>Kind</th>
                    <th>Expected</th>
                    <th>Observed</th>
                    <th>Customer tx</th>
                    <th>Recovery tx</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {run.data.cases.map((c) => {
                    const ok = Object.values(c.pass).every(Boolean);
                    return (
                      <tr key={c.case}>
                        <td>{c.case}</td>
                        <td>{c.kind}</td>
                        <td>
                          {c.expected.classification}
                          {c.expected.reason ? ` / ${c.expected.reason}` : ''}
                        </td>
                        <td>
                          {c.actual.classification}
                          {c.actual.reason ? ` / ${c.actual.reason}` : ''}
                        </td>
                        <td>
                          <Hash h={c.customer_tx.hash} />
                        </td>
                        <td>{c.recovery ? <Hash h={c.recovery.outbound_tx_hash} /> : '—'}</td>
                        <td>
                          <Status ok={ok}>{ok ? 'as expected' : 'FAILED'}</Status>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Scroll>
            <p className="note">
              Walk one through: <Link to="/demo">walkthrough</Link>. Re-read these transactions from Horizon
              on the <Link to="/verify">verify page</Link>.
            </p>
          </Section>
          <Section title="Operator-API probes (private API, run during the batch)">
            <p className="note">
              Expected 401 (no token), 401 (wrong token), 403 (foreign origin), 404 (path traversal).
            </p>
            <p className="mono">{JSON.stringify(run.data.operator_probes)}</p>
          </Section>
          <Section title="Stated limitations of this run">
            <ul>
              {run.data.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </Section>
          <Section title="Audit log (append-only, as exported)">
            {audit.loading && <p>Loading…</p>}
            {audit.data && (
              <Scroll label="Audit log table">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Time (UTC)</th>
                      <th>Actor</th>
                      <th>Event</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.data.map((a) => (
                      <tr key={a.id}>
                        <td>{a.id}</td>
                        <td className="mono">{a.at}</td>
                        <td>{a.actor}</td>
                        <td>{a.event}</td>
                        <td className="mono">{JSON.stringify(a.details).slice(0, 160)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Scroll>
            )}
          </Section>
        </>
      )}
    </>
  );
}
