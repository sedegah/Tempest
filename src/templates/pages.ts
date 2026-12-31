import { renderBaseLayout } from './baseShell';
import { formatDisplayUtcDate, type SharedFileRow } from '../db';

export function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeJsString(str: string): string {
  return str
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll("'", "\\'")
    .replaceAll('<', '\\u003C')
    .replaceAll('>', '\\u003E')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r');
}

export interface UploadPageOptions {
  error?: string;
  fileError?: string;
  passwordError?: string;
  expiresInHours?: string;
  maxDownloads?: string;
  encrypt?: boolean;
}

export function renderUploadPage(opts: UploadPageOptions = {}): string {
  const expiresInHours = opts.expiresInHours ?? '24';
  const maxDownloads = opts.maxDownloads ?? '1';
  const encryptChecked = opts.encrypt !== false ? 'checked' : '';

  const extraCss = `<style>
  .up {
    display: grid;
    grid-template-columns: 1.4fr .6fr;
    gap: 40px;
    align-items: start;
  }

  .drop {
    display: block;
    position: relative;
    border: 3px dashed var(--paper);
    border-radius: 14px;
    padding: 46px 20px;
    text-align: center;
    cursor: pointer;
    font: 800 28px/1.15 var(--d);
    letter-spacing: -.02em;
    transition: background .15s, border-color .15s;
  }

  .drop:hover,
  .drop:focus-within,
  .drop.drag {
    background: var(--bg2);
    border-color: var(--arc);
  }

  .drop small {
    display: block;
    font: 400 17px var(--b);
    color: var(--mute);
    margin-top: 8px;
    letter-spacing: 0;
    word-break: break-all;
  }

  .drop input {
    position: absolute;
    inset: 0;
    opacity: 0;
    width: 100%;
    height: 100%;
    cursor: pointer;
  }

  .fs {
    margin-top: 34px;
  }

  .fs h3 {
    font: 800 26px/1.1 var(--d);
    margin-bottom: 14px;
    letter-spacing: -.02em;
  }

  .inp.alt {
    background: var(--ink);
    color: var(--paper);
    border-color: var(--paper);
  }

  .inp.alt::placeholder {
    color: #8f8a80;
  }

  .submit-row {
    margin-top: 34px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .fineprint {
    font-size: 15px;
    color: var(--mute);
  }

  .score .eyebrow {
    color: var(--ink-soft);
    margin-bottom: 6px;
  }

  .score .divider {
    margin: 18px 0;
  }

  .rule-summary {
    font-size: 15px;
    color: var(--ink-soft);
  }

  .rule-summary b {
    display: inline;
    font: 700 16px/1.4 var(--b);
    letter-spacing: 0;
    color: var(--ink);
  }

  @media (max-width: 900px) {
    .up {
      grid-template-columns: 1fr;
    }

    .drop {
      padding: 36px 16px;
      font-size: 24px;
    }
  }
</style>`;

  const content = `<div class="wrap pg">
  <h1>Share a file<span class="l2">that vanishes.</span></h1>
  <p class="lead">Set the rules below. No account needed.</p>
</div>

<section>
  <div class="wrap up">
    <form method="post" action="/upload/" enctype="multipart/form-data" id="uploadForm">
      <input type="hidden" name="expires_in_hours" id="expiryHidden" value="${escapeHtml(expiresInHours)}">
      <input type="hidden" name="max_downloads" id="maxDownloadsHidden" value="${escapeHtml(maxDownloads)}">

      ${opts.error ? `<div class="err" role="alert">${escapeHtml(opts.error)}</div>` : ''}

      <label class="drop" id="drop">
        <input type="file" name="file" id="id_file" multiple required aria-label="Select files to upload">
        <span id="fname">Drop your file here</span>
        <small id="fmeta">or click to browse. Any file type up to 100 MB.</small>
      </label>
      ${opts.fileError ? `<div class="err" role="alert">${escapeHtml(opts.fileError)}</div>` : ''}

      <div class="fs">
        <h3>Link expiry</h3>
        <div class="pills" data-g="exp" id="expiryGroup">
          <button type="button" aria-pressed="false" data-hours="0.166">10 minutes</button>
          <button type="button" aria-pressed="false" data-hours="1">1 hour</button>
          <button type="button" aria-pressed="false" data-hours="5">5 hours</button>
          <button type="button" aria-pressed="true" data-hours="24">24 hours</button>
          <button type="button" aria-pressed="false" data-hours="72">3 days</button>
          <button type="button" aria-pressed="false" data-hours="168">7 days</button>
        </div>
      </div>

      <div class="fs">
        <h3>Download limit</h3>
        <div class="pills" data-g="lim" id="downloadGroup">
          <button type="button" aria-pressed="true" data-downloads="1">1 (single use)</button>
          <button type="button" aria-pressed="false" data-downloads="5">5</button>
          <button type="button" aria-pressed="false" data-downloads="10">10</button>
          <button type="button" aria-pressed="false" data-downloads="100">100</button>
        </div>
      </div>

      <div class="fs">
        <h3>Protection</h3>
        <label class="tog">
          <input type="checkbox" name="encrypt" id="id_encrypt" ${encryptChecked}>
          <span class="tog-body">
            <b>Encrypt in browser (AES-256)</b>
            <small>Encrypted locally before upload; key stays in your link</small>
          </span>
        </label>
        <label class="tog">
          <input type="checkbox" id="pwt">
          <span class="tog-body">
            <b>Require a password</b>
            <small>15-minute lockout after 3 wrong attempts</small>
          </span>
        </label>
        <input class="inp alt pw" id="id_password" name="password" type="password" autocomplete="new-password" placeholder="Choose a password" aria-label="Password">
        ${opts.passwordError ? `<div class="err" role="alert">${escapeHtml(opts.passwordError)}</div>` : ''}
      </div>

      <div class="submit-row">
        <div class="err sr-only" id="clientErr" role="alert"></div>
        <button class="btn block" id="gen" type="submit">Generate secure link</button>
        <p class="fineprint">Max 100 MB per upload · executable files are blocked · your file is deleted when the link dies.</p>
      </div>
    </form>

    <aside class="score" aria-label="Protection score">
      <div class="eyebrow">Protection score</div>
      <b><span id="sc">40</span><small>/100</small></b>
      <div class="bar"><i id="sb" style="transform:scaleX(.4)"></i></div>
      <strong id="sl" aria-live="polite">Basic protection</strong>
      <p id="scoreHint">Add encryption or a password to raise it.</p>
      <hr class="divider">
      <p class="rule-summary"><span id="ruleSummary"></span></p>
    </aside>
  </div>
</section>`;

  const extraJs = `<script src="/static/js/e2ee.js?v=1"></script>
<script>
  (function () {
    var form = document.getElementById('uploadForm');
    var fileInput = document.getElementById('id_file');
    var drop = document.getElementById('drop');
    var fname = document.getElementById('fname');
    var fmeta = document.getElementById('fmeta');
    var enc = document.getElementById('id_encrypt');
    var pwt = document.getElementById('pwt');
    var pw = document.getElementById('id_password');
    var submit = document.getElementById('gen');
    var clientErr = document.getElementById('clientErr');
    var expiryHidden = document.getElementById('expiryHidden');
    var downloadsHidden = document.getElementById('maxDownloadsHidden');
    var summary = document.getElementById('ruleSummary');
    var sc = document.getElementById('sc');
    var sb = document.getElementById('sb');
    var sl = document.getElementById('sl');
    var hint = document.getElementById('scoreHint');

    var BLOCKED_EXTS = { '.exe': 1, '.bat': 1, '.sh': 1, '.bin': 1, '.cmd': 1, '.msi': 1 };
    var MAX_SIZE = 100 * 1024 * 1024;

    function showClientError(msg) {
      if (!clientErr) return;
      clientErr.textContent = msg;
      clientErr.classList.remove('sr-only');
    }

    function clearClientError() {
      if (!clientErr) return;
      clientErr.textContent = '';
      clientErr.classList.add('sr-only');
    }

    function fmtBytes(bytes) {
      if (!bytes) return '0 B';
      var k = 1024;
      var sizes = ['B', 'KB', 'MB', 'GB'];
      var i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
      return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    }

    function showFiles() {
      clearClientError();
      var files = fileInput.files;
      if (files && files.length) {
        var total = 0;
        for (var i = 0; i < files.length; i++) total += files[i].size;
        fname.textContent = files.length === 1 ? files[0].name : files.length + ' files selected';
        fmeta.textContent = fmtBytes(total) + ' · click to change';
      } else {
        fname.textContent = 'Drop your file here';
        fmeta.textContent = 'or click to browse. Any file type up to 100 MB.';
      }
    }

    function expiryLabel() {
      var v = parseFloat(expiryHidden.value);
      if (v < 1) return '10 minutes';
      if (v === 1) return '1 hour';
      if (v === 5) return '5 hours';
      if (v === 24) return '24 hours';
      if (v === 72) return '3 days';
      if (v === 168) return '7 days';
      return v + ' hours';
    }

    function downloadLabel() {
      var v = parseInt(downloadsHidden.value, 10);
      return v === 1 ? '1 download' : v + ' downloads';
    }

    function score() {
      var hasPassword = pwt.checked && pw.value.trim().length > 0;
      var s = 40 + (enc.checked ? 30 : 0) + (hasPassword ? 30 : 0);
      sc.textContent = s;
      sb.style.transform = 'scaleX(' + s / 100 + ')';
      if (s >= 100) {
        sl.textContent = 'Maximum protection';
        hint.textContent = 'Zero-knowledge encrypted and password locked.';
      } else if (s >= 70) {
        sl.textContent = 'Strong protection';
        hint.textContent = 'One more lock and this file is sealed.';
      } else {
        sl.textContent = 'Basic protection';
        hint.textContent = 'Add encryption or a password to raise it.';
      }
      pw.classList.toggle('on', pwt.checked);
      pw.required = pwt.checked;
      summary.innerHTML = '<b>' + expiryLabel() + '</b> · <b>' + downloadLabel() + '</b>';
    }

    document.querySelectorAll('#expiryGroup button').forEach(function (b) {
      b.addEventListener('click', function () {
        expiryHidden.value = b.dataset.hours;
        score();
      });
    });

    document.querySelectorAll('#downloadGroup button').forEach(function (b) {
      b.addEventListener('click', function () {
        downloadsHidden.value = b.dataset.downloads;
        score();
      });
    });

    document.querySelectorAll('#expiryGroup button').forEach(function (b) {
      b.setAttribute('aria-pressed', parseFloat(b.dataset.hours) === parseFloat(expiryHidden.value) ? 'true' : 'false');
    });
    document.querySelectorAll('#downloadGroup button').forEach(function (b) {
      b.setAttribute('aria-pressed', parseInt(b.dataset.downloads, 10) === parseInt(downloadsHidden.value, 10) ? 'true' : 'false');
    });

    fileInput.addEventListener('change', showFiles);
    enc.addEventListener('change', score);
    pwt.addEventListener('change', score);
    pw.addEventListener('input', score);

    ['dragenter', 'dragover'].forEach(function (evt) {
      drop.addEventListener(evt, function (e) {
        e.preventDefault();
        drop.classList.add('drag');
      });
    });
    ['dragleave', 'drop'].forEach(function (evt) {
      drop.addEventListener(evt, function (e) {
        e.preventDefault();
        drop.classList.remove('drag');
      });
    });
    drop.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files.length) {
        try {
          fileInput.files = e.dataTransfer.files;
          showFiles();
        } catch (err) {}
      }
    });

    form.addEventListener('submit', async function (e) {
      clearClientError();
      var files = fileInput.files;
      if (!files || !files.length) return;

      if (!enc.checked || !window.TempestCrypto) {
        if (submit) {
          submit.disabled = true;
          submit.textContent = 'Uploading…';
        }
        return;
      }

      e.preventDefault();

      var total = 0;
      for (var i = 0; i < files.length; i++) {
        total += files[i].size;
        var dot = files[i].name.lastIndexOf('.');
        var ext = dot === -1 ? '' : files[i].name.slice(dot).toLowerCase();
        if (BLOCKED_EXTS[ext]) {
          showClientError('Executable files are not allowed (' + files[i].name + ').');
          return;
        }
      }
      if (total > MAX_SIZE) {
        showClientError('Total file size must be under 100MB.');
        return;
      }

      try {
        submit.disabled = true;
        submit.textContent = files.length > 1 ? 'Bundling & encrypting locally…' : 'Encrypting in your browser…';

        var plainBytes;
        var originalName;
        if (files.length > 1) {
          plainBytes = await window.TempestCrypto.createStoredZip(files);
          originalName = 'Archive.zip';
        } else {
          plainBytes = new Uint8Array(await files[0].arrayBuffer());
          originalName = files[0].name;
        }

        var encrypted = await window.TempestCrypto.encryptBytes(plainBytes);
        submit.textContent = 'Uploading encrypted file…';

        var fd = new FormData();
        fd.append('file', new Blob([encrypted.ciphertext], { type: 'application/octet-stream' }), originalName + '.enc');
        fd.append('e2ee', '1');
        fd.append('original_name', originalName);
        fd.append('expires_in_hours', expiryHidden.value);
        fd.append('max_downloads', downloadsHidden.value);
        if (pwt.checked && pw.value.trim()) {
          fd.append('password', pw.value.trim());
        }

        var res = await fetch('/upload/', {
          method: 'POST',
          body: fd,
          headers: { 'X-Tempest-Client': 'e2ee' },
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok || !data.successUrl) {
          throw new Error(data.error || ('Upload failed (' + res.status + ')'));
        }

        window.location.href = data.successUrl + '#k=' + encodeURIComponent(encrypted.key);
      } catch (err) {
        showClientError(err && err.message ? err.message : 'Encryption or upload failed.');
        submit.disabled = false;
        submit.textContent = 'Generate secure link';
      }
    });

    showFiles();
    score();
  })();
</script>`;

  return renderBaseLayout({
    title: 'Upload a File | Tempest Share',
    description:
      'Share a file that vanishes with Tempest Share. Choose an expiry, a download limit, browser encryption and a password. No account needed.',
    seoMeta: `<link rel="canonical" href="https://tempest.obliquesuite.com/upload/">
  <meta name="robots" content="index, follow">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Tempest Share">
  <meta property="og:title" content="Upload a File | Tempest Share">
  <meta property="og:description" content="Share a file that vanishes with Tempest Share. Zero-knowledge browser encryption, expiry timers and download limits. No account needed.">
  <meta property="og:url" content="https://tempest.obliquesuite.com/upload/">
  <meta property="og:image" content="https://tempest.obliquesuite.com/static/favicons/android-chrome-512x512.png">
  <meta name="twitter:card" content="summary">`,
    extraCss,
    content,
    extraJs,
  });
}

