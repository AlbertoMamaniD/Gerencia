-- ==============================================================================
-- AHORRATECH - ARQUITECTURA DE BASE DE DATOS EMPRESARIAL (POSTGRESQL / SUPABASE)
-- ==============================================================================
-- Grado de Cumplimiento: 3NF (Tercera Forma Normal) + IoT Timeseries Pattern + Multi-Tenancy RLS
-- Diseñado para control de telemetría IoT (ESP32 + PZEM-004T), calibración OCR,
-- tarifas reguladas de Bolivia (CRE, DELAPAZ, ELFEC) y facturación a inquilinos en Bs.
-- ==============================================================================

-- 1. EXTENSIONES
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. FUNCIÓN DE ACTUALIZACIÓN AUTOMÁTICA DE TIMESTAMPS (Best Practice)
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 3. ORGANIZACIONES / PROPIETARIOS (Multi-Tenancy)
CREATE TABLE IF NOT EXISTS public.organizations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(150) NOT NULL,
    tax_id VARCHAR(50),                         -- NIT o CI en Bolivia
    phone VARCHAR(20) NOT NULL,
    plan_tier VARCHAR(20) DEFAULT 'free' CHECK (plan_tier IN ('free', 'starter', 'pro_edificio')),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TRIGGER trg_organizations_updated_at
