import { AdminApiClient } from './api.js?v=20261219-2';
import {
  ROLES,
  ROLE_MAP,
  extractDomain,
  normalizeIdentifier,
  isValidIdentifier,
  parseUsersFromAccessConfig,
  buildAccessConfig,
  parseBulkInput,
  usersToCsv,
} from './roles.js?v=20261219-2';

const $ = (id) => document.getElementById(id);

const state = {
  org: '',
  site: '',
  scope: 'site', // 'site' | 'org'
  profileEmail: '',
  profileName: '',
  sitesOrg: '', // org whose sites are loaded in state.sites
  sites: [], // site names for the Site dropdown
  sitesLoading: '', // org whose site list is being fetched
  siteActive: -1, // keyboard-highlighted row in the Site dropdown
  users: [], // [{ email, roles: string[], id?: string }]
  originalSiteAccess: null,
  inheritedUsers: [],
  selected: new Set(), // lowercase emails
  lastCheckedEmail: null,
  search: '',
  domainFilter: '',
  roleFilter: '',
  sortBy: 'email',
  sortDir: 'asc',
  logs: [],
  editingUser: null,
  readmeLoaded: false,
  bulkRolesEdited: false,
  bulkRoleSourcePinned: false,
};

const api = new AdminApiClient({
  onLog: (entry) => {
    state.logs.unshift(entry);
    if (state.logs.length > 200) state.logs.pop();
    renderLogs();
  },
});

/* ---------- Utilities ---------- */

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function showBanner(message, type = 'info') {
  const banner = $('status-banner');
  if (!message) {
    banner.classList.add('hidden');
    banner.textContent = '';
    return;
  }
  banner.className = `banner banner-${type}`;
  banner.textContent = message;
  banner.classList.remove('hidden');
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function createRoleBadge(roleId) {
  const span = document.createElement('span');
  const meta = ROLE_MAP[roleId];
  span.className = `badge ${meta ? meta.color : 'role-config'}`;
  span.textContent = roleId;
  if (meta?.description) span.title = meta.description;
  return span;
}

function renderRoleCheckboxes(container, checkedRoles = [], onChange = () => {}) {
  container.innerHTML = '';
  const checkedSet = new Set(checkedRoles);
  ROLES.forEach((role) => {
    const label = document.createElement('label');
    label.className = 'role-option';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = role.id;
    input.checked = checkedSet.has(role.id);
    input.addEventListener('change', onChange);

    const textWrap = document.createElement('span');
    const title = document.createElement('span');
    title.className = 'role-option-title';
    title.textContent = role.label;

    const desc = document.createElement('span');
    desc.className = 'role-option-desc';
    desc.textContent = role.description;

    textWrap.append(title, desc);
    label.append(input, textWrap);
    container.appendChild(label);
  });
}

function getCheckedRoles(container) {
  return [...container.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
}

function renderProgress(container, current, total, label) {
  container.innerHTML = '';
  container.classList.remove('hidden');
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;

  const text = document.createElement('div');
  text.className = 'help-text';
  text.textContent = `${label} (${current}/${total} — ${pct}%)`;

  const track = document.createElement('div');
  track.className = 'progress-bar-track';
  const fill = document.createElement('div');
  fill.className = 'progress-bar-fill';
  fill.style.width = `${pct}%`;
  track.appendChild(fill);

  container.append(text, track);
}

/* ---------- Filtering & Sorting ---------- */

function getFilteredUsers() {
  const q = state.search.trim().toLowerCase();
  const filtered = state.users.filter((u) => {
    if (q && !u.email.toLowerCase().includes(q)) return false;
    if (state.domainFilter && extractDomain(u.email) !== state.domainFilter) return false;
    if (state.roleFilter && !u.roles.includes(state.roleFilter)) return false;
    return true;
  });

  const dir = state.sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    if (state.sortBy === 'domain') {
      const cmp = extractDomain(a.email).localeCompare(extractDomain(b.email));
      return cmp !== 0 ? cmp * dir : a.email.localeCompare(b.email) * dir;
    }
    if (state.sortBy === 'roles') {
      const cmp = (a.roles.length - b.roles.length);
      return cmp !== 0 ? cmp * dir : a.email.localeCompare(b.email);
    }
    return a.email.localeCompare(b.email) * dir;
  });

  return filtered;
}

function getSelectedUsers() {
  return state.users.filter((u) => state.selected.has(u.email.toLowerCase()));
}

/* ---------- Rendering ---------- */

const EXPIRY_WARN_SEC = 30 * 60;

function formatRemaining(secs) {
  if (secs <= 0) return 'expired';
  const hours = Math.floor(secs / 3600);
  const mins = Math.max(1, Math.floor((secs % 3600) / 60));
  return hours ? `${hours}h ${mins}m` : `${mins}m`;
}

/** Token state from its JWT expiry: none | unknown | ok | expiring | expired. */
function getTokenState() {
  if (!api.hasToken()) return { status: 'none' };
  const exp = api.getTokenExpiry();
  if (!exp) return { status: 'unknown' };
  const remaining = exp - Math.floor(Date.now() / 1000);
  if (remaining <= 0) return { status: 'expired', exp, remaining };
  if (remaining <= EXPIRY_WARN_SEC) return { status: 'expiring', exp, remaining };
  return { status: 'ok', exp, remaining };
}

function renderAuthStatus() {
  const dot = $('auth-dot');
  const label = $('auth-btn-label');
  const badge = $('profile-badge');
  const token = getTokenState();

  if (token.status === 'expired') {
    dot.className = 'status-dot dot-error';
    label.textContent = 'Login expired';
    badge.classList.add('hidden');
  } else if (state.profileEmail) {
    dot.className = token.status === 'expiring' ? 'status-dot dot-warn' : 'status-dot dot-ok';
    label.textContent = token.status === 'expiring' ? 'Login expiring' : 'Logged In';
    const who = state.profileName
      ? `${state.profileName} (${state.profileEmail})`
      : state.profileEmail;
    badge.textContent = token.exp ? `${who} · expires in ${formatRemaining(token.remaining)}` : who;
    badge.title = token.exp ? `Login expires ${new Date(token.exp * 1000).toLocaleString()}` : 'Logged-in user';
    badge.classList.remove('hidden');
  } else if (api.hasToken()) {
    dot.className = 'status-dot dot-error';
    label.textContent = 'Login failed';
    badge.classList.add('hidden');
  } else {
    dot.className = 'status-dot dot-neutral';
    label.textContent = 'Login';
    badge.classList.add('hidden');
  }
  renderTokenStatus(token);
}

/** Status line inside the Login dialog describing the saved token. */
function renderTokenStatus(token = getTokenState()) {
  const el = $('token-status');
  if (!el) return;
  const messages = {
    none: ['No token saved in this tab yet. Follow the steps below.', 'banner-info'],
    unknown: ['A token is saved, but its expiry can’t be read.', 'banner-info'],
    ok: [`Current token is valid — expires in ${formatRemaining(token.remaining)} (${token.exp ? new Date(token.exp * 1000).toLocaleString() : ''}).`, 'banner-info'],
    expiring: [`Current token expires in ${formatRemaining(token.remaining)}. Run the command in step 1 to refresh it, then paste the new token.`, 'banner-warn'],
    expired: [`Current token expired ${token.exp ? new Date(token.exp * 1000).toLocaleString() : ''}. Run the command in step 1 — it will log you in again — then paste the new token.`, 'banner-error'],
  };
  const [text, cls] = messages[token.status];
  el.className = `banner ${cls}`;
  el.textContent = text;
}

