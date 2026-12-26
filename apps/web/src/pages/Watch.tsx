import { Link } from 'react-router-dom';
import { Section } from '../components.tsx';

// the payout in the film: evidence/video/film-20261226T111559Z
const PAYOUT = 'f41ef863b7a585420e5204fbe9c4343b618b9faf031692d99d2db03162e719ad';

export function Watch() {
  return (
    <>
      <header className="page-head">
        <span className="eyebrow">The film · 1 min 52 s · narrated</span>
        <h1>Two operators. One payout.</h1>
        <p className="lead">
          The problem in one example, two real runs of the live page, the receipt check, and who it is for.
        </p>
      </header>
      <figure className="watch">
        <video
          controls
          playsInline
          preload="metadata"
          poster="/video/shortpaid-demo-poster.jpg"
          aria-label="The Shortpaid film, narrated, with English captions"
        >
          <source src="/video/shortpaid-demo.mp4" type="video/mp4" />
          <track kind="captions" src="/video/shortpaid-demo.en.vtt" srcLang="en" label="English" />
          Your browser cannot play this video. <a href="/video/shortpaid-demo.mp4">Download the MP4</a>.
        </video>
        <figcaption>
          The captions are in the picture, and the player has them as a separate track too. The narration is a
          synthetic voice.{' '}
          <a href="/video/shortpaid-demo.mp4" download>
            Download the MP4
          </a>
          .
        </figcaption>
      </figure>
      <Section title="What is real in the film">
        <ul>
          <li>
            <strong>Recorded:</strong> both runs happened on this site, on Stellar Testnet, on 26 December
            2026. In the first, two operators approved at once and one payout was sent.{' '}
            <Link to={`/verify?tx=${PAYOUT}`}>Check that payout yourself</Link>. In the second, the provider
            had already paid, and Shortpaid sent nothing.
          </li>
          <li>
            <strong>Sped up:</strong> the waiting. The film shows by how much each time. A run really takes
            under a minute.
          </li>
          <li>
            <strong>Ours:</strong> the provider. We wrote it and made its status update fail on purpose. Test
            XLM stands in for the payout.
          </li>
          <li>
            <strong>Shortened:</strong> the receipt check shows the real output of our npm package, with fewer
            lines.
          </li>
          <li>
            <strong>Illustration:</strong> Ada, at the start, is an example and not a real customer.
          </li>
        </ul>
        <p>
          Nothing here has to be taken on trust: <Link to="/live">run it yourself</Link>.
        </p>
      </Section>
    </>
  );
}
