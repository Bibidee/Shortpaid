// Shortpaid demo video: scene timeline and per-frame rendering. window.setup(DATA) builds the timeline from the
// narration durations; window.renderFrame(t) sets every element for time t and resolves once images are decoded.
// Motion graphics are illustrations (labelled as such); footage comes from video/build/clips (real recordings).
/* global document, window */
'use strict';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const inout = (x) => ((x = clamp(x)), x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const out = (x) => 1 - Math.pow(1 - clamp(x), 3);
const back = (x) => {
  x = clamp(x);
  const c1 = 1.70158,
    c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
const prog = (t, a, d) => clamp((t - a) / d);
const lerp = (a, b, p) => a + (b - a) * p;
const $ = (s, r = document) => r.querySelector(s);
const FPS = 30;

// scene order, narration lines and pacing (seconds)
const SCENES = [
  { id: 'problem', lines: ['L01', 'L02', 'L03'], pre: 0.5, gap: 0.4, post: 1.0 },
  { id: 'consequence', lines: ['L04', 'L05'], pre: 0.35, gap: 0.45, post: 0.9 },
  { id: 'title', lines: [], fixed: 2.5 },
  { id: 'demo', lines: ['L06', 'L07', 'L08'], pre: 0.35, gap: 0.3, post: 0.9 },
  { id: 'operators', lines: ['L09', 'L10', 'L11', 'L12'], pre: 0.5, gap: 0.35, post: 0.6, clip: 'operator' },
  { id: 'verify', lines: ['L12b'], pre: 0.3, post: 0.8, clip: 'verify' },
  { id: 'receipt', lines: ['L13'], pre: 0.6, post: 2.6 },
  { id: 'anchor', lines: ['L14', 'L15'], pre: 0.4, gap: 0.4, post: 0.9, clip: 'provider' },
  { id: 'stats', lines: ['L16'], pre: 0.4, post: 1.4 },
  { id: 'close', lines: ['L17'], pre: 0.4, post: 3.2 },
];

let D, TL;
const sfx = [];

function build() {
  let t = 0;
  const cues = [];
  const scenes = [];
  for (const sc of SCENES) {
    const s = { ...sc, start: t, cues: {} };
    t += sc.pre ?? 0;
    if (sc.fixed) t += sc.fixed;
    sc.lines.forEach((id, i) => {
      const d = D.durations[id];
      s.cues[id] = { start: t, end: t + d };
      cues.push({ id, start: t, end: t + d, text: D.text[id] });
      t += d;
      if (i < sc.lines.length - 1) t += sc.gap ?? 0.35;
    });
    t += sc.post ?? 0.6;
    s.end = t;
    scenes.push(s);
  }
  return { scenes, cues, total: t };
}

// ---------------------------------------------------------------- clips
const clipEl = { A: $('#imgA'), B: $('#imgB') };
const panelEl = { A: $('#panelA'), B: $('#panelB') };
/** Piecewise-linear map from absolute time to clip seconds. points: [[t, clipT], ...] */
function mapClip(points, t) {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, c1] = points[i];
    const [t0, c0] = points[i - 1];
    if (t <= t1) return lerp(c0, c1, (t - t0) / (t1 - t0));
  }
  return points[points.length - 1][1];
}
/** Smoothly interpolated camera: keys [[t, {cx, cy, s}], ...], each move eases over `dur` seconds before its t. */
function camera(keys, t, dur = 0.9) {
  let v = keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [kt, kv] = keys[i];
    const p = inout(prog(t, kt - dur, dur));
    if (p <= 0) break;
    v = { cx: lerp(v.cx, kv.cx, p), cy: lerp(v.cy, kv.cy, p), s: lerp(v.s, kv.s, p) };
  }
  return v;
}
function showClip(slot, name, clipT, view, box) {
  const meta = D.clips[name];
  const n = clamp(Math.round(clipT * FPS) + 1, 1, meta.frames);
  const src = `../build/clips/${name}/${String(n).padStart(5, '0')}.jpg`;
  const img = clipEl[slot];
  const panel = panelEl[slot];
  panel.style.display = 'block';
  panel.style.left = box.x + 'px';
  panel.style.width = box.w + 'px';
  if (img.getAttribute('src') !== src) img.setAttribute('src', src);
  const k = (box.w / meta.width) * view.s; // px per source px
  const w = meta.width * k;
  const h = meta.height * k;
  let x = box.w / 2 - view.cx * w;
  let y = 540 - view.cy * h;
  x = clamp(x, box.w - w, 0);
  y = clamp(y, 1080 - h, 0);
  img.style.width = w + 'px';
  img.style.height = h + 'px';
  img.style.transform = `translate(${x}px, ${y}px)`;
}
function hideClips() {
  panelEl.A.style.display = 'none';
  panelEl.B.style.display = 'none';
}

