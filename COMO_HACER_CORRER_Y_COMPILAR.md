# 🚀 Guía Definitiva: Cómo Hacer Correr y Compilar la APK — AhorraTech

Este manual detalla paso a paso cómo ejecutar la aplicación en desarrollo (en tu celular con **Expo Go**), cómo conectarla a la nube y al hardware, y cómo compilar el archivo instalador **APK de Android** para producción o defensa de proyecto.

---

## 📋 Requisitos Previos

1. **Node.js** (versión 18, 20 o 22 recomendada).
2. **Git** instalado.
3. En tu teléfono móvil Android:
   - Descarga la aplicación **Expo Go** desde Google Play Store.
   - Asegúrate de estar conectado a la misma red Wi-Fi que tu computadora (o usa el modo túnel).

---

## ⚙️ 1. Configuración de Variables de Entorno (`.env`)

En la raíz del proyecto (`C:\GERENCIA`), configura la URL, la clave pública de Supabase y el nombre de la función:

```env
EXPO_PUBLIC_SUPABASE_URL=https://tu_proyecto.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=tu_clave_publica_de_supabase_aqui
EXPO_PUBLIC_OCR_FUNCTION=hyper-endpoint
```

> Guarda `GEMINI_API_KEY` en **Supabase → Edge Functions → Secrets**. Las fotos confirmadas se respaldan en el bucket privado `meter-photos`.

---

## 📱 2. Cómo Hacer Correr la App en tu Celular (Modo Desarrollo)

Abre una terminal PowerShell en la carpeta del proyecto (`C:\GERENCIA`) y sigue una de estas dos opciones:

### Opción A: Red Wi-Fi Local (Más rápida y recomendada)
Si tu PC y tu celular están en la misma red Wi-Fi, ejecuta este comando en PowerShell:

```powershell
$env:REACT_NATIVE_PACKAGER_HOSTNAME="192.168.0.11"; npx expo start --lan -c
```

*(Si tu IP local cambia, revisa tu IP con el comando `ipconfig` en el adaptador Wi-Fi y reemplaza el `192.168.0.11`)*.

1. Aparecerá un código QR en la consola.
2. Abre la app **Expo Go** en tu celular.
3. Toca en **"Scan QR code"** y apunta a la pantalla.
4. El paquete se descargará en tu teléfono y la app abrirá inmediatamente.

### Opción B: Modo Túnel con Ngrok (Para cualquier red o datos móviles)
Si tienes problemas con el Wi-Fi, adaptadores virtuales o estás usando datos móviles en el celular:

```powershell
npx expo start --tunnel ngrok -c
```

> **¿Por qué `-c`?** La bandera `-c` limpia la caché de Metro Bundler asegurando que cargue los cambios más recientes del archivo `.env` y las imágenes.

---

## 📦 3. Cómo Compilar y Generar el APK Independiente (Android)

El archivo instalador `.apk` permite instalar la aplicación directamente en cualquier celular Android sin depender de Expo Go ni de tener la computadora encendida.