export function renderSuccessPage(link: string, file: SharedFileRow): string {
  const displayName = escapeHtml(file.original_name || 'Uploaded file');
  const dlCount = file.download_count < 0 ? 0 : file.download_count;
  const expiresFormatted = formatDisplayUtcDate(file.expires_at);

  const extraCss = `<style>
  .compact-hero {
    padding: clamp(10px, 1.8vh, 22px) 0 clamp(12px, 2vh, 20px);
  }

  .compact-hero .eyebrow {
    margin-bottom: clamp(6px, 1vh, 10px);
  }

  .compact-hero h1 {
    font-size: clamp(32px, min(4.6vw, 6vh), 62px);
    line-height: .96;
    margin-bottom: clamp(6px, 1vh, 10px);
  }

  @media (min-width: 720px) {
    .compact-hero h1 .l2 {
      display: inline;
      margin-left: .22em;
    }
  }

  .compact-hero .lead {
    font-size: clamp(14px, min(1.3vw, 2vh), 17px);
    max-width: 60ch;
  }

  .success-section {
    padding: 0 0 clamp(28px, 4.5vh, 52px);
  }

  .success-section .paper {
    padding: clamp(18px, 2.4vh, 26px);
  }

  .success-section .panel-head {
    margin-bottom: clamp(12px, 1.8vh, 18px);
  }

  .success-section .panel-title {
    font-size: clamp(22px, 2.4vw, 32px);
  }

  .success-section .panel-sub {
    font-size: clamp(14px, 1.15vw, 16px);
    margin-top: 4px;
  }

  .countdown-block {
    margin: clamp(14px, 2vh, 22px) 0 clamp(14px, 2vh, 20px);
    border: 2px solid var(--ink);
    border-radius: 12px;
    padding: clamp(12px, 1.6vh, 16px) 18px;
    background: #fbf6ea;
  }

  .clock {
    font: 800 clamp(36px, min(5.2vw, 6.4vh), 60px)/1 var(--d);
    letter-spacing: -.045em;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }

  .success-section .meta-cell {
    padding: clamp(9px, 1.3vh, 13px) 14px;
  }

  .success-section .side {
    gap: clamp(14px, 2vh, 20px);
  }

  .side .paper {
    padding: clamp(16px, 2.2vh, 22px);
  }

  .side .panel-title {
    font-size: clamp(20px, 2vw, 24px);
    margin-bottom: clamp(10px, 1.5vh, 14px);
  }

  .side .divider {
    margin: clamp(12px, 1.8vh, 18px) 0;
  }

  .side .btn.line {
    padding: clamp(9px, 1.3vh, 12px) 16px;
    font-size: clamp(14px, 1.2vw, 16px);
  }

  .note {
    background: var(--arc);
  }

  .note p {
    color: var(--ink);
    font-size: clamp(14px, 1.15vw, 15px);
  }

  @media (max-width: 900px) {
    .side {
      order: 2;
    }
  }
</style>`;

  const content = `<div class="wrap pg compact-hero">
  <p class="eyebrow bolt">Link ready</p>
  <h1>It’s live.<span class="l2">Until it isn’t.</span></h1>
  <p class="lead">Send the link. It dies at the download limit or the deadline, whichever comes first.</p>
</div>

<section class="no-line success-section">
  <div class="wrap split">
    <div class="paper" id="linkCard">
      <div class="panel-head">
        <div class="panel-mark" aria-hidden="true">✓</div>
        <div>
          <div class="panel-title">Secure link generated</div>
          <p class="panel-sub">Your file is secured and ready. Sharing the link is safe right away.</p>
        </div>
      </div>

      <p class="eyebrow" style="margin-bottom:10px">Your link</p>
      <div class="linkrow">
        <input class="inp" id="linkUrl" value="${escapeHtml(link)}" readonly aria-label="Secure link">
        <button class="btn" id="copyBtn" type="button">Copy</button>
      </div>
      <p class="sr-only" id="copyStatus" role="status"></p>

      <div class="countdown-block">
        <p class="eyebrow" style="margin-bottom:6px">Expires in</p>
        <div class="clock" id="timer">--:--:--</div>
        <p style="font-size:15px;margin-top:6px">Auto-deletes ${escapeHtml(expiresFormatted)} UTC</p>
      </div>

      <dl class="meta-grid">
        <div class="meta-cell">
          <dt>File</dt>
          <dd>${displayName}</dd>
        </div>
        <div class="meta-cell">
          <dt>Encryption</dt>
          <dd>${file.encryption_key === 'client-e2ee-v1' ? 'End-to-end (Browser)' : file.encryption_key ? 'AES-256' : 'None'}</dd>
        </div>
        <div class="meta-cell">
          <dt>Downloads</dt>
          <dd>${dlCount} / ${file.max_downloads}</dd>
        </div>
        <div class="meta-cell">
          <dt>Password</dt>
          <dd>${file.password ? 'Protected' : 'Open'}</dd>
        </div>
      </dl>
    </div>

    <aside class="side">
      <div class="paper">
        <div class="panel-title">Send it</div>
        <div class="stack">
          <button class="btn line" id="shareMail" type="button">Email the link</button>
          <button class="btn line" id="shareWA" type="button">WhatsApp</button>
          <button class="btn line" id="shareNative" type="button" hidden>Share…</button>
        </div>
        <hr class="divider">
        <a class="btn block" href="/upload/">New upload</a>
      </div>

      <div class="paper note">
        <div class="panel-title" style="font-size:22px">No account, no trail</div>
        <p>Tempest keeps no dashboard and no history. If you lose this link, it cannot be recovered, and neither can the file.</p>
      </div>
    </aside>
  </div>
</section>`;

  const extraJs = `<script src="/static/js/e2ee.js?v=1"></script>
<script>
  (function () {
    var baseLink = "${escapeJsString(link)}";
    var e2eeKey = window.TempestCrypto ? window.TempestCrypto.extractKeyFromHash() : '';
    var link = e2eeKey ? (baseLink + '#k=' + encodeURIComponent(e2eeKey)) : baseLink;
    var linkInput = document.getElementById('linkUrl');
    if (linkInput) linkInput.value = link;
    var timer = document.getElementById('timer');
    var copyBtn = document.getElementById('copyBtn');
    var status = document.getElementById('copyStatus');
    var card = document.getElementById('linkCard');

    function burst(el) {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      var old = el.querySelector('.cf');
      if (old) old.remove();
      var wrap = document.createElement('div');
      wrap.className = 'cf';
      wrap.setAttribute('aria-hidden', 'true');
      var cols = ['#ffb000', '#f4efe6', '#8b5cf6', '#a78bfa', '#ffb000', '#f4efe6'];
      function R(a, b) { return a + Math.random() * (b - a); }
      for (var i = 0; i < 56; i++) {
        var p = document.createElement('i');
        var long = Math.random() < .3;
        var w = long ? R(5, 7) : R(8, 14);
        var h = long ? R(14, 20) : w;
        var s = p.style;
        s.width = w + 'px';
        s.height = h + 'px';
        s.background = cols[i % cols.length];
        s.setProperty('--dx', R(-360, 360) + 'px');
        s.setProperty('--up', -R(140, 300) + 'px');
        s.setProperty('--dn', R(40, 260) + 'px');
        s.setProperty('--rot', R(360, 1080) * (Math.random() < .5 ? -1 : 1) + 'deg');
        s.setProperty('--t', R(1.4, 2.4) + 's');
        s.setProperty('--l', R(0, .12) + 's');
        wrap.appendChild(p);
      }
      el.appendChild(wrap);
      setTimeout(function () { wrap.remove(); }, 3200);
    }

    function copied() {
      copyBtn.textContent = 'Copied';
      status.textContent = 'Link copied to clipboard.';
      burst(card);
      setTimeout(function () { copyBtn.textContent = 'Copy'; }, 2000);
    }

    function fallbackCopy() {
      var input = document.getElementById('linkUrl');
      input.removeAttribute('readonly');
      input.select();
      input.setSelectionRange(0, 99999);
      try { document.execCommand('copy'); copied(); }
      catch (e) { status.textContent = 'Copy failed. Select the link and copy it manually.'; }
      input.setAttribute('readonly', 'readonly');
    }

    copyBtn.addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(copied, fallbackCopy);
      } else {
        fallbackCopy();
      }
    });

    document.getElementById('shareMail').addEventListener('click', function () {
      window.location.href = 'mailto:?subject=' + encodeURIComponent('A file for you (expires soon)') +
        '&body=' + encodeURIComponent('Here is the link. It will self-destruct:\\n\\n' + link);
    });

    document.getElementById('shareWA').addEventListener('click', function () {
      window.open('https://wa.me/?text=' + encodeURIComponent(link), '_blank', 'noopener');
    });

    var nativeBtn = document.getElementById('shareNative');
    if (navigator.share) {
      nativeBtn.hidden = false;
      nativeBtn.addEventListener('click', function () {
        navigator.share({ title: 'Tempest link', text: 'This file self-destructs.', url: link }).catch(function () {});
      });
    }

    var expiry = new Date("${escapeJsString(file.expires_at)}");
    function updateTimer() {
      var diff = Math.max(0, Math.floor((expiry - new Date()) / 1000));
      var days = Math.floor(diff / 86400);
      var h = Math.floor((diff % 86400) / 3600);
      var m = Math.floor((diff % 3600) / 60);
      var s = diff % 60;
      var pad = function (n) { return String(n).padStart(2, '0'); };
      timer.textContent = (days > 0 ? days + 'd ' : '') + pad(h) + ':' + pad(m) + ':' + pad(s);
      if (diff > 0) setTimeout(updateTimer, 1000);
      else timer.textContent = 'Gone';
    }
    updateTimer();

    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTimeout(function () { burst(card); }, 350);
    }
  })();
</script>`;

  return renderBaseLayout({
    title: 'Link Generated | Tempest',
    description: 'Your secure, self-destructing Tempest link is ready.',
    extraCss,
    content,
    extraJs,
  });
}