// ---------------------------------------------------------------- overlays
function badge(kind, text, sub, t, s) {
  const b = $('#badge');
  if (!kind) {
    b.style.opacity = 0;
    return;
  }
  b.className = kind;
  const html = `<span class="dot"></span><span>${text}</span>${sub ? `<span class="sub">${sub}</span>` : ''}`;
  if (b.innerHTML !== html) b.innerHTML = html;
  const p = Math.min(out(prog(t, s.start + 0.2, 0.5)), 1 - prog(t, s.end - 0.35, 0.3));
  b.style.opacity = p;
  b.style.transform = `translateY(${(1 - p) * -14}px)`;
}
function caption(t) {
  const c = $('#caption');
  const cue = TL.cues.find((q) => t >= q.start - 0.05 && t < q.end + 0.25);
  if (!cue) {
    c.style.opacity = 0;
    return;
  }
  const span = c.firstElementChild;
  if (span.textContent !== cue.text) span.textContent = cue.text;
  c.style.opacity = Math.min(prog(t, cue.start - 0.05, 0.15), 1 - prog(t, cue.end + 0.1, 0.15));
}
function wipe(t) {
  // dip to cream at every scene boundary
  let o = 0;
  for (const s of TL.scenes.slice(1)) o = Math.max(o, 1 - Math.abs(t - s.start) / 0.28);
  o = Math.max(o, 1 - t / 0.35); // fade in at the start
  $('#wipe').style.opacity = clamp(o);
}

// ---------------------------------------------------------------- scene setup helpers
const scenesEl = {};
function root(id, html) {
  const el = document.createElement('div');
  el.className = 'scene';
  el.style.cssText = 'position:absolute;inset:0;display:none';
  el.innerHTML = html;
  $('#gfx').appendChild(el);
  scenesEl[id] = el;
  return el;
}
function set(el, opacity, dx = 0, dy = 0, sc = 1) {
  el.style.opacity = opacity;
  el.style.transform = `translate(${dx}px, ${dy}px) scale(${sc})`;
}
/** rise-in: opacity and 40px slide over 0.6 s starting at `a` */
function rise(el, t, a, dist = 40) {
  const p = out(prog(t, a, 0.6));
  set(el, p, 0, (1 - p) * dist);
  return p;
}
const LOGO = `<svg width="100%" height="100%" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="9" fill="#0e7c7b" stroke="#1b1f2a" stroke-width="2"/><rect x="7" y="8.5" width="18" height="6" rx="2" fill="#fff"/><rect x="7" y="17.5" width="10" height="6" rx="2" fill="#ff8a65"/></svg>`;

// ---------------------------------------------------------------- scenes
const R = {};

