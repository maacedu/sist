import { initializeApp } from 'firebase/app';
import { getAnalytics, isSupported, type Analytics } from 'firebase/analytics';
import {
  getAuth,
  GoogleAuthProvider,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const app = initializeApp(firebaseConfig);
const configuredDatabaseId =
  typeof (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId === 'string'
    ? (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId!.trim()
    : '';
export const db = configuredDatabaseId
  ? getFirestore(app, configuredDatabaseId)
  : getFirestore(app);
export const auth = getAuth(app);

export const analyticsPromise: Promise<Analytics | null> =
  typeof window !== 'undefined' && firebaseConfig.measurementId
    ? isSupported()
        .then((supported) => (supported ? getAnalytics(app) : null))
        .catch(() => null)
    : Promise.resolve(null);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let lastFirebaseAuthError: string | null = null;

export function getLastFirebaseAuthError(): string | null {
  return lastFirebaseAuthError;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Verifique a configuração do Firebase (cliente offline).');
    }
    return false;
  }
}

void testConnection();

export async function ensureFirebaseSession(): Promise<FirebaseUser | null> {
  try {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
  } catch {
    // Ignore persistence readiness check errors and inspect auth.currentUser below
  }
  if (auth.currentUser) {
    lastFirebaseAuthError = null;
    return auth.currentUser;
  }
  try {
    const cred = await signInAnonymously(auth);
    lastFirebaseAuthError = null;
    return cred.user;
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
      lastFirebaseAuthError =
        'Autenticação anônima não habilitada no Firebase. Conecte sua conta Google em Administração para sincronizar na nuvem.';
    } else {
      lastFirebaseAuthError =
        error instanceof Error ? error.message : 'Sessão Firebase indisponível.';
    }
    console.warn('Firebase Auth anônimo não pôde ser iniciado:', error);
    return null;
  }
}

export async function signInWithGoogleForSync(): Promise<FirebaseUser> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    lastFirebaseAuthError = null;
    return cred.user;
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    const hostname =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname
        : 'este domínio';
    if (code === 'auth/unauthorized-domain') {
      throw new Error(
        `Domínio "${hostname}" não autorizado no Firebase Authentication. Clique em "Domínios Firebase" abaixo e adicione "${hostname}" em Authorized domains.`
      );
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'O navegador bloqueou a janela de login do Google. Libere pop-ups para este site e tente novamente.'
      );
    }
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Login Google cancelado antes da conclusão.');
    }
    if (code === 'auth/operation-not-allowed') {
      throw new Error(
        'Login com Google não está habilitado no Firebase Authentication (Sign-in method → Google).'
      );
    }
    throw error;
  }
}

export async function signOutFirebaseSync(): Promise<void> {
  await signOut(auth);
}
