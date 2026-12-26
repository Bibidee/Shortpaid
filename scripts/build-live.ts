// Bundles the /live server side (apps/live and the real Shortpaid packages it runs) into one file for the Vercel
// Function in api/live.js. The bundle is the same TypeScript the tests run, with no separate implementation.
import { build } from 'esbuild';

await build({
  entryPoints: ['apps/live/src/handler.ts'],
  outfile: 'apps/live/dist/handler.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // some dependencies are CommonJS and call require()
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
console.log('live: apps/live/dist/handler.mjs built');
