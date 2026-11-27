-- Pruebas de seguridad (RLS). Se ejecutan en CI sobre PostgreSQL con supabase/tests/00_supabase_stub.sql.
-- Cualquier "FALLO" aborta la ejecución.
\set ON_ERROR_STOP on
INSERT INTO auth.users VALUES ('11111111-1111-1111-1111-111111111111'), ('22222222-2222-2222-2222-222222222222') ON CONFLICT DO NOTHING;

-- Usuario A inserta su lectura y su foto
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
INSERT INTO public.meter_scans (photo_url, detected_kwh, hardware_kwh, difference_kwh)
VALUES ('11111111-1111-1111-1111-111111111111/meter_a.jpg', 120.0135, 100.0001, 20.0134);
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.meter_scans
    WHERE detected_kwh = 120.0135 AND hardware_kwh = 100.0001 AND difference_kwh = 20.0134
  ) THEN
    RAISE EXCEPTION 'FALLO: el respaldo alteró los decimales de la lectura';
  END IF;
  RAISE NOTICE 'OK: el respaldo conserva los cuatro decimales de la lectura';
END $$;
INSERT INTO storage.objects (bucket_id, name) VALUES ('meter-photos', '11111111-1111-1111-1111-111111111111/meter_a.jpg');
SELECT 'A ve sus filas: ' || count(*) FROM public.meter_scans;
SELECT 'cuota A (1..3): ' || public.consume_ocr_quota(2) || ',' || public.consume_ocr_quota(2) || ',' || public.consume_ocr_quota(2);

-- Usuario B no ve lo de A ni puede escribir en la carpeta de A
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
SELECT 'B ve filas de A: ' || count(*) FROM public.meter_scans;
SELECT 'B ve fotos de A: ' || count(*) FROM storage.objects;
DO $$ BEGIN
  INSERT INTO public.meter_scans (photo_url, detected_kwh, hardware_kwh, difference_kwh)
  VALUES ('11111111-1111-1111-1111-111111111111/robada.jpg', 1, 1, 0);
  RAISE EXCEPTION 'FALLO: B escribió en la carpeta de A';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK: B bloqueado en carpeta ajena';
END $$;
DO $$ BEGIN
  INSERT INTO storage.objects (bucket_id, name) VALUES ('meter-photos', '11111111-1111-1111-1111-111111111111/x.jpg');
  RAISE EXCEPTION 'FALLO: B subió foto a carpeta de A';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK: B no sube a carpeta ajena';
END $$;
DO $$ BEGIN
  UPDATE public.meter_scans SET detected_kwh = 0;
  RAISE NOTICE 'OK: UPDATE no afecta filas (sin política)';
END $$;
DO $$ BEGIN
  INSERT INTO public.meter_scans (photo_url, detected_kwh, hardware_kwh, difference_kwh)
  VALUES ('22222222-2222-2222-2222-222222222222/x.jpg', -5, 1, 0);
  RAISE EXCEPTION 'FALLO: aceptó kWh negativo';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK: valores inválidos rechazados';
END $$;

-- Rol anónimo (solo anon key, sin sesión): nada
RESET ROLE;
SET ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', false);
DO $$ BEGIN
  PERFORM count(*) FROM public.meter_scans;
  RAISE EXCEPTION 'FALLO: anon pudo leer meter_scans';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK: anon no lee meter_scans';
END $$;
DO $$ BEGIN
  PERFORM public.consume_ocr_quota(5);
  RAISE EXCEPTION 'FALLO: anon pudo usar cuota OCR';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK: anon no usa OCR';
END $$;
RESET ROLE;
SELECT 'bucket privado: ' || (NOT public) || ', limite: ' || file_size_limit || ', tipos: ' || array_to_string(allowed_mime_types, ',') FROM storage.buckets WHERE id = 'meter-photos';

SET ROLE authenticated;
DO $$ BEGIN
  PERFORM count(*) FROM public.ocr_reading_cache;
  RAISE EXCEPTION 'FALLO: acceso directo a lecturas de OCR';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK: la caché de OCR es privada';
END $$;
DO $$ BEGIN
  PERFORM public.claim_ocr_reading('11111111-1111-1111-1111-111111111111', repeat('a', 64), gen_random_uuid());
  RAISE EXCEPTION 'FALLO: un cliente pudo reservar una lectura directamente';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'OK: solo el servidor puede reservar lecturas';
