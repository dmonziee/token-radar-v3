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
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  parseSnapshot,
  buildRadar,
  validateBoard,
  MODEL_VERSION,
  type RadarData,
} from './lib/model.ts';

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

function buildDossierText(files: DashboardFile[]): string {
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const head: string[] = [];
  head.push('## Dashboard\n');
  head.push(`\nFiles: ${files.length} (${totalBytes} bytes)\n`);
  for (const f of files) head.push(`- ${f.path} (${f.size} bytes)\n`);
  head.push('\n## Source\n');
  let text = head.join('');
  for (const f of files) {
    if (f.text === null) continue;
    const lang = fenceLanguage(f.path);
    const lines = countLines(f.text);
    const section =
      `\n### ${f.path}\n\n${f.size} bytes, ${lines} lines\n\n` +
      `\`\`\`${lang}\n${f.text}${f.text.endsWith('\n') ? '' : '\n'}\`\`\`\n`;
    text += section;
  }
  if (Buffer.byteLength(text, 'utf8') > TEXT_MAX_BYTES) {
    fail(
      `dashboard source text is ${Buffer.byteLength(text, 'utf8')} bytes, over the ${TEXT_MAX_BYTES} byte dossier cap`,
    );
  }
  return text;
}

function mediaType(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  fail(`screenshot is not a PNG or JPEG: ${fileName}`);
}

function collectScreenshots(outDir: string): { name: string; size: number; bytes: Buffer }[] {
  const shotDir = join(outDir, 'screenshots');
  if (!existsSync(shotDir)) fail('screenshots/ was not copied to the output directory');
  const names = readdirSync(shotDir)
    .filter((n) => !n.startsWith('.'))
    .sort();
  const shots: { name: string; size: number; bytes: Buffer }[] = [];
  for (const name of names) {
    const full = join(shotDir, name);
    if (!statSync(full).isFile()) continue;
    const bytes = readFileSync(full);
    const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!isPng && !isJpeg) fail(`screenshot is not a whole PNG or JPEG: ${name}`);
    if (bytes.length > SCREENSHOT_MAX_BYTES) {
      fail(`screenshot ${name} is ${bytes.length} bytes, over the ${SCREENSHOT_MAX_BYTES} byte cap`);
    }
    shots.push({ name, size: bytes.length, bytes });
  }
  return shots;
}

function buildDossier(outDir: string): { dashboardBytes: number; shots: { name: string; size: number }[]; dossierBytes: number } {
  const files = collectDashboard(outDir);
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > DASHBOARD_MAX_BYTES) {
    fail(`dashboard source is ${totalBytes} bytes, over the ${DASHBOARD_MAX_BYTES} byte cap`);
  }
  const text = buildDossierText(files);
  const shots = collectScreenshots(outDir);
  if (shots.length < 3) {
    fail(`only ${shots.length} screenshot(s) in the output, at least 3 are required`);
  }
  if (shots.length > 4) {
    fail(`${shots.length} screenshots in the output, at most 4 are allowed`);
  }
  const images = shots.map((s) => ({
    base64: s.bytes.toString('base64'),
    media_type: mediaType(s.name),
    name: s.name,
    sha256: createHash('sha256').update(s.bytes).digest('hex'),
  }));
  const dossier = { cover: 0, images, schema: 'makefun/dossier/v1', text };
  const dossierJson = `${JSON.stringify(dossier, null, 2)}\n`;
  if (Buffer.byteLength(dossierJson, 'utf8') > DOSSIER_MAX_BYTES) {
    fail(`dossier.json is over the ${DOSSIER_MAX_BYTES} byte cap`);
  }
  writeFileSync(join(outDir, 'dossier.json'), dossierJson, 'utf8');
  return {
    dashboardBytes: totalBytes,
    shots: shots.map((s) => ({ name: s.name, size: s.size })),
    dossierBytes: Buffer.byteLength(dossierJson, 'utf8'),
  };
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

  const dossier = buildDossier(out);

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
      `dashboard source: ${dossier.dashboardBytes} bytes in ${dashCopied.length} files`,
      `screenshots: ${dossier.shots.map((s) => `${s.name} (${s.size} bytes)`).join(', ')}`,
      `dossier: ${dossier.dossierBytes} bytes`,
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
