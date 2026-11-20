# ⚡ AhorraTech — Control de energía y presupuesto

[![CI](https://github.com/AlbertoMamaniD/Gerencia/actions/workflows/ci.yml/badge.svg)](https://github.com/AlbertoMamaniD/Gerencia/actions/workflows/ci.yml)

Aplicación móvil (Android / iOS) para controlar el consumo eléctrico del hogar y el gasto en bolivianos (Bs). Permite registrar y calibrar la lectura acumulada con una **foto del medidor** (OCR con Google Gemini) o ingreso manual, controlando el presupuesto mensual y avisando antes de exceder el límite.

---

## Funcionalidades

| Pantalla | Qué hace |
|---|---|
| **Inicio** | Gasto del ciclo en Bs, progreso del presupuesto, proyección al cierre, lectura del medidor, consejos de ahorro y gráfico de consumo semanal. |
| **Escanear** | Foto del medidor (cámara o galería) → lectura automática por IA en el servidor → el usuario **revisa y confirma** antes de calibrar. Funciona también con ingreso manual. Respaldo opcional y privado en Supabase. |
| **Presupuesto** | Meta mensual de gasto en Bs, alerta anticipada porcentual (70–90 %), con cálculo automático de meta diaria y compatibilidad con Tarifa Dignidad. |
| **Ajustes** | Tema (sistema / claro / oscuro), tarifa de SETAR y día de inicio del ciclo, notificación de prueba y reinicio de ciclo de facturación. |

Alertas en la app y notificaciones locales por **presupuesto cerca del límite** y **presupuesto agotado**, con espera anti-spam por ciclo.

---

## Diseño

- **Identidad:** azul marino profundo + cian eléctrico, derivados del logotipo. Tarjeta principal en azul marino; superficies claras para leer datos.
- **Modo claro y oscuro** (sigue al sistema o se elige en Ajustes).
- **Tipografía:** Inter (400/500/600/700) con números tabulares para montos y consumos.
- **Accesibilidad:** contraste WCAG 2.2 AA verificado por pruebas automáticas en ambos temas, áreas táctiles ≥ 48 dp, etiquetas para lectores de pantalla, estados que no dependen solo del color, soporte de tamaño de fuente del sistema y de "reducir movimiento".
- **Responsive:** probado de 320 dp a tablets (ancho máximo de contenido 640 dp). En pantallas < 360 dp los encabezados y la tarjeta principal usan un diseño compacto.

---

## Stack

| Área | Tecnología |
|---|---|
| Framework | Expo SDK 58 · React Native 0.88 · React 19.3 |
| Navegación | Expo Router (rutas en `src/app/`) |
| Lenguaje | TypeScript 6 (strict) |
| Estado | Zustand 4 + AsyncStorage (escritura agrupada para ahorrar batería) |
| Gráficos | react-native-gifted-charts · react-native-svg |
| Animación | Reanimated 4 |
| Pruebas | Jest (jest-expo) · Testing Library for React Native 14 |
| Calidad | ESLint (eslint-config-expo) · expo-doctor · GitHub Actions |

---

## Estructura

```
src/
├── app/                 # Rutas (Expo Router): solo composición de pantallas
│   ├── (tabs)/          # Inicio, Escanear, Presupuesto, Ajustes
│   └── _layout.tsx      # Fuentes, splash, tema y servicios globales
├── components/
│   ├── ui/              # Sistema de diseño: AppText, Button, Card, TextField, Banner…
│   ├── layout/          # Screen, ScreenHeader, ErrorBoundary
│   ├── dashboard/       # BudgetHeroCard, MeterActionCard, WeeklyConsumptionCard, EnergySavingCard
│   └── scanner/         # Viewfinder, ReadingReviewCard, CaptureHistory, ScanSteps
├── domain/              # Lógica pura y probada: facturación, medidor, alertas, validación
├── services/            # OCR, sesión y respaldo en Supabase, notificaciones
├── store/               # Store global, migraciones y almacenamiento agrupado
├── hooks/               # Notificaciones, flujo del escáner, datos derivados
├── theme/               # Tokens, temas claro/oscuro, utilidades de color
├── config/              # Variables de entorno públicas
└── utils/               # Formatos en español (Bs, kWh, fechas)
supabase/
├── schema.sql           # Esquema base
├── migrations/          # Endurecimiento de seguridad (RLS, bucket privado, cuota OCR)
├── functions/ocr-meter/ # Edge Function: OCR con Gemini sin exponer la clave
└── tests/               # Pruebas de seguridad SQL
```

### Modelo del medidor

La app gestiona las lecturas del medidor de luz:

- Cada lectura nueva mayor que la anterior registra el **consumo incremental** del período y lo asigna al día correspondiente.
- El **gasto del ciclo** = (lectura actual − lectura al inicio del ciclo) × tarifa.
- Al iniciar un nuevo ciclo (manual o por fecha de corte), la base se actualiza para reiniciar el contador a cero.

---

## Seguridad

| Riesgo | Mitigación |
|---|---|
| Clave de Gemini en el APK | El OCR corre en una **Edge Function** de Supabase con cuota por usuario (`consume_ocr_quota`). La app nunca almacena la clave en el cliente. |
| Fotos de medidores expuestas | Bucket privado (`public = false`) en Supabase Storage con RLS por usuario (`storage.foldername(name)[1] = auth.uid()::text`). Límite estricto de 5 MB y solo JPEG/PNG/WebP. |
| Inyección de datos | Validación previa de imágenes (redimensión y conversión local a JPEG) y validación en Edge Function. |
| Fuga entre usuarios | RLS en todas las tablas con `auth.uid()`. |
| Tokens de sesión | Guardados cifrados con **SecureStore**; respaldo de Android desactivado. |

---

## CI/CD

- **`ci.yml`** (push y PR a `main`/`develop`): tipos → lint sin warnings → pruebas con cobertura (zona horaria de Bolivia) → expo-doctor → pruebas de seguridad SQL (RLS) en PostgreSQL → chequeo de la Edge Function → búsqueda de claves expuestas → exportación del bundle Android y web.
- **`eas-build.yml`** (manual): genera el APK en EAS. Requiere el secreto `EXPO_TOKEN`.

Guía detallada de ejecución y compilación: [COMO_HACER_CORRER_Y_COMPILAR.md](./COMO_HACER_CORRER_Y_COMPILAR.md).

---

## Licencia

Proyecto desarrollado para la materia de Taller de Grado / Gerencia Tecnológica. Todos los derechos reservados.
