(function (global) {
  'use strict';

  function toBase64Url(bytes) {
    var binary = '';
    var chunkSize = 0x8000;
    for (var i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(str) {
    var clean = str.trim();
    var padded = clean.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (clean.length % 4)) % 4);
    var binary = atob(padded);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function ensureWebCrypto() {
    if (!global.crypto || !global.crypto.subtle) {
      throw new Error('Browser encryption requires HTTPS (Web Crypto API unavailable).');
    }
  }

  /**
   * Encrypts bytes locally in the browser using hardware-accelerated AES-256-GCM.
   * Output format: [12-byte random IV][ciphertext + 16-byte GCM authentication tag].
   * Returns { ciphertext: Uint8Array, key: string (base64url 256-bit key) }.
   */
  async function encryptBytes(plainBytes) {
    ensureWebCrypto();
    var rawKey = new Uint8Array(32);
    var iv = new Uint8Array(12);
    global.crypto.getRandomValues(rawKey);
    global.crypto.getRandomValues(iv);

    var cryptoKey = await global.crypto.subtle.importKey(
      'raw',
      rawKey,
      { name: 'AES-GCM' },
      false,
      ['encrypt']
    );
    var encryptedBuf = await global.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      cryptoKey,
      plainBytes
    );
    var encrypted = new Uint8Array(encryptedBuf);
    var combined = new Uint8Array(iv.length + encrypted.length);
    combined.set(iv, 0);
    combined.set(encrypted, iv.length);

    var keyString = toBase64Url(rawKey);
    rawKey.fill(0);
    iv.fill(0);
    return { ciphertext: combined, key: keyString };
  }

  /**
   * Decrypts and authenticates AES-256-GCM bytes locally in the browser.
   */
  async function decryptBytes(cipherBytes, keyString) {
    ensureWebCrypto();
    var rawKey;
    try {
      rawKey = fromBase64Url(keyString);
    } catch (_) {
      throw new Error('Invalid decryption key in link.');
    }
    if (rawKey.byteLength !== 32) {
      throw new Error('Invalid decryption key length.');
    }
    if (cipherBytes.byteLength < 28) {
      throw new Error('Encrypted file is truncated or corrupted.');
    }

    var iv = cipherBytes.subarray(0, 12);
    var data = cipherBytes.subarray(12);

    var cryptoKey = await global.crypto.subtle.importKey(
      'raw',
      rawKey,
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    rawKey.fill(0);

    try {
      var plainBuf = await global.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv },
        cryptoKey,
        data
      );
      return new Uint8Array(plainBuf);
    } catch (_) {
      throw new Error('Decryption failed. The key in this link is invalid or the file was tampered with.');
    }
  }

  // Pure-JS ZIP_STORED archiver so multi-file uploads are bundled locally before encryption
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(data) {
    var crc = 0xffffffff;
    for (var i = 0; i < data.length; i++) {
      crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function createStoredZip(files) {
    var enc = new TextEncoder();
    var localParts = [];
    var centralParts = [];
    var offset = 0;
    var now = new Date();
    var dosTime = ((now.getUTCHours() & 0x1f) << 11) | ((now.getUTCMinutes() & 0x3f) << 5) | ((now.getUTCSeconds() >> 1) & 0x1f);
    var dosDate = (((Math.max(now.getUTCFullYear(), 1980) - 1980) & 0x7f) << 9) | (((now.getUTCMonth() + 1) & 0x0f) << 5) | (now.getUTCDate() & 0x1f);

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var nameBytes = enc.encode(f.name);
      var data = new Uint8Array(await f.arrayBuffer());
      var checksum = crc32(data);
      var size = data.length;

      var lh = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);
      localParts.push(lh, data);

      var ch = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centralParts.push(ch);

      offset += lh.length + data.length;
    }

    var centralSize = 0;
    for (var j = 0; j < centralParts.length; j++) centralSize += centralParts[j].length;

    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var out = new Uint8Array(offset + centralSize + eocd.length);
    var pos = 0;
    for (var a = 0; a < localParts.length; a++) { out.set(localParts[a], pos); pos += localParts[a].length; }
    for (var b = 0; b < centralParts.length; b++) { out.set(centralParts[b], pos); pos += centralParts[b].length; }
    out.set(eocd, pos);
    return out;
  }

  function extractKeyFromHash(hash) {
    var h = (hash !== undefined ? hash : window.location.hash) || '';
    if (h.startsWith('#')) h = h.slice(1);
    var params = new URLSearchParams(h);
    return params.get('k') || '';
  }

  function stashKey(uuid, key) {
    if (!uuid || !key) return;
    try { sessionStorage.setItem('tempest_k_' + uuid, key); } catch (_) {}
  }

  function loadKey(uuid) {
    var fromHash = extractKeyFromHash();
    if (fromHash) {
      stashKey(uuid, fromHash);
      return fromHash;
    }
    try { return sessionStorage.getItem('tempest_k_' + uuid) || ''; } catch (_) { return ''; }
  }

  global.TempestCrypto = {
    encryptBytes: encryptBytes,
    decryptBytes: decryptBytes,
    createStoredZip: createStoredZip,
    extractKeyFromHash: extractKeyFromHash,
    stashKey: stashKey,
    loadKey: loadKey,
  };
})(window);
