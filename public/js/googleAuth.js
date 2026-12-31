// Gerenciador de token OAuth 2.0 no cliente (Google Identity Services - GSI).
// Regras de segurança:
// - Escopo mínimo: apenas drive.file (só acessa arquivos criados pela própria Órbita).
// - Cache de token SOMENTE em memória (nunca localStorage/sessionStorage/IndexedDB).
// - Buffer de 5 minutos antes da expiração e limpeza automática no logout ou erro 401.

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'];

const DEFAULT_EXPIRY_S = 3599;
const EXPIRY_BUFFER_S = 300;
const AUTH_TIMEOUT_MS = 60_000;

let configuredClientId = '';
let tokenClient = null;
let inFlightRequest = null;
let authInitialized = false;

// Cache exclusivamente em memória.
let cachedAccessToken = null;
let tokenExpiryTime = null;
let pendingResolve = null;
let pendingReject = null;

export function setGoogleClientId(clientId) {
  const clean = (clientId || '').trim();
  if (clean && !clean.startsWith('YOUR_CLIENT_ID')) {
    configuredClientId = clean;
  }
}

export function getGoogleClientId() {
  return configuredClientId;
}

export function isDriveConfigured() {
  return Boolean(configuredClientId && configuredClientId.endsWith('.apps.googleusercontent.com'));
}

export function setAccessToken(token, expiresInSeconds = DEFAULT_EXPIRY_S) {
  if (!token) return;
  cachedAccessToken = token;
  tokenExpiryTime = Date.now() + Math.max(60, expiresInSeconds - EXPIRY_BUFFER_S) * 1000;
}

export function hasValidAccessToken() {
  return Boolean(cachedAccessToken && tokenExpiryTime && Date.now() < tokenExpiryTime);
}

export function initGoogleAuth(clientId = configuredClientId) {
  if (clientId) setGoogleClientId(clientId);
  if (authInitialized || typeof window === 'undefined' || !window.google?.accounts?.oauth2) return false;
  if (!isDriveConfigured()) return false;

  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: configuredClientId,
    scope: SCOPES.join(' '),
    callback: (res) => {
      const resolve = pendingResolve;
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      if (res.error) {
        reject?.(new Error(res.error_description || res.error));
        return;
      }
      if (!res.access_token) {
        reject?.(new Error('O Google não retornou um token de acesso.'));
        return;
      }
      setAccessToken(res.access_token, res.expires_in || DEFAULT_EXPIRY_S);
      resolve?.(res.access_token);
    },
    error_callback: (err) => {
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      reject?.(new Error(err?.message || err?.type || 'popup_closed_or_blocked'));
    },
  });
  authInitialized = true;
  return true;
}

export function clearAccessToken() {
  cachedAccessToken = null;
  tokenExpiryTime = null;
  const reject = pendingReject;
  pendingResolve = null;
  pendingReject = null;
  inFlightRequest = null;
  reject?.(new Error('Autenticação limpa'));
}

export function revokeAccessToken() {
  const token = cachedAccessToken;
  clearAccessToken();
  if (token && typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(token, () => {});
  }
}

export async function getAccessToken(options = { interactive: true }) {
  if (hasValidAccessToken() && cachedAccessToken) return cachedAccessToken;
  if (!options.interactive) throw new Error('Not authenticated');
  if (!isDriveConfigured()) {
    throw new Error('GOOGLE_CLIENT_ID não configurado para conectar ao Google Drive.');
  }
  if (!authInitialized) initGoogleAuth();
  if (!tokenClient) {
    throw new Error('Serviço de login do Google ainda está carregando. Tente novamente em instantes.');
  }
  if (inFlightRequest) return inFlightRequest;

  const client = tokenClient;
  inFlightRequest = new Promise((resolve, reject) => {
    const tid = window.setTimeout(() => {
      if (!pendingReject) return;
      pendingResolve = null;
      pendingReject = null;
      inFlightRequest = null;
      reject(new Error('timeout: a janela de autorização do Google Drive expirou.'));
    }, AUTH_TIMEOUT_MS);

    pendingResolve = (t) => {
      window.clearTimeout(tid);
      inFlightRequest = null;
      resolve(t);
    };
    pendingReject = (e) => {
      window.clearTimeout(tid);
      inFlightRequest = null;
      reject(e);
    };

    try {
      client.requestAccessToken(options.prompt !== undefined ? { prompt: options.prompt } : {});
    } catch (err) {
      window.clearTimeout(tid);
      pendingResolve = null;
      pendingReject = null;
      inFlightRequest = null;
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
  return inFlightRequest;
}

export async function fetchWorkspaceApi(url, init = {}, options = { interactive: true }) {
  const token = await getAccessToken({ interactive: options.interactive });
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    clearAccessToken();
    throw new Error('401 Unauthorized: sua sessão do Google Drive expirou. Autorize novamente.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Erro no Google Drive (${res.status}): ${body.slice(0, 180) || res.statusText}`);
  }
  return res.status === 204 ? undefined : res.json();
}
