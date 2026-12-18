/**
 * `pnpm check` must be deterministic and free of public network calls, payment effects and live credentials.
 * Every unit/integration test runs with a fetch that refuses anything that is not loopback.
 * Live testnet work lives in scripts/ (demo:testnet, verify:testnet, evidence:verify), never in vitest.
 */
const realFetch = globalThis.fetch;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : (input as Request).url);
  if (!LOOPBACK.has(url.hostname)) {
    return Promise.reject(new Error(`PUBLIC_NETWORK_BLOCKED: tests may not call ${url.hostname}`));
  }
  return realFetch(input, init);
}) as typeof fetch;
