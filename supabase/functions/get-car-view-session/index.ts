// Proposed Supabase Edge Function (FOR REVIEW ONLY - NOT DEPLOYED)
// Path in Supabase project: supabase/functions/get-car-view-session/index.ts

import { createClient } from "npm:@supabase/supabase-js@2";

const HASH_REGEX = /^[a-f0-9]{64}$/;
const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
const ALERT_TYPE_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const E164_PHONE_REGEX = /^\+[1-9]\d{7,14}$/;
const MAX_BODY_BYTES = 8 * 1024;
const SESSION_TTL_MS = 120_000;

interface CarAlertOption {
  value: string;
  label: string;
  helper: string;
}

interface PublicCardProfile {
  ownerDisplayName: string | null;
  vehicle: {
    label: string | null;
    color: string | null;
    plateHint: string | null;
  } | null;
  contact: {
    phoneAllowed: boolean;
    phoneE164: string | null;
    whatsappAllowed: boolean;
    whatsappPhoneE164: string | null;
  };
}

const EMPTY_PUBLIC_CARD_PROFILE: PublicCardProfile = {
  ownerDisplayName: null,
  vehicle: null,
  contact: {
    phoneAllowed: false,
    phoneE164: null,
    whatsappAllowed: false,
    whatsappPhoneE164: null,
  },
};

function cleanOptionalText(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  return cleaned.length > 0 ? cleaned.slice(0, maxLength) : null;
}

function cleanE164Phone(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return E164_PHONE_REGEX.test(trimmed) ? trimmed : null;
}

// Fetches public visitor-facing card settings strictly from public.car_vehicle_profiles.
// Never falls back to account profiles (profiles.display_name / profiles.phone_e164).
async function fetchPublicCardProfile(
  admin: ReturnType<typeof createClient>,
  cardId: string | null
): Promise<{ ok: true; profile: PublicCardProfile } | { ok: false }> {
  if (!cardId) {
    return { ok: false };
  }

  try {
    const { data, error } = await admin
      .from("car_vehicle_profiles")
      .select(
        "owner_display_name,show_owner_name,contact_phone_e164,show_phone,whatsapp_phone_e164,show_whatsapp,vehicle_label,vehicle_color,plate_hint,show_vehicle_label,show_vehicle_color,show_plate_hint"
      )
      .eq("card_id", cardId)
      .maybeSingle();

    if (error) {
      return { ok: false };
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: true, profile: EMPTY_PUBLIC_CARD_PROFILE };
    }

    const rec = data as Record<string, unknown>;

    const ownerDisplayName =
      rec.show_owner_name === true ? cleanOptionalText(rec.owner_display_name, 120) : null;

    const vehicleLabel =
      rec.show_vehicle_label === true ? cleanOptionalText(rec.vehicle_label, 120) : null;
    const vehicleColor =
      rec.show_vehicle_color === true ? cleanOptionalText(rec.vehicle_color, 60) : null;
    const plateHint =
      rec.show_plate_hint === true ? cleanOptionalText(rec.plate_hint, 40) : null;

    const hasVehicle =
      vehicleLabel !== null || vehicleColor !== null || plateHint !== null;

    const phoneE164 =
      rec.show_phone === true ? cleanE164Phone(rec.contact_phone_e164) : null;
    const whatsappPhoneE164 =
      rec.show_whatsapp === true ? cleanE164Phone(rec.whatsapp_phone_e164) : null;

    return {
      ok: true,
      profile: {
        ownerDisplayName,
        vehicle: hasVehicle
          ? {
              label: vehicleLabel,
              color: vehicleColor,
              plateHint,
            }
          : null,
        contact: {
          phoneAllowed: phoneE164 !== null,
          phoneE164,
          whatsappAllowed: whatsappPhoneE164 !== null,
          whatsappPhoneE164,
        },
      },
    };
  } catch {
    return { ok: false };
  }
}

function sanitizeCarAlertOptions(raw: unknown): CarAlertOption[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: CarAlertOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawKey =
      typeof rec.value === "string"
        ? rec.value
        : typeof rec.alert_type_key === "string"
          ? rec.alert_type_key
          : "";
    const value = rawKey.trim();
    if (!ALERT_TYPE_KEY_REGEX.test(value) || seen.has(value)) {
      continue;
    }
    const rawLabel =
      typeof rec.label === "string"
        ? rec.label
        : typeof rec.title_ar === "string"
          ? rec.title_ar
          : "";
    const label = rawLabel.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 120);
    if (!label) {
      continue;
    }
    const rawHelper =
      typeof rec.helper === "string"
        ? rec.helper
        : typeof rec.helper_ar === "string"
          ? rec.helper_ar
          : "";
    const helper = rawHelper.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 240);
    seen.add(value);
    out.push({ value, label, helper });
  }
  return out;
}

