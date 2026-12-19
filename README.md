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
- **Bulk Add Users**
  - Paste newline-, comma-, or semicolon-separated emails, wildcard domains (`*@example.com`), IMS groups (`ORG_ID/group`), or `email, role1;role2` CSV rows.
  - Import `.csv` / `.txt` files directly.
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

1. **Copy your token.** In Terminal, run (or click **Copy command** in the Login dialog, then paste into Terminal):
   ```bash
   node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.HOME+'/.aem/ims-token.json')).authToken)" | pbcopy
   ```
2. **Paste it.** Click **Login**, click in the Token box, press **Cmd+A** (selects any existing text), then **Cmd+V**.
3. **Save & Verify.** A green dot with your name at the top means it worked.
4. Click **Fetch Users** if the list is empty. Check Organization and Site are exactly right (e.g. `scherneff` / `microsoft-surface`) — a wrong pair shows `404 config for site not found` in the API Log.

Notes:

- The token is stored only in that browser tab; open a new tab and you paste it again.
- Tokens expire after about 24 hours. If the dot turns red, copy a fresh token and repeat step 2 — Cmd+A matters: without it, the new paste is added to the old token and sign-in fails.

## Project Structure

```
aem-user-admin/
├── index.html      # App shell and modals
├── styles.css      # Styling (no external dependencies)
├── js/
│   ├── api.js      # admin.hlx.page fetch client (pasted token auth)
│   ├── roles.js    # Official 8 roles, CSV/bulk parsing, access.json helpers
│   └── app.js      # UI state, filtering, selection, bulk workflows
└── README.md
```
