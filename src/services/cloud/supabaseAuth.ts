/**
 * Sesión de autenticación de Supabase (Anónima, Google OAuth o Correo).
 *
 * - Por defecto, cada teléfono obtiene su propio usuario anónimo sin requerir registro.
 * - Con "Continuar con Google", el usuario inicia sesión con 1 solo toque.
 * - Los tokens se guardan cifrados (SecureStore en móvil, AsyncStorage en web).
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isRunningInExpoGo } from 'expo';
import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync, getRandomBytesAsync } from 'expo-crypto';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { env } from '@/config/env';

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch en segundos. */
  expiresAt: number;
  userId: string;
  email?: string | null;
}

export type CloudAuthErrorCode = 'not_configured' | 'anonymous_disabled' | 'network' | 'server' | 'temporary' | 'cancelled';

export class CloudAuthError extends Error {
  constructor(message: string, readonly code: CloudAuthErrorCode) {
    super(message);
    this.name = 'CloudAuthError';
  }
}

export const SESSION_STORAGE_KEY = 'ahorratech.cloud-session';
/** Se renueva el token si vence en menos de este margen. */
const REFRESH_MARGIN_SECONDS = 60;
const AUTH_TIMEOUT_MS = 15_000;

export interface SessionStore {
  get: () => Promise<string | null>;
  set: (value: string) => Promise<void>;
  remove: () => Promise<void>;
}

/** SecureStore en el teléfono; en la vista web (solo desarrollo) no existe. */
const createSessionStore = (key: string): SessionStore =>
  Platform.OS === 'web'
    ? {
        get: () => AsyncStorage.getItem(key),
        set: (v) => AsyncStorage.setItem(key, v),
        remove: () => AsyncStorage.removeItem(key),
      }
    : {
        get: () => SecureStore.getItemAsync(key),
        set: (v) => SecureStore.setItemAsync(key, v),
        remove: () => SecureStore.deleteItemAsync(key),
      };

const defaultStore = createSessionStore(SESSION_STORAGE_KEY);
const GOOGLE_STORAGE_KEY = 'ahorratech.google-pkce';
const defaultGoogleStore: SessionStore = Platform.OS === 'web'
  ? {
      get: async () => window.sessionStorage.getItem(GOOGLE_STORAGE_KEY),
      set: async (value) => window.sessionStorage.setItem(GOOGLE_STORAGE_KEY, value),
      remove: async () => window.sessionStorage.removeItem(GOOGLE_STORAGE_KEY),
    }
  : createSessionStore(GOOGLE_STORAGE_KEY);

export interface AuthOptions {
  url?: string;
  anonKey?: string;
  fetchImpl?: typeof fetch;
  store?: SessionStore;
  nowSeconds?: () => number;
  forceRefresh?: boolean;
}

export interface GoogleAuthOptions extends AuthOptions {
  redirectUrl?: string;
  pendingStore?: SessionStore;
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
    !accessToken ||
    typeof refreshToken !== 'string' ||
    !refreshToken ||
    typeof userId !== 'string' ||
    !userId ||
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt)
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

