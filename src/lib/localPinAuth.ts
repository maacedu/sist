const LOCAL_PIN_STORAGE_KEY = 'elnathan_local_pin_auth_v1';
const LOCAL_PIN_ITERATIONS = 100_000;
const LOCAL_RATE_WINDOW_MS = 5 * 60_000;
const LOCAL_MAX_FAILED_ATTEMPTS = 15;

interface StoredLocalPinRecord {
  salt: string;
  hash: string;
  iterations: number;
}

let failedTimestamps: number[] = [];

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePinHash(
  pin: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  if (!window.crypto?.subtle) {
    throw new Error('Navegador sem suporte a criptografia WebCrypto (HTTPS necessário).');
  }
  const encoder = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    encoder.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltCopy = new Uint8Array(salt.byteLength);
  saltCopy.set(salt);
  const bits = await window.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltCopy,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

function readLocalPinRecord(): StoredLocalPinRecord | null {
  try {
    const raw = localStorage.getItem(LOCAL_PIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLocalPinRecord>;
    if (
      typeof parsed.salt === 'string' &&
      parsed.salt &&
      typeof parsed.hash === 'string' &&
      parsed.hash &&
      typeof parsed.iterations === 'number' &&
      parsed.iterations >= 10_000
    ) {
      return {
        salt: parsed.salt,
        hash: parsed.hash,
        iterations: parsed.iterations,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function hasLocalPinConfigured(): boolean {
  return readLocalPinRecord() !== null;
}

function isLocallyRateLimited(): boolean {
  const cutoff = Date.now() - LOCAL_RATE_WINDOW_MS;
  failedTimestamps = failedTimestamps.filter((ts) => ts > cutoff);
  return failedTimestamps.length >= LOCAL_MAX_FAILED_ATTEMPTS;
}

export async function registerLocalPin(pin: string): Promise<void> {
  const cleanPin = pin.trim();
  if (cleanPin.length < 4 || cleanPin.length > 32) {
    throw new Error('Informe um PIN entre 4 e 32 caracteres.');
  }
  if (!window.crypto?.getRandomValues) {
    throw new Error('Navegador incompatível com geração segura de chave.');
  }
  const salt = new Uint8Array(16);
  window.crypto.getRandomValues(salt);
  const derived = await derivePinHash(cleanPin, salt, LOCAL_PIN_ITERATIONS);
  const record: StoredLocalPinRecord = {
    salt: bytesToBase64(salt),
    hash: bytesToBase64(derived),
    iterations: LOCAL_PIN_ITERATIONS,
  };
  localStorage.setItem(LOCAL_PIN_STORAGE_KEY, JSON.stringify(record));
  failedTimestamps = [];
}

export async function verifyLocalPin(pin: string): Promise<boolean> {
  if (isLocallyRateLimited()) {
    throw new Error('Muitas tentativas incorretas de PIN. Aguarde alguns minutos e tente novamente.');
  }
  const record = readLocalPinRecord();
  if (!record) {
    throw new Error('Nenhum PIN configurado neste navegador.');
  }
  const salt = base64ToBytes(record.salt);
  const expected = base64ToBytes(record.hash);
  const derived = await derivePinHash(pin.trim(), salt, record.iterations);
  const ok = timingSafeEqualBytes(derived, expected);
  if (!ok) {
    failedTimestamps.push(Date.now());
    return false;
  }
  failedTimestamps = [];
  return true;
}
