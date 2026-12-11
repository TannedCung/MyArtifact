import type { ArtifactMetadata, ShareLink, Workspace } from '../core/types.js';

export interface SharePreviewMeta {
  title: string;
  ogTitle: string;
  description: string;
  imageUrl: string;
  imageAlt: string;
}

const SHARE_TOKEN_RE = /^ma_sl_[A-Za-z0-9_-]{24,96}$/;

/**
 * Fast pre-check so garbage or bot-probe `/s/<token>` requests return the generic
 * fallback immediately without querying PostgreSQL or SQLite.
 */
export function isValidShareTokenFormat(token: string): boolean {
  return SHARE_TOKEN_RE.test(token);
}

/**
 * Strip control characters / newlines, normalize whitespace, and clamp text length.
 */
export function sanitizePreviewText(
  raw: string | undefined | null,
  maxLen: number
): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  if (maxLen <= 1) return cleaned.slice(0, Math.max(0, maxLen));
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Strictly escape HTML special characters for safe attribute and <title> injection.
 */
export function escapeHtmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getRuntimeLabel(artifact: ArtifactMetadata): string {
  const tags = (artifact.tags || []).map((t) => t.toLowerCase());
  if (
    tags.some(
      (t) => t === 'threejs' || t === '3d' || t === 'scene-3d' || t === 'template:scene-3d'
    )
  ) {
    return 'Three.js';
  }
  switch (artifact.type) {
    case 'react':
      return 'React';
    case 'html':
      return 'HTML';
    case 'mermaid':
      return 'Mermaid';
    case 'markdown':
      return 'Markdown';
    case 'svg':
      return 'SVG';
    case 'tensorboard':
      return 'TensorBoard';
    case 'code':
    default:
      return 'Code';
  }
}

export function buildSharePreviewMeta(params: {
  baseOrigin: string;
  bundle?: {
    link: ShareLink;
    workspace: Workspace;
    artifacts: ArtifactMetadata[];
  } | null;
  requestedArtifactSlug?: string | null;
}): SharePreviewMeta {
  const safeOrigin = (params.baseOrigin || 'https://myartifact.app').replace(/\/+$/, '');
  const imageUrl = `${safeOrigin}/og-image.png`;
  const bundle = params.bundle;

  if (!bundle || bundle.link.accessMode !== 'anyone' || bundle.artifacts.length === 0) {
    return {
      title: 'Shared Artifact — MyArtifact Cloud',
      ogTitle: 'Shared Artifact — MyArtifact Cloud',
      description: 'Open this shared interactive visual artifact in MyArtifact Cloud.',
      imageUrl,
      imageAlt: 'MyArtifact Cloud Shared Visual Artifact',
    };
  }

  const reqSlug = params.requestedArtifactSlug?.trim() || '';
  const matchedArtifact = reqSlug
    ? bundle.artifacts.find(
        (a) => a.id === reqSlug || a.slug.toLowerCase() === reqSlug.toLowerCase()
      )
    : undefined;
  const primary = matchedArtifact || bundle.artifacts[0];
  const runtimeLabel = getRuntimeLabel(primary);

  let ogTitle: string;
  let description: string;

  if (bundle.artifacts.length === 1 || matchedArtifact) {
    const cleanTitle = sanitizePreviewText(primary.title, 84) || 'Shared Artifact';
    ogTitle = `${cleanTitle} (v${primary.currentVersion} · ${runtimeLabel})`;
    description =
      sanitizePreviewText(primary.description, 200) ||
      `Interactive ${runtimeLabel} artifact (v${primary.currentVersion}) shared via MyArtifact.`;
  } else {
    const cleanLabel =
      sanitizePreviewText(bundle.link.label || primary.title, 80) || 'Shared Collection';
    ogTitle = `${cleanLabel} (${bundle.artifacts.length} artifacts)`;
    const sampleNames = bundle.artifacts
      .slice(0, 3)
      .map((a) => sanitizePreviewText(a.title, 40))
      .filter(Boolean)
      .join(', ');
    description = sanitizePreviewText(
      `Explore ${bundle.artifacts.length} shared interactive visual artifacts on MyArtifact${
        sampleNames ? `: ${sampleNames}` : ''
      }.`,
      200
    );
  }

  const title = sanitizePreviewText(`${ogTitle} — MyArtifact`, 120) || 'Shared Artifact — MyArtifact';
  const imageAlt = sanitizePreviewText(`${ogTitle} — MyArtifact`, 140) || 'MyArtifact Shared Visual Artifact';

  return {
    title,
    ogTitle,
    description,
    imageUrl,
    imageAlt,
  };
}

