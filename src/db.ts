export interface SharedFileRow {
  id: string;
  token: string;
  file_name: string;
  original_name: string;
  uploaded_at: string;
  expires_at: string;
  max_downloads: number;
  download_count: number;
  encryption_key: string | null;
  password: string | null;
}

export interface ShortLinkRow {
  id: string;
  code: string;
  shared_file_id: string;
  created_at: string;
  expires_at: string | null;
  max_downloads: number;
  download_count: number;
  is_active: number;
}

export function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
}

export function formatDisplayUtcDate(iso: string): string {
  const d = new Date(iso);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${months[d.getUTCMonth()]} ${pad(d.getUTCDate())}, ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function getFileExpirationReason(file: SharedFileRow, now = new Date()): string | null {
  const expiresAt = new Date(file.expires_at);
  if (now.getTime() >= expiresAt.getTime()) {
    return `File expired by time limit (Expired at: ${formatUtcTimestamp(expiresAt)}, Current: ${formatUtcTimestamp(now)})`;
  }
  if (file.download_count >= file.max_downloads) {
    return `Download limit reached (${file.download_count}/${file.max_downloads} downloads used)`;
  }
  return null;
}

export function getShortLinkExpirationReason(link: ShortLinkRow, now = new Date()): string | null {
  if (link.expires_at) {
    const expiresAt = new Date(link.expires_at);
    if (now.getTime() >= expiresAt.getTime()) {
      return `Link expired by time limit (Expired at: ${formatUtcTimestamp(expiresAt)}, Current: ${formatUtcTimestamp(now)})`;
    }
  }
  if (link.download_count >= link.max_downloads) {
    return `Download limit reached (${link.download_count}/${link.max_downloads} downloads used)`;
  }
  if (!link.is_active) {
    return 'This link has been manually deactivated.';
  }
  return null;
}

export async function createSharedFile(db: D1Database, file: SharedFileRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO shared_files
       (id, token, file_name, original_name, uploaded_at, expires_at, max_downloads, download_count, encryption_key, password)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      file.id,
      file.token,
      file.file_name,
      file.original_name,
      file.uploaded_at,
      file.expires_at,
      file.max_downloads,
      file.download_count,
      file.encryption_key,
      file.password
    )
    .run();
}

export async function getFileByUuid(db: D1Database, uuidOrToken: string): Promise<SharedFileRow | null> {
  const row = await db
    .prepare('SELECT * FROM shared_files WHERE id = ? OR token = ? LIMIT 1')
    .bind(uuidOrToken, uuidOrToken)
    .first<SharedFileRow>();
  if (!row) return null;
  return {
    ...row,
    max_downloads: Number(row.max_downloads),
    download_count: Number(row.download_count),
  };
}

/**
 * Atomically claims one download slot if the file is active, not expired, and below max_downloads.
 * Prevents race conditions where concurrent requests could exceed max_downloads.
 */
export async function claimFileDownloadSlot(
  db: D1Database,
  fileId: string,
  nowIso = new Date().toISOString()
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE shared_files
       SET download_count = download_count + 1
       WHERE id = ? AND download_count >= 0 AND download_count < max_downloads AND expires_at > ?`
    )
    .bind(fileId, nowIso)
    .run();
  return (res.meta?.changes ?? 0) === 1;
}

/**
 * Counts server-side failed password attempts for a (file, IP) pair within a rolling window.
 * Prevents brute-forcing without allowing anyone with the link to destroy the sender's file.
 */
export async function getRecentFailedAuthAttempts(
  db: D1Database,
  fileId: string,
  ipAddress: string,
  windowMs = 15 * 60 * 1000
): Promise<{ count: number; retryAfterSeconds: number }> {
  const cutoffIso = new Date(Date.now() - windowMs).toISOString();
  const res = await db
    .prepare(
      `SELECT accessed_at FROM access_logs
       WHERE shared_file_id = ? AND ip_address = ? AND status = 'auth_failed' AND accessed_at > ?
       ORDER BY accessed_at ASC`
    )
    .bind(fileId, ipAddress, cutoffIso)
    .all<{ accessed_at: string }>();

  const rows = res.results ?? [];
  if (rows.length === 0) {
    return { count: 0, retryAfterSeconds: 0 };
  }

  const oldestMs = new Date(rows[0].accessed_at).getTime();
  const retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + windowMs - Date.now()) / 1000));
  return { count: rows.length, retryAfterSeconds };
}

export async function deleteFileAndStorage(
  db: D1Database,
  bucket: R2Bucket,
  file: Pick<SharedFileRow, 'id' | 'file_name'>
): Promise<void> {
  try {
    await bucket.delete(file.file_name);
  } catch (err) {
    console.error(JSON.stringify({ event: 'r2_delete_error', key: file.file_name, error: String(err) }));
  }
  await db.batch([
    db.prepare('DELETE FROM short_links WHERE shared_file_id = ?').bind(file.id),
    db.prepare('DELETE FROM access_logs WHERE shared_file_id = ?').bind(file.id),
    db.prepare('DELETE FROM shared_files WHERE id = ?').bind(file.id),
  ]);
}

export async function createShortLink(db: D1Database, link: ShortLinkRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO short_links
       (id, code, shared_file_id, created_at, expires_at, max_downloads, download_count, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      link.id,
      link.code,
      link.shared_file_id,
      link.created_at,
      link.expires_at,
      link.max_downloads,
      link.download_count,
      link.is_active
    )
    .run();
}

export async function getLatestShortCodeForFile(db: D1Database, sharedFileId: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT code FROM short_links WHERE shared_file_id = ? ORDER BY created_at DESC LIMIT 1')
    .bind(sharedFileId)
    .first<{ code: string }>();
  return row ? row.code : null;
}

export async function getShortLinkByCode(db: D1Database, code: string): Promise<ShortLinkRow | null> {
  const row = await db
    .prepare('SELECT * FROM short_links WHERE code = ? LIMIT 1')
    .bind(code)
    .first<ShortLinkRow>();
  if (!row) return null;
  return {
    ...row,
    max_downloads: Number(row.max_downloads),
    download_count: Number(row.download_count),
    is_active: Number(row.is_active),
  };
}

/**
 * Atomically claims one short-link usage slot if active, not expired, and below max_downloads.
 */
export async function claimShortLinkSlot(
  db: D1Database,
  linkId: string,
  nowIso = new Date().toISOString()
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE short_links
       SET download_count = download_count + 1
       WHERE id = ? AND is_active = 1 AND download_count < max_downloads AND (expires_at IS NULL OR expires_at > ?)`
    )
    .bind(linkId, nowIso)
    .run();
  return (res.meta?.changes ?? 0) === 1;
}

export async function logAccess(
  db: D1Database,
  sharedFileId: string,
  ipAddress: string,
  userAgent: string,
  status: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO access_logs (shared_file_id, accessed_at, ip_address, user_agent, status)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(sharedFileId, new Date().toISOString(), ipAddress, userAgent, status)
    .run();
}

export async function getExpiredFiles(db: D1Database): Promise<SharedFileRow[]> {
  const nowIso = new Date().toISOString();
  const res = await db
    .prepare(
      `SELECT * FROM shared_files
       WHERE expires_at < ? OR (download_count >= 0 AND download_count >= max_downloads)`
    )
    .bind(nowIso)
    .all<SharedFileRow>();
  return res.results ?? [];
}
