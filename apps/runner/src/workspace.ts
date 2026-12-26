// Operator workspace (takeover §18): a static page served ONLY by the private loopback operator API. The page holds no
// data; the operator pastes the bearer token, which stays in this tab's memory (never storage). Every value from the
// API is inserted with textContent, never as HTML. Approval is shown only in resolve mode and needs the intent id typed.

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shortpaid operator workspace</title>
<link rel="stylesheet" href="/workspace.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header>
  <h1>Shortpaid operator workspace</h1>
  <p class="sub">Private runner on this machine · testnet only · the provider here is the controlled fixture unless stated</p>
</header>
<main id="main">
  <section id="login" aria-labelledby="login-h">
    <h2 id="login-h">Sign in</h2>
    <form id="login-form">
      <label for="token">Operator token</label>
      <input id="token" type="password" autocomplete="off" required minlength="16">
      <button type="submit">Open workspace</button>
    </form>
    <p class="note">The token is kept in this tab's memory only. Closing the tab forgets it.</p>
  </section>
  <div id="app" hidden>
    <section aria-labelledby="health-h">
      <h2 id="health-h">Health</h2>
      <dl id="health" class="grid"></dl>
      <button id="scan" type="button">Scan provider and ledger now</button>
    </section>
    <section aria-labelledby="inbox-h">
      <h2 id="inbox-h">Exception inbox</h2>
      <div class="scroll" tabindex="0" role="region" aria-labelledby="inbox-h"><table>
        <caption>Every provider record this runner observes, with Shortpaid's finding</caption>
        <thead><tr><th scope="col">Intent</th><th scope="col">Amount (XLM)</th><th scope="col">Provider says</th><th scope="col">Finding</th><th scope="col">Recovery</th><th scope="col"><span class="sr">Open</span></th></tr></thead>
        <tbody id="cases"></tbody>
      </table></div>
    </section>
    <section id="detail" aria-labelledby="detail-h" hidden>
      <h2 id="detail-h" tabindex="-1">Case</h2>
      <dl id="facts" class="grid"></dl>
      <h3>What Shortpaid cannot establish</h3>
      <ul id="uncertainty"></ul>
      <div id="actions"></div>
      <h3>Receipt</h3>
      <pre id="receipt" class="mono" tabindex="0" aria-label="Receipt JSON">No recovery for this case.</pre>
    </section>
  </div>
  <p id="status" role="status" aria-live="polite"></p>
