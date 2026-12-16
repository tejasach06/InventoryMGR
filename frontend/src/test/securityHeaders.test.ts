import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { buildCsp, proxy } from '../proxy';

// next.config.mjs is plain JS (allowJs is off), so load it untyped.
const loadConfig = async () => (await import(/* @vite-ignore */ '../../next.config.mjs' as string)).default as {
  poweredByHeader: boolean;
  headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>;
  rewrites: () => Promise<{ source: string; destination: string }[]>;
};

describe('next.config security headers', () => {
  it('sets anti-framing, nosniff, referrer and permissions headers on every route', async () => {
    const config = await loadConfig();
    const rules = await config.headers();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe('/:path*');
    const h = Object.fromEntries(rules[0].headers.map(({ key, value }) => [key, value]));

    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Content-Security-Policy']).toBeUndefined();
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment']) {
      expect(h['Permissions-Policy']).toContain(`${feature}=()`);
    }
    expect(config.poweredByHeader).toBe(false);
  });

  it('keeps the /api proxy rewrite', async () => {
    const rewrites = await (await loadConfig()).rewrites();
    expect(rewrites).toEqual([expect.objectContaining({ source: '/api/:path*' })]);
  });
});

describe('proxy nonce CSP', () => {
  it('builds a strict production CSP with script-src and style-src nonces and existing directives', () => {
    const csp = buildCsp('test-nonce-123', false);
    for (const directive of [
      "default-src 'self'",
      "script-src 'self' 'nonce-test-nonce-123' 'strict-dynamic'",
      "style-src 'self' 'nonce-test-nonce-123'",
      "style-src-attr 'unsafe-inline'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it('allows unsafe-eval and unsafe-inline styles in development mode', () => {
    const csp = buildCsp('dev-nonce', true);
    expect(csp).toContain("script-src 'self' 'nonce-dev-nonce' 'strict-dynamic' 'unsafe-eval'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  });

  it('mints a unique nonce per request and sets CSP on the response', () => {
    const res1 = proxy(new NextRequest('http://127.0.0.1:3000/inventory'));
    const res2 = proxy(new NextRequest('http://127.0.0.1:3000/inventory'));
    const csp1 = res1.headers.get('Content-Security-Policy');
    const csp2 = res2.headers.get('Content-Security-Policy');

    expect(csp1).toBeTruthy();
    expect(csp2).toBeTruthy();
    expect(csp1).not.toBe(csp2);
    expect(csp1).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  });
});
