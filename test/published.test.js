import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reusable, publishedFiles, reuseList, keepNewest, copyTiles } from '../scripts/published.mjs';

const now = new Date('2026-12-30T12:00:00Z');

test('a push uses copies under a week old; Mondays, and sources asked for by name, are copied afresh', () => {
  assert.equal(reusable('havering', '2026-12-28', { now, again: '' }), true);
  // Monday's run starts late, so last Monday's copy still does that morning.
  assert.equal(reusable('havering', '2026-12-23', { now, again: '' }), true);
  assert.equal(reusable('havering', '2026-12-21', { now, again: '' }), false);
  assert.equal(reusable('havering', undefined, { now, again: '' }), false);
  assert.equal(reusable('havering', '2026-12-30', { now, again: 'all' }), false);
  assert.equal(reusable('havering', '2026-12-30', { now, again: 'kingston, havering' }), false);
  assert.equal(reusable('zone maps', '2026-12-30', { now, again: 'havering' }), true);
});

test('published files are read once each, a few at a time, and tried again', async () => {
  let [active, most, calls] = [0, 0, 0];
  const read = publishedFiles({
    base: 'https://site.test/data/',
    parallel: 3,
    fetchImpl: async () => {
      const call = ++calls;
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return call === 1 ? { ok: false, status: 503 } : { ok: true, text: async () => 'body' };
    },
  });
  await Promise.all(['a', 'b', 'c', 'd', 'e', 'a'].map((p) => read(p)));
  assert.ok(most <= 3, `${most} at once`);
  assert.equal(calls, 6);
});

test('a recent street list and tiles are published again as they are', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'published-'));
  try {
    const today = new Date().toISOString().slice(0, 10);
    const files = { 'ealing.json': `{"updated":"${today}","streets":{}}\n`, 'kingston.json': '{"updated":"2026-10-19","streets":{}}', 'osm/index.json': '{"tiles":["1_2"]}', 'osm/1_2.json': '{"e":[]}' };
    const read = async (path) => files[path] ?? Promise.reject(new Error('404'));
    assert.equal(await reuseList('ealing', join(dir, 'ealing.json'), { read, again: '' }), true);
    assert.equal(await readFile(join(dir, 'ealing.json'), 'utf8'), files['ealing.json']);
    assert.equal(await reuseList('kingston', join(dir, 'kingston.json'), { read, again: '' }), false);
    assert.equal(await reuseList('ealing', join(dir, 'x.json'), { read, again: 'all' }), false);
    // A list that can't be copied keeps the newer of the site's and the repo's.
    await writeFile(join(dir, 'k.json'), '{"updated":"2026-10-01"}');
    await keepNewest('kingston', join(dir, 'k.json'), { read });
    assert.equal(JSON.parse(await readFile(join(dir, 'k.json'), 'utf8')).updated, '2026-10-19');
    await writeFile(join(dir, 'k.json'), '{"updated":"2026-11-01"}');
    await keepNewest('kingston', join(dir, 'k.json'), { read });
    assert.equal(JSON.parse(await readFile(join(dir, 'k.json'), 'utf8')).updated, '2026-11-01');
    assert.equal(await copyTiles('osm', join(dir, 'osm'), { read }), 1);
    assert.deepEqual((await readdir(join(dir, 'osm'))).sort(), ['1_2.json', 'index.json']);
  } finally {
    await rm(dir, { recursive: true });
  }
});
