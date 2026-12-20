import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';
import type {CfEnv} from './functions/_lib/carSecurity';
import {
  onRequestOptions as resolveOptions,
  onRequestPost as resolvePost,
} from './functions/api/public/car/resolve';
import {
  onRequestOptions as sessionCreateOptions,
  onRequestPost as sessionCreatePost,
} from './functions/api/public/car/session/create';
import {
  onRequestOptions as sessionViewOptions,
  onRequestPost as sessionViewPost,
} from './functions/api/public/car/session/view';
import {
  onRequestOptions as alertOptions,
  onRequestPost as alertPost,
} from './functions/api/public/car/alert';
import {
  onRequestOptions as sessionInvalidateOptions,
  onRequestPost as sessionInvalidatePost,
} from './functions/api/public/car/session-invalidate';
import type {QrPublicEnv} from './functions/_lib/qrPublicProxy';
import {
  onRequestOptions as qrResolveServiceOptions,
  onRequestPost as qrResolveServicePost,
} from './functions/api/public/qr/resolve-service';
import {
  onRequestOptions as personalResolveOptions,
  onRequestPost as personalResolvePost,
} from './functions/api/public/personal/resolve';

function pagesFunctionsDevBridge(cfEnv: CfEnv & QrPublicEnv): Plugin {
  return {
    name: 'pages-functions-dev-bridge',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || '/';
        const pathname = rawUrl.split('?')[0];

        if (pathname.startsWith('/q/') || pathname.startsWith('/v/')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        }

        if (
          pathname !== '/api/public/car/resolve' &&
          pathname !== '/api/public/car/session/create' &&
          pathname !== '/api/public/car/session/view' &&
          pathname !== '/api/public/car/alert' &&
          pathname !== '/api/public/car/session-invalidate' &&
          pathname !== '/api/public/qr/resolve-service' &&
          pathname !== '/api/public/personal/resolve'
        ) {
          next();
          return;
        }

        const method = (req.method || 'GET').toUpperCase();
        const host = req.headers.host || 'localhost:3000';
        const protocol =
          (req.headers['x-forwarded-proto'] as string | undefined) || 'http';
        const fullUrl = `${protocol}://${host}${rawUrl}`;

        const chunks: Buffer[] = [];
        if (method !== 'GET' && method !== 'HEAD') {
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        }
        const bodyBuffer = Buffer.concat(chunks);

        const webHeaders = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (typeof value === 'string') {
            webHeaders.set(key, value);
          } else if (Array.isArray(value)) {
            webHeaders.set(key, value.join(', '));
          }
        }

        const webRequest = new Request(fullUrl, {
          method,
          headers: webHeaders,
          body:
            method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
              ? undefined
              : bodyBuffer,
        });

        let webResponse: Response;
        if (pathname === '/api/public/car/resolve') {
          if (method === 'OPTIONS') {
            webResponse = await resolveOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await resolvePost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        } else if (pathname === '/api/public/car/session/create') {
          if (method === 'OPTIONS') {
            webResponse = await sessionCreateOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await sessionCreatePost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        } else if (pathname === '/api/public/car/session/view') {
          if (method === 'OPTIONS') {
            webResponse = await sessionViewOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await sessionViewPost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        } else if (pathname === '/api/public/car/alert') {
          if (method === 'OPTIONS') {
            webResponse = await alertOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await alertPost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        } else if (pathname === '/api/public/qr/resolve-service') {
          if (method === 'OPTIONS') {
            webResponse = qrResolveServiceOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await qrResolveServicePost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        } else if (pathname === '/api/public/personal/resolve') {
          if (method === 'OPTIONS') {
            webResponse = personalResolveOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await personalResolvePost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        } else {
          if (method === 'OPTIONS') {
            webResponse = await sessionInvalidateOptions({request: webRequest, env: cfEnv});
          } else if (method === 'POST') {
            webResponse = await sessionInvalidatePost({request: webRequest, env: cfEnv});
          } else {
            webResponse = new Response(null, {status: 405});
          }
        }

        res.statusCode = webResponse.status;
        webResponse.headers.forEach((value, key) => {
          res.setHeader(key, value);
        });
        const responseBytes = Buffer.from(await webResponse.arrayBuffer());
        res.end(responseBytes);
      });
    },
  };
}

export default defineConfig(({mode}) => {
  const loaded = loadEnv(mode, process.cwd(), '');
  const cfEnv: CfEnv & QrPublicEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL || loaded.SUPABASE_URL,
    SUPABASE_CAR_PAGE_FUNCTION_URL:
      process.env.SUPABASE_CAR_PAGE_FUNCTION_URL || loaded.SUPABASE_CAR_PAGE_FUNCTION_URL,
    SUPABASE_SUBMIT_ALERT_FUNCTION_URL:
      process.env.SUPABASE_SUBMIT_ALERT_FUNCTION_URL ||
      loaded.SUPABASE_SUBMIT_ALERT_FUNCTION_URL,
    SUPABASE_CAR_SESSIONS_ENABLED:
      process.env.SUPABASE_CAR_SESSIONS_ENABLED || loaded.SUPABASE_CAR_SESSIONS_ENABLED,
    SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL:
      process.env.SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL ||
      loaded.SUPABASE_CREATE_CAR_SESSION_FUNCTION_URL,
    SUPABASE_GET_CAR_SESSION_FUNCTION_URL:
      process.env.SUPABASE_GET_CAR_SESSION_FUNCTION_URL ||
      loaded.SUPABASE_GET_CAR_SESSION_FUNCTION_URL,
    SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL:
      process.env.SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL ||
      loaded.SUPABASE_INVALIDATE_CAR_SESSION_FUNCTION_URL,
    SUPABASE_RESOLVE_QR_SERVICE_FUNCTION_URL:
      process.env.SUPABASE_RESOLVE_QR_SERVICE_FUNCTION_URL ||
      loaded.SUPABASE_RESOLVE_QR_SERVICE_FUNCTION_URL,
    SUPABASE_PERSONAL_CARD_FUNCTION_URL:
      process.env.SUPABASE_PERSONAL_CARD_FUNCTION_URL ||
      loaded.SUPABASE_PERSONAL_CARD_FUNCTION_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || loaded.SUPABASE_ANON_KEY,
    TURNSTILE_SECRET_KEY:
      process.env.TURNSTILE_SECRET_KEY || loaded.TURNSTILE_SECRET_KEY,
    CAR_VIEW_SESSION_SECRET:
      process.env.CAR_VIEW_SESSION_SECRET || loaded.CAR_VIEW_SESSION_SECRET,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || loaded.ALLOWED_ORIGINS,
    APP_URL: process.env.APP_URL || loaded.APP_URL,
  };

  return {
    plugins: [
      react(),
      tailwindcss(),
      pagesFunctionsDevBridge(cfEnv),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
