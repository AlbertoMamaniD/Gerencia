BEGIN;

CREATE TABLE IF NOT EXISTS public.ocr_reading_cache (
    owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    image_hash text NOT NULL CHECK (image_hash ~ '^[a-f0-9]{64}$'),
    lease_id uuid,
    lease_until timestamptz,
    payload jsonb CHECK (jsonb_typeof(payload) = 'object'),
    confirmed_kwh numeric(12, 4) CHECK (confirmed_kwh BETWEEN 0 AND 9999999),
    PRIMARY KEY (owner_id, image_hash),
    CHECK (
      (payload IS NULL AND lease_id IS NOT NULL AND lease_until IS NOT NULL AND confirmed_kwh IS NULL)
      OR (payload IS NOT NULL AND lease_id IS NULL AND lease_until IS NULL)
    )
);

ALTER TABLE public.ocr_reading_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ocr_reading_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ocr_reading_cache TO service_role;

-- Un análisis por cuenta e imagen. La reserva caduca si la función se interrumpe.
CREATE OR REPLACE FUNCTION public.claim_ocr_reading(p_owner_id uuid, p_image_hash text, p_lease_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  saved jsonb;
BEGIN
  SELECT jsonb_build_object('payload', payload, 'confirmed_kwh', confirmed_kwh)
  INTO saved FROM public.ocr_reading_cache
  WHERE owner_id = p_owner_id AND image_hash = p_image_hash AND payload IS NOT NULL;
  IF FOUND THEN RETURN saved; END IF;

  INSERT INTO public.ocr_reading_cache AS cache (owner_id, image_hash, lease_id, lease_until)
  VALUES (p_owner_id, p_image_hash, p_lease_id, clock_timestamp() + interval '45 seconds')
  ON CONFLICT (owner_id, image_hash) DO UPDATE
    SET lease_id = EXCLUDED.lease_id, lease_until = EXCLUDED.lease_until
    WHERE cache.payload IS NULL AND cache.lease_until <= clock_timestamp();
  IF FOUND THEN RETURN jsonb_build_object('claimed', true); END IF;

  SELECT jsonb_build_object('payload', payload, 'confirmed_kwh', confirmed_kwh)
  INTO saved FROM public.ocr_reading_cache
  WHERE owner_id = p_owner_id AND image_hash = p_image_hash AND payload IS NOT NULL;
  RETURN saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_ocr_reading(p_owner_id uuid, p_image_hash text, p_kwh numeric)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.ocr_reading_cache
  SET confirmed_kwh = p_kwh
  WHERE owner_id = p_owner_id AND image_hash = p_image_hash
    AND p_kwh BETWEEN 0 AND 9999999 AND p_kwh = round(p_kwh, 4)
    AND payload -> 'reading' -> 'is_meter' = 'true'::jsonb
    AND payload -> 'reading' ->> 'outcome' IS DISTINCT FROM 'no_energy_register';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_ocr_reading(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_ocr_reading(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ocr_reading(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_ocr_reading(uuid, text, numeric) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
