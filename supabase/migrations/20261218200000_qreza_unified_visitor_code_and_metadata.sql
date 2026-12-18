-- QREZA Unified Visitor Code & Internal Device Metadata Migration (REVIEW ONLY - DO NOT AUTO-APPLY)
-- Target Supabase Project (DEV): upelseojppxdafoahudi
--
-- IMPORTANT SAFETY NOTES:
-- 1. Review all existing columns/constraints on public.car_visitor_devices in DEV before applying.
-- 2. Verified on DEV: public.car_visitor_reports exists with columns
--    (id, visitor_device_id, card_id, reporter_user_id, category, details, status, created_at).
-- 3. Verify pgcrypto's gen_random_bytes() is available in schema "extensions" (Supabase default).
-- 4. Keep RLS enabled on public.car_visitor_devices with NO public SELECT policies.
-- 5. Do NOT overwrite any pre-existing non-null visitor_code values.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Add unified non-sequential visitor_code (nullable first) and internal JSONB device_metadata columns
--    (network_hash is expected to already exist on DEV; ADD COLUMN IF NOT EXISTS keeps this safe and idempotent).
ALTER TABLE public.car_visitor_devices
  ADD COLUMN IF NOT EXISTS visitor_code text NULL,
  ADD COLUMN IF NOT EXISTS device_metadata jsonb NULL,
  ADD COLUMN IF NOT EXISTS network_hash text NULL;

-- 2. Server-side cryptographic generator for platform-wide visitor codes
--    Uses 128 bits (16 bytes) of cryptographic randomness -> 'QZ-' + 32 uppercase hex chars (non-sequential).
CREATE OR REPLACE FUNCTION public.generate_qreza_visitor_code()
RETURNS text
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT 'QZ-' || pg_catalog.upper(pg_catalog.encode(extensions.gen_random_bytes(16), 'hex'));
$$;

REVOKE ALL ON FUNCTION public.generate_qreza_visitor_code() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_qreza_visitor_code() TO service_role;

-- 3. Create UNIQUE index IMMEDIATELY while visitor_code is still nullable
--    (PostgreSQL allows multiple NULLs while strictly preventing duplicate non-null codes during backfill).
CREATE UNIQUE INDEX IF NOT EXISTS car_visitor_devices_visitor_code_uidx
  ON public.car_visitor_devices (visitor_code);

-- 4. Safely backfill ONLY rows where visitor_code IS NULL without ever modifying existing codes.
--    Verifies ROW_COUNT and retries strictly on unique_violation of car_visitor_devices_visitor_code_uidx.
DO $$
DECLARE
  v_row RECORD;
  v_candidate text;
  v_attempts integer;
  v_updated boolean;
  v_row_count integer;
  v_constraint text;
BEGIN
  FOR v_row IN
    SELECT id
    FROM public.car_visitor_devices
    WHERE visitor_code IS NULL
  LOOP
    v_updated := false;
    v_attempts := 0;

    WHILE NOT v_updated AND v_attempts < 5 LOOP
      v_attempts := v_attempts + 1;
      v_candidate := public.generate_qreza_visitor_code();

      BEGIN
        UPDATE public.car_visitor_devices
        SET visitor_code = v_candidate
        WHERE id = v_row.id
          AND visitor_code IS NULL;

        GET DIAGNOSTICS v_row_count = ROW_COUNT;

        IF v_row_count = 1 THEN
          v_updated := true;
        ELSIF v_row_count = 0 THEN
          -- Only treat 0 affected rows as done if the row was already populated concurrently or deleted
          IF EXISTS (
            SELECT 1
            FROM public.car_visitor_devices
            WHERE id = v_row.id
              AND visitor_code IS NOT NULL
          ) OR NOT EXISTS (
            SELECT 1
            FROM public.car_visitor_devices
            WHERE id = v_row.id
          ) THEN
            v_updated := true;
          END IF;
        END IF;
      EXCEPTION
        WHEN unique_violation THEN
          GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
          IF v_constraint = 'car_visitor_devices_visitor_code_uidx' THEN
            -- Collision on generated code: retry with a fresh 128-bit random code
            v_updated := false;
          ELSE
            RAISE;
          END IF;
      END;
    END LOOP;

    IF NOT v_updated THEN
      RAISE EXCEPTION 'failed_to_assign_unique_visitor_code';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM public.car_visitor_devices
    WHERE visitor_code IS NULL
  ) THEN
    RAISE EXCEPTION 'visitor_code_backfill_incomplete';
  END IF;
END;
$$;

-- 5. Apply NOT NULL, server DEFAULT, and 128-bit format CHECK constraint AFTER backfill completes
ALTER TABLE public.car_visitor_devices
  ALTER COLUMN visitor_code SET DEFAULT public.generate_qreza_visitor_code(),
  ALTER COLUMN visitor_code SET NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'car_visitor_devices'
      AND c.conname = 'car_visitor_devices_visitor_code_format_check'
  ) THEN
    ALTER TABLE public.car_visitor_devices
      DROP CONSTRAINT car_visitor_devices_visitor_code_format_check;
  END IF;

  ALTER TABLE public.car_visitor_devices
    ADD CONSTRAINT car_visitor_devices_visitor_code_format_check
    CHECK (visitor_code ~ '^QZ-[0-9A-F]{32}$');
END;
$$;

-- 6. Lock down car_visitor_devices strictly to backend service_role (no anon/authenticated direct access)
ALTER TABLE public.car_visitor_devices ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.car_visitor_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.car_visitor_devices TO service_role;