// Fetches ONLY active alert types from car_alert_types that are enabled for this cardId
// in car_card_alert_type_preferences, using confirmed DEV columns:
//   - public.car_alert_types: alert_type_key, title_ar, helper_ar, is_active, sort_order
//   - public.car_card_alert_type_preferences: card_id, alert_type_key, is_enabled
async function fetchAllowedCardAlertTypes(
  admin: ReturnType<typeof createClient>,
  cardId: string | null
): Promise<{ alertTypes: CarAlertOption[]; alertTypesError: boolean }> {
  if (!cardId) {
    return { alertTypes: [], alertTypesError: true };
  }

  try {
    const [typesRes, prefsRes] = await Promise.all([
      admin
        .from("car_alert_types")
        .select("alert_type_key,title_ar,helper_ar,is_active,sort_order")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
      admin
        .from("car_card_alert_type_preferences")
        .select("alert_type_key,is_enabled")
        .eq("card_id", cardId)
        .eq("is_enabled", true),
    ]);

    if (
      typesRes.error ||
      prefsRes.error ||
      !Array.isArray(typesRes.data) ||
      !Array.isArray(prefsRes.data)
    ) {
      return { alertTypes: [], alertTypesError: true };
    }

    const enabledKeys = new Set<string>();
    for (const pref of prefsRes.data as Array<Record<string, unknown>>) {
      if (pref.is_enabled === true && typeof pref.alert_type_key === "string") {
        const key = pref.alert_type_key.trim();
        if (ALERT_TYPE_KEY_REGEX.test(key)) {
          enabledKeys.add(key);
        }
      }
    }

    const allowedRaw = (typesRes.data as Array<Record<string, unknown>>)
      .filter(
        (row) =>
          row.is_active === true &&
          typeof row.alert_type_key === "string" &&
          enabledKeys.has(row.alert_type_key.trim())
      )
      .sort((a, b) => {
        const oa =
          typeof a.sort_order === "number" && Number.isFinite(a.sort_order)
            ? a.sort_order
            : Number.MAX_SAFE_INTEGER;
        const ob =
          typeof b.sort_order === "number" && Number.isFinite(b.sort_order)
            ? b.sort_order
            : Number.MAX_SAFE_INTEGER;
        return oa - ob;
      });

    return {
      alertTypes: sanitizeCarAlertOptions(allowedRaw),
      alertTypesError: false,
    };
  } catch {
    return { alertTypes: [], alertTypesError: true };
  }
}

const BASE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(payload: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(payload), { status, headers: BASE_HEADERS });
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

