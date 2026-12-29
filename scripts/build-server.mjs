// Bundles the server into one file, so that a host needs Node and nothing else.
import { build } from 'esbuild';

await build({
  entryPoints: { index: 'server/index.ts', check: 'server/check.ts', orders: 'server/orders-cli.ts' },
  outdir: 'dist-server',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
