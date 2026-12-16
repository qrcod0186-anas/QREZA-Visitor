export const VISITOR_KEY_STORAGE_KEY = 'qreza_visitor_key_v1';
export const VISITOR_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

type VisitorStorage = Pick<Storage, 'getItem' | 'setItem'>;

let inMemoryFallbackKey: string | null = null;

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generateStrongVisitorKey(): string {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Secure cryptographic random generator is unavailable.');
  }

  const bytes = new Uint8Array(32);
  cryptoObj.getRandomValues(bytes);

  const encoded = encodeBase64Url(bytes);
  if (!VISITOR_KEY_REGEX.test(encoded)) {
    throw new Error('Generated visitor key failed format validation.');
  }
  return encoded;
}

export interface VisitorKeyStorageOptions {
  localStorage?: VisitorStorage | null;
  sessionStorage?: VisitorStorage | null;
}

function isUsableStorage(candidate: unknown): candidate is VisitorStorage {
  try {
    if (!candidate || typeof candidate !== 'object') {
      return false;
    }
    const storage = candidate as Partial<VisitorStorage>;
    return typeof storage.getItem === 'function' && typeof storage.setItem === 'function';
  } catch {
    return false;
  }
}

function resolveStorage(
  options: VisitorKeyStorageOptions | undefined,
  kind: 'localStorage' | 'sessionStorage'
): VisitorStorage | null {
  try {
    if (options && kind in options) {
      const provided = options[kind];
      return isUsableStorage(provided) ? provided : null;
    }
    if (typeof window === 'undefined') {
      return null;
    }
    const hostStorage = window[kind];
    return isUsableStorage(hostStorage) ? hostStorage : null;
  } catch {
    return null;
  }
}

function readStorageKey(storage: VisitorStorage | null): {
  readable: boolean;
  value: string | null;
} {
  if (!storage) {
    return {readable: false, value: null};
  }
  try {
    const raw = storage.getItem(VISITOR_KEY_STORAGE_KEY);
    if (typeof raw === 'string' && VISITOR_KEY_REGEX.test(raw)) {
      return {readable: true, value: raw};
    }
    return {readable: true, value: null};
  } catch {
    return {readable: false, value: null};
  }
}

function writeKey(storage: VisitorStorage | null, value: string): boolean {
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

export function resetInMemoryVisitorKey(): void {
  inMemoryFallbackKey = null;
}

export function getOrCreateVisitorKey(options?: VisitorKeyStorageOptions): string {
  const local = resolveStorage(options, 'localStorage');
  const session = resolveStorage(options, 'sessionStorage');

  const localRead = readStorageKey(local);
  if (localRead.value) {
    inMemoryFallbackKey = null;
    return localRead.value;
  }

  const sessionRead = readStorageKey(session);
  if (sessionRead.value) {
    // Promote existing session key to localStorage if localStorage is readable and writable
    if (localRead.readable) {
      writeKey(local, sessionRead.value);
    }
    inMemoryFallbackKey = null;
    return sessionRead.value;
  }

  const candidate =
    inMemoryFallbackKey && VISITOR_KEY_REGEX.test(inMemoryFallbackKey)
      ? inMemoryFallbackKey
      : generateStrongVisitorKey();

  if (localRead.readable && writeKey(local, candidate)) {
    inMemoryFallbackKey = null;
    return candidate;
  }

  if (sessionRead.readable && writeKey(session, candidate)) {
    inMemoryFallbackKey = null;
    return candidate;
  }

  inMemoryFallbackKey = candidate;
  return candidate;
}
