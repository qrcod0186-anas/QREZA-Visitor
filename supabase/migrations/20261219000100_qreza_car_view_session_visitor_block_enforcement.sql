-- QREZA Car View Session Visitor Block Enforcement Migration
-- STATUS: REVIEW ONLY — DO NOT AUTO-APPLY TO SUPABASE DEV (upelseojppxdafoahudi)
--
-- PURPOSE:
-- Binds each car_view_sessions row to the visitor_device_id that opened it and updates
-- public.verify_car_view_session(p_session_token_hash text) to return visitor_device_id uuid
-- as the 10th column (preserving all 9 confirmed DEV columns, order, and types).
-- This closes the edge case where a visitor who is blocked after creating a viewing session
-- clears localStorage to obtain a fresh visitor_key and attempts to reuse /v/:sessionToken.
--
-- SAFETY NOTES:
-- 1. Does NOT modify submit_car_visitor_unblock_request, car_visitor_unblock_requests, or any
--    unblock request limits (3 requests per 30 days, prevent duplicate open new/reviewing
--    requests, allow re-apply after rejection).
-- 2. Does NOT modify create_car_view_session, session TTL (120 seconds), owner_notifications,
--    qr_view_opened, or FCM behavior.
-- 3. Before applying in Supabase DEV, verify via pg_get_functiondef that public.car_view_sessions
--    includes columns (id, session_id, session_token_hash, card_id, card_token_hash, status,
--    issued_at, expires_at, revoked_at, last_accessed_at).
-- 4. Keep RLS enabled on public.car_view_sessions with NO anon/authenticated grants.

-- 1. Add nullable visitor_device_id column referencing public.car_visitor_devices(id)
ALTER TABLE public.car_view_sessions
  ADD COLUMN IF NOT EXISTS visitor_device_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'car_view_sessions'
      AND c.conname = 'car_view_sessions_visitor_device_id_fkey'
  ) THEN
    ALTER TABLE public.car_view_sessions
      ADD CONSTRAINT car_view_sessions_visitor_device_id_fkey
      FOREIGN KEY (visitor_device_id)
      REFERENCES public.car_visitor_devices(id)
      ON DELETE SET NULL;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_car_view_sessions_visitor_device_id
  ON public.car_view_sessions (visitor_device_id)
  WHERE visitor_device_id IS NOT NULL;

