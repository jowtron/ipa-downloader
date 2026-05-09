import './style.css';

import {
  AuthInfo,
  Login,
  Logout,
  Search,
  Download,
  ListVersions,
  PickOutputDir,
  DefaultOutputDir,
} from '../wailsjs/go/main/App';
import { EventsOn } from '../wailsjs/runtime/runtime';

const app = document.querySelector('#app');
app.innerHTML = `
  <header class="topbar">
    <h1>ipatool</h1>
    <button id="auth" class="auth-pill auth-unknown" title="Click to sign in">checking…</button>
  </header>

  <section id="signinPanel" class="signin hidden">
    <div id="currentAccountRow" class="signin-row signin-current hidden">
      <span class="signin-current-label">Signed in as <strong id="currentAccountText"></strong></span>
      <button id="signoutBtn" class="ghost">Sign out</button>
    </div>
    <div class="signin-row">
      <input id="signinEmail" type="email" placeholder="Apple ID email" autocomplete="username" />
      <input id="signinPassword" type="password" placeholder="Password" autocomplete="current-password" />
    </div>
    <div class="signin-row signin-2fa hidden">
      <input id="signin2fa" type="text" placeholder="2FA code from a trusted device" inputmode="numeric" autocomplete="one-time-code" />
    </div>
    <div class="signin-row">
      <div id="signinMsg" class="signin-msg"></div>
      <button id="signinSubmit">Sign in</button>
      <button id="signinCancel" class="ghost">Close</button>
    </div>
  </section>

  <section class="search-row">
    <input id="q" type="text" placeholder="Search the App Store…" autocomplete="off" />
    <input id="limit" type="number" min="1" max="50" value="10" title="Result limit" />
    <button id="searchBtn">Search</button>
  </section>

  <section class="manual-row">
    <label>Direct:</label>
    <input id="manualId" type="text" placeholder="Bundle ID or numeric App ID (for delisted apps)" autocomplete="off" />
    <button id="manualBtn">Download</button>
  </section>

  <section class="folder-row">
    <label>Save to:</label>
    <input id="outdir" type="text" readonly />
    <button id="pickDirBtn">Choose…</button>
  </section>

  <section id="results" class="results"></section>

  <footer id="status" class="status"></footer>
`;

const $ = (id) => document.getElementById(id);
const authEl = $('auth');
const qEl = $('q');
const limitEl = $('limit');
const resultsEl = $('results');
const statusEl = $('status');
const outdirEl = $('outdir');

function setStatus(msg, kind = 'info') {
  statusEl.textContent = msg;
  statusEl.className = `status status-${kind}`;
}

async function refreshAuth() {
  try {
    const info = await AuthInfo();
    if (info.authenticated) {
      authEl.textContent = `${info.name || info.email} ✓`;
      authEl.className = 'auth-pill auth-ok';
      authEl.title = info.email;
    } else {
      authEl.textContent = 'not signed in';
      authEl.className = 'auth-pill auth-bad';
      authEl.title = 'Run `ipatool auth login --email you@example.com` in a terminal first';
    }
  } catch (e) {
    authEl.textContent = 'auth error';
    authEl.className = 'auth-pill auth-bad';
    authEl.title = String(e);
  }
}

async function initOutdir() {
  try {
    outdirEl.value = await DefaultOutputDir();
  } catch {}
}

function priceLabel(p) {
  if (!p || p === 0) return 'Free';
  return `$${Number(p).toFixed(2)}`;
}

function renderResults(apps) {
  if (!apps || apps.length === 0) {
    resultsEl.innerHTML = '<div class="empty">No results</div>';
    return;
  }
  resultsEl.innerHTML = apps
    .map(
      (a) => `
    <div class="row" data-bundle="${a.bundleID}" data-name="${escapeHtml(a.name)}" data-latest-version="${escapeHtml(a.version || '')}" style="--progress: 0%">
      <div class="row-main">
        <div class="row-title">${escapeHtml(a.name)}</div>
        <div class="row-sub">
          <span class="bundle">${escapeHtml(a.bundleID)}</span>
          <button class="version-chip" data-bundle="${a.bundleID}" title="Click to choose a different version">v${escapeHtml(a.version || '?')} ▾</button>
          <span class="price">${priceLabel(a.price)}</span>
          <span class="row-progress"></span>
        </div>
      </div>
      <button class="dl-btn" data-bundle="${a.bundleID}">Download</button>
    </div>`
    )
    .join('');

  resultsEl.querySelectorAll('.version-chip').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      openVersionMenu(chip);
    });
  });

  resultsEl.querySelectorAll('.dl-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('.row');
      const versionID = row?.dataset.versionId || '';
      download(btn.dataset.bundle, btn, versionID);
    });
  });
}