export function renderDownloadPage(token: string, originalUuid: string, file: SharedFileRow): string {
  const displayName = escapeHtml(file.original_name || 'Uploaded file');
  const dlCount = file.download_count < 0 ? 0 : file.download_count;
  const plural = file.max_downloads === 1 ? '' : 's';

  const extraCss = `<style>
  .compact-hero {
    padding: clamp(10px, 1.8vh, 22px) 0 clamp(12px, 2vh, 20px);
  }

  .compact-hero .eyebrow {
    margin-bottom: clamp(6px, 1vh, 10px);
  }

  .compact-hero h1 {
    font-size: clamp(32px, min(4.6vw, 6vh), 62px);
    line-height: .96;
    margin-bottom: clamp(6px, 1vh, 10px);
  }

  @media (min-width: 720px) {
    .compact-hero h1 .l2 {
      display: inline;
      margin-left: .22em;
    }
  }

  .compact-hero .lead {
    font-size: clamp(14px, min(1.3vw, 2vh), 17px);
    max-width: 60ch;
  }

  .dl-section {
    padding: 0 0 clamp(28px, 4.5vh, 52px);
  }

  .dl-section .paper {
    padding: clamp(18px, 2.4vh, 26px);
  }

  .file-name {
    font: 800 clamp(24px, 3vw, 38px)/1.05 var(--d);
    letter-spacing: -.03em;
    word-break: break-all;
    margin: 4px 0 10px;
  }

  .chips span {
    font-size: 13px;
  }

  .chips {
    margin: 0 0 clamp(14px, 2vh, 22px);
  }

  .dl-btn {
    margin-top: clamp(16px, 2.2vh, 24px);
    font-size: clamp(17px, 1.5vw, 20px);
    padding: clamp(14px, 2vh, 18px) 26px;
  }

  .note {
    background: var(--arc);
  }

  .note p {
    color: var(--ink);
    font-size: clamp(14px, 1.15vw, 15px);
  }

  .note p+p {
    margin-top: 8px;
  }
</style>`;

  const content = `<div class="wrap pg compact-hero">
  <p class="eyebrow bolt">Incoming file</p>
  <h1>One file.<span class="l2">Briefly yours.</span></h1>
  <p class="lead">Download it before the timer runs out or the limit is reached.</p>
</div>

<section class="no-line dl-section">
  <div class="wrap split">
    <div class="paper">
      <div class="panel-head">
        <div class="panel-mark" aria-hidden="true">↓</div>
        <div>
          <p class="eyebrow" style="margin-bottom:6px">Ready to download</p>
          <h2 class="file-name">${displayName}</h2>
        </div>
      </div>

      <div class="chips">
        ${file.encryption_key === 'client-e2ee-v1' ? '<span>End-to-end encrypted</span>' : file.encryption_key ? '<span>AES-256 encrypted</span>' : ''}
        <span>${file.max_downloads} download${plural} allowed</span>
        ${file.password ? '<span>Password verified</span>' : ''}
      </div>

      <dl class="meta-grid">
        <div class="meta-cell">
          <dt>Expires</dt>
          <dd>${escapeHtml(formatDisplayUtcDate(file.expires_at))} UTC</dd>
        </div>
        <div class="meta-cell">
          <dt>Downloads used</dt>
          <dd>${dlCount} of ${file.max_downloads}</dd>
        </div>
      </dl>

      <div class="err sr-only" id="dlError" role="alert"></div>
      <a class="btn block dl-btn" id="dlBtn" href="/perform-download/${encodeURIComponent(token)}/${encodeURIComponent(originalUuid)}/">Download now</a>

      <p style="margin-top:16px;font-size:15px">${file.encryption_key === 'client-e2ee-v1' ? 'Decrypted locally in your browser using the key in this link. Our server never sees the file contents.' : 'One click only. The file leaves the server at the limit or the deadline, whichever comes first.'}</p>
    </div>

    <aside class="side">
      <div class="paper note">
        <div class="panel-title" style="font-size:24px;margin-bottom:10px">Why it disappears</div>
        <p>Tempest keeps nothing after delivery. Once this link has served its downloads or its time window, the file is wiped from storage and its metadata is removed.</p>
        <p>There is no backup to recover.</p>
      </div>
      <div class="paper" style="padding:26px">
        <div class="panel-title" style="font-size:24px;margin-bottom:10px">Need to send one back?</div>
        <p style="margin-bottom:18px">Upload a file of your own with the same rules in about ten seconds.</p>
        <a class="btn block" href="/upload/">Upload a file</a>
      </div>
    </aside>
  </div>
</section>`;

  const isClientE2ee = file.encryption_key === 'client-e2ee-v1';
  const extraJs = isClientE2ee
    ? `<script src="/static/js/e2ee.js?v=1"></script>
<script>
  (function () {
    var uuid = "${escapeJsString(originalUuid)}";
    var fileName = "${escapeJsString(file.original_name || 'download')}";
    var dlBtn = document.getElementById('dlBtn');
    var dlErr = document.getElementById('dlError');
    if (!dlBtn) return;

    if (window.TempestCrypto) window.TempestCrypto.loadKey(uuid);

    function showErr(msg) {
      if (!dlErr) return;
      dlErr.textContent = msg;
      dlErr.classList.remove('sr-only');
    }

    var busy = false;
    dlBtn.addEventListener('click', async function (e) {
      e.preventDefault();
      if (busy) return;
      var key = window.TempestCrypto ? window.TempestCrypto.loadKey(uuid) : '';
      if (!key) {
        showErr('Decryption key is missing from this link. Ask the sender for the complete link including the #k= part.');
        return;
      }

      busy = true;
      dlBtn.setAttribute('aria-disabled', 'true');
      dlBtn.textContent = 'Downloading encrypted file…';
      if (dlErr) dlErr.classList.add('sr-only');

      try {
        var res = await fetch(dlBtn.href, { credentials: 'same-origin' });
        if (!res.ok) {
          throw new Error(res.status === 410 || res.status === 404 ? 'This link has expired or reached its download limit.' : 'Download failed (' + res.status + ').');
        }
        var cipherBytes = new Uint8Array(await res.arrayBuffer());
        dlBtn.textContent = 'Decrypting in your browser…';

        var plainBytes = await window.TempestCrypto.decryptBytes(cipherBytes, key);
        var blob = new Blob([plainBytes], { type: 'application/octet-stream' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 10000);

        dlBtn.textContent = 'Decrypted & saved';
      } catch (err) {
        showErr(err && err.message ? err.message : 'Decryption failed.');
        dlBtn.textContent = 'Download now';
        dlBtn.removeAttribute('aria-disabled');
        busy = false;
      }
    });
  })();
</script>`
    : '';

  return renderBaseLayout({
    title: 'Download | Tempest',
    description: 'A secure, temporary file from Tempest.',
    extraCss,
    content,
    extraJs,
  });
}