async function authRequest(
  path: string,
  body: object,
  { url, anonKey, fetchImpl }: Required<Pick<AuthOptions, 'url' | 'anonKey' | 'fetchImpl'>>,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${url}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data: unknown = await response.json().catch((error: unknown) => {
      if (controller.signal.aborted) throw error;
      return null;
    });
    return { response, data };
  } catch {
    if (controller.signal.aborted) {
      throw new CloudAuthError('El servidor de cuentas tardó demasiado. Vuelve a intentar.', 'temporary');
    }
    throw new CloudAuthError('Sin conexión con el servidor.', 'network');
  } finally {
    clearTimeout(timer);
  }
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
  if (stored && !options.forceRefresh && stored.expiresAt - now() > REFRESH_MARGIN_SECONDS) {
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

const NATIVE_GOOGLE_REDIRECT = 'ahorratech://auth/callback';
const GOOGLE_ATTEMPT_MAX_AGE_MS = 15 * 60 * 1000;

export function getAuthRedirectUrl(custom?: string): string {
  return custom ?? (Platform.OS === 'web' ? Linking.createURL('auth/callback') : NATIVE_GOOGLE_REDIRECT);
}

interface GoogleCallback {
  code?: string;
  error?: string;
  errorCode?: string;
  errorDescription?: string;
}

function readGoogleCallback(callbackUrl: string, redirectUrl: string): GoogleCallback {
  const [base, query = ''] = callbackUrl.split('#')[0].split('?');
  const equivalentNative = redirectUrl === NATIVE_GOOGLE_REDIRECT && base === 'ahorratech:///auth/callback';
  if (base !== redirectUrl && !equivalentNative) {
    throw new CloudAuthError('Google volvió a una dirección inesperada. Revisa las URL de redirección en Supabase.', 'server');
  }
  const params = new URLSearchParams(query);
  const fragment = new URLSearchParams(callbackUrl.split('#')[1] ?? '');
  return {
    code: params.get('code') ?? undefined,
    error: params.get('error') ?? fragment.get('error') ?? undefined,
    errorCode: params.get('error_code') ?? fragment.get('error_code') ?? undefined,
    errorDescription: params.get('error_description') ?? fragment.get('error_description') ?? undefined,
  };
}

let googleCompletion: {
  code: string;
  store: SessionStore;
  promise: Promise<CloudSession>;
} | undefined;

function getGoogleCompletion(store: SessionStore) {
  return googleCompletion?.store === store ? googleCompletion : undefined;
}

/** Canje compartido por el navegador nativo y la ruta de retorno, incluso tras reabrir la app. */
export async function completeGoogleSignIn(
  callback: GoogleCallback,
  options: GoogleAuthOptions = {},
): Promise<CloudSession> {
  if (callback.error || callback.errorCode) {
    const providerError = [callback.error, callback.errorCode, callback.errorDescription].join(' ');
    if (/\b(?:invalid_client|unauthorized_client)\b/i.test(providerError)) {
      throw new CloudAuthError('Google rechazó la credencial del proveedor. Actualiza el Client Secret en Supabase.', 'server');
    }
    if (/\bredirect_uri_mismatch\b/i.test(providerError)) {
      throw new CloudAuthError('Google rechazó la URL de retorno. Revisa el callback de Supabase en Google Cloud.', 'server');
    }
    if (/\b(?:invalid_grant|bad_verification_code)\b/i.test(providerError)) {
      throw new CloudAuthError('El código de Google venció o ya se usó. Vuelve a iniciar sesión desde Ajustes.', 'server');
    }
    if (/\b(?:org_internal|administrative_policy_enforced)\b/i.test(providerError)) {
      throw new CloudAuthError('La política de Google bloqueó esta cuenta. Elige una cuenta autorizada para AhorraTech.', 'server');
    }
    if (callback.error === 'access_denied' && !callback.errorCode) {
      throw new CloudAuthError('Se rechazó el acceso de Google. Vuelve a elegir una cuenta.', 'server');
    }
    throw new CloudAuthError('Google no pudo autorizar la cuenta. Revisa la configuración del proveedor en Supabase.', 'server');
  }
  if (typeof callback.code !== 'string' || !callback.code || callback.code.length > 2048) {
    throw new CloudAuthError('Google no devolvió el código de acceso. Revisa la URL de redirección en Supabase.', 'server');
  }

  const pendingStore = options.pendingStore ?? defaultGoogleStore;
  const existing = getGoogleCompletion(pendingStore);
  if (existing?.code === callback.code) return existing.promise;

  const code = callback.code;
  const promise = exchangeGoogleCode(code, options, pendingStore);
  googleCompletion = { code, store: pendingStore, promise };
  try {
    return await promise;
  } catch (error) {
    if (googleCompletion?.promise === promise) googleCompletion = undefined;
    throw error;
  }
}

async function exchangeGoogleCode(code: string, options: GoogleAuthOptions, pendingStore: SessionStore) {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  const fetchImpl = options.fetchImpl ?? fetch;
  const store = options.store ?? defaultStore;
  if (!url || !anonKey) {
    throw new CloudAuthError('Los servicios en la nube no están configurados.', 'not_configured');
  }

  let attempt: { verifier?: string; expiresAt?: number; url?: string } | null = null;
  try {
    const raw = await pendingStore.get();
    attempt = raw ? JSON.parse(raw) : null;
  } catch {
    await pendingStore.remove().catch(() => undefined);
  }
  if (typeof attempt?.verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(attempt.verifier)
    || typeof attempt.expiresAt !== 'number' || !Number.isFinite(attempt.expiresAt) || attempt.expiresAt <= Date.now() || attempt.url !== url) {
    throw new CloudAuthError('El acceso de Google ya no está pendiente. Vuelve a iniciar sesión con Google.', 'server');
  }

  const { response, data } = await authRequest(
    'token?grant_type=pkce',
    { auth_code: code, code_verifier: attempt.verifier },
    { url, anonKey, fetchImpl },
  );
  if (response.status >= 500 || response.status === 429) {
    throw new CloudAuthError('El servidor de cuentas está temporalmente ocupado. Reintenta la conexión.', 'temporary');
  }
  const session = response.ok ? parseSession(data) : null;
  if (!session?.email) {
    throw new CloudAuthError('No se pudo completar el acceso de Google. Vuelve a iniciar sesión con Google.', 'server');
  }

  // Una renovación iniciada durante el acceso no debe sobrescribir la nueva cuenta.
  await inFlight?.catch(() => undefined);
  await store.set(JSON.stringify(session));
  await pendingStore.remove().catch(() => undefined);
  return session;
}

export async function signInWithGoogle(options: GoogleAuthOptions = {}): Promise<CloudSession | null> {
  const url = (options.url ?? env.supabaseUrl).replace(/\/+$/, '');
  const anonKey = options.anonKey ?? env.supabaseAnonKey;
  if (!url || !anonKey) {
    throw new CloudAuthError('Los servicios en la nube no están configurados.', 'not_configured');
  }
  if (!options.openAuthSession && isRunningInExpoGo()) {
    throw new CloudAuthError('Google requiere una compilación instalada de AhorraTech para volver a la app.', 'not_configured');
  }

  const redirectUrl = getAuthRedirectUrl(options.redirectUrl);
  const pendingStore = options.pendingStore ?? defaultGoogleStore;
  const randomBytes = await getRandomBytesAsync(32);
  const verifier = Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, verifier, { encoding: CryptoEncoding.BASE64 });
  const challenge = digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  googleCompletion = undefined;
  await pendingStore.set(JSON.stringify({ verifier, expiresAt: Date.now() + GOOGLE_ATTEMPT_MAX_AGE_MS, url }));
  const params = new URLSearchParams({
    provider: 'google',
    redirect_to: redirectUrl,
    code_challenge: challenge,
    code_challenge_method: 's256',
  });
  const authUrl = url + '/auth/v1/authorize?' + params.toString();
  if (Platform.OS === 'web' && !options.openAuthSession) {
    window.location.assign(authUrl);
    return null;
  }

  const openSession = options.openAuthSession ?? WebBrowser.openAuthSessionAsync;
  const result = await openSession(authUrl, redirectUrl);
  if (result.type === 'success' && result.url) {
    return completeGoogleSignIn(readGoogleCallback(result.url, redirectUrl), options);
  }

  // En Android el navegador puede cerrarse mientras Expo Router procesa el mismo enlace.
  const completion = getGoogleCompletion(pendingStore);
  if (completion) return completion.promise;
  throw new CloudAuthError('Inicio de sesión cancelado.', 'cancelled');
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
  if (store === defaultStore) {
    googleCompletion = undefined;
    await defaultGoogleStore.remove().catch(() => undefined);
  }
}
