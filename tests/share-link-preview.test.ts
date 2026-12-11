import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CloudTokenService } from '../src/cloud/auth/jwt.js';
import { CloudHttpRuntime } from '../src/cloud/cloud-server.js';
import { SqliteCloudStore } from '../src/cloud/sqlite-cloud-store.js';
import {
  handleVercelRequest,
  resetVercelRuntimeForTests,
} from '../src/cloud/vercel-handler.js';
import { ELEVATED_CLI_SCOPES, type AuthPrincipalContext } from '../src/core/types.js';

function extractMetaContent(html: string, attrName: 'property' | 'name', key: string): string | null {
  const re = new RegExp(
    `<meta\\s+[^>]*${attrName}=["']${key}["'][^>]*content=["']([^"']*)["'][^>]*>`,
    'i'
  );
  const m = html.match(re);
  if (m) return m[1];
  const revRe = new RegExp(
    `<meta\\s+[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${key}["'][^>]*>`,
    'i'
  );
  const revM = html.match(revRe);
  return revM ? revM[1] : null;
}

describe('Hardened Share Link Messaging Previews (/s/:token)', () => {
  test('robots.txt allows /s/ unfurling while protecting /api/, /auth/, /signin; vercel.json rewrites /s/* before catch-all', () => {
    const robotsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/web/public/robots.txt'),
      'utf8'
    );
    assert.doesNotMatch(robotsSrc, /Disallow:\s*\/s\//);
    assert.match(robotsSrc, /Disallow:\s*\/api\//);
    assert.match(robotsSrc, /Disallow:\s*\/auth\//);
    assert.match(robotsSrc, /Disallow:\s*\/signin/);
    assert.match(robotsSrc, /Sitemap:\s*https:\/\/myartifact\.app\/sitemap\.xml/);

    const vercelCfg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { rewrites: Array<{ source: string; destination: string }> };

    const shareIdx = vercelCfg.rewrites.findIndex(
      (r) => r.source === '/s/(.*)' && r.destination === '/api?__ma_path=/s/$1'
    );
    const spaIdx = vercelCfg.rewrites.findIndex((r) => r.destination === '/index.html');
    assert.ok(shareIdx >= 0, 'vercel.json must rewrite /s/(.*) to /api?__ma_path=/s/$1');
    assert.ok(spaIdx > shareIdx, '/s/(.*) rewrite must precede the SPA /index.html fallback rewrite');
  });

  test('renders escaped dynamic OG previews for anyone links and safe generic previews for domain/revoked/expired/invalid links', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myartifact-share-og-'));
    const store = new SqliteCloudStore(tmpDir);
    const tokenService = new CloudTokenService({ secret: 'share-preview-test-secret-32-bytes' });
    const publicDir = path.resolve(process.cwd(), 'dist/public');
    const runtime = new CloudHttpRuntime({
      store,
      tokenService,
      publicDir: fs.existsSync(publicDir) ? publicDir : undefined,
      enableRealtimeWs: false,
    });

    const server = http.createServer((req, res) => {
      void runtime.handleRequest(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    let getShareCalls = 0;
    const origGetShareLinkBundle = store.getShareLinkBundle.bind(store);
    store.getShareLinkBundle = async (...args) => {
      getShareCalls++;
      return origGetShareLinkBundle(...args);
    };

    try {
      const { user, personalWorkspace } = await store.upsertGoogleUser({
        googleSub: 'sub-share-preview-1',
        email: 'owner@acme.com',
        emailVerified: true,
        displayName: 'SecretOwnerName',
        googleHd: 'acme.com',
      });
      const ws = await store.createWorkspace(
        {
          authenticated: true,
          user,
          sessionKind: 'web',
          scopes: [...ELEVATED_CLI_SCOPES],
          viaAgent: 'user',
        },
        { name: 'Confidential Workspace Name' }
      );
      const ownerCtx: AuthPrincipalContext = {
        authenticated: true,
        user,
        sessionKind: 'web',
        scopes: [...ELEVATED_CLI_SCOPES],
        viaAgent: 'user',
      };

      const artPublic = await store.createArtifact(ownerCtx, ws.id, {
        title: 'RL Policy Benchmark',
        slug: 'rl-policy-bench',
        type: 'react',
        agent: 'claude-code',
        project: 'robotics',
        description: 'Compare GRPO vs PPO policies across terrain configs.',
        content: 'export default function App() { return <div>Bench</div>; }',
      });

      const artXss = await store.createArtifact(ownerCtx, personalWorkspace.id, {
        title: `Revenue $&\n<script>alert("xss")</script> 'test'`,
        slug: 'xss-guard-chart',
        type: 'html',
        agent: 'codex',
        description: `Line1\t"quoted" <img src=x onerror=alert(1)> $1`,
        content: '<div>Safe Chart</div>',
      });

      const artPrivate = await store.createArtifact(ownerCtx, ws.id, {
        title: 'Top Secret Acquisition Valuation',
        slug: 'secret-acq-model',
        type: 'react',
        agent: 'claude-code',
        description: 'Confidential M&A numbers',
        content: 'export default function Secret() { return <div>Secret</div>; }',
      });

      const anyoneSingle = await store.createShareLink(ownerCtx, ws.id, {
        accessMode: 'anyone',
        role: 'editor',
        targetSpec: { kind: 'artifact', artifactIds: [artPublic.id] },
        label: 'RL Policy Benchmark',
      });

      const anyoneMulti = await store.createShareLink(ownerCtx, ws.id, {
        accessMode: 'anyone',
        role: 'viewer',
        targetSpec: { kind: 'artifact', artifactIds: [artPublic.id, artPrivate.id] },
        label: 'Robotics Review Pack',
      });

      const anyoneXss = await store.createShareLink(ownerCtx, personalWorkspace.id, {
        accessMode: 'anyone',
        role: 'viewer',
        targetSpec: { kind: 'artifact', artifactIds: [artXss.id] },
      });

      const domainOnly = await store.createShareLink(ownerCtx, ws.id, {
        accessMode: 'domain',
        requiredHd: 'acme.com',
        role: 'viewer',
        targetSpec: { kind: 'artifact', artifactIds: [artPrivate.id] },
      });

      const revoked = await store.createShareLink(ownerCtx, ws.id, {
        accessMode: 'anyone',
        role: 'viewer',
        targetSpec: { kind: 'artifact', artifactIds: [artPrivate.id] },
      });
      await store.revokeShareLink(ownerCtx, ws.id, revoked.link.id);

      const expired = await store.createShareLink(ownerCtx, ws.id, {
        accessMode: 'anyone',
        role: 'viewer',
        targetSpec: { kind: 'artifact', artifactIds: [artPrivate.id] },
        expiresAt: '2020-01-01T00:00:00.000Z',
      });

      // 1. Valid `anyone` single artifact (even with editor capability): shows artifact title/desc, never leaks token or workspace
      const resSingle = await fetch(`${baseUrl}/s/${encodeURIComponent(anyoneSingle.token)}`);
      assert.equal(resSingle.status, 200);
      assert.ok((resSingle.headers.get('content-type') || '').includes('text/html'));
      assert.equal(resSingle.headers.get('cache-control'), 'private, no-store');
      assert.equal(resSingle.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
      assert.equal(resSingle.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(resSingle.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(resSingle.headers.get('x-content-type-options'), 'nosniff');

      const htmlSingle = await resSingle.text();
      assert.match(htmlSingle, /<title>RL Policy Benchmark \(v1 · React\) — MyArtifact<\/title>/);
      assert.equal(
        extractMetaContent(htmlSingle, 'property', 'og:title'),
        'RL Policy Benchmark (v1 · React)'
      );
      assert.equal(
        extractMetaContent(htmlSingle, 'property', 'og:description'),
        'Compare GRPO vs PPO policies across terrain configs.'
      );
      assert.equal(
        extractMetaContent(htmlSingle, 'property', 'og:image'),
        `${baseUrl}/og-image.png`
      );
      assert.equal(
        extractMetaContent(htmlSingle, 'name', 'twitter:image'),
        `${baseUrl}/og-image.png`
      );
      assert.equal(
        extractMetaContent(htmlSingle, 'name', 'robots'),
        'noindex, nofollow, noarchive'
      );
      assert.equal(extractMetaContent(htmlSingle, 'property', 'og:url'), null);
      assert.ok(!htmlSingle.includes(anyoneSingle.token), 'Raw capability token must not appear in HTML metadata');
      assert.ok(!htmlSingle.includes('Confidential Workspace Name'), 'Workspace name must not leak');
      assert.ok(!htmlSingle.includes('owner@acme.com'), 'Author email must not leak');

      // HEAD support returns empty body with identical security headers
      const headRes = await fetch(`${baseUrl}/s/${encodeURIComponent(anyoneSingle.token)}`, {
        method: 'HEAD',
      });
      assert.equal(headRes.status, 200);
      assert.equal(headRes.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
      assert.equal(await headRes.text(), '');

      // 2. Multi-artifact collection share shows count & label
      const resMulti = await fetch(`${baseUrl}/s/${encodeURIComponent(anyoneMulti.token)}`);
      assert.equal(resMulti.status, 200);
      const htmlMulti = await resMulti.text();
      assert.equal(
        extractMetaContent(htmlMulti, 'property', 'og:title'),
        'Robotics Review Pack (2 artifacts)'
      );

      // 3. XSS / control-char / $-replacement token escaping
      const resXss = await fetch(`${baseUrl}/s/${encodeURIComponent(anyoneXss.token)}`);
      assert.equal(resXss.status, 200);
      const htmlXss = await resXss.text();
      assert.ok(!htmlXss.includes('<script>alert("xss")</script>'));
      assert.ok(!htmlXss.includes('<img src=x onerror=alert(1)>'));
      const escapedOgTitle = extractMetaContent(htmlXss, 'property', 'og:title') || '';
      assert.ok(escapedOgTitle.includes('$&amp;'), 'Literal $& must be preserved without regex backreference corruption');
      assert.ok(escapedOgTitle.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
      assert.ok(escapedOgTitle.includes('&#39;test&#39;'));

      // 4. Privacy & Anti-Oracle: domain-only, revoked, expired, unknown valid-format, and malformed links
      //    all return IDENTICAL generic metadata and zero private details.
      const callsBeforeMalformed = getShareCalls;
      const resMalformed = await fetch(`${baseUrl}/s/not-a-valid-token`);
      assert.equal(getShareCalls, callsBeforeMalformed, 'Malformed share tokens must not query the database');
      const htmlMalformed = await resMalformed.text();

      const fallbackHtmls = [htmlMalformed];
      for (const secretUrl of [
        `${baseUrl}/s/${encodeURIComponent(domainOnly.token)}`,
        `${baseUrl}/s/${encodeURIComponent(revoked.token)}`,
        `${baseUrl}/s/${encodeURIComponent(expired.token)}`,
        `${baseUrl}/s/ma_sl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
      ]) {
        const r = await fetch(secretUrl);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'private, no-store');
        assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
        assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
        const h = await r.text();
        assert.ok(!h.includes('Top Secret Acquisition Valuation'), 'Private title must never leak');
        assert.ok(!h.includes('Confidential M&A numbers'), 'Private description must never leak');
        assert.ok(!h.includes('Confidential Workspace Name'), 'Workspace name must never leak');
        assert.equal(extractMetaContent(h, 'property', 'og:title'), 'Shared Artifact — MyArtifact Cloud');
        assert.equal(
          extractMetaContent(h, 'property', 'og:description'),
          'Open this shared interactive visual artifact in MyArtifact Cloud.'
        );
        fallbackHtmls.push(h);
      }

      for (const h of fallbackHtmls.slice(1)) {
        assert.equal(h, fallbackHtmls[0], 'All unauthorized/invalid/domain/revoked links must produce byte-identical HTML');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      runtime.close();
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Vercel serverless rewrite /api?__ma_path=/s/:token serves hardened OG preview HTML', async () => {
    await resetVercelRuntimeForTests();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myartifact-vercel-og-'));
    const prevEnv = {
      VERCEL: process.env.VERCEL,
      MYARTIFACT_ALLOW_EPHEMERAL_SQLITE: process.env.MYARTIFACT_ALLOW_EPHEMERAL_SQLITE,
      MYARTIFACT_DATA_DIR: process.env.MYARTIFACT_DATA_DIR,
      MYARTIFACT_SECRET: process.env.MYARTIFACT_SECRET,
      DATABASE_URL: process.env.DATABASE_URL,
    };

    process.env.VERCEL = '1';
    process.env.MYARTIFACT_ALLOW_EPHEMERAL_SQLITE = 'true';
    process.env.MYARTIFACT_DATA_DIR = tmpDir;
    process.env.MYARTIFACT_SECRET = 'vercel-share-og-test-secret-32-bytes';
    delete process.env.DATABASE_URL;

    const server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname.startsWith('/s/')) {
        u.searchParams.set('__ma_path', u.pathname);
        req.url = `/api?${u.searchParams.toString()}`;
      }
      void handleVercelRequest(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/s/invalid-format-check`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      const html = await res.text();
      assert.equal(
        extractMetaContent(html, 'property', 'og:title'),
        'Shared Artifact — MyArtifact Cloud'
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await resetVercelRuntimeForTests();
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