export interface DownloadAuthOptions {
  panel: 'auth' | 'locked';
  token: string;
  originalUuid: string;
  sharedFile?: SharedFileRow;
  error?: string;
  attempts?: number;
  retryAfterMinutes?: number;
}

export function renderDownloadAuthPage(opts: DownloadAuthOptions): string {
  const attempts = opts.attempts ?? 0;

  const extraCss = `<style>
  .compact-hero { padding: clamp(10px, 1.8vh, 22px) 0 clamp(12px, 2vh, 20px); }
  .compact-hero .eyebrow { margin-bottom: clamp(6px, 1vh, 10px); }
  .compact-hero h1 { font-size: clamp(32px, min(4.6vw, 6vh), 62px); line-height: .96; margin-bottom: clamp(6px, 1vh, 10px); }
  @media (min-width: 720px) { .compact-hero h1 .l2 { display: inline; margin-left: .22em; } }
  .compact-hero .lead { font-size: clamp(14px, min(1.3vw, 2vh), 17px); max-width: 60ch; }
  .auth-section { padding: 0 0 clamp(28px, 4.5vh, 52px); }
  .auth-section .paper { padding: clamp(18px, 2.4vh, 26px); }
  .auth-grid { grid-template-columns: 1.35fr .75fr; }
  .auth-card .panel-head { margin-bottom: 20px; }
  .file-strip { border: 2px solid var(--ink); border-radius: 10px; padding: 14px 16px; background: #fbf6ea; margin-bottom: 12px; }
  .file-strip .name { font: 800 20px/1.2 var(--d); letter-spacing: -.02em; word-break: break-all; }
  .file-strip .sub { font-size: 14px; color: var(--ink-soft); margin-top: 4px; }
  .panel { display: none; }
  .panel.active { display: block; animation: fadeUp .35s cubic-bezier(.2, .8, .2, 1) both; }
  @keyframes fadeUp { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: translateY(0); } }
  .input-wrap { position: relative; }
  .input-wrap .inp { padding-right: 88px; }
  .eye { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); background: var(--paper); color: var(--ink); border: 2px solid var(--ink); border-radius: 6px; font: 700 13px var(--b); padding: 6px 10px; cursor: pointer; }
  .eye:hover { background: var(--ink); color: var(--paper); }
  .attempts { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; font-size: 15px; color: var(--ink-soft); }
  .dots { display: flex; gap: 6px; }
  .dot { width: 11px; height: 11px; border-radius: 50%; border: 2px solid var(--ink); background: transparent; }
  .dot.used { background: var(--bolt); }
  .dsteps { display: flex; flex-direction: column; gap: 8px; margin-top: 20px; }
  .dstep { display: flex; align-items: center; justify-content: space-between; gap: 12px; border: 2px solid rgba(5, 5, 6, .16); border-radius: 8px; padding: 11px 14px; font-size: 15px; font-weight: 600; color: var(--ink-soft); transition: border-color .2s, background .2s, color .2s; }
  .dstep.active { border-color: var(--ink); color: var(--ink); background: #fbf6ea; }
  .dstep.done { border-color: var(--bolt); color: var(--ink); }
  .dstep .st { font: 700 12px var(--b); letter-spacing: .08em; text-transform: uppercase; color: var(--ink-soft); text-align: right; }
  .dstep.done .st { color: #8a5c00; }
  .progress { height: 10px; background: #e6dfd0; border-radius: 5px; overflow: hidden; margin-top: 18px; }
  .progress i { display: block; height: 100%; width: 0; background: var(--bolt); transition: width .3s linear; }
  .lockbig { font: 800 clamp(64px, 12vw, 120px)/.85 var(--d); letter-spacing: -.06em; color: var(--bolt); margin-bottom: 10px; }
  .trustline { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 22px; font-size: 14px; color: var(--ink-soft); }
  .note { background: var(--arc); }
  .note p { color: var(--ink); font-size: 16px; }
  @media (max-width: 900px) { .auth-grid { grid-template-columns: 1fr; } }
</style>`;

  if (opts.panel === 'locked') {
    const mins = opts.retryAfterMinutes ?? 15;
    const minLabel = mins === 1 ? '1 minute' : `${mins} minutes`;
    const content = `<div class="wrap pg compact-hero">
  <p class="eyebrow bolt">Temporarily locked</p>
  <h1>Slow down.<span class="l2">Try again soon.</span></h1>
</div>
<section class="no-line auth-section">
  <div class="wrap split auth-grid">
    <div class="panel active">
      <div class="paper">
        <div class="lockbig" aria-hidden="true">${mins}m</div>
        <h2 style="font-size:28px;margin-bottom:10px">Too many incorrect attempts</h2>
        <p>Password entry is paused for your connection for ${escapeHtml(minLabel)}. Your file was not deleted. Confirm the password with the sender and try again once the cooldown ends.</p>
        <hr class="divider">
        <a class="btn block" href="/download/${encodeURIComponent(opts.token)}/${encodeURIComponent(opts.originalUuid)}/">Try again</a>
      </div>
    </div>
    <aside class="side">
      <div class="paper note">
        <div class="panel-title" style="font-size:24px;margin-bottom:10px">Why a temporary lockout?</div>
        <p>A 15-minute per-connection cooldown stops brute-force guessing without letting someone who stumbles onto your link destroy your file.</p>
      </div>
    </aside>
  </div>
</section>`;

    return renderBaseLayout({
      title: 'Temporarily Locked | Tempest',
      extraCss,
      content,
    });
  }

  const fileStrip = opts.sharedFile
    ? `<div class="file-strip">
          <div class="name">${escapeHtml(opts.sharedFile.original_name || 'Secure file')}</div>
          <div class="sub">
            ${opts.sharedFile.encryption_key ? 'AES-256 encrypted · ' : ''}Expires ${escapeHtml(formatDisplayUtcDate(opts.sharedFile.expires_at))} UTC
          </div>
        </div>`
    : '';

  const content = `<div class="wrap pg compact-hero">
  <p class="eyebrow bolt">Protected file</p>
  <h1>Password<span class="l2">required.</span></h1>
  <p class="lead">This file is protected. Enter the password shared by the sender to continue.</p>
</div>

<section class="no-line auth-section">
  <div class="wrap split auth-grid">
    <div class="panel active" id="panel-auth">
      <div class="paper auth-card">
        <div class="panel-head">
          <div class="panel-mark" aria-hidden="true">✳</div>
          <div>
            <div class="panel-title">Locked with a password</div>
            <p class="panel-sub">Three wrong tries pause guessing for 15 minutes. Your file stays safe.</p>
          </div>
        </div>

        ${fileStrip}

        <form method="post" action="/download/${encodeURIComponent(opts.token)}/${encodeURIComponent(opts.originalUuid)}/" id="authForm">
          <div class="field" style="margin-top:18px">
            <h3 style="font-size:20px">Access password</h3>
            <div class="input-wrap">
              <input class="inp" type="password" name="password" id="pwdInput" placeholder="Enter password" autocomplete="current-password" ${opts.error ? 'aria-invalid="true" aria-describedby="errorMsg"' : ''}>
              <button type="button" class="eye" id="eyeBtn" aria-label="Show password">Show</button>
            </div>
            <div class="err${opts.error ? '' : ' sr-only'}" id="errorMsg" role="alert">${opts.error ? escapeHtml(opts.error) : ''}</div>
          </div>

          <div class="attempts">
            <span>Attempts remaining</span>
            <div class="dots" aria-hidden="true">
              <span class="dot ${attempts >= 1 ? 'used' : ''}"></span>
              <span class="dot ${attempts >= 2 ? 'used' : ''}"></span>
              <span class="dot ${attempts >= 3 ? 'used' : ''}"></span>
            </div>
          </div>

          <button type="submit" class="btn block" style="margin-top:22px">Unlock and download</button>
        </form>

        <div class="trustline">
          <span>Encrypted in storage</span>
          <span>·</span>
          <span>Deleted after the limit</span>
          <span>·</span>
          <span>No account needed</span>
        </div>
      </div>
    </div>

    <div class="panel" id="panel-decrypt" aria-live="polite">
      <div class="paper">
        <div class="panel-head">
          <div class="panel-mark ink-mark" aria-hidden="true">→</div>
          <div>
            <div class="panel-title">Checking the lock</div>
            <p class="panel-sub">Verifying the token, limits and password, then decrypting the file.</p>
          </div>
        </div>

        <div class="dsteps">
          <div class="dstep" id="ds-token"><span>Validating token</span><span class="st">wait</span></div>
          <div class="dstep" id="ds-exp"><span>Checking limits</span><span class="st">wait</span></div>
          <div class="dstep" id="ds-aes"><span>Decrypting payload</span><span class="st">wait</span></div>
          <div class="dstep" id="ds-log"><span>Logging access</span><span class="st">wait</span></div>
        </div>

        <div class="progress"><i id="progressBar"></i></div>
      </div>
    </div>

    <aside class="side">
      <div class="paper note">
        <div class="panel-title" style="font-size:24px;margin-bottom:10px">What happens if I guess wrong</div>
        <p>Each failed attempt is logged. After three wrong tries from your connection, password entry pauses for 15 minutes. Your file is never destroyed by a typo.</p>
      </div>
      <div class="paper" style="padding:26px">
        <div class="panel-title" style="font-size:24px;margin-bottom:10px">No password?</div>
        <p style="margin-bottom:18px">Ask the sender for it. Tempest cannot recover or reset a file password.</p>
        <a class="btn block" href="/upload/">Send your own file</a>
      </div>
    </aside>
  </div>
</section>`;

  const extraJs = `<script src="/static/js/e2ee.js?v=1"></script>
<script>
  (function () {
    if (window.TempestCrypto) window.TempestCrypto.loadKey("${escapeJsString(opts.originalUuid)}");
    var eyeBtn = document.getElementById('eyeBtn');
    if (eyeBtn) {
      var visible = false;
      eyeBtn.addEventListener('click', function () {
        visible = !visible;
        document.getElementById('pwdInput').type = visible ? 'text' : 'password';
        eyeBtn.textContent = visible ? 'Hide' : 'Show';
        eyeBtn.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
      });
    }

    var form = document.getElementById('authForm');
    if (!form) return;

    var submitting = false;
    function show(id) {
      document.querySelectorAll('.panel').forEach(function (p) { p.classList.remove('active'); });
      document.getElementById(id).classList.add('active');
    }

    function fail(message) {
      var err = document.getElementById('errorMsg');
      err.textContent = message;
      err.classList.remove('sr-only');
      err.scrollIntoView({ block: 'nearest' });
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (submitting) return;

      var input = document.getElementById('pwdInput');
      if (!input.value) {
        fail('Please enter the password.');
        input.focus();
        return;
      }
      submitting = true;
      show('panel-decrypt');

      var steps = ['token', 'exp', 'aes', 'log'];
      var durations = [420, 360, 560, 340];
      var bar = document.getElementById('progressBar');
      var total = durations.reduce(function (a, b) { return a + b; }, 0);
      var elapsed = 0;

      steps.forEach(function (step, i) {
        var row = document.getElementById('ds-' + step);
        setTimeout(function () {
          row.classList.add('active');
          row.querySelector('.st').textContent = 'checking';
        }, elapsed);
        elapsed += durations[i];
        setTimeout(function () {
          row.classList.remove('active');
          row.classList.add('done');
          row.querySelector('.st').textContent = 'ok';
          bar.style.width = Math.min(100, Math.round((elapsed / total) * 100)) + '%';
        }, elapsed);
      });

      setTimeout(function () {
        bar.style.width = '100%';
        setTimeout(function () { form.submit(); }, 320);
      }, total + 120);
    });
  })();
</script>`;

  return renderBaseLayout({
    title: 'Password Required | Tempest',
    extraCss,
    content,
    extraJs,
  });
}

