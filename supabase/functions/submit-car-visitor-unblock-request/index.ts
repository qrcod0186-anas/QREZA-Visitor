// REVIEW ONLY - NOT DEPLOYED
// Path in Supabase project: supabase/functions/submit-car-visitor-unblock-request/index.ts
//
// IMPORTANT: Before deploying to Supabase DEV, verify the exact parameter names and return shape
// of public.submit_car_visitor_unblock_request in DEV. This codebase does not contain the SQL
// definition of submit_car_visitor_unblock_request, so the RPC call below must be verified
// against the live function signature without modifying any DB rules (3 requests / 30 days,
// no duplicate open new/reviewing requests, allow re-applying after rejection).

import { createClient } from "npm:@supabase/supabase-js@2";

const HASH_REGEX = /^[a-f0-9]{64}$/;
const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
const TRUSTED_IP_REGEX = /^[0-9a-fA-F:.]{3,64}$/;
const MAX_BODY_BYTES = 16 * 1024;
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 1000;

const H = {
  "Access-Control-Allow-Origin": "https://qreza.pages.dev",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: H });
}

function getTrustedServerIp(req: Request): string | null {
  const raw = req.headers.get("cf-connecting-ip");
  if (!raw) return null;
  const trimmed = raw.trim();
  return TRUSTED_IP_REGEX.test(trimmed) ? trimmed : null;
}

async function hmacSha256Hex(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(
  token: string,
  secret: string,
  ip: string | null
): Promise<boolean> {
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) return false;
  const payload = (await res.json().catch(() => null)) as {
    success?: boolean;
    hostname?: string;
  } | null;
  return payload?.success === true && payload?.hostname === "qreza.pages.dev";
}