R.problem = {
  setup() {
    const r = D.run;
    root(
      'problem',
      `
      <div class="eyebrow">Illustration · the case shown later, live</div>
      <div class="h1" data-h="0">Ada cashes out.</div>
      <div class="h1" data-h="1">Stellar <em>confirms it.</em></div>
      <div class="h1" data-h="2">The provider <em class="warn">never noticed.</em></div>
      <div class="card" id="pw" style="left:120px;top:330px;width:500px;height:560px">
        <h3>Ada's wallet</h3>
        <div class="big">${r.amount} XLM</div>
        <div style="height:26px"></div>
        <div class="row"><span>To</span><b>Payment provider</b></div>
        <div class="row"><span>Memo</span><b class="mono">${r.memo}</b></div>
        <div class="row"><span>Network</span><b>Stellar testnet</b></div>
        <div class="btn" id="psend">Send payment</div>
      </div>
      <div class="card" id="pl" style="left:700px;top:330px;width:560px;height:560px;padding:34px 0 0">
        <h3 style="padding:0 34px">Stellar ledger</h3>
        <div class="ledger-row" style="top:96px">#${r.ledger - 3} <span>payment · 15.0000000</span></div>
        <div class="ledger-row" style="top:196px">#${r.ledger - 2} <span>payment · 0.5000000</span></div>
        <div class="ledger-row" style="top:296px">#${r.ledger - 1} <span>create account</span></div>
        <div class="ledger-row new" id="pnew" style="top:396px"><b>#${r.ledger}</b><span><b>${r.amount} XLM</b> · ${r.memo}</span><b style="margin-left:auto;color:#0a5f5e">✓</b></div>
      </div>
      <div class="card" id="pp" style="left:1340px;top:330px;width:460px;height:560px">
        <h3>Provider's record</h3>
        <div class="row"><span>Transfer</span><b class="mono">${r.intent}</b></div>
        <div class="row"><span>Expects</span><b>${r.amount} XLM</b></div>
        <div style="height:40px"></div>
        <div class="pill wait" id="ppill">⏳ Waiting for funds</div>
        <div class="fine" style="margin-top:22px">status: pending_sender</div>
      </div>
      <svg id="pfx" width="1920" height="1080" style="position:absolute;left:0;top:0;overflow:visible">
        <path id="parc" d="M 370 790 Q 640 300 960 470" fill="none" stroke="#0e7c7b" stroke-width="5" stroke-dasharray="10 12" />
        <g id="ptok"><circle r="44" fill="#ff8a65" stroke="#1b1f2a" stroke-width="4"/><text text-anchor="middle" dy="10" font-family="Bricolage" font-weight="800" font-size="28" fill="#1b1f2a">XLM</text></g>
        <line id="pgap" x1="1262" y1="772" x2="1340" y2="612" stroke="#c2321c" stroke-width="6" stroke-dasharray="14 10"/>
        <g id="pgapl"><rect x="1420" y="770" width="300" height="60" rx="14" fill="#ffe9e1" stroke="#1b1f2a" stroke-width="3"/><text x="1570" y="810" text-anchor="middle" font-family="Geist" font-weight="700" font-size="28" fill="#c2321c">Out of sync</text></g>
      </svg>`,
    );
  },
  update(t, s) {
    const el = scenesEl.problem;
    const c = s.cues;
    headlines(el, t, [c.L01.start, c.L02.start, c.L03.start], s.end);
    rise($('.eyebrow', el), t, s.start + 0.1, 20);
    rise($('#pw', el), t, s.start + 0.15);
    rise($('#pl', el), t, s.start + 0.3);
    rise($('#pp', el), t, s.start + 0.45);
    const press = prog(t, c.L01.end - 0.35, 0.25);
    const btn = $('#psend', el);
    btn.style.transform = `scale(${1 - 0.06 * Math.sin(Math.PI * press)})`;
    btn.textContent = t > c.L01.end - 0.1 ? 'Sent ✓' : 'Send payment';
    btn.style.background = t > c.L01.end - 0.1 ? '#0a5f5e' : '';
    // token travels to the ledger
    const arc = $('#parc', el);
    const tp = inout(prog(t, c.L02.start + 0.05, 1.0));
    const tok = $('#ptok', el);
    const pt = arc.getPointAtLength(arc.getTotalLength() * tp);
    tok.setAttribute('transform', `translate(${pt.x} ${pt.y}) scale(${tp > 0 && tp < 1 ? 1 : 0.001})`);
    arc.style.opacity = tp > 0 && tp < 1 ? 0.55 : 0;
    const nw = $('#pnew', el);
    const np = back(prog(t, c.L02.start + 1.0, 0.5));
    nw.style.opacity = clamp(np);
    nw.style.transform = `translateX(${(1 - np) * 60}px)`;
    if (!this.tick) {
      sfx.push({ t: c.L02.start + 1.0, kind: 'tick' }, { t: c.L03.start + 0.6, kind: 'low' });
      this.tick = 1;
    }
    // the gap
    const gp = out(prog(t, c.L03.start + 0.6, 0.6));
    $('#pgap', el).style.opacity = gp;
    $('#pgap', el).setAttribute('stroke-dashoffset', String(-t * 40));
    $('#pgapl', el).style.opacity = gp;
    const pill = $('#ppill', el);
    const pulse = t > c.L03.start ? 1 + 0.05 * Math.sin((t - c.L03.start) * 6) : 1;
    pill.style.transform = `scale(${pulse})`;
    pill.style.background = t > c.L03.start + 0.4 ? '#ffe9e1' : '';
  },
};

function headlines(el, t, starts, end) {
  const hs = el.querySelectorAll('[data-h]');
  hs.forEach((h, i) => {
    const a = starts[i];
    const b = i + 1 < starts.length ? starts[i + 1] : end + 1;
    const pin = out(prog(t, a - 0.15, 0.55));
    const pout = inout(prog(t, b - 0.25, 0.3));
    set(h, pin * (1 - pout), 0, (1 - pin) * 50 - pout * 30);
  });
}