export function renderProcessingPage(): string {
  const extraCss = `<style>
  .spinner { width: 54px; height: 54px; margin: 0 auto 22px; border: 6px solid rgba(5, 5, 6, .12); border-top-color: var(--bolt); border-radius: 50%; animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .reload-note { font-size: 15px; color: var(--ink-soft); margin-top: 16px; }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; border-top-color: var(--bolt); } }
</style>`;

  const content = `<div class="state" style="padding-top:56px">
  <p class="eyebrow bolt">Working on it</p>
  <h1 style="font-size:clamp(44px,7vw,96px)">Still<span class="l2">securing it.</span></h1>
</div>

<section class="no-line" style="padding:30px 0 90px">
  <div class="state">
    <div class="paper">
      <div class="spinner" aria-hidden="true"></div>
      <h2 style="font-size:30px;margin-bottom:10px">Encrypting and uploading</h2>
      <p>The file is being encrypted and written to storage in the background. This page refreshes itself as soon as it is ready.</p>
      <div class="state-actions" style="margin-top:22px">
        <a class="btn" href="javascript:location.reload();">Refresh now</a>
      </div>
      <p class="reload-note" id="reloadNote">Refreshing in <span id="countdown">8</span> seconds…</p>
    </div>
  </div>
</section>`;

  const extraJs = `<script>
  (function () {
    var remaining = 8;
    var target = document.getElementById('countdown');
    var note = document.getElementById('reloadNote');
    var timer = setInterval(function () {
      remaining--;
      if (target) target.textContent = String(Math.max(remaining, 0));
      if (remaining <= 0) {
        clearInterval(timer);
        if (note) note.textContent = 'Reloading…';
        location.reload();
      }
    }, 1000);
  })();
</script>`;

  return renderBaseLayout({
    title: 'Processing | Tempest',
    extraCss,
    content,
    extraJs,
  });
}

