import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { assertOldAddresses } from '../../scripts/gen-sw.mjs';
import oldAddresses from '../old-addresses.json';

const ROOT = resolve(__dirname, '../..');
const walk = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(ROOT, join(e.parentPath, e.name)).replaceAll('\\', '/'));

/** Every page in app/, named the way the build names its file: lists/documents/index.html. */
const PAGES = walk('app')
  .filter((f) => f.endsWith('/page.tsx'))
  .map((f) => f.slice('app/'.length).replace(/page\.tsx$/, 'index.html'));

describe('old addresses', () => {
  it('every row leads from no page to a page, in one step', () => {
    expect(PAGES).toContain('lists/documents/index.html');
    expect(Object.keys(oldAddresses).length).toBeGreaterThanOrEqual(4);
    expect(() => assertOldAddresses(oldAddresses, PAGES)).not.toThrow();
  });

  it.each([
    ['a source that is still a page', { '/plan/': '/map/' }, /still a built page/],
    ['a target that is not a page', { '/packing/': '/list/' }, /is not a built page/],
    ['a chain', { '/packing/': '/checklist/', '/checklist/': '/lists/' }, /old address itself/],
    ['a path without its last slash', { '/packing': '/lists/' }, /start and end with a slash/],
  ])('the build refuses %s', (_, table, message) => {
    expect(() => assertOldAddresses(table, PAGES)).toThrow(message);
  });

  it('no string in the app starts with one', () => {
    const old = new RegExp(`^(${Object.keys(oldAddresses).map((a) => a.slice(0, -1)).join('|')})(?![\\w-])`);
    const files = ['app', 'components', 'hooks', 'lib']
      .flatMap(walk)
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__/'));
    expect(files.length).toBeGreaterThan(200);
    const found: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      const visit = (node: ts.Node) => {
        if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) && old.test(node.text)) found.push(`${file}: ${node.text}`);
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
    }
    expect(found).toEqual([]);
  });
});