// Org/site names are pasted into a shell command, so only allow safe characters.
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Terminal command for the token helper, built from the Login dialog's org/site fields. */
function renderTokenCommand() {
  const org = $('login-org-input').value.trim();
  const site = $('login-site-input').value.trim();
  const hint = $('login-target-hint');
  let error = '';
  if (!org) error = 'Organization is required.';
  else if (!NAME_PATTERN.test(org)) error = 'Organization can only contain letters, numbers, dots, dashes and underscores.';
  else if (site && !NAME_PATTERN.test(site)) error = 'Site can only contain letters, numbers, dots, dashes and underscores.';

  hint.textContent = error || (site
    ? `Logs in through the sign-in set up for ${org}/${site}.`
    : 'No site entered: if a login is needed, you sign in with Adobe ID. Add a site if your project uses Google or Microsoft sign-in.');
  hint.classList.toggle('hint-error', Boolean(error) && Boolean(org || site));

  $('token-copy-command').textContent = error
    ? 'Enter an organization above to build the command.'
    : `curl -fsSL --compressed ${window.location.origin}/get-token.js | node - ${[org, site].filter(Boolean).join(' ')}`;
  $('copy-token-cmd-btn').disabled = Boolean(error);
}

function openLoginDialog() {
  $('token-input').value = api.getToken();
  const org = $('org-input').value.trim();
  const site = $('site-input').value.trim();
  if (org) $('login-org-input').value = org;
  if (site || org) $('login-site-input').value = site;
  renderTokenCommand();
  renderTokenStatus();
  $('auth-dialog').showModal();
  if (!$('login-org-input').value.trim()) $('login-org-input').focus();
}

function renderFilterOptions() {
  const domainSelect = $('domain-filter');
  const roleSelect = $('role-filter');

  const domainCounts = new Map();
  const roleCounts = new Map();

  state.users.forEach((u) => {
    const dom = extractDomain(u.email);
    domainCounts.set(dom, (domainCounts.get(dom) || 0) + 1);
    u.roles.forEach((r) => {
      roleCounts.set(r, (roleCounts.get(r) || 0) + 1);
    });
  });

  const prevDomain = state.domainFilter;
  domainSelect.innerHTML = '<option value="">All domains</option>';
  [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .forEach(([dom, count]) => {
      const opt = document.createElement('option');
      opt.value = dom;
      opt.textContent = `${dom} (${count})`;
      domainSelect.appendChild(opt);
    });
  if (domainCounts.has(prevDomain)) {
    domainSelect.value = prevDomain;
  } else {
    state.domainFilter = '';
    domainSelect.value = '';
  }

  const prevRole = state.roleFilter;
  roleSelect.innerHTML = '<option value="">All roles</option>';
  ROLES.forEach((r) => {
    const count = roleCounts.get(r.id) || 0;
    if (count > 0) {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `${r.id} (${count})`;
      roleSelect.appendChild(opt);
    }
  });
  if (roleCounts.has(prevRole)) {
    roleSelect.value = prevRole;
  } else {
    state.roleFilter = '';
    roleSelect.value = '';
  }
}

function renderUsersTable() {
  const filtered = getFilteredUsers();
  const tbody = $('users-tbody');
  tbody.innerHTML = '';

  const hasFilters = Boolean(state.search || state.domainFilter || state.roleFilter);
  $('reset-filters-btn').classList.toggle('hidden', !hasFilters);
  $('visible-count').textContent = String(filtered.length);

  $('user-stats').textContent = hasFilters
    ? `Showing ${filtered.length} of ${state.users.length} users`
    : `${state.users.length} user${state.users.length === 1 ? '' : 's'}`;

  // Sort arrows
  document.querySelectorAll('.sort-btn').forEach((btn) => {
    const arrow = btn.querySelector('.sort-arrow');
    if (btn.dataset.sort === state.sortBy) {
      arrow.textContent = state.sortDir === 'asc' ? '▲' : '▼';
    } else {
      arrow.textContent = '';
    }
  });

  if (filtered.length === 0) {
    $('empty-state').classList.remove('hidden');
    $('empty-state-msg').textContent = state.users.length === 0
      ? 'No users configured in this scope yet. Click "+ Bulk Add" to add users.'
      : 'No users match the current filters.';
  } else {
    $('empty-state').classList.add('hidden');
  }

  const me = state.profileEmail.toLowerCase();

  filtered.forEach((user) => {
    const key = user.email.toLowerCase();
    const isSelected = state.selected.has(key);

    const tr = document.createElement('tr');
    if (isSelected) tr.classList.add('selected');

    // Checkbox cell
    const tdCheck = document.createElement('td');
    tdCheck.className = 'col-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isSelected;
    cb.setAttribute('aria-label', `Select ${user.email}`);
    cb.addEventListener('click', (e) => {
      handleRowCheckboxClick(e, key, filtered);
    });
    tdCheck.appendChild(cb);

    // Email cell
    const tdEmail = document.createElement('td');
    const emailWrap = document.createElement('div');
    emailWrap.className = 'user-email-cell';
    const emailSpan = document.createElement('span');
    emailSpan.textContent = user.email;
    emailWrap.appendChild(emailSpan);
    if (me && key === me) {
      const youTag = document.createElement('span');
      youTag.className = 'you-tag';
      youTag.textContent = 'You';
      emailWrap.appendChild(youTag);
    }
    tdEmail.appendChild(emailWrap);

    // Domain cell
    const tdDomain = document.createElement('td');
    tdDomain.className = 'col-domain';
    const domSpan = document.createElement('span');
    domSpan.className = 'domain-tag';
    domSpan.textContent = extractDomain(user.email);
    tdDomain.appendChild(domSpan);

    // Roles cell
    const tdRoles = document.createElement('td');
    const badges = document.createElement('div');
    badges.className = 'badges';
    user.roles.forEach((r) => badges.appendChild(createRoleBadge(r)));
    tdRoles.appendChild(badges);

    // Actions cell
    const tdActions = document.createElement('td');
    tdActions.className = 'col-actions';
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-sm btn-secondary';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => openEditUserModal(user));
    tdActions.appendChild(editBtn);

    tr.append(tdCheck, tdEmail, tdDomain, tdRoles, tdActions);
    tbody.appendChild(tr);
  });

  // Update header checkbox & bulk bar
  const visibleKeys = filtered.map((u) => u.email.toLowerCase());
  const selectedVisibleCount = visibleKeys.filter((k) => state.selected.has(k)).length;
  const selectAllCb = $('select-all-checkbox');
  selectAllCb.checked = visibleKeys.length > 0 && selectedVisibleCount === visibleKeys.length;
  selectAllCb.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleKeys.length;

  const totalSelected = state.selected.size;
  $('bulk-bar').classList.toggle('hidden', totalSelected === 0);
  $('clear-selection-btn').classList.toggle('hidden', totalSelected === 0);
  $('selected-count').textContent = `${totalSelected} user${totalSelected === 1 ? '' : 's'} selected`;
}

function handleRowCheckboxClick(e, key, visibleUsers) {
  const checked = e.target.checked;
  if (e.shiftKey && state.lastCheckedEmail) {
    const keys = visibleUsers.map((u) => u.email.toLowerCase());
    const start = keys.indexOf(state.lastCheckedEmail);
    const end = keys.indexOf(key);
    if (start !== -1 && end !== -1) {
      const [lo, hi] = start < end ? [start, end] : [end, start];
      for (let i = lo; i <= hi; i += 1) {
        if (checked) state.selected.add(keys[i]);
        else state.selected.delete(keys[i]);
      }
    }
  } else if (checked) {
    state.selected.add(key);
  } else {
    state.selected.delete(key);
  }
  state.lastCheckedEmail = key;
  renderUsersTable();
}

function renderInheritedUsers() {
  const section = $('inherited-section');
  const list = $('inherited-list');
  if (state.scope !== 'site' || state.inheritedUsers.length === 0) {
    section.classList.add('hidden');
    return;
  }

  $('inherited-count').textContent = String(state.inheritedUsers.length);
  list.innerHTML = '';
  [...state.inheritedUsers]
    .sort((a, b) => a.email.localeCompare(b.email))
    .forEach((u) => {
      const row = document.createElement('div');
      row.className = 'inherited-row';

      const email = document.createElement('span');
      email.textContent = u.email;
      email.style.fontWeight = '500';

      const badges = document.createElement('div');
      badges.className = 'badges';
      (u.roles || []).forEach((r) => badges.appendChild(createRoleBadge(r)));

      row.append(email, badges);
      list.appendChild(row);
    });
  section.classList.remove('hidden');
}

function renderLogs() {
  $('log-count').textContent = String(state.logs.length);
  const container = $('log-entries');
  container.innerHTML = '';
  if (state.logs.length === 0) {
    container.innerHTML = '<p class="muted">No requests yet.</p>';
    return;
  }
  state.logs.forEach((entry) => {
    const row = document.createElement('div');
    row.className = 'log-row';

    const status = document.createElement('span');
    status.className = `log-status ${entry.ok ? 'log-ok' : 'log-err'}`;
    status.textContent = entry.status || 'ERR';

    const method = document.createElement('span');
    method.className = 'log-method';
    method.textContent = entry.method;

    const url = document.createElement('span');
    url.className = 'log-url';
    url.textContent = entry.error ? `${entry.url} — ${entry.error}` : entry.url;

    const ms = document.createElement('span');
    ms.className = 'log-ms';
    ms.textContent = `${entry.durationMs}ms`;

    row.append(status, method, url, ms);
    container.appendChild(row);
  });
}

/* ---------- Data Loading ---------- */

async function verifyProfile(org = $('org-input').value.trim(), site = $('site-input').value.trim()) {
  const { status } = getTokenState();
  if (status === 'none' || status === 'expired') {
    state.profileEmail = '';
    state.profileName = '';
    renderAuthStatus();
    return false;
  }
  try {
    const res = await api.getProfile(org, site);
    if (res.ok && res.data?.profile) {
      state.profileEmail = res.data.profile.email || '';
      state.profileName = res.data.profile.name || '';
      renderAuthStatus();
      return true;
    }
    state.profileEmail = '';
    state.profileName = '';
    renderAuthStatus();
    return false;
  } catch {
    state.profileEmail = '';
    state.profileName = '';
    renderAuthStatus();
    return false;
  }
}

async function loadSitesDatalist(org) {
  if (!org || ['none', 'expired'].includes(getTokenState().status)) return;
  if (org !== state.sitesOrg) {
    state.sites = [];
    state.sitesLoading = org;
    if (isSiteListOpen()) renderSiteList();
  }
  try {
    const res = await api.listSites(org);
    if (res.ok && Array.isArray(res.data?.sites) && org === $('org-input').value.trim()) {
      state.sites = res.data.sites
        .map((s) => (typeof s === 'string' ? s : s.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
      state.sitesOrg = org;
    }
  } catch {
    // Non-critical autocomplete
  } finally {
    if (state.sitesLoading === org) state.sitesLoading = '';
    if (isSiteListOpen()) renderSiteList();
  }
}

/* ---------- Site dropdown ---------- */

function isSiteListOpen() {
  return !$('site-listbox').classList.contains('hidden');
}

function filteredSites() {
  const q = $('site-input').value.trim().toLowerCase();
  // Show everything when the box holds an exact site name (e.g. just picked),
  // so re-opening lets you switch to another site.
  if (!q || state.sites.includes($('site-input').value.trim())) return state.sites;
  return state.sites.filter((s) => s.toLowerCase().includes(q));
}

function renderSiteList() {
  const list = $('site-listbox');
  list.innerHTML = '';
  const org = $('org-input').value.trim();
  const items = filteredSites();
  const addNote = (text) => {
    const li = document.createElement('li');
    li.className = 'combo-empty';
    li.textContent = text;
    list.appendChild(li);
  };
  if (!org) {
    addNote('Enter an organization first.');
  } else if (state.sitesLoading === org && !state.sites.length) {
    addNote('Loading sites…');
  } else if (!state.sites.length) {
    addNote(['none', 'expired'].includes(getTokenState().status)
      ? 'Log in to see the list of sites.'
      : 'No sites found for this organization.');
  } else if (!items.length) {
    addNote('No matching sites.');
  }
  items.forEach((name, i) => {
    const li = document.createElement('li');
    li.id = `site-option-${i}`;
    li.setAttribute('role', 'option');
    li.textContent = name;
    li.dataset.value = name;
    if (i === state.siteActive) li.classList.add('active');
    list.appendChild(li);
  });
  const active = list.querySelector('li.active');
  $('site-input').setAttribute('aria-activedescendant', active ? active.id : '');
  active?.scrollIntoView({ block: 'nearest' });
}

function openSiteList() {
  const org = $('org-input').value.trim();
  if (org && org !== state.sitesOrg && state.sitesLoading !== org) loadSitesDatalist(org);
  state.siteActive = -1;
  $('site-listbox').classList.remove('hidden');
  $('site-input').setAttribute('aria-expanded', 'true');
  renderSiteList();
}

function closeSiteList() {
  $('site-listbox').classList.add('hidden');
  $('site-input').setAttribute('aria-expanded', 'false');
  $('site-input').removeAttribute('aria-activedescendant');
  state.siteActive = -1;
}

function pickSite(name) {
  $('site-input').value = name;
  closeSiteList();
}

function setupSiteCombo() {
  const input = $('site-input');
  const list = $('site-listbox');

  input.addEventListener('mousedown', () => {
    if (isSiteListOpen()) closeSiteList();
    else openSiteList();
  });
  input.addEventListener('focus', () => {
    if (!isSiteListOpen()) openSiteList();
  });
  input.addEventListener('input', () => {
    if (!isSiteListOpen()) openSiteList();
    state.siteActive = -1;
    renderSiteList();
  });
  input.addEventListener('blur', closeSiteList);
  input.addEventListener('keydown', (e) => {
    const items = filteredSites();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isSiteListOpen()) openSiteList();
      if (!items.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      state.siteActive = (state.siteActive + step + items.length) % items.length;
      renderSiteList();
    } else if (e.key === 'Enter' && isSiteListOpen() && state.siteActive >= 0 && items[state.siteActive]) {
      e.preventDefault();
      pickSite(items[state.siteActive]);
    } else if (e.key === 'Escape' && isSiteListOpen()) {
      e.preventDefault();
      closeSiteList();
    }
  });

  // mousedown (not click) so the input doesn't blur and close the list first.
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const li = e.target.closest('li[data-value]');
    if (li) pickSite(li.dataset.value);
  });
}