export function renderLinkExpiredPage(reason?: string): string {
  const extraCss = `<style>
  .numeral { line-height: .78; margin-bottom: 10px; }
  .reason { text-align: left; border: 2px solid var(--ink); border-radius: 10px; background: #fbf6ea; padding: 14px 16px; font-size: 15px; color: var(--ink-soft); word-break: break-word; margin-top: 16px; }
</style>`;

  const content = `<div class="state" style="padding-top:56px">
  <p class="eyebrow bolt">Gone for good</p>
  <h1 style="font-size:clamp(44px,7vw,96px)">Nothing<span class="l2">to see here.</span></h1>
</div>

<section class="no-line" style="padding:30px 0 90px">
  <div class="state">
    <div class="paper">
      <div class="numeral" aria-hidden="true">410</div>
      <h2 style="font-size:28px;margin-bottom:10px">This link is dead</h2>
      <p>The file was deleted, or the link reached its expiration limit. Tempest destroys files on purpose, so there is nothing left to recover.</p>
      ${reason ? `<p class="reason">${escapeHtml(reason)}</p>` : ''}
      <hr class="divider">
      <div class="state-actions">
        <a class="btn" href="/upload/">Upload a file</a>
        <a class="btn line" href="/">Back to Tempest</a>
      </div>
    </div>
  </div>
</section>`;

  return renderBaseLayout({
    title: 'Link Expired | Tempest',
    description: 'This Tempest link has expired or the file has been deleted.',
    extraCss,
    content,
  });
}

