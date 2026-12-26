// The README banner (docs/img/banner.png), drawn from the brand fonts and logo.
//   node video/capture/banner.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const browser = await chromium.launch();
const ctx = await browser.newContext({ deviceScaleFactor: 2 });
const font = (f: string) => 'file://' + resolve('apps/web/src/fonts', f);
const logo = `<svg viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="9" fill="#0e7c7b" stroke="#1b1f2a" stroke-width="2"/><rect x="7" y="8.5" width="18" height="6" rx="2" fill="#fff"/><rect x="7" y="17.5" width="10" height="6" rx="2" fill="#ff8a65"/></svg>`;
const banner = await ctx.newPage();
await banner.setViewportSize({ width: 1280, height: 320 });
mkdirSync('var', { recursive: true });
const bannerFile = resolve('var/banner.html');
writeFileSync(
  bannerFile,
  `<style>
  @font-face{font-family:B;src:url(${font('Bricolage-Variable.woff2')})}
  @font-face{font-family:G;src:url(${font('Geist-Variable.woff2')})}
  body{margin:0;background:#faf7f2;font-family:G;color:#1b1f2a}
  .w{height:320px;display:flex;align-items:center;gap:44px;padding:0 70px;box-sizing:border-box;border-bottom:6px solid #1b1f2a}
  .l{width:150px;height:150px;flex:none}.l svg{width:100%;height:100%}
  h1{font:800 92px/1 B;margin:0;letter-spacing:-2px}
  p{font:600 34px/1.3 G;margin:16px 0 0}
  em{font-style:normal;background:#0e7c7b;color:#fff;padding:0 10px;border-radius:10px}
  small{display:block;margin-top:14px;font:500 24px G;color:#5b6170}
</style><div class="w"><div class="l">${logo}</div><div><h1>Shortpaid</h1>
<p>The ledger says paid. The provider says pending.<br/>Find out what happened, then <em>pay once.</em></p>
<small>Live on Stellar Testnet, no wallet needed · our own test provider · test money</small></div></div>`,
);
await banner.goto('file://' + bannerFile);
await banner.evaluate(() => document.fonts.ready);
await banner.screenshot({ path: 'docs/img/banner.png' });

await browser.close();