-- 2. Dedicated helper RPC to bind visitor_device_id onto an active, non-expired session without
--    overloading the existing 2-arg public.create_car_view_session(text, text) signature on DEV.
--    Only sets visitor_device_id when it is currently NULL (never reassigns ownership) and only
--    when the referenced visitor device currently exists with status = 'active'.
--    REQUIRED (Fail-Closed) before deploying updated create-car-view-session / get-car-view-session.
CREATE OR REPLACE FUNCTION public.bind_car_view_session_visitor(
  p_session_token_hash text,
  p_visitor_device_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN false;
  END IF;

  IF p_visitor_device_id IS NULL THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.car_visitor_devices d
    WHERE d.id = p_visitor_device_id
      AND d.status = 'active'
  ) THEN
    RETURN false;
  END IF;

  UPDATE public.car_view_sessions
  SET visitor_device_id = p_visitor_device_id
  WHERE session_token_hash = p_session_token_hash
    AND status = 'active'
    AND revoked_at IS NULL
    AND visitor_device_id IS NULL
    AND clock_timestamp() < expires_at;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.bind_car_view_session_visitor(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_car_view_session_visitor(text, uuid) TO service_role;

-- 3. Update verify_car_view_session(p_session_token_hash text) to return the 9 confirmed DEV
--    columns in their exact original order/types PLUS visitor_device_id uuid as column 10.
--    PostgreSQL requires DROP FUNCTION before changing a RETURNS TABLE signature.
--    - Rejects legacy unbound sessions (visitor_device_id IS NULL) with zero card data leakage.
--    - Atomically revokes & rejects sessions whose bound visitor has an inactive device status,
--      an active global block (public.car_global_blocked_visitors), or an active per-card block
--      (public.car_card_blocked_visitors).
--    - Never extends expires_at (120s session duration remains unchanged).
DROP FUNCTION IF EXISTS public.verify_car_view_session(text);

CREATE OR REPLACE FUNCTION public.verify_car_view_session(
  p_session_token_hash text
)
RETURNS TABLE (
  is_valid boolean,
  reason text,
  session_id uuid,
  card_id uuid,
  card_token_hash text,
  issued_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  server_now timestamptz,
  visitor_device_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
DECLARE
  v_now timestamptz := clock_timestamp();
  v_row public.car_view_sessions%ROWTYPE;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN QUERY SELECT
      false, 'session_expired'::text, NULL::uuid, NULL::uuid, NULL::text,
      NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, v_now, NULL::uuid;
    RETURN;
  END IF;

  SELECT s.*
  INTO v_row
  FROM public.car_view_sessions s
  WHERE s.session_token_hash = p_session_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'session_expired'::text, NULL::uuid, NULL::uuid, NULL::text,
      NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, v_now, NULL::uuid;
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL OR v_row.status = 'revoked' THEN
    RETURN QUERY SELECT
      false, 'session_expired'::text, v_row.session_id, NULL::uuid, NULL::text,
      v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now, v_row.visitor_device_id;
    RETURN;
  END IF;

  IF v_now >= v_row.expires_at OR v_row.status = 'expired' THEN
    IF v_row.status = 'active' THEN
      UPDATE public.car_view_sessions
      SET status = 'expired'
      WHERE id = v_row.id
        AND status = 'active';
    END IF;
    RETURN QUERY SELECT
      false, 'session_expired'::text, v_row.session_id, NULL::uuid, NULL::text,
      v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now, v_row.visitor_device_id;
    RETURN;
  END IF;

  IF v_row.status <> 'active' THEN
    RETURN QUERY SELECT
      false, 'session_expired'::text, v_row.session_id, NULL::uuid, NULL::text,
      v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now, v_row.visitor_device_id;
    RETURN;
  END IF;

  -- Reject legacy/unbound sessions without exposing card_id or card_token_hash
  IF v_row.visitor_device_id IS NULL THEN
    RETURN QUERY SELECT
      false, 'visitor_not_bound'::text, v_row.session_id, NULL::uuid, NULL::text,
      v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now, NULL::uuid;
    RETURN;
  END IF;

  -- Atomic block enforcement against confirmed DEV tables using bound visitor_device_id
  IF EXISTS (
    SELECT 1
    FROM public.car_visitor_devices d
    WHERE d.id = v_row.visitor_device_id
      AND d.status <> 'active'
  ) OR EXISTS (
    SELECT 1
    FROM public.car_global_blocked_visitors g
    WHERE g.visitor_device_id = v_row.visitor_device_id
      AND g.status = 'active'
  ) OR (
    v_row.card_id IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.car_card_blocked_visitors b
      WHERE b.card_id = v_row.card_id
        AND b.visitor_device_id = v_row.visitor_device_id
        AND b.status = 'active'
    )
  ) THEN
    UPDATE public.car_view_sessions
    SET
      status = 'revoked',
      revoked_at = COALESCE(revoked_at, v_now)
    WHERE id = v_row.id;

    RETURN QUERY SELECT
      false, 'visitor_blocked'::text, v_row.session_id, NULL::uuid, NULL::text,
      v_row.issued_at, v_row.expires_at, v_now, v_now, v_row.visitor_device_id;
    RETURN;
  END IF;

  UPDATE public.car_view_sessions
  SET last_accessed_at = v_now
  WHERE id = v_row.id;

  RETURN QUERY SELECT
    true, 'valid'::text, v_row.session_id, v_row.card_id, v_row.card_token_hash,
    v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now, v_row.visitor_device_id;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_car_view_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_car_view_session(text) TO service_role;