export const MINIMAL_SHARE_FALLBACK_HTML = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Shared Artifact — MyArtifact Cloud</title>
    <meta name="description" content="Open this shared interactive visual artifact in MyArtifact Cloud." />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="MyArtifact" />
    <meta property="og:title" content="Shared Artifact — MyArtifact Cloud" />
    <meta property="og:description" content="Open this shared interactive visual artifact in MyArtifact Cloud." />
    <meta property="og:image" content="/og-image.png" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="MyArtifact Cloud Shared Visual Artifact" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="Shared Artifact — MyArtifact Cloud" />
    <meta name="twitter:description" content="Open this shared interactive visual artifact in MyArtifact Cloud." />
    <meta name="twitter:image" content="/og-image.png" />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

/**
 * Safely rewrite title, description, robots, canonical, OG/Twitter tags, and remove homepage
 * JSON-LD in built SPA HTML for `/s/:token` share links without breaking SPA hydration.
 */
export function injectSharePreviewMetaIntoHtml(
  baseHtml: string,
  meta: SharePreviewMeta
): string {
  const safeTitle = escapeHtmlAttr(sanitizePreviewText(meta.title, 120) || 'Shared Artifact — MyArtifact Cloud');
  const safeOgTitle = escapeHtmlAttr(sanitizePreviewText(meta.ogTitle, 120) || safeTitle);
  const safeDesc = escapeHtmlAttr(
    sanitizePreviewText(meta.description, 240) ||
      'Open this shared interactive visual artifact in MyArtifact Cloud.'
  );
  const safeImageUrl = escapeHtmlAttr(sanitizePreviewText(meta.imageUrl, 512));
  const safeImageAlt = escapeHtmlAttr(
    sanitizePreviewText(meta.imageAlt, 140) || 'MyArtifact Cloud Shared Visual Artifact'
  );

  return baseHtml
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${safeTitle}</title>`)
    .replace(
      /<meta\s+name=["']description["'][\s\S]*?\/>/i,
      () => `<meta name="description" content="${safeDesc}" />`
    )
    .replace(
      /<meta\s+name=["']robots["'][\s\S]*?\/>/i,
      () => `<meta name="robots" content="noindex, nofollow, noarchive" />`
    )
    .replace(/<link\s+rel=["']canonical["'][\s\S]*?\/>\s*/gi, () => '')
    .replace(/<meta\s+property=["']og:url["'][\s\S]*?\/>\s*/gi, () => '')
    .replace(
      /<meta\s+property=["']og:title["'][\s\S]*?\/>/i,
      () => `<meta property="og:title" content="${safeOgTitle}" />`
    )
    .replace(
      /<meta\s+property=["']og:description["'][\s\S]*?\/>/i,
      () => `<meta property="og:description" content="${safeDesc}" />`
    )
    .replace(
      /<meta\s+property=["']og:image["'][\s\S]*?\/>/i,
      () => `<meta property="og:image" content="${safeImageUrl}" />`
    )
    .replace(
      /<meta\s+property=["']og:image:alt["'][\s\S]*?\/>/i,
      () => `<meta property="og:image:alt" content="${safeImageAlt}" />`
    )
    .replace(
      /<meta\s+name=["']twitter:title["'][\s\S]*?\/>/i,
      () => `<meta name="twitter:title" content="${safeOgTitle}" />`
    )
    .replace(
      /<meta\s+name=["']twitter:description["'][\s\S]*?\/>/i,
      () => `<meta name="twitter:description" content="${safeDesc}" />`
    )
    .replace(
      /<meta\s+name=["']twitter:image["'][\s\S]*?\/>/i,
      () => `<meta name="twitter:image" content="${safeImageUrl}" />`
    )
    .replace(/<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>\s*/gi, () => '');
}