export function renderErrorPage(code: 404 | 429 | 500): string {
  const copy = {
    404: {
      title: '404: Page Not Found | Tempest',
      eyebrow: 'Error 404',
      h1a: 'Lost in',
      h1b: 'orbit.',
      heading: 'That page doesn’t exist',
      body: 'The link might be broken, or the page may have been removed. Files on Tempest are meant to disappear; pages, less so.',
      actions: '<a class="btn" href="/">Back to Tempest</a><a class="btn line" href="/upload/">Upload a file</a>',
    },
    429: {
      title: '429: Too Many Requests | Tempest',
      eyebrow: 'Error 429',
      h1a: 'Slow',
      h1b: 'down.',
      heading: 'Too many requests',
      body: 'You are sending requests faster than the server will accept them. Wait a minute or two, then try again.',
      actions: '<a class="btn" href="/">Back to Tempest</a>',
    },
    500: {
      title: '500: Internal Error | Tempest',
      eyebrow: 'Error 500',
      h1a: 'A brief',
      h1b: 'disruption.',
      heading: 'Something broke on our side',
      body: 'The server hit an unexpected error. Nothing was lost if you had already generated a link. Give it another try in a moment.',
      actions: '<a class="btn" href="/">Back to Tempest</a>',
    },
  }[code];

  const content = `<div class="state" style="padding-top:56px">
  <p class="eyebrow bolt">${copy.eyebrow}</p>
  <h1 style="font-size:clamp(44px,7vw,96px)">${copy.h1a}<span class="l2">${copy.h1b}</span></h1>
</div>

<section class="no-line" style="padding:30px 0 90px">
  <div class="state">
    <div class="paper">
      <div class="numeral" aria-hidden="true">${code}</div>
      <h2 style="font-size:28px;margin-bottom:10px">${copy.heading}</h2>
      <p>${copy.body}</p>
      <hr class="divider">
      <div class="state-actions">${copy.actions}</div>
    </div>
  </div>
</section>`;

  return renderBaseLayout({
    title: copy.title,
    content,
  });
}
