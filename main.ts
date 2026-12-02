// Token Radar v3 — entrypoint.
//
// Reads the frozen DefiLlama snapshot, fits the v3 model (a ridge fit on
// log market-cap over log TVL, blended in log space with a shrunk
// category median and the global median), ranks every rankable pre-token
// protocol by its implied value, and writes the board, the dashboard
// data, the dashboard files, the screenshots and the dossier.
//
// Usage:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot>
// With no --input it reads /input/snapshot.json; with no
// MAKEFUN_OUTPUT_DIR it writes /output. Node 22, standard library only.
//
// The run is deterministic: the same snapshot bytes always produce the
// same output bytes. There is no clock, no randomness and no network.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, copyFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname, basename, extname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSnapshot,
  buildRadar,
  validateBoard,
  MODEL_VERSION,
  type RadarData,
} from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const MODEL_CARD_NOTE = 'radar-dmonziee-3';
const TEXT_MAX_BYTES = 65536;
const DOSSIER_MAX_BYTES = 1572864; // 1.5 MiB
const SCREENSHOT_MAX_BYTES = 524288; // 512 KiB
const DASHBOARD_MAX_BYTES = 65536;

function fail(message: string): never {
  throw new Error(message);
}

function parseArgs(argv: string[]): { input: string } {
  let input = '/input/snapshot.json';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--input' && i + 1 < argv.length) {
      input = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      process.stdout.write(
        'Usage: node main.ts [--input <snapshot.json or directory>]\n' +
          'Reads the snapshot (default /input/snapshot.json) and writes the\n' +
          'board, dashboard data, dashboard, screenshots and dossier to\n' +
          'MAKEFUN_OUTPUT_DIR (default /output).\n',
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${argv[i]}`);
    }
  }
  return { input };
}

function resolveSnapshotPath(input: string): string {
  const target = resolve(input);
  if (!existsSync(target)) fail(`snapshot input not found: ${input}`);
  const stat = statSync(target);
  if (stat.isDirectory()) {
    const inside = join(target, 'snapshot.json');
    if (!existsSync(inside)) fail(`no snapshot.json inside directory: ${input}`);
    return inside;
  }
  return target;
}

function outputDir(): string {
  return resolve(process.env.MAKEFUN_OUTPUT_DIR || '/output');
}

function repoDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function listFilesRecursive(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) fail(`dashboard directory starts with a dot: ${entry.name}`);
        walk(full);
      } else if (entry.isFile()) {
        found.push(full);
      }
    }
  };
  walk(dir);
  found.sort();
  return found;
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function copyTree(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) fail(`missing directory to copy: ${srcDir}`);
  mkdirSync(dstDir, { recursive: true });
  const copied: string[] = [];
  for (const full of listFilesRecursive(srcDir)) {
    const rel = relative(srcDir, full);
    const dest = join(dstDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(full, dest);
    copied.push(toPosix(rel));
  }
  return copied;
}

function fenceLanguage(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.html':
      return 'html';
    case '.css':
      return 'css';
    case '.js':
    case '.mjs':
      return 'js';
    case '.json':
      return 'json';
    case '.md':
      return 'md';
    case '.svg':
      return 'svg';
    default:
      return 'txt';
  }
}

function isTextFile(filePath: string): boolean {
  return ['.html', '.css', '.js', '.json', '.mjs', '.svg', '.md', '.txt'].includes(
    extname(filePath).toLowerCase(),
  );
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') lines += 1;
  if (!text.endsWith('\n')) lines += 1;
  return lines;
}

interface DashboardFile {
  path: string;
  size: number;
  text: string | null;
}

function collectDashboard(outDir: string): DashboardFile[] {
  const dashDir = join(outDir, 'dashboard');
  if (!existsSync(dashDir)) fail('dashboard/ was not copied to the output directory');
  const files: DashboardFile[] = [];
  for (const full of listFilesRecursive(dashDir)) {
    const rel = toPosix(relative(dashDir, full));
    if (rel.length < 1 || rel.length > 128) fail(`dashboard file name out of range: ${rel}`);
    if (rel.startsWith('.') || rel.startsWith('-')) fail(`dashboard file name starts with a dot or dash: ${rel}`);
    if (!/^[A-Za-z0-9._\-/]+$/.test(rel)) fail(`dashboard file name has a disallowed character: ${rel}`);
    const bytes = readFileSync(full);
    files.push({
      path: rel,
      size: bytes.length,
      text: isTextFile(rel) ? bytes.toString('utf8') : null,
    });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}


function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const snapshotPath = resolveSnapshotPath(args.input);
  const out = outputDir();
  const repo = repoDir();

  let raw: string;
  try {
    raw = readFileSync(snapshotPath, 'utf8');
  } catch (error) {
    fail(`cannot read snapshot ${snapshotPath}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`snapshot is not valid JSON: ${(error as Error).message}`);
  }
  const snapshot = parseSnapshot(parsed);
  const radar: RadarData = buildRadar(snapshot);
  validateBoard(radar.rows, snapshot.watchlist);

  mkdirSync(out, { recursive: true });
  const boardJson = `${JSON.stringify({ rows: radar.rows }, null, 2)}\n`;
  writeFileSync(join(out, 'board.json'), boardJson, 'utf8');
  const dataJs = `window.RADAR=${JSON.stringify(radar)};\n`;
  writeFileSync(join(out, 'data.js'), dataJs, 'utf8');

  const dashCopied = copyTree(join(repo, 'dashboard'), join(out, 'dashboard'));
  if (!dashCopied.includes('index.html')) fail('dashboard/index.html is missing from the repository');
  const shotCopied = copyTree(join(repo, 'screenshots'), join(out, 'screenshots'));
  if (shotCopied.length < 3) {
    fail(`only ${shotCopied.length} screenshot(s) in the repository, at least 3 are required`);
  }

  const dossierBytes = buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES });
  writeFileSync(join(out, 'dossier.json'), dossierBytes);
  const dashboardBytes = dashCopied.reduce((sum, p) => sum + statSync(join(out, 'dashboard', p)).size, 0);
  const shotSizes = shotCopied.map((name) => `${name} (${statSync(join(out, 'screenshots', name)).size} bytes)`);

  const model = radar.model;
  process.stdout.write(
    [
      `token radar ${MODEL_VERSION} (${MODEL_CARD_NOTE})`,
      `snapshot: ${snapshot.as_of} (${snapshot.protocols.length} protocols, watchlist ${snapshot.watchlist.length})`,
      `board rows: ${radar.rows.length}`,
      `watchlist coverage: ${radar.coverage.covered}/${radar.coverage.total}`,
      `traded set for the fit: ${model.traded_count} protocols, ${model.dummy_categories.length} category dummies`,
      `slopes: growth ${model.slopes.growth.toFixed(4)}, age ${model.slopes.age.toFixed(4)}, breadth ${model.slopes.breadth.toFixed(4)}`,
      `global median mcap/tvl: ${model.global_multiple.toFixed(4)}`,
      `dashboard source: ${dashboardBytes} bytes in ${dashCopied.length} files`,
      `screenshots: ${shotSizes.join(', ')}`,
      `dossier: ${dossierBytes.length} bytes`,
      `output: ${out}`,
    ].join('\n') + '\n',
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(`token-radar: ${(error as Error).message}\n`);
  process.exit(1);
}
