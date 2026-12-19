#!/usr/bin/env node
/**
 * Zero-dependency local dev server + auth proxy for AEM User Admin.
 * - Serves index.html, styles.css, js/*
 * - Automatically reads/writes ~/.aem/ims-token.json
 * - Handles admin.hlx.page loopback login callback (/.aem/cli/login/ack)
 * - Proxies /api/* -> https://admin.hlx.page/* with x-auth-token
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 4100;
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const TOKEN_DIR = path.join(os.homedir(), '.aem');
const TOKEN_PATH = path.join(TOKEN_DIR, 'ims-token.json');
const ADMIN_ORIGIN = 'https://admin.hlx.page';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const pendingStates = new Set();

function readCachedToken() {
  try {
    const raw = fs.readFileSync(TOKEN_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const now = Math.floor(Date.now() / 1000);
    if (parsed.authToken && (!parsed.authTokenExpiry || parsed.authTokenExpiry > now + 60)) {
      return { token: parsed.authToken, expiresAt: parsed.authTokenExpiry || null };
    }
  } catch {
    // Missing or unreadable token
  }
  return { token: '', expiresAt: null };
}

function writeCachedToken(authToken) {
  fs.mkdirSync(TOKEN_DIR, { recursive: true });
  const expiresAt = Math.floor(Date.now() / 1000) + 86400;
  fs.writeFileSync(
    TOKEN_PATH,
    JSON.stringify({ authToken, authTokenExpiry: expiresAt }, null, 2),
    'utf8',
  );
  try {
    fs.chmodSync(TOKEN_PATH, 0o600);
  } catch {
    // Ignore on platforms that don't support chmod
  }
  return expiresAt;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function handleApiProxy(req, res, apiPath) {
  const { token } = readCachedToken();
  const targetUrl = `${ADMIN_ORIGIN}${apiPath}`;
  const headers = {};
  if (token) headers['x-auth-token'] = token;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];

  let body;
  if (!['GET', 'HEAD'].includes(req.method)) {
    const rawBody = await readRequestBody(req);
    if (rawBody) body = rawBody;
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
    });
    const text = await upstream.text();
    const resHeaders = {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    };
    const xError = upstream.headers.get('x-error');
    if (xError) resHeaders['x-error'] = xError;
    res.writeHead(upstream.status, resHeaders);
    res.end(text);
  } catch (err) {
    sendJson(res, 502, { message: `Proxy error: ${err.message}` });
  }
}

function serveStatic(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.resolve(ROOT_DIR, `.${relPath}`);
  if (!fullPath.startsWith(ROOT_DIR) || path.basename(fullPath) === 'server.js') {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const { pathname } = url;

  // Loopback callback from admin.hlx.page login confirmation page
  if (pathname === '/.aem/cli/login/ack') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'POST') {
      try {
        const body = JSON.parse(await readRequestBody(req));
        if (!pendingStates.has(body.state)) {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Invalid or expired login state');
          return;
        }
        pendingStates.delete(body.state);
        if (!body.authToken) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Missing authToken');
          return;
        }
        writeCachedToken(body.authToken);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad request');
      }
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><body><p>Login complete. You can close this tab.</p><script>window.close()</script></body></html>');
    return;
  }

  // Local auth status
  if (pathname === '/local-auth/status' && req.method === 'GET') {
    const { token, expiresAt } = readCachedToken();
    sendJson(res, 200, {
      mode: 'local-proxy',
      authenticated: Boolean(token),
      expiresAt,
    });
    return;
  }

  // Start loopback login flow
  if (pathname === '/local-auth/login' && req.method === 'POST') {
    let body = {};
    try {
      body = JSON.parse(await readRequestBody(req) || '{}');
    } catch {
      body = {};
    }
    const org = (body.org || '').trim();
    const site = (body.site || '').trim();
    const state = crypto.randomUUID();
    pendingStates.add(state);
    setTimeout(() => pendingStates.delete(state), 5 * 60 * 1000);

    const redirectUri = `http://localhost:${PORT}/.aem/cli/login/ack`;
    const loginPath = org && site
      ? `/login/${encodeURIComponent(org)}/${encodeURIComponent(site)}/main`
      : (org ? `/login/${encodeURIComponent(org)}` : '/login');

    const loginUrl = `${ADMIN_ORIGIN}${loginPath}?client_id=aem-cli&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&selectAccount=true`;
    sendJson(res, 200, { loginUrl });
    return;
  }

  // Proxy /api/* -> https://admin.hlx.page/*
  if (pathname.startsWith('/api/')) {
    const apiPath = pathname.slice(4) + url.search;
    await handleApiProxy(req, res, apiPath);
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, '127.0.0.1', () => {
  const { token } = readCachedToken();
  console.log(`AEM User Admin running at http://localhost:${PORT}`);
  console.log(`Cached token (~/.aem/ims-token.json): ${token ? 'found' : 'not found (sign in via UI)'}`);
});
