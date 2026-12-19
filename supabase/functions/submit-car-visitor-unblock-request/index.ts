// REVIEW ONLY - NOT DEPLOYED
// Path in Supabase project: supabase/functions/submit-car-visitor-unblock-request/index.ts
//
// Uses the confirmed Supabase DEV (upelseojppxdafoahudi) signature and tables:
//   RPC: public.submit_car_visitor_unblock_request(
//          p_visitor_device_id uuid,
//          p_card_block_id uuid DEFAULT NULL,
//          p_global_block_id uuid DEFAULT NULL,
//          p_note text DEFAULT NULL
//        ) RETURNS uuid
//   Tables:
//     - public.car_card_blocked_visitors (id, card_id, visitor_device_id, status, reason)
//     - public.car_global_blocked_visitors (id, visitor_device_id, status, reason, block_source)
//     - public.car_visitor_unblock_requests (id, visitor_device_id, card_block_id, global_block_id, note, status, submitted_at, admin_response)
//
// Database rules remain authoritative and untouched:
//   - Max 3 requests per visitor per 30 days
//   - No duplicate open request (new / reviewing) for the same block
//   - Allow re-applying after rejection within the 30-day limit

import { createClient } from "npm:@supabase/supabase-js@2";

const HASH_REGEX = /^[a-f0-9]{64}$/;
const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
const TRUSTED_IP_REGEX = /^[0-9a-fA-F:.]{3,64}$/;
const MAX_BODY_BYTES = 16 * 1024;
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 1000;

const FORBIDDEN_CLIENT_FIELDS = [
  "visitor_device_id",
  "card_block_id",
  "global_block_id",
  "block_id",
  "card_id",
  "visitor_code",
  "p_visitor_device_id",
  "p_card_block_id",
  "p_global_block_id",
] as const;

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

