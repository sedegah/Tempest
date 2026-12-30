use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::slice;
use zeroize::Zeroize;

const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(len, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        unsafe { std_dealloc(ptr, layout) };
    }
}

/// Securely zeros memory before freeing (used for keys, nonces, and plaintext buffers).
#[no_mangle]
pub extern "C" fn zero_and_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    unsafe {
        let buf = slice::from_raw_parts_mut(ptr, len);
        buf.zeroize();
    }
    dealloc(ptr, len);
}

pub fn encrypt_core(key: &[u8; KEY_LEN], nonce: &[u8; NONCE_LEN], plaintext: &[u8]) -> Result<Vec<u8>, ()> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| ())?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(nonce), plaintext)
        .map_err(|_| ())?;

    let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    out.extend_from_slice(nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn decrypt_core(key: &[u8; KEY_LEN], payload: &[u8]) -> Result<Vec<u8>, ()> {
    if payload.len() < NONCE_LEN + TAG_LEN {
        return Err(());
    }
    let (nonce_bytes, ciphertext) = payload.split_at(NONCE_LEN);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| ())?;
    cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
        .map_err(|_| ())
}

/// Encrypts `plain_len` bytes using AES-256-GCM.
/// Caller must allocate `out_ptr` with at least `12 + plain_len + 16` bytes.
/// Output format: `[12-byte nonce][ciphertext + 16-byte GCM tag]`.
/// Returns output byte length on success, or `-1` on failure.
#[no_mangle]
pub extern "C" fn encrypt_aes256_gcm(
    key_ptr: *const u8,
    nonce_ptr: *const u8,
    plain_ptr: *const u8,
    plain_len: usize,
    out_ptr: *mut u8,
) -> i32 {
    if key_ptr.is_null() || nonce_ptr.is_null() || out_ptr.is_null() {
        return -1;
    }
    if plain_len > 0 && plain_ptr.is_null() {
        return -1;
    }

    let mut key = [0u8; KEY_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    unsafe {
        key.copy_from_slice(slice::from_raw_parts(key_ptr, KEY_LEN));
        nonce.copy_from_slice(slice::from_raw_parts(nonce_ptr, NONCE_LEN));
    }

    let plaintext = if plain_len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(plain_ptr, plain_len) }
    };

    let result = encrypt_core(&key, &nonce, plaintext);
    key.zeroize();
    nonce.zeroize();

    match result {
        Ok(encrypted) => {
            let out_len = encrypted.len();
            unsafe {
                std::ptr::copy_nonoverlapping(encrypted.as_ptr(), out_ptr, out_len);
            }
            out_len as i32
        }
        Err(_) => -1,
    }
}

/// Decrypts & authenticates `cipher_len` bytes (`[12-byte nonce][ciphertext + 16-byte tag]`).
/// Caller must allocate `out_ptr` with at least `cipher_len - 28` bytes.
/// Returns plaintext byte length on success, or `-1` if authentication fails or key is invalid.
#[no_mangle]
pub extern "C" fn decrypt_aes256_gcm(
    key_ptr: *const u8,
    cipher_ptr: *const u8,
    cipher_len: usize,
    out_ptr: *mut u8,
) -> i32 {
    if key_ptr.is_null() || cipher_ptr.is_null() || cipher_len < NONCE_LEN + TAG_LEN {
        return -1;
    }
    let expected_plain_len = cipher_len - NONCE_LEN - TAG_LEN;
    if expected_plain_len > 0 && out_ptr.is_null() {
        return -1;
    }

    let mut key = [0u8; KEY_LEN];
    unsafe {
        key.copy_from_slice(slice::from_raw_parts(key_ptr, KEY_LEN));
    }
    let payload = unsafe { slice::from_raw_parts(cipher_ptr, cipher_len) };

    let result = decrypt_core(&key, payload);
    key.zeroize();

    match result {
        Ok(mut plaintext) => {
            let out_len = plaintext.len();
            if out_len > 0 {
                unsafe {
                    std::ptr::copy_nonoverlapping(plaintext.as_ptr(), out_ptr, out_len);
                }
            }
            plaintext.zeroize();
            out_len as i32
        }
        Err(_) => -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_encrypt_decrypt() {
        let key = [0x42u8; KEY_LEN];
        let nonce = [0x11u8; NONCE_LEN];
        let msg = b"Zero-knowledge file sharing in Rust + WebAssembly!";

        let encrypted = encrypt_core(&key, &nonce, msg).expect("encrypt should succeed");
        assert_eq!(encrypted.len(), NONCE_LEN + msg.len() + TAG_LEN);
        assert_ne!(&encrypted[NONCE_LEN..], msg);

        let decrypted = decrypt_core(&key, &encrypted).expect("decrypt should succeed");
        assert_eq!(decrypted, msg);
    }

    #[test]
    fn rejects_wrong_key() {
        let key = [0x42u8; KEY_LEN];
        let wrong_key = [0x99u8; KEY_LEN];
        let nonce = [0x22u8; NONCE_LEN];

        let encrypted = encrypt_core(&key, &nonce, b"secret").unwrap();
        assert!(decrypt_core(&wrong_key, &encrypted).is_err());
    }

    #[test]
    fn rejects_tampered_ciphertext() {
        let key = [0x42u8; KEY_LEN];
        let nonce = [0x33u8; NONCE_LEN];

        let mut encrypted = encrypt_core(&key, &nonce, b"tamper check").unwrap();
        let last = encrypted.len() - 1;
        encrypted[last] ^= 0x01;
        assert!(decrypt_core(&key, &encrypted).is_err());
    }

    #[test]
    fn handles_empty_payload() {
        let key = [0x77u8; KEY_LEN];
        let nonce = [0x55u8; NONCE_LEN];

        let encrypted = encrypt_core(&key, &nonce, b"").unwrap();
        assert_eq!(encrypted.len(), NONCE_LEN + TAG_LEN);
        let decrypted = decrypt_core(&key, &encrypted).unwrap();
        assert!(decrypted.is_empty());
    }
}
