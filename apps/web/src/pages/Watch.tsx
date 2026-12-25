import { Link } from 'react-router-dom';
import { Section } from '../components.tsx';

const LIVE_PAYOUT = '2a557c82a258ed71d19efd5c87eff72df9d908f2cda81f0aa6a07617373f1383';

export function Watch() {
  return (
    <>
      <header className="page-head">
        <span className="eyebrow">Demo video · 1 min 54 s · narrated</span>
        <h1>Two operators. One payout.</h1>
        <p className="lead">
          The problem, the product, and a live Stellar testnet run in which two operators approve the same
          recovery at the same moment.
        </p>
      </header>
      <figure className="watch">
        <video
          controls
          playsInline
          preload="metadata"
          poster="/video/shortpaid-demo-poster.jpg"
          aria-label="Shortpaid demo video, narrated, with English captions"
        >
          <source src="/video/shortpaid-demo.mp4" type="video/mp4" />
          <track kind="captions" src="/video/shortpaid-demo.en.vtt" srcLang="en" label="English" />
          Your browser cannot play this video. <a href="/video/shortpaid-demo.mp4">Download the MP4</a>.
        </video>
        <figcaption>
          Captions are part of the picture; a separate caption track is also available in the player. The
          narration is a synthetic voice.{' '}
          <a href="/video/shortpaid-demo.mp4" download>
            Download the MP4
          </a>
          .
        </figcaption>
      </figure>
      <Section title="What is live, recorded or illustrated">
        <ul>
          <li>
            <strong>Live:</strong> the two-operator scene is an uncut screen recording of a real Stellar
            testnet run on 25 Dec 2026. One approval was refused, one payout was sent, and pressing again
            returned the same transaction.{' '}
            <Link to={`/verify?tx=${LIVE_PAYOUT}`}>Check that payout yourself</Link>.
          </li>
          <li>
            <strong>Controlled:</strong> the provider in that run is our own fixture, and its callback was
            dropped on purpose. The payout is testnet XLM standing in for a payout, not fiat.
          </li>
          <li>
            <strong>Read-only:</strong> SDF&apos;s test anchor, which we don&apos;t control, is only read.
            Shortpaid never acts on it.
          </li>
          <li>
            <strong>Diagram:</strong> the decision scene draws the live run&apos;s own evidence (record,
            ledger operation, amount and memo) as a diagram.
          </li>
          <li>
            <strong>Illustration:</strong> the opening animation and the support ticket are drawn to explain
            the problem; each such scene is labelled in the video.
          </li>
        </ul>
      </Section>
    </>
  );
}
