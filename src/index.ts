import {
  decryptBytes,
  encryptBytes,
  generateFileToken,
  generateShortCode,
  getObfuscatedToken,
  hashPassword,
  parseSession,
  signSession,
  timingSafeEqualStr,
  verifyPassword,
} from './crypto';
import {
  claimFileDownloadSlot,
  claimShortLinkSlot,
  createSharedFile,
  createShortLink,
  deleteFileAndStorage,
  getExpiredFiles,
  getFileByUuid,
  getFileExpirationReason,
  getLatestShortCodeForFile,
  getRecentFailedAuthAttempts,
  getShortLinkByCode,
  getShortLinkExpirationReason,
  logAccess,
} from './db';
import {
  renderDownloadAuthPage,
  renderDownloadPage,
  renderErrorPage,
  renderLinkExpiredPage,
  renderProcessingPage,
  renderSuccessPage,
  renderUploadPage,
} from './templates/pages';
import { createStoredZip } from './zip';

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
const BLOCKED_EXTENSIONS = new Set(['.exe', '.bat', '.sh', '.bin', '.cmd', '.msi']);
const ALLOWED_EXPIRY_HOURS = new Set([0.166, 1, 5, 24, 72, 168]);
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes per unlocked file

const CSP_HEADER = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com",
  "img-src 'self' data: https://*.google-analytics.com https://*.googletagmanager.com",
  "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

function isSameOriginPost(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // Non-browser clients (e.g. curl/API) omit Origin
  const reqUrl = new URL(request.url);
  return origin === reqUrl.origin;
}

