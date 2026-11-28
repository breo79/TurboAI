import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_ENTRY = path.join(ROOT_DIR, 'src', 'index.js');
const BUILD_DIR = path.join(ROOT_DIR, 'build');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');

const BANNER = [
  '// Name: TurboAI',
  '// ID: turboai',
  '// Description: Modular AI programming assistant for TurboWarp.',
  '// License: MIT',
  '// Third-Party Notice: Includes scratchblocks (Copyright (c) 2013-2021, Tim Radvan, MIT License).'
].join('\n');

function readPackageVersion() {
  try {
    const raw = fs.readFileSync(PKG_PATH, 'utf8');
    const pkg = JSON.parse(raw);
    return typeof pkg.version === 'string' ? pkg.version : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function cleanBuildDir() {
  if (!fs.existsSync(BUILD_DIR)) {
    fs.mkdirSync(BUILD_DIR, { recursive: true });
    console.log('[packer] build/ directory initialized (nothing to clean).');
    return;
  }

  let removed = 0;
  for (const entry of fs.readdirSync(BUILD_DIR)) {
    if (entry.endsWith('.js') || entry.endsWith('.map')) {
      fs.unlinkSync(path.join(BUILD_DIR, entry));
      removed += 1;
    }
  }
  console.log(`[packer] Cleaned ${removed} build artifact(s) from build/.`);
}

function formatEsbuildError(err) {
  if (err && Array.isArray(err.errors) && err.errors.length > 0) {
    return err.errors
      .map((item) => {
        const loc = item.location
          ? `${item.location.file}:${item.location.line}:${item.location.column}`
          : 'unknown';
        return `  [error] ${loc} - ${item.text}`;
      })
      .join('\n');
  }
  return err?.message || String(err);
}

async function runBuild({ dev }) {
  const start = Date.now();
  const version = readPackageVersion();

  if (!fs.existsSync(SRC_ENTRY)) {
    console.error(`[packer] Entry file not found: ${SRC_ENTRY}`);
    process.exit(1);
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });

  const outfile = path.join(BUILD_DIR, dev ? 'turboai.dev.js' : 'turboai.js');

  try {
    await esbuild.build({
      entryPoints: [SRC_ENTRY],
      outfile,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['es2020'],
      minify: !dev,
      sourcemap: dev,
      keepNames: dev,
      legalComments: 'none',
      banner: {
        js: BANNER
      },
      define: {
        __TURBOAI_DEV__: dev ? 'true' : 'false',
        __TURBOAI_VERSION__: JSON.stringify(version)
      },
      logLevel: 'silent'
    });

    const stats = fs.statSync(outfile);
    const sizeKb = (stats.size / 1024).toFixed(2);
    const elapsedMs = Date.now() - start;
    const mode = dev ? 'development' : 'production';
    const relOut = path.relative(ROOT_DIR, outfile);

    console.log(
      `[packer] Built ${relOut} (${sizeKb} KB, ${mode} mode) in ${elapsedMs}ms.`
    );
  } catch (err) {
    console.error('[packer] Build failed:');
    console.error(formatEsbuildError(err));
    process.exit(1);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));

  if (args.has('--clean')) {
    cleanBuildDir();
    return;
  }

  const dev = args.has('--dev');
  await runBuild({ dev });
}

main();