BEFORE UPDATE ON public.organizations
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 4. PERFILES DE USUARIO (Vinculados a Supabase Auth)
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
    full_name VARCHAR(150) NOT NULL,
    phone VARCHAR(20),
    role VARCHAR(20) DEFAULT 'landlord' CHECK (role IN ('superadmin', 'landlord', 'tenant', 'technician')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TRIGGER trg_profiles_updated_at
BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 5. INMUEBLES FÍSICOS (Propiedades / Edificios / Casas de Alquiler)
CREATE TABLE IF NOT EXISTS public.properties (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    name VARCHAR(150) NOT NULL,                  -- Ej: "Edificio Los Álamos", "Casa San Pedro"
    address TEXT NOT NULL,
    city VARCHAR(50) DEFAULT 'Santa Cruz',       -- Santa Cruz, La Paz, Cochabamba, El Alto, Tarija
    distributor VARCHAR(50) DEFAULT 'CRE',       -- CRE, DELAPAZ, ELFEC, ENDE
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TRIGGER trg_properties_updated_at
BEFORE UPDATE ON public.properties
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 6. TARIFAS ELÉCTRICAS REGULADAS (Normativa AETN Bolivia)
-- Precisiones decimales fijadas con NUMERIC para evitar errores de redondeo en dinero
CREATE TABLE IF NOT EXISTS public.tariff_plans (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    distributor VARCHAR(50) NOT NULL,            -- CRE, DELAPAZ, ELFEC
    category VARCHAR(50) DEFAULT 'Domiciliaria',
    fixed_charge_bs NUMERIC(10, 2) DEFAULT 12.50,-- Cargo fijo mensual en Bs
    rate_tier1_bs NUMERIC(10, 4) DEFAULT 0.6500, -- 0 - 100 kWh (Bs/kWh)
    rate_tier2_bs NUMERIC(10, 4) DEFAULT 0.8500, -- 101 - 300 kWh (Bs/kWh)
    rate_tier3_bs NUMERIC(10, 4) DEFAULT 1.2500, -- Más de 300 kWh (Bs/kWh)
    street_lighting_pct NUMERIC(5, 2) DEFAULT 10.0, -- Tasa Alumbrado público (%)
    waste_management_bs NUMERIC(10, 2) DEFAULT 15.00, -- Tasa de Aseo Urbano en Bs
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.tariff_plans (distributor, category, fixed_charge_bs, rate_tier1_bs, rate_tier2_bs, rate_tier3_bs)
VALUES 
    ('CRE', 'Domiciliaria', 12.80, 0.6700, 0.8750, 1.2900),
    ('DELAPAZ', 'Domiciliaria', 11.50, 0.6200, 0.8300, 1.2200),
    ('ELFEC', 'Domiciliaria', 12.00, 0.6400, 0.8500, 1.2500)
ON CONFLICT DO NOTHING;

-- 7. UNIDADES O SUB-MEDICIONES (Departamentos, Cuartos de Inquilinos, Zonas)
CREATE TABLE IF NOT EXISTS public.meter_units (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    property_id UUID REFERENCES public.properties(id) ON DELETE CASCADE,
    assigned_tenant_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    tariff_plan_id UUID REFERENCES public.tariff_plans(id),
    name VARCHAR(100) NOT NULL,                  -- Ej: "Dpto 101", "Cuarto 3", "Tienda PB"
    monthly_budget_bs NUMERIC(10, 2) DEFAULT 180.00,
    cycle_start_day INT DEFAULT 1 CHECK (cycle_start_day BETWEEN 1 AND 28),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TRIGGER trg_meter_units_updated_at
BEFORE UPDATE ON public.meter_units
FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 8. DISPOSITIVOS HARDWARE IOT (ESP32 + PZEM-004T + Relay)
CREATE TABLE IF NOT EXISTS public.devices (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    unit_id UUID UNIQUE REFERENCES public.meter_units(id) ON DELETE CASCADE,
    mac_address VARCHAR(17) UNIQUE NOT NULL,     -- MAC física única
    api_key VARCHAR(64) UNIQUE NOT NULL,         -- Token de autorización REST/WebSockets
    firmware_version VARCHAR(20) DEFAULT '1.0.0',
    relay_state BOOLEAN DEFAULT TRUE,            -- Estado de corte remoto (ON/OFF)
    is_online BOOLEAN DEFAULT FALSE,
    last_ping TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 9. TELEMETRÍA DE ALTA FRECUENCIA (Series temporales IoT)
CREATE TABLE IF NOT EXISTS public.telemetry_readings (
    id BIGSERIAL PRIMARY KEY,
    device_id UUID REFERENCES public.devices(id) ON DELETE CASCADE,
    voltage NUMERIC(5, 1) NOT NULL,              -- Tensión V (220V)
    current NUMERIC(6, 2) NOT NULL,              -- Corriente A
    power NUMERIC(7, 1) NOT NULL,                -- Potencia W
    energy_kwh NUMERIC(10, 2) NOT NULL,          -- Acumulado kWh
    frequency NUMERIC(4, 1) DEFAULT 50.0,        -- Hz (50Hz en Bolivia)
    power_factor NUMERIC(3, 2) DEFAULT 0.98,     -- cos phi
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 10. AGREGADOS DIARIOS PRECALCULADOS (IoT Rollup Pattern - Cero latencia en gráficos)
CREATE TABLE IF NOT EXISTS public.daily_energy_aggregates (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    device_id UUID REFERENCES public.devices(id) ON DELETE CASCADE,
    reading_date DATE NOT NULL,
    total_kwh NUMERIC(10, 2) NOT NULL,
    cost_bs NUMERIC(10, 2) NOT NULL,
    peak_power_w NUMERIC(7, 1) NOT NULL,
    min_voltage NUMERIC(5, 1) NOT NULL,
    max_voltage NUMERIC(5, 1) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (device_id, reading_date)
);

-- 11. AUDITORÍA Y CALIBRACIÓN CON FOTO (OCR Multimodal)
CREATE TABLE IF NOT EXISTS public.meter_scans (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    unit_id UUID REFERENCES public.meter_units(id) ON DELETE CASCADE,
    performed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    photo_url TEXT NOT NULL,                     -- URL en Supabase Storage
    detected_kwh NUMERIC(12, 4) NOT NULL,        -- Lectura confirmada del medidor
    hardware_kwh NUMERIC(12, 4) NOT NULL,        -- Lectura anterior en la app
    difference_kwh NUMERIC(12, 4) NOT NULL,      -- Desfase para calibración
    meter_serial VARCHAR(50),                    -- Nº de serie físico
    ocr_confidence NUMERIC(5, 2) DEFAULT 98.0,
    status VARCHAR(20) DEFAULT 'calibrated' CHECK (status IN ('pending', 'calibrated', 'rejected')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 11b. CONFIGURACIÓN DEL HOGAR Y PRESUPUESTO (Cloud Sync por Usuario)
CREATE TABLE IF NOT EXISTS public.household_settings (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    monthly_budget_bs NUMERIC(10, 2) NOT NULL DEFAULT 180.00,
    cost_per_kwh NUMERIC(10, 4) NOT NULL DEFAULT 0.8500,
    billing_cycle_start_day INT NOT NULL DEFAULT 1 CHECK (billing_cycle_start_day BETWEEN 1 AND 28),
    cut_protection_watts INT NOT NULL DEFAULT 3500,
    last_meter_kwh NUMERIC(10, 2) DEFAULT 0.00,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 12. RECIBOS MENSUALES DE COBRO (EN BOLIVIANOS)
CREATE TABLE IF NOT EXISTS public.monthly_bills (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    unit_id UUID REFERENCES public.meter_units(id) ON DELETE CASCADE,
    billing_period VARCHAR(7) NOT NULL,          -- Formato YYYY-MM
    start_kwh NUMERIC(10, 2) NOT NULL,
    end_kwh NUMERIC(10, 2) NOT NULL,
    total_kwh NUMERIC(10, 2) NOT NULL,
    total_bs NUMERIC(10, 2) NOT NULL,            -- Monto en Bs para cobrar al inquilino
    is_paid BOOLEAN DEFAULT FALSE,
    paid_at TIMESTAMP WITH TIME ZONE,
    qr_payment_payload TEXT,                     -- Payload de QR Simple Bolivia
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 13. ÍNDICES DE ALTO RENDIMIENTO (Query Optimization)
CREATE INDEX IF NOT EXISTS idx_telemetry_device_time ON public.telemetry_readings (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_daily_device_date ON public.daily_energy_aggregates (device_id, reading_date DESC);
CREATE INDEX IF NOT EXISTS idx_scans_unit ON public.meter_scans (unit_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_owner ON public.meter_scans (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bills_unit ON public.monthly_bills (unit_id, billing_period);
CREATE INDEX IF NOT EXISTS idx_devices_unit ON public.devices (unit_id);

-- 14. SEGURIDAD Y POLÍTICAS ROW LEVEL SECURITY (RLS)
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meter_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_energy_aggregates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meter_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_settings ENABLE ROW LEVEL SECURITY;

-- 14b. POLÍTICAS DE CONFIGURACIÓN DEL HOGAR (household_settings)
DROP POLICY IF EXISTS "Users can insert their own settings" ON public.household_settings;
DROP POLICY IF EXISTS "Users can update their own settings" ON public.household_settings;
DROP POLICY IF EXISTS "Users can read their own settings" ON public.household_settings;

CREATE POLICY "Users can insert their own settings" ON public.household_settings
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can update their own settings" ON public.household_settings
    FOR UPDATE TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users can read their own settings" ON public.household_settings
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

GRANT ALL ON public.household_settings TO authenticated;
REVOKE ALL ON public.household_settings FROM anon;

-- 14c. POLÍTICAS DE AUDITORÍA Y LECTURA CON FOTO (meter_scans)
DROP POLICY IF EXISTS "Owner inserts meter_scans" ON public.meter_scans;
DROP POLICY IF EXISTS "Owner reads meter_scans" ON public.meter_scans;

CREATE POLICY "Owner inserts meter_scans" ON public.meter_scans
    FOR INSERT TO authenticated
    WITH CHECK (
        owner_id = auth.uid()
        AND photo_url LIKE auth.uid()::text || '/%'
    );

CREATE POLICY "Owner reads meter_scans" ON public.meter_scans
    FOR SELECT TO authenticated
    USING (owner_id = auth.uid());

REVOKE ALL ON public.meter_scans FROM anon;

-- Propietario lee todo lo de su organización
CREATE POLICY "Landlord access properties" ON public.properties
    FOR ALL USING (
        organization_id IN (
            SELECT organization_id FROM public.profiles WHERE id = auth.uid()
        )
    );

-- Inquilino lee solo su unidad asignada; Propietario lee todas las unidades de su propiedad
CREATE POLICY "Tenant and Landlord access units" ON public.meter_units
    FOR ALL USING (
        assigned_tenant_id = auth.uid()
        OR property_id IN (
            SELECT p.id FROM public.properties p
            JOIN public.profiles pr ON pr.organization_id = p.organization_id
            WHERE pr.id = auth.uid()
        )
    );

-- Inquilinos y Propietarios leen sus facturas
CREATE POLICY "Access monthly bills" ON public.monthly_bills
    FOR SELECT USING (
        unit_id IN (
            SELECT u.id FROM public.meter_units u
            WHERE u.assigned_tenant_id = auth.uid()
            OR u.property_id IN (
                SELECT p.id FROM public.properties p
                JOIN public.profiles pr ON pr.organization_id = p.organization_id
                WHERE pr.id = auth.uid()
            )
        )
    );

-- Inquilinos y Propietarios leen telemetría agregada
CREATE POLICY "Access daily aggregates" ON public.daily_energy_aggregates
    FOR SELECT USING (
        device_id IN (
            SELECT d.id FROM public.devices d
            JOIN public.meter_units u ON u.id = d.unit_id
            WHERE u.assigned_tenant_id = auth.uid()
            OR u.property_id IN (
                SELECT p.id FROM public.properties p
                JOIN public.profiles pr ON pr.organization_id = p.organization_id
                WHERE pr.id = auth.uid()
            )
        )
    );

-- 14d. STORAGE: BUCKET PRIVADO PARA FOTOS DE MEDIDORES (meter-photos)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('meter-photos', 'meter-photos', false, 5242880, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE
    SET public = false,
        file_size_limit = 5242880,
        allowed_mime_types = ARRAY['image/jpeg'];

DROP POLICY IF EXISTS "Owner uploads meter-photos" ON storage.objects;
DROP POLICY IF EXISTS "Owner reads meter-photos" ON storage.objects;

CREATE POLICY "Owner uploads meter-photos" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'meter-photos'
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

CREATE POLICY "Owner reads meter-photos" ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id = 'meter-photos'
        AND (storage.foldername(name))[1] = auth.uid()::text
    );

-- 14e. CONTROL DE CUOTA DIARIA OCR POR USUARIO
CREATE TABLE IF NOT EXISTS public.ocr_usage (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    usage_date DATE NOT NULL DEFAULT CURRENT_DATE,
    request_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, usage_date)
);

ALTER TABLE public.ocr_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ocr_usage FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_ocr_quota(p_daily_limit INTEGER DEFAULT 30)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_count INTEGER;
BEGIN
    IF v_user IS NULL THEN
        RETURN FALSE;
    END IF;

    INSERT INTO public.ocr_usage (user_id, usage_date, request_count)
    VALUES (v_user, CURRENT_DATE, 1)
    ON CONFLICT (user_id, usage_date)
    DO UPDATE SET request_count = public.ocr_usage.request_count + 1
    RETURNING request_count INTO v_count;

    RETURN v_count <= LEAST(GREATEST(p_daily_limit, 1), 200);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ocr_quota(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_ocr_quota(INTEGER) TO authenticated;

-- 15. FUNCIÓN RPC PARA INGESTIÓN IOT DESDE ESP32 (Autenticación nativa por API Key)
CREATE OR REPLACE FUNCTION public.ingest_esp32_telemetry(
    p_mac_address VARCHAR(17),
    p_api_key VARCHAR(64),
    p_voltage NUMERIC(5, 1),
    p_current NUMERIC(6, 2),
    p_power NUMERIC(7, 1),
    p_energy_kwh NUMERIC(10, 2),
    p_frequency NUMERIC(4, 1) DEFAULT 50.0,
    p_power_factor NUMERIC(3, 2) DEFAULT 0.98
)
RETURNS JSONB AS $$
DECLARE
    v_device_id UUID;
    v_relay_state BOOLEAN;
BEGIN
    SELECT id, relay_state INTO v_device_id, v_relay_state
    FROM public.devices
    WHERE mac_address = p_mac_address AND api_key = p_api_key;

    IF v_device_id IS NULL THEN
        RAISE EXCEPTION 'Dispositivo no autorizado o credenciales inválidas' USING ERRCODE = '28000';
    END IF;

    -- Actualizar estado de ping y presencia online
    UPDATE public.devices
    SET is_online = TRUE, last_ping = NOW()
    WHERE id = v_device_id;

    -- Registrar lectura de alta frecuencia
    INSERT INTO public.telemetry_readings (
        device_id, voltage, current, power, energy_kwh, frequency, power_factor
    ) VALUES (
        v_device_id, p_voltage, p_current, p_power, p_energy_kwh, p_frequency, p_power_factor
    );

    RETURN jsonb_build_object(
        'status', 'ok',
        'relay_state', v_relay_state,
        'timestamp', EXTRACT(EPOCH FROM NOW())
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;


-- Lecturas reproducibles por cuenta e imagen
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
