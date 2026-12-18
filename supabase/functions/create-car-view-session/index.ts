import { createClient } from "npm:@supabase/supabase-js@2";

const HASH_REGEX = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 8 * 1024;

const BASE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(payload: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(payload), { status, headers: BASE_HEADERS });
}

async function parseBoundedJson(
  req: Request
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number }> {
  const declaredLen = Number(req.headers.get("content-length") || "");
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    return { ok: false, status: 413 };
  }
  const raw = await req.text().catch(() => "");
  if (!raw) {
    return { ok: false, status: 400 };
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return { ok: false, status: 413 };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, status: 400 };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400 };
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse({ status: "method_not_allowed" }, 405);
  }

  try {
    const parsed = await parseBoundedJson(req);
    if (!parsed.ok) {
      return jsonResponse(
        { status: parsed.status === 413 ? "invalid_request" : "invalid_or_not_found" },
        parsed.status
      );
    }

    const ch =
      typeof parsed.data.token_hash === "string" ? parsed.data.token_hash.trim() : "";
    const sh =
      typeof parsed.data.session_token_hash === "string"
        ? parsed.data.session_token_hash.trim()
        : "";

    if (!HASH_REGEX.test(ch) || !HASH_REGEX.test(sh)) {
      return jsonResponse({ status: "invalid_or_not_found" }, 404);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    // 1. Verify card status & visitor block via existing get-car-visitor-page
    const authToken = anonKey || serviceRoleKey;
    const cardRes = await fetch(
      `${supabaseUrl.replace(/\/$/, "")}/functions/v1/get-car-visitor-page`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: authToken,
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ token_hash: ch }),
      }
    );

    if (cardRes.status === 404) {
      return jsonResponse({ status: "invalid_or_not_found" }, 404);
    }
    if (cardRes.status === 403) {
      const errBody = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
      const status =
        errBody?.status === "visitor_blocked"
          ? "visitor_blocked"
          : "inactive_or_suspended";
      return jsonResponse({ status }, 403);
    }
    if (!cardRes.ok) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    const cardPayload = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!cardPayload || cardPayload.status !== "valid") {
      return jsonResponse(
        {
          status:
            typeof cardPayload?.status === "string"
              ? cardPayload.status
              : "inactive_or_suspended",
        },
        403
      );
    }

    // 2. Atomically create 120s session (and optional qr_view_opened notification inside DB RPC)
    const db = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await db.rpc("create_car_view_session", {
      p_session_token_hash: sh,
      p_card_token_hash: ch,
    });

    if (error) {
      if (error.code === "23505") {
        return jsonResponse({ status: "session_token_conflict" }, 409);
      }
      if (
        error.message?.includes("card_unavailable") ||
        error.message?.includes("card_owner_unavailable")
      ) {
        return jsonResponse({ status: "inactive_or_suspended" }, 403);
      }
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    const row = (Array.isArray(data) ? data[0] : data) as
      | {
          session_id?: string;
          issued_at?: string;
          expires_at?: string;
          server_now?: string;
        }
      | null
      | undefined;

    if (
      !row ||
      typeof row.session_id !== "string" ||
      typeof row.issued_at !== "string" ||
      typeof row.expires_at !== "string" ||
      typeof row.server_now !== "string"
    ) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    return jsonResponse(
      {
        status: "session_created",
        sessionId: row.session_id,
        issuedAt: Date.parse(row.issued_at),
        expiresAt: Date.parse(row.expires_at),
        serverNow: Date.parse(row.server_now),
      },
      200
    );
  } catch {
    return jsonResponse({ status: "server_unavailable" }, 503);
  }
});
