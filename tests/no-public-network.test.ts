import { expect, it } from 'vitest';

it('the check environment refuses public hosts and still allows loopback', async () => {
  await expect(fetch('https://horizon-testnet.stellar.org/')).rejects.toThrow(/PUBLIC_NETWORK_BLOCKED/);
  await expect(fetch('https://friendbot.stellar.org/?addr=G')).rejects.toThrow(/PUBLIC_NETWORK_BLOCKED/);
  await expect(fetch('http://127.0.0.1:9/')).rejects.not.toThrow(/PUBLIC_NETWORK_BLOCKED/);
});
