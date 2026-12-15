import 'dotenv/config';
import crypto from 'node:crypto';
import express, {type NextFunction, type Request, type Response} from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';

const ALLOWED_ALERT_TYPES = new Set([
  'blocking_road',
  'lights_on',
  'doors_open',
  'vehicle_damaged',
  'other',
]);

const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,256}$/;

function parseAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const raw = process.env.ALLOWED_ORIGINS || '';
  for (const item of raw.split(',')) {
    const trimmed = item.trim();
    if (trimmed) {
      origins.add(trimmed);
    }
  }
  if (process.env.APP_URL) {
    try {
      origins.add(new URL(process.env.APP_URL).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }
  return origins;
}

function isOriginAllowed(req: Request, allowedOrigins: Set<string>): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    // Same-origin non-CORS or server navigation requests
    return true;
  }
  if (allowedOrigins.has(origin)) {
    return true;
  }
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (typeof host === 'string' && host.length > 0) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host === host) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

function hashTokenSha256(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function sanitizePublicCarPayload(raw: Record<string, unknown>) {
  const status = raw.status;
  const validStatuses = new Set([
    'valid',
    'invalid_or_not_found',
    'inactive_or_suspended',
    'visitor_blocked',
    'server_unavailable',
  ]);
  const safeStatus =
    typeof status === 'string' && validStatuses.has(status)
      ? status
      : 'server_unavailable';

  if (safeStatus !== 'valid') {
    return {status: safeStatus};
  }

  const ownerDisplayName =
    typeof raw.ownerDisplayName === 'string' && raw.ownerDisplayName.trim().length > 0
      ? raw.ownerDisplayName.trim().slice(0, 120)
      : null;

  const rawVehicle =
    raw.vehicle && typeof raw.vehicle === 'object'
      ? (raw.vehicle as Record<string, unknown>)
      : null;

  const vehicle = rawVehicle
    ? {
        label:
          typeof rawVehicle.label === 'string' && rawVehicle.label.trim().length > 0
            ? rawVehicle.label.trim().slice(0, 120)
            : null,
        color:
          typeof rawVehicle.color === 'string' && rawVehicle.color.trim().length > 0
            ? rawVehicle.color.trim().slice(0, 60)
            : null,
        plateHint:
          typeof rawVehicle.plateHint === 'string' && rawVehicle.plateHint.trim().length > 0
            ? rawVehicle.plateHint.trim().slice(0, 40)
            : null,
      }
    : null;

  const hasVehicleDetails =
    vehicle && (vehicle.label !== null || vehicle.color !== null || vehicle.plateHint !== null);

  const rawContact =
    raw.contact && typeof raw.contact === 'object'
      ? (raw.contact as Record<string, unknown>)
      : null;

  const phoneAllowed = Boolean(rawContact?.phoneAllowed === true);
  const rawPhone =
    phoneAllowed && typeof rawContact?.phoneE164 === 'string'
      ? rawContact.phoneE164.trim()
      : null;
  const safePhone =
    rawPhone && /^\+[1-9]\d{6,14}$/.test(rawPhone) ? rawPhone : null;

  return {
    status: 'valid',
    service: 'car',
    ownerDisplayName,
    vehicle: hasVehicleDetails ? vehicle : null,
    contact: {
      phoneAllowed: Boolean(phoneAllowed && safePhone),
      phoneE164: safePhone,
    },
  };
}

async function verifyTurnstileToken(
  token: string,
  secretKey: string,
  remoteIp?: string
): Promise<boolean> {
  const formData = new URLSearchParams();
  formData.set('secret', secretKey);
  formData.set('response', token);
  if (remoteIp) {
    formData.set('remoteip', remoteIp);
  }

  const response = await fetch(
    'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: formData.toString(),
    }
  );

  if (!response.ok) {
    return false;
  }

  const result = (await response.json()) as {success?: boolean};
  return result.success === true;
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = parseAllowedOrigins();

  // Security headers for every response
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Strict CORS check for API routes (never wildcard)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (!isOriginAllowed(req, allowedOrigins)) {
      res.status(403).json({status: 'forbidden'});
      return;
    }
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/api', express.json({limit: '16kb'}));

  // Public car QR resolution endpoint (POST body avoids raw token in URL/query logs)
  app.post('/api/public/car/resolve', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';

    if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
      res.status(404).json({status: 'invalid_or_not_found'});
      return;
    }

    const tokenHash = hashTokenSha256(rawToken);
    const resolveFunctionUrl =
      process.env.SUPABASE_CAR_PAGE_FUNCTION_URL ||
      (process.env.SUPABASE_URL
        ? `${process.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/get-car-visitor-page`
        : '');

    if (!resolveFunctionUrl) {
      res.status(503).json({status: 'server_unavailable'});
      return;
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (process.env.SUPABASE_ANON_KEY) {
        headers.apikey = process.env.SUPABASE_ANON_KEY;
        headers.Authorization = `Bearer ${process.env.SUPABASE_ANON_KEY}`;
      }

      const upstream = await fetch(resolveFunctionUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({token_hash: tokenHash}),
      });

      if (upstream.status === 404) {
        res.status(404).json({status: 'invalid_or_not_found'});
        return;
      }
      if (upstream.status === 403) {
        const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        if (body.status === 'visitor_blocked') {
          res.status(403).json({status: 'visitor_blocked'});
          return;
        }
        res.status(403).json({status: 'inactive_or_suspended'});
        return;
      }
      if (!upstream.ok) {
        res.status(503).json({status: 'server_unavailable'});
        return;
      }

      const payload = (await upstream.json()) as Record<string, unknown>;
      const sanitized = sanitizePublicCarPayload(payload);
      const httpCode =
        sanitized.status === 'valid'
          ? 200
          : sanitized.status === 'invalid_or_not_found'
            ? 404
            : sanitized.status === 'inactive_or_suspended' ||
                sanitized.status === 'visitor_blocked'
              ? 403
              : 503;

      res.status(httpCode).json(sanitized);
    } catch {
      res.status(503).json({status: 'server_unavailable'});
    }
  });

  // Public car visitor alert submission endpoint
  app.post('/api/public/car/alert', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');

    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const alertType =
      typeof req.body?.alertType === 'string' ? req.body.alertType.trim() : '';
    const rawDetails =
      typeof req.body?.details === 'string' ? req.body.details.trim() : '';
    const turnstileToken =
      typeof req.body?.turnstileToken === 'string' ? req.body.turnstileToken.trim() : '';

    if (!OPAQUE_TOKEN_REGEX.test(rawToken)) {
      res.status(404).json({status: 'invalid_or_not_found'});
      return;
    }

    if (!ALLOWED_ALERT_TYPES.has(alertType)) {
      res.status(400).json({status: 'invalid_request'});
      return;
    }

    if (alertType === 'other' && (rawDetails.length === 0 || rawDetails.length > 1000)) {
      res.status(400).json({status: 'invalid_details'});
      return;
    }

    if (!turnstileToken) {
      res.status(400).json({status: 'security_failed'});
      return;
    }

    const turnstileSecret = process.env.TURNSTILE_SECRET_KEY || '';
    const submitFunctionUrl =
      process.env.SUPABASE_SUBMIT_ALERT_FUNCTION_URL ||
      (process.env.SUPABASE_URL
        ? `${process.env.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/submit-car-visitor-alert`
        : '');

    if (!turnstileSecret || !submitFunctionUrl) {
      res.status(503).json({status: 'server_unavailable'});
      return;
    }

    try {
      const turnstileValid = await verifyTurnstileToken(
        turnstileToken,
        turnstileSecret,
        req.ip
      );

      if (!turnstileValid) {
        res.status(403).json({status: 'security_failed'});
        return;
      }

      const tokenHash = hashTokenSha256(rawToken);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (process.env.SUPABASE_ANON_KEY) {
        headers.apikey = process.env.SUPABASE_ANON_KEY;
        headers.Authorization = `Bearer ${process.env.SUPABASE_ANON_KEY}`;
      }

      const upstream = await fetch(submitFunctionUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          token_hash: tokenHash,
          alert_type: alertType,
          details: alertType === 'other' ? rawDetails : null,
          turnstile_verified: true,
        }),
      });

      if (upstream.status === 429) {
        res.status(429).json({status: 'rate_limited'});
        return;
      }
      if (upstream.status === 403) {
        const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        if (body.status === 'security_failed') {
          res.status(403).json({status: 'security_failed'});
          return;
        }
        res.status(403).json({status: 'blocked_visitor'});
        return;
      }
      if (upstream.status === 404) {
        res.status(404).json({status: 'invalid_or_not_found'});
        return;
      }
      if (!upstream.ok) {
        res.status(503).json({status: 'server_unavailable'});
        return;
      }

      res.status(200).json({status: 'alert_success'});
    } catch {
      res.status(503).json({status: 'server_unavailable'});
    }
  });

  if (NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, {index: false}));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`QREZA Visitor server listening on port ${PORT}`);
  });
}

createServer();
