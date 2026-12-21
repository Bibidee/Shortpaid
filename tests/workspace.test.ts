// Operator workspace (takeover §18): served only by the private loopback API; the page carries no data.
import { Script } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKSPACE_ASSETS, startOperatorServer, type OperatorServer } from '@shortpaid/runner';
import { World } from './helpers/world.ts';

const tok = 'o'.repeat(32);
let w: World;
let srv: OperatorServer | undefined;
afterEach(async () => {
  await srv?.close();
  srv = undefined;
  await w?.close();
});

describe('operator workspace', () => {
  it('the served script parses (a syntax error would make the sign-in form submit the token as a URL)', () => {
    expect(() => new Script(WORKSPACE_ASSETS['/workspace.js']!.body)).not.toThrow();
  });

  it('serves a data-free page with a strict CSP; data routes still need the token', async () => {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.recon.scan();
    srv = await startOperatorServer(w.recon, { token: tok });
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    const page = await fetch(srv.url + '/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    const html = await page.text();
    expect(html).not.toContain(s.intent.id);
    expect(html).not.toContain(w.receiving.publicKey);
    for (const p of ['/workspace.js', '/workspace.css']) expect((await fetch(srv.url + p)).status).toBe(200);
    // the script inserts API values as text, never as markup
    const js = await (await fetch(srv.url + '/workspace.js')).text();
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
    for (const p of [
      `/api/cases/${s.intent.id}/report`,
      `/api/cases/${s.intent.id}/shared-report`,
      '/api/health',
    ])
      expect((await fetch(srv.url + p)).status).toBe(401);
  });

  it('report, shared report and receipt routes', async () => {
    w = await World.create();
    const s = await w.createIntent('2.0000000');
    await w.drop(s);
    w.customerPays(s);
    await w.runPastGrace();
    await w.recon.scan();
    srv = await startOperatorServer(w.recon, { token: tok });
    const get = (p: string) => fetch(srv!.url + p, { headers: { authorization: `Bearer ${tok}` } });
    const rep = (await (await get(`/api/cases/${s.intent.id}/report`)).json()) as {
      finding: { classification: string };
    };
    expect(rep.finding.classification).toBe('MATCHED');
    const shared = await (await get(`/api/cases/${s.intent.id}/shared-report`)).text();
    expect(shared).not.toContain(s.intent.externalId);
    expect(shared).toContain('privateRefCommitments');
    expect((await get(`/api/cases/${s.intent.id}/receipt`)).status).toBe(404);
    const health = (await (await get('/api/health')).json()) as { mode: string; ok: boolean };
    expect(health).toMatchObject({ ok: true, mode: 'resolve' });
  });
});
