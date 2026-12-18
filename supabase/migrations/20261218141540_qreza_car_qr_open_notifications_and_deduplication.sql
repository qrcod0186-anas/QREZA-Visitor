-- QREZA Car QR Open Notifications & Deduplication Migration
-- Target Supabase Project (DEV): upelseojppxdafoahudi
-- Note: Already applied on DEV; stored here for repository documentation and source sync. Do NOT re-apply on DEV.

-- 1 & 2. Add session_id to owner_notifications with FK to car_view_sessions(session_id) ON DELETE SET NULL
ALTER TABLE public.owner_notifications
  ADD COLUMN IF NOT EXISTS session_id uuid NULL;

ALTER TABLE public.owner_notifications
  ALTER COLUMN alert_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'owner_notifications'
      AND c.conname = 'owner_notifications_session_id_fkey'
  ) THEN
    ALTER TABLE public.owner_notifications
      ADD CONSTRAINT owner_notifications_session_id_fkey
      FOREIGN KEY (session_id)
      REFERENCES public.car_view_sessions(session_id)
      ON DELETE SET NULL;
  END IF;
END;
$$;

-- 3. Update notification_type CHECK constraint to allow car_visitor_alert and qr_view_opened
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  FOR v_constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'owner_notifications'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%notification_type%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.owner_notifications DROP CONSTRAINT IF EXISTS %I',
      v_constraint_name
    );
  END LOOP;
END;
$$;

ALTER TABLE public.owner_notifications
  ADD CONSTRAINT owner_notifications_notification_type_check
  CHECK (notification_type IN ('car_visitor_alert', 'qr_view_opened'));

-- 4 & 5. Deduplication unique indexes on owner_notifications(alert_id) and owner_notifications(session_id)
CREATE UNIQUE INDEX IF NOT EXISTS owner_notifications_alert_id_unique_idx
  ON public.owner_notifications (alert_id);

CREATE UNIQUE INDEX IF NOT EXISTS owner_notifications_session_id_unique_idx
  ON public.owner_notifications (session_id);

-- 6. Update public.create_car_view_session(text, text) for 120s sessions and atomic QR open notifications
DROP FUNCTION IF EXISTS public.create_car_view_session(text, text, integer);

CREATE OR REPLACE FUNCTION public.create_car_view_session(
  p_session_token_hash text,
  p_card_token_hash text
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
  v_expires timestamptz := v_now + interval '120 seconds';
  v_card_id uuid;
  v_owner_user_id uuid;
  v_session_id uuid;
  v_notify_on_qr_scan boolean := false;
BEGIN
  IF p_session_token_hash IS NULL OR p_session_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_session_token_hash';
  END IF;

  IF p_card_token_hash IS NULL OR p_card_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid_card_token_hash';
  END IF;

  -- Verify active car QR card
  SELECT c.id
  INTO v_card_id
  FROM public.qr_cards c
  JOIN public.services s ON s.id = c.service_id
  WHERE c.qr_token_hash = p_card_token_hash
    AND c.status = 'active'
    AND s.service_code = 'car'
  LIMIT 1;

  IF v_card_id IS NULL THEN
    RAISE EXCEPTION 'card_unavailable';
  END IF;

  -- Verify active card activation / owner
  SELECT ca.user_id
  INTO v_owner_user_id
  FROM public.card_activations ca
  WHERE ca.card_id = v_card_id
    AND ca.deactivated_at IS NULL
  LIMIT 1;

  IF v_owner_user_id IS NULL THEN
    RAISE EXCEPTION 'card_owner_unavailable';
  END IF;

  -- Create independent 120-second temporary view session
  INSERT INTO public.car_view_sessions (
    session_token_hash,
    card_token_hash,
    card_id,
    status,
    issued_at,
    expires_at,
    created_at
  )
  VALUES (
    p_session_token_hash,
    p_card_token_hash,
    v_card_id,
    'active',
    v_now,
    v_expires,
    v_now
  )
  RETURNING car_view_sessions.session_id
  INTO v_session_id;

  -- Read QR scan notification preference (defaults to false if no record exists)
  SELECT COALESCE(p.notify_on_qr_scan, false)
  INTO v_notify_on_qr_scan
  FROM public.qr_card_notification_preferences p
  WHERE p.card_id = v_card_id
    AND p.owner_user_id = v_owner_user_id
  LIMIT 1;

  IF COALESCE(v_notify_on_qr_scan, false) IS TRUE THEN
    INSERT INTO public.owner_notifications (
      owner_user_id,
      card_id,
      session_id,
      notification_type,
      title,
      body
    )
    VALUES (
      v_owner_user_id,
      v_card_id,
      v_session_id,
      'qr_view_opened',
      'تم فتح بطاقة سيارتك',
      'قام أحد الزوار بمسح رمز QR وعرض صفحة سيارتك.'
    )
    ON CONFLICT (session_id) DO NOTHING;
  END IF;

  RETURN QUERY
  SELECT v_session_id, v_now, v_expires, v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.create_car_view_session(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_car_view_session(text, text) TO service_role;
