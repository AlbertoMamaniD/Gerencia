import {
  CloudAuthError,
  completeGoogleSignIn,
  getCloudSession,
  readStoredSession,
  signInWithEmail,
  signInWithGoogle,
  signOutCloudSession,
  signUpWithEmail,
} from '../cloud/supabaseAuth';

jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async () => new Uint8Array(32).fill(15),
  digestStringAsync: async () => '+/challenge=',
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
}));

jest.mock('expo-secure-store', () => {
  const values = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => values.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { values.set(key, value); },
    deleteItemAsync: async (key: string) => { values.delete(key); },
  };
});

const res = (status: number, body: unknown) =>
  ({ ok: status < 300, status, json: () => Promise.resolve(body) }) as unknown as Response;

function memoryStore(initial: string | null = null) {
  let value = initial;
  return {
    get: jest.fn(async () => value),
    set: jest.fn(async (v: string) => {
      value = v;
    }),
    remove: jest.fn(async () => {
      value = null;
    }),
    peek: () => value,
  };
}

const NOW = 1_800_000_000;
const tokens = (id: string, exp = NOW + 3600, email?: string) => ({
  access_token: `jwt-${id}`,
  refresh_token: `rt-${id}`,
  expires_at: exp,
  user: { id, email },
});
const opts = (fetchImpl: jest.Mock, store: ReturnType<typeof memoryStore>) => ({
  url: 'https://demo.supabase.co/',
  anonKey: 'anon',
  fetchImpl,
  store,
  nowSeconds: () => NOW,
});

describe('getCloudSession', () => {
  it('sin configuración no hace llamadas', async () => {
    const fetchImpl = jest.fn();
    await expect(getCloudSession({ ...opts(fetchImpl, memoryStore()), url: '' })).rejects.toMatchObject({
      code: 'not_configured',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('crea una sesión anónima y la guarda', async () => {
    const store = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('u1')));
    const s = await getCloudSession(opts(fetchImpl, store));
    expect(s).toEqual({ accessToken: 'jwt-u1', refreshToken: 'rt-u1', expiresAt: NOW + 3600, userId: 'u1' });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://demo.supabase.co/auth/v1/signup');
    expect(JSON.parse(store.peek() ?? '{}').userId).toBe('u1');
  });

  it('invoca fetch con un receptor compatible con el navegador', async () => {
    const browserFetch = jest.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(res(200, tokens('browser-user')));
    });
    await expect(getCloudSession(opts(browserFetch, memoryStore()))).resolves.toMatchObject({ userId: 'browser-user' });
  });

  it('reutiliza la sesión vigente sin llamar al servidor', async () => {
    const store = memoryStore(JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 3600, userId: 'u1' }));
    const fetchImpl = jest.fn();
    expect((await getCloudSession(opts(fetchImpl, store))).accessToken).toBe('a');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('renueva el token cuando está por vencer', async () => {
    const store = memoryStore(JSON.stringify({ accessToken: 'a', refreshToken: 'r-old', expiresAt: NOW + 10, userId: 'u1' }));
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('u1')));
    const s = await getCloudSession(opts(fetchImpl, store));
    expect(fetchImpl.mock.calls[0][0]).toContain('grant_type=refresh_token');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ refresh_token: 'r-old' });
    expect(s.accessToken).toBe('jwt-u1');
  });

  it('renueva el token de la cuenta vinculada cuando la Edge Function lo rechaza', async () => {
    const store = memoryStore(JSON.stringify(tokens('google-user', NOW + 3600, 'casa@example.com')));
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('google-user', NOW + 7200, 'casa@example.com')));
    await expect(getCloudSession({ ...opts(fetchImpl, store), forceRefresh: true })).resolves.toMatchObject({
      userId: 'google-user', email: 'casa@example.com', expiresAt: NOW + 7200,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toContain('grant_type=refresh_token');
  });

  it('si el refresh token fue revocado crea una identidad nueva', async () => {
    const store = memoryStore(JSON.stringify({ accessToken: 'a', refreshToken: 'bad', expiresAt: NOW - 5, userId: 'u1' }));
    const fetchImpl = jest.fn().mockResolvedValueOnce(res(400, {})).mockResolvedValueOnce(res(200, tokens('u2')));
    expect((await getCloudSession(opts(fetchImpl, store))).userId).toBe('u2');
  });

  it('servidor caído al renovar: error sin borrar la sesión', async () => {
    const store = memoryStore(JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW - 5, userId: 'u1' }));
    const fetchImpl = jest.fn().mockResolvedValue(res(503, {}));
    await expect(getCloudSession(opts(fetchImpl, store))).rejects.toMatchObject({ code: 'server' });
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('acceso anónimo deshabilitado en el proyecto', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(res(422, { error_code: 'anonymous_provider_disabled' }));
    await expect(getCloudSession(opts(fetchImpl, memoryStore()))).rejects.toMatchObject({ code: 'anonymous_disabled' });
  });

  it('sin red y respuestas inválidas', async () => {
    await expect(
      getCloudSession(opts(jest.fn().mockRejectedValue(new TypeError('x')), memoryStore()))
    ).rejects.toBeInstanceOf(CloudAuthError);
    await expect(getCloudSession(opts(jest.fn().mockResolvedValue(res(200, { nope: 1 })), memoryStore()))).rejects.toMatchObject({
      code: 'server',
    });
  });

  it('las llamadas simultáneas comparten una sola solicitud', async () => {
    const store = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('u1')));
    const [a, b] = await Promise.all([getCloudSession(opts(fetchImpl, store)), getCloudSession(opts(fetchImpl, store))]);
    expect(a).toEqual(b);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('almacenamiento corrupto se trata como sin sesión', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(res(200, { ...tokens('u3'), expires_at: undefined, expires_in: 3600 }));
    const s = await getCloudSession(opts(fetchImpl, memoryStore('{no json')));
    expect(s.userId).toBe('u3');
    expect(s.expiresAt).toBeGreaterThan(0);
  });
});