async function fetchUsers() {
  const org = $('org-input').value.trim();
  const site = $('site-input').value.trim();
  if (!org) {
    showBanner('Enter an organization first (e.g. scherneff), then click Fetch Users.', 'warn');
    $('org-input').focus();
    return;
  }

  const token = getTokenState();
  if (token.status === 'none' || token.status === 'expired') {
    showBanner(
      token.status === 'none'
        ? 'Log in first: click "Login" and follow the steps to get your token.'
        : 'Your login has expired. Click "Login" and follow the steps to get a fresh token.',
      token.status === 'none' ? 'info' : 'error',
    );
    openLoginDialog();
    return;
  }

  showBanner('');
  const fetchBtn = $('fetch-btn');
  fetchBtn.disabled = true;
  fetchBtn.textContent = 'Loading...';

  try {
    // Sync URL query params for easy sharing/reloading
    const params = new URLSearchParams();
    params.set('org', org);
    if (site) params.set('site', site);
    window.history.replaceState(null, '', `?${params.toString()}`);

    await verifyProfile();
    loadSitesDatalist(org);

    if (site) {
      const res = await api.getSiteAccess(org, site);
      if (res.status === 401) {
        showBanner('Login required (401) — your token is missing or has expired. Click "Login" and follow the steps to get a fresh token.', 'warn');
        openLoginDialog();
        return;
      }
      if (!res.ok) {
        showBanner(`Failed to load site users: ${res.error}`, 'error');
        return;
      }

      state.org = org;
      state.site = site;
      state.scope = 'site';
      state.originalSiteAccess = res.data;
      state.users = parseUsersFromAccessConfig(res.data);
      state.selected.clear();
      state.lastCheckedEmail = null;

      // Also fetch org users for the read-only inherited section
      state.inheritedUsers = [];
      try {
        const orgRes = await api.getOrgUsers(org);
        if (orgRes.ok && Array.isArray(orgRes.data)) {
          state.inheritedUsers = orgRes.data;
        }
      } catch {
        // Optional
      }
    } else {
      const res = await api.getOrgUsers(org);
      if (res.status === 401) {
        showBanner('Login required (401) — your token is missing or has expired. Click "Login" and follow the steps to get a fresh token.', 'warn');
        openLoginDialog();
        return;
      }
      if (!res.ok) {
        showBanner(`Failed to load organization users: ${res.error}`, 'error');
        return;
      }

      state.org = org;
      state.site = '';
      state.scope = 'org';
      state.originalSiteAccess = null;
      state.inheritedUsers = [];
      state.users = Array.isArray(res.data)
        ? res.data.map((u) => ({ email: u.email, roles: u.roles || [], id: u.id }))
        : [];
      state.selected.clear();
      state.lastCheckedEmail = null;
    }

    // Update workspace UI
    $('workspace').classList.remove('hidden');
    $('add-user-btn').disabled = false;
    $('bulk-add-btn').disabled = false;
    $('export-csv-btn').disabled = false;
    $('backup-json-btn').disabled = false;

    const pill = $('scope-pill');
    pill.textContent = state.scope === 'site' ? 'Site Access' : 'Organization Users';
    pill.className = `scope-pill ${state.scope}`;
    $('scope-title').textContent = state.scope === 'site'
      ? `${state.org} / ${state.site}`
      : state.org;

    renderFilterOptions();
    renderUsersTable();
    renderInheritedUsers();
  } catch (err) {
    showBanner(err.message || 'Failed to fetch users.', 'error');
  } finally {
    fetchBtn.disabled = false;
    fetchBtn.textContent = 'Fetch Users';
  }
}