</main>
<script src="/workspace.js"></script>
</body>
</html>`;

const CSS = `:root{--ink:#1c2230;--muted:#5b6475;--line:#d9dde5;--bg:#f7f8fa;--accent:#0b5cad;--bad:#a4262c;--ok:#1e6b3a}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:var(--ink);background:var(--bg)}
header{padding:1.25rem 1.5rem;border-bottom:1px solid var(--line);background:#fff}h1{margin:0;font-size:1.35rem}
.sub,.note{color:var(--muted);margin:.25rem 0 0}main{max-width:72rem;margin:0 auto;padding:1.5rem;overflow-wrap:anywhere}section,dl,.grid div{min-width:0}
section{background:#fff;border:1px solid var(--line);border-radius:8px;padding:1rem 1.25rem;margin-bottom:1.25rem}
h2{font-size:1.1rem;margin:.25rem 0 .75rem}h3{font-size:1rem;margin:1rem 0 .5rem}
label{display:block;font-weight:600;margin-bottom:.25rem}input{font:inherit;padding:.5rem;border:1px solid #8a93a5;border-radius:6px;width:min(28rem,100%)}
button{font:inherit;padding:.5rem .9rem;border-radius:6px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;margin:.5rem .5rem 0 0}
button.secondary{background:#fff;color:var(--accent)}button:disabled{opacity:.5;cursor:not-allowed}
:focus-visible{outline:3px solid #f2a900;outline-offset:2px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:.5rem 1.5rem;margin:0}
.grid div{border-left:3px solid var(--line);padding-left:.6rem}dt{color:var(--muted);font-size:.85rem}dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}caption{text-align:left;color:var(--muted);padding-bottom:.5rem}
th,td{text-align:left;padding:.5rem;border-bottom:1px solid var(--line);vertical-align:top}
.mono{font-family:ui-monospace,monospace;font-size:.85rem;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:.75rem;border-radius:6px;max-height:24rem;overflow:auto}
.bad{color:var(--bad)}.ok{color:var(--ok)}.skip{position:absolute;left:-999px}.skip:focus{left:1rem;top:1rem;background:#fff;padding:.5rem}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}`;

const JS = `'use strict';
let token = '';
let mode = 'observe';
const $ = (id) => document.getElementById(id);
const status = (t, bad) => { const s = $('status'); s.textContent = t; s.className = bad ? 'bad' : ''; };
async function api(path, method, payload) {
  const headers = { authorization: 'Bearer ' + token };
  if (payload !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method: method || 'GET', headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const body = await r.json().catch(() => null);
  if (r.status === 401) throw new Error('The token was not accepted.');
  return { status: r.status, body };
}
function el(tag, text, cls) { const e = document.createElement(tag); if (text !== undefined) e.textContent = String(text); if (cls) e.className = cls; return e; }
function facts(target, pairs) {
  target.replaceChildren();
  for (const [k, v] of pairs) { const d = el('div'); d.append(el('dt', k), el('dd', v === null || v === undefined ? '—' : v)); target.append(d); }
}
async function loadHealth() {
  const h = (await api('/api/health')).body;
  mode = h.mode;
  const c = h.ledger.coverage;
  facts($('health'), [
    ['Mode', h.mode], ['Network', h.network], ['Provider', h.provider.scope + (h.provider.canResolve ? ' (can resolve)' : ' (observation only)')],
    ['Provider last refreshed', h.provider.lastRefresh], ['Ledger coverage', c ? (c.complete ? 'complete to ledger ' + c.latestLedger : 'INCOMPLETE') : 'never scanned'],
    ['Policy', h.policy.name + (h.policy.supportsRecovery ? '' : ' — cannot support recovery: ' + h.policy.refusal)],
    ['Outcomes not settled', h.outcomes.unresolved], ['In review', h.outcomes.review], ['Awaiting provider acknowledgement', h.outcomes.pendingProviderAcknowledgement],
    ['Approved, not started', h.outcomes.authorizedNotStarted],
    ['Acknowledgements dead-lettered', h.outcomes.acknowledgementDeadLetter],
    ['Ledger history starts at', !h.ledger.historyOrigin ? 'not probed yet' : h.ledger.historyOrigin.kind === 'creation' ? 'account creation (complete)' : 'a retention boundary, ' + h.ledger.historyOrigin.at + ' (older payments cannot be matched)'],
    ['Revision', h.revision],
  ]);
}
async function loadCases() {
  const list = (await api('/api/cases')).body.cases;
  const tb = $('cases'); tb.replaceChildren();
  if (list.length === 0) { const tr = el('tr'); const td = el('td', 'No provider records yet.'); td.colSpan = 6; tr.append(td); tb.append(tr); return; }
  for (const c of list) {
    const tr = el('tr');
    tr.append(el('td', c.id, 'mono'), el('td', c.amount), el('td', c.providerState), el('td', c.match || 'not evaluated'), el('td', c.recovery || '—'));
    const td = el('td'); const b = el('button', 'Open', 'secondary'); b.type = 'button'; b.setAttribute('aria-label', 'Open case ' + c.id);
    b.addEventListener('click', () => openCase(c.id)); td.append(b); tr.append(td); tb.append(tr);
  }
}
async function openCase(id) {
  const rep = await api('/api/cases/' + encodeURIComponent(id) + '/report');
  if (rep.status !== 200) return status('Report unavailable for ' + id, true);
  const r = rep.body; const f = r.finding;
  $('detail').hidden = false; $('detail-h').textContent = 'Case ' + id;
  facts($('facts'), [
    ['Finding', f.classification + (f.reason ? ' · ' + f.reason : '') + (f.hold ? ' · ' + f.hold : '')],
    ['Recommended action', r.resolution.recommendedAction + ' — ' + r.resolution.why],
    ['Expected', r.obligation.expected.amountStroops + ' stroops · memo ' + r.obligation.expected.memo.value],
    ['Provider record', r.provider.state + ' v' + r.provider.version + (r.provider.snapshotAt ? ' (imported ' + r.provider.snapshotAt + ')' : '')],
    ['Ledger candidates', r.ledger.candidates.map((c) => c.operationId + ' ' + c.amountStroops + ' stroops' + (c.success ? '' : ' (failed)')).join(', ') || 'none'],
    ['Recovery', r.resolution.recoveryState || 'none'],
    ['Policy', f.policy.name + ' · grace ' + f.policy.graceMs / 1000 + ' s'], ['Report id', r.reportId],
  ]);
  const u = $('uncertainty'); u.replaceChildren(); for (const x of r.uncertainty) u.append(el('li', x));
  const a = $('actions'); a.replaceChildren();
  const cv = (await api('/api/cases/' + encodeURIComponent(id))).body || {};
  const paid = cv.earlierPayment || null;
  if (paid) {
    a.append(el('h3', 'Stopped: the customer was already paid'));
    a.append(el('p', 'After the customer\u2019s own payment, this account received exactly the same amount. Shortpaid sends nothing. Check with the provider whether this was its payout, then correct the provider\u2019s record.', 'bad'));
    const d = el('dl', undefined, 'grid'); d.id = 'earlier-payment'; a.append(d);
    facts(d, [['Earlier transaction', paid.txHash], ['Sent by', paid.from], ['Amount', paid.amountStroops + ' stroops'], ['Ledger time', paid.closedAt], ['Found', paid.stage + ' at ' + paid.foundAt]]);
  }
  if (!paid && mode !== 'observe' && r.resolution.recommendedAction === 'PROPOSE_RECOVERY') {
    const b = el('button', 'Record a proposal'); b.type = 'button'; b.addEventListener('click', () => act(id, 'propose')); a.append(b);
  }
  const rs = r.resolution.recoveryState;
  const rec = cv.recovery || null;
  if (mode === 'resolve' && (rs === 'PROPOSED' || rs === 'AUTHORIZED' || rs === 'SUBMISSION_PENDING' || rs === 'UNKNOWN_OUTCOME' || rs === 'RECONCILE')) {
    const l = el('label', 'To approve, type the intent id exactly'); l.htmlFor = 'confirm';
    const i = el('input'); i.id = 'confirm'; i.autocomplete = 'off';
    const b = el('button', 'Approve one recovery'); b.type = 'button'; b.disabled = true;
    i.addEventListener('input', () => { b.disabled = i.value !== id; });
    b.addEventListener('click', () => act(id, 'approve'));
    const res = el('button', 'Resume an approved recovery', 'secondary'); res.type = 'button'; res.addEventListener('click', () => act(id, 'resume'));
    a.append(l, i, b, res);
  } else if (mode === 'resolve' && rs === 'REVIEW' && rec && !rec.signedEnvelopeHash && String(rec.lastError || '').startsWith('APPROVAL_EXPIRED')) {
    a.append(el('p', 'The approval ended after the provider claim and before anything was signed. Renewing re-checks the ledger, the payout history and the provider first; the approved payout does not change.', 'note'));
    const l = el('label', 'To renew, type the intent id exactly'); l.htmlFor = 'confirm-renew';
    const i = el('input'); i.id = 'confirm-renew'; i.autocomplete = 'off';
    const b = el('button', 'Renew the approval'); b.type = 'button'; b.disabled = true;
    i.addEventListener('input', () => { b.disabled = i.value !== id; });
    const inherited = String(rec.lastError || '').includes('INHERITED_FROM_BACKUP');
    const ol = el('label', ''); const o = el('input'); o.type = 'checkbox'; o.id = 'original-stopped';
    ol.htmlFor = 'original-stopped'; ol.append(o, document.createTextNode(' The original deployment is stopped (required: this approval came from before a restore)'));
    if (inherited) { i.addEventListener('input', () => { b.disabled = i.value !== id || !o.checked; }); o.addEventListener('change', () => { b.disabled = i.value !== id || !o.checked; }); }
    b.addEventListener('click', () => act(id, 'renew', inherited ? { originalStopped: o.checked } : undefined));
    a.append(l, i);
    if (inherited) a.append(ol);
    a.append(b);
  } else if (mode !== 'resolve') a.append(el('p', 'This runner is in ' + mode + ' mode: it cannot approve or send anything.', 'note'));
  else if (rs === 'FINAL_CONFIRMED' && rec && !rec.providerCompletedAt) {
    a.append(el('p', 'The payout is confirmed on the ledger; the provider has not acknowledged it yet.', 'note'));
    const b = el('button', 'Ask the provider to acknowledge again', 'secondary'); b.type = 'button';
    b.addEventListener('click', () => act(id, 'acknowledge')); a.append(b);
  } else if (rs && rs !== 'REVIEW') a.append(el('p', 'Recovery state ' + rs + ': no action is available here.', 'note'));
  if (rs === 'REVIEW' && mode !== 'observe') {
    const h = el('h3', 'Close as no payout');
    const p = el('p', 'Only when nothing was paid for this case. Refused while a stored envelope could still apply or is on the ledger. A provider claim stays with the provider.', 'note');
    const nl = el('label', 'Why (recorded in the audit log)'); nl.htmlFor = 'close-note';
    const n = el('input'); n.id = 'close-note'; n.autocomplete = 'off';
    const cl = el('label', 'Type the intent id exactly'); cl.htmlFor = 'confirm-close';
    const c = el('input'); c.id = 'confirm-close'; c.autocomplete = 'off';
    const b = el('button', 'Close as no payout', 'secondary'); b.type = 'button'; b.disabled = true;
    const upd = () => { b.disabled = c.value !== id || n.value.trim().length < 3; };
    n.addEventListener('input', upd); c.addEventListener('input', upd);
    b.addEventListener('click', () => act(id, 'close-review', { note: n.value }));
    a.append(h, p, nl, n, cl, c, b);
  }
  if (rs === 'REVOKED' && rec && rec.providerClaimedAt && !rec.providerClaimReleasedAt && mode === 'resolve') {
    const h = el('h3', 'Release the provider claim');
    const p = el('p', 'The case is closed without a payout, and the provider still holds this claim. Releasing hands the obligation back to the provider. Refused unless the ledger shows no payout for this obligation and no stored envelope that could still apply. Nothing is released automatically.', 'note');
    const nl = el('label', 'Why (recorded in the audit log and sent to the provider)'); nl.htmlFor = 'release-note';
    const n = el('input'); n.id = 'release-note'; n.autocomplete = 'off';
    const ml = el('label', ''); const m = el('input'); m.type = 'checkbox'; m.id = 'release-manual';
    ml.htmlFor = 'release-manual'; ml.append(m, document.createTextNode(' I released it at the provider myself (for a provider that cannot release)'));
    const cl = el('label', 'Type the intent id exactly'); cl.htmlFor = 'confirm-release';
    const c = el('input'); c.id = 'confirm-release'; c.autocomplete = 'off';
    const b = el('button', 'Release the claim', 'secondary'); b.type = 'button'; b.disabled = true;
    const upd = () => { b.disabled = c.value !== id || n.value.trim().length < 3; };
    n.addEventListener('input', upd); c.addEventListener('input', upd);
    b.addEventListener('click', () => act(id, 'release-claim', { note: n.value, manual: m.checked }));
    a.append(h, p, nl, n, ml, cl, c, b);
  } else if (rec && rec.providerClaimReleasedAt) {
    a.append(el('p', 'The provider claim was released at ' + rec.providerClaimReleasedAt + '.', 'note'));
  }
  const rc = await api('/api/cases/' + encodeURIComponent(id) + '/receipt');
  $('receipt').textContent = rc.status === 200 ? JSON.stringify(rc.body, null, 2) : 'No recovery for this case.';
  $('detail-h').focus();
}
async function act(id, what, body) {
  status('Working…');
  const r = await api('/api/cases/' + encodeURIComponent(id) + '/' + what, 'POST', body);
  status(what + ': ' + JSON.stringify(r.body), r.status >= 400);
  await refresh(); await openCase(id);
}
async function refresh() { await loadHealth(); await loadCases(); }
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault(); token = $('token').value; $('token').value = '';
  try { await refresh(); $('login').hidden = true; $('app').hidden = false; status('Signed in.'); $('health-h').focus(); }
  catch (err) { token = ''; status(err.message, true); }
});
$('scan').addEventListener('click', async () => {
  status('Scanning…');
  try { const s = (await api('/api/scan', 'POST')).body; status('Scan: ledger ' + s.ledger + ', provider ' + (s.providerOk ? 'ok' : 'UNAVAILABLE')); await refresh(); }
  catch (err) { status(err.message, true); }
});
$('health-h').tabIndex = -1;
`;

export const WORKSPACE_ASSETS: Record<string, { type: string; body: string }> = {
  '/': { type: 'text/html; charset=utf-8', body: HTML },
  '/workspace.css': { type: 'text/css; charset=utf-8', body: CSS },
  '/workspace.js': { type: 'text/javascript; charset=utf-8', body: JS },
};
