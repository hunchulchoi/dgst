// Applies patches/ with patch-package, then regenerates the Prisma client.
// The production image installs with `npm ci --omit dev`, where patch-package
// is absent; patched packages are bundled into the build and the image copies
// the generated client from the build stage, so skipping is safe there.
//
// npm install deletes node_modules/.prisma. The bots run straight from the
// checkout, so without regenerating they crash with
// "Cannot find module '.prisma/client/default'".
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

try {
  require.resolve('patch-package/package.json');
} catch {
  console.log('patch-package not installed; skipping patches (production install).');
  process.exit(0);
}

const patched = spawnSync('npx', ['--no-install', 'patch-package', '--error-on-fail'], {
  stdio: 'inherit',
  shell: process.platform === 'win32'
});
if (patched.status !== 0) process.exit(patched.status ?? 1);

// The Docker build stage runs npm ci before copying prisma/; it generates later.
if (!existsSync('prisma/schema.prisma')) {
  console.log('prisma/schema.prisma not found; skipping prisma generate.');
  process.exit(0);
}

// prisma.config.ts requires DATABASE_URL, but generate never connects.
const generated = spawnSync('npx', ['--no-install', 'prisma', 'generate'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL || 'postgresql://placeholder@127.0.0.1:1/placeholder'
  }
});
process.exit(generated.status ?? 1);