function mapRpcError(err: { code?: string; message?: string; details?: string }): {
  status: string;
  http: number;
} {
  const combined = `${err.code ?? ""} ${err.message ?? ""} ${err.details ?? ""}`.toLowerCase();
  if (
    err.code === "23505" ||
    combined.includes("already_open") ||
    combined.includes("open_request") ||
    combined.includes("pending_request") ||
    combined.includes("reviewing") ||
    combined.includes("duplicate")
  ) {
    return { status: "already_open", http: 409 };
  }
  if (
    combined.includes("limit") ||
    combined.includes("rate_limit") ||
    combined.includes("too_many") ||
    combined.includes("max_requests") ||
    combined.includes("30 day") ||
    combined.includes("30 يوم")
  ) {
    return { status: "limit_reached", http: 429 };
  }
  if (
    combined.includes("not_blocked") ||
    combined.includes("no_active_block") ||
    combined.includes("block_not_found") ||
    combined.includes("invalid_block") ||
    combined.includes("inactive") ||
    combined.includes("forbidden") ||
    combined.includes("mismatch")
  ) {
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

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json({ status: "invalid_request" }, 400);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return json({ status: "invalid_request" }, 400);
    }
    const payload = parsed as Record<string, unknown>;

    // Explicitly reject any client-supplied visitor or block identifiers
    for (const field of FORBIDDEN_CLIENT_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(payload, field)) {
        return json({ status: "invalid_request" }, 400);
      }
    }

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
      payload.session_token_hash !== undefined &&
      payload.session_token_hash !== null &&
      (typeof payload.session_token_hash !== "string" ||
        (sessionTokenHash.length > 0 && !HASH_REGEX.test(sessionTokenHash)))
    ) {
      return json({ status: "invalid_request" }, 400);
    }
    if (
      payload.card_token_hash !== undefined &&
      payload.card_token_hash !== null &&
      (typeof payload.card_token_hash !== "string" ||
        (cardTokenHash.length > 0 && !HASH_REGEX.test(cardTokenHash)))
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

    // Resolve trusted card context from viewing session (even if revoked after block) or QR card hash.
    // Reject session ownership mismatch so one visitor cannot inspect/appeal another visitor's block.
    let cardId: string | null = null;
    if (sessionTokenHash && HASH_REGEX.test(sessionTokenHash)) {
      const { data: sessionRow, error: sessionErr } = await db
        .from("car_view_sessions")
        .select("card_id,card_token_hash,visitor_device_id")
        .eq("session_token_hash", sessionTokenHash)
        .maybeSingle();
      if (sessionErr) {
        return json({ status: "server_unavailable" }, 503);
      }
      if (
        sessionRow?.visitor_device_id &&
        sessionRow.visitor_device_id !== visitorRow.id
      ) {
        return json({ status: "not_blocked" }, 403);
      }

      // A session without a bound visitor identity is legacy/untrusted context.
      // Never use its card_id or card_token_hash to resolve a card-specific block.
      // A separately supplied QR token is resolved below and remains scoped to visitorRow.id.
      if (sessionRow?.visitor_device_id === visitorRow.id) {
        if (typeof sessionRow.card_id === "string" && sessionRow.card_id.length > 0) {
          cardId = sessionRow.card_id;
        } else if (
          typeof sessionRow.card_token_hash === "string" &&
          HASH_REGEX.test(sessionRow.card_token_hash)
        ) {
          const { data: cardRow, error: cardErr } = await db
            .from("qr_cards")
            .select("id")
            .eq("qr_token_hash", sessionRow.card_token_hash)
            .maybeSingle();
          if (cardErr) {
            return json({ status: "server_unavailable" }, 503);
          }
          cardId = typeof cardRow?.id === "string" && cardRow.id.length > 0 ? cardRow.id : null;
        }
      }
    }
    if (!cardId && cardTokenHash && HASH_REGEX.test(cardTokenHash)) {
      const { data: cardRow, error: cardErr } = await db
        .from("qr_cards")
        .select("id")
        .eq("qr_token_hash", cardTokenHash)
        .maybeSingle();
      if (cardErr) {
        return json({ status: "server_unavailable" }, 503);
      }
      cardId = typeof cardRow?.id === "string" && cardRow.id.length > 0 ? cardRow.id : null;
    }

    // Look up active global block and active per-card block strictly belonging to this visitor.
    const { data: globalBlock, error: globalBlockErr } = await db
      .from("car_global_blocked_visitors")
      .select("id,visitor_device_id,status")
      .eq("visitor_device_id", visitorRow.id)
      .eq("status", "active")
      .limit(1)
      .maybeSingle();
    if (globalBlockErr) {
      return json({ status: "server_unavailable" }, 503);
    }

    let cardBlock: { id?: unknown; card_id?: unknown; visitor_device_id?: unknown; status?: unknown } | null = null;
    if (cardId) {
      const { data: cardBlockData, error: cardBlockErr } = await db
        .from("car_card_blocked_visitors")
        .select("id,card_id,visitor_device_id,status")
        .eq("card_id", cardId)
        .eq("visitor_device_id", visitorRow.id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle();
      if (cardBlockErr) {
        return json({ status: "server_unavailable" }, 503);
      }
      cardBlock = cardBlockData;
    }

    const activeGlobalBlockId =
      globalBlock &&
      typeof globalBlock.id === "string" &&
      globalBlock.id.length > 0 &&
      globalBlock.status === "active" &&
      globalBlock.visitor_device_id === visitorRow.id
        ? globalBlock.id
        : null;

    const activeCardBlockId =
      cardId &&
      cardBlock &&
      typeof cardBlock.id === "string" &&
      cardBlock.id.length > 0 &&
      cardBlock.status === "active" &&
      cardBlock.visitor_device_id === visitorRow.id &&
      cardBlock.card_id === cardId
        ? cardBlock.id
        : null;

    // Pass strictly ONE block ID (never both together). Prefer global block if both exist,
    // since lifting a card block alone would leave a globally blocked visitor restricted.
    let pCardBlockId: string | null = null;
    let pGlobalBlockId: string | null = null;
    if (activeGlobalBlockId) {
      pGlobalBlockId = activeGlobalBlockId;
    } else if (activeCardBlockId) {
      pCardBlockId = activeCardBlockId;
    } else {
      return json({ status: "not_blocked" }, 400);
    }

    if ((pCardBlockId !== null) === (pGlobalBlockId !== null)) {
      return json({ status: "not_blocked" }, 400);
    }

    // Delegate limit checks strictly to the authoritative DEV RPC:
    //   - Max 3 requests / 30 days
    //   - Prevent duplicate open request (new / reviewing) for the same block
    //   - Allow re-applying after rejection within the 30-day limit
    const { data: requestId, error: rpcErr } = await db.rpc(
      "submit_car_visitor_unblock_request",
      {
        p_visitor_device_id: visitorRow.id,
        p_card_block_id: pCardBlockId,
        p_global_block_id: pGlobalBlockId,
        p_note: reason,
      }
    );

    if (rpcErr) {
      const mapped = mapRpcError(rpcErr);
      return json({ status: mapped.status }, mapped.http);
    }

    if (typeof requestId !== "string" || requestId.length === 0) {
      return json({ status: "server_unavailable" }, 503);
    }

    return json({ status: "submitted", request_id: requestId }, 200);
  } catch {
    return json({ status: "server_unavailable" }, 503);
  }
});