// --- Version dropdown ---
const versionCache = new Map(); // bundleID -> Version[]
let openMenu = null;

function closeVersionMenu() {
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
  }
}

document.addEventListener('click', (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeVersionMenu();
});

async function openVersionMenu(chipEl) {
  closeVersionMenu();
  const bundleID = chipEl.dataset.bundle;
  const row = chipEl.closest('.row');

  const menu = document.createElement('div');
  menu.className = 'version-menu';
  menu.innerHTML = '<div class="version-loading">Loading versions…</div>';
  document.body.appendChild(menu);
  openMenu = menu;

  // Position below the chip
  const rect = chipEl.getBoundingClientRect();
  menu.style.left = `${rect.left}px`;
  menu.style.top = `${rect.bottom + 4}px`;

  let versions = versionCache.get(bundleID);
  if (!versions) {
    try {
      versions = await ListVersions(bundleID);
      versionCache.set(bundleID, versions);
    } catch (e) {
      menu.innerHTML = `<div class="version-error">${escapeHtml(String(e))}</div>`;
      return;
    }
  }
  if (openMenu !== menu) return; // user closed it while loading

  if (!versions || versions.length === 0) {
    menu.innerHTML = '<div class="version-loading">No versions found</div>';
    return;
  }

  const latest = row.dataset.latestVersion || '';
  const items = versions
    .map((v, i) => {
      const label = v.displayVersion || `(unknown) ${v.externalID.slice(-6)}`;
      const date = v.releaseDate ? new Date(v.releaseDate).toLocaleDateString() : '';
      const tag = i === 0 ? '<span class="ver-tag">latest</span>' : '';
      return `<button class="version-item" data-id="${v.externalID}" data-display="${escapeHtml(label)}">
        <span class="ver-num">v${escapeHtml(label)}</span>
        <span class="ver-date">${escapeHtml(date)}</span>
        ${tag}
      </button>`;
    })
    .join('');
  menu.innerHTML = `<button class="version-item version-item-latest" data-id="" data-display="${escapeHtml(latest)}">
      <span class="ver-num">Use latest (v${escapeHtml(latest || '?')})</span>
    </button>${items}`;

  menu.querySelectorAll('.version-item').forEach((item) => {
    item.addEventListener('click', () => {
      const id = item.dataset.id;
      const display = item.dataset.display;
      row.dataset.versionId = id;
      chipEl.textContent = `v${display || (latest || '?')} ▾`;
      closeVersionMenu();
    });
  });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

async function doSearch() {
  const term = qEl.value.trim();
  if (!term) return;
  const limit = Math.max(1, parseInt(limitEl.value, 10) || 10);
  setStatus('Searching…');
  resultsEl.innerHTML = '<div class="empty">Searching…</div>';
  try {
    const res = await Search(term, limit);
    renderResults(res.apps || []);
    setStatus(`${res.count || 0} result${res.count === 1 ? '' : 's'}`);
  } catch (e) {
    resultsEl.innerHTML = '';
    setStatus(String(e), 'error');
  }
}

async function download(bundleID, btn, versionID = '') {
  if (!bundleID) return;
  const outdir = outdirEl.value;
  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = 'Downloading…';
  setStatus(`Downloading ${bundleID}${versionID ? ` (v${versionID})` : ''}…`);
  try {
    const res = await Download(bundleID, outdir, versionID, false);
    if (res.success) {
      btn.textContent = 'Done ✓';
      setStatus(`Saved to ${res.outputPath}`, 'ok');
    } else {
      const err = res.error || 'unknown error';
      if (/license|purchase|not.+purchase/i.test(err)) {
        // No license — auto-retry with --purchase (free apps will succeed,
        // paid apps will fail again with a clearer error)
        await retryWithPurchase(bundleID, btn, orig);
        return;
      }
      btn.textContent = orig;
      btn.disabled = false;
      setStatus(`Download failed: ${err}`, 'error');
    }
  } catch (e) {
    btn.textContent = orig;
    btn.disabled = false;
    setStatus(String(e), 'error');
  }
}

async function retryWithPurchase(bundleID, btn, orig) {
  btn.disabled = true;
  btn.textContent = 'Purchasing…';
  setStatus(`Acquiring license + downloading ${bundleID}…`);
  try {
    const row = btn.closest('.row');
    const versionID = row?.dataset.versionId || '';
    const res = await Download(bundleID, outdirEl.value, versionID, true);
    if (res.success) {
      btn.textContent = 'Done ✓';
      setStatus(`Saved to ${res.outputPath}`, 'ok');
    } else {
      btn.textContent = orig;
      btn.disabled = false;
      setStatus(`Failed: ${res.error || 'unknown error'}`, 'error');
    }
  } catch (e) {
    btn.textContent = orig;
    btn.disabled = false;
    setStatus(String(e), 'error');
  }
}

$('searchBtn').addEventListener('click', doSearch);
qEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doSearch();
});

