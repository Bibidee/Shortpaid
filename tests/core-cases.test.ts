import { evaluate } from '@shortpaid/core';
import { describe, expect, it } from 'vitest';
import { CASES, GRACE_SECONDS } from './fixtures/cases.ts';
import { adaptIntent, adaptOp, adaptProvider } from './helpers/adapt-case.ts';

describe('frozen matcher cases (SP-VAL-1 §4)', () => {
  it('has the frozen number of cases', () => {
    expect(CASES.length).toBe(40);
  });

  for (const c of CASES) {
    it(`${c.id} [${c.group}] ${c.title}`, () => {
      const verdicts = evaluate({
        intents: c.intents.map(adaptIntent),
        ops: c.ops.map(adaptOp),
        provider: adaptProvider(c),
        now: c.now,
        ledger: c.ledger,
        policy: { version: 'policy-1', graceMs: GRACE_SECONDS * 1000 },
      });
      const actual = Object.fromEntries(
        verdicts.map((v) => [
          v.intentId,
          {
            classification: v.classification,
            reason: v.reason,
            proposal: v.proposal,
            hold: v.hold,
            operation_ids: v.operationIds,
          },
        ]),
      );
      expect(actual).toEqual(c.expected);
    });
  }
});