R.consequence = {
  setup() {
    root(
      'consequence',
      `
      <div class="eyebrow">Illustration · what support does today</div>
      <div class="h1" data-h="0">Support has to <em class="warn">find out.</em></div>
      <div class="h1" data-h="1">Two fixes. <em class="warn">Two payouts.</em></div>
      <div class="card" id="ct" style="left:120px;top:300px;width:760px;height:600px">
        <h3>Support ticket #4821</h3>
        <div style="font:600 36px/1.3 var(--sans)">“I paid ${D.run.amount} XLM. It still says pending.”</div>
        <div class="fine" style="margin:10px 0 24px">— Ada, 2 hours ago</div>
        <div class="q" id="q0"><i>?</i> Right amount?</div>
        <div class="q" id="q1"><i>?</i> Right memo?</div>
        <div class="q" id="q2"><i>?</i> Did she pay twice?</div>
      </div>
      <div class="agent" id="ca" style="left:1000px;top:330px">Support agent A<span>clicks “refund Ada”</span></div>
      <div class="agent" id="cb" style="left:1000px;top:640px">Support agent B<span>clicks “refund Ada”</span></div>
      <div class="card" id="cp" style="left:1460px;top:440px;width:360px;height:330px;text-align:center">
        <h3>Payouts to Ada</h3>
        <div id="cn" style="font:800 150px/1 var(--display)">0</div>
        <div class="pill bad" id="cdup" style="margin-top:6px;font-size:26px">Duplicate payout</div>
      </div>
      <svg width="1920" height="1080" style="position:absolute;left:0;top:0">
        <path id="arA" d="M 1336 400 C 1400 400 1400 560 1456 570" fill="none" stroke="#1b1f2a" stroke-width="6" marker-end="url(#ah)"/>
        <path id="arB" d="M 1336 710 C 1400 710 1400 640 1456 640" fill="none" stroke="#c2321c" stroke-width="6" marker-end="url(#ah2)"/>
        <defs>
          <marker id="ah" markerWidth="10" markerHeight="10" refX="6" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#1b1f2a"/></marker>
          <marker id="ah2" markerWidth="10" markerHeight="10" refX="6" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#c2321c"/></marker>
        </defs>
      </svg>`,
    );
  },
  update(t, s) {
    const el = scenesEl.consequence;
    const c = s.cues;
    headlines(el, t, [c.L04.start, c.L05.start], s.end);
    rise($('.eyebrow', el), t, s.start + 0.05, 20);
    rise($('#ct', el), t, s.start + 0.1);
    const d4 = c.L04.end - c.L04.start;
    [0.44, 0.62, 0.8].forEach((f, i) => {
      const q = $('#q' + i, el);
      const p = back(prog(t, c.L04.start + d4 * f, 0.45));
      q.style.opacity = clamp(p);
      q.style.transform = `translateX(${(1 - p) * -40}px)`;
      if (!this['s' + i]) {
        sfx.push({ t: c.L04.start + d4 * f, kind: 'pop' });
        this['s' + i] = 1;
      }
    });
    const a = c.L05.start;
    rise($('#ca', el), t, a + 0.1, 30);
    rise($('#cb', el), t, a + 0.4, 30);
    rise($('#cp', el), t, a + 0.25, 30);
    const drawA = out(prog(t, a + 1.0, 0.5));
    const drawB = out(prog(t, a + 2.3, 0.5));
    for (const [id, p] of [
      ['#arA', drawA],
      ['#arB', drawB],
    ]) {
      const path = $(id, el);
      const L = path.getTotalLength();
      path.style.strokeDasharray = `${L}`;
      path.style.strokeDashoffset = `${L * (1 - p)}`;
      path.style.opacity = p > 0 ? 1 : 0;
    }
    const n = t > a + 2.8 ? 2 : t > a + 1.5 ? 1 : 0;
    const cn = $('#cn', el);
    cn.textContent = String(n);
    cn.style.color = n === 2 ? '#c2321c' : '';
    const bump = n === 2 ? 1 + 0.25 * Math.max(0, 1 - (t - (a + 2.8)) * 4) : 1;
    cn.style.transform = `scale(${bump})`;
    const dp = back(prog(t, a + 2.9, 0.4));
    $('#cdup', el).style.opacity = clamp(dp);
    $('#cdup', el).style.transform = `scale(${0.6 + 0.4 * dp})`;
    if (!this.k) {
      sfx.push({ t: a + 1.5, kind: 'tick' }, { t: a + 2.8, kind: 'low' });
      this.k = 1;
    }
  },
};

