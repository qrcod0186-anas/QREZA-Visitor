import { createClient } from "npm:@supabase/supabase-js@2";

const E164_PHONE_REGEX = /^\+[1-9]\d{7,14}$/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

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

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return json({ error: "server_configuration_incomplete" }, 503);
    }

    const payload = await req.json().catch(() => null);
    const tokenHash =
      typeof payload?.token_hash === "string" ? payload.token_hash.trim().toLowerCase() : "";
    if (!/^[a-f0-9]{64}$/.test(tokenHash)) {
      return json({ error: "invalid_request" }, 400);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: card, error: cardError } = await supabase
      .from("qr_cards")
      .select("id, status, services!inner(service_code)")
      .eq("qr_token_hash", tokenHash)
      .eq("status", "active")
      .eq("services.service_code", "car")
      .maybeSingle();

    if (cardError) return json({ error: "card_lookup_failed" }, 503);
    if (!card) return json({ status: "unavailable" }, 404);

    const { data: activation, error: activationError } = await supabase
      .from("card_activations")
      .select("user_id")
      .eq("card_id", card.id)
      .is("deactivated_at", null)
      .maybeSingle();

    if (activationError) return json({ error: "owner_lookup_failed" }, 503);
    if (!activation) return json({ status: "unavailable" }, 404);

    const { data: vehicle, error: vehicleError } = await supabase
      .from("car_vehicle_profiles")
      .select(
        "owner_display_name, contact_phone_e164, whatsapp_phone_e164, show_owner_name, show_phone, show_whatsapp, vehicle_label, vehicle_color, plate_hint, show_vehicle_label, show_vehicle_color, show_plate_hint"
      )
      .eq("card_id", card.id)
      .maybeSingle();

    if (vehicleError) return json({ error: "public_profile_lookup_failed" }, 503);

    const ownerDisplayName =
      vehicle?.show_owner_name === true
        ? cleanOptionalText(vehicle.owner_display_name, 120)
        : null;

    const vehicleLabel =
      vehicle?.show_vehicle_label === true
        ? cleanOptionalText(vehicle.vehicle_label, 120)
        : null;
    const vehicleColor =
      vehicle?.show_vehicle_color === true
        ? cleanOptionalText(vehicle.vehicle_color, 60)
        : null;
    const plateHint =
      vehicle?.show_plate_hint === true
        ? cleanOptionalText(vehicle.plate_hint, 40)
        : null;

    const hasVehicle =
      vehicleLabel !== null || vehicleColor !== null || plateHint !== null;

    const phoneE164 =
      vehicle?.show_phone === true ? cleanE164Phone(vehicle.contact_phone_e164) : null;
    const whatsappPhoneE164 =
      vehicle?.show_whatsapp === true ? cleanE164Phone(vehicle.whatsapp_phone_e164) : null;

    return json({
      status: "valid",
      service: "car",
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
    });
  } catch {
    return json({ error: "unexpected_server_error" }, 500);
  }
});
