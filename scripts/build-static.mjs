import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(ROOT, 'fileshare', 'templates');
const STATIC_DIR = path.join(ROOT, 'static');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SITE_ORIGIN = 'https://tempest.obliquesuite.com';
const GENERATED_SHELL_PATH = path.join(ROOT, 'src', 'templates', 'baseShell.ts');

const URL_MAP = {
  landing: '/',
  features: '/features/',
  how_it_works: '/how-it-works/',
  tech_stack: '/tech-stack/',
  upload: '/upload/',
  privacy: '/privacy/',
  terms: '/terms/',
  documentation: '/documentation/',
  api_reference: '/api-reference/',
  contact: '/contact/',
};

function resolveDjangoSimpleTags(html, activeNav = '') {
  const year = String(new Date().getUTCFullYear());
  let out = html;

  // Remove {% load static %}
  out = out.replace(/\{%\s*load\s+static\s*%\}/g, '');

  // {% static 'path' %} -> /static/path
  out = out.replace(/\{%\s*static\s+['"]([^'"]+)['"]\s*%\}/g, (_, p) => `/static/${p.replace(/^\/+/, '')}`);

  // {% now "Y" %} -> current year
  out = out.replace(/\{%\s*now\s+['"]Y['"]\s*%\}/g, year);

  // Active nav checks
  out = out.replace(
    /\{%\s*if\s+request\.resolver_match\.url_name\s*==\s*['"]([^'"]+)['"]\s*%\}class="on" aria-current="page"\{%\s*endif\s*%\}/g,
    (_, name) => (name === activeNav ? 'class="on" aria-current="page"' : '')
  );

  // {% url 'name' %} -> mapped path
  out = out.replace(/\{%\s*url\s+['"]([^'"]+)['"]\s*%\}/g, (_, name) => {
    if (URL_MAP[name]) return URL_MAP[name];
    throw new Error(`Unknown static {% url '${name}' %}`);
  });

  // Update API example origin for live Cloudflare deployment
  out = out.replaceAll('https://tempest-u-oiya.fly.dev', SITE_ORIGIN);

  return out;
}

function extractBlocks(templateSource) {
  const blocks = {};
  const regex = /\{%\s*block\s+(\w+)\s*%\}([\s\S]*?)\{%\s*endblock\s*%\}/g;
  let match;
  while ((match = regex.exec(templateSource)) !== null) {
    blocks[match[1]] = match[2];
  }
  return blocks;
}

function escapeAttr(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function buildSeoMeta({ urlPath, title, description }) {
  const canonicalUrl = `${SITE_ORIGIN}${urlPath}`;
  const ogTitle = urlPath === '/' ? 'Tempest Share: Self-Destructing Encrypted File Sharing' : title;
  const ogImage = `${SITE_ORIGIN}/static/favicons/android-chrome-512x512.png`;
  return [
    `<link rel="canonical" href="${escapeAttr(canonicalUrl)}">`,
    `<meta name="robots" content="index, follow">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Tempest Share">`,
    `<meta property="og:title" content="${escapeAttr(ogTitle)}">`,
    `<meta property="og:description" content="${escapeAttr(description)}">`,
    `<meta property="og:url" content="${escapeAttr(canonicalUrl)}">`,
    `<meta property="og:image" content="${escapeAttr(ogImage)}">`,
    `<meta property="og:image:alt" content="Tempest Share logo">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escapeAttr(ogTitle)}">`,
    `<meta name="twitter:description" content="${escapeAttr(description)}">`,
    `<meta name="twitter:image" content="${escapeAttr(ogImage)}">`,
  ].join('\n  ');
}

function renderWithBase(baseHtml, blocks, activeNav = '') {
  let rendered = baseHtml.replace(
    /\{%\s*block\s+(\w+)\s*%\}([\s\S]*?)\{%\s*endblock\s*%\}/g,
    (_, name, fallback) => (Object.prototype.hasOwnProperty.call(blocks, name) ? blocks[name] : fallback)
  );
  return resolveDjangoSimpleTags(rendered, activeNav);
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  const baseRaw = fs.readFileSync(path.join(TEMPLATES_DIR, 'base.html'), 'utf8');

  // Clean and recreate public/
  fs.rmSync(PUBLIC_DIR, { recursive: true, force: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  // Copy static assets (favicons) to public/static/ and root favicon.ico
  copyDirRecursive(STATIC_DIR, path.join(PUBLIC_DIR, 'static'));
  const rootFavicon = path.join(STATIC_DIR, 'favicons', 'favicon.ico');
  if (fs.existsSync(rootFavicon)) {
    fs.copyFileSync(rootFavicon, path.join(PUBLIC_DIR, 'favicon.ico'));
  }

  // Write Workers Static Assets _headers for full security headers on static pages
  const headersFile = `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
  Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com; img-src 'self' data: https://*.google-analytics.com https://*.googletagmanager.com; connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
`;
  fs.writeFileSync(path.join(PUBLIC_DIR, '_headers'), headersFile, 'utf8');

  // Copy robots.txt
  const robotsSrc = path.join(TEMPLATES_DIR, 'robots.txt');
  if (fs.existsSync(robotsSrc)) {
    fs.copyFileSync(robotsSrc, path.join(PUBLIC_DIR, 'robots.txt'));
  }

  // Render all static pages into public/
  const staticPages = [
    { template: 'landing.html', out: 'index.html', urlPath: '/', activeNav: '', priority: '1.0', changefreq: 'weekly' },
    { template: 'features.html', out: 'features/index.html', urlPath: '/features/', activeNav: 'features', priority: '0.8', changefreq: 'monthly' },
    { template: 'how_it_works.html', out: 'how-it-works/index.html', urlPath: '/how-it-works/', activeNav: 'how_it_works', priority: '0.8', changefreq: 'monthly' },
    { template: 'tech_stack.html', out: 'tech-stack/index.html', urlPath: '/tech-stack/', activeNav: '', priority: '0.6', changefreq: 'monthly' },
    { template: 'privacy.html', out: 'privacy/index.html', urlPath: '/privacy/', activeNav: '', priority: '0.5', changefreq: 'yearly' },
    { template: 'terms.html', out: 'terms/index.html', urlPath: '/terms/', activeNav: '', priority: '0.5', changefreq: 'yearly' },
    { template: 'documentation.html', out: 'documentation/index.html', urlPath: '/documentation/', activeNav: 'documentation', priority: '0.8', changefreq: 'monthly' },
    { template: 'api_reference.html', out: 'api-reference/index.html', urlPath: '/api-reference/', activeNav: '', priority: '0.7', changefreq: 'monthly' },
    { template: 'contact.html', out: 'contact/index.html', urlPath: '/contact/', activeNav: '', priority: '0.6', changefreq: 'yearly' },
  ];

  const defaultDesc =
    'Tempest Share lets you send files through links that expire, lock with a password, or vanish after one download. Zero-knowledge browser AES-256 encryption, then deleted for real.';

  for (const page of staticPages) {
    const raw = fs.readFileSync(path.join(TEMPLATES_DIR, page.template), 'utf8');
    const blocks = extractBlocks(raw);
    blocks.seo_meta = buildSeoMeta({
      urlPath: page.urlPath,
      title: (blocks.title || 'Tempest').trim(),
      description: (blocks.description || defaultDesc).trim(),
    });
    const html = renderWithBase(baseRaw, blocks, page.activeNav);
    const outPath = path.join(PUBLIC_DIR, page.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, html, 'utf8');
  }

  // Generate public/sitemap.xml for Google Search Console & search engines
  const today = new Date().toISOString().slice(0, 10);
  const sitemapEntries = [
    ...staticPages.map((p) => ({ urlPath: p.urlPath, priority: p.priority, changefreq: p.changefreq })),
    { urlPath: '/upload/', priority: '0.9', changefreq: 'weekly' },
  ];
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapEntries
  .map(
    (entry) => `  <url>
    <loc>${SITE_ORIGIN}${entry.urlPath}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
  )
  .join('\n')}
</urlset>
`;
  fs.writeFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'), sitemapXml, 'utf8');

  // Generate src/templates/baseShell.ts for dynamic Worker pages
  const shellWithPlaceholders = resolveDjangoSimpleTags(
    baseRaw.replace(
      /\{%\s*block\s+(\w+)\s*%\}([\s\S]*?)\{%\s*endblock\s*%\}/g,
      (_, name) => `__BLOCK_${name.toUpperCase()}__`
    ),
    ''
  );

  fs.mkdirSync(path.dirname(GENERATED_SHELL_PATH), { recursive: true });
  const tsContent = `// AUTO-GENERATED by scripts/build-static.mjs from fileshare/templates/base.html
// Do not edit directly; run \`npm run build:static\` to regenerate.

export interface BaseLayoutOptions {
  title?: string;
  description?: string;
  seoMeta?: string;
  extraHead?: string;
  extraCss?: string;
  bodyClass?: string;
  content: string;
  extraJs?: string;
}

const DEFAULT_TITLE = 'Tempest';
const DEFAULT_DESCRIPTION =
  'Tempest Share lets you send files through links that expire, lock with a password, or vanish after one download. Zero-knowledge browser AES-256 encryption, then deleted for real.';

const BASE_TEMPLATE = ${JSON.stringify(shellWithPlaceholders)};

export function renderBaseLayout(opts: BaseLayoutOptions): string {
  return BASE_TEMPLATE
    .replace('__BLOCK_TITLE__', opts.title ?? DEFAULT_TITLE)
    .replace('__BLOCK_DESCRIPTION__', opts.description ?? DEFAULT_DESCRIPTION)
    .replace('__BLOCK_SEO_META__', opts.seoMeta ?? '')
    .replace('__BLOCK_EXTRA_HEAD__', opts.extraHead ?? '')
    .replace('__BLOCK_EXTRA_CSS__', opts.extraCss ?? '')
    .replace('__BLOCK_BODY_CLASS__', opts.bodyClass ?? '')
    .replace('__BLOCK_CONTENT__', opts.content)
    .replace('__BLOCK_EXTRA_JS__', opts.extraJs ?? '');
}
`;
  fs.writeFileSync(GENERATED_SHELL_PATH, tsContent, 'utf8');
  console.log(`Built ${staticPages.length} static pages into public/ and generated src/templates/baseShell.ts`);
}

main();
