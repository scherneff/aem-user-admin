# AEM User Admin

A static, zero-build, browser-only web UI for managing **AEM Edge Delivery Services** users at both the **site** (`access.json`) and **organization** (`users.json`) level — with full support for **bulk add**, **bulk role modification**, and **bulk delete**.

## Features

- **Site & Organization Scopes**
  - Manage site-level users via `GET/POST https://admin.hlx.page/config/{org}/sites/{site}/access.json` (single atomic update for bulk operations).
  - Manage organization-level users via `GET/POST/DELETE https://admin.hlx.page/config/{org}/users.json` (sequential execution with live progress bar).
  - View read-only inherited organization users when inspecting a site.
- **Smart Filtering & Multi-Select**
  - Filter by search query, **domain** (auto-grouped with counts, e.g. `@microsoft.com (23)`), or **role**.
  - One-click **Select All Visible**, **Invert**, and **Shift+Click** range selection.
- **Add & Bulk Add Users**
  - Click **+ Add User** to manually enter a single email, wildcard domain (`*@example.com`), or IMS group (`ORG_ID/group`) and pick roles.
  - Click **+ Bulk Add** to paste newline-, comma-, or semicolon-separated lists or `email, role1;role2` CSV rows, or import `.csv` / `.txt` files directly.
  - Live validation and conflict handling (**Skip existing**, **Merge roles**, or **Replace roles**).
- **Bulk Modify Roles**
  - **Add**, **Remove**, or **Replace** roles across any number of selected users.
  - Live before → after diff preview and zero-role guard.
- **Bulk Delete**
  - Safety warnings if you are about to remove yourself or the last `admin`.
  - Explicit confirmation required before calling the API.
- **CSV Export & JSON Backup**
  - Export all or selected users as CSV (`email,roles`) or download a raw JSON backup before making large changes.
- **Built-in API Request Log**
  - Inspect every `admin.hlx.page` request, HTTP status, latency, and `x-error` header.

## How to sign in

Open the app with your organization and site, for example:

```
https://main--aem-user-admin--scherneff.aem.live/index.html?org=scherneff&site=microsoft-surface
```

1. **Get your token.** Click **Login**, enter your **Organization** (required) and **Site** (optional), then click **Copy command** and run it in Terminal. Or run it directly:
   ```bash
   curl -fsSL --compressed https://main--aem-user-admin--scherneff.aem.live/get-token.js | node - scherneff microsoft-surface
   ```
   - If you already have a valid token (in `~/.aem/ims-token.json`), it's copied to your clipboard right away.
   - If you don't have one yet, or it expires within 30 minutes, your browser opens a login page first. Sign in, then click **Send** on the Adobe confirmation page (that page is shown by `admin.hlx.page` to pass the token to the terminal) — the new token is saved, copied, and the terminal comes back to the front automatically. If the browser then shows "This site can't be reached" for localhost, ignore it and close that tab; the token already arrived.
   - Needs Node.js. The org/site are only used for the login page. Without a site you sign in with Adobe ID; add the site if your project uses Google or Microsoft sign-in.
2. **Paste the token into the Token box.** In the Login dialog, click in the Token box, press **Cmd+A** (selects any existing text), then **Cmd+V**.
3. **Save & Verify.** A green dot with your name at the top means it worked. The name badge shows how long the login has left.
4. Click **Fetch Users** if the list is empty. Check Organization and Site are exactly right (e.g. `scherneff` / `microsoft-surface`) — a wrong pair shows `404 config for site not found` in the API Log.

Notes:

- The token is stored only in that browser tab; open a new tab and you paste it again.
- Tokens last about 24 hours. The app checks every minute: the dot turns orange and a banner appears 30 minutes before expiry, and red when it has expired. Then repeat steps 1–3.
- To force a fresh login (e.g. to test it), add `--refresh` before the org/site:
  ```bash
  curl -fsSL --compressed https://main--aem-user-admin--scherneff.aem.live/get-token.js | node - --refresh scherneff microsoft-surface
  ```
  This ignores the cached token in `~/.aem/ims-token.json` and opens the browser login, then saves and copies the new token.

## Project Structure

```
aem-user-admin/
├── index.html      # App shell and modals
├── styles.css      # Styling (no external dependencies)
├── get-token.js    # Terminal helper: copies a valid token, logs in first if missing/expired
├── js/
│   ├── api.js      # admin.hlx.page fetch client (pasted token auth)
│   ├── roles.js    # Official 8 roles, CSV/bulk parsing, access.json helpers
│   └── app.js      # UI state, filtering, selection, bulk workflows
└── README.md
```
