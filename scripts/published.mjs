// The council data already on the site, to publish again rather than ask the
// councils for it each time the app changes. The deploy workflow says what to
// copy afresh in COPY_AGAIN: "all" on Mondays (and when a script is run by
// hand, without it), nothing on a push, or some sources by name
// ("havering,kingston") when it's started from the Actions tab.
//
//   node scripts/published.mjs osm data/osm
//
// copies the published OpenStreetMap tiles into data/osm, or fails when they're
// missing or due a refresh, so the workflow builds them instead.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const SITE = 'https://leohk23.github.io/parking-in-london/data/';
// A week, and a day for Monday's run to get going: GitHub starts it hours late.
const MAX_AGE_DAYS = 8;

/** Whether `source`, last copied on `date` (YYYY-MM-DD), can be published again as it is. */
export function reusable(source, date, { now = new Date(), again = process.env.COPY_AGAIN ?? 'all' } = {}) {
  const names = again.split(',').map((s) => s.trim()).filter(Boolean);
  if (names.includes('all') || names.includes(source) || !date) return false;
  return now - new Date(date) < MAX_AGE_DAYS * 24 * 3600 * 1000;
}

/** Reads the site's data files as text, a few at a time, each once. */
export function publishedFiles({ base = SITE, fetchImpl = fetch, parallel = 24 } = {}) {
  const files = new Map();
  const waiting = [];
  let active = 0;
  // A different address each run, so nothing in between answers with an older deploy's file.
  const run = Date.now().toString(36);
  const read = async (path) => {
    if (active >= parallel) await new Promise((go) => waiting.push(go));
    active++;
    try {
      for (let i = 1; ; i++) {
        try {
          const res = await fetchImpl(`${base}${path}?run=${run}`);
          if (!res.ok) throw new Error(`${res.status} from ${path}`);
          return await res.text();
        } catch (err) {
          if (i === 3) throw err;
          await new Promise((r) => setTimeout(r, 500 * i));
        }
      }
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
  return (path) => {
    if (!files.has(path)) files.set(path, read(path));
    return files.get(path);
  };
}

/** Puts the published street list in `out` when it's recent enough; true when it did. */
export async function reuseList(name, out, { read = publishedFiles(), ...options } = {}) {
  // Nothing to look up when it's to be copied afresh anyway.
  if (!reusable(name, new Date().toISOString().slice(0, 10), options)) return false;
  try {
    const body = await read(`${name}.json`);
    const { updated, streets } = JSON.parse(body);
    if (!streets || !reusable(name, updated, options)) return false;
    await writeFile(out, body);
    console.log(`${name}: the copy from ${updated}, already published`);
    return true;
  } catch (err) {
    console.log(`${name}: no published copy to use (${err.message})`);
    return false;
  }
}

/** For a street list that couldn't be copied: the site's, when it's newer than the repo's in `out`. */
export async function keepNewest(name, out, { read = publishedFiles() } = {}) {
  try {
    const body = await read(`${name}.json`);
    const [site, repo] = [body, await readFile(out, 'utf8')].map((s) => JSON.parse(s).updated ?? '');
    if (site > repo) await writeFile(out, body);
    console.log(`${name}: kept the copy from ${site > repo ? site : repo}`);
  } catch (err) {
    console.log(`${name}: kept the copy in the repo (${err.message})`);
  }
}

/** Copies a folder of published tiles, all or nothing. */
export async function copyTiles(folder, outDir, { read = publishedFiles(), index } = {}) {
  const body = index ?? (await read(`${folder}/index.json`));
  const { tiles } = JSON.parse(body);
  const files = await Promise.all(tiles.map(async (key) => [key, await read(`${folder}/${key}.json`)]));
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await Promise.all(files.map(([key, text]) => writeFile(`${outDir}/${key}.json`, text)));
  await writeFile(`${outDir}/index.json`, body);
  return tiles.length;
}

async function main(folder, outDir) {
  const read = publishedFiles();
  const { updated } = JSON.parse(await read(`${folder}/index.json`));
  if (!reusable(folder, updated)) throw new Error(`due a refresh (last built ${updated})`);
  const started = Date.now();
  const n = await copyTiles(folder, outDir, { read });
  console.log(`${folder}: ${n} tiles from ${updated}, already published, in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2], process.argv[3]).catch((err) => {
    console.log(`Published ${process.argv[2]} tiles not used: ${err.message}`);
    process.exit(1);
  });
}
