import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSandboxHtml } from '../src/core/sandbox-template.js';
import type { ArtifactType } from '../src/core/types.js';

describe('Responsive Design & Multi-Viewport Regressions', () => {
  test('buildSandboxHtml injects responsive viewport meta and responsive styles across all 7 artifact runtimes', () => {
    const samples: Array<{ type: ArtifactType; content: string }> = [
      { type: 'html', content: '<div class="p-4">Hello</div>' },
      { type: 'react', content: 'export default function App() { return <div>Hi</div>; }' },
      { type: 'svg', content: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>' },
      { type: 'mermaid', content: 'flowchart LR\n  A --> B' },
      { type: 'markdown', content: '# Heading\n\nBody text\n\n```mermaid\nflowchart TD\nA-->B\n```' },
      {
        type: 'tensorboard',
        content: JSON.stringify({
          title: 'GRPO Run',
          runSlug: 'grpo-run',
          scalars: { 'train/loss': [{ step: 1, value: 0.5, wallTime: 1000 }] },
          checkpoints: [],
          hparams: { lr: 0.0001 },
        }),
      },
      { type: 'code', content: 'console.log("hello");' },
    ];

    for (const sample of samples) {
      const html = buildSandboxHtml({
        artifactId: `art-${sample.type}`,
        title: `Sample ${sample.type}`,
        type: sample.type,
        content: sample.content,
      });
      assert.match(
        html,
        /<meta\s+name=["']viewport["']\s+content=["']width=device-width,\s*initial-scale=1\.0["']\s*\/?>/i,
        `${sample.type} sandbox template must include responsive viewport meta`
      );
      if (sample.type === 'tensorboard') {
        assert.match(html, /@media\s*\(max-width:\s*640px\)/);
        assert.match(html, /\.table-wrap\s*\{[^}]*overflow-x:\s*auto/);
        assert.match(html, /minmax\(min\(300px,\s*100%\),\s*1fr\)/);
      }
      if (sample.type === 'markdown') {
        assert.match(html, /p-4 sm:p-8/);
        assert.match(html, /overflow-x-auto/);
      }
    }
  });

  test('global stylesheet defines .no-scrollbar utility and App.tsx / components use responsive drawer and layout primitives', () => {
    const styles = fs.readFileSync(path.resolve(process.cwd(), 'src/web/styles.css'), 'utf8');
    assert.match(styles, /\.no-scrollbar\b/);

    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/web/App.tsx'), 'utf8');
    assert.match(appSource, /const \[sidebarOpen, setSidebarOpen\] = useState<boolean>\(false\)/);
    assert.match(appSource, /lg:static lg:z-auto lg:w-\[272px\]/);
    assert.match(appSource, /translate-x-0['"]?\s*:\s*['"]-translate-x-full lg:translate-x-0/);
    assert.match(appSource, /aria-label="Toggle artifacts sidebar"/);
    assert.match(appSource, /h-dvh w-full/);
    assert.match(appSource, /hidden sm:grid sm:grid-cols-/);

    const diffSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/web/components/DiffViewer.tsx'),
      'utf8'
    );
    assert.match(diffSource, /grid-cols-\[28px_28px_16px_minmax\(0,1fr\)\]\s+sm:grid-cols-\[44px_44px_20px_minmax\(0,1fr\)\]/);

    const shareSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/web/components/BatchShareModal.tsx'),
      'utf8'
    );
    assert.match(shareSource, /max-h-\[92dvh\] sm:max-h-\[88dvh\]/);
    assert.match(shareSource, /flex-col sm:flex-row/);

    const wsSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/web/components/WorkspaceBar.tsx'),
      'utf8'
    );
    assert.match(wsSource, /max-h-\[90dvh\]/);
    assert.match(wsSource, /flex-col sm:flex-row/);
  });

  test('built dist/public/index.html preserves SEO performance budgets alongside responsive studio preview markup', () => {
    const publicDir = path.resolve(process.cwd(), 'dist/public');
    const htmlPath = path.join(publicDir, 'index.html');
    assert.ok(fs.existsSync(htmlPath), 'dist/public/index.html must exist (run npm run build first)');

    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(html, /overflow-x-clip/);
    assert.match(html, /flex-row overflow-x-auto no-scrollbar sm:grid sm:grid-cols-2 lg:flex lg:flex-col/);
    assert.match(html, /\.no-scrollbar\b/);

    const entryScriptMatch = html.match(/<script type="module"[^>]+src="\/assets\/(index-[^"]+\.js)"/);
    assert.ok(entryScriptMatch, 'Built index.html must reference Vite entry script chunk');
    const entrySizeBytes = fs.statSync(path.join(publicDir, 'assets', entryScriptMatch[1])).size;
    assert.ok(
      entrySizeBytes < 40 * 1024,
      `Expected zero-React landing entry JS < 40 KB, got ${Math.round(entrySizeBytes / 1024)} KB`
    );
  });
});
