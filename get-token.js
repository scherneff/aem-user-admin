#!/usr/bin/env node
/**
 * AEM User Admin token helper.
 *
 * Copies a valid admin.hlx.page token to the clipboard. If the cached token
 * (~/.aem/ims-token.json) is missing or expires within 30 minutes, it opens a
 * browser login first, saves the new token, then copies it.
 *
 * Usage (site is optional):
 *   curl -fsSL --compressed https://main--aem-user-admin--scherneff.aem.live/get-token.js | node - <org> [site]
 *   node get-token.js <org> [site]
 *
 * Add --refresh to ignore the cached token and log in again (useful for
 * testing the login flow, and it leaves a fresh valid token behind).
 *
 * With a site, the login page picks the right sign-in provider for that site.
 * Without one, it signs in with Adobe ID.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execSync, spawnSync } = require('child_process');

const args = process.argv.slice(2);
const forceLogin = args.some((a) => a === '--refresh' || a === '--force-login' || a === '-f');
const [org, site] = args.filter((a) => !a.startsWith('-'));
const TOKEN_PATH = path.join(os.homedir(), '.aem', 'ims-token.json');
const MIN_REMAINING_SEC = 30 * 60;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

function jwtExpiry(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(payload, 'base64').toString('utf8')).exp || 0;
  } catch {
    return 0;
  }
}

function readCachedToken() {
  try {
    const data = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
    if (!data.authToken) return null;
    return { token: data.authToken, exp: jwtExpiry(data.authToken) || data.authTokenExpiry || 0 };
  } catch {
    return null;
  }
}

function describeExpiry(exp) {
  const secs = exp - Math.floor(Date.now() / 1000);
  const hours = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  return `${new Date(exp * 1000).toLocaleString()} (in ${hours}h ${mins}m)`;
}

function copyToClipboard(text) {
  const candidates = process.platform === 'darwin'
    ? [['pbcopy', []]]
    : process.platform === 'win32'
      ? [['clip', []]]
      : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
  return candidates.some(([cmd, args]) => {
    const result = spawnSync(cmd, args, { input: text });
    return !result.error && result.status === 0;
  });
}

const TERMINAL_APPS = {
  Apple_Terminal: 'Terminal',
  'iTerm.app': 'iTerm',
  WezTerm: 'WezTerm',
  ghostty: 'Ghostty',
  WarpTerminal: 'Warp',
  vscode: 'Visual Studio Code',
  'vscode-insiders': 'Visual Studio Code - Insiders',
  Cursor: 'Cursor',
  Hyper: 'Hyper',
  kitty: 'kitty',
  Alacritty: 'Alacritty',
  Tabby: 'Tabby',
};

const TERMINAL_COMMS = {
  Terminal: 'Terminal',
  iTerm2: 'iTerm',
  WezTerm: 'WezTerm',
  ghostty: 'Ghostty',
  Warp: 'Warp',
  Code: 'Visual Studio Code',
  Cursor: 'Cursor',
  Hyper: 'Hyper',
  kitty: 'kitty',
  Alacritty: 'Alacritty',
  Tabby: 'Tabby',
};

function detectTerminalApp() {
  if (process.env.AEM_TERMINAL_APP) return process.env.AEM_TERMINAL_APP;
  if (TERMINAL_APPS[process.env.TERM_PROGRAM]) return TERMINAL_APPS[process.env.TERM_PROGRAM];
  // Fall back to walking the parent processes (covers terminals that don't set
  // TERM_PROGRAM, and wrappers such as `npx`/`npm` that sit between us and the app).
  try {
    let pid = process.ppid;
    for (let i = 0; i < 10 && pid > 1; i += 1) {
      const out = execSync(`ps -o ppid=,comm= -p ${pid}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      const match = out.match(/^(\d+)\s+(.*)$/);
      if (!match) break;
      const app = TERMINAL_COMMS[path.basename(match[2])];
      if (app) return app;
      pid = Number(match[1]);
    }
  } catch { /* best effort */ }
  return null;
}

function activateTerminal() {
  // Ring the terminal bell, then bring the terminal app to the front (macOS),
  // so the "token copied" message is visible right after the login completes.
  try { process.stdout.write('\x07'); } catch { /* ignore */ }
  if (process.platform !== 'darwin') return;
  const app = detectTerminalApp();
  if (!app) return;
  const script = `tell application ${JSON.stringify(app)} to activate`;
  const result = spawnSync('osascript', ['-e', script], { stdio: 'ignore', timeout: 2000 });
  if (result.error || result.status !== 0) {
    spawnSync('open', ['-a', app], { stdio: 'ignore', timeout: 2000 });
  }
}

