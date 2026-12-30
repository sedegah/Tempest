(function (global) {
  'use strict';

  var WASM_URL = '/static/wasm/tempest_crypto.wasm?v=1';
  var wasmPromise = null;

  function loadWasm() {
    if (!wasmPromise) {
      wasmPromise = (async function () {
        var res = await fetch(WASM_URL);
        if (!res.ok) throw new Error('Failed to load encryption module (' + res.status + ')');
        if (WebAssembly.instantiateStreaming) {
          try {
            var streamed = await WebAssembly.instantiateStreaming(res.clone(), {});
            return streamed.instance.exports;
          } catch (_) {
            // Fallback if MIME type is not application/wasm
          }
        }
        var bytes = await res.arrayBuffer();
        var inst = await WebAssembly.instantiate(bytes, {});
        return inst.instance.exports;
      })();
    }
    return wasmPromise;
  }

  function toBase64Url(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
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

  async function encryptBytes(plainBytes) {
    var wasm = await loadWasm();
    var key = new Uint8Array(32);
    var nonce = new Uint8Array(12);
    crypto.getRandomValues(key);
    crypto.getRandomValues(nonce);

    var plainLen = plainBytes.byteLength;
    var outLen = 12 + plainLen + 16;

    var keyPtr = wasm.alloc(32);
    var noncePtr = wasm.alloc(12);
    var plainPtr = plainLen > 0 ? wasm.alloc(plainLen) : 0;
    var outPtr = wasm.alloc(outLen);

    if (!keyPtr || !noncePtr || !outPtr || (plainLen > 0 && !plainPtr)) {
      if (keyPtr) wasm.zero_and_dealloc(keyPtr, 32);
      if (noncePtr) wasm.zero_and_dealloc(noncePtr, 12);
      if (plainPtr) wasm.zero_and_dealloc(plainPtr, plainLen);
      if (outPtr) wasm.dealloc(outPtr, outLen);
      throw new Error('Could not allocate WebAssembly memory for encryption.');
    }

    try {
      var mem = new Uint8Array(wasm.memory.buffer);
      mem.set(key, keyPtr);
      mem.set(nonce, noncePtr);
      if (plainLen > 0) mem.set(plainBytes, plainPtr);

      var written = wasm.encrypt_aes256_gcm(keyPtr, noncePtr, plainPtr, plainLen, outPtr);
      if (written < 0) {
        throw new Error('AES-256-GCM encryption failed in WebAssembly.');
      }

      var memAfter = new Uint8Array(wasm.memory.buffer);
      var ciphertext = memAfter.slice(outPtr, outPtr + written);
      var keyString = toBase64Url(key);
      key.fill(0);
      nonce.fill(0);
      return { ciphertext: ciphertext, key: keyString };
    } finally {
      wasm.zero_and_dealloc(keyPtr, 32);
      wasm.zero_and_dealloc(noncePtr, 12);
      if (plainPtr) wasm.zero_and_dealloc(plainPtr, plainLen);
      wasm.dealloc(outPtr, outLen);
    }
  }

  async function decryptBytes(cipherBytes, keyString) {
    var key;
    try {
      key = fromBase64Url(keyString);
    } catch (_) {
      throw new Error('Invalid decryption key in link.');
    }
    if (key.byteLength !== 32) {
      throw new Error('Invalid decryption key length.');
    }

    var cipherLen = cipherBytes.byteLength;
    if (cipherLen < 28) {
      throw new Error('Encrypted file is truncated or corrupted.');
    }

    var wasm = await loadWasm();
    var outLen = cipherLen - 28;

    var keyPtr = wasm.alloc(32);
    var cipherPtr = wasm.alloc(cipherLen);
    var outPtr = outLen > 0 ? wasm.alloc(outLen) : 0;

    if (!keyPtr || !cipherPtr || (outLen > 0 && !outPtr)) {
      if (keyPtr) wasm.zero_and_dealloc(keyPtr, 32);
      if (cipherPtr) wasm.dealloc(cipherPtr, cipherLen);
      if (outPtr) wasm.zero_and_dealloc(outPtr, outLen);
      throw new Error('Could not allocate WebAssembly memory for decryption.');
    }

    try {
      var mem = new Uint8Array(wasm.memory.buffer);
      mem.set(key, keyPtr);
      mem.set(cipherBytes, cipherPtr);

      var written = wasm.decrypt_aes256_gcm(keyPtr, cipherPtr, cipherLen, outPtr);
      if (written < 0) {
        throw new Error('Decryption failed. The key in this link is invalid or the file was tampered with.');
      }

      var memAfter = new Uint8Array(wasm.memory.buffer);
      var plaintext = written > 0 ? memAfter.slice(outPtr, outPtr + written) : new Uint8Array(0);
      key.fill(0);
      return plaintext;
    } finally {
      wasm.zero_and_dealloc(keyPtr, 32);
      wasm.dealloc(cipherPtr, cipherLen);
      if (outPtr) wasm.zero_and_dealloc(outPtr, outLen);
    }
  }

  // Pure-JS ZIP_STORED archiver so multi-file uploads are zipped locally before Rust WASM encryption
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
    loadWasm: loadWasm,
    encryptBytes: encryptBytes,
    decryptBytes: decryptBytes,
    createStoredZip: createStoredZip,
    extractKeyFromHash: extractKeyFromHash,
    stashKey: stashKey,
    loadKey: loadKey,
  };
})(window);
