-- QREZA Car Temporary View Sessions Migration (FOR REVIEW ONLY - DO NOT AUTO-APPLY)
-- Target Supabase Project (DEV): upelseojppxdafoahudi
-- Notice: Review table/column references against your live cards table schema before applying.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.car_view_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  session_token_hash text NOT NULL UNIQUE CHECK (session_token_hash ~ '^[a-f0-9]{64}$'),
  card_token_hash text NOT NULL CHECK (card_token_hash ~ '^[a-f0-9]{64}$'),
  -- Optional FK once confirmed against your actual cards table name:
  -- card_id uuid NULL REFERENCES public.<actual_car_cards_table>(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked')),
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '120 seconds'),
  revoked_at timestamptz NULL,
  last_accessed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_car_view_sessions_expiry_after_issue CHECK (expires_at > issued_at),
  CONSTRAINT chk_car_view_sessions_expiry_max_120s CHECK (expires_at <= issued_at + interval '120 seconds')
);

CREATE INDEX IF NOT EXISTS idx_car_view_sessions_card_issued
  ON public.car_view_sessions (card_token_hash, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_car_view_sessions_active_expiry
  ON public.car_view_sessions (expires_at)
  WHERE status = 'active' AND revoked_at IS NULL;

-- Lock down direct table access strictly to backend service_role
ALTER TABLE public.car_view_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.car_view_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.car_view_sessions TO service_role;

-- 1. Create a fresh independent 120s session (each QR scan creates a distinct session row)
CREATE OR REPLACE FUNCTION public.create_car_view_session(
  p_session_token_hash text,
  p_card_token_hash text,
  p_ttl_seconds integer DEFAULT 120
)
RETURNS TABLE (
  session_id uuid,
  issued_at timestamptz,
  expires_at timestamptz,
  server_now timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_ttl integer := LEAST(GREATEST(COALESCE(p_ttl_seconds, 120), 1), 120);
  v_expires timestamptz := v_now + make_interval(secs => v_ttl);
  v_session_id uuid;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_session_token_hash';
  END IF;
  IF p_card_token_hash IS NULL OR p_card_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_card_token_hash';
  END IF;

  INSERT INTO public.car_view_sessions (
    session_token_hash,
    card_token_hash,
    status,
    issued_at,
    expires_at,
    created_at
  )
  VALUES (
    p_session_token_hash,
    p_card_token_hash,
    'active',
    v_now,
    v_expires,
    v_now
  )
  RETURNING car_view_sessions.session_id
    INTO v_session_id;

  RETURN QUERY
  SELECT v_session_id, v_now, v_expires, v_now;
END;
$$;

-- 2. Verify temporary session centrally (never extends expires_at; marks expired if time elapsed)
CREATE OR REPLACE FUNCTION public.verify_car_view_session(
  p_session_token_hash text
)
RETURNS TABLE (
  is_valid boolean,
  reason text,
  session_id uuid,
  card_token_hash text,
  issued_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  server_now timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.car_view_sessions%ROWTYPE;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN QUERY SELECT false, 'session_expired'::text, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, v_now;
    RETURN;
  END IF;

  SELECT *
  INTO v_row
  FROM public.car_view_sessions s
  WHERE s.session_token_hash = p_session_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'session_expired'::text, NULL::uuid, NULL::text, NULL::timestamptz, NULL::timestamptz, NULL::timestamptz, v_now;
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL OR v_row.status = 'revoked' THEN
    RETURN QUERY SELECT false, 'session_expired'::text, v_row.session_id, NULL::text, v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now;
    RETURN;
  END IF;

  IF v_now >= v_row.expires_at OR v_row.status = 'expired' THEN
    IF v_row.status = 'active' THEN
      UPDATE public.car_view_sessions
      SET status = 'expired'
      WHERE id = v_row.id AND status = 'active';
    END IF;
    RETURN QUERY SELECT false, 'session_expired'::text, v_row.session_id, NULL::text, v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now;
    RETURN;
  END IF;

  IF v_row.status <> 'active' THEN
    RETURN QUERY SELECT false, 'session_expired'::text, v_row.session_id, NULL::text, v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now;
    RETURN;
  END IF;

  UPDATE public.car_view_sessions
  SET last_accessed_at = v_now
  WHERE id = v_row.id;

  RETURN QUERY SELECT true, 'valid'::text, v_row.session_id, v_row.card_token_hash, v_row.issued_at, v_row.expires_at, v_row.revoked_at, v_now;
END;
$$;

-- 3. Permanently revoke a temporary session (cannot be reactivated)
CREATE OR REPLACE FUNCTION public.invalidate_car_view_session(
  p_session_token_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN false;
  END IF;

  UPDATE public.car_view_sessions
  SET
    revoked_at = COALESCE(revoked_at, v_now),
    status = 'revoked'
  WHERE session_token_hash = p_session_token_hash;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.create_car_view_session(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_car_view_session(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.invalidate_car_view_session(text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_car_view_session(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_car_view_session(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.invalidate_car_view_session(text) TO service_role;
