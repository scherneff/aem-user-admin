/**
 * Pure browser fetch client for AEM Edge Delivery Services Admin API (admin.hlx.page).
 * Supports both:
 *  - x-auth-token header (from ~/.aem/ims-token.json or API key)
 *  - Browser session cookies (credentials: 'include') when hosted on *.aem.live / *.aem.page
 */

const ADMIN_ORIGIN = 'https://admin.hlx.page';
const TOKEN_STORAGE_KEY = 'aem-user-admin-token';
const SIDEKICK_ID = 'igkmdomcgoebiipaifhmpfjhbjccggml';

export class AdminApiClient {
  constructor({ onLog } = {}) {
    this.onLog = onLog || (() => {});
    this.token = sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
    this.localProxy = false;
  }

  async detectLocalProxy() {
    try {
      const res = await fetch('/local-auth/status');
      if (res.ok) {
        const data = await res.json();
        if (data?.mode === 'local-proxy') {
          this.localProxy = true;
          return data;
        }
      }
    } catch {
      // Static hosting without local proxy
    }
    this.localProxy = false;
    return null;
  }

  async startLocalLogin(org, site) {
    const res = await fetch('/local-auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ org, site }),
    });
    if (!res.ok) throw new Error(`Failed to start local login (HTTP ${res.status})`);
    return res.json();
  }

  setToken(token) {
    this.token = (token || '').trim();
    if (this.token) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, this.token);
    } else {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  }

  getToken() {
    return this.token;
  }

  hasToken() {
    return Boolean(this.token);
  }

  async request(method, path, { body } = {}) {
    const url = this.localProxy ? `/api${path}` : `${ADMIN_ORIGIN}${path}`;
    const headers = {};
    if (!this.localProxy && this.token) {
      headers['x-auth-token'] = this.token;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const startedAt = performance.now();
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: this.localProxy ? 'same-origin' : (this.token ? 'omit' : 'include'),
      });
    } catch (networkErr) {
      const durationMs = Math.round(performance.now() - startedAt);
      this.onLog({
        time: new Date(),
        method,
        url,
        status: 0,
        ok: false,
        durationMs,
        error: networkErr.message || 'Network / CORS error',
      });
      throw new Error(
        `Network or CORS error calling ${method} ${path}. `
        + 'If running locally without an x-auth-token, click "Auth" and paste a token.',
      );
    }

    const durationMs = Math.round(performance.now() - startedAt);
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    const xError = res.headers.get('x-error') || '';
    const errorMessage = !res.ok
      ? (xError || (typeof data === 'object' && data?.message) || `HTTP ${res.status}`)
      : '';

    this.onLog({
      time: new Date(),
      method,
      url,
      status: res.status,
      ok: res.ok,
      durationMs,
      error: errorMessage,
    });

    return {
      ok: res.ok,
      status: res.status,
      data,
      error: errorMessage,
    };
  }

  async getProfile(org, site) {
    if (org && site) {
      return this.request('GET', `/profile/${encodeURIComponent(org)}/${encodeURIComponent(site)}`);
    }
    return this.request('GET', '/profile');
  }

  async listSites(org) {
    return this.request('GET', `/config/${encodeURIComponent(org)}/sites.json`);
  }

  async getSiteAccess(org, site) {
    const res = await this.request(
      'GET',
      `/config/${encodeURIComponent(org)}/sites/${encodeURIComponent(site)}/access.json`,
    );
    if (res.status === 404) {
      return {
        ok: true,
        status: 404,
        data: { admin: { role: {}, requireAuth: 'auto' } },
        error: '',
      };
    }
    return res;
  }

  async updateSiteAccess(org, site, accessConfig) {
    return this.request(
      'POST',
      `/config/${encodeURIComponent(org)}/sites/${encodeURIComponent(site)}/access.json`,
      { body: accessConfig },
    );
  }

  async getOrgUsers(org) {
    return this.request('GET', `/config/${encodeURIComponent(org)}/users.json`);
  }

  async addOrgUser(org, user) {
    return this.request('POST', `/config/${encodeURIComponent(org)}/users.json`, {
      body: { email: user.email, roles: user.roles },
    });
  }

  async updateOrgUser(org, user) {
    return this.request(
      'POST',
      `/config/${encodeURIComponent(org)}/users/${encodeURIComponent(user.id)}.json`,
      { body: { email: user.email, roles: user.roles, id: user.id } },
    );
  }

  async deleteOrgUser(org, userId) {
    return this.request(
      'DELETE',
      `/config/${encodeURIComponent(org)}/users/${encodeURIComponent(userId)}.json`,
    );
  }

  getLoginUrl(org, site) {
    const ext = `extensionId=${encodeURIComponent(localStorage.getItem('aem-sidekick-id')?.trim() || SIDEKICK_ID)}`;
    if (org && site) {
      return `${ADMIN_ORIGIN}/login/${encodeURIComponent(org)}/${encodeURIComponent(site)}/main?${ext}&selectAccount=true`;
    }
    if (org) {
      return `${ADMIN_ORIGIN}/login/${encodeURIComponent(org)}?${ext}&selectAccount=true`;
    }
    return `${ADMIN_ORIGIN}/login?${ext}&selectAccount=true`;
  }
}
