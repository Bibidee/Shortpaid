// Shortpaid film: scene timeline and per-frame rendering. window.setup(DATA) builds the timeline from the narration
// durations; window.renderFrame(t) sets every element for time t and resolves once images are decoded.
// Two kinds of scene: footage of the public /live page (video/build/clips, real runs on Stellar Testnet) and drawn
// scenes, which are labelled as illustrations. Footage that plays faster than real time says so on screen.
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
  { id: 'problem', lines: ['P1', 'P2', 'P3'], pre: 0.5, gap: 0.45, post: 0.9 },
  { id: 'title', lines: ['T1'], pre: 0.7, post: 0.7 },
  { id: 'run', lines: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'], pre: 0.6, gap: 0.75, post: 1.5, clip: true },
  { id: 'paid', lines: ['A1', 'A2', 'A3'], pre: 0.5, gap: 0.8, post: 1.9, clip: true },
  { id: 'receipt', lines: ['C1'], pre: 0.6, post: 2.2 },
  { id: 'who', lines: ['W1'], pre: 0.4, post: 1.4 },
  { id: 'close', lines: ['Z1', 'Z2'], pre: 0.5, gap: 0.5, post: 3.4 },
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

// ---------------------------------------------------------------- footage of /live
// Each clip is one tall page (page pixels, 1000 wide) with a time for every frame. A shot is a page rectangle
// {x, y, w}: the camera shows w page pixels across the full 1920, with (x, y) in the top left corner.
const clipImg = $('#imgA');
const clipPanel = $('#panelA');
/** Piecewise-linear map from film time to clip seconds, and its speed. points: [[t, clipT], ...] */
function mapClip(points, t) {
  if (t <= points[0][0]) return { at: points[0][1], speed: 0 };
  for (let i = 1; i < points.length; i++) {
    const [t1, c1] = points[i];
    const [t0, c0] = points[i - 1];
    if (t <= t1) return { at: lerp(c0, c1, (t - t0) / (t1 - t0)), speed: (c1 - c0) / (t1 - t0) };
  }
  return { at: points[points.length - 1][1], speed: 0 };
}
/** Smooth camera: keys [[t, shot], ...]; each move eases over `dur` seconds and arrives at its t. */
function camera(keys, t, dur = 0.8) {
  let v = keys[0][1];
  for (const [kt, kv] of keys.slice(1)) {
    const p = inout(prog(t, kt - dur, dur));
    if (p <= 0) break;
    v = { x: lerp(v.x, kv.x, p), y: lerp(v.y, kv.y, p), w: lerp(v.w, kv.w, p) };
  }
  return v;
}
// the footage sits between the bar at the top and the caption bar at the bottom, so neither ever covers the page
const TOP = 84;
const BOTTOM = 930;
/** the shot that centres page rows `from`..`to`, `w` page pixels wide */
function frameOn(clip, from, to, w = 1000, x = 0) {
  const b = clip.boxes;
  const top = b[from].y;
  const bottom = b[to].y + b[to].h;
  const k = w / 1920;
  return { x, y: (top + bottom) / 2 - ((BOTTOM - TOP) / 2) * k, w };
}
function showClip(name, clipT, shot) {
  const clip = D.clips[name];
  let lo = 0;
  let hi = clip.frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (clip.frames[mid] <= clipT) lo = mid;
    else hi = mid - 1;
  }
  const src = `../build/clips/${name}/${String(lo + 1).padStart(5, '0')}.jpg`;
  clipPanel.style.display = 'block';
  if (clipImg.getAttribute('src') !== src) clipImg.setAttribute('src', src);
  const k = 1920 / shot.w;
  const y = clamp(shot.y, 0, clip.height - (BOTTOM - TOP) / k);
  const x = clamp(shot.x, 0, clip.width - shot.w);
  clipImg.style.width = clip.width * k + 'px';
  clipImg.style.height = clip.height * k + 'px';
  clipImg.style.transform = `translate(${-x * k}px, ${-y * k}px)`;
  return { px: (v) => (v - x) * k, py: (v) => TOP + (v - y) * k, k };
}
/** a coral frame around a page box, drawn by the film (not part of the page) */
function spot(el, view, box, p, pad = 8) {
  el.style.opacity = p;
  el.style.left = view.px(box.x - pad) + 'px';
  el.style.top = view.py(box.y - pad) + 'px';
  el.style.width = (box.w + 2 * pad) * view.k + 'px';
  el.style.height = (box.h + 2 * pad) * view.k + 'px';
}
const pulseOf = (t, a, b) => out(prog(t, a, 0.35)) * (1 - prog(t, b - 0.3, 0.3));