END $$;
RESET ROLE;

SET ROLE service_role;
DO $$
DECLARE
  owner_a uuid := '11111111-1111-1111-1111-111111111111';
  owner_b uuid := '22222222-2222-2222-2222-222222222222';
  photo_hash text := repeat('a', 64);
  lease uuid := gen_random_uuid();
  replacement uuid := gen_random_uuid();
  data jsonb := '{"model":"test","reading":{"is_meter":true,"kwh":27}}';
  result jsonb;
BEGIN
  IF public.claim_ocr_reading(owner_a, photo_hash, lease) IS DISTINCT FROM '{"claimed":true}'::jsonb THEN
    RAISE EXCEPTION 'FALLO: el primer análisis no obtuvo la reserva';
  END IF;
  IF public.claim_ocr_reading(owner_a, photo_hash, replacement) IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO: dos análisis obtuvieron la misma reserva';
  END IF;
  UPDATE public.ocr_reading_cache SET lease_until = now() - interval '1 second'
    WHERE owner_id = owner_a AND image_hash = photo_hash;
  IF public.claim_ocr_reading(owner_a, photo_hash, replacement) IS DISTINCT FROM '{"claimed":true}'::jsonb THEN
    RAISE EXCEPTION 'FALLO: la reserva que expiró sigue bloqueando la foto';
  END IF;
  UPDATE public.ocr_reading_cache SET payload = data, lease_id = NULL, lease_until = NULL
    WHERE owner_id = owner_a AND image_hash = photo_hash AND lease_id = replacement;
  FOR attempt IN 1..20 LOOP
    result := public.claim_ocr_reading(owner_a, photo_hash, gen_random_uuid());
    IF result->'payload' IS DISTINCT FROM data THEN RAISE EXCEPTION 'FALLO: cambió la lectura en el intento %', attempt; END IF;
  END LOOP;
  IF public.confirm_ocr_reading(owner_b, photo_hash, 400) THEN
    RAISE EXCEPTION 'FALLO: otra cuenta pudo corregir la lectura';
  END IF;
  IF public.confirm_ocr_reading(owner_a, photo_hash, 0.00125) OR NOT public.confirm_ocr_reading(owner_a, photo_hash, 0.002) THEN
    RAISE EXCEPTION 'FALLO: la corrección no respeta cuatro decimales';
  END IF;
  result := public.claim_ocr_reading(owner_a, photo_hash, gen_random_uuid());
  IF (result->>'confirmed_kwh')::numeric IS DISTINCT FROM 0.002 THEN RAISE EXCEPTION 'FALLO: la corrección no persistió'; END IF;
  IF public.claim_ocr_reading(owner_b, photo_hash, lease) IS DISTINCT FROM '{"claimed":true}'::jsonb THEN
    RAISE EXCEPTION 'FALLO: la foto compartió resultado entre cuentas';
  END IF;
  UPDATE public.ocr_reading_cache
    SET payload = '{"model":"test","reading":{"is_meter":true,"kwh":null,"outcome":"no_energy_register"}}',
        lease_id = NULL, lease_until = NULL
    WHERE owner_id = owner_b AND image_hash = photo_hash AND lease_id = lease;
  IF public.confirm_ocr_reading(owner_b, photo_hash, 0.002) THEN
    RAISE EXCEPTION 'FALLO: se corrigió una foto sin registro de energía';
  END IF;
  RAISE NOTICE 'OK: 20 lecturas idénticas, recuperación de reservas y correcciones aisladas por cuenta';
END $$;
RESET ROLE;
SELECT 'search_path RPC: ' || array_to_string(proconfig, ',') FROM pg_proc WHERE proname = 'ingest_esp32_telemetry';

-- Verificaciones finales (abortan si algo no quedó seguro)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'meter-photos' AND public) THEN
    RAISE EXCEPTION 'FALLO: el bucket meter-photos es público';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE policyname LIKE 'Allow %' AND tablename IN ('meter_scans', 'objects')) THEN
    RAISE EXCEPTION 'FALLO: quedan políticas abiertas';
  END IF;
  RAISE NOTICE 'OK: configuración de seguridad verificada';
END $$;
