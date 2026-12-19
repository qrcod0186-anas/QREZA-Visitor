-- QREZA Car View Session Visitor Block Enforcement Migration
-- STATUS: REVIEW ONLY — DO NOT AUTO-APPLY TO SUPABASE DEV (upelseojppxdafoahudi)
--
-- PURPOSE:
-- Binds each car_view_sessions row to the visitor_device_id that opened it (when known) so that
-- verify_car_view_session() returns visitor_device_id alongside card_id. This closes the edge case
-- where a visitor who is blocked after creating a viewing session clears localStorage to obtain a
-- fresh visitor_key and attempts to reuse the previously issued /v/:sessionToken link.
--
-- SAFETY NOTES:
-- 1. Does NOT modify submit_car_visitor_unblock_request or any unblock request limits
--    (3 requests per 30 days, prevent duplicate open new/reviewing requests, allow re-apply after rejection).
-- 2. Does NOT modify owner_notifications, qr_view_opened, or FCM behavior.
-- 3. Verify the exact current signature & return columns of public.verify_car_view_session(text)
--    in Supabase DEV before running this migration.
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

-- 3. Proposed verify_car_view_session(text) update — COMMENTED OUT pending DEV return-type verification.
--    PostgreSQL requires DROP FUNCTION before changing RETURNS TABLE columns.
--    Before applying, inspect pg_get_functiondef('public.verify_car_view_session(text)'::regprocedure)
--    in Supabase DEV, preserve its exact existing columns (including card_id), and add:
--      visitor_device_id uuid
--    returning v_row.visitor_device_id.
--
--    Example additional block-status guard inside verify_car_view_session (optional atomic DB check):
--      IF v_row.visitor_device_id IS NOT NULL THEN
--        IF EXISTS (
--          SELECT 1
--          FROM public.car_visitor_devices d
--          WHERE d.id = v_row.visitor_device_id
--            AND d.status <> 'active'
--        ) THEN
--          UPDATE public.car_view_sessions
--          SET status = 'revoked', revoked_at = COALESCE(revoked_at, v_now)
--          WHERE id = v_row.id;
--          RETURN QUERY SELECT false, 'visitor_blocked'::text, v_row.session_id, NULL::text,
--            NULL::uuid, v_row.visitor_device_id, v_row.issued_at, v_row.expires_at, v_now, v_now;
--          RETURN;
--        END IF;
--      END IF;
