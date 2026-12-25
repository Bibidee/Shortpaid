// Screen capture for the demo video: Chrome DevTools screencast frames (high-quality JPEG, real timestamps) turned into
// a constant 30 fps image sequence, plus a drawn cursor that follows the page's real mouse events (headless Chrome
// draws none). Nothing here changes what the page does: clicks and typing are real Playwright input.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';

export const FPS = 30;

/** Injected before any page script: an arrow cursor and a click ring, pointer-events none, driven by real events. */
export const CURSOR_SCRIPT = `
(() => {
  const install = () => {
    if (document.getElementById('__vcursor')) return;
    const c = document.createElement('div');
    c.id = '__vcursor';
    c.innerHTML = '<svg width="28" height="28" viewBox="0 0 28 28"><path d="M4 2 L4 22 L9.5 17 L13 25 L16.5 23.5 L13 16 L20.5 16 Z" fill="#14171c" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: 'fixed', left: '-40px', top: '-40px', zIndex: 2147483647, pointerEvents: 'none', transition: 'transform 90ms ease-out', filter: 'drop-shadow(0 2px 3px rgba(0,0,0,.25))' });
    document.documentElement.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.left = (e.clientX - 4) + 'px'; c.style.top = (e.clientY - 2) + 'px'; }, true);
    addEventListener('mousedown', (e) => {
      c.style.transform = 'scale(0.86)';
      const r = document.createElement('div');
      Object.assign(r.style, { position: 'fixed', left: (e.clientX - 18) + 'px', top: (e.clientY - 18) + 'px', width: '36px', height: '36px', borderRadius: '50%', border: '3px solid #f2795a', zIndex: 2147483646, pointerEvents: 'none', transition: 'transform 420ms ease-out, opacity 420ms ease-out' });
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'scale(2.1)'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 500);
    }, true);
    addEventListener('mouseup', () => { c.style.transform = 'scale(1)'; }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', install); else install();
})();`;

export interface Capture {
  /** mark a named moment (seconds from the start of the clip) for the editor */
  mark(name: string): void;
  stop(): Promise<{ frames: number; seconds: number; marks: Record<string, number> }>;
}

/** Start recording `page` into `outDir` (cleared) as 00001.jpg… at FPS, scaled to width×height. */
export async function startCapture(
  page: Page,
  outDir: string,
  width: number,
  height: number,
): Promise<Capture> {
  const raw = resolve(`${outDir}.raw`);
  outDir = resolve(outDir);
  rmSync(raw, { recursive: true, force: true });
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; t: number }[] = [];
  const marks: Record<string, number> = {};
  const t0 = Date.now() / 1000;
  cdp.on(
    'Page.screencastFrame',
    (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      const file = join(raw, `${String(frames.length).padStart(6, '0')}.jpg`);
      writeFileSync(file, Buffer.from(f.data, 'base64'));
      frames.push({ file, t: f.metadata.timestamp ?? Date.now() / 1000 });
      void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
    },
  );
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: width, maxHeight: height });
  return {
    mark(name) {
      marks[name] = Date.now() / 1000 - t0;
    },
    async stop() {
      const end = Date.now() / 1000;
      await cdp.send('Page.stopScreencast').catch(() => undefined);
      await new Promise((r) => setTimeout(r, 200));
      if (frames.length === 0) throw new Error('no frames captured');
      // the first frame is shown from t0, each frame lasts until the next one arrives
      const lines: string[] = [];
      frames.forEach((f, i) => {
        const next = i + 1 < frames.length ? frames[i + 1]!.t : end;
        const start = i === 0 ? Math.min(t0, f.t) : f.t;
        lines.push(`file '${f.file}'`, `duration ${Math.max(0.001, next - start).toFixed(4)}`);
      });
      lines.push(`file '${frames[frames.length - 1]!.file}'`);
      writeFileSync(`${raw}/list.txt`, lines.join('\n') + '\n');
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        `${raw}/list.txt`,
        '-vf',
        `fps=${FPS},scale=${width}:${height}:flags=lanczos,format=yuvj420p`,
        '-q:v',
        '2',
        `${outDir}/%05d.jpg`,
      ]);
      rmSync(raw, { recursive: true, force: true }); // only reached when ffmpeg succeeded
      const n = Number(execFileSync('sh', ['-c', `ls '${outDir}' | wc -l`], { encoding: 'utf8' }).trim());
      writeFileSync(`${outDir}.json`, JSON.stringify({ frames: n, fps: FPS, width, height, marks }, null, 2));
      return { frames: n, seconds: n / FPS, marks };
    },
  };
}

/** Scroll smoothly until `selector` sits comfortably inside the viewport; return its box. */
export async function bringIntoView(page: Page, selector: string) {
  const loc = page.locator(selector).first();
  await loc.waitFor({ state: 'visible' });
  const vh = page.viewportSize()?.height ?? 900;
  let box = await loc.boundingBox();
  if (box && (box.y < 70 || box.y + box.height > vh - 70)) {
    await smoothScroll(page, box.y - vh * 0.5, 700);
    await page.waitForTimeout(150);
    box = await loc.boundingBox();
  }
  return box;
}

/** Move the real mouse smoothly to the centre of `selector`, pause, then click it. */
export async function glideClick(
  page: Page,
  selector: string,
  opts: { pause?: number; steps?: number } = {},
) {
  const box = await bringIntoView(page, selector);
  if (!box) throw new Error(`not visible: ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: opts.steps ?? 28 });
  await page.waitForTimeout(opts.pause ?? 260);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
}

/** Glide to an element without clicking. */
export async function glideTo(page: Page, selector: string, steps = 28) {
  const box = await bringIntoView(page, selector);
  if (!box) throw new Error(`not visible: ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps });
}

/** Smooth scroll in small steps so the recording reads as a person scrolling. */
export async function smoothScroll(page: Page, dy: number, ms = 900) {
  const steps = Math.max(1, Math.round(ms / 16));
  for (let i = 0; i < steps; i++) {
    const p = (i + 1) / steps;
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    const prev = i / steps;
    const ep = prev < 0.5 ? 2 * prev * prev : 1 - Math.pow(-2 * prev + 2, 2) / 2;
    await page.evaluate((d) => window.scrollBy(0, d), dy * (e - ep));
    await page.waitForTimeout(16);
  }
}

/** Type like a person (fixed small delay), into a focused field. */
export async function typeSlow(page: Page, selector: string, text: string, delay = 38) {
  await page.locator(selector).first().click();
  await page.keyboard.type(text, { delay });
}
