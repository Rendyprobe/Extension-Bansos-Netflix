import { neon } from '@neondatabase/serverless';
import bcrypt from 'bcryptjs';

const encoder = new TextEncoder();
const DEFAULT_ALLOWED_ORIGINS = [
  'https://bansos-netflix-admin.pages.dev',
  'https://bansosnetflix.my.id',
  'https://www.bansosnetflix.my.id',
];
const DUMMY_BCRYPT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const LOGIN_RATE_LIMIT = { maxAttempts: 10, windowMs: 60_000, maxTrackedIps: 1000 };
const loginAttempts = new Map();

function isAllowedOrigin(origin, env) {
  if (!origin) return false;
  if (DEFAULT_ALLOWED_ORIGINS.includes(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  if (/^(chrome|moz|edge)-extension:\/\/[a-z0-9-]+$/i.test(origin)) return true;

  if (env?.ALLOWED_ORIGINS) {
    const custom = env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
    if (custom.includes(origin)) return true;
  }
  return false;
}

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const headers = {
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Vary': 'Origin',
  };
  if (origin && isAllowedOrigin(origin, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function json(data, status = 200, corsHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Pragma': 'no-cache',
    },
  });
}

function base64UrlEncode(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function base64UrlDecode(value) {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function importJwtKey(secret) {
  if (!secret || typeof secret !== 'string' || secret.length < 16) {
    throw new Error('JWT_SECRET is not properly configured');
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

async function createToken(payload, secret) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + (7 * 24 * 60 * 60),
  }));
  const content = `${header}.${body}`;
  const signature = await crypto.subtle.sign(
    'HMAC',
    await importJwtKey(secret),
    encoder.encode(content),
  );
  return `${content}.${base64UrlEncode(signature)}`;
}

async function verifyToken(request, secret) {
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token');

  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
  if (header.alg !== 'HS256' || (header.typ && header.typ !== 'JWT')) {
    throw new Error('Unsupported token algorithm');
  }

  const valid = await crypto.subtle.verify(
    'HMAC',
    await importJwtKey(secret),
    base64UrlDecode(parts[2]),
    encoder.encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new Error('Invalid token');

  const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1])));
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('Expired token');
  }
  if (!Number.isInteger(payload.id) || payload.id <= 0) {
    throw new Error('Invalid token subject');
  }
  return payload;
}