R.title = {
  setup() {
    root(
      'title',
      `<div style="position:absolute;left:0;right:0;top:300px;display:flex;flex-direction:column;align-items:center;gap:34px">
        <div style="display:flex;align-items:center;gap:36px"><div id="tl" style="width:170px;height:170px">${LOGO}</div><div class="wordmark" id="tw">Shortpaid</div></div>
        <div class="tag" id="tt">Find out what happened. Pay once.</div>
        <div class="pill" id="tp" style="font-size:26px;background:#fff">● Stellar testnet</div>
      </div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.title;
    const p = back(prog(t, s.start + 0.15, 0.6));
    $('#tl', el).style.transform = `scale(${clamp(p, 0, 1.2)}) rotate(${(1 - clamp(p)) * -20}deg)`;
    rise($('#tw', el), t, s.start + 0.3, 50);
    rise($('#tt', el), t, s.start + 0.7, 30);
    rise($('#tp', el), t, s.start + 1.0, 20);
    if (!this.k) {
      sfx.push({ t: s.start + 0.15, kind: 'swell' });
      this.k = 1;
    }
  },
};

R.demo = {
  // Diagram of the live run's decision. Every value comes from evidence/video/<run> (receipt.json, run.json) and
  // matches the exception report visible in the recorded operator footage.
  setup() {
    const r = D.run;
    const st = (n) => Number(n).toLocaleString('en-US');
    root(
      'demo',
      `
      <div class="eyebrow">Diagram of the live run's evidence · Stellar testnet · controlled provider fixture</div>
      <div class="h1" data-h="0">Side by <em>side.</em></div>
      <div class="h1" data-h="1">An <em>exact</em> match.</div>
      <div class="h1" data-h="2">One recovery, <em>proposed.</em></div>
      <div class="card" id="dp" style="left:110px;top:250px;width:560px;height:430px">
        <h3>Provider's record</h3>
        <div class="row"><span>Transfer</span><b class="mono">${r.intent}</b></div>
        <div class="row"><span>Expects</span><b class="mono">${st(r.stroops)} stroops</b></div>
        <div class="row"><span>Memo</span><b class="mono">${r.memo}</b></div>
        <div style="height:30px"></div>
        <div class="pill wait" id="dpill">⏳ pending_sender</div>
      </div>
      <div class="card" id="dl" style="left:1250px;top:250px;width:560px;height:430px">
        <h3>Stellar ledger · testnet</h3>
        <div class="row"><span>Operation</span><b class="mono">${r.opId}</b></div>
        <div class="row"><span>Ledger</span><b class="mono">${r.ledger}</b></div>
        <div class="row"><span>Amount</span><b class="mono">${st(r.stroops)} stroops</b></div>
        <div class="row"><span>Memo</span><b class="mono">${r.memo}</b></div>
        <div style="height:18px"></div>
        <div class="pill" style="background:#e3f4f2">✓ successful</div>
      </div>
      <div class="checks" id="dc">
        <div class="ck" id="dk0"><i>✓</i>Amount, to the stroop</div>
        <div class="ck" id="dk1"><i>✓</i>Memo, exactly</div>
        <div class="ck" id="dk2"><i>✓</i>No other payment fits</div>
        <div class="ck" id="dk3"><i>✓</i>Grace period (${r.graceS} s) passed</div>
      </div>
      <div class="card proposal" id="dprop">
        <div class="stamp">MATCHED</div>
        <div><b>Proposal: 1 recovery</b><span>${r.amount} XLM · evidence attached · waits for one operator</span></div>
      </div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.demo;
    const c = s.cues;
    headlines(el, t, [c.L06.start, c.L07.start, c.L08.start], s.end);
    rise($('.eyebrow', el), t, s.start + 0.05, 20);
    rise($('#dp', el), t, s.start + 0.15);
    rise($('#dl', el), t, s.start + 0.45);
    const d7 = c.L07.end - c.L07.start;
    [0.3, 0.45, 0.72, 0.9].forEach((f, i) => {
      const k = $('#dk' + i, el);
      const p = back(prog(t, c.L07.start + d7 * f, 0.4));
      k.style.opacity = clamp(p);
      k.style.transform = `translateX(${(1 - p) * -30}px)`;
    });
    // matching rows light up on both cards as the checks land
    const lit = (i, a) => {
      for (const id of ['#dp', '#dl']) {
        const rows = $(id, el).querySelectorAll('.row');
        const row = rows[id === '#dp' ? i : i + 1];
        if (row) row.style.background = t > a ? '#e3f4f2' : '';
      }
    };
    lit(1, c.L07.start + d7 * 0.3);
    lit(2, c.L07.start + d7 * 0.45);
    const pp = back(prog(t, c.L08.start + 0.2, 0.5));
    const prop = $('#dprop', el);
    prop.style.opacity = clamp(pp);
    prop.style.transform = `translateX(-50%) scale(${0.85 + 0.15 * clamp(pp)})`;
    if (!this.k) {
      [0.3, 0.45, 0.72, 0.9].forEach((f) => sfx.push({ t: c.L07.start + d7 * f, kind: 'pop' }));
      sfx.push({ t: c.L08.start + 0.2, kind: 'tick' });
      this.k = 1;
    }
  },
};

R.operators = {
  setup() {
    root(
      'operators',
      `<div class="divider"></div>
       <div class="plabel" style="left:48px;top:118px">Operator session 1</div>
       <div class="plabel" style="left:1010px;top:118px">Operator session 2</div>
       <div class="pill" id="osame" style="position:absolute;left:760px;top:190px;background:#fff;font-size:28px">⚡ Both press “Approve” at once</div>
       <div class="callout" id="oA" style="left:60px;top:250px"></div>
       <div class="callout" id="oB" style="left:1022px;top:250px"></div>
       <div class="lens" id="lA" style="left:40px"><small>Server response, as recorded</small><code></code></div>
       <div class="lens" id="lB" style="left:1002px"><small>Server response, as recorded</small><code></code></div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.operators;
    const c = s.cues;
    const m = D.clips['operator-1'].marks;
    const ev = D.run.events; // clip seconds of the visible results
    const ct = mapClip(
      [
        [s.start, ev.typeStart],
        [c.L09.end + 0.1, ev.approvePress],
        [c.L10.start + 0.5, ev.approveShown],
        [c.L10.end + 0.3, ev.approveShown + 2.2],
        [c.L11.start, m.resume - 0.2],
        [c.L11.start + 2.0, ev.resumeShown - 0.3],
        [c.L11.end, ev.resumeShown + 2.2],
        [c.L12.start, m.again - 0.2],
        [c.L12.start + 2.2, ev.againShown],
        [s.end, ev.againShown + 1.6],
      ],
      t,
    );
    const zoomAt = (a, b) => out(prog(t, a, 0.6)) * (1 - inout(prog(t, b - 0.4, 0.5)));
    const z = Math.max(
      zoomAt(c.L10.start + 0.4, c.L11.start + 0.6),
      zoomAt(c.L11.start + 2.0, c.L12.start + 0.4),
      zoomAt(c.L12.start + 2.2, s.end + 1),
    );
    const view = { cx: 0.5, cy: lerp(0.5, 0.7, z), s: lerp(1, 1.06, z) };
    showClip('A', 'operator-1', ct, view, { x: 0, w: 958 });
    showClip('B', 'operator-2', ct, view, { x: 962, w: 958 });
    badge(
      'live',
      'LIVE · STELLAR TESTNET',
      `${D.run.date} · controlled provider fixture · testnet XLM, not fiat`,
      t,
      s,
    );
    rise(el.querySelectorAll('.plabel')[0], t, s.start + 0.3, 20);
    rise(el.querySelectorAll('.plabel')[1], t, s.start + 0.3, 20);
    const same = $('#osame', el);
    const sp = out(prog(t, c.L09.end - 1.4, 0.4)) * (1 - prog(t, c.L10.start + 0.8, 0.3));
    set(same, sp, 0, (1 - sp) * 20);
    // callouts follow the recorded outcomes
    const o = D.run.outcome;
    const phases = [
      [c.L10.start + 0.4, c.L11.start + 0.3, o.approve],
      [c.L11.start + 2.0, c.L12.start + 0.3, o.resume],
      [c.L12.start + 2.2, s.end + 1, o.again],
    ];
    for (const slot of ['A', 'B']) {
      const box = $('#o' + slot, el);
      let shown = 0;
      for (const [a, b, outc] of phases) {
        const p = back(prog(t, a, 0.45)) * (1 - prog(t, b - 0.25, 0.25));
        const spec = outc[slot];
        if (p > 0.001 && spec) {
          box.className = 'callout ' + spec.kind;
          box.innerHTML = `${spec.title}<small>${spec.detail}</small>`;
          box.style.opacity = clamp(p);
          box.style.transform = `scale(${0.85 + 0.15 * p})`;
          const lens = $('#l' + slot, el);
          const code = $('code', lens);
          if (code.textContent !== spec.json) code.textContent = spec.json;
          lens.style.opacity = clamp(p);
          lens.style.transform = `translateY(${(1 - clamp(p)) * 24}px)`;
          shown = 1;
        }
      }
      if (!shown) {
        box.style.opacity = 0;
        $('#l' + slot, el).style.opacity = 0;
      }
    }
    if (!this.k) {
      for (const [a] of phases) sfx.push({ t: a, kind: 'pop' });
      this.k = 1;
    }
  },
};

R.verify = {
  update(t, s) {
    const c = s.cues;
    const m = D.clips.verify.marks;
    const ct = mapClip(
      [
        [s.start, 0.9],
        [c.L12b.start + 1.2, m.check],
        [c.L12b.start + 2.0, m.check + 1.6],
        [s.end, D.clips.verify.frames / FPS - 0.2],
      ],
      t,
    );
    const view = camera(
      [
        [s.start, { cx: 0.36, cy: 0.33, s: 1.35 }],
        [c.L12b.start + 2.2, { cx: 0.4, cy: 0.42, s: 1.55 }],
      ],
      t,
    );
    showClip('A', 'verify', ct, view, { x: 0, w: 1920 });
    badge(
      'live',
      'LIVE · YOUR BROWSER READS HORIZON',
      'Stellar testnet · no Shortpaid code in the path',
      t,
      s,
    );
  },
};

R.receipt = {
  setup() {
    const lines = D.verifier
      .map((l) => {
        const m = /^(\S+)\s+(.*)$/.exec(l.text);
        const cls = l.kind;
        return m && l.kind !== 'cmd' && l.kind !== 'result'
          ? `<div class="ln ${cls}${l.hl ? ' hl' : ''}"><span class="k">${m[1]}</span>${escapeHtml(m[2])}</div>`
          : `<div class="ln ${cls}">${escapeHtml(l.text)}</div>`;
      })
      .join('');
    root(
      'receipt',
      `<div class="eyebrow" style="top:84px">Published verifier · npm @shortpaid/receipts · real output</div>
       <div class="term"><div class="bar"><i></i><i></i><i></i><span style="margin-left:14px">~/empty-folder</span></div><div class="body">${lines}</div></div>
       <div class="lens big" id="rlens"><small>CHAIN_VERIFIED · read from the public ledger</small><code>${escapeHtml(D.verifierFocus)}</code></div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.receipt;
    const c = s.cues;
    rise($('.term', el), t, s.start + 0.05, 30);
    rise($('.eyebrow', el), t, s.start + 0.1, 16);
    const lns = el.querySelectorAll('.ln');
    const cmd = lns[0];
    const full = D.verifier[0].text;
    const typed = Math.round(full.length * clamp((t - s.start - 0.3) / 1.0));
    cmd.innerHTML = `<span class="cmd">${escapeHtml(full.slice(0, typed))}</span>`;
    const t0 = s.start + 1.5;
    const step = Math.max(0.18, (c.L13.end - 1.6 - t0) / (lns.length - 1));
    lns.forEach((ln, i) => {
      if (i === 0) return;
      const p = out(prog(t, t0 + (i - 1) * step, 0.25));
      ln.style.opacity = p;
      ln.style.transform = `translateY(${(1 - p) * 10}px)`;
    });
    const lp = out(prog(t, c.L13.end - 0.6, 0.5)) * (1 - prog(t, s.end - 0.35, 0.3));
    const lens = $('#rlens', el);
    lens.style.opacity = lp;
    lens.style.transform = `translate(-50%, ${(1 - lp) * 30}px)`;
    $('.term', el).style.filter = `opacity(${1 - 0.55 * lp})`;
    if (!this.k) {
      sfx.push({ t: c.L13.end - 0.6, kind: 'pop' });
      sfx.push({ t: t0 + (lns.length - 2) * step, kind: 'tick' });
      this.k = 1;
    }
  },
};
function escapeHtml(s) {
  return s.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);
}

R.anchor = {
  setup() {
    root(
      'anchor',
      `<div class="callout no" id="aref" style="left:1150px;top:170px;max-width:700px">Refuses to guess<small>REVIEW · AMBIGUOUS_ONE_TO_MANY</small></div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.anchor;
    const c = s.cues;
    const m = D.clips.provider.marks;
    const ct = mapClip(
      [
        [s.start, 0.3],
        [c.L14.start + 2.6, m.cases - 0.4],
        [c.L14.start + 4.2, m.reread - 0.3],
        [c.L14.end, m.reread + 4.2],
        [c.L15.start, m.ambiguous + 1.7],
        [s.end, m.ambiguous + 4.6],
      ],
      t,
    );
    const view = camera(
      [
        [s.start, { cx: 0.32, cy: 0.3, s: 1.35 }],
        [c.L14.start + 3.6, { cx: 0.5, cy: 0.45, s: 1.2 }],
        [c.L15.start + 0.4, { cx: 0.62, cy: 0.52, s: 1.45 }],
      ],
      t,
    );
    showClip('A', 'provider', ct, view, { x: 0, w: 1920 });
    badge('read', 'READ-ONLY · SDF TEST ANCHOR', 'testanchor.stellar.org · not ours · never acted on', t, s);
    const p = back(prog(t, c.L15.start + 1.2, 0.45)) * (1 - prog(t, s.end - 0.3, 0.25));
    const box = $('#aref', el);
    box.style.opacity = clamp(p);
    box.style.transform = `scale(${0.85 + 0.15 * p})`;
    if (!this.k) {
      sfx.push({ t: c.L15.start + 1.2, kind: 'pop' });
      this.k = 1;
    }
  },
};

R.stats = {
  setup() {
    const st = D.stats;
    root(
      'stats',
      `<div class="eyebrow">Re-run every number yourself · commands in the README</div>
       ${st
         .map(
           (x, i) =>
             `<div class="stat" id="st${i}" style="left:${i % 2 ? 1000 : 140}px;top:${i < 2 ? 170 : 540}px"><div class="n ${i % 2 ? 'teal' : ''}" data-v="${x.value}">${x.value}</div><div class="l">${x.label}</div><div class="s">${x.source}</div></div>`,
         )
         .join('')}
       <div class="fine" id="snpm" style="position:absolute;left:140px;top:920px;font-size:28px;color:#1b1f2a">On npm: <b>@shortpaid/core</b> · <b>@shortpaid/receipts</b> — neither package holds or moves funds</div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.stats;
    rise($('.eyebrow', el), t, s.start + 0.05, 16);
    D.stats.forEach((x, i) => {
      const box = $('#st' + i, el);
      const a = s.start + 0.2 + i * 0.45;
      rise(box, t, a, 40);
      const n = $('.n', box);
      const p = out(prog(t, a, 1.1));
      // fractions appear whole: a count-up through '7/8' would read as a failure rate
      n.textContent = /^\d+$/.test(x.value) ? String(Math.round(Number(x.value) * p)) : x.value;
    });
    rise($('#snpm', el), t, s.start + 2.4, 20);
    if (!this.k) {
      D.stats.forEach((_, i) => sfx.push({ t: s.start + 0.2 + i * 0.45, kind: 'pop' }));
      this.k = 1;
    }
  },
};

R.close = {
  setup() {
    root(
      'close',
      `<div style="position:absolute;left:140px;top:170px">
         <div style="display:flex;align-items:center;gap:30px"><div id="cl" style="width:120px;height:120px">${LOGO}</div><div class="wordmark" style="font-size:150px" id="cw">Shortpaid</div></div>
         <div class="tag" id="ct2" style="margin-top:40px;font-size:76px">Find out what happened.<br/><span style="background:#0e7c7b;color:#fff;padding:0 16px;border-radius:14px">Then pay once.</span></div>
         <div id="cu" style="margin-top:56px;font:600 36px/1.5 var(--sans)">shortpaid-proof.vercel.app<br/>github.com/Bibidee/Shortpaid</div>
         <div class="fine" id="cf" style="margin-top:34px;max-width:1500px">Stellar testnet only. Recovery is shown against a controlled provider fixture, and a testnet XLM transfer stands in for a payout (not fiat). SDF's test anchor is only read. Built for Stellar Hacks: Full Orbit.</div>
       </div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.close;
    const p = back(prog(t, s.start + 0.1, 0.6));
    $('#cl', el).style.transform = `scale(${clamp(p, 0, 1.2)})`;
    rise($('#cw', el), t, s.start + 0.2, 40);
    rise($('#ct2', el), t, s.start + 0.6, 40);
    rise($('#cu', el), t, s.cues.L17.end - 1.6, 24);
    rise($('#cf', el), t, s.cues.L17.end - 1.0, 16);
  },
};

// ---------------------------------------------------------------- entry points
window.setup = (data) => {
  D = data;
  TL = build();
  for (const s of TL.scenes) R[s.id].setup?.call(R[s.id]);
  // walk the whole timeline once so every scene registers its sound cues
  for (let t = 0; t < TL.total; t += 1 / FPS) frameSync(t);
  sfx.push(...TL.scenes.slice(1).map((s) => ({ t: s.start - 0.15, kind: 'whoosh' })));
  return {
    total: TL.total,
    cues: TL.cues,
    scenes: TL.scenes.map((s) => ({ id: s.id, start: s.start, end: s.end })),
    sfx,
  };
};

function frameSync(t) {
  const scene = TL.scenes.find((s) => t >= s.start && t < s.end) ?? TL.scenes[TL.scenes.length - 1];
  for (const id of Object.keys(scenesEl)) scenesEl[id].style.display = id === scene.id ? 'block' : 'none';
  if (!scene.clip) hideClips();
  else if (scene.clip !== 'operator') panelEl.B.style.display = 'none';
  if (!scene.clip) badge(null);
  R[scene.id].update.call(R[scene.id], t, scene);
  caption(t);
  wipe(t);
}

window.renderFrame = async (t) => {
  frameSync(t);
  const imgs = [clipEl.A, clipEl.B].filter((i) => i.offsetParent !== null && i.getAttribute('src'));
  await Promise.all(imgs.map((i) => i.decode().catch(() => undefined)));
  await document.fonts.ready;
};
