import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function applySecurityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, error, requestId = '') {
  const status = error instanceof HttpError ? error.status : 500;
  const code = error instanceof HttpError ? error.code : 'INTERNAL_ERROR';
  const message = error instanceof HttpError ? error.message : 'An unexpected error occurred.';
  sendJson(res, status, {
    error: {
      code,
      message,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(requestId ? { requestId } : {}),
    },
  });
}

export async function readJson(req, limitBytes) {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim();
  if (contentType && contentType !== 'application/json') {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Requests with a body must use application/json.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') {
      throw new Error('Body must be an object');
    }
    return value;
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be a valid JSON object.');
  }
}

export function parseCookies(req) {
  const cookies = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function sessionCookie(name, token, expiresAt, secure = false) {
  return [
    `${name}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${new Date(expiresAt).toUTCString()}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function expiredCookie(name, secure = false) {
  return [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}

export function requireSameOrigin(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return;
  try {
    if (new URL(origin).host !== host) throw new Error('origin mismatch');
  } catch {
    throw new HttpError(403, 'ORIGIN_REJECTED', 'Cross-origin mutation rejected.');
  }
}

export class RateLimiter {
  #buckets = new Map();

  consume(key, max, windowMs) {
    const now = Date.now();
    let bucket = this.#buckets.get(key);
    if (!bucket || bucket.resetAt <= now) bucket = { count: 0, resetAt: now + windowMs };
    bucket.count += 1;
    this.#buckets.set(key, bucket);
    if (this.#buckets.size > 10_000) {
      for (const [storedKey, stored] of this.#buckets) {
        if (stored.resetAt <= now) this.#buckets.delete(storedKey);
      }
    }
    return {
      allowed: bucket.count <= max,
      remaining: Math.max(0, max - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
}

export function requiredString(value, field, { min = 1, max = 500 } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, 'VALIDATION_ERROR', `${field} is required.`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`);
  }
  return trimmed;
}

export function optionalString(value, field, { max = 5000, fallback = '' } = {}) {
  if (value == null) return fallback;
  if (typeof value !== 'string') throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be at most ${max} characters.`);
  return trimmed;
}

export function enumValue(value, field, choices, fallback) {
  if (value == null && fallback !== undefined) return fallback;
  const normalize = (candidate) => String(candidate)
    .trim()
    .toLowerCase()
    .replaceAll('-', ' ')
    .replaceAll('_', ' ')
    .replace(/\s+/g, ' ');
  const matched = choices.find((choice) => normalize(choice) === normalize(value));
  if (!matched) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be one of: ${choices.join(', ')}.`);
  }
  return matched;
}

export function optionalDate(value, field) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a date in YYYY-MM-DD format.`);
  }
  return value;
}

export function requiredDateTime(value, field) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be an ISO date-time.`);
  }
  return new Date(value).toISOString();
}

export function integerValue(value, field, { min = 0, max = 100_000, fallback } = {}) {
  if (value == null && fallback !== undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

export async function serveStatic(req, res, publicDirectory) {
  if (!['GET', 'HEAD'].includes(req.method)) return false;
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    throw new HttpError(400, 'INVALID_URL', 'Invalid request URL.');
  }
  const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let target = path.resolve(publicDirectory, requested);
  if (!target.startsWith(`${path.resolve(publicDirectory)}${path.sep}`) && target !== path.resolve(publicDirectory)) return false;
  if (!existsSync(target) || !statSync(target).isFile()) {
    target = path.join(publicDirectory, 'index.html');
    if (!existsSync(target)) return false;
  }
  const extension = path.extname(target).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
  };
  const stats = statSync(target);
  res.writeHead(200, {
    'content-type': types[extension] || 'application/octet-stream',
    'content-length': stats.size,
    'cache-control': extension === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(target).pipe(res);
  return true;
}
