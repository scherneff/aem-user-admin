/**
 * Official AEM Edge Delivery Services Admin API roles and user-identifier helpers.
 * Reference: https://www.aem.live/docs/authentication-setup-authoring#admin-roles
 */

export const ROLES = [
  {
    id: 'admin',
    label: 'admin',
    description: 'Full administrative permissions across the site or organization.',
    color: 'role-admin',
  },
  {
    id: 'publish',
    label: 'publish',
    description: 'Author permissions plus publish/unpublish to live.',
    color: 'role-publish',
  },
  {
    id: 'author',
    label: 'author',
    description: 'Basic author permissions plus snapshots, jobs, logs, and forced preview deletes.',
    color: 'role-author',
  },
  {
    id: 'basic_publish',
    label: 'basic_publish',
    description: 'Basic contributor who can preview and publish to live.',
    color: 'role-basic-publish',
  },
  {
    id: 'basic_author',
    label: 'basic_author',
    description: 'Basic contributor who can preview and manage cache/index (no live publish).',
    color: 'role-basic-author',
  },
  {
    id: 'develop',
    label: 'develop',
    description: 'Basic author permissions plus code deployment and sync.',
    color: 'role-develop',
  },
  {
    id: 'config_admin',
    label: 'config_admin',
    description: 'Full read and write access to site/org configuration.',
    color: 'role-config-admin',
  },
  {
    id: 'config',
    label: 'config',
    description: 'Read-only access to configuration (secrets redacted).',
    color: 'role-config',
  },
];

export const ROLE_MAP = Object.fromEntries(ROLES.map((r) => [r.id, r]));
export const VALID_ROLE_IDS = new Set(ROLES.map((r) => r.id));

const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const WILDCARD_EMAIL_PATTERN = /^\*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IMS_GROUP_PATTERN = /^([a-f0-9]{24})(?:@adobeorg)?\s*\/\s*(.+)$/i;

export function normalizeIdentifier(value) {
  const trimmed = String(value || '').trim();
  const match = trimmed.match(IMS_GROUP_PATTERN);
  if (match) return `${match[1]}/${match[2].trim()}`;
  return trimmed.toLowerCase();
}

export function isValidIdentifier(value) {
  const trimmed = String(value || '').trim();
  return EMAIL_PATTERN.test(trimmed)
    || WILDCARD_EMAIL_PATTERN.test(trimmed)
    || IMS_GROUP_PATTERN.test(trimmed);
}

export function extractDomain(email) {
  const str = String(email || '');
  const atIndex = str.lastIndexOf('@');
  if (atIndex !== -1) return `@${str.slice(atIndex + 1).toLowerCase()}`;
  if (IMS_GROUP_PATTERN.test(str)) return 'IMS Group';
  return 'Other';
}

/**
 * Convert site access.json into a flat array of { email, roles }.
 */
export function parseUsersFromAccessConfig(config) {
  const map = new Map();
  const roleMap = config?.admin?.role || {};
  Object.entries(roleMap).forEach(([role, emails]) => {
    (emails || []).forEach((email) => {
      const key = email.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { email, roles: [] });
      }
      const entry = map.get(key);
      if (!entry.roles.includes(role)) {
        entry.roles.push(role);
      }
    });
  });
  return [...map.values()];
}

/**
 * Rebuild site access.json from originalAccess + flat user array.
 * Preserves any other properties on originalAccess and originalAccess.admin.
 */
export function buildAccessConfig(originalAccess, users) {
  const roleMap = {};
  users.forEach((user) => {
    user.roles.forEach((role) => {
      if (!roleMap[role]) roleMap[role] = [];
      if (!roleMap[role].includes(user.email)) {
        roleMap[role].push(user.email);
      }
    });
  });

  return {
    ...(originalAccess || {}),
    admin: {
      ...(originalAccess?.admin || {}),
      role: roleMap,
      requireAuth: originalAccess?.admin?.requireAuth || 'auto',
    },
  };
}

/**
 * Parse bulk-add input (plain email lists, comma/semicolon-separated, or CSV with roles).
 * Supports:
 *   user@example.com
 *   user1@example.com, user2@example.com
 *   user@example.com, publish;author
 *   user@example.com, "admin,publish"
 */
export function parseBulkInput(rawText, defaultRoles = []) {
  const lines = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const results = [];
  const seen = new Set();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // Skip CSV header row if present
    if (i === 0 && /^"?email"?\s*(,|;|\t|$)/i.test(line)) {
      // eslint-disable-next-line no-continue
      continue;
    }

    // Check if line looks like CSV with explicit roles: "email, role1;role2" or "email\trole1,role2"
    const csvMatch = line.match(/^"?([^",;\t\s]+@[^",;\t\s]+|[a-f0-9]{24}(?:@adobeorg)?\/[^",;\t]+)"?\s*[,;\t]\s*"?([^"]+)"?$/i);
    if (csvMatch) {
      const candidateEmail = normalizeIdentifier(csvMatch[1]);
      const rawRoleTokens = csvMatch[2]
        .split(/[,;|\s]+/)
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean);

      // Distinguish "email1, email2" from "email1, publish;author"
      const looksLikeEmails = rawRoleTokens.some((tok) => tok.includes('@'));
      if (!looksLikeEmails) {
        const validRoles = rawRoleTokens.filter((r) => VALID_ROLE_IDS.has(r));
        const invalidRoles = rawRoleTokens.filter((r) => !VALID_ROLE_IDS.has(r));
        if (!seen.has(candidateEmail)) {
          seen.add(candidateEmail);
          results.push({
            email: candidateEmail,
            roles: validRoles.length ? validRoles : [...defaultRoles],
            explicitRoles: validRoles.length ? validRoles : null,
            valid: isValidIdentifier(candidateEmail) && invalidRoles.length === 0,
            error: !isValidIdentifier(candidateEmail)
              ? 'Invalid email or IMS group'
              : (invalidRoles.length ? `Unknown role(s): ${invalidRoles.join(', ')}` : null),
          });
        }
        // eslint-disable-next-line no-continue
        continue;
      }
    }

    // Otherwise split line into individual identifiers by comma, semicolon, tab, or whitespace
    const tokens = line.split(/[,;\t\s]+/).map((t) => t.trim().replace(/^"+|"+$/g, '')).filter(Boolean);
    tokens.forEach((tok) => {
      const id = normalizeIdentifier(tok);
      if (seen.has(id)) return;
      seen.add(id);
      const valid = isValidIdentifier(id);
      results.push({
        email: id,
        roles: [...defaultRoles],
        explicitRoles: null,
        valid,
        error: valid ? null : 'Invalid email or IMS group',
      });
    });
  }

  return results;
}

export function usersToCsv(users) {
  const header = 'email,roles';
  const rows = [...users]
    .sort((a, b) => a.email.localeCompare(b.email))
    .map((u) => {
      const escapedEmail = u.email.includes(',') ? `"${u.email}"` : u.email;
      const roles = (u.roles || []).join(';');
      return `${escapedEmail},${roles}`;
    });
  return [header, ...rows].join('\n');
}
