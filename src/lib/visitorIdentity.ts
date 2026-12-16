export const VISITOR_KEY_STORAGE_KEY = 'qreza_visitor_key_v1';
export const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

let inMemoryFallbackKey: string | null = null;

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generateStrongVisitorKey(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

function readValidKey(storage: Pick<Storage, 'getItem'> | null | undefined): string | null {
  if (!storage) {
    return null;
  }
  try {
    const value = storage.getItem(VISITOR_KEY_STORAGE_KEY);
    if (typeof value === 'string' && VISITOR_KEY_REGEX.test(value)) {
      return value;
    }
  } catch {
    // Storage access may fail in restricted browser contexts
  }
  return null;
}

function writeKey(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  value: string
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(VISITOR_KEY_STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}

export interface VisitorKeyStorageOptions {
  localStorage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export function getOrCreateVisitorKey(options?: VisitorKeyStorageOptions): string {
  const local =
    options && 'localStorage' in options
      ? options.localStorage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  const session =
    options && 'sessionStorage' in options
      ? options.sessionStorage
      : typeof window !== 'undefined'
        ? window.sessionStorage
        : null;

  const existingLocal = readValidKey(local);
  if (existingLocal) {
    return existingLocal;
  }

  const existingSession = readValidKey(session);
  if (existingSession) {
    // Promote valid session key to localStorage if it becomes writable
    writeKey(local, existingSession);
    return existingSession;
  }

  const generated = inMemoryFallbackKey ?? generateStrongVisitorKey();

  if (writeKey(local, generated)) {
    inMemoryFallbackKey = generated;
    return generated;
  }

  if (writeKey(session, generated)) {
    inMemoryFallbackKey = generated;
    return generated;
  }

  inMemoryFallbackKey = generated;
  return generated;
}