/* ---------- Persistence Helpers ---------- */

async function persistSiteUsers(nextUsers) {
  const payload = buildAccessConfig(state.originalSiteAccess, nextUsers);
  const res = await api.updateSiteAccess(state.org, state.site, payload);
  if (!res.ok) {
    throw new Error(res.error || `HTTP ${res.status}`);
  }
  state.originalSiteAccess = payload;
  state.users = parseUsersFromAccessConfig(payload);
}

/* ---------- Single User Add Modal ---------- */

const ADD_USER_DEFAULT_HINT = 'Enter an email address, wildcard domain (<code>*@example.com</code>), or IMS group (<code>ORG_ID/group</code>).';

function updateAddUserState() {
  const raw = $('add-user-email').value.trim();
  const roles = getCheckedRoles($('add-user-roles'));
  const hint = $('add-user-hint');
  const submit = $('add-user-submit');

  if (!raw) {
    hint.innerHTML = ADD_USER_DEFAULT_HINT;
    hint.classList.remove('hint-error');
    submit.disabled = true;
    return;
  }

  const email = normalizeIdentifier(raw);
  if (!isValidIdentifier(email)) {
    hint.textContent = 'Enter a valid email address, wildcard domain (*@example.com), or IMS group (ORG_ID/group).';
    hint.classList.add('hint-error');
    submit.disabled = true;
    return;
  }

  const exists = state.users.some((u) => u.email.toLowerCase() === email.toLowerCase());
  if (exists) {
    hint.textContent = `${email} already exists — click Edit on their row to change roles.`;
    hint.classList.add('hint-error');
    submit.disabled = true;
    return;
  }

  if (!roles.length) {
    hint.textContent = 'Select at least one role.';
    hint.classList.add('hint-error');
    submit.disabled = true;
    return;
  }

  hint.innerHTML = ADD_USER_DEFAULT_HINT;
  hint.classList.remove('hint-error');
  submit.disabled = false;
}

function openAddUserModal() {
  const target = state.scope === 'site' ? `${state.org}/${state.site}` : state.org;
  $('add-user-title').textContent = `Add User — ${target}`;
  $('add-user-email').value = '';
  renderRoleCheckboxes($('add-user-roles'), ['publish'], updateAddUserState);
  updateAddUserState();
  $('add-user-dialog').showModal();
  $('add-user-email').focus();
}

