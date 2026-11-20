/**
 * Sesión de autenticación de Supabase (Anónima, Google OAuth o Correo).
 *
 * - Por defecto, cada teléfono obtiene su propio usuario anónimo sin requerir registro.
 * - Con "Continuar con Google", el usuario inicia sesión con 1 solo toque.
 * - Los tokens se guardan cifrados (SecureStore en móvil, AsyncStorage en web).
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { env } from '@/config/env';

void WebBrowser.maybeCompleteAuthSession();

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch en segundos. */
  expiresAt: number;
  userId: string;
  email?: string | null;
}

export type CloudAuthErrorCode = 'not_configured' | 'anonymous_disabled' | 'network' | 'server';

export class CloudAuthError extends Error {
  constructor(message: string, readonly code: CloudAuthErrorCode) {
    super(message);
    this.name = 'CloudAuthError';
  }
}

export const SESSION_STORAGE_KEY = 'ahorratech.cloud-session';
/** Se renueva el token si vence en menos de este margen. */
const REFRESH_MARGIN_SECONDS = 60;

export interface SessionStore {
  get: () => Promise<string | null>;
  set: (value: string) => Promise<void>;
  remove: () => Promise<void>;
}

/** SecureStore en el teléfono; en la vista web (solo desarrollo) no existe. */
const defaultStore: SessionStore =
  Platform.OS === 'web'
    ? {
        get: () => AsyncStorage.getItem(SESSION_STORAGE_KEY),
        set: (v) => AsyncStorage.setItem(SESSION_STORAGE_KEY, v),
        remove: () => AsyncStorage.removeItem(SESSION_STORAGE_KEY),
      }
    : {
        get: () => SecureStore.getItemAsync(SESSION_STORAGE_KEY),
        set: (v) => SecureStore.setItemAsync(SESSION_STORAGE_KEY, v),
        remove: () => SecureStore.deleteItemAsync(SESSION_STORAGE_KEY),
      };

export interface AuthOptions {
  url?: string;
  anonKey?: string;
  fetchImpl?: typeof fetch;
  store?: SessionStore;
  nowSeconds?: () => number;
}

export interface GoogleAuthOptions extends AuthOptions {
  redirectUrl?: string;
  openAuthSession?: (url: string, redirectUrl: string) => Promise<{ type: string; url?: string }>;
}

function parseSession(raw: unknown): CloudSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const accessToken = r.access_token ?? r.accessToken;
  const refreshToken = r.refresh_token ?? r.refreshToken;
  const user = r.user as Record<string, unknown> | undefined;
  const userId = user?.id ?? r.userId;
  const email = (typeof user?.email === 'string' ? user.email : typeof r.email === 'string' ? r.email : null) ?? null;
  let expiresAt = r.expires_at ?? r.expiresAt;
  if (typeof expiresAt !== 'number' && typeof r.expires_in === 'number') {
    expiresAt = Math.floor(Date.now() / 1000) + r.expires_in;
  }
  if (
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    typeof userId !== 'string' ||
    typeof expiresAt !== 'number'
  ) {
    return null;
  }
  const session: CloudSession = { accessToken, refreshToken, userId, expiresAt };
  if (email) session.email = email;
  return session;
}

