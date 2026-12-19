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

## Running Locally

Because this is a pure static ES-module app with zero dependencies, serve it with any static HTTP server:

```bash
cd ~/Documents/aem-user-admin
npx -y serve -l 3000 .
# or: python3 -m http.server 3000
```

Then open:

```
http://localhost:3000/?org=scherneff&site=microsoft-surface
```

## Authentication

Click **Auth** in the top-right corner:

1. **`x-auth-token` / API Key (recommended for `localhost` or custom domains):**
   - Stored in `sessionStorage` for the current browser tab only.
   - If you already authenticated via the AEM CLI / ops skill, copy your cached token on macOS with:
     ```bash
     node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.HOME+'/.aem/ims-token.json')).authToken)" | pbcopy
     ```
2. **Browser Session Cookie:**
   - When hosted on an `*.aem.live` or `*.aem.page` domain, leave the token blank and use the **Open admin.hlx.page Login Popup** button.

## Project Structure

```
aem-user-admin/
├── index.html      # App shell and modals
├── styles.css      # Styling (no external dependencies)
├── js/
│   ├── api.js      # admin.hlx.page fetch client (token + cookie auth)
│   ├── roles.js    # Official 8 roles, CSV/bulk parsing, access.json helpers
│   └── app.js      # UI state, filtering, selection, bulk workflows
└── README.md
```
