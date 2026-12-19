import { useState } from 'react';
import { canTransition, type RecoveryState } from '@shortpaid/core';
import { Badge, Hash } from '../components.tsx';

// Isolated, in-memory replay of the approval rules. It performs no network request and holds no keys: the only
// "payment" is the hash that was recorded in the real run. Transitions are checked with the real core state table.
export function Sandbox({ txHash, intentId }: { txHash: string; intentId: string }) {
  const [state, setState] = useState<RecoveryState>('PROPOSED');
  const [log, setLog] = useState<string[]>([]);
  const say = (m: string) => setLog((l) => [...l, m]);

  function advance(to: RecoveryState): boolean {
    if (!canTransition(state, to)) return false;
    setState(to);
    return true;
  }
  function approve(who: string) {
    if (state === 'PROPOSED') {
      // compare-and-set: PROPOSED -> AUTHORIZED succeeds for exactly one caller
      advance('AUTHORIZED');
      say(`${who}: APPROVED (PROPOSED → AUTHORIZED). Executing the stored transaction…`);
      say(
        `execute: AUTHORIZED → SUBMISSION_PENDING → FINAL_CONFIRMED. Transaction ${txHash.slice(0, 12)}… (as recorded; nothing is sent).`,
      );
      setState('FINAL_CONFIRMED');
    } else if (state === 'FINAL_CONFIRMED') {
      say(`${who}: DENIED, ALREADY_RECOVERED. This obligation already has its one confirmed recovery.`);
    } else {
      say(`${who}: DENIED, CONCURRENT_APPROVAL. Someone else already holds the approval.`);
    }
  }
  function execute() {
    if (state === 'FINAL_CONFIRMED')
      say(`execute again: returns the SAME transaction ${txHash.slice(0, 12)}…, builds nothing new.`);
    else say('execute: refused, nothing is authorized yet.');
  }
  function propose() {
    say(
      'propose again: no new proposal. One recovery row per ledger operation (database unique constraint).',
    );
  }
  return (
    <div className="panel" role="group" aria-label="Replay sandbox">
      <h3>
        Try to cause a double recovery <Badge kind="replay" />
      </h3>
      <p className="note">
        Isolated in-browser simulation of the rules for intent <span className="mono">{intentId}</span>. No
        request is sent and no key exists here. The real, recorded outcome is the transaction{' '}
        <Hash h={txHash} />.
      </p>
      <p>
        State: <strong>{state}</strong>
      </p>
      <div className="row">
        <button onClick={() => approve('Operator A')}>Operator A approves</button>
        <button onClick={() => approve('Operator B')} className="secondary">
          Operator B approves
        </button>
        <button onClick={execute} className="secondary">
          Execute again
        </button>
        <button onClick={propose} className="secondary">
          Propose again
        </button>
        <button
          onClick={() => {
            setState('PROPOSED');
            setLog([]);
          }}
          className="secondary"
        >
          Reset sandbox
        </button>
      </div>
      <ol aria-live="polite">
        {log.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ol>
    </div>
  );
}