export async function readStoredSession(store: SessionStore = defaultStore): Promise<CloudSession | null> {
  try {
    const raw = await store.get();
    return raw ? parseSession(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

async function authRequest(path: string, body: object, opts: Required<Pick<AuthOptions, 'url' | 'anonKey' | 'fetchImpl'>>) {
  let response: Response;
  try {
    response = await opts.fetchImpl(`${opts.url}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: opts.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new CloudAuthError('Sin conexión con el servidor.', 'network');
  }
  const data: unknown = await response.json().catch(() => null);
  return { response, data };
}

let inFlight: Promise<CloudSession> | null = null;

/**
 * Devuelve una sesión válida: la guardada, una renovada o una nueva sesión anónima.
 * Las llamadas simultáneas comparten la misma solicitud.
 */
export function getCloudSession(options: AuthOptions = {}): Promise<CloudSession> {
  if (!inFlight) {
    inFlight = resolveSession(options).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function resolveSession(options: AuthOptions): Promise<CloudSession> {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;
  const now = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  if (!url || !anonKey) {
    throw new CloudAuthError('Los servicios en la nube no están configurados.', 'not_configured');
  }
  const req = { url, anonKey, fetchImpl };

  const stored = await readStoredSession(store);
  if (stored && stored.expiresAt - now() > REFRESH_MARGIN_SECONDS) {
    return stored;
  }

  if (stored) {
    const { response, data } = await authRequest('token?grant_type=refresh_token', { refresh_token: stored.refreshToken }, req);
    const refreshed = response.ok ? parseSession(data) : null;
    if (refreshed) {
      await store.set(JSON.stringify(refreshed));
      return refreshed;
    }
    if (response.status >= 500) throw new CloudAuthError('El servidor no responde. Intenta más tarde.', 'server');
    // Token revocado o vencido: se crea una nueva identidad anónima.
    await store.remove().catch(() => undefined);
  }

  const { response, data } = await authRequest('signup', { data: {} }, req);
  const created = response.ok ? parseSession(data) : null;
  if (created) {
    await store.set(JSON.stringify(created));
    return created;
  }
  const errorCode = (data as { error_code?: string; code?: string } | null)?.error_code;
  if (response.status === 422 || errorCode === 'anonymous_provider_disabled') {
    throw new CloudAuthError('El servidor no tiene habilitado el acceso anónimo.', 'anonymous_disabled');
  }
  throw new CloudAuthError(`No se pudo iniciar sesión en la nube (error ${response.status}).`, 'server');
}

/**
 * URL de redirección para OAuth:
 * - En Expo Go genera: `exp://.../--/auth/callback`
 * - En build de producción genera: `ahorratech://auth/callback`
 * - Si Linking falla (como en tests de Jest), recurre a `ahorratech://auth/callback`
 */
export function getAuthRedirectUrl(custom?: string): string {
  if (custom) return custom;
  try {
    return Linking.createURL('auth/callback');
  } catch {
    return 'ahorratech://auth/callback';
  }
}

/** Inicia sesión con Google en 1 solo toque abriendo la ventana del sistema. */
export async function signInWithGoogle(options: GoogleAuthOptions = {}): Promise<CloudSession> {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;

  if (!url || !anonKey) {
    throw new CloudAuthError('Los servicios en la nube no están configurados.', 'not_configured');
  }

  const redirectUrl = getAuthRedirectUrl(options.redirectUrl);
  const authUrl = `${url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectUrl)}`;

  const openSession = options.openAuthSession ?? ((u: string, r: string) => WebBrowser.openAuthSessionAsync(u, r));
  const result = await openSession(authUrl, redirectUrl);

  if (result.type !== 'success' || !result.url) {
    // En Android, el deep link de callback.tsx puede haber guardado la sesión
    // justo antes o al momento de cerrar el navegador.
    const alreadySaved = await readStoredSession(store);
    if (alreadySaved) {
      return alreadySaved;
    }
    throw new CloudAuthError('Inicio de sesión cancelado.', 'server');
  }

  const resultUrl = result.url;
  const hashIdx = resultUrl.indexOf('#');
  const queryIdx = resultUrl.indexOf('?');
  const rawParams = hashIdx !== -1 ? resultUrl.slice(hashIdx + 1) : queryIdx !== -1 ? resultUrl.slice(queryIdx + 1) : '';
  const params = new URLSearchParams(rawParams);

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  const expiresIn = params.get('expires_in');
  const code = params.get('code');

  if (code && !accessToken) {
    const { response, data } = await authRequest(
      'token?grant_type=pkce',
      { auth_code: code },
      { url, anonKey, fetchImpl }
    );
    if (response.ok) {
      const session = parseSession(data);
      if (session) {
        await store.set(JSON.stringify(session));
        return session;
      }
    }
  }

  if (!accessToken || !refreshToken) {
    throw new CloudAuthError('No se recibieron credenciales de Google.', 'server');
  }

  let userId = `google-${Date.now()}`;
  let email: string | null = null;
  try {
    const userRes = await fetchImpl(`${url}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` },
    });
    if (userRes.ok) {
      const userData = (await userRes.json()) as { id?: string; email?: string } | null;
      if (userData?.id) userId = userData.id;
      if (userData?.email) email = userData.email;
    }
  } catch {
    // Si la llamada falla, continuamos con los datos del token
  }

  const expiresAt = Math.floor(Date.now() / 1000) + (expiresIn ? Number(expiresIn) : 3600);
  const session: CloudSession = { accessToken, refreshToken, userId, expiresAt };
  if (email) session.email = email;

  await store.set(JSON.stringify(session));
  return session;
}

/** Inicia sesión con correo y contraseña. */
export async function signInWithEmail(
  email: string,
  pass: string,
  options: AuthOptions = {}
): Promise<CloudSession> {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;

  if (!url || !anonKey) {
    throw new CloudAuthError('Los servicios en la nube no están configurados.', 'not_configured');
  }

  const cleanEmail = email.trim().toLowerCase();
  const { response, data } = await authRequest(
    'token?grant_type=password',
    { email: cleanEmail, password: pass },
    { url, anonKey, fetchImpl }
  );

  if (!response.ok) {
    const err = data as { error_description?: string; msg?: string; message?: string } | null;
    const message = err?.error_description ?? err?.msg ?? err?.message ?? 'Credenciales incorrectas.';
    throw new CloudAuthError(message, 'server');
  }

  const session = parseSession(data);
  if (!session) {
    throw new CloudAuthError('Respuesta de autenticación inválida.', 'server');
  }

  await store.set(JSON.stringify(session));
  return session;
}

/** Registra una nueva cuenta con correo y contraseña. */
export async function signUpWithEmail(
  email: string,
  pass: string,
  options: AuthOptions = {}
): Promise<CloudSession> {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;

  if (!url || !anonKey) {
    throw new CloudAuthError('Los servicios en la nube no están configurados.', 'not_configured');
  }

  const cleanEmail = email.trim().toLowerCase();
  const { response, data } = await authRequest(
    'signup',
    { email: cleanEmail, password: pass },
    { url, anonKey, fetchImpl }
  );

  if (!response.ok) {
    const err = data as { error_description?: string; msg?: string; message?: string } | null;
    const message = err?.error_description ?? err?.msg ?? err?.message ?? 'No se pudo crear la cuenta.';
    throw new CloudAuthError(message, 'server');
  }

  const session = parseSession(data);
  if (session && session.accessToken) {
    await store.set(JSON.stringify(session));
    return session;
  }

  throw new CloudAuthError('Cuenta creada. Revisa tu correo si requiere confirmación.', 'server');
}

/** Cierra sesión en la nube y elimina las credenciales del teléfono. */
export async function signOutCloudSession(options: AuthOptions = {}): Promise<void> {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;

  const stored = await readStoredSession(store);
  if (stored && url && anonKey) {
    try {
      await fetchImpl(`${url}/auth/v1/logout`, {
        method: 'POST',
        headers: { apikey: anonKey, Authorization: `Bearer ${stored.accessToken}` },
      });
    } catch {
      // Ignora errores de red en logout
    }
  }
  await store.remove().catch(() => undefined);
}

/** Descarta la sesión guardada (ej. tras un 401) para forzar una nueva. */
export async function clearCloudSession(store: SessionStore = defaultStore): Promise<void> {
  await store.remove().catch(() => undefined);
}