// --- Manual download by bundle ID / App ID ---
const manualIdEl = $('manualId');
const manualBtn = $('manualBtn');

function manualRowHTML(idOrBundle) {
  return `
    <div class="row manual-result" data-bundle="${escapeHtml(idOrBundle)}" data-name="${escapeHtml(idOrBundle)}" data-latest-version="" style="--progress: 0%">
      <div class="row-main">
        <div class="row-title">${escapeHtml(idOrBundle)} <span class="row-badge">manual</span></div>
        <div class="row-sub">
          <span class="bundle">${escapeHtml(idOrBundle)}</span>
          <span class="row-progress"></span>
        </div>
      </div>
      <button class="dl-btn" data-bundle="${escapeHtml(idOrBundle)}">Download</button>
    </div>`;
}

function doManualDownload() {
  const id = manualIdEl.value.trim();
  if (!id) return;
  // Insert (or reuse) a synthetic row at the top of results
  const existing = resultsEl.querySelector(`.row[data-bundle="${CSS.escape(id)}"]`);
  if (!existing) {
    resultsEl.insertAdjacentHTML('afterbegin', manualRowHTML(id));
    const newRow = resultsEl.querySelector(`.row[data-bundle="${CSS.escape(id)}"]`);
    newRow.querySelector('.dl-btn').addEventListener('click', () => {
      download(id, newRow.querySelector('.dl-btn'));
    });
  }
  const btn = resultsEl
    .querySelector(`.row[data-bundle="${CSS.escape(id)}"]`)
    .querySelector('.dl-btn');
  download(id, btn);
}

manualBtn.addEventListener('click', doManualDownload);
manualIdEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doManualDownload();
});
$('pickDirBtn').addEventListener('click', async () => {
  try {
    const dir = await PickOutputDir();
    if (dir) outdirEl.value = dir;
  } catch (e) {
    setStatus(String(e), 'error');
  }
});

// --- Sign in panel ---
const signinPanel = $('signinPanel');
const signinEmail = $('signinEmail');
const signinPassword = $('signinPassword');
const signin2fa = $('signin2fa');
const signin2faRow = document.querySelector('.signin-2fa');
const signinSubmit = $('signinSubmit');
const signinCancel = $('signinCancel');
const signinMsg = $('signinMsg');
const currentAccountRow = $('currentAccountRow');
const currentAccountText = $('currentAccountText');
const signoutBtn = $('signoutBtn');

let lastKnownEmail = '';
let lastKnownName = '';

function showSignin() {
  signinPanel.classList.remove('hidden');
  signin2faRow.classList.add('hidden');
  signin2fa.value = '';
  signinPassword.value = '';
  signinMsg.textContent = '';
  signinMsg.className = 'signin-msg';
  const isOk = authEl.classList.contains('auth-ok');
  if (isOk && (lastKnownName || lastKnownEmail)) {
    currentAccountText.textContent = lastKnownName ? `${lastKnownName} (${lastKnownEmail})` : lastKnownEmail;
    currentAccountRow.classList.remove('hidden');
  } else {
    currentAccountRow.classList.add('hidden');
  }
  if (!signinEmail.value && lastKnownEmail) signinEmail.value = lastKnownEmail;
  setTimeout(() => (signinEmail.value ? signinPassword : signinEmail).focus(), 0);
}
function hideSignin() {
  signinPanel.classList.add('hidden');
}

