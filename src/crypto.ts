const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Constant-time string comparison over UTF-8 bytes to prevent timing side-channels.
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const aBytes = textEncoder.encode(a);
  const bBytes = textEncoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export function generateFileToken(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes).slice(0, 16);
}

const ALPHANUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Rejection-sampled CSPRNG short code generator (unbiased modulo).
 */
export function generateShortCode(length = 8): string {
  const maxValid = 256 - (256 % ALPHANUM.length); // 248
  let result = '';
  const buf = new Uint8Array(length * 2);
  while (result.length < length) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < length; i++) {
      if (buf[i] < maxValid) {
        result += ALPHANUM[buf[i] % ALPHANUM.length];
      }
    }
  }
  return result;
}

async function getHmacKey(secretKey: string, purpose: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(`${purpose}:${secretKey}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

/**
 * Derives an HMAC-SHA256 obfuscated URL token (128-bit / 32 hex chars).
 */
export async function getObfuscatedToken(fileToken: string, secretKey: string): Promise<string> {
  const key = await getHmacKey(secretKey, 'tempest-url-token-v1');
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(fileToken));
  return toHex(new Uint8Array(sig)).slice(0, 32);
}

/**
 * Derives a 256-bit AES-GCM Key Encryption Key (KEK) from SECRET_KEY via HKDF-SHA256
 * so per-file DEKs stored in D1 are always encrypted at rest (envelope encryption).
 */
async function deriveKek(secretKey: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secretKey),
    'HKDF',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: textEncoder.encode('tempest-kek-salt-v2'),
      info: textEncoder.encode('tempest-file-dek-wrap-v2'),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Envelope-encrypts file bytes using AES-256-GCM:
 * 1. Generates a unique 256-bit Data Encryption Key (DEK) and 96-bit IV per file.
 * 2. Encrypts the file payload with AAD = fileId (prevents ciphertext swapping).
 * 3. Wraps the DEK using the HKDF-derived KEK from SECRET_KEY (also bound to AAD = fileId).
 *
 * Ciphertext format: [12-byte IV][AES-256-GCM ciphertext + 16-byte auth tag].
 * Stored key format: "aesgcm-v2:<base64url(12-byte wrapIv || wrappedDekWithTag)>".
 */
export async function encryptBytes(
  plain: Uint8Array,
  fileId: string,
  secretKey: string
): Promise<{ ciphertext: Uint8Array; keyString: string }> {
  const aad = textEncoder.encode(fileId);
  const rawDek = new Uint8Array(32);
  crypto.getRandomValues(rawDek);
  const dataIv = new Uint8Array(12);
  crypto.getRandomValues(dataIv);

  const dekKey = await crypto.subtle.importKey('raw', rawDek, { name: 'AES-GCM' }, false, ['encrypt']);
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: dataIv, additionalData: aad },
    dekKey,
    plain
  );
  const encrypted = new Uint8Array(encryptedBuf);

  const combinedCiphertext = new Uint8Array(dataIv.length + encrypted.length);
  combinedCiphertext.set(dataIv, 0);
  combinedCiphertext.set(encrypted, dataIv.length);

  // Wrap DEK with KEK derived from SECRET_KEY
  const kek = await deriveKek(secretKey);
  const wrapIv = new Uint8Array(12);
  crypto.getRandomValues(wrapIv);
  const wrappedDekBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: wrapIv, additionalData: aad },
    kek,
    rawDek
  );
  const wrappedDek = new Uint8Array(wrappedDekBuf);

  // Zero out raw DEK buffer after wrapping
  rawDek.fill(0);

  const wrappedPayload = new Uint8Array(wrapIv.length + wrappedDek.length);
  wrappedPayload.set(wrapIv, 0);
  wrappedPayload.set(wrappedDek, wrapIv.length);

  return {
    ciphertext: combinedCiphertext,
    keyString: `aesgcm-v2:${toBase64Url(wrappedPayload)}`,
  };
}

/**
 * Decrypts envelope-encrypted AES-256-GCM payloads (v2 with KEK wrapping + AAD,
 * and backwards-compatible v1).
 */
export async function decryptBytes(
  ciphertext: Uint8Array,
  keyString: string,
  fileId: string,
  secretKey: string
): Promise<Uint8Array> {
  if (ciphertext.byteLength < 28) {
    throw new Error('Corrupted ciphertext');
  }

  if (keyString.startsWith('aesgcm-v2:')) {
    const aad = textEncoder.encode(fileId);
    const wrappedPayload = fromBase64Url(keyString.slice('aesgcm-v2:'.length));
    const wrapIv = wrappedPayload.subarray(0, 12);
    const wrappedDek = wrappedPayload.subarray(12);

    const kek = await deriveKek(secretKey);
    const rawDekBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: wrapIv, additionalData: aad },
      kek,
      wrappedDek
    );
    const rawDek = new Uint8Array(rawDekBuf);

    const dekKey = await crypto.subtle.importKey('raw', rawDek, { name: 'AES-GCM' }, false, ['decrypt']);
    rawDek.fill(0);

    const dataIv = ciphertext.subarray(0, 12);
    const data = ciphertext.subarray(12);
    const decryptedBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: dataIv, additionalData: aad },
      dekKey,
      data
    );
    return new Uint8Array(decryptedBuf);
  }

  if (keyString.startsWith('aesgcm:')) {
    const rawKey = fromBase64Url(keyString.slice('aesgcm:'.length));
    const iv = ciphertext.subarray(0, 12);
    const data = ciphertext.subarray(12);

    const cryptoKey = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['decrypt']);
    const decryptedBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, data);
    return new Uint8Array(decryptedBuf);
  }

  throw new Error('Unsupported encryption key format');
}

// 100,000 iterations is the maximum supported by Cloudflare Workers Web Crypto PBKDF2
const PBKDF2_ITERATIONS = 100000;

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const saltStr = toBase64Url(salt);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: textEncoder.encode(saltStr),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return `pbkdf2:sha256:${PBKDF2_ITERATIONS}$${saltStr}$${toHex(new Uint8Array(derivedBits))}`;
}

export async function verifyPassword(storedHash: string, candidate: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;

  const [method, saltStr, expectedHex] = parts;
  if (!method.startsWith('pbkdf2:sha256')) return false;

  const iterPart = method.split(':')[2];
  const iterations = iterPart ? parseInt(iterPart, 10) : PBKDF2_ITERATIONS;
  if (!Number.isFinite(iterations) || iterations <= 0 || iterations > 100000) return false;

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(candidate),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: textEncoder.encode(saltStr),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    fromHex(expectedHex).length * 8
  );

  const actualHex = toHex(new Uint8Array(derivedBits));
  return timingSafeEqualStr(actualHex, expectedHex);
}

export interface SessionData {
  authOk: Record<string, number>; // fileId -> expiration unix ms
}

export async function signSession(data: SessionData, secretKey: string): Promise<string> {
  const payload = toBase64Url(textEncoder.encode(JSON.stringify(data)));
  const key = await getHmacKey(secretKey, 'tempest-session-v2');
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function parseSession(cookieHeader: string | null, secretKey: string): Promise<SessionData> {
  const empty: SessionData = { authOk: {} };
  if (!cookieHeader) return empty;

  const cookies = cookieHeader.split(';');
  let raw: string | null = null;
  for (const c of cookies) {
    const idx = c.indexOf('=');
    if (idx === -1) continue;
    if (c.slice(0, idx).trim() === 'tempest_session') {
      raw = c.slice(idx + 1).trim();
      break;
    }
  }
  if (!raw) return empty;

  const dotIdx = raw.indexOf('.');
  if (dotIdx === -1) return empty;

  const payload = raw.slice(0, dotIdx);
  const sigStr = raw.slice(dotIdx + 1);

  try {
    const key = await getHmacKey(secretKey, 'tempest-session-v2');
    const sigBytes = fromBase64Url(sigStr);
    const valid = await crypto.subtle.verify('HMAC', key, sigBytes, textEncoder.encode(payload));
    if (!valid) return empty;

    const parsed = JSON.parse(textDecoder.decode(fromBase64Url(payload))) as Partial<SessionData>;
    const now = Date.now();
    const cleanedAuthOk: Record<string, number> = {};
    if (parsed.authOk && typeof parsed.authOk === 'object') {
      for (const [k, exp] of Object.entries(parsed.authOk)) {
        if (typeof exp === 'number' && exp > now) {
          cleanedAuthOk[k] = exp;
        }
      }
    }
    return { authOk: cleanedAuthOk };
  } catch {
    return empty;
  }
}
