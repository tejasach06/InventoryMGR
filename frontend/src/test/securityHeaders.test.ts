import { describe, expect, it } from 'vitest';

// next.config.mjs is plain JS (allowJs is off), so load it untyped.
const loadConfig = async () => (await import(/* @vite-ignore */ '../../next.config.mjs' as string)).default as {
  poweredByHeader: boolean;
  headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>;
  rewrites: () => Promise<{ source: string; destination: string }[]>;
};

describe('next.config security headers', () => {
  it('sets anti-framing, CSP, nosniff, referrer and permissions headers on every route', async () => {
    const config = await loadConfig();
    const rules = await config.headers();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe('/:path*');
    const h = Object.fromEntries(rules[0].headers.map(({ key, value }) => [key, value]));

    expect(h['X-Frame-Options']).toBe('DENY');
    for (const directive of ["frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"]) {
      expect(h['Content-Security-Policy']).toContain(directive);
    }
    // No script-src/style-src: Next inline bootstrap scripts need nonces (documented follow-up).
    expect(h['Content-Security-Policy']).not.toMatch(/script-src|style-src/);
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