authEl.addEventListener('click', () => {
  if (signinPanel.classList.contains('hidden')) showSignin();
  else hideSignin();
});

signinCancel.addEventListener('click', hideSignin);

signoutBtn.addEventListener('click', async () => {
  signoutBtn.disabled = true;
  signoutBtn.textContent = 'Signing out…';
  try {
    await Logout();
    setStatus('Signed out', 'ok');
  } catch (e) {
    setStatus(String(e), 'error');
  }
  await refreshAuth();
  signoutBtn.disabled = false;
  signoutBtn.textContent = 'Sign out';
  currentAccountRow.classList.add('hidden');
  signinPassword.value = '';
  signin2fa.value = '';
  setTimeout(() => signinEmail.focus(), 0);
});

async function submitSignin() {
  const email = signinEmail.value.trim();
  const password = signinPassword.value;
  const code = signin2fa.value.trim();
  if (!email || !password) {
    signinMsg.textContent = 'Email and password required';
    signinMsg.className = 'signin-msg signin-msg-error';
    return;
  }
  signinSubmit.disabled = true;
  signinSubmit.textContent = 'Signing in…';
  signinMsg.textContent = '';
  try {
    const res = await Login(email, password, code);
    if (res.success) {
      hideSignin();
      setStatus('Signed in', 'ok');
      await refreshAuth();
    } else if (res.needs2FA) {
      signin2faRow.classList.remove('hidden');
      signinMsg.textContent = 'Check your trusted devices for a 2FA code. (A code only arrives if your password is correct.)';
      signinMsg.className = 'signin-msg signin-msg-info';
      setTimeout(() => signin2fa.focus(), 0);
    } else {
      signinMsg.textContent = res.error || 'Sign in failed';
      signinMsg.className = 'signin-msg signin-msg-error';
      // Clear the 2FA field so they can try a fresh code; password may also be wrong
      signin2fa.value = '';
    }
  } catch (e) {
    signinMsg.textContent = String(e);
    signinMsg.className = 'signin-msg signin-msg-error';
  } finally {
    signinSubmit.disabled = false;
    signinSubmit.textContent = 'Sign in';
  }
}

signinSubmit.addEventListener('click', submitSignin);
[signinEmail, signinPassword, signin2fa].forEach((el) =>
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitSignin();
  })
);

// --- Download progress wiring ---
function fmtBytes(n) {
  if (!n || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function rowFor(bundleID) {
  return resultsEl.querySelector(`.row[data-bundle="${CSS.escape(bundleID)}"]`);
}

EventsOn('download:start', (info) => {
  const row = rowFor(info.bundleID);
  if (!row) return;
  row.style.setProperty('--progress', '0%');
  row.classList.add('downloading');
  const subText = row.querySelector('.row-progress');
  if (subText) subText.textContent = info.totalBytes ? `0 / ${fmtBytes(info.totalBytes)}` : 'starting…';
});

EventsOn('download:progress', (info) => {
  const row = rowFor(info.bundleID);
  if (!row) return;
  const total = Number(info.totalBytes) || 0;
  const cur = Number(info.bytes) || 0;
  let pct = 0;
  if (total > 0) {
    pct = Math.min(100, (cur / total) * 100);
  } else if (cur > 0) {
    // No total known — animate based on log scale, capped at 90%
    pct = Math.min(90, 10 + Math.log10(1 + cur / 1024) * 10);
  }
  row.style.setProperty('--progress', `${pct.toFixed(1)}%`);
  const subText = row.querySelector('.row-progress');
  if (subText) {
    subText.textContent = total
      ? `${fmtBytes(cur)} / ${fmtBytes(total)}`
      : `${fmtBytes(cur)} downloaded`;
  }
});

EventsOn('download:done', (res) => {
  const row = rowFor(res.bundleID);
  if (!row) return;
  if (res.success) {
    row.style.setProperty('--progress', '100%');
    row.classList.add('done');
  } else {
    row.classList.remove('downloading');
    row.style.removeProperty('--progress');
  }
});

async function refreshAuthAndCache() {
  await refreshAuth();
  try {
    const info = await AuthInfo();
    if (info.email) lastKnownEmail = info.email;
    if (info.name) lastKnownName = info.name;
  } catch {}
}

refreshAuthAndCache();
initOutdir();
qEl.focus();