function finish(token, exp, fresh) {
  if (copyToClipboard(token)) {
    console.log(`\n✅ ${fresh ? 'Logged in. ' : ''}Token copied to your clipboard.`);
  } else {
    console.log('\n⚠️  Could not copy to the clipboard automatically. Copy this token:\n');
    console.log(token);
  }
  if (exp) console.log(`   Expires: ${describeExpiry(exp)}`);
  if (fresh) console.log('   (If a browser tab says "This site can\'t be reached" for localhost, ignore it and close the tab — the token arrived safely.)');
  console.log('\nNext: go back to AEM User Admin and, in the Login dialog:');
  console.log('  1. Click in the Token box and paste the token (Cmd+A, then Cmd+V).');
  console.log('  2. Click Save & Verify.\n');
  process.exit(0);
}

function login() {
  if (!org) {
    console.error('\n❌ No valid token found, and a login needs your organization (site is optional).');
    console.error('   Run the command again with it, for example:');
    console.error('   curl -fsSL --compressed https://main--aem-user-admin--scherneff.aem.live/get-token.js | node - scherneff microsoft-surface\n');
    process.exit(1);
  }

  const state = crypto.randomUUID();
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html', connection: 'close' });
      res.end('<html><body><p>Login complete. You can close this tab.</p><script>window.close()</script></body></html>');
      return;
    }

    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        res.writeHead(400);
        res.end('Bad request');
        return;
      }
      if (parsed.state !== state) {
        res.writeHead(403);
        res.end('State mismatch');
        return;
      }
      if (!parsed.authToken) {
        res.writeHead(400);
        res.end('No token');
        console.error('\n❌ Login finished but no token was returned. Please run the command again.\n');
        activateTerminal();
        process.exit(1);
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('OK');

      const exp = jwtExpiry(parsed.authToken) || Math.floor(Date.now() / 1000) + 86400;
      fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
      fs.writeFileSync(TOKEN_PATH, JSON.stringify({ authToken: parsed.authToken, authTokenExpiry: exp }, null, 2));
      try { fs.chmodSync(TOKEN_PATH, 0o600); } catch { /* best effort */ }
      activateTerminal();
      // Keep the local server up briefly so the browser's follow-up GET can
      // show the "Login complete" page instead of a connection error. Do not
      // wait for server.close(): browsers can hold keep-alive connections open,
      // which would leave the terminal stuck on "Waiting for login".
      setTimeout(() => finish(parsed.authToken, exp, true), 1000);
    });
  });

  server.listen(0, () => {
    const { port } = server.address();
    const redirectUri = `http://localhost:${port}/.aem/cli/login/ack`;
    const params = `client_id=aem-cli&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&selectAccount=true`;
    // Org + site lets admin.hlx.page pick the site's sign-in provider; an org on
    // its own has no single provider, so fall back to Adobe ID sign-in.
    const loginUrl = site
      ? `https://admin.hlx.page/login/${encodeURIComponent(org)}/${encodeURIComponent(site)}/main?${params}`
      : `https://admin.hlx.page/auth/adobe?${params}`;

    console.log(`\n🔐 Opening your browser to log in${site ? '' : ' with Adobe ID'}…`);
    console.log('   Sign in, then click "Send" on the Adobe confirmation page to hand the token to this terminal.');
    console.log('   If the browser then says "This site can\'t be reached" for localhost, ignore it and close that tab.');
    console.log('   The terminal comes back to the front automatically once the token arrives.\n');
    try {
      const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
      execSync(`${opener} "${loginUrl}"`, { stdio: 'ignore' });
    } catch {
      console.log('   Could not open the browser. Open this URL manually:\n');
      console.log(`   ${loginUrl}\n`);
    }
    console.log('   Waiting for login (up to 5 minutes)…');
  });

  setTimeout(() => {
    console.error('\n❌ Login timed out after 5 minutes. Run the command again when ready.\n');
    activateTerminal();
    process.exit(1);
  }, LOGIN_TIMEOUT_MS).unref();
}

const cached = forceLogin ? null : readCachedToken();
const now = Math.floor(Date.now() / 1000);

if (cached && cached.exp - now > MIN_REMAINING_SEC) {
  finish(cached.token, cached.exp, false);
} else {
  if (forceLogin) {
    console.log('\nRefreshing: ignoring the saved token and logging in again.');
  } else if (!cached) {
    console.log('\nNo saved token found — you need to log in once.');
  } else if (cached.exp <= now) {
    console.log('\nYour saved token has expired — logging in again.');
  } else {
    console.log('\nYour saved token expires in under 30 minutes — logging in again for a fresh one.');
  }
  login();
}