async function readBody(request) {
  try {
    const data = await request.json();
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function requireAdmin(user, corsHeaders) {
  if (user.role !== 'admin') {
    return json({ message: 'Admin access required' }, 403, corsHeaders);
  }
  return null;
}

function isLoginRateLimited(request) {
  const ip = request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'unknown';
  const now = Date.now();
  const entry = loginAttempts.get(ip);

  if (!entry || now - entry.windowStart > LOGIN_RATE_LIMIT.windowMs) {
    if (loginAttempts.size >= LOGIN_RATE_LIMIT.maxTrackedIps) {
      loginAttempts.clear();
    }
    loginAttempts.set(ip, { count: 1, windowStart: now });
    return false;
  }

  entry.count += 1;
  return entry.count > LOGIN_RATE_LIMIT.maxAttempts;
}

function isValidFilename(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 255) return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  return true;
}

async function handleLogin(request, sql, env, corsHeaders) {
  if (isLoginRateLimited(request)) {
    return json({ message: 'Too many login attempts. Please try again later.' }, 429, corsHeaders);
  }

  const { username, password } = await readBody(request);
  if (typeof username !== 'string' || typeof password !== 'string') {
    return json({ message: 'Username and password required' }, 400, corsHeaders);
  }

  const normalizedUsername = username.trim();
  if (!normalizedUsername || !password || normalizedUsername.length > 50 || password.length > 128) {
    return json({ message: 'Invalid credentials' }, 401, corsHeaders);
  }

  const rows = await sql.query(
    'SELECT * FROM users WHERE username = $1 AND is_active = true LIMIT 1',
    [normalizedUsername],
  );
  const user = rows[0];
  const passwordValid = user
    ? await bcrypt.compare(password, user.password_hash)
    : await bcrypt.compare(password, DUMMY_BCRYPT_HASH).then(() => false);

  if (!user || !passwordValid) {
    return json({ message: 'Invalid credentials' }, 401, corsHeaders);
  }

  const publicUser = { id: user.id, username: user.username, role: user.role };
  const token = await createToken(publicUser, env.JWT_SECRET);
  return json({ token, user: publicUser }, 200, corsHeaders);
}

async function handleRequest(request, env, corsHeaders) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const sql = neon(env.DATABASE_URL);

  if (request.method === 'GET' && path === '/health') {
    const rows = await sql.query('SELECT NOW() AS now');
    return json({ status: 'OK', database: 'connected', timestamp: rows[0].now }, 200, corsHeaders);
  }

  if (request.method === 'POST' && path === '/api/auth/login') {
    return handleLogin(request, sql, env, corsHeaders);
  }

  let tokenUser;
  try {
    tokenUser = await verifyToken(request, env.JWT_SECRET);
  } catch {
    return json({ message: 'Invalid or expired token' }, 401, corsHeaders);
  }

  // Verify user is still active in DB and use authoritative role
  const activeRows = await sql.query(
    'SELECT id, username, role, created_at FROM users WHERE id = $1 AND is_active = true LIMIT 1',
    [tokenUser.id],
  );
  const user = activeRows[0];
  if (!user) {
    return json({ message: 'Invalid or expired token' }, 401, corsHeaders);
  }

  if (request.method === 'GET' && path === '/api/auth/me') {
    return json(user, 200, corsHeaders);
  }

  if (request.method === 'GET' && path === '/api/bahan') {
    const rows = await sql.query(`
      SELECT id, filename, uploaded_by, upload_date, updated_at
      FROM bahan_txt
      WHERE is_active = true
      ORDER BY upload_date DESC
    `);
    return json(rows, 200, corsHeaders);
  }

  const bahanMatch = path.match(/^\/api\/bahan\/(\d+)$/);
  if (request.method === 'GET' && bahanMatch) {
    const rows = await sql.query(
      `SELECT id, filename, content, uploaded_by, upload_date, updated_at
       FROM bahan_txt WHERE id = $1 AND is_active = true`,
      [Number(bahanMatch[1])],
    );
    return rows[0]
      ? json(rows[0], 200, corsHeaders)
      : json({ message: 'Bahan not found' }, 404, corsHeaders);
  }

  if (request.method === 'POST' && path === '/api/bahan/bulk-upload') {
    const denied = requireAdmin(user, corsHeaders);
    if (denied) return denied;
    const { bahanArray, duplicateMode = 'merge' } = await readBody(request);
    if (!Array.isArray(bahanArray) || bahanArray.length === 0) {
      return json({ message: 'Bahan array is required' }, 400, corsHeaders);
    }
    if (bahanArray.length > 100) {
      return json({ message: 'Maximum 100 files per upload batch' }, 400, corsHeaders);
    }
    if (!['merge', 'skip', 'replace'].includes(duplicateMode)) {
      return json({ message: 'Invalid duplicate mode' }, 400, corsHeaders);
    }

    const results = [];
    const summary = { inserted: 0, merged: 0, replaced: 0, skipped: 0 };

    for (const item of bahanArray) {
      if (!item || !isValidFilename(item.filename) || typeof item.content !== 'string' || !item.content) {
        return json({ message: 'Each bahan requires a valid filename and non-empty content' }, 400, corsHeaders);
      }
      if (item.content.length > 2 * 1024 * 1024) {
        return json({ message: `File ${item.filename.trim()} exceeds 2MB limit` }, 400, corsHeaders);
      }

      const cleanFilename = item.filename.trim();
      const existingRows = await sql.query(
        `SELECT id, filename, content
         FROM bahan_txt
         WHERE LOWER(filename) = LOWER($1) AND is_active = true
         ORDER BY id
         LIMIT 1`,
        [cleanFilename],
      );
      const existing = existingRows[0];

      if (!existing) {
        const rows = await sql.query(
          `INSERT INTO bahan_txt (filename, content, uploaded_by)
           VALUES ($1, $2, $3)
           RETURNING id, filename, upload_date, updated_at`,
          [cleanFilename, item.content, user.id],
        );
        summary.inserted += 1;
        results.push({ ...rows[0], action: 'inserted' });
        continue;
      }

      if (duplicateMode === 'skip') {
        summary.skipped += 1;
        results.push({ id: existing.id, filename: existing.filename, action: 'skipped' });
        continue;
      }

      const content = duplicateMode === 'merge'
        ? [existing.content.trimEnd(), item.content.trimStart()].filter(Boolean).join('\n')
        : item.content;
      const rows = await sql.query(
        `UPDATE bahan_txt
         SET content = $1,
             uploaded_by = $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
         RETURNING id, filename, upload_date, updated_at`,
        [content, user.id, existing.id],
      );
      const action = duplicateMode === 'merge' ? 'merged' : 'replaced';
      summary[action] += 1;
      results.push({ ...rows[0], action });
    }

    return json({
      message: 'Files processed successfully',
      summary,
      data: results,
    }, 201, corsHeaders);
  }

  if (request.method === 'POST' && path === '/api/bahan/bulk-delete') {
    const denied = requireAdmin(user, corsHeaders);
    if (denied) return denied;
    const { ids } = await readBody(request);
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500) {
      return json({ message: 'Valid IDs array (1-500 items) is required' }, 400, corsHeaders);
    }
    if (!ids.every(id => Number.isInteger(id) && id > 0)) {
      return json({ message: 'All IDs must be positive integers' }, 400, corsHeaders);
    }

    const rows = await sql.query(
      'UPDATE bahan_txt SET is_active = false WHERE id = ANY($1::int[]) RETURNING id',
      [ids],
    );
    return json({ message: `${rows.length} bahan deleted successfully`, data: rows }, 200, corsHeaders);
  }

  if (request.method === 'GET' && path === '/api/users') {
    const denied = requireAdmin(user, corsHeaders);
    if (denied) return denied;
    const rows = await sql.query(
      'SELECT id, username, role, created_at, is_active FROM users ORDER BY created_at DESC',
    );
    return json(rows, 200, corsHeaders);
  }

  if (request.method === 'POST' && path === '/api/users') {
    const denied = requireAdmin(user, corsHeaders);
    if (denied) return denied;
    const { username, password, role = 'user' } = await readBody(request);
    const normalizedUsername = typeof username === 'string' ? username.trim() : '';

    if (!normalizedUsername || typeof password !== 'string' || !password) {
      return json({ message: 'Username and password required' }, 400, corsHeaders);
    }
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(normalizedUsername)) {
      return json({ message: 'Username must be 3-50 characters (letters, numbers, ., _, -)' }, 400, corsHeaders);
    }
    if (password.length < 8 || password.length > 128) {
      return json({ message: 'Password must be between 8 and 128 characters' }, 400, corsHeaders);
    }
    if (!['user', 'admin'].includes(role)) {
      return json({ message: 'Role must be user or admin' }, 400, corsHeaders);
    }

    const existing = await sql.query(
      'SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1',
      [normalizedUsername],
    );
    if (existing[0]) {
      return json({ message: 'Username already exists' }, 409, corsHeaders);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const rows = await sql.query(
      `INSERT INTO users (username, password_hash, role)
       VALUES ($1, $2, $3)
       RETURNING id, username, role, created_at, is_active`,
      [normalizedUsername, passwordHash, role],
    );
    return json(rows[0], 201, corsHeaders);
  }

  const userMatch = path.match(/^\/api\/users\/(\d+)$/);
  if (request.method === 'DELETE' && userMatch) {
    const denied = requireAdmin(user, corsHeaders);
    if (denied) return denied;
    const userId = Number(userMatch[1]);
    if (userId === user.id) {
      return json({ message: 'Cannot deactivate your own account' }, 400, corsHeaders);
    }

    const rows = await sql.query(
      `UPDATE users
       SET is_active = false, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND is_active = true
       RETURNING id`,
      [userId],
    );
    return rows[0]
      ? json({ message: 'User deactivated successfully' }, 200, corsHeaders)
      : json({ message: 'Active user not found' }, 404, corsHeaders);
  }

  return json({ message: 'Route not found' }, 404, corsHeaders);
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request, env);
    try {
      return await handleRequest(request, env, corsHeaders);
    } catch (error) {
      console.error(error);
      return json({ message: 'Internal server error' }, 500, corsHeaders);
    }
  },
};