El proyecto ya cuenta con la configuración oficial en [`eas.json`](file:///c:/GERENCIA/eas.json) con el perfil `preview` configurado para generar un archivo APK directo (`buildType: "apk"`).

### Pasos para compilar:

#### Paso 3.1: Iniciar sesión en Expo Application Services (EAS)
En la terminal ejecuta:
```powershell
npx eas-cli@latest login
```
- Si ya tienes cuenta en [expo.dev](https://expo.dev), ingresa tu usuario y contraseña.
- Si no tienes cuenta, crea una gratis en [expo.dev/signup](https://expo.dev/signup) (tarda menos de 1 minuto).

#### Paso 3.2: Vincular el proyecto en EAS (Solo se hace la primera vez)
```powershell
npx eas-cli@latest project:init
```
Presiona `Enter` para aceptar la vinculación con tu cuenta de Expo.

#### Paso 3.3: Lanzar la compilación de la APK en la nube
Ejecuta el siguiente comando:
```powershell
npx eas-cli@latest build -p android --profile preview
```

**¿Qué hace este comando?**
1. Empaqueta el código fuente y lo envía a los servidores en la nube de EAS Build.
2. Compila el código nativo de Android en máquinas dedicadas de Expo (no necesitas tener Android Studio ni gigas de SDKs instalados en tu computadora).
3. Al finalizar (tarda aproximadamente entre 5 a 10 minutos), la terminal te mostrará un **código QR y un enlace directo de descarga**.
4. Abres el enlace en el navegador de tu celular, descargas el archivo `application.apk` e instalas la app.

---

## 🗄️ 4. Base de Datos y Almacenamiento en Supabase

El backend utiliza Supabase PostgreSQL y Supabase Storage:

### Estructura disponible:
- **Bucket Storage:** `meter-photos` (Bucket privado con RLS para almacenar las fotografías de las calibraciones de los medidores).
- **Tabla de Configuración del Hogar (Cloud Sync):** `public.household_settings` (Guarda automáticamente el presupuesto en Bs, tarifa por kWh, día de cobro y potencia de corte para restaurar en caso de cambio o formateo de celular).
- **Tabla de Auditoría:** `public.meter_scans` (Registra la fecha, foto URL, kWh leídos por IA, kWh del hardware y diferencia).
- **Tablas de Tarifas y Consumo:** `tariff_plans` (SETAR, CRE, DELAPAZ, ELFEC), `daily_energy_aggregates`.

Si necesitas reiniciar o verificar el esquema SQL completo, el archivo maestro se encuentra en [`supabase/schema.sql`](file:///c:/GERENCIA/supabase/schema.sql). Incluye todas las tablas, buckets de Storage y políticas RLS seguras.

---

## 📸 5. Escáner óptico del medidor

La pestaña **Escanear** permite fotografiar el medidor de luz de tu domicilio para registrar la lectura acumulada:

1. Presiona **Tomar foto** o **Galería** (o **Ingresar lectura a mano**).
2. Encuadra los dígitos, el punto decimal y la unidad. Arrastra el marco para moverlo y sus bordes o esquinas para cambiar su tamaño. Puedes acercar la foto con dos dedos o con los botones de zoom, y empezar de nuevo con **Restablecer recorte**.
3. Presiona **Analizar recorte** o **Analizar foto completa**. Cuando dos lecturas coinciden, la app muestra los kWh. Si el visor queda dudoso, ajusta el recorte o escribe lo que ves. Puedes reintentar si el análisis se interrumpe.
4. Compara la lectura con la foto antes de confirmar. Si el valor retrocede o salta más de 500 kWh, escribe la lectura que ves en el medidor para confirmar la calibración.

### Despliegue en GERENCIA

Los APK llaman a `hyper-endpoint`. Supabase empaqueta ese endpoint desde `supabase/functions/ocr-meter/index.ts` según `supabase/config.toml`. Usa la CLI de Supabase v3 autenticada para actualizar el código.

```powershell
npx supabase functions deploy hyper-endpoint --remote=hchigziyarizebvcqwub --use-api
```

### Inicio de sesión con Google

- En **Supabase → Auth → URL Configuration**, agrega `ahorratech://auth/callback` a las URL de redirección. Si distribuyes la app web, agrega también la URL de ese sitio terminada en `/auth/callback`.
- En el cliente OAuth web de **Google Cloud**, usa `https://hchigziyarizebvcqwub.supabase.co/auth/v1/callback` como URI de redirección autorizada.
- Para probar Google en Android, instala un APK de vista previa generado con `npx eas-cli@latest build --platform android --profile preview`. El APK registra `ahorratech://auth/callback` para volver a Ajustes y mostrar tu cuenta. Expo Go sirve para probar las pantallas y el escáner.

---

## 🛠️ 6. Solución de Problemas Frecuentes (Troubleshooting)

### Error: "Something went wrong / java.io.IOException: Failed to download remote update"
- **Causa:** Tu celular intentó conectarse a una IP virtual (como la de WSL o loopback `127.0.0.1`) en lugar de tu IP Wi-Fi física.
- **Solución:** Corre el comando forzando tu IP de red:
  ```powershell
  $env:REACT_NATIVE_PACKAGER_HOSTNAME="192.168.0.11"; npx expo start --lan -c
  ```

### Error: "Couldn't create a signed tunnel URL for this project"
- **Causa:** No estás autenticado en Expo para usar sus túneles propietarios.
- **Solución:** Usa el túnel con ngrok (ya incluido en el proyecto):
  ```powershell
  npx expo start --tunnel ngrok -c
  ```

### Verificación de integridad del código:
Antes de compilar o hacer cambios importantes, puedes verificar que no existan errores de tipos o dependencias con:
```powershell
npx tsc --noEmit        # Verifica TypeScript (debe dar 0 errores)
npx expo-doctor         # Verifica dependencias de Expo (20/20 checks)
```