async function executeAddUser() {
  const email = normalizeIdentifier($('add-user-email').value.trim());
  const roles = getCheckedRoles($('add-user-roles'));
  if (!isValidIdentifier(email) || !roles.length) return;
  if (state.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) return;

  const submit = $('add-user-submit');
  submit.disabled = true;
  submit.textContent = 'Adding…';

  try {
    if (state.scope === 'site') {
      const nextUsers = [
        ...state.users.map((u) => ({ ...u, roles: [...u.roles] })),
        { email, roles },
      ];
      await persistSiteUsers(nextUsers);
      $('add-user-dialog').close();
      renderFilterOptions();
      renderUsersTable();
      showToast(`Added ${email} to ${state.org}/${state.site}.`, 'success');
    } else {
      const res = await api.addOrgUser(state.org, { email, roles });
      if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`);
      $('add-user-dialog').close();
      await fetchUsers();
      showToast(`Added ${email} to ${state.org}.`, 'success');
    }
  } catch (err) {
    showToast(`Failed to add user: ${err.message}`, 'error');
  } finally {
    submit.textContent = 'Add User';
    updateAddUserState();
  }
}

/* ---------- Bulk Add Modal ---------- */

function getBulkRoleSource() {
  return document.querySelector('input[name="bulk-role-source"]:checked')?.value || 'csv';
}

function setBulkRoleSource(value) {
  const radio = document.querySelector(`input[name="bulk-role-source"][value="${value}"]`);
  if (radio) radio.checked = true;
}

function computeBulkAddPlan() {
  const raw = $('bulk-add-input').value;
  const checkedRoles = getCheckedRoles($('bulk-add-roles'));
  const conflictMode = document.querySelector('input[name="conflict-mode"]:checked').value;
  const roleSource = getBulkRoleSource();
  const parsed = parseBulkInput(raw, checkedRoles);
  const existingMap = new Map(state.users.map((u) => [u.email.toLowerCase(), u]));

  return parsed.map((item) => {
    let roles = item.roles;
    if (item.explicitRoles) {
      if (roleSource === 'override') {
        roles = [...checkedRoles];
      } else if (roleSource === 'merge') {
        roles = [...new Set([...item.explicitRoles, ...checkedRoles])];
      } else {
        roles = [...item.explicitRoles];
      }
    }
    const resolved = { ...item, roles };

    if (!resolved.valid) {
      return { ...resolved, action: 'invalid' };
    }
    if (!resolved.roles.length) {
      return { ...resolved, valid: false, error: 'Select at least one role', action: 'invalid' };
    }
    const existing = existingMap.get(resolved.email.toLowerCase());
    if (!existing) {
      return { ...resolved, action: 'add' };
    }
    if (conflictMode === 'skip') {
      return { ...resolved, existing, action: 'skip' };
    }
    if (conflictMode === 'merge') {
      const merged = [...new Set([...existing.roles, ...resolved.roles])];
      const changed = merged.length !== existing.roles.length;
      return { ...resolved, existing, roles: merged, action: changed ? 'update' : 'skip' };
    }
    // replace
    return { ...resolved, existing, action: 'update' };
  });
}

function updateBulkAddPreview() {
  // If the user explicitly changed the role checkboxes and every valid row in
  // the input already has CSV roles, switch to 'override' (unless they already
  // picked a role-source option manually) so their checked roles take effect.
  const rawParsed = parseBulkInput($('bulk-add-input').value, getCheckedRoles($('bulk-add-roles')));
  const explicitCount = rawParsed.filter((p) => p.explicitRoles).length;
  const validCount = rawParsed.filter((p) => p.valid).length;

  if (
    state.bulkRolesEdited
    && !state.bulkRoleSourcePinned
    && explicitCount > 0
    && explicitCount === validCount
    && getBulkRoleSource() === 'csv'
  ) {
    setBulkRoleSource('override');
  }

  const roleSourceField = $('bulk-role-source-field');
  if (roleSourceField) {
    if (explicitCount > 0) {
      $('bulk-role-source-label').textContent = explicitCount === 1
        ? '1 row in your input already specifies roles'
        : `${explicitCount} rows in your input already specify roles`;
      roleSourceField.classList.remove('hidden');
    } else {
      roleSourceField.classList.add('hidden');
    }
  }

  const plan = computeBulkAddPlan();
  const preview = $('bulk-add-preview');
  const summary = $('bulk-add-summary');
  const submit = $('bulk-add-submit');

  if (plan.length === 0) {
    preview.classList.add('hidden');
    summary.textContent = '';
    submit.disabled = true;
    return;
  }

  const adds = plan.filter((p) => p.action === 'add');
  const updates = plan.filter((p) => p.action === 'update');
  const skips = plan.filter((p) => p.action === 'skip');
  const invalids = plan.filter((p) => p.action === 'invalid');

  preview.innerHTML = '';
  plan.forEach((item) => {
    const row = document.createElement('div');
    row.className = `preview-row ${item.action}`;

    const left = document.createElement('span');
    left.textContent = item.email;

    const right = document.createElement('span');
    if (item.action === 'invalid') {
      right.className = 'tag-invalid';
      right.textContent = item.error;
    } else if (item.action === 'add') {
      right.className = 'tag-add';
      right.textContent = `+ Add (${item.roles.join(', ')})`;
    } else if (item.action === 'update') {
      right.className = 'tag-update';
      right.textContent = `↻ Update (${item.roles.join(', ')})`;
    } else {
      right.className = 'tag-skip';
      right.textContent = 'Skip (already exists)';
    }

    row.append(left, right);
    preview.appendChild(row);
  });
  preview.classList.remove('hidden');

  const parts = [];
  if (adds.length) parts.push(`${adds.length} add`);
  if (updates.length) parts.push(`${updates.length} update`);
  if (skips.length) parts.push(`${skips.length} skip`);
  if (invalids.length) parts.push(`${invalids.length} invalid`);
  summary.textContent = parts.join(' · ');

  const actionable = adds.length + updates.length;
  submit.disabled = actionable === 0 || invalids.length > 0;
  submit.textContent = actionable > 0 ? `Apply (${actionable})` : 'Apply';
}

function openBulkAddModal() {
  $('bulk-add-input').value = '';
  $('bulk-add-progress').classList.add('hidden');
  state.bulkRolesEdited = false;
  state.bulkRoleSourcePinned = false;
  setBulkRoleSource('csv');
  renderRoleCheckboxes($('bulk-add-roles'), ['publish'], () => {
    state.bulkRolesEdited = true;
    updateBulkAddPreview();
  });
  updateBulkAddPreview();
  $('bulk-add-dialog').showModal();
  $('bulk-add-input').focus();
}

async function executeBulkAdd() {
  const plan = computeBulkAddPlan().filter((p) => p.action === 'add' || p.action === 'update');
  if (plan.length === 0) return;

  const submit = $('bulk-add-submit');
  const progress = $('bulk-add-progress');
  submit.disabled = true;

  try {
    if (state.scope === 'site') {
      const map = new Map(state.users.map((u) => [u.email.toLowerCase(), { ...u, roles: [...u.roles] }]));
      plan.forEach((item) => {
        map.set(item.email.toLowerCase(), { email: item.email, roles: [...item.roles] });
      });
      await persistSiteUsers([...map.values()]);
      $('bulk-add-dialog').close();
      renderFilterOptions();
      renderUsersTable();
      showToast(`Applied ${plan.length} user change(s) to site access.`, 'success');
    } else {
      let okCount = 0;
      let failCount = 0;
      for (let i = 0; i < plan.length; i += 1) {
        const item = plan[i];
        renderProgress(progress, i, plan.length, `Processing ${item.email}`);
        const res = item.action === 'add'
          ? await api.addOrgUser(state.org, { email: item.email, roles: item.roles })
          : await api.updateOrgUser(state.org, {
            id: item.existing.id,
            email: item.existing.email,
            roles: item.roles,
          });
        if (res.ok) okCount += 1;
        else failCount += 1;
      }
      renderProgress(progress, plan.length, plan.length, 'Done');
      $('bulk-add-dialog').close();
      await fetchUsers();
      showToast(
        failCount
          ? `${okCount} succeeded, ${failCount} failed (see API Log).`
          : `Successfully applied ${okCount} org user change(s).`,
        failCount ? 'error' : 'success',
      );
    }
  } catch (err) {
    showToast(`Bulk add failed: ${err.message}`, 'error');
  } finally {
    submit.disabled = false;
  }
}

/* ---------- Bulk Modify Roles Modal ---------- */

function computeBulkModifyPlan() {
  const selectedUsers = getSelectedUsers();
  const mode = document.querySelector('input[name="modify-mode"]:checked').value;
  const targetRoles = getCheckedRoles($('bulk-modify-roles'));

  return selectedUsers.map((user) => {
    let nextRoles;
    if (mode === 'add') {
      nextRoles = [...new Set([...user.roles, ...targetRoles])];
    } else if (mode === 'remove') {
      const removeSet = new Set(targetRoles);
      nextRoles = user.roles.filter((r) => !removeSet.has(r));
    } else {
      nextRoles = [...targetRoles];
    }

    const beforeKey = [...user.roles].sort().join(',');
    const afterKey = [...nextRoles].sort().join(',');
    return {
      user,
      before: user.roles,
      after: nextRoles,
      changed: beforeKey !== afterKey,
      emptyAfter: nextRoles.length === 0,
    };
  });
}

function updateBulkModifyPreview() {
  const targetRoles = getCheckedRoles($('bulk-modify-roles'));
  const plan = computeBulkModifyPlan();
  const changed = plan.filter((p) => p.changed);
  const emptied = plan.filter((p) => p.emptyAfter);

  const warning = $('bulk-modify-warning');
  if (emptied.length > 0) {
    warning.textContent = `${emptied.length} user(s) would be left with 0 roles. Users must have at least 1 role (use Bulk Delete to remove users).`;
    warning.classList.remove('hidden');
  } else {
    warning.classList.add('hidden');
  }

  const preview = $('bulk-modify-preview');
  preview.innerHTML = '';
  plan.forEach((item) => {
    const row = document.createElement('div');
    row.className = `preview-row ${item.emptyAfter ? 'invalid' : (item.changed ? '' : 'skip')}`;

    const left = document.createElement('span');
    left.textContent = item.user.email;

    const right = document.createElement('span');
    if (item.emptyAfter) {
      right.className = 'tag-invalid';
      right.textContent = `${item.before.join(', ')} → (no roles!)`;
    } else if (item.changed) {
      right.className = 'tag-update';
      right.textContent = `${item.before.join(', ')} → ${item.after.join(', ')}`;
    } else {
      right.className = 'tag-skip';
      right.textContent = `No change (${item.before.join(', ')})`;
    }

    row.append(left, right);
    preview.appendChild(row);
  });

  $('bulk-modify-summary').textContent = `${changed.length} of ${plan.length} user(s) will change`;
  const submit = $('bulk-modify-submit');
  submit.disabled = targetRoles.length === 0 || changed.length === 0 || emptied.length > 0;
}

function openBulkModifyModal() {
  const count = state.selected.size;
  if (count === 0) return;
  $('bulk-modify-title').textContent = `Bulk Modify Roles (${count} user${count === 1 ? '' : 's'})`;
  $('bulk-modify-progress').classList.add('hidden');
  document.querySelector('input[name="modify-mode"][value="add"]').checked = true;
  renderRoleCheckboxes($('bulk-modify-roles'), [], updateBulkModifyPreview);
  updateBulkModifyPreview();
  $('bulk-modify-dialog').showModal();
}

async function executeBulkModify() {
  const plan = computeBulkModifyPlan().filter((p) => p.changed && !p.emptyAfter);
  if (plan.length === 0) return;

  const submit = $('bulk-modify-submit');
  const progress = $('bulk-modify-progress');
  submit.disabled = true;

  try {
    if (state.scope === 'site') {
      const updatesByEmail = new Map(plan.map((p) => [p.user.email.toLowerCase(), p.after]));
      const nextUsers = state.users.map((u) => {
        const key = u.email.toLowerCase();
        return updatesByEmail.has(key) ? { ...u, roles: updatesByEmail.get(key) } : u;
      });
      await persistSiteUsers(nextUsers);
      $('bulk-modify-dialog').close();
      renderFilterOptions();
      renderUsersTable();
      showToast(`Updated roles for ${plan.length} user(s).`, 'success');
    } else {
      let okCount = 0;
      let failCount = 0;
      for (let i = 0; i < plan.length; i += 1) {
        const item = plan[i];
        renderProgress(progress, i, plan.length, `Updating ${item.user.email}`);
        const res = await api.updateOrgUser(state.org, {
          id: item.user.id,
          email: item.user.email,
          roles: item.after,
        });
        if (res.ok) okCount += 1;
        else failCount += 1;
      }
      renderProgress(progress, plan.length, plan.length, 'Done');
      $('bulk-modify-dialog').close();
      await fetchUsers();
      showToast(
        failCount
          ? `${okCount} updated, ${failCount} failed (see API Log).`
          : `Updated roles for ${okCount} org user(s).`,
        failCount ? 'error' : 'success',
      );
    }
  } catch (err) {
    showToast(`Bulk modify failed: ${err.message}`, 'error');
  } finally {
    submit.disabled = false;
  }
}

/* ---------- Bulk Delete Modal ---------- */

function openBulkDeleteModal() {
  const targets = getSelectedUsers();
  if (targets.length === 0) return;

  const remaining = state.users.length - targets.length;
  $('bulk-delete-title').textContent = `Delete ${targets.length} User${targets.length === 1 ? '' : 's'}`;
  $('bulk-delete-desc').textContent = state.scope === 'site'
    ? `This will remove ${targets.length} user(s) from ${state.org}/${state.site}. ${remaining} user(s) will remain.`
    : `This will remove ${targets.length} user(s) from organization ${state.org}. They will lose inherited org access across all sites.`;

  // Safety warnings
  const warnings = [];
  const me = state.profileEmail.toLowerCase();
  if (me && targets.some((u) => u.email.toLowerCase() === me)) {
    warnings.push('You are included in the deletion list and may lock yourself out.');
  }
  const remainingAdmins = state.users.filter(
    (u) => !state.selected.has(u.email.toLowerCase()) && u.roles.includes('admin'),
  );
  const hadAdmins = state.users.some((u) => u.roles.includes('admin'));
  if (hadAdmins && remainingAdmins.length === 0) {
    warnings.push('This removes all remaining admin users from this scope.');
  }

  const warnEl = $('bulk-delete-warning');
  if (warnings.length) {
    warnEl.textContent = warnings.join(' ');
    warnEl.classList.remove('hidden');
  } else {
    warnEl.classList.add('hidden');
  }

  const list = $('bulk-delete-list');
  list.innerHTML = '';
  targets
    .sort((a, b) => a.email.localeCompare(b.email))
    .forEach((u) => {
      const div = document.createElement('div');
      div.textContent = `${u.email} (${u.roles.join(', ')})`;
      list.appendChild(div);
    });

  const confirmWord = targets.length > 1 ? `DELETE ${targets.length}` : 'DELETE';
  $('bulk-delete-confirm-word').textContent = confirmWord;
  const input = $('bulk-delete-confirm-input');
  input.value = '';
  input.placeholder = confirmWord;
  input.dataset.expected = confirmWord;

  $('bulk-delete-submit').disabled = true;
  $('bulk-delete-progress').classList.add('hidden');
  $('bulk-delete-dialog').showModal();
  input.focus();
}

async function executeBulkDelete() {
  const targets = getSelectedUsers();
  if (targets.length === 0) return;

  const submit = $('bulk-delete-submit');
  const progress = $('bulk-delete-progress');
  submit.disabled = true;

  try {
    if (state.scope === 'site') {
      const nextUsers = state.users.filter((u) => !state.selected.has(u.email.toLowerCase()));
      await persistSiteUsers(nextUsers);
      state.selected.clear();
      $('bulk-delete-dialog').close();
      renderFilterOptions();
      renderUsersTable();
      showToast(`Deleted ${targets.length} user(s) from ${state.org}/${state.site}.`, 'success');
    } else {
      let okCount = 0;
      let failCount = 0;
      for (let i = 0; i < targets.length; i += 1) {
        const u = targets[i];
        renderProgress(progress, i, targets.length, `Deleting ${u.email}`);
        const res = await api.deleteOrgUser(state.org, u.id);
        if (res.ok) okCount += 1;
        else failCount += 1;
      }
      renderProgress(progress, targets.length, targets.length, 'Done');
      state.selected.clear();
      $('bulk-delete-dialog').close();
      await fetchUsers();
      showToast(
        failCount
          ? `${okCount} deleted, ${failCount} failed (see API Log).`
          : `Deleted ${okCount} org user(s).`,
        failCount ? 'error' : 'success',
      );
    }
  } catch (err) {
    showToast(`Bulk delete failed: ${err.message}`, 'error');
  } finally {
    submit.disabled = false;
  }
}

/* ---------- Single User Edit Modal ---------- */

function openEditUserModal(user) {
  state.editingUser = user;
  $('edit-user-title').textContent = `Edit ${user.email}`;
  renderRoleCheckboxes($('edit-user-roles'), user.roles, () => {
    $('edit-user-save-btn').disabled = getCheckedRoles($('edit-user-roles')).length === 0;
  });
  $('edit-user-save-btn').disabled = user.roles.length === 0;
  $('edit-user-dialog').showModal();
}

async function saveSingleUser() {
  const user = state.editingUser;
  if (!user) return;
  const roles = getCheckedRoles($('edit-user-roles'));
  if (roles.length === 0) return;

  const btn = $('edit-user-save-btn');
  btn.disabled = true;
  try {
    if (state.scope === 'site') {
      const nextUsers = state.users.map((u) => (
        u.email.toLowerCase() === user.email.toLowerCase() ? { ...u, roles } : u
      ));
      await persistSiteUsers(nextUsers);
      renderFilterOptions();
      renderUsersTable();
    } else {
      const res = await api.updateOrgUser(state.org, { id: user.id, email: user.email, roles });
      if (!res.ok) throw new Error(res.error);
      await fetchUsers();
    }
    $('edit-user-dialog').close();
    showToast(`Updated ${user.email}.`, 'success');
  } catch (err) {
    showToast(`Failed to update user: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Help / Git README ---------- */

function getRepoInfo() {
  const m = window.location.hostname.match(/^([^.]+)--([^.]+)--([^.]+)\.aem\.(?:live|page)$/);
  if (m) return { ref: m[1], repo: m[2], owner: m[3] };
  return { owner: 'scherneff', repo: 'aem-user-admin', ref: 'main' };
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineMarkdown(text) {
  const tokens = [];
  const hold = (html) => {
    tokens.push(html);
    return `\u0000${tokens.length - 1}\u0000`;
  };

  // Protect inline code spans first so *, links, and URLs inside them stay literal.
  let out = text.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`));
  out = escapeHtml(out);

  // Markdown links [label](url) — allow only http(s) and same-page anchors.
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    if (!/^(?:https?:\/\/|#)/i.test(url)) return label;
    const extra = url.startsWith('#') ? '' : ' target="_blank" rel="noopener noreferrer"';
    return hold(`<a href="${url}"${extra}>${label}</a>`);
  });

  // Auto-link bare URLs.
  out = out.replace(/(https?:\/\/[^\s<)]+)/g, (raw) => {
    const clean = raw.replace(/[.,;:!?]+$/, '');
    const trail = raw.slice(clean.length);
    return `${hold(`<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>`)}${trail}`;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');

  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const listStack = []; // [{ tag: 'ul'|'ol', indent: number }]

  const closeListsTo = (maxIndent) => {
    while (listStack.length && listStack[listStack.length - 1].indent > maxIndent) {
      const { tag } = listStack.pop();
      out.push(`</li></${tag}>`);
    }
  };
  const closeAllLists = () => closeListsTo(-1);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // Fenced code block (supports indentation inside list items)
    const fence = line.match(/^(\s*)```([^\s`]*)\s*$/);
    if (fence) {
      const fenceIndent = fence[1].length;
      if (!listStack.length || fenceIndent <= listStack[listStack.length - 1].indent) {
        closeAllLists();
      }
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        const stripped = fenceIndent > 0 && lines[i].startsWith(' '.repeat(fenceIndent))
          ? lines[i].slice(fenceIndent)
          : lines[i];
        codeLines.push(stripped);
        i += 1;
      }
      out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    if (!line.trim()) continue;

    // Heading
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeAllLists();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInlineMarkdown(heading[2].trim())}</h${level}>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      closeAllLists();
      out.push('<hr />');
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      closeAllLists();
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      i -= 1;
      out.push(`<blockquote><p>${renderInlineMarkdown(quoteLines.join(' '))}</p></blockquote>`);
      continue;
    }

    // List item (unordered or ordered)
    const item = line.match(/^(\s*)([-*]|\d+\.)\s+(.+)$/);
    if (item) {
      const indent = item[1].length;
      const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
      const content = renderInlineMarkdown(item[3]);

      closeListsTo(indent);
      const top = listStack[listStack.length - 1];
      if (top && top.indent === indent && top.tag !== tag) {
        listStack.pop();
        out.push(`</li></${top.tag}>`);
      }

      const current = listStack[listStack.length - 1];
      if (current && current.indent === indent) {
        out.push(`</li><li>${content}`);
      } else {
        listStack.push({ tag, indent });
        out.push(`<${tag}><li>${content}`);
      }
      continue;
    }

    // Continuation line indented inside an open list item
    const leadingSpaces = line.match(/^(\s*)/)[1].length;
    if (listStack.length && leadingSpaces > listStack[listStack.length - 1].indent) {
      out.push(`<br />${renderInlineMarkdown(line.trim())}`);
      continue;
    }

    // Paragraph
    closeAllLists();
    const para = [line.trim()];
    while (
      i + 1 < lines.length
      && lines[i + 1].trim()
      && !/^(?:#{1,4}\s|\s*```|>\s?|\s*(?:[-*]|\d+\.)\s|\s*(?:---+|\*\*\*+)\s*$)/.test(lines[i + 1])
    ) {
      i += 1;
      para.push(lines[i].trim());
    }
    out.push(`<p>${renderInlineMarkdown(para.join(' '))}</p>`);
  }

  closeAllLists();
  return out.join('\n');
}

async function loadReadme(force = false) {
  const { owner, repo, ref } = getRepoInfo();
  const githubUrl = `https://github.com/${owner}/${repo}/blob/${ref}/README.md`;
  const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/README.md`;
  $('help-github-link').href = githubUrl;

  if (state.readmeLoaded && !force) return;

  const container = $('help-content');
  const reloadBtn = $('help-reload-btn');
  container.innerHTML = '<p class="muted">Loading README…</p>';
  reloadBtn.disabled = true;

  const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const urls = isLocal ? ['./README.md', rawUrl] : [rawUrl];

  try {
    let md = null;
    let lastErr = '';
    for (const url of urls) {
      try {
        const res = await fetch(url, force ? { cache: 'no-store' } : undefined);
        if (res.ok) {
          md = await res.text();
          break;
        }
        lastErr = `HTTP ${res.status}`;
      } catch (err) {
        lastErr = err.message || 'Network error';
      }
    }
    if (md == null) throw new Error(lastErr || 'Failed to load README.md');
    container.innerHTML = renderMarkdown(md);
    state.readmeLoaded = true;
  } catch (err) {
    container.innerHTML = `
      <div class="banner banner-error">
        Could not load README (${escapeHtml(err.message)}).
        You can read it directly on
        <a href="${escapeHtml(githubUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>.
      </div>
    `;
  } finally {
    reloadBtn.disabled = false;
  }
}

function openHelpDialog() {
  $('help-dialog').showModal();
  loadReadme(false);
}

/* ---------- Event Wiring ---------- */

function initEvents() {
  // Generic modal close buttons
  document.querySelectorAll('dialog.modal').forEach((dlg) => {
    dlg.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => dlg.close());
    });
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  // Topbar
  const applyTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
    $('theme-toggle-btn').textContent = theme === 'dark' ? 'Light' : 'Dark';
  };
  const savedTheme = localStorage.getItem('aem-user-admin-theme')
    || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme(savedTheme);

  $('theme-toggle-btn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('aem-user-admin-theme', next);
    applyTheme(next);
  });

  $('auth-btn').addEventListener('click', openLoginDialog);

  $('log-toggle-btn').addEventListener('click', () => {
    $('log-panel').classList.toggle('hidden');
  });

  $('help-btn')?.addEventListener('click', openHelpDialog);
  $('help-reload-btn')?.addEventListener('click', () => loadReadme(true));

  $('clear-log-btn').addEventListener('click', () => {
    state.logs = [];
    renderLogs();
  });

  // Auth modal
  ['input', 'change'].forEach((evt) => {
    $('login-org-input')?.addEventListener(evt, renderTokenCommand);
    $('login-site-input')?.addEventListener(evt, renderTokenCommand);
  });
  $('copy-token-cmd-btn').addEventListener('click', async () => {
    if ($('copy-token-cmd-btn').disabled) return;
    const command = $('token-copy-command').textContent.trim();
    try {
      await navigator.clipboard.writeText(command);
      showToast('Terminal command copied — run it in Terminal, then paste the token into the Token box and click Save & Verify.', 'success');
    } catch {
      // Fallback for contexts where the async clipboard API is unavailable.
      const range = document.createRange();
      range.selectNodeContents($('token-copy-command'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const copied = document.execCommand('copy');
      selection.removeAllRanges();
      showToast(
        copied
          ? 'Terminal command copied — run it in Terminal, then paste the token into the Token box and click Save & Verify.'
          : 'Select the command text above and copy it manually (Cmd+C).',
        copied ? 'success' : 'info',
      );
    }
  });

  $('save-token-btn').addEventListener('click', async () => {
    const pasted = $('token-input').value.trim().replace(/^(?:bearer|token)\s+/i, '');
    if (!pasted) {
      showToast('The Token box is empty. Run the command in step 1, then paste with Cmd+V.', 'error');
      return;
    }
    const pastedExp = api.getTokenExpiry(pasted);
    if (pastedExp && pastedExp <= Math.floor(Date.now() / 1000)) {
      showToast(
        `This token expired ${new Date(pastedExp * 1000).toLocaleString()}. Run the command in step 1 — it will log you in again — then paste the new token.`,
        'error',
      );
      return;
    }
    api.setToken(pasted);
    // Carry the org/site entered in the dialog over to the main form if it's empty.
    const loginOrg = $('login-org-input').value.trim();
    if (!$('org-input').value.trim() && NAME_PATTERN.test(loginOrg)) {
      $('org-input').value = loginOrg;
      const loginSite = $('login-site-input').value.trim();
      if (NAME_PATTERN.test(loginSite)) $('site-input').value = loginSite;
    }
    const ok = await verifyProfile();
    $('auth-dialog').close();
    if (ok) {
      if ($('org-input').value.trim()) {
        showToast(`Logged in as ${state.profileEmail}.`, 'success');
        fetchUsers();
      } else {
        showToast(`Logged in as ${state.profileEmail}. Now enter an organization (e.g. scherneff) and click Fetch Users.`, 'success');
        showBanner('Logged in. Enter an organization (e.g. scherneff) and site (e.g. microsoft-surface), then click Fetch Users.', 'info');
        $('org-input').focus();
      }
    } else {
      showToast(
        pastedExp
          ? 'That token was not accepted. Run the command in step 1 again and paste the new token (Cmd+A, then Cmd+V).'
          : 'That doesn’t look like a token. Run the command in step 1, then paste with Cmd+A, Cmd+V.',
        'error',
      );
    }
  });

  $('clear-token-btn').addEventListener('click', () => {
    $('token-input').value = '';
    api.setToken('');
    verifyProfile();
    showToast('Token cleared.', 'info');
  });

  // Connection form
  $('connect-form').addEventListener('submit', (e) => {
    e.preventDefault();
    fetchUsers();
  });

  setupSiteCombo();

  // Populate the Site dropdown as soon as an organization is entered,
  // without waiting for Fetch Users.
  let sitesLoadTimer;
  $('org-input').addEventListener('input', () => {
    const org = $('org-input').value.trim();
    clearTimeout(sitesLoadTimer);
    if (!org) {
      state.sitesOrg = '';
      state.sites = [];
      return;
    }
    if (org === state.sitesOrg) return;
    sitesLoadTimer = setTimeout(() => loadSitesDatalist(org), 400);
  });

  $('add-user-btn')?.addEventListener('click', openAddUserModal);
  $('bulk-add-btn').addEventListener('click', openBulkAddModal);

  $('export-csv-btn').addEventListener('click', () => {
    const name = state.scope === 'site'
      ? `${state.org}-${state.site}-users.csv`
      : `${state.org}-org-users.csv`;
    downloadFile(name, usersToCsv(state.users), 'text/csv;charset=utf-8');
  });

  $('backup-json-btn').addEventListener('click', () => {
    const name = state.scope === 'site'
      ? `${state.org}-${state.site}-access-backup.json`
      : `${state.org}-org-users-backup.json`;
    const payload = state.scope === 'site' ? state.originalSiteAccess : state.users;
    downloadFile(name, JSON.stringify(payload, null, 2), 'application/json');
  });

  // Filters
  $('search-input').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderUsersTable();
  });

  $('domain-filter').addEventListener('change', (e) => {
    state.domainFilter = e.target.value;
    renderUsersTable();
  });

  $('role-filter').addEventListener('change', (e) => {
    state.roleFilter = e.target.value;
    renderUsersTable();
  });

  $('reset-filters-btn').addEventListener('click', () => {
    state.search = '';
    state.domainFilter = '';
    state.roleFilter = '';
    $('search-input').value = '';
    $('domain-filter').value = '';
    $('role-filter').value = '';
    renderUsersTable();
  });

  // Sorting
  document.querySelectorAll('.sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const col = btn.dataset.sort;
      if (state.sortBy === col) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortBy = col;
        state.sortDir = 'asc';
      }
      renderUsersTable();
    });
  });

  // Selection controls
  $('select-all-checkbox').addEventListener('change', (e) => {
    const visible = getFilteredUsers();
    visible.forEach((u) => {
      const key = u.email.toLowerCase();
      if (e.target.checked) state.selected.add(key);
      else state.selected.delete(key);
    });
    renderUsersTable();
  });

  $('select-filtered-btn').addEventListener('click', () => {
    getFilteredUsers().forEach((u) => state.selected.add(u.email.toLowerCase()));
    renderUsersTable();
  });

  const clearSelection = () => {
    state.selected.clear();
    state.lastCheckedEmail = null;
    renderUsersTable();
  };
  $('clear-selection-btn').addEventListener('click', clearSelection);
  $('bulk-clear-btn').addEventListener('click', clearSelection);

  $('bulk-invert-btn').addEventListener('click', () => {
    getFilteredUsers().forEach((u) => {
      const key = u.email.toLowerCase();
      if (state.selected.has(key)) state.selected.delete(key);
      else state.selected.add(key);
    });
    renderUsersTable();
  });

  // Bulk action buttons
  $('bulk-modify-btn').addEventListener('click', openBulkModifyModal);
  $('bulk-delete-btn').addEventListener('click', openBulkDeleteModal);
  $('bulk-export-btn').addEventListener('click', () => {
    const selected = getSelectedUsers();
    downloadFile(`${state.org}-${state.site || 'org'}-selected-users.csv`, usersToCsv(selected), 'text/csv;charset=utf-8');
  });

  // Single User Add events
  $('add-user-email')?.addEventListener('input', updateAddUserState);
  $('add-user-email')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !$('add-user-submit').disabled) {
      e.preventDefault();
      executeAddUser();
    }
  });
  $('add-user-submit')?.addEventListener('click', executeAddUser);

  // Bulk Add events
  $('bulk-add-input').addEventListener('input', updateBulkAddPreview);
  document.querySelectorAll('input[name="bulk-role-source"]').forEach((r) => {
    r.addEventListener('change', () => {
      state.bulkRoleSourcePinned = true;
      updateBulkAddPreview();
    });
  });
  document.querySelectorAll('input[name="conflict-mode"]').forEach((r) => {
    r.addEventListener('change', updateBulkAddPreview);
  });
  $('bulk-add-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    $('bulk-add-input').value = await file.text();
    e.target.value = '';
    updateBulkAddPreview();
  });
  $('bulk-add-submit').addEventListener('click', executeBulkAdd);

  // Bulk Modify events
  document.querySelectorAll('input[name="modify-mode"]').forEach((r) => {
    r.addEventListener('change', updateBulkModifyPreview);
  });
  $('bulk-modify-submit').addEventListener('click', executeBulkModify);

  // Bulk Delete events
  $('bulk-delete-confirm-input').addEventListener('input', (e) => {
    const expected = e.target.dataset.expected || 'DELETE';
    $('bulk-delete-submit').disabled = e.target.value.trim() !== expected;
  });
  $('bulk-delete-submit').addEventListener('click', executeBulkDelete);

  // Single Edit events
  $('edit-user-save-btn').addEventListener('click', saveSingleUser);
  $('edit-user-delete-btn').addEventListener('click', () => {
    const user = state.editingUser;
    if (!user) return;
    $('edit-user-dialog').close();
    state.selected.clear();
    state.selected.add(user.email.toLowerCase());
    renderUsersTable();
    openBulkDeleteModal();
  });
}

/* ---------- Boot ---------- */

// Re-check the token's expiry every minute and warn before/when it runs out.
function startExpiryWatcher() {
  let lastStatus = getTokenState().status;
  const announce = (status) => {
    if (status === 'expiring') {
      showBanner(`Your login expires in ${formatRemaining(getTokenState().remaining)}. Click "Login" and follow step 1 to refresh it.`, 'warn');
    } else if (status === 'expired') {
      showBanner('Your login has expired. Click "Login" and follow the steps to get a fresh token.', 'error');
    }
  };
  announce(lastStatus);
  setInterval(() => {
    const { status } = getTokenState();
    renderAuthStatus();
    if (status !== lastStatus) announce(status);
    lastStatus = status;
  }, 60 * 1000);
}

// Verify the profile (pasted token), then load users for ?org=/?site=.
async function init() {
  initEvents();
  renderAuthStatus();

  const params = new URLSearchParams(window.location.search);
  const org = params.get('org') || '';
  const site = params.get('site') || '';
  if (org) $('org-input').value = org;
  if (site) $('site-input').value = site;

  await verifyProfile();
  if (org) {
    await fetchUsers();
  } else if (getTokenState().status === 'none') {
    showBanner('Log in first: click "Login" and follow the steps to get your token.', 'info');
  }
  startExpiryWatcher();
}

init();