function mapRpcRejection(rawStatusOrMessage: string): { status: string; http: number } {
  const text = rawStatusOrMessage.toLowerCase();
  if (
    text.includes("already_open") ||
    text.includes("open_request") ||
    text.includes("pending_request") ||
    text.includes("reviewing") ||
    text.includes("duplicate")
  ) {
    return { status: "already_open", http: 409 };
  }
  if (
    text.includes("limit") ||
    text.includes("rate_limit") ||
    text.includes("too_many") ||
    text.includes("30")
  ) {
    return { status: "limit_reached", http: 429 };
  }
  if (text.includes("not_blocked") || text.includes("no_active_block")) {
    return { status: "not_blocked", http: 400 };
  }
  return { status: "server_unavailable", http: 503 };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });
  if (req.method !== "POST") return json({ status: "method_not_allowed" }, 405);

  const origin = req.headers.get("origin");
  if (origin && origin !== "https://qreza.pages.dev") {
    return json({ status: "origin_not_allowed" }, 403);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const turnstileSecret = Deno.env.get("TURNSTILE_SECRET_KEY") ?? "";
    const visitorHmacSecret = Deno.env.get("VISITOR_HMAC_SECRET") ?? "";
    if (!supabaseUrl || !serviceRoleKey || !turnstileSecret || !visitorHmacSecret) {
      return json({ status: "server_unavailable" }, 503);
    }

    const raw = await req.text().catch(() => "");
    if (!raw || new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return json({ status: "invalid_request" }, 413);
    }

    const payload = JSON.parse(raw) as Record<string, unknown>;
    const visitorKey =
      typeof payload.visitor_key === "string" ? payload.visitor_key.trim() : "";
    const sessionTokenHash =
      typeof payload.session_token_hash === "string"
        ? payload.session_token_hash.trim()
        : "";
    const cardTokenHash =
      typeof payload.card_token_hash === "string" ? payload.card_token_hash.trim() : "";
    const reason =
      typeof payload.reason === "string" ? payload.reason.trim() : "";
    const turnstileToken =
      typeof payload.turnstile_token === "string"
        ? payload.turnstile_token.trim()
        : "";

    if (!VISITOR_KEY_REGEX.test(visitorKey)) {
      return json({ status: "invalid_request" }, 400);
    }
    if (reason.length < MIN_REASON_LENGTH || reason.length > MAX_REASON_LENGTH) {
      return json({ status: "invalid_request" }, 400);
    }
    if (!turnstileToken) {
      return json({ status: "security_failed" }, 400);
    }
    if (
      (!sessionTokenHash || !HASH_REGEX.test(sessionTokenHash)) &&
      (!cardTokenHash || !HASH_REGEX.test(cardTokenHash))
    ) {
      return json({ status: "invalid_request" }, 400);
    }

    const trustedIp = getTrustedServerIp(req);
    const turnstileOk = await verifyTurnstile(turnstileToken, turnstileSecret, trustedIp);
    if (!turnstileOk) {
      return json({ status: "security_failed" }, 403);
    }

    const db = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const visitorHash = await hmacSha256Hex(visitorKey, visitorHmacSecret);
    const { data: visitorRow, error: visitorErr } = await db
      .from("car_visitor_devices")
      .select("id,status")
      .eq("visitor_key_hash", visitorHash)
      .maybeSingle();

    if (visitorErr) {
      return json({ status: "server_unavailable" }, 503);
    }
    if (!visitorRow) {
      return json({ status: "not_blocked" }, 400);
    }

    // Resolve card_id from session (even if revoked after block) or QR card hash
    let cardId: string | null = null;
    if (sessionTokenHash && HASH_REGEX.test(sessionTokenHash)) {
      const { data: sessionRow, error: sessionErr } = await db
        .from("car_view_sessions")
        .select("card_id,card_token_hash")
        .eq("session_token_hash", sessionTokenHash)
        .maybeSingle();
      if (sessionErr) {
        return json({ status: "server_unavailable" }, 503);
      }
      if (typeof sessionRow?.card_id === "string" && sessionRow.card_id) {
        cardId = sessionRow.card_id;
      } else if (
        typeof sessionRow?.card_token_hash === "string" &&
        HASH_REGEX.test(sessionRow.card_token_hash)
      ) {
        const { data: cardRow, error: cardErr } = await db
          .from("qr_cards")
          .select("id")
          .eq("qr_token_hash", sessionRow.card_token_hash)
          .maybeSingle();
        if (cardErr) return json({ status: "server_unavailable" }, 503);
        cardId = cardRow?.id ?? null;
      }
    } else if (cardTokenHash && HASH_REGEX.test(cardTokenHash)) {
      const { data: cardRow, error: cardErr } = await db
        .from("qr_cards")
        .select("id")
        .eq("qr_token_hash", cardTokenHash)
        .maybeSingle();
      if (cardErr) {
        return json({ status: "server_unavailable" }, 503);
      }
      cardId = cardRow?.id ?? null;
    }

    // Delegate strictly to the existing DB RPC so all DB limits (max 3 / 30 days,
    // blocking duplicate new/reviewing requests, allowing re-apply after rejection) stay authoritative.
    // VERIFY EXACT RPC ARGUMENTS AGAINST SUPABASE DEV BEFORE DEPLOYING.
    const { data: rpcData, error: rpcErr } = await db.rpc(
      "submit_car_visitor_unblock_request",
      {
        p_visitor_device_id: visitorRow.id,
        p_card_id: cardId,
        p_reason: reason,
      }
    );

    if (rpcErr) {
      const mapped = mapRpcRejection(rpcErr.message || "");
      return json({ status: mapped.status }, mapped.http);
    }

    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    const rpcStatus =
      row && typeof row === "object" && "status" in row && typeof row.status === "string"
        ? row.status
        : "";

    if (
      rpcStatus === "already_open" ||
      rpcStatus === "limit_reached" ||
      rpcStatus === "not_blocked"
    ) {
      const mapped = mapRpcRejection(rpcStatus);
      return json({ status: mapped.status }, mapped.http);
    }

    return json({ status: "submitted" }, 200);
  } catch {
    return json({ status: "server_unavailable" }, 503);
  }
});
