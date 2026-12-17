import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const startedAt = performance.now();
const root = fileURLToPath(new URL('../', import.meta.url));

function verifyServerWizard() {
  const source = readFileSync(new URL('../server/ClarkServerInstall.html', import.meta.url));
  const dist = new URL('../dist/', import.meta.url);
  if (!source.equals(readFileSync(new URL('ClarkServerInstall.html', dist)))) {
    throw new Error('Published server wizard differs from the original HTML');
  }
  for (const legacy of ['ClarkServerInstall-HcYBkXFy.html', 'ClarkServerInstall-D8ar5dRg.html']) {
    const redirect = readFileSync(new URL(`assets/${legacy}`, dist), 'utf8');
    if (!redirect.includes('http-equiv="refresh" content="0;url=../ClarkServerInstall.html"')) {
      throw new Error(`Invalid server wizard redirect: ${legacy}`);
    }
  }
}

const label = process.env.npm_lifecycle_event || 'build';
const steps = [
  ['scripts/default-library-assets.mjs', 'prepare'],
  ['scripts/prepare-examples-config.mjs'],
  ['scripts/prepare-demo-assets.mjs'],
  ['scripts/user-guide-assets.mjs', 'prepare'],
  ['node_modules/vite/bin/vite.js', 'build', ...process.argv.slice(2)],
  ['scripts/default-library-assets.mjs', 'verify'],
  ['scripts/user-guide-assets.mjs', 'verify'],
];

try {
  for (const args of steps) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
    if (result.error) console.error(result.error.message);
    const code = result.status ?? (result.signal ? 128 + (constants.signals[result.signal] || 1) : 1);
    if (code !== 0) {
      process.exitCode = code;
      break;
    }
  }
  if (!process.exitCode) {
    verifyServerWizard();
    const deployment = process.env.CLARK_GUI_DEPLOYMENT === "lan" ? "lan" : "internet";
    writeFileSync(new URL("../dist/clark-deployment.json", import.meta.url), JSON.stringify({ deployment }) + "\n");
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const base = process.argv.find(arg => arg.startsWith('--base='))?.slice(7) || '/';
    writeFileSync(new URL('../dist/clark-gui.json', import.meta.url),
      JSON.stringify({ component: 'editor', version, base }) + '\n');
  }
} finally {
  console.log(`Время сборки [${label}]: ${((performance.now() - startedAt) / 60000).toFixed(2)} мин.`);
}