-- 7. Atomic registration/lookup RPC keyed strictly by visitor_key_hash
--    - NEVER overwrites visitor_code or status on repeat visits or concurrent requests.
--    - NEVER merges two different visitor_key_hash rows based on network_hash or device_metadata.
--    - Preserves existing network_hash/device_metadata when incoming value is NULL.
--    - Returns ONLY (id, visitor_code, status); never returns device_metadata or network_hash.
CREATE OR REPLACE FUNCTION public.register_or_update_car_visitor_device(
  p_visitor_key_hash text,
  p_network_hash text DEFAULT NULL,
  p_device_metadata jsonb DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  visitor_code text,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_now timestamptz := clock_timestamp();
  v_safe_network_hash text := NULL;
  v_safe_metadata jsonb := NULL;
  v_candidate_code text;
  v_attempts integer := 0;
  v_constraint text;
BEGIN
  IF p_visitor_key_hash IS NULL OR p_visitor_key_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_visitor_key_hash';
  END IF;

  IF p_network_hash IS NOT NULL THEN
    IF p_network_hash !~ '^[a-f0-9]{64}$' THEN
      RAISE EXCEPTION 'invalid_network_hash';
    END IF;
    v_safe_network_hash := p_network_hash;
  END IF;

  IF p_device_metadata IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_device_metadata) <> 'object'
       OR pg_catalog.octet_length(p_device_metadata::text) > 2048 THEN
      RAISE EXCEPTION 'invalid_device_metadata';
    END IF;
    v_safe_metadata := p_device_metadata;
  END IF;

  -- Fast path: existing visitor matched strictly by visitor_key_hash (never alters visitor_code or status)
  RETURN QUERY
  UPDATE public.car_visitor_devices AS d
  SET
    last_seen_at = v_now,
    updated_at = v_now,
    network_hash = COALESCE(v_safe_network_hash, d.network_hash),
    device_metadata = COALESCE(v_safe_metadata, d.device_metadata)
  WHERE d.visitor_key_hash = p_visitor_key_hash
  RETURNING d.id, d.visitor_code, d.status;

  IF FOUND THEN
    RETURN;
  END IF;

  -- Insert path with collision-safe 128-bit random visitor_code and race-safe ON CONFLICT (visitor_key_hash)
  LOOP
    v_attempts := v_attempts + 1;
    v_candidate_code := public.generate_qreza_visitor_code();

    BEGIN
      RETURN QUERY
      INSERT INTO public.car_visitor_devices (
        visitor_key_hash,
        visitor_code,
        network_hash,
        device_metadata,
        last_seen_at,
        updated_at
      )
      VALUES (
        p_visitor_key_hash,
        v_candidate_code,
        v_safe_network_hash,
        v_safe_metadata,
        v_now,
        v_now
      )
      ON CONFLICT (visitor_key_hash) DO UPDATE
      SET
        last_seen_at = v_now,
        updated_at = v_now,
        network_hash = COALESCE(EXCLUDED.network_hash, public.car_visitor_devices.network_hash),
        device_metadata = COALESCE(EXCLUDED.device_metadata, public.car_visitor_devices.device_metadata)
      RETURNING
        public.car_visitor_devices.id,
        public.car_visitor_devices.visitor_code,
        public.car_visitor_devices.status;

      RETURN;
    EXCEPTION
      WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
        IF v_constraint = 'car_visitor_devices_visitor_code_uidx' AND v_attempts < 5 THEN
          -- Retry with a new 128-bit random code
          NULL;
        ELSE
          RAISE;
        END IF;
    END;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_update_car_visitor_device(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_or_update_car_visitor_device(text, text, jsonb) TO service_role;

-- 8. Authenticated owner summary RPC keyed by alert_id
--    Verifies auth.uid() is the active owner of the card associated with the alert.
--    Counts ALL reports for that visitor_device_id across the platform from public.car_visitor_reports.
--    Returns ONLY: visitor_device_id, visitor_code, previous_report_count.
--    NEVER returns: IP, network_hash, device_metadata, visitor_key, visitor_key_hash, report details, or reporter info.
CREATE OR REPLACE FUNCTION public.get_car_alert_visitor_summary(
  p_alert_id uuid
)
RETURNS TABLE (
  visitor_device_id uuid,
  visitor_code text,
  previous_report_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
  v_visitor_device_id uuid;
  v_visitor_code text;
  v_previous_report_count bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required';
  END IF;

  IF p_alert_id IS NULL THEN
    RAISE EXCEPTION 'invalid_alert_id';
  END IF;

  -- Strictly verify authenticated user is the active owner of the card tied to this alert
  SELECT d.id, d.visitor_code
  INTO v_visitor_device_id, v_visitor_code
  FROM public.qr_card_visitor_alerts a
  JOIN public.card_activations ca
    ON ca.card_id = a.card_id
   AND ca.deactivated_at IS NULL
   AND ca.user_id = v_uid
  JOIN public.car_visitor_devices d
    ON d.id = a.visitor_device_id
  WHERE a.id = p_alert_id
  LIMIT 1;

  IF v_visitor_device_id IS NULL THEN
    RAISE EXCEPTION 'alert_not_found_or_forbidden';
  END IF;

  -- Platform-wide report count across all cards for this visitor identity
  SELECT pg_catalog.count(*)::bigint
  INTO v_previous_report_count
  FROM public.car_visitor_reports r
  WHERE r.visitor_device_id = v_visitor_device_id;

  RETURN QUERY
  SELECT v_visitor_device_id, v_visitor_code, v_previous_report_count;
END;
$$;

REVOKE ALL ON FUNCTION public.get_car_alert_visitor_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_car_alert_visitor_summary(uuid) TO authenticated;
