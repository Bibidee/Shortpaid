import { Link } from 'react-router-dom';
import { Section } from '../components.tsx';

export function Docs() {
  return (
    <>
      <header className="page-head">
        <span className="eyebrow">Reference</span>
        <h1>How it works, and what it does not claim</h1>
        <p className="lead">
          The mechanism in plain words, the safety rules that stop a second payout, and the limits we state up
          front.
        </p>
      </header>
      <Section title="The flow">
        <ol>
          <li>
            A <strong>controlled provider fixture</strong> issues payment intents with a unique memo and sends
            a callback when it sees a payment. We can make it drop or delay that callback.
          </li>
          <li>
            A real testnet payment is sent. Shortpaid reads the receiving account&apos;s payment feed from
            Horizon, independent of the provider.
          </li>
          <li>
            A pure matcher compares the ledger operation with the intent: network, destination, asset and
            issuer, exact amount in stroops, canonical memo, time window, success flag. Anything ambiguous
            goes to <em>review</em>, never to recovery.
          </li>
          <li>
            After a 30 s grace period, an unresolved match becomes a <strong>proposal</strong>. A human
            operator approves it once through a private, token-protected API.
          </li>
          <li>
            Execution stores the signed transaction first, submits it, and settles any unknown outcome by
            looking up that same transaction hash. It never builds a second transaction for the same
            obligation.
          </li>
        </ol>
      </Section>
      <Section title="Why a second recovery cannot happen">
        <ul>
          <li>
            One accepted intent per ledger operation, and one recovery per operation: database unique
            constraints.
          </li>
          <li>
            Approval is a compare-and-set; concurrent approvers: one wins, the rest are denied and logged.
          </li>
          <li>A fenced lease means a stale worker cannot continue after another took over.</li>
          <li>The provider claim is atomic and keyed by a deterministic idempotency key.</li>
          <li>
            Seven deliberately broken guards were each caught by a named failing test (see the Record page).
          </li>
        </ul>
      </Section>
      <Section title="Not claimed">
        <ul>
          <li>
            No recovery against any real provider. SDF&apos;s public testnet anchor was only read
            (SP-ANCHOR-1); it never lost a correct payment during our run, so no real-provider recovery case
            exists.
          </li>
          <li>No Anchor Platform deployment of our own (the project is deprecated).</li>
          <li>
            No fiat, bank, KYC or compliance flow. The payout is a testnet XLM transfer used as a stand-in.
          </li>
          <li>No mainnet, no real funds, no production-security or penetration-test claim.</li>
          <li>No customer adoption or external feedback. The sample is small and developer-run.</li>
          <li>
            Expected values were written by the same author as the implementation: this is self-review, not
            independent validation.
          </li>
          <li>
            This public site is read-only and replay-only: it holds no keys and has no route that can approve,
            execute or modify anything.
          </li>
        </ul>
      </Section>
      <Section title="Verify without trusting us">
        <p>
          The <Link to="/verify">Verify page</Link> reads Horizon from your browser. The command-line verifier{' '}
          <code>pnpm evidence:verify</code> shares no code with the matcher and re-reads the same ledger data.
        </p>
        <p>
          A resolution receipt can be checked without this repository:{' '}
          <code>npx -p @shortpaid/receipts shortpaid-verify-receipt receipt.json</code> re-reads Stellar
          testnet and exits 0 only when every checkable claim holds (1: contradicted, 3: something could not
          be read).
        </p>
      </Section>
      <Section title="SDK on npm">
        <ul>
          <li>
            <a href="https://www.npmjs.com/package/@shortpaid/core" rel="noreferrer">
              @shortpaid/core
            </a>{' '}
            0.1.0: the pure matcher, exact amounts, obligation keys and recovery states.
          </li>
          <li>
            <a href="https://www.npmjs.com/package/@shortpaid/receipts" rel="noreferrer">
              @shortpaid/receipts
            </a>{' '}
            0.1.0: exception reports, resolution receipts, attestations and the standalone receipt verifier.
          </li>
        </ul>
        <p>
          Neither package holds or moves funds. Install, checksums and the release process:{' '}
          <a href="https://github.com/Bibidee/Shortpaid/blob/main/docs/sdk.md" rel="noreferrer">
            docs/sdk.md
          </a>
          .
        </p>
      </Section>
    </>
  );
}