function withSecurityHeaders(response: Response, request: Request, noIndex = false): Response {
  const headers = new Headers(response.headers);
  const reqUrl = new URL(request.url);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  headers.set('Content-Security-Policy', CSP_HEADER);
  if (noIndex || reqUrl.hostname.endsWith('.workers.dev')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  }
  if (reqUrl.protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function htmlResponse(html: string, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function buildSessionCookie(signedValue: string, isHttps: boolean): string {
  const parts = [
    `tempest_session=${signedValue}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=1800',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() || 'file';
  return base.replace(/[\r\n"<>|:*?]/g, '_').slice(0, 180);
}

function getExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

// Per-minute edge cache rate limiter
async function isRateLimited(request: Request, bucket: string, limitPerMinute: number): Promise<boolean> {
  try {
    const ip = getClientIp(request);
    const minuteBucket = Math.floor(Date.now() / 60000);
    const cacheKey = new Request(`https://ratelimit.tempest.internal/${bucket}/${encodeURIComponent(ip)}/${minuteBucket}`);
    const cache = caches.default;
    const existing = await cache.match(cacheKey);
    const count = existing ? parseInt(await existing.text(), 10) || 0 : 0;
    if (count >= limitPerMinute) {
      return true;
    }
    const next = new Response(String(count + 1), {
      headers: { 'Cache-Control': 'public, max-age=65' },
    });
    await cache.put(cacheKey, next);
    return false;
  } catch {
    return false;
  }
}

async function handleUpload(request: Request, env: Env): Promise<Response> {
  if (request.method === 'GET') {
    return htmlResponse(renderUploadPage());
  }

  if (request.method !== 'POST') {
    return htmlResponse(renderErrorPage(404), 404);
  }

  if (!isSameOriginPost(request)) {
    return htmlResponse(renderUploadPage({ error: 'Cross-origin upload rejected.' }), 403);
  }

  if (await isRateLimited(request, 'upload', 5)) {
    return htmlResponse(renderErrorPage(429), 429);
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return htmlResponse(renderUploadPage({ error: 'Invalid upload payload.' }), 400);
  }

  const rawFiles = formData.getAll('file').filter((v): v is File => v instanceof File && v.size > 0);
  const rawPassword = String(formData.get('password') ?? '').trim();
  const isClientE2ee = String(formData.get('e2ee') ?? '') === '1';
  const encrypt = formData.get('encrypt') !== null;
  const isAjaxE2ee = request.headers.get('X-Tempest-Client') === 'e2ee';
  const expiresRaw = String(formData.get('expires_in_hours') ?? '24');
  const maxDownloadsRaw = String(formData.get('max_downloads') ?? '1');

  const expiresInHours = ALLOWED_EXPIRY_HOURS.has(Number(expiresRaw)) ? Number(expiresRaw) : 24;
  const maxDownloadsParsed = parseInt(maxDownloadsRaw, 10);
  const maxDownloads =
    Number.isFinite(maxDownloadsParsed) && maxDownloadsParsed >= 1 && maxDownloadsParsed <= 100
      ? maxDownloadsParsed
      : 1;

  if (rawFiles.length === 0) {
    if (isAjaxE2ee) return Response.json({ error: 'Please select at least one file.' }, { status: 400 });
    return htmlResponse(
      renderUploadPage({
        fileError: 'Please select at least one file.',
        expiresInHours: expiresRaw,
        maxDownloads: maxDownloadsRaw,
        encrypt,
      }),
      400
    );
  }

  let totalSize = 0;
  for (const f of rawFiles) {
    totalSize += f.size;
    if (totalSize > MAX_FILE_SIZE) {
      if (isAjaxE2ee) return Response.json({ error: 'Total file size must be under 100MB.' }, { status: 400 });
      return htmlResponse(
        renderUploadPage({
          fileError: 'Total file size must be under 100MB.',
          expiresInHours: expiresRaw,
          maxDownloads: maxDownloadsRaw,
          encrypt,
        }),
        400
      );
    }
    const checkName = isClientE2ee ? String(formData.get('original_name') ?? f.name) : f.name;
    const ext = getExtension(checkName);
    if (BLOCKED_EXTENSIONS.has(ext)) {
      const msg = `Executable files are not allowed (${checkName}).`;
      if (isAjaxE2ee) return Response.json({ error: msg }, { status: 400 });
      return htmlResponse(
        renderUploadPage({
          fileError: msg,
          expiresInHours: expiresRaw,
          maxDownloads: maxDownloadsRaw,
          encrypt,
        }),
        400
      );
    }
  }

  if (rawPassword.length > 128) {
    if (isAjaxE2ee) return Response.json({ error: 'Password must be 128 characters or fewer.' }, { status: 400 });
    return htmlResponse(
      renderUploadPage({
        passwordError: 'Password must be 128 characters or fewer.',
        expiresInHours: expiresRaw,
        maxDownloads: maxDownloadsRaw,
        encrypt,
      }),
      400
    );
  }

  const fileId = crypto.randomUUID();
  const fileToken = generateFileToken();
  const isMultiple = !isClientE2ee && rawFiles.length > 1;
  const originalName = isClientE2ee
    ? sanitizeFilename(String(formData.get('original_name') ?? 'encrypted.bin'))
    : isMultiple
      ? 'Archive.zip'
      : sanitizeFilename(rawFiles[0].name);
  const fileName = `${fileId}_${originalName}`;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiresInHours * 3600 * 1000);
  const hashedPassword = rawPassword ? await hashPassword(rawPassword) : null;

  let encryptionKey: string | null = null;

  if (isClientE2ee) {
    // Zero-knowledge upload: file is already AES-256-GCM encrypted in the browser.
    // Stream opaque ciphertext straight to R2; the decryption key never touches the server.
    await env.BUCKET.put(fileName, rawFiles[0].stream(), {
      httpMetadata: { contentType: 'application/octet-stream' },
    });
    encryptionKey = 'client-e2ee-v1';
  } else if (!isMultiple && !encrypt) {
    // Stream single unencrypted file directly to R2 to minimize memory usage
    await env.BUCKET.put(fileName, rawFiles[0].stream(), {
      httpMetadata: { contentType: 'application/octet-stream' },
    });
  } else {
    let payloadBytes: Uint8Array;
    if (isMultiple) {
      const entries = await Promise.all(
        rawFiles.map(async (f) => ({
          name: sanitizeFilename(f.name),
          data: new Uint8Array(await f.arrayBuffer()),
        }))
      );
      payloadBytes = createStoredZip(entries);
    } else {
      payloadBytes = new Uint8Array(await rawFiles[0].arrayBuffer());
    }

    if (encrypt) {
      const encrypted = await encryptBytes(payloadBytes, fileId, env.SECRET_KEY);
      payloadBytes = encrypted.ciphertext;
      encryptionKey = encrypted.keyString;
    }

    await env.BUCKET.put(fileName, payloadBytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
    });
  }

  await createSharedFile(env.DB, {
    id: fileId,
    token: fileToken,
    file_name: fileName,
    original_name: originalName,
    uploaded_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
    max_downloads: maxDownloads,
    download_count: 0,
    encryption_key: encryptionKey,
    password: hashedPassword,
  });

  await createShortLink(env.DB, {
    id: crypto.randomUUID(),
    code: generateShortCode(8),
    shared_file_id: fileId,
    created_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
    max_downloads: maxDownloads,
    download_count: 0,
    is_active: 1,
  });

  const secureToken = await getObfuscatedToken(fileToken, env.SECRET_KEY);
  const successPath = `/success/${secureToken}/${fileId}/`;
  if (isAjaxE2ee) {
    return Response.json({ successUrl: successPath }, { status: 200 });
  }
  const redirectUrl = new URL(successPath, request.url);
  return Response.redirect(redirectUrl.toString(), 302);
}

async function handleSuccess(request: Request, env: Env, token: string, originalUuid: string): Promise<Response> {
  const sharedFile = await getFileByUuid(env.DB, originalUuid);
  if (!sharedFile) {
    return htmlResponse(renderErrorPage(404), 404);
  }

  const expectedToken = await getObfuscatedToken(sharedFile.token, env.SECRET_KEY);
  if (!timingSafeEqualStr(token, expectedToken)) {
    return htmlResponse(renderErrorPage(404), 404);
  }

  const shortCode = await getLatestShortCodeForFile(env.DB, sharedFile.id);
  const reqUrl = new URL(request.url);
  const forwardedHost = request.headers.get('X-Forwarded-Host');
  const origin = forwardedHost ? `${reqUrl.protocol}//${forwardedHost}` : reqUrl.origin;
  const link = shortCode
    ? `${origin}/s/${shortCode}/`
    : `${origin}/download/${token}/${originalUuid}/`;

  return htmlResponse(renderSuccessPage(link, sharedFile));
}

async function handleStatusApi(env: Env, token: string, originalUuid: string): Promise<Response> {
  const sharedFile = await getFileByUuid(env.DB, originalUuid);
  if (!sharedFile) {
    return Response.json({ error: 'File not found' }, { status: 404 });
  }

  const expectedToken = await getObfuscatedToken(sharedFile.token, env.SECRET_KEY);
  if (!timingSafeEqualStr(token, expectedToken)) {
    return Response.json({ error: 'Unauthorized' }, { status: 403 });
  }

  return Response.json(
    {
      downloaded: sharedFile.download_count,
      is_expired: getFileExpirationReason(sharedFile) !== null,
      expires_at_iso: sharedFile.expires_at,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

async function handleShortRedirect(request: Request, env: Env, code: string): Promise<Response> {
  if (await isRateLimited(request, 'short', 30)) {
    return htmlResponse(renderErrorPage(429), 429);
  }

  const link = await getShortLinkByCode(env.DB, code);
  if (!link) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  if (!link.is_active) {
    return htmlResponse(renderLinkExpiredPage('This link has been deactivated.'), 403);
  }

  const sharedFile = await getFileByUuid(env.DB, link.shared_file_id);
  if (!sharedFile) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  const linkExpiredReason = getShortLinkExpirationReason(link);
  if (linkExpiredReason) {
    return htmlResponse(renderLinkExpiredPage(linkExpiredReason), 410);
  }

  const fileExpiredReason = getFileExpirationReason(sharedFile);
  if (fileExpiredReason) {
    return htmlResponse(renderLinkExpiredPage(`Associated file: ${fileExpiredReason}`), 410);
  }

  const claimed = await claimShortLinkSlot(env.DB, link.id);
  if (!claimed) {
    return htmlResponse(renderLinkExpiredPage('Download limit reached.'), 410);
  }

  await logAccess(
    env.DB,
    sharedFile.id,
    getClientIp(request),
    request.headers.get('User-Agent') ?? '',
    'short_redirect'
  );

  const secureToken = await getObfuscatedToken(sharedFile.token, env.SECRET_KEY);
  const target = new URL(`/download/${secureToken}/${sharedFile.id}/`, request.url);
  return Response.redirect(target.toString(), 302);
}

async function handleDownloadPage(
  request: Request,
  env: Env,
  token: string,
  originalUuid: string
): Promise<Response> {
  if (await isRateLimited(request, 'download', 20)) {
    return htmlResponse(renderErrorPage(429), 429);
  }

  const sharedFile = await getFileByUuid(env.DB, originalUuid);
  if (!sharedFile) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  const expectedToken = await getObfuscatedToken(sharedFile.token, env.SECRET_KEY);
  if (!timingSafeEqualStr(token, expectedToken)) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  const expiredReason = getFileExpirationReason(sharedFile);
  if (expiredReason) {
    await logAccess(
      env.DB,
      sharedFile.id,
      getClientIp(request),
      request.headers.get('User-Agent') ?? '',
      'expired'
    );
    return htmlResponse(renderLinkExpiredPage(expiredReason), 410);
  }

  if (sharedFile.download_count === -1) {
    return htmlResponse(renderProcessingPage());
  }

  if (sharedFile.password) {
    const isHttps = new URL(request.url).protocol === 'https:';
    const clientIp = getClientIp(request);
    const session = await parseSession(request.headers.get('Cookie'), env.SECRET_KEY);

    // Server-side per-IP attempt count in a 15-minute rolling window (temporary lockout, never destroys file)
    const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
    const { count: priorAttempts, retryAfterSeconds } = await getRecentFailedAuthAttempts(
      env.DB,
      sharedFile.id,
      clientIp,
      LOCKOUT_WINDOW_MS
    );
    if (priorAttempts >= 3) {
      return htmlResponse(
        renderDownloadAuthPage({
          panel: 'locked',
          token,
          originalUuid,
          retryAfterMinutes: Math.max(1, Math.ceil(retryAfterSeconds / 60)),
        }),
        429,
        { 'Retry-After': String(retryAfterSeconds) }
      );
    }

    if (request.method === 'POST') {
      if (!isSameOriginPost(request)) {
        return htmlResponse(
          renderDownloadAuthPage({
            panel: 'auth',
            token,
            originalUuid,
            sharedFile,
            error: 'Cross-origin request rejected.',
            attempts: priorAttempts,
          }),
          403
        );
      }

      let submittedPassword = '';
      try {
        const fd = await request.formData();
        submittedPassword = String(fd.get('password') ?? '');
      } catch {
        submittedPassword = '';
      }

      const ok = await verifyPassword(sharedFile.password, submittedPassword);
      if (!ok) {
        await logAccess(
          env.DB,
          sharedFile.id,
          clientIp,
          request.headers.get('User-Agent') ?? '',
          'auth_failed'
        );
        const attempts = priorAttempts + 1;

        if (attempts >= 3) {
          const waitSeconds = retryAfterSeconds > 0 ? retryAfterSeconds : Math.ceil(LOCKOUT_WINDOW_MS / 1000);
          return htmlResponse(
            renderDownloadAuthPage({
              panel: 'locked',
              token,
              originalUuid,
              retryAfterMinutes: Math.max(1, Math.ceil(waitSeconds / 60)),
            }),
            429,
            { 'Retry-After': String(waitSeconds) }
          );
        }

        return htmlResponse(
          renderDownloadAuthPage({
            panel: 'auth',
            token,
            originalUuid,
            sharedFile,
            error: 'Incorrect password.',
            attempts,
          }),
          401
        );
      }

      // Password verified — grant time-limited signed session for this file
      session.authOk[originalUuid] = Date.now() + SESSION_TTL_MS;
      const signed = await signSession(session, env.SECRET_KEY);
      return htmlResponse(renderDownloadPage(token, originalUuid, sharedFile), 200, {
        'Set-Cookie': buildSessionCookie(signed, isHttps),
      });
    }

    if (!session.authOk[originalUuid]) {
      return htmlResponse(
        renderDownloadAuthPage({
          panel: 'auth',
          token,
          originalUuid,
          sharedFile,
          attempts: priorAttempts,
        })
      );
    }
  }

  return htmlResponse(renderDownloadPage(token, originalUuid, sharedFile));
}

async function handlePerformDownload(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  token: string,
  originalUuid: string
): Promise<Response> {
  if (await isRateLimited(request, 'perform_download', 10)) {
    return htmlResponse(renderErrorPage(429), 429);
  }

  const sharedFile = await getFileByUuid(env.DB, originalUuid);
  if (!sharedFile) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  const expectedToken = await getObfuscatedToken(sharedFile.token, env.SECRET_KEY);
  if (!timingSafeEqualStr(token, expectedToken)) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  const expiredReason = getFileExpirationReason(sharedFile);
  if (expiredReason) {
    return htmlResponse(renderLinkExpiredPage(expiredReason), 410);
  }

  if (sharedFile.download_count === -1) {
    return Response.redirect(new URL(`/download/${token}/${originalUuid}/`, request.url).toString(), 302);
  }

  if (sharedFile.password) {
    const session = await parseSession(request.headers.get('Cookie'), env.SECRET_KEY);
    if (!session.authOk[originalUuid]) {
      return Response.redirect(new URL(`/download/${token}/${originalUuid}/`, request.url).toString(), 302);
    }
  }

  // Atomically claim a download slot BEFORE reading/serving the file (prevents race conditions)
  const claimed = await claimFileDownloadSlot(env.DB, sharedFile.id);
  if (!claimed) {
    return htmlResponse(renderLinkExpiredPage('Download limit reached or link expired.'), 410);
  }

  const obj = await env.BUCKET.get(sharedFile.file_name);
  if (!obj) {
    return htmlResponse(renderLinkExpiredPage(), 404);
  }

  const safeName = sanitizeFilename(sharedFile.original_name);
  const encodedName = encodeURIComponent(safeName);
  const headers = new Headers({
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodedName}`,
    'X-Download-Options': 'noopen',
    'Cache-Control': 'no-store, private',
  });

  const isFinalDownload = sharedFile.download_count + 1 >= sharedFile.max_downloads;

  let body: BodyInit;
  if (sharedFile.encryption_key === 'client-e2ee-v1') {
    // Zero-knowledge file: pass encrypted ciphertext directly; browser decrypts locally.
    // On the final download, buffer before purging R2 so delete cannot race the R2 read stream.
    body = isFinalDownload ? await obj.arrayBuffer() : obj.body;
    headers.set('Content-Length', String(obj.size));
    headers.set('X-Tempest-Encrypted', 'client-e2ee-v1');
  } else if (sharedFile.encryption_key) {
    const encryptedBytes = new Uint8Array(await obj.arrayBuffer());
    const decrypted = await decryptBytes(
      encryptedBytes,
      sharedFile.encryption_key,
      sharedFile.id,
      env.SECRET_KEY
    );
    body = decrypted;
    headers.set('Content-Length', String(decrypted.byteLength));
  } else {
    body = isFinalDownload ? await obj.arrayBuffer() : obj.body;
    headers.set('Content-Length', String(obj.size));
  }

  await logAccess(
    env.DB,
    sharedFile.id,
    getClientIp(request),
    request.headers.get('User-Agent') ?? '',
    'success'
  );

  // If this was the final allowed download, immediately purge R2 object and D1 records
  if (isFinalDownload) {
    ctx.waitUntil(deleteFileAndStorage(env.DB, env.BUCKET, sharedFile));
  }

  return new Response(body, { status: 200, headers });
}

async function sweepExpiredResources(env: Env): Promise<void> {
  // 1. Sweep expired / exhausted records from D1 and delete their R2 objects
  const expiredFiles = await getExpiredFiles(env.DB);
  let deletedFromDb = 0;
  for (const file of expiredFiles) {
    try {
      await deleteFileAndStorage(env.DB, env.BUCKET, file);
      deletedFromDb += 1;
    } catch (err) {
      console.error(JSON.stringify({ event: 'sweep_db_error', fileId: file.id, error: String(err) }));
    }
  }

  // 2. Safety net: sweep orphaned R2 objects older than 7 days
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  let cursor: string | undefined;
  let deletedOrphans = 0;

  do {
    const listed = await env.BUCKET.list({ limit: 500, cursor });
    cursor = listed.truncated ? listed.cursor : undefined;
    for (const object of listed.objects) {
      if (now - object.uploaded.getTime() > sevenDaysMs) {
        try {
          await env.BUCKET.delete(object.key);
          deletedOrphans += 1;
        } catch (err) {
          console.error(JSON.stringify({ event: 'sweep_r2_error', key: object.key, error: String(err) }));
        }
      }
    }
  } while (cursor);

  console.log(
    JSON.stringify({
      event: 'scheduled_sweep_complete',
      deletedFromDb,
      deletedOrphans,
    })
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;

      if (pathname === '/upload' || pathname === '/upload/') {
        return withSecurityHeaders(await handleUpload(request, env), request);
      }

      let match = pathname.match(/^\/success\/([^/]+)\/([^/]+)\/?$/);
      if (match) {
        return withSecurityHeaders(await handleSuccess(request, env, match[1], match[2]), request, true);
      }

      match = pathname.match(/^\/status-api\/([^/]+)\/([^/]+)\/?$/);
      if (match) {
        return withSecurityHeaders(await handleStatusApi(env, match[1], match[2]), request, true);
      }

      match = pathname.match(/^\/download\/([^/]+)\/([^/]+)\/?$/);
      if (match) {
        return withSecurityHeaders(await handleDownloadPage(request, env, match[1], match[2]), request, true);
      }

      match = pathname.match(/^\/perform-download\/([^/]+)\/([^/]+)\/?$/);
      if (match) {
        return withSecurityHeaders(
          await handlePerformDownload(request, env, ctx, match[1], match[2]),
          request,
          true
        );
      }

      match = pathname.match(/^\/s\/([^/]+)\/?$/);
      if (match) {
        return withSecurityHeaders(await handleShortRedirect(request, env, match[1]), request, true);
      }

      // Static assets & pre-rendered marketing/docs pages
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        return withSecurityHeaders(assetRes, request);
      }

      return withSecurityHeaders(htmlResponse(renderErrorPage(404), 404), request, true);
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'unhandled_fetch_error',
          path: new URL(request.url).pathname,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return withSecurityHeaders(htmlResponse(renderErrorPage(500), 500), request, true);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(sweepExpiredResources(env));
  },
} satisfies ExportedHandler<Env>;