// ---------------------------------------------------------------- overlays
function badge(s, t) {
  const p = s.clip ? Math.min(out(prog(t, s.start + 0.2, 0.5)), 1 - prog(t, s.end - 0.35, 0.3)) : 0;
  $('#badge').style.opacity = p;
  $('#speed').style.opacity = 0;
}
/** says so when the footage plays faster than real time, for long enough to read */
function speedLabel(points, t) {
  let text = '';
  for (let i = 1; i < points.length; i++) {
    const [t0, c0] = points[i - 1];
    const [t1, c1] = points[i];
    const speed = (c1 - c0) / (t1 - t0);
    if (speed >= 1.25 && t1 - t0 > 0.3 && t >= t0 && t < Math.max(t1, t0 + 1.4)) {
      text = `▶▶ Sped up ${speed < 3 ? speed.toFixed(1).replace('.0', '') : Math.round(speed)}×`;
    }
  }
  const el = $('#speed');
  if (text && el.textContent !== text) el.textContent = text;
  el.style.opacity = text ? 1 : 0;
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

// ---------------------------------------------------------------- scene helpers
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

function escapeHtml(s) {
  return s.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);
}

// ---------------------------------------------------------------- scenes
const R = {};

R.problem = {
  setup() {
    root(
      'problem',
      `
      <div class="eyebrow">Illustration · an example, not a real customer</div>
      <div class="h1" data-h="0">Ada sends <em>2 XLM.</em></div>
      <div class="h1" data-h="1">The provider <em class="warn">missed it.</em></div>
      <div class="h1" data-h="2">Pay her by hand? <em class="warn">Risky.</em></div>
      <div class="card" id="pl" style="left:120px;top:290px;width:760px;height:310px">
        <h3>Stellar ledger</h3>
        <div class="big" id="plb">2 XLM received</div>
        <div class="pill ok" id="plp" style="margin-top:34px;font-size:40px">✓ Confirmed</div>
      </div>
      <div class="card" id="pp" style="left:1040px;top:290px;width:760px;height:310px">
        <h3>Provider’s record</h3>
        <div class="big">Expects 2 XLM</div>
        <div class="pill wait" id="ppill" style="margin-top:34px;font-size:40px">⏳ Waiting for payment</div>
      </div>
      <div id="pneq">≠</div>
      <div id="pq" style="position:absolute;left:120px;top:650px;width:1680px;display:flex;gap:40px;align-items:stretch">
        <div class="risk" id="pr0">Two people press the button</div>
        <div class="risk" id="pr1">She was already paid</div>
        <div class="risk bad" id="pr2">Paid twice</div>
      </div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.problem;
    const c = s.cues;
    headlines(el, t, [c.P1.start, c.P2.start, c.P3.start], s.end);
    rise($('.eyebrow', el), t, s.start + 0.1, 20);
    rise($('#pl', el), t, s.start + 0.2);
    rise($('#pp', el), t, s.start + 0.4);
    const d1 = c.P1.end - c.P1.start;
    const sent = c.P1.start + d1 * 0.55;
    const ok = c.P1.start + d1 * 0.8;
    $('#plb', el).style.opacity = lerp(0.12, 1, out(prog(t, sent, 0.4)));
    const pk = back(prog(t, ok, 0.45));
    $('#plp', el).style.opacity = clamp(pk);
    $('#plp', el).style.transform = `scale(${0.7 + 0.3 * pk})`;
    const miss = c.P2.start + 0.9;
    const np = back(prog(t, miss, 0.45));
    $('#pneq', el).style.opacity = clamp(np);
    $('#pneq', el).style.transform = `translate(-50%, -50%) scale(${0.5 + 0.5 * np})`;
    const pill = $('#ppill', el);
    pill.style.background = t > miss ? '#ffe9e1' : '';
    pill.style.transform = `scale(${t > miss ? 1 + 0.03 * Math.sin((t - miss) * 6) : 1})`;
    const d3 = c.P3.end - c.P3.start;
    const at = [0.3, 0.56, 0.8].map((f) => c.P3.start + d3 * f);
    at.forEach((a, i) => rise($('#pr' + i, el), t, a, 30));
    if (!this.k) {
      sfx.push({ t: sent, kind: 'pop' }, { t: ok, kind: 'tick' }, { t: miss, kind: 'low' });
      sfx.push({ t: at[0], kind: 'pop' }, { t: at[1], kind: 'pop' }, { t: at[2], kind: 'low' });
      this.k = 1;
    }
  },
};

R.title = {
  setup() {
    root(
      'title',
      `<div style="position:absolute;left:0;right:0;top:270px;display:flex;flex-direction:column;align-items:center;gap:44px">
        <div style="display:flex;align-items:center;gap:36px"><div id="tl" style="width:180px;height:180px">${LOGO}</div><div class="wordmark" id="tw">Shortpaid</div></div>
        <div class="tag" id="tt" style="font-size:76px">Check the ledger first.</div>
        <div class="tag" id="tu" style="font-size:76px"><span class="mark">One payout, or none.</span></div>
      </div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.title;
    const p = back(prog(t, s.start + 0.15, 0.6));
    $('#tl', el).style.transform = `scale(${clamp(p, 0, 1.2)}) rotate(${(1 - clamp(p)) * -20}deg)`;
    rise($('#tw', el), t, s.start + 0.3, 50);
    rise($('#tt', el), t, s.cues.T1.start + 0.2, 30);
    rise($('#tu', el), t, s.cues.T1.start + 2.0, 30);
    if (!this.k) {
      sfx.push({ t: s.start + 0.15, kind: 'swell' });
      this.k = 1;
    }
  },
};

R.run = {
  setup() {
    root('run', '<div class="spot" id="rs0"></div><div class="spot" id="rs1"></div>');
  },
  update(t, s) {
    const el = scenesEl.run;
    const c = s.cues;
    const clip = D.clips.missed;
    const m = clip.marks;
    const half = (q) => (c[q].start + c[q].end) / 2;
    const points = [
      [s.start, Math.max(0, m.press - (c.R1.end + 0.1 - s.start))],
      [c.R1.end + 0.1, m.press],
      [c.R1.end + 0.6, m.press + 0.5],
      [c.R2.start + 0.9, m.paid + 0.05],
      [half('R2'), m.paid + 0.6],
      [half('R2') + 1, m.found - 0.05],
      [c.R3.start - 0.1, m.found + 0.05],
      [half('R3'), m.wait + 1.8],
      [c.R4.start - 0.5, m.waited - 0.1],
      [c.R4.start - 0.3, m.approve + 0.05],
      [c.R4.end - 0.5, m.approve + 1.5],
      [c.R5.start - 0.1, m.sent + 0.1],
      [c.R6.end, Math.min(m.end, m.sent + 2.6)],
    ];
    const at = (row, last, w, x) => frameOn(clip, row, last, w, x);
    const shot = camera(
      [
        [s.start, { x: 0, y: 225, w: 1000 }],
        [c.R1.start + 3.4, at('cases', 'button')],
        [c.R2.start + 0.5, at('paid', 'record', 800, 20)],
        [c.R3.start + 0.3, at('found', 'wait', 860, 20)],
        [c.R4.start + 0.4, at('proposed', 'approve')],
        [c.R5.start + 0.6, at('sent', 'again')],
        [c.R6.start + 0.2, at('result', 'result')],
      ],
      t,
    );
    const view = showClip('missed', mapClip(points, t).at, shot);
    speedLabel(points, t);
    const b = clip.boxes;
    const halfBox = (q, side) => ({ ...b[q], x: b[q].x + (side ? b[q].w / 2 + 4 : 0), w: b[q].w / 2 - 4 });
    const d4 = c.R4.end - c.R4.start;
    const okAt = c.R4.start + d4 * 0.55;
    const noAt = c.R4.start + d4 * 0.78;
    const row = { ...halfBox('approve', t >= noAt), y: b.approve.y + 48, h: b.approve.h - 56 };
    spot($('#rs0', el), view, row, t >= noAt ? pulseOf(t, noAt, c.R4.end + 0.5) : pulseOf(t, okAt, noAt));
    spot($('#rs1', el), view, b.result, pulseOf(t, c.R6.start + 0.3, s.end), 2);
    if (!this.k) {
      for (const a of [c.R1.end + 0.1, okAt, noAt, c.R5.start + 0.5]) sfx.push({ t: a, kind: 'pop' });
      sfx.push({ t: c.R6.start + 0.3, kind: 'tick' });
      this.k = 1;
    }
  },
};

R.paid = {
  setup() {
    root('paid', '<div class="spot" id="as0"></div><div class="spot" id="as1"></div>');
  },
  update(t, s) {
    const el = scenesEl.paid;
    const c = s.cues;
    const clip = D.clips['already-paid'];
    const m = clip.marks;
    const b = clip.boxes;
    const d1 = c.A1.end - c.A1.start;
    const press = c.A1.start + d1 * 0.28;
    const mid2 = c.A2.start + (c.A2.end - c.A2.start) * 0.55;
    const points = [
      [s.start, m.press - (press - s.start)],
      [press, m.press],
      [press + 0.4, m.press + 0.4],
      [c.A1.start + d1 * 0.5, m.earlier + 0.05],
      [c.A1.end + 0.2, m.earlier + 1.8],
      [c.A1.end + 0.7, m.found + 0.1],
      [mid2 - 0.4, m.waited - 0.1],
      [mid2 - 0.2, m.approve + 0.05],
      [s.end, Math.min(m.end, m.result + 3)],
    ];
    const at = (row, last, w, x) => frameOn(clip, row, last, w, x);
    const shot = camera(
      [
        [s.start, at('cases', 'button')],
        [c.A1.start + d1 * 0.52, at('earlier', 'record', 800, 20)],
        [c.A2.start + 0.1, at('found', 'wait', 860, 20)],
        [mid2 + 0.4, at('stops', 'stops', 900, 20)],
        [c.A3.start + 0.1, at('approve', 'approve')],
        [c.A3.end + 0.1, at('result', 'result')],
      ],
      t,
    );
    const view = showClip('already-paid', mapClip(points, t).at, shot);
    speedLabel(points, t);
    spot($('#as0', el), view, b.earlier, pulseOf(t, c.A1.start + d1 * 0.62, c.A1.end + 0.2), 0);
    const last = t > c.A3.start - 0.8;
    spot(
      $('#as1', el),
      view,
      last ? b.result : b.stops,
      last ? pulseOf(t, c.A3.end + 0.1, s.end) : pulseOf(t, mid2 + 0.4, c.A3.start - 0.8),
      last ? 2 : 0,
    );
    if (!this.k) {
      sfx.push({ t: press, kind: 'pop' }, { t: c.A1.start + d1 * 0.62, kind: 'pop' });
      sfx.push({ t: mid2 + 0.3, kind: 'low' }, { t: c.A3.start + 0.3, kind: 'pop' });
      sfx.push({ t: c.A3.end + 0.1, kind: 'tick' });
      this.k = 1;
    }
  },
};

R.receipt = {
  setup() {
    const lines = D.verifier
      .map(
        (l) =>
          `<div class="ln ${l.kind}"><b>${escapeHtml(l.label)}</b><span>${escapeHtml(l.text)}</span></div>`,
      )
      .join('');
    root(
      'receipt',
      `<div class="eyebrow" style="top:84px">Real output, shortened · npm package @shortpaid/receipts</div>
       <div class="term"><div class="bar"><i></i><i></i><i></i><span style="margin-left:14px">an empty folder, nothing cloned</span></div>
       <div class="body"><div class="ln cmd"></div>${lines}</div></div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.receipt;
    const c = s.cues;
    rise($('.term', el), t, s.start + 0.05, 30);
    rise($('.eyebrow', el), t, s.start + 0.1, 16);
    const typed = Math.round(D.command.length * clamp((t - s.start - 0.4) / 1.6));
    $('.cmd', el).textContent = '$ ' + D.command.slice(0, typed);
    const lns = [...el.querySelectorAll('.ln')].slice(1);
    const t0 = s.start + 2.5;
    const last = c.C1.end - 1.9;
    const when = (i) => (i === lns.length - 1 ? c.C1.end + 0.1 : lerp(t0, last, i / (lns.length - 2)));
    lns.forEach((ln, i) => {
      const p = out(prog(t, when(i), 0.3));
      set(ln, p, 0, (1 - p) * 14);
      if (ln.classList.contains('hl')) ln.style.background = `rgba(61, 220, 151, ${0.2 * p})`;
    });
    if (!this.k) {
      lns.forEach((_, i) => sfx.push({ t: when(i), kind: i === lns.length - 1 ? 'tick' : 'pop' }));
      this.k = 1;
    }
  },
};

R.who = {
  setup() {
    root(
      'who',
      `<div class="eyebrow">Who it is for</div>
       <div class="h1" id="wh" style="font-size:96px">The team that <em>sends the payouts.</em></div>
       <div class="card" id="w0" style="left:120px;top:310px;width:1040px;height:440px">
         <h3>Anchor or payout provider</h3>
         <div class="big" style="font-size:72px">Finds the missed payment. Approves one payout.</div>
         <div class="pill ok" style="margin-top:44px;font-size:38px">✓ Can pay, once, after a person approves</div>
       </div>
       <div class="card" id="w1" style="left:1220px;top:310px;width:580px;height:440px">
         <h3>Wallet</h3>
         <div class="big" style="font-size:60px">Sees the same evidence.</div>
         <div class="pill" style="margin-top:44px;font-size:38px;background:#fff">Read-only mode</div>
       </div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.who;
    const c = s.cues;
    const d = c.W1.end - c.W1.start;
    rise($('.eyebrow', el), t, s.start + 0.05, 20);
    rise($('#wh', el), t, s.start + 0.15, 40);
    rise($('#w0', el), t, c.W1.start + d * 0.16);
    rise($('#w1', el), t, c.W1.start + d * 0.68);
    if (!this.k) {
      sfx.push({ t: c.W1.start + d * 0.16, kind: 'pop' }, { t: c.W1.start + d * 0.68, kind: 'pop' });
      this.k = 1;
    }
  },
};

R.close = {
  setup() {
    root(
      'close',
      `<div class="wordmark" id="cw" style="position:absolute;left:140px;top:110px;font-size:120px;display:flex;align-items:center;gap:28px"><span style="width:110px;height:110px;display:block">${LOGO}</span>Shortpaid</div>
       <div class="tag" id="ca" style="position:absolute;left:140px;top:300px;font-size:104px">Try to make it pay twice.</div>
       <div id="cu">shortpaid-proof.vercel.app/live</div>
       <div class="fine" id="cg" style="position:absolute;left:144px;top:610px;font-size:36px;color:#1b1f2a">Code, evidence and limits: github.com/Bibidee/Shortpaid<br/>${D.stats}</div>
       <div class="fine" id="cf" style="position:absolute;left:144px;top:735px;font-size:32px;max-width:1640px">Testnet only, with a test provider we wrote. Test XLM stands in for the payout. It cannot see a bank payout or one of a different amount. No users yet.</div>`,
    );
  },
  update(t, s) {
    const el = scenesEl.close;
    const c = s.cues;
    rise($('#cw', el), t, s.start + 0.1, 30);
    rise($('#ca', el), t, s.start + 0.4, 40);
    rise($('#cu', el), t, c.Z1.start + 1.6, 30);
    rise($('#cg', el), t, c.Z1.end - 0.4, 20);
    rise($('#cf', el), t, c.Z2.start + 0.4, 20);
    if (!this.k) {
      sfx.push({ t: s.start + 0.2, kind: 'swell' }, { t: c.Z1.start + 1.6, kind: 'pop' });
      this.k = 1;
    }
  },
};

// ---------------------------------------------------------------- entry points
window.setup = (data) => {
  D = data;
  $('#badge .sub').textContent = `recorded ${D.recorded} on the public site · our own test provider`;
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
  if (!scene.clip) clipPanel.style.display = 'none';
  badge(scene, t);
  R[scene.id].update.call(R[scene.id], t, scene);
  caption(t);
  wipe(t);
}

/** the thumbnail: the two operators' answers from the recorded run, under a title */
window.renderThumbnail = async () => {
  for (const el of Object.values(scenesEl)) el.style.display = 'none';
  for (const id of ['#wipe', '#caption', '#badge', '#speed']) $(id).style.opacity = 0;
  const clip = D.clips.missed;
  const row = clip.boxes.approve;
  const w = 960;
  showClip('missed', clip.marks.approve + 1, { x: 20, y: row.y + 36, w });
  clipPanel.style.inset = '548px 0 0 0';
  $('#bar').innerHTML =
    '<div style="display:flex;align-items:center;gap:26px;height:150px;padding:0 60px;color:#fff;font:700 54px/1 var(--sans)">' +
    `<span style="width:76px;height:76px">${LOGO}</span>Shortpaid<span style="margin-left:auto;font:600 44px/1 var(--mono);letter-spacing:-0.03em">live on Stellar Testnet</span></div>`;
  const title = document.createElement('div');
  title.style.cssText =
    'position:absolute;left:60px;top:22px;font:800 196px/1.12 var(--display);letter-spacing:-0.045em';
  title.innerHTML =
    'Two operators.<br/><span class="mark" style="padding:0 26px;display:inline-block;margin-top:14px">One payout.</span>';
  $('#gfx').append(title);
  await clipImg.decode();
};

window.renderFrame = async (t) => {
  frameSync(t);
  if (clipPanel.style.display !== 'none') await clipImg.decode().catch(() => undefined);
  await document.fonts.ready;
};
