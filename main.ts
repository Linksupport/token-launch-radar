// Token radar entry (Node 22, standard library only).
//
// Reads the snapshot from /input/snapshot.json (or --input <file|dir>, MAKEFUN_OUTPUT_DIR or
// --output for the output directory), scores every strict pre-token protocol with lib/model.ts,
// writes board.json + data.js, copies dashboard/ and screenshots/ across, and writes dossier.json
// via the vendored make.fun library. Fails hard if fewer than 3 screenshots are present.

import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** --name <value> or --name=value out of argv, else the fallback. */
function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

// ---- input ----
const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`);

// ---- output ----
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

// ---- model ----
const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy a directory's regular files (dot-names skipped), preserving subdirectories once deep. */
function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (statSync(src).isDirectory()) {
      cpSync(src, join(to, name), { recursive: true });
      copied.push(`${name}/`);
    } else {
      copyFileSync(src, join(to, name));
      copied.push(name);
    }
  }
  return copied;
}

// Dashboard may be empty at this stage of the build; the copy always happens so /output is shaped.
const dashFiles = copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: need exactly 3 (board, detail, filtered)`);

// The dossier is written last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols scanned, ${snapshot.watchlist.length} watchlist, ${board.length} rows (${radar.early_size} early), ${radar.live_size} live comp set\n` +
    `token radar: wrote board.json, data.js, dashboard/ (${dashFiles.length} entries), screenshots/ (${shots.length}), dossier.json -> ${out}\n`,
);
