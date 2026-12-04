// Bundles the agent, scripts and tests into dist/ so they run with NO npm install
// (dependencies are inlined). Run: npm run build
import { build } from 'esbuild';
const entries = {
  agent: 'src/cli.js', check: 'scripts/check.mjs', 'new-wallets': 'scripts/new-wallets.mjs',
  'sign-message': 'scripts/sign-message.mjs', 'offline.test': 'test/offline.test.mjs', 'fallback.test': 'test/fallback.test.mjs',
};
await build({
  entryPoints: entries, outdir: 'dist', outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node',
  format: 'esm', target: 'node18', minify: true, legalComments: 'none', logLevel: 'error',
  banner: { js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" },
});
console.log('built dist/');
