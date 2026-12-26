import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { Badge, Logo } from './components.tsx';
import { Docs } from './pages/Docs.tsx';
import { Demo } from './pages/Demo.tsx';
import { Home } from './pages/Home.tsx';
import { Live } from './pages/Live.tsx';
import { Record, RecordRun } from './pages/Record.tsx';
import { Provider } from './pages/Provider.tsx';
import { Verify } from './pages/Verify.tsx';
import { Watch } from './pages/Watch.tsx';

export function App() {
  const { pathname } = useLocation();
  return (
    <>
      <div className="progress" aria-hidden="true" />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <div className="top-in">
          <NavLink to="/" className="brand" end>
            <Logo />
            Shortpaid
          </NavLink>
          <nav aria-label="Main">
            <NavLink to="/live" className="nav-cta">
              Try it live
            </NavLink>
            <NavLink to="/watch">Film</NavLink>
            <NavLink to="/demo">Walkthrough</NavLink>
            <NavLink to="/provider">Real provider</NavLink>
            <NavLink to="/record">Record</NavLink>
            <NavLink to="/verify">Verify</NavLink>
            <NavLink to="/docs">Docs</NavLink>
          </nav>
          <span className="live-tag">
            <span className="dot" aria-hidden="true" /> Stellar testnet
          </span>
        </div>
      </header>
      <div className="banner" role="note">
        <div className="banner-in">
          <Badge kind="fixture" />
          <span>
            Stellar <strong>testnet only</strong>. No wallet, no sign-in, no funds, read-only. Recovery is
            shown against our own provider fixture, and a testnet XLM transfer stands in for a payout (not
            bank delivery). SDF&apos;s real test anchor is only read, never acted on.
          </span>
        </div>
      </div>
      <main id="main" tabIndex={-1}>
        <div className="page" key={pathname}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/live" element={<Live />} />
            <Route path="/watch" element={<Watch />} />
            <Route path="/demo" element={<Demo />} />
            <Route path="/provider" element={<Provider />} />
            <Route path="/record" element={<Record />} />
            <Route path="/record/:runId" element={<RecordRun />} />
            <Route path="/verify" element={<Verify />} />
            <Route path="/docs" element={<Docs />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </div>
      </main>
      <footer>
        <div className="foot-in">
          <p className="mono-foot">Shortpaid · Stellar Hacks: Full Orbit · testnet only</p>
          <p>
            Developer-run, no external feedback collected, not a production system. Nothing on this site can
            send a payment or approve a recovery.
          </p>
          <span className="big" aria-hidden="true">
            shortpaid
          </span>
        </div>
      </footer>
    </>
  );
}

function NotFound() {
  return (
    <section>
      <h1>Not found</h1>
      <p>
        <NavLink to="/">Back to the start</NavLink>
      </p>
    </section>
  );
}