describe('signInWithEmail y signUpWithEmail', () => {
  it('inicia sesión con correo y contraseña exitosamente', async () => {
    const store = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('u-mail', NOW + 3600, 'casa@correo.com')));
    const s = await signInWithEmail('Casa@correo.com', 'secreto123', opts(fetchImpl, store));
    expect(s.userId).toBe('u-mail');
    expect(s.email).toBe('casa@correo.com');
    expect(JSON.parse(store.peek() ?? '{}').email).toBe('casa@correo.com');
    expect(fetchImpl.mock.calls[0][0]).toContain('grant_type=password');
  });

  it('error al iniciar sesión con credenciales inválidas', async () => {
    const store = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(400, { error_description: 'Invalid credentials' }));
    await expect(signInWithEmail('a@b.com', 'bad', opts(fetchImpl, store))).rejects.toThrow('Invalid credentials');
  });

  it('registra una cuenta nueva con correo y guarda sesión', async () => {
    const store = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('u-new', NOW + 3600, 'nuevo@correo.com')));
    const s = await signUpWithEmail('nuevo@correo.com', 'clave123', opts(fetchImpl, store));
    expect(s.userId).toBe('u-new');
    expect(s.email).toBe('nuevo@correo.com');
  });

  it('cierra sesión y borra credenciales', async () => {
    const store = memoryStore(JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW + 3600, userId: 'u1' }));
    const fetchImpl = jest.fn().mockResolvedValue(res(200, {}));
    await signOutCloudSession(opts(fetchImpl, store));
    expect(store.remove).toHaveBeenCalled();
    expect(await readStoredSession(store)).toBeNull();
  });

  it('inicia sesión con Google procesando la URL de callback', async () => {
    const store = memoryStore();
    const pendingStore = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('u-google', NOW + 3600, 'google@gmail.com')));
    const openAuthSession = jest.fn().mockResolvedValue({
      type: 'success',
      url: 'ahorratech://auth/callback?code=one-time-code',
    });
    const s = await signInWithGoogle({
      ...opts(fetchImpl, store),
      pendingStore,
      openAuthSession,
    });
    expect(s).toMatchObject({ userId: 'u-google', email: 'google@gmail.com' });
    expect(JSON.parse(store.peek() ?? '{}').email).toBe('google@gmail.com');
    const [authorizeUrl, redirect] = openAuthSession.mock.calls[0];
    expect(redirect).toBe('ahorratech://auth/callback');
    expect(authorizeUrl).toContain('code_challenge=-_challenge&code_challenge_method=s256');
    expect(fetchImpl.mock.calls[0][0]).toContain('/auth/v1/token?grant_type=pkce');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
      auth_code: 'one-time-code',
      code_verifier: '0f'.repeat(32),
    });
    expect(pendingStore.peek()).toBeNull();
  });

  it('cancela el flujo de Google si el usuario cierra el navegador', async () => {
    const store = memoryStore(JSON.stringify(tokens('anonymous')));
    const fetchImpl = jest.fn();
    const openAuthSession = jest.fn().mockResolvedValue({ type: 'dismiss' });
    await expect(
      signInWithGoogle({
        ...opts(fetchImpl, store),
        pendingStore: memoryStore(),
        openAuthSession,
      })
    ).rejects.toThrow('Inicio de sesión cancelado.');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await readStoredSession(store))?.userId).toBe('anonymous');
  });

  it('acepta el mismo retorno nativo codificado con tres barras', async () => {
    const store = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('google', NOW + 3600, 'g@example.com')));
    await expect(signInWithGoogle({
      ...opts(fetchImpl, store), pendingStore: memoryStore(),
      openAuthSession: async () => ({ type: 'success', url: 'ahorratech:///auth/callback?code=native-return' }),
    })).resolves.toMatchObject({ userId: 'google' });
  });

  it('conserva el intento Google ante una caída temporal y permite reintentar su canje', async () => {
    const store = memoryStore();
    const pendingStore = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValueOnce(res(503, { error_code: 'unexpected_failure' }))
      .mockResolvedValueOnce(res(200, tokens('google', NOW + 3600, 'g@example.com')));
    const options = { ...opts(fetchImpl, store), pendingStore };
    await expect(signInWithGoogle({
      ...options, openAuthSession: async () => ({ type: 'success', url: 'ahorratech://auth/callback?code=retry-this' }),
    })).rejects.toMatchObject({ code: 'temporary' });
    expect(pendingStore.peek()).not.toBeNull();
    await expect(completeGoogleSignIn({ code: 'retry-this' }, options)).resolves.toMatchObject({ userId: 'google' });
    expect(pendingStore.peek()).toBeNull();
  });

  it('completa el callback una sola vez si lo reciben el navegador y la ruta', async () => {
    const store = memoryStore();
    const pendingStore = memoryStore();
    const fetchImpl = jest.fn().mockResolvedValue(res(200, tokens('google', NOW + 3600, 'g@example.com')));
    const options = { ...opts(fetchImpl, store), pendingStore };
    const openAuthSession = jest.fn(async () => {
      await completeGoogleSignIn({ code: 'shared-code' }, options);
      return { type: 'success', url: 'ahorratech://auth/callback?code=shared-code' };
    });
    await expect(signInWithGoogle({ ...options, openAuthSession })).resolves.toMatchObject({ userId: 'google' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rechaza un código si la app no inició el acceso', async () => {
    const fetchImpl = jest.fn();
    await expect(completeGoogleSignIn({ code: 'unsolicited' }, {
      ...opts(fetchImpl, memoryStore()), pendingStore: memoryStore(),
    })).rejects.toThrow('Vuelve a iniciar sesión con Google.');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('identifica una credencial de Google inválida sin mostrar el detalle bruto del proveedor', async () => {
    const fetchImpl = jest.fn();
    await expect(completeGoogleSignIn({
      error: 'server_error', errorCode: 'unexpected_failure',
      errorDescription: 'Unable to exchange external code: invalid_client: private-diagnostic',
    }, { ...opts(fetchImpl, memoryStore()), pendingStore: memoryStore() }))
      .rejects.toMatchObject({ message: 'Google rechazó la credencial del proveedor. Actualiza el Client Secret en Supabase.' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('recupera la sesión de Google de SecureStore y la quita al cerrar sesión', async () => {
    const config = {
      url: 'https://demo.supabase.co', anonKey: 'anon',
      fetchImpl: jest.fn().mockResolvedValue(res(200, tokens('secure-user', NOW + 3600, 'g@example.com'))),
    };
    await signInWithGoogle({
      ...config,
      openAuthSession: async () => ({ type: 'success', url: 'ahorratech://auth/callback?code=secure-code' }),
    });
    expect(await readStoredSession()).toMatchObject({ userId: 'secure-user' });
    await signOutCloudSession(config);
    expect(await readStoredSession()).toBeNull();
    await expect(completeGoogleSignIn({ code: 'secure-code' }, config)).rejects.toThrow('Vuelve a iniciar sesión con Google.');
  });
});
