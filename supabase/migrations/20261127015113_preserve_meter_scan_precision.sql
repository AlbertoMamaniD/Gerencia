-- Mantiene el rango previo de ocho dígitos enteros y conserva cuatro decimales.
ALTER TABLE public.meter_scans
  ALTER COLUMN detected_kwh TYPE NUMERIC(12, 4),
  ALTER COLUMN hardware_kwh TYPE NUMERIC(12, 4),
  ALTER COLUMN difference_kwh TYPE NUMERIC(12, 4);