async function revokeSessionBestEffort(
  admin: ReturnType<typeof createClient>,
  sessionTokenHash: string
): Promise<void> {
  try {
    await admin.rpc("invalidate_car_view_session", {
      p_session_token_hash: sessionTokenHash,
    });
  } catch {
    // Always still deny access even if revocation RPC fails
  }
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
        { status: parsed.status === 413 ? "invalid_request" : "session_expired" },
        parsed.status === 413 ? 413 : 410
      );
    }

    const sessionTokenHash =
      typeof parsed.data.session_token_hash === "string"
        ? parsed.data.session_token_hash.trim()
        : "";
    const visitorKey =
      typeof parsed.data.visitor_key === "string" ? parsed.data.visitor_key.trim() : "";

    if (!HASH_REGEX.test(sessionTokenHash)) {
      return jsonResponse({ status: "session_expired" }, 410);
    }
    if (!VISITOR_KEY_REGEX.test(visitorKey)) {
      return jsonResponse({ status: "invalid_request" }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const visitorHmacSecret = Deno.env.get("VISITOR_HMAC_SECRET") ?? "";
    if (!supabaseUrl || !serviceRoleKey || !visitorHmacSecret) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await admin.rpc("verify_car_view_session", {
      p_session_token_hash: sessionTokenHash,
    });

    if (error) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || row.is_valid !== true || typeof row.card_token_hash !== "string") {
      if (row?.reason === "visitor_blocked") {
        await revokeSessionBestEffort(admin, sessionTokenHash);
        return jsonResponse({ status: "visitor_blocked" }, 403);
      }
      if (row?.reason === "visitor_not_bound") {
        await revokeSessionBestEffort(admin, sessionTokenHash);
        return jsonResponse({ status: "session_expired" }, 410);
      }
      return jsonResponse({ status: "session_expired" }, 410);
    }

    const issuedAt = Date.parse(row.issued_at);
    const expiresAt = Math.min(Date.parse(row.expires_at), issuedAt + SESSION_TTL_MS);
    const serverNow = Date.parse(row.server_now);
    if (
      !Number.isFinite(issuedAt) ||
      !Number.isFinite(expiresAt) ||
      !Number.isFinite(serverNow) ||
      serverNow >= expiresAt
    ) {
      return jsonResponse({ status: "session_expired" }, 410);
    }

    // 1. Re-verify visitor block status BEFORE fetching or returning ANY vehicle data
    const visitorHash = await hmacSha256Hex(visitorKey, visitorHmacSecret);
    const { data: visitorRow, error: visitorErr } = await admin
      .from("car_visitor_devices")
      .select("id,status")
      .eq("visitor_key_hash", visitorHash)
      .maybeSingle();

    if (visitorErr) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    // Resolve card_id (returned by verify_car_view_session on DEV, with safe qr_cards fallback)
    let cardId: string | null =
      typeof row.card_id === "string" && row.card_id.length > 0 ? row.card_id : null;
    if (!cardId) {
      const { data: card, error: cardLookupErr } = await admin
        .from("qr_cards")
        .select("id,status,services!inner(service_code)")
        .eq("qr_token_hash", row.card_token_hash)
        .eq("status", "active")
        .eq("services.service_code", "car")
        .maybeSingle();
      if (cardLookupErr) {
        return jsonResponse({ status: "server_unavailable" }, 503);
      }
      if (!card) {
        return jsonResponse({ status: "invalid_or_not_found" }, 404);
      }
      cardId = card.id;
    }

    // Require session-bound visitor_device_id (Fail-Closed: never serve car data for unbound sessions).
    // NOTE: Requires verify_car_view_session(text) on DEV to return visitor_device_id uuid.
    const boundVisitorDeviceId =
      typeof row.visitor_device_id === "string" && row.visitor_device_id.length > 0
        ? row.visitor_device_id
        : null;

    if (!boundVisitorDeviceId) {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    // Check the session-bound visitor's global and per-card block status FIRST so that
    // clearing localStorage to obtain a fresh visitor_key cannot bypass an active block.
    const { data: boundVisitor, error: boundVisitorErr } = await admin
      .from("car_visitor_devices")
      .select("id,status")
      .eq("id", boundVisitorDeviceId)
      .maybeSingle();

    if (boundVisitorErr) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }
    if (!boundVisitor) {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "session_expired" }, 410);
    }
    if (boundVisitor.status !== "active") {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "visitor_blocked" }, 403);
    }

    const { data: boundGlobalBlock, error: boundGlobalBlockErr } = await admin
      .from("car_global_blocked_visitors")
      .select("id")
      .eq("visitor_device_id", boundVisitorDeviceId)
      .eq("status", "active")
      .limit(1)
      .maybeSingle();
    if (boundGlobalBlockErr) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }
    if (boundGlobalBlock) {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "visitor_blocked" }, 403);
    }

    const { data: boundBlockData, error: boundBlockErr } = await admin.rpc(
      "check_car_visitor_block",
      {
        p_card_id: cardId,
        p_visitor_device_id: boundVisitorDeviceId,
      }
    );
    if (boundBlockErr) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }
    const boundBlockRow = Array.isArray(boundBlockData) ? boundBlockData[0] : boundBlockData;
    if (boundBlockRow?.is_blocked === true) {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "visitor_blocked" }, 403);
    }

    // If the caller presents a different blocked visitor key, return visitor_blocked after revoking.
    if (visitorRow && visitorRow.status !== "active") {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "visitor_blocked" }, 403);
    }

    // Strictly enforce identity match between current visitor (HMAC-derived) and session-bound visitor.
    if (!visitorRow || visitorRow.id !== boundVisitorDeviceId) {
      await revokeSessionBestEffort(admin, sessionTokenHash);
      return jsonResponse({ status: "session_expired" }, 410);
    }

    // 2. Fetch live vehicle/owner visibility using server-stored card_token_hash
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
        body: JSON.stringify({
          token_hash: row.card_token_hash,
          visitor_key: visitorKey,
        }),
      }
    );

    if (!cardRes.ok) {
      const errBody = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
      const isBlocked =
        cardRes.status === 403 &&
        (errBody?.status === "visitor_blocked" || errBody?.error === "visitor_blocked");
      if (isBlocked) {
        await revokeSessionBestEffort(admin, sessionTokenHash);
        return jsonResponse({ status: "visitor_blocked" }, 403);
      }
      const errStatus =
        typeof errBody?.status === "string"
          ? errBody.status
          : cardRes.status === 404
            ? "invalid_or_not_found"
            : cardRes.status === 403
              ? "inactive_or_suspended"
              : "server_unavailable";
      const mappedCode =
        cardRes.status === 404 ? 404 : cardRes.status === 403 ? 403 : 503;
      return jsonResponse({ status: errStatus }, mappedCode);
    }

    const cardPayload = (await cardRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!cardPayload || cardPayload.status !== "valid") {
      if (cardPayload?.status === "visitor_blocked") {
        await revokeSessionBestEffort(admin, sessionTokenHash);
      }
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

    // 3. Fetch public card profile strictly from public.car_vehicle_profiles (never from profiles
    //    or get-car-visitor-page payload) AND active alert types allowed by the card owner.
    const [profileResult, { alertTypes, alertTypesError }] = await Promise.all([
      fetchPublicCardProfile(admin, cardId),
      fetchAllowedCardAlertTypes(admin, cardId),
    ]);

    if (!profileResult.ok) {
      return jsonResponse({ status: "server_unavailable" }, 503);
    }

    return jsonResponse(
      {
        status: "valid",
        service: "car",
        ownerDisplayName: profileResult.profile.ownerDisplayName,
        vehicle: profileResult.profile.vehicle,
        contact: profileResult.profile.contact,
        alertTypes,
        alertTypesError,
        viewSession: {
          sessionId: row.session_id,
          issuedAt,
          expiresAt,
          serverNow,
        },
      },
      200
    );
  } catch {
    return jsonResponse({ status: "server_unavailable" }, 503);
  }
});
