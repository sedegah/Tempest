import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TEMPLATES_DIR = path.join(ROOT, 'fileshare', 'templates');
const STATIC_DIR = path.join(ROOT, 'static');
const PUBLIC_DIR = path.join(ROOT, 'public');
const WORKER_ORIGIN = 'https://tempest-frontend.sedegahkimathi.workers.dev';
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
  out = out.replaceAll('https://tempest-u-oiya.fly.dev', WORKER_ORIGIN);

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
  Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
`;
  fs.writeFileSync(path.join(PUBLIC_DIR, '_headers'), headersFile, 'utf8');

  // Copy robots.txt
  const robotsSrc = path.join(TEMPLATES_DIR, 'robots.txt');
  if (fs.existsSync(robotsSrc)) {
    fs.copyFileSync(robotsSrc, path.join(PUBLIC_DIR, 'robots.txt'));
  }

  // Render all static pages into public/
  const staticPages = [
    { template: 'landing.html', out: 'index.html', activeNav: '' },
    { template: 'features.html', out: 'features/index.html', activeNav: 'features' },
    { template: 'how_it_works.html', out: 'how-it-works/index.html', activeNav: 'how_it_works' },
    { template: 'tech_stack.html', out: 'tech-stack/index.html', activeNav: '' },
    { template: 'privacy.html', out: 'privacy/index.html', activeNav: '' },
    { template: 'terms.html', out: 'terms/index.html', activeNav: '' },
    { template: 'documentation.html', out: 'documentation/index.html', activeNav: 'documentation' },
    { template: 'api_reference.html', out: 'api-reference/index.html', activeNav: '' },
    { template: 'contact.html', out: 'contact/index.html', activeNav: '' },
  ];

  for (const page of staticPages) {
    const raw = fs.readFileSync(path.join(TEMPLATES_DIR, page.template), 'utf8');
    const blocks = extractBlocks(raw);
    const html = renderWithBase(baseRaw, blocks, page.activeNav);
    const outPath = path.join(PUBLIC_DIR, page.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, html, 'utf8');
  }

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
  extraHead?: string;
  extraCss?: string;
  bodyClass?: string;
  content: string;
  extraJs?: string;
}

const DEFAULT_TITLE = 'Tempest';
const DEFAULT_DESCRIPTION =
  'Tempest shares files through links that expire, lock with a password, or die after one download. Optional AES-256 encryption, then deleted for real.';

const BASE_TEMPLATE = ${JSON.stringify(shellWithPlaceholders)};

export function renderBaseLayout(opts: BaseLayoutOptions): string {
  return BASE_TEMPLATE
    .replace('__BLOCK_TITLE__', opts.title ?? DEFAULT_TITLE)
    .replace('__BLOCK_DESCRIPTION__', opts.description ?? DEFAULT_DESCRIPTION)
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
