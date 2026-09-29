import { describe, expect, it } from 'vitest';
import { escapeXml, sitemapIndexXml } from './sitemap-index';

const absolute = (path: string) => `https://nexora.example${path}`;

describe('sitemapIndexXml', () => {
  it('lists every shard as a <sitemap> under a sitemapindex, in order', () => {
    const xml = sitemapIndexXml(['static', 'posts', 'profiles'], absolute);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(locs).toEqual([
      'https://nexora.example/sitemap/static.xml',
      'https://nexora.example/sitemap/posts.xml',
      'https://nexora.example/sitemap/profiles.xml',
    ]);
    expect(xml.trimEnd().endsWith('</sitemapindex>')).toBe(true);
  });

  it('writes no lastmod, because the index does not know one', () => {
    expect(sitemapIndexXml(['posts'], absolute)).not.toContain('lastmod');
  });

  it('escapes the origin so a configured URL cannot break the document', () => {
    const xml = sitemapIndexXml(['posts'], (path) => `https://a.example/?x=1&y=2${path}`);
    expect(xml).toContain('https://a.example/?x=1&amp;y=2/sitemap/posts.xml');
  });

  it('is well-formed with no shards', () => {
    expect(sitemapIndexXml([], absolute)).toContain('</sitemapindex>');
  });
});

describe('escapeXml', () => {
  it('escapes the five XML metacharacters', () => {
    expect(escapeXml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;',
    );
  });
});
