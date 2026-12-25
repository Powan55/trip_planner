#!/usr/bin/env node
// Counts the built-in trip's country and city words per source file, comments left out, and
// compares with country-words.json. A count may fall, never rise; an unlisted file must have none.
//   npm run country-check                          (git add new files first, or they are not read)
//   node scripts/country-words.mjs --update        lowers the listed counts, never raises one
//   node scripts/country-words.mjs --self-test

import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIST = path.join(ROOT, 'scripts/country-words.json');
const WORDS = /nepal|japan|kathmandu|pokhara|lalitpur|bhaktapur|nagarkot|osaka|kyoto|tokyo/gi;

const hits = (text) => text.match(WORDS)?.length ?? 0;

function countWords(file, text) {
  if (file.endsWith('.json')) return hits(text);
  if (file.endsWith('.css')) return hits(text.replace(/\/\*[\s\S]*?\*\//g, ''));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  let n = 0;
  const visit = (node) => {
    if (node.kind <= ts.SyntaxKind.LastToken) n += hits(node.getText(source));
    else ts.forEachChild(node, visit);
  };
  visit(source);
  return n;
}

function readSources() {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'app', 'components', 'core', 'hooks', 'lib'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((f) => /\.(tsx?|css|json)$/.test(f) && !f.includes('__tests__/') && existsSync(path.join(ROOT, f)));
  assert(files.length > 100, `only ${files.length} files found, expected the whole app`);
  return new Map(files.map((f) => [f, readFileSync(path.join(ROOT, f), 'utf8')]));
}

function compare(counts, list) {
  const allowed = { ...list.baseline, ...list.keep };
  const over = [];
  const under = [];
  for (const file of new Set([...counts.keys(), ...Object.keys(allowed)])) {
    const now = counts.get(file) ?? 0;
    const max = Object.hasOwn(allowed, file) ? allowed[file] : 0;
    if (now > max) over.push(`${file}: ${now}, allowed ${max}`);
    if (now < max) under.push(`${file}: ${now}, listed ${max}`);
  }
  return { over, under };
}

function lower(counts, list) {
  const each = (group) =>
    Object.fromEntries(
      Object.entries(group)
        .map(([file, max]) => [file, Math.min(max, counts.get(file) ?? 0)])
        .filter(([, n]) => n > 0)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  return { keep: each(list.keep), baseline: each(list.baseline) };
}

function selfTest(sources, counts, committed) {
  const list = lower(counts, committed); // at the current counts, so one planted word is always over
  const listed = Object.keys({ ...list.baseline, ...list.keep }).find((f) => f.endsWith('.ts'));
  const clean = [...counts.keys()].find((f) => f.endsWith('.ts') && counts.get(f) === 0);
  const overWith = (file, extra) =>
    compare(new Map(counts).set(file, countWords(file, sources.get(file) + extra)), list).over.length -
    compare(counts, list).over.length;
  for (const file of [clean, listed]) {
    assert.equal(overWith(file, "\nexport const planted = 'A week in Nepal';\n"), 1, `planted word missed in ${file}`);
    assert.equal(overWith(file, '\n// Nepal\n/* Japan */\n/** Tokyo */\n'), 0, `comment counted in ${file}`);
  }
  assert.equal(countWords('a.tsx', 'const a = <p title="Kyoto">In Osaka {`x ${b} KATHMANDU`}{/* Nepal */}</p>;'), 3);
  assert.equal(countWords('a.css', '/* Nepal */ .japan-x { color: red; }'), 1);
  const small = { keep: {}, baseline: { a: 5, b: 2, c: 1 } };
  assert.deepEqual(lower(new Map([['a', 3], ['b', 9]]), small).baseline, { a: 3, b: 2 });
  console.log(`self-test ok: red in ${clean} and ${listed}, green in comments, ${sources.size} files`);
}

const sources = readSources();
const counts = new Map([...sources].map(([file, text]) => [file, countWords(file, text)]));
let list = JSON.parse(readFileSync(LIST, 'utf8'));

if (process.argv.includes('--self-test')) {
  selfTest(sources, counts, list);
  process.exit(0);
}
if (process.argv.includes('--update')) {
  list = lower(counts, list);
  writeFileSync(LIST, `${JSON.stringify(list, null, 2)}\n`);
}

const { over, under } = compare(counts, list);
const sum = (group) => Object.values(group).reduce((a, b) => a + b, 0);
console.log(
  `${sources.size} files read. Listed: ${sum(list.baseline)} words in ${Object.keys(list.baseline).length} files, ` +
    `plus ${sum(list.keep)} in ${Object.keys(list.keep).length} that stay.`,
);
for (const line of under) console.log(`fewer than listed, run with --update: ${line}`);
for (const line of over) console.error(`new country words: ${line}`);
if (over.length > 0) {
  console.error('Take the words out. If the file was only moved, rename its line in scripts/country-words.json.');
  process.exit(1);
}
