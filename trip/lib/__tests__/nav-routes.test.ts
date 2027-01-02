import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { assertOldAddresses } from '../../scripts/gen-sw.mjs';
import oldAddresses from '../old-addresses.json';
import { PLAN_LINKS, TOP_ITEMS, TRIP_TABS } from '../nav-items';
import { currentFor, shellOf, UNDER_PLAN } from '../nav-routes';

const ROOT = resolve(__dirname, '../..');
const walk = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(ROOT, join(e.parentPath, e.name)).replaceAll('\\', '/'));

/** Every page in app/, named the way the build names its file: lists/documents/index.html. */
const PAGES = walk('app')
  .filter((f) => f.endsWith('/page.tsx'))
  .map((f) => f.slice('app/'.length).replace(/page\.tsx$/, 'index.html'));

describe('every page has bars and a way in', () => {
  /** Pages no bar or Plan link names, and how people get there. */
  const ELSEWHERE: Record<string, string> = {
    '/': "the trip's name in the header",
    '/lists/documents/': 'the links under the title on /lists/',
    '/nepal/': '/guides/',
    '/japan/': '/guides/',
    '/travel/': 'the Travel Mode button',
    '/privacy/': 'the footer',
    '/terms/': 'the footer',
    '/contact/': 'the footer',
  };
  const addresses = PAGES.map((page) => `/${page.replace('index.html', '')}`);

  it('a phone bar has five tabs at most', () => {
    expect(TOP_ITEMS).toHaveLength(3);
    expect(TRIP_TABS).toHaveLength(5);
  });

  it('each page is a tab, a top item, a Plan link or on the short list, and nothing leads nowhere', () => {
    const linked = [...TOP_ITEMS, ...TRIP_TABS, ...PLAN_LINKS].map((item) => item.href);
    expect([...linked, ...Object.keys(ELSEWHERE)].sort()).toEqual(addresses.sort());
  });

  it('the five tabs, Plan\'s links and the trip\'s overview are in the trip shell; the rest is not', () => {
    for (const { href } of [...TRIP_TABS, ...PLAN_LINKS]) expect(shellOf(href), href).toBe('trip');
    for (const href of ['/', '/lists/documents/', '/nepal/', '/japan/']) expect(shellOf(href), href).toBe('trip');
    for (const { href } of TOP_ITEMS) expect(shellOf(href), href).toBe('top');
    for (const href of ['/privacy/', '/terms/', '/contact/', '/nowhere/', '/planner/']) expect(shellOf(href), href).toBe('top');
    expect(shellOf('/travel/')).toBeNull();
    expect(shellOf('/travel')).toBeNull();
  });

  it('a page lights the tab it is on, or the one it belongs under', () => {
    expect(currentFor('/plan/', '/plan/')).toBe('page');
    expect(currentFor('/lists/', '/lists/')).toBe('page');
    expect(currentFor('/lists/documents/', '/lists/')).toBe('true');
    for (const page of UNDER_PLAN) {
      expect(TRIP_TABS.filter((tab) => currentFor(page, tab.href)).map((tab) => tab.label), page).toEqual(['Plan']);
      expect(currentFor(page, '/plan/')).toBe('true');
    }
    expect(TRIP_TABS.filter((tab) => currentFor('/', tab.href))).toEqual([]);
    expect(currentFor('/trips/', '/trips/')).toBe('page');
    expect(currentFor('/map/', '/trips/')).toBe('true');
    expect(currentFor('/log/', '/trips/')).toBeUndefined();
  });
});

describe('old addresses', () => {
  it('every row leads from no page to a page, in one step', () => {
    expect(PAGES).toContain('lists/documents/index.html');
    expect(Object.keys(oldAddresses).length).toBeGreaterThanOrEqual(5);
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
