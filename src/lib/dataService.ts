import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  ensureFirebaseSession,
  getLastFirebaseAuthError,
  handleFirestoreError,
  OperationType,
  signInWithGoogleForSync,
  signOutFirebaseSync,
} from './firebase';
import {
  DEFAULT_AGENT_COMMISSION_BY_CATEGORY,
  DEFAULT_BONUS_CAMPAIGNS,
  INITIAL_VEHICLE_CATEGORIES,
  OFFICIAL_PRICING_CONFIG,
  calculateTripFinancials,
  normalizeCategoryKey,
  resolveTripBonus,
  roundCurrency,
  type BonusCampaign,
  type OfficialPricingConfig,
  type TollReimbursementStatus,
} from './pricing';
import type {
  Agent,
  AgentCommissionPayment,
  AgentPrivatePII,
  AppSessionUser,
  AppSettings,
  AuditLog,
  Client,
  ClientInvoice,
  CloudSyncStatus,
  Driver,
  DriverPrivatePII,
  DriverVehicle,
  ParsedTollDraft,
  Payment,
  PricingTableDoc,
  ReceivablePaymentMethod,
  RecordStatus,
  SettlementMethod,
  Toll,
  Trip,
  TripSource,
  UserProfile,
  UserRole,
  VehicleCategory,
} from '../types';

export const ROOT_ADMIN_EMAIL = 'elnathan.transportes@gmail.com';
const LEGACY_STORAGE_KEY = 'elnathan_local_workspace_v1';
const STORAGE_KEY = 'elnathan_local_workspace_v2';
const CUSTOM_DEFAULT_PRICING_KEY = 'elnathan_custom_default_pricing_v1';
const PENDING_SYNC_QUEUE_KEY = 'elnathan_pending_sync_queue_v1';
const LAST_BACKUP_AT_KEY = 'elnathan_last_backup_at_v1';

export function getLastBackupAt(): string | null {
  try {
    const val = localStorage.getItem(LAST_BACKUP_AT_KEY);
    return val && val.trim() ? val : null;
  } catch {
    return null;
  }
}

export function recordBackupTimestamp(iso?: string): string {
  const stamp = iso || nowIso();
  try {
    localStorage.setItem(LAST_BACKUP_AT_KEY, stamp);
  } catch {
    // ignore storage errors
  }
  return stamp;
}

interface SavedDefaultPricing {
  version: number;
  name: string;
  aggregateBrackets: PricingTableDoc['aggregateBrackets'];
  clientBrackets: PricingTableDoc['clientBrackets'];
  bonusCampaigns?: BonusCampaign[];
  updatedBy?: string;
  updatedAt?: string;
}

function loadSavedDefaultPricing(): SavedDefaultPricing | null {
  try {
    const raw = localStorage.getItem(CUSTOM_DEFAULT_PRICING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedDefaultPricing>;
    if (
      Array.isArray(parsed.aggregateBrackets) &&
      parsed.aggregateBrackets.length > 0 &&
      Array.isArray(parsed.clientBrackets) &&
      parsed.clientBrackets.length > 0
    ) {
      return {
        version: typeof parsed.version === 'number' && parsed.version > 0 ? parsed.version : 2,
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : 'Tabela Padrão Personalizada',
        aggregateBrackets: parsed.aggregateBrackets,
        clientBrackets: parsed.clientBrackets,
        bonusCampaigns: Array.isArray(parsed.bonusCampaigns) ? parsed.bonusCampaigns : undefined,
        updatedBy: parsed.updatedBy || 'Administração',
        updatedAt: parsed.updatedAt,
      };
    }
  } catch {
    // Ignore invalid storage cache
  }
  return null;
}

function saveCustomDefaultPricing(table: {
  version: number;
  name?: string;
  aggregateBrackets: PricingTableDoc['aggregateBrackets'];
  clientBrackets: PricingTableDoc['clientBrackets'];
  bonusCampaigns?: BonusCampaign[];
  updatedBy?: string;
  updatedAt?: string;
}): void {
  try {
    const payload: SavedDefaultPricing = {
      version: table.version,
      name: table.name || 'Tabela Padrão Personalizada',
      aggregateBrackets: table.aggregateBrackets,
      clientBrackets: table.clientBrackets,
      bonusCampaigns: Array.isArray(table.bonusCampaigns) ? table.bonusCampaigns : undefined,
      updatedBy: table.updatedBy || 'Administração',
      updatedAt: table.updatedAt || nowIso(),
    };
    localStorage.setItem(CUSTOM_DEFAULT_PRICING_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function resolveActivePricingTable(pricingTables: PricingTableDoc[]): PricingTableDoc | null {
  if (!Array.isArray(pricingTables) || pricingTables.length === 0) return null;
  const official = pricingTables.find((t) => t.id === 'official_v1');
  if (official && pricingTables.length === 1) return official;
  const sorted = [...pricingTables].sort((a, b) => {
    const vDiff = (Number(b.version) || 0) - (Number(a.version) || 0);
    if (vDiff !== 0) return vDiff;
    if (a.id === 'official_v1') return -1;
    if (b.id === 'official_v1') return 1;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return sorted[0] ?? official ?? null;
}

export interface WorkspaceSnapshot {
  drivers: Driver[];
  driverPii: Record<string, DriverPrivatePII>;
  agents: Agent[];
  agentPii: Record<string, AgentPrivatePII>;
  clients: Client[];
  categories: VehicleCategory[];
  pricingTables: PricingTableDoc[];
  trips: Trip[];
  tolls: Toll[];
  payments: Payment[];
  agentPayments: AgentCommissionPayment[];
  clientInvoices: ClientInvoice[];
  auditLogs: AuditLog[];
  settingsList: AppSettings[];
  usersList: UserProfile[];
}

function emptyWorkspace(): WorkspaceSnapshot {
  return {
    drivers: [],
    driverPii: {},
    agents: [],
    agentPii: {},
    clients: [],
    categories: [],
    pricingTables: [],
    trips: [],
    tolls: [],
    payments: [],
    agentPayments: [],
    clientInvoices: [],
    auditLogs: [],
    settingsList: [],
    usersList: [],
  };
}

let memoryStore: WorkspaceSnapshot | null = null;
const listeners = new Set<(snap: WorkspaceSnapshot) => void>();

function loadWorkspace(): WorkspaceSnapshot {
  if (memoryStore) return memoryStore;
  try {
    // Clear legacy pre-reset test workspace once when initializing fresh v2 storage
    if (localStorage.getItem(LEGACY_STORAGE_KEY) !== null) {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot>;
      memoryStore = {
        drivers: Array.isArray(parsed.drivers) ? parsed.drivers : [],
        driverPii:
          parsed.driverPii && typeof parsed.driverPii === 'object' ? parsed.driverPii : {},
        agents: Array.isArray(parsed.agents) ? parsed.agents : [],
        agentPii:
          parsed.agentPii && typeof parsed.agentPii === 'object' ? parsed.agentPii : {},
        clients: Array.isArray(parsed.clients) ? parsed.clients : [],
        categories: Array.isArray(parsed.categories) ? parsed.categories : [],
        pricingTables: Array.isArray(parsed.pricingTables) ? parsed.pricingTables : [],
        trips: Array.isArray(parsed.trips) ? parsed.trips : [],
        tolls: Array.isArray(parsed.tolls) ? parsed.tolls : [],
        payments: Array.isArray(parsed.payments) ? parsed.payments : [],
        agentPayments: Array.isArray(parsed.agentPayments) ? parsed.agentPayments : [],
        clientInvoices: Array.isArray(parsed.clientInvoices) ? parsed.clientInvoices : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
        settingsList: Array.isArray(parsed.settingsList) ? parsed.settingsList : [],
        usersList: Array.isArray(parsed.usersList) ? parsed.usersList : [],
      };
      return memoryStore;
    }
  } catch {
    // Fallback to in-memory store when storage is unavailable
  }
  memoryStore = emptyWorkspace();
  return memoryStore;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

type SyncOp =
  | { kind: 'set'; path: string[]; data: Record<string, unknown> }
  | { kind: 'delete'; path: string[] };

const cloudMetaCache = new Map<string, { ownerId?: string; createdAt?: unknown }>();

let pendingQueueCache: SyncOp[] | null = null;
let syncFlushPromise: Promise<void> | null = null;
let onlineListenerRegistered = false;

function loadPendingSyncQueue(): SyncOp[] {
  if (pendingQueueCache) return pendingQueueCache;
  try {
    const raw = localStorage.getItem(PENDING_SYNC_QUEUE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        pendingQueueCache = parsed.filter(
          (item): item is SyncOp =>
            Boolean(
              item &&
                typeof item === 'object' &&
                (item.kind === 'set' || item.kind === 'delete') &&
                Array.isArray(item.path) &&
                item.path.length >= 2
            )
        );
        return pendingQueueCache;
      }
    }
  } catch {
    // ignore malformed queue
  }
  pendingQueueCache = [];
  return pendingQueueCache;
}

function savePendingSyncQueue(ops: SyncOp[]): void {
  pendingQueueCache = ops;
  try {
    if (ops.length === 0) {
      localStorage.removeItem(PENDING_SYNC_QUEUE_KEY);
    } else {
      localStorage.setItem(PENDING_SYNC_QUEUE_KEY, JSON.stringify(ops));
    }
  } catch {
    // ignore storage quota errors
  }
}

function enqueuePendingSyncOps(newOps: SyncOp[]): SyncOp[] {
  if (newOps.length === 0) return loadPendingSyncQueue();
  const byKey = new Map<string, SyncOp>();
  for (const op of loadPendingSyncQueue()) {
    byKey.set(op.path.join('/'), op);
  }
  for (const op of newOps) {
    if (op.kind === 'delete' && (op.path[0] === 'auditLogs' || op.path[0] === 'appSettings' || op.path[0] === 'users')) {
      continue;
    }
    byKey.set(op.path.join('/'), op);
  }
  const merged = Array.from(byKey.values());
  savePendingSyncQueue(merged);
  return merged;
}

function removeCommittedSyncOps(committedKeys: Set<string>): SyncOp[] {
  const remaining = loadPendingSyncQueue().filter((op) => !committedKeys.has(op.path.join('/')));
  savePendingSyncQueue(remaining);
  return remaining;
}

function getPendingSyncOpMap(): Map<string, SyncOp> {
  const map = new Map<string, SyncOp>();
  for (const op of loadPendingSyncQueue()) {
    map.set(op.path.join('/'), op);
  }
  return map;
}

let cloudSyncStatus: CloudSyncStatus = {
  state: 'offline',
  lastSyncedAt: null,
  lastError: null,
  pendingCount: loadPendingSyncQueue().length,
  firebaseUid: null,
  firebaseEmail: null,
  isAnonymous: false,
};
const syncStatusListeners = new Set<(status: CloudSyncStatus) => void>();

function emitCloudSyncStatus(partial: Partial<CloudSyncStatus>) {
  cloudSyncStatus = {
    ...cloudSyncStatus,
    ...partial,
    firebaseUid: auth.currentUser?.uid ?? null,
    firebaseEmail: auth.currentUser?.email ?? null,
    isAnonymous: Boolean(auth.currentUser?.isAnonymous),
  };
  syncStatusListeners.forEach((cb) => {
    try {
      cb(cloudSyncStatus);
    } catch {
      // ignore listener errors
    }
  });
}

export function getCloudSyncStatus(): CloudSyncStatus {
  return cloudSyncStatus;
}

export function subscribeCloudSyncStatus(cb: (status: CloudSyncStatus) => void): () => void {
  syncStatusListeners.add(cb);
  cb(cloudSyncStatus);
  return () => {
    syncStatusListeners.delete(cb);
  };
}

function normalizeFirestoreValue(value: unknown): unknown {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return String(value);
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeFirestoreValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizeFirestoreValue(v);
    }
    return out;
  }
  return value;
}

function recordCloudMeta(docPath: string, rawData: Record<string, unknown>) {
  cloudMetaCache.set(docPath, {
    ownerId: typeof rawData.ownerId === 'string' ? rawData.ownerId : undefined,
    createdAt: rawData.createdAt,
  });
}

function describeFirestoreError(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('quota exceeded')) {
    return 'Cota diária do Firestore atingida. Os dados continuam salvos localmente.';
  }
  if (msg.includes('permission-denied') || msg.includes('insufficient permissions')) {
    return 'Permissão negada no Firestore ao sincronizar. Verifique a autenticação em Administração.';
  }
  if (msg.includes('offline') || msg.includes('unavailable') || msg.includes('network')) {
    return 'Sem conexão com a nuvem no momento. Dados preservados localmente.';
  }
  return 'Falha pontual ao sincronizar com a nuvem. Dados salvos localmente.';
}

function isFirebaseRootAdminActive(): boolean {
  const cur = auth.currentUser;
  return Boolean(
    cur && cur.emailVerified && cur.email && isRootAdminEmail(cur.email)
  );
}

function buildCollectionQuery(
  colName: string,
  limitCount: number,
  effectiveUid: string,
  orderByField?: string
) {
  if (isFirebaseRootAdminActive()) {
    if (orderByField) {
      return query(collection(db, colName), orderBy(orderByField, 'desc'), limit(limitCount));
    }
    return query(collection(db, colName), limit(limitCount));
  }
  if (colName === 'users') {
    return query(collection(db, colName), where('uid', '==', effectiveUid), limit(limitCount));
  }
  return query(
    collection(db, colName),
    where('authorizedUids', 'array-contains', effectiveUid),
    limit(limitCount)
  );
}

const COLLECTION_SYNC_MAP: Array<{
  storeKey: Exclude<keyof WorkspaceSnapshot, 'driverPii' | 'agentPii'>;
  colName: string;
  idField: 'id' | 'uid';
  limitCount: number;
  orderByField?: string;
}> = [
  { storeKey: 'drivers', colName: 'drivers', idField: 'id', limitCount: 500 },
  { storeKey: 'agents', colName: 'agents', idField: 'id', limitCount: 200 },
  { storeKey: 'clients', colName: 'clients', idField: 'id', limitCount: 500 },
  { storeKey: 'categories', colName: 'vehicleCategories', idField: 'id', limitCount: 50 },
  { storeKey: 'pricingTables', colName: 'pricingTables', idField: 'id', limitCount: 20 },
  { storeKey: 'trips', colName: 'trips', idField: 'id', limitCount: 1500, orderByField: 'tripDate' },
  { storeKey: 'tolls', colName: 'tolls', idField: 'id', limitCount: 1500, orderByField: 'tollDate' },
  { storeKey: 'payments', colName: 'payments', idField: 'id', limitCount: 1000, orderByField: 'paymentDate' },
  { storeKey: 'agentPayments', colName: 'agentPayments', idField: 'id', limitCount: 1000, orderByField: 'paymentDate' },
  { storeKey: 'clientInvoices', colName: 'clientInvoices', idField: 'id', limitCount: 1000, orderByField: 'issueDate' },
  { storeKey: 'auditLogs', colName: 'auditLogs', idField: 'id', limitCount: 200, orderByField: 'createdAt' },
  { storeKey: 'settingsList', colName: 'appSettings', idField: 'id', limitCount: 10 },
  { storeKey: 'usersList', colName: 'users', idField: 'uid', limitCount: 50 },
];

const SET_DEPENDENCY_ORDER = [
  'vehicleCategories',
  'pricingTables',
  'appSettings',
  'drivers',
  'agents',
  'clients',
  'trips',
  'tolls',
  'payments',
  'agentPayments',
  'clientInvoices',
  'auditLogs',
  'users',
];

function sortSyncOps(ops: SyncOp[]): SyncOp[] {
  const sets = ops.filter((o): o is Extract<SyncOp, { kind: 'set' }> => o.kind === 'set');
  const deletes = ops.filter((o): o is Extract<SyncOp, { kind: 'delete' }> => o.kind === 'delete');
  sets.sort((a, b) => {
    const ia = SET_DEPENDENCY_ORDER.indexOf(a.path[0]);
    const ib = SET_DEPENDENCY_ORDER.indexOf(b.path[0]);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  deletes.sort((a, b) => {
    const ia = SET_DEPENDENCY_ORDER.indexOf(a.path[0]);
    const ib = SET_DEPENDENCY_ORDER.indexOf(b.path[0]);
    return (ib === -1 ? 99 : ib) - (ia === -1 ? 99 : ia);
  });
  return [...sets, ...deletes];
}

function toFirestoreSetPayload(
  path: string[],
  raw: Record<string, unknown>,
  effectiveUid: string
): Record<string, unknown> | null {
  const colName = path[0];
  const docId = path[1];
  const docKey = path.join('/');
  const existingMeta = cloudMetaCache.get(docKey);

  // Local PIN profile ('elnathan_admin') is not synced to /users/{authUid};
  // Admin can sync updates to other real user profiles (/users/{memberUid})
  if (colName === 'users' && docId === 'elnathan_admin') {
    return null;
  }
  if (colName === 'users' && docId !== effectiveUid && !isFirebaseRootAdminActive()) {
    return null;
  }

  // Audit logs are append-only/immutable in Firestore rules
  if (colName === 'auditLogs' && existingMeta) {
    return null;
  }

  const payload = stripUndefinedDeep({ ...raw });
  if (colName !== 'users') {
    delete payload.id;
  }

  const isPii = path.length === 4 && path[2] === 'private' && path[3] === 'pii';

  if (colName === 'users') {
    payload.uid = docId;
    if (existingMeta?.createdAt) {
      payload.createdAt = existingMeta.createdAt;
    } else {
      payload.createdAt = serverTimestamp();
    }
    payload.updatedAt = serverTimestamp();
    return payload;
  }

  if (isPii) {
    delete payload.authorizedUids;
    if (existingMeta) {
      payload.ownerId = existingMeta.ownerId || effectiveUid;
      payload.createdAt =
        existingMeta.createdAt instanceof Timestamp
          ? existingMeta.createdAt
          : Timestamp.fromDate(new Date(String(raw.createdAt || Date.now())));
      payload.updatedAt = serverTimestamp();
    } else {
      payload.ownerId = effectiveUid;
      payload.createdAt = serverTimestamp();
      payload.updatedAt = serverTimestamp();
    }
    return payload;
  }

  if (colName === 'auditLogs') {
    payload.ownerId = effectiveUid;
    payload.actorUid = effectiveUid;
    const prevAuth = Array.isArray(payload.authorizedUids)
      ? (payload.authorizedUids as unknown[]).filter(
          (u): u is string => typeof u === 'string' && u.length > 0 && u !== 'elnathan_admin'
        )
      : [];
    payload.authorizedUids = Array.from(new Set([effectiveUid, ...prevAuth])).slice(0, 25);
    payload.createdAt = serverTimestamp();
    return payload;
  }

  const owner = existingMeta?.ownerId || effectiveUid;
  payload.ownerId = owner;
  const rawAuth = Array.isArray(payload.authorizedUids)
    ? (payload.authorizedUids as unknown[]).filter(
        (u): u is string => typeof u === 'string' && u.length > 0
      )
    : [];
  payload.authorizedUids = Array.from(new Set([owner, effectiveUid, ...rawAuth])).slice(0, 25);

  if (existingMeta) {
    payload.createdAt =
      existingMeta.createdAt instanceof Timestamp
        ? existingMeta.createdAt
        : Timestamp.fromDate(new Date(String(raw.createdAt || Date.now())));
    payload.updatedAt = serverTimestamp();
  } else {
    payload.createdAt = serverTimestamp();
    payload.updatedAt = serverTimestamp();
  }

  return payload;
}

function ensureOnlineSyncListener() {
  if (onlineListenerRegistered || typeof window === 'undefined') return;
  onlineListenerRegistered = true;
  window.addEventListener('online', () => {
    if (loadPendingSyncQueue().length > 0) {
      void flushPendingSyncQueue();
    }
  });
}

async function flushPendingSyncQueue(): Promise<void> {
  ensureOnlineSyncListener();
  if (syncFlushPromise) {
    return syncFlushPromise;
  }

  syncFlushPromise = (async () => {
    const queued = loadPendingSyncQueue();
    if (queued.length === 0) {
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      emitCloudSyncStatus({
        state: 'offline',
        pendingCount: queued.length,
        lastError: 'Sem internet. Alterações na fila serão enviadas ao reconectar.',
      });
      return;
    }

    const session = await ensureFirebaseSession();
    if (!session) {
      emitCloudSyncStatus({
        state: 'offline',
        pendingCount: queued.length,
        lastError:
          getLastFirebaseAuthError() ||
          'Sessão Firebase indisponível. Alterações na fila serão enviadas ao reconectar.',
      });
      return;
    }

    const effectiveUid = session.uid;
    const orderedOps = sortSyncOps(queued);
    const preparedOps: Array<{
      kind: 'set' | 'delete';
      path: string[];
      key: string;
      data?: Record<string, unknown>;
    }> = [];
    const skippedKeys = new Set<string>();

    for (const op of orderedOps) {
      const key = op.path.join('/');
      if (op.kind === 'delete') {
        if (op.path[0] === 'auditLogs' || op.path[0] === 'appSettings' || op.path[0] === 'users') {
          skippedKeys.add(key);
          continue;
        }
        preparedOps.push({ kind: 'delete', path: op.path, key });
      } else {
        const payload = toFirestoreSetPayload(op.path, op.data, effectiveUid);
        if (payload) {
          preparedOps.push({ kind: 'set', path: op.path, key, data: payload });
        } else {
          skippedKeys.add(key);
        }
      }
    }

    if (skippedKeys.size > 0) {
      removeCommittedSyncOps(skippedKeys);
    }

    if (preparedOps.length === 0) {
      emitCloudSyncStatus({
        state: 'synced',
        lastSyncedAt: nowIso(),
        lastError: null,
        pendingCount: loadPendingSyncQueue().length,
      });
      return;
    }

    emitCloudSyncStatus({
      state: 'syncing',
      pendingCount: preparedOps.length,
      lastError: null,
    });

    const CHUNK_SIZE = 350;
    for (let i = 0; i < preparedOps.length; i += CHUNK_SIZE) {
      const slice = preparedOps.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const op of slice) {
        const ref = doc(db, op.path[0], ...op.path.slice(1));
        if (op.kind === 'set' && op.data) {
          batch.set(ref, op.data);
        } else if (op.kind === 'delete') {
          batch.delete(ref);
        }
      }
      try {
        await batch.commit();
        const committedKeys = new Set<string>();
        for (const op of slice) {
          committedKeys.add(op.key);
          if (op.kind === 'delete') {
            cloudMetaCache.delete(op.key);
          } else if (op.data && !cloudMetaCache.has(op.key)) {
            cloudMetaCache.set(op.key, {
              ownerId: typeof op.data.ownerId === 'string' ? op.data.ownerId : effectiveUid,
              createdAt: Timestamp.now(),
            });
          }
        }
        const remaining = removeCommittedSyncOps(committedKeys);
        emitCloudSyncStatus({
          pendingCount: remaining.length,
        });
      } catch (err) {
        const remainingCount = loadPendingSyncQueue().length;
        emitCloudSyncStatus({
          state: typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error',
          pendingCount: remainingCount,
          lastError: describeFirestoreError(err),
        });
        try {
          handleFirestoreError(err, OperationType.WRITE, slice[0]?.path.join('/') ?? null);
        } catch {
          // Logged via handleFirestoreError; pending ops remain safely queued in localStorage
        }
        return;
      }
    }

    const finalPending = loadPendingSyncQueue().length;
    emitCloudSyncStatus({
      state: finalPending > 0 ? 'syncing' : 'synced',
      lastSyncedAt: nowIso(),
      lastError: null,
      pendingCount: finalPending,
    });
  })().finally(() => {
    syncFlushPromise = null;
  });

  await syncFlushPromise;
}

async function commitFirestoreOps(ops: SyncOp[]) {
  if (ops.length === 0) return;
  const merged = enqueuePendingSyncOps(ops);
  emitCloudSyncStatus({ pendingCount: merged.length });
  await flushPendingSyncQueue();
}

async function syncDiffToFirestore(prev: WorkspaceSnapshot, next: WorkspaceSnapshot) {
  const ops: SyncOp[] = [];

  for (const cfg of COLLECTION_SYNC_MAP) {
    const prevList = prev[cfg.storeKey] as unknown as Array<Record<string, unknown>>;
    const nextList = next[cfg.storeKey] as unknown as Array<Record<string, unknown>>;
    const prevById = new Map<string, Record<string, unknown>>();
    const nextById = new Map<string, Record<string, unknown>>();

    for (const item of prevList) {
      const id = String(item[cfg.idField] || '');
      if (id) prevById.set(id, item);
    }
    for (const item of nextList) {
      const id = String(item[cfg.idField] || '');
      if (id) nextById.set(id, item);
    }

    for (const [id, nextDoc] of nextById.entries()) {
      const prevDoc = prevById.get(id);
      if (!prevDoc || JSON.stringify(prevDoc) !== JSON.stringify(nextDoc)) {
        ops.push({ kind: 'set', path: [cfg.colName, id], data: nextDoc });
      }
    }

    for (const id of prevById.keys()) {
      if (!nextById.has(id)) {
        if (cfg.colName !== 'auditLogs' && cfg.colName !== 'appSettings') {
          ops.push({ kind: 'delete', path: [cfg.colName, id] });
        }
        if (cfg.colName === 'drivers') {
          ops.push({ kind: 'delete', path: ['drivers', id, 'private', 'pii'] });
        }
        if (cfg.colName === 'agents') {
          ops.push({ kind: 'delete', path: ['agents', id, 'private', 'pii'] });
        }
      }
    }
  }

  for (const [driverId, nextPii] of Object.entries(next.driverPii)) {
    const prevPii = prev.driverPii[driverId];
    if (!prevPii || JSON.stringify(prevPii) !== JSON.stringify(nextPii)) {
      ops.push({
        kind: 'set',
        path: ['drivers', driverId, 'private', 'pii'],
        data: nextPii as unknown as Record<string, unknown>,
      });
    }
  }

  for (const driverId of Object.keys(prev.driverPii)) {
    if (!next.driverPii[driverId]) {
      ops.push({ kind: 'delete', path: ['drivers', driverId, 'private', 'pii'] });
    }
  }

  for (const [agentId, nextPii] of Object.entries(next.agentPii)) {
    const prevPii = prev.agentPii[agentId];
    if (!prevPii || JSON.stringify(prevPii) !== JSON.stringify(nextPii)) {
      ops.push({
        kind: 'set',
        path: ['agents', agentId, 'private', 'pii'],
        data: nextPii as unknown as Record<string, unknown>,
      });
    }
  }

  for (const agentId of Object.keys(prev.agentPii)) {
    if (!next.agentPii[agentId]) {
      ops.push({ kind: 'delete', path: ['agents', agentId, 'private', 'pii'] });
    }
  }

  await commitFirestoreOps(ops);
}

let activeCloudUnsubs: Unsubscribe[] = [];
const attemptedReversedCleanupKeys = new Set<string>();

function purgeReversedPaymentsInStore(store: WorkspaceSnapshot): {
  deletedPaymentIds: string[];
  deletedAgentPaymentIds: string[];
  deletedInvoiceIds: string[];
  updatedTrips: Trip[];
} {
  const reversedPayments = store.payments.filter((p) => p.status === 'estornado');
  const reversedAgentPayments = store.agentPayments.filter((p) => p.status === 'estornado');

  if (reversedPayments.length === 0 && reversedAgentPayments.length === 0) {
    return {
      deletedPaymentIds: [],
      deletedAgentPaymentIds: [],
      deletedInvoiceIds: [],
      updatedTrips: [],
    };
  }

  const reversedPayIds = new Set(reversedPayments.map((p) => p.id));
  const reversedAgentPayIds = new Set(reversedAgentPayments.map((p) => p.id));
  const deletedInvoiceIds: string[] = [];
  const autoRevertedTripIds = new Set<string>();
  const stamp = nowIso();

  store.clientInvoices = store.clientInvoices.filter((inv) => {
    if (inv.autoSettledPaymentId && reversedPayIds.has(inv.autoSettledPaymentId)) {
      deletedInvoiceIds.push(inv.id);
      for (const tid of inv.tripIds) autoRevertedTripIds.add(tid);
      return false;
    }
    return true;
  });

  const deletedInvIdSet = new Set(deletedInvoiceIds);
  const updatedTrips: Trip[] = [];

  store.trips = store.trips.map((trip) => {
    const revertDriverPay = Boolean(trip.paymentId && reversedPayIds.has(trip.paymentId));
    const revertAgentPay = Boolean(
      trip.agentPaymentId && reversedAgentPayIds.has(trip.agentPaymentId)
    );
    const revertAutoClient =
      autoRevertedTripIds.has(trip.id) ||
      Boolean(trip.clientInvoiceId && deletedInvIdSet.has(trip.clientInvoiceId));

    if (!revertDriverPay && !revertAgentPay && !revertAutoClient) {
      return trip;
    }

    const next: Trip = {
      ...trip,
      ...(revertDriverPay ? { paymentStatus: 'pendente' as const } : {}),
      ...(revertAgentPay ? { agentCommissionStatus: 'pendente' as const } : {}),
      ...(revertAutoClient ? { clientBillingStatus: 'a_faturar' as const } : {}),
      updatedAt: stamp,
    };
    if (revertDriverPay) delete next.paymentId;
    if (revertAgentPay) delete next.agentPaymentId;
    if (revertAutoClient) {
      delete next.clientInvoiceId;
      delete next.clientInvoiceNumber;
    }
    updatedTrips.push(next);
    return next;
  });

  store.payments = store.payments.filter((p) => p.status !== 'estornado');
  store.agentPayments = store.agentPayments.filter((p) => p.status !== 'estornado');

  return {
    deletedPaymentIds: reversedPayments.map((p) => p.id),
    deletedAgentPaymentIds: reversedAgentPayments.map((p) => p.id),
    deletedInvoiceIds,
    updatedTrips,
  };
}

export function stopFirestoreSync() {
  for (const unsub of activeCloudUnsubs) {
    try {
      unsub();
    } catch {
      // ignore unsubscribe errors
    }
  }
  activeCloudUnsubs = [];
}

function mergeDocsWithPendingQueue(
  colName: string,
  idField: 'id' | 'uid',
  incomingDocs: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  const pendingMap = getPendingSyncOpMap();
  if (pendingMap.size === 0) return incomingDocs;

  const byId = new Map<string, Record<string, unknown>>();
  for (const d of incomingDocs) {
    const id = String(d[idField] || '');
    if (!id) continue;
    const key = `${colName}/${id}`;
    const pending = pendingMap.get(key);
    if (pending?.kind === 'delete') continue;
    if (pending?.kind === 'set') {
      byId.set(id, { ...pending.data, [idField]: id });
    } else {
      byId.set(id, d);
    }
  }
  for (const op of pendingMap.values()) {
    if (op.kind === 'set' && op.path[0] === colName && op.path[1]) {
      const id = op.path[1];
      if (!byId.has(id)) {
        byId.set(id, { ...op.data, [idField]: id });
      }
    }
  }
  return Array.from(byId.values());
}

function startFirestoreSync(effectiveUid: string | null) {
  stopFirestoreSync();
  ensureOnlineSyncListener();
  if (!effectiveUid) return;

  for (const cfg of COLLECTION_SYNC_MAP) {
    const q = buildCollectionQuery(cfg.colName, cfg.limitCount, effectiveUid, cfg.orderByField);
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const current = cloneStore(loadWorkspace());
        const existingDocs = current[cfg.storeKey] as unknown as Array<Record<string, unknown>>;
        // Avoid overwriting local bootstrap defaults with an empty initial local cache snapshot
        if (snapshot.empty && snapshot.metadata.fromCache && existingDocs.length > 0) {
          return;
        }
        const rawCloudDocs = snapshot.docs.map((d) => {
          const rawData = d.data() as Record<string, unknown>;
          recordCloudMeta(`${cfg.colName}/${d.id}`, rawData);
          const normalized = normalizeFirestoreValue(rawData) as Record<string, unknown>;
          return {
            ...normalized,
            [cfg.idField]: (normalized[cfg.idField] as string) || d.id,
          };
        });
        const docs = mergeDocsWithPendingQueue(cfg.colName, cfg.idField, rawCloudDocs);
        const pendingTotal = loadPendingSyncQueue().length;
        emitCloudSyncStatus({
          state: pendingTotal > 0 ? 'syncing' : 'synced',
          lastSyncedAt: nowIso(),
          lastError: null,
          pendingCount: pendingTotal,
        });
        // Preserve essential bootstrap defaults if Firestore collection is empty
        if (
          docs.length === 0 &&
          (cfg.storeKey === 'categories' ||
            cfg.storeKey === 'pricingTables' ||
            cfg.storeKey === 'settingsList') &&
          existingDocs.length > 0
        ) {
          return;
        }
        if (cfg.storeKey === 'pricingTables') {
          const normalizedDocs = docs.map((d) => {
            const pt = d as unknown as PricingTableDoc;
            return Array.isArray(pt.bonusCampaigns)
              ? d
              : { ...d, bonusCampaigns: DEFAULT_BONUS_CAMPAIGNS };
          });
          const incomingTop = resolveActivePricingTable(
            normalizedDocs as unknown as PricingTableDoc[]
          );
          const existingTop = resolveActivePricingTable(
            existingDocs as unknown as PricingTableDoc[]
          );
          if (
            existingTop &&
            incomingTop &&
            (Number(existingTop.version) || 0) > (Number(incomingTop.version) || 0)
          ) {
            return;
          }
          if (incomingTop && (incomingTop.version > 1 || incomingTop.updatedBy !== 'Sistema')) {
            saveCustomDefaultPricing({
              version: incomingTop.version,
              name: incomingTop.name,
              aggregateBrackets: incomingTop.aggregateBrackets,
              clientBrackets: incomingTop.clientBrackets,
              bonusCampaigns: incomingTop.bonusCampaigns,
              updatedBy: incomingTop.updatedBy,
              updatedAt: typeof incomingTop.updatedAt === 'string' ? incomingTop.updatedAt : undefined,
            });
          }
          (current as unknown as Record<string, unknown>)[cfg.storeKey] = normalizedDocs;
          persistWorkspace(current, { syncToCloud: false });
          return;
        }
        if (cfg.storeKey === 'payments' || cfg.storeKey === 'agentPayments') {
          const cleanDocs: Array<Record<string, unknown>> = [];
          const cleanupOps: SyncOp[] = [];
          for (const d of docs) {
            if (d.status === 'estornado') {
              const docId = String(d[cfg.idField] || '');
              const cacheKey = `${cfg.colName}:${docId}`;
              if (docId && !attemptedReversedCleanupKeys.has(cacheKey)) {
                attemptedReversedCleanupKeys.add(cacheKey);
                cleanupOps.push({ kind: 'delete', path: [cfg.colName, docId] });
              }
            } else {
              cleanDocs.push(d);
            }
          }
          if (cleanupOps.length > 0) {
            void commitFirestoreOps(cleanupOps);
          }
          (current as unknown as Record<string, unknown>)[cfg.storeKey] = cleanDocs;
          persistWorkspace(current, { syncToCloud: false });
          return;
        }
        (current as unknown as Record<string, unknown>)[cfg.storeKey] = docs;
        persistWorkspace(current, { syncToCloud: false });
      },
      (err) => {
        emitCloudSyncStatus({
          state: 'error',
          lastError: describeFirestoreError(err),
        });
        try {
          handleFirestoreError(err, OperationType.LIST, cfg.colName);
        } catch {
          // Structured FirestoreErrorInfo logged cleanly without crashing UI
        }
      }
    );
    activeCloudUnsubs.push(unsub);
  }
}

function persistWorkspace(
  next: WorkspaceSnapshot,
  options: { syncToCloud?: boolean } = { syncToCloud: true }
) {
  const prev = memoryStore ? cloneStore(memoryStore) : loadWorkspace();
  memoryStore = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  const snapshot = getWorkspaceSnapshot();
  listeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  });
  if (options.syncToCloud !== false) {
    void syncDiffToFirestore(prev, next);
  }
}

function sortedSnapshot(store: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    ...store,
    drivers: [...store.drivers].sort((a, b) => a.name.localeCompare(b.name)),
    agents: [...store.agents].sort((a, b) => a.name.localeCompare(b.name)),
    clients: [...store.clients].sort((a, b) => a.name.localeCompare(b.name)),
    trips: [...store.trips].sort(
      (a, b) => b.tripDate.localeCompare(a.tripDate) || b.tripNumber.localeCompare(a.tripNumber)
    ),
    tolls: [...store.tolls].sort((a, b) => b.tollDate.localeCompare(a.tollDate)),
    payments: [...store.payments].sort((a, b) => b.paymentDate.localeCompare(a.paymentDate)),
    agentPayments: [...store.agentPayments].sort((a, b) =>
      b.paymentDate.localeCompare(a.paymentDate)
    ),
    clientInvoices: [...store.clientInvoices].sort((a, b) =>
      b.issueDate.localeCompare(a.issueDate)
    ),
  };
}

export function getWorkspaceSnapshot(): WorkspaceSnapshot {
  return sortedSnapshot(loadWorkspace());
}

export function subscribeWorkspace(callback: (snap: WorkspaceSnapshot) => void): () => void {
  listeners.add(callback);
  callback(getWorkspaceSnapshot());
  return () => {
    listeners.delete(callback);
  };
}

function cloneStore(store: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    drivers: [...store.drivers],
    driverPii: { ...store.driverPii },
    agents: [...store.agents],
    agentPii: { ...store.agentPii },
    clients: [...store.clients],
    categories: [...store.categories],
    pricingTables: [...store.pricingTables],
    trips: [...store.trips],
    tolls: [...store.tolls],
    payments: [...store.payments],
    agentPayments: [...store.agentPayments],
    clientInvoices: [...store.clientInvoices],
    auditLogs: [...store.auditLogs],
    settingsList: [...store.settingsList],
    usersList: [...store.usersList],
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function maskCpf(cpf: string): string {
  const digits = cpf.replace(/\D/g, '');
  if (digits.length === 11) {
    return `***.***.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
  }
  if (!cpf.trim()) return 'Não informado';
  return '***.***.***-**';
}

export function maskPhonePreview(phone: string): string {
  const clean = phone.trim();
  if (!clean) return 'Não informado';
  if (clean.length <= 6) return clean;
  return `${clean.slice(0, 5)}••••${clean.slice(-4)}`;
}

export function formatCpfInput(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export function formatPhoneInput(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7, 11)}`;
}

export function cleanObj<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== '') {
      result[k] = v;
    }
  }
  return result;
}

export function isRootAdminEmail(email?: string | null): boolean {
  return (email ?? '').toLowerCase() === ROOT_ADMIN_EMAIL.toLowerCase();
}

function appendAuditEntry(
  store: WorkspaceSnapshot,
  params: {
    user: AppSessionUser;
    authorizedUids: string[];
    entityType: AuditLog['entityType'];
    entityId: string;
    action: AuditLog['action'];
    summary: string;
  }
) {
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const entry: AuditLog = {
    id: makeId('log'),
    ownerId: params.user.uid,
    authorizedUids: uids,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    summary: params.summary.slice(0, 400),
    actorEmail: params.user.email || 'acesso-pin@elnathan.local',
    actorUid: params.user.uid,
    createdAt: nowIso(),
  };
  store.auditLogs = [entry, ...store.auditLogs].slice(0, 300);
}

export async function logAudit(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  entityType: AuditLog['entityType'];
  entityId: string;
  action: AuditLog['action'];
  summary: string;
}) {
  const store = cloneStore(loadWorkspace());
  appendAuditEntry(store, params);
  persistWorkspace(store);
}

export async function bootstrapWorkspaceForUser(user: AppSessionUser): Promise<{
  profile: UserProfile;
  authorizedUids: string[];
}> {
  const firebaseUser = await ensureFirebaseSession();
  const effectiveUid = firebaseUser?.uid || user.uid;
  const store = cloneStore(loadWorkspace());
  const authorizedUids = Array.from(new Set([user.uid, effectiveUid]));
  const stamp = nowIso();

  // Pull initial collections from Firestore when Firebase session is active
  let cloudHasCategories = false;
  let cloudHasPricing = false;
  let cloudHasSettings = false;
  let cloudReachable = false;

  ensureOnlineSyncListener();
  if (firebaseUser) {
    emitCloudSyncStatus({
      state: 'syncing',
      lastError: null,
      pendingCount: loadPendingSyncQueue().length,
    });
    try {
      await Promise.all(
        COLLECTION_SYNC_MAP.map(async (cfg) => {
          const q = buildCollectionQuery(cfg.colName, cfg.limitCount, effectiveUid, cfg.orderByField);
          const snap = await getDocs(q);
          cloudReachable = true;
          if (cfg.storeKey === 'categories') cloudHasCategories = !snap.empty;
          if (cfg.storeKey === 'pricingTables') cloudHasPricing = !snap.empty;
          if (cfg.storeKey === 'settingsList') cloudHasSettings = !snap.empty;
          if (!snap.empty) {
            const rawDocs = snap.docs.map((d) => {
              const rawData = d.data() as Record<string, unknown>;
              recordCloudMeta(`${cfg.colName}/${d.id}`, rawData);
              const normalized = normalizeFirestoreValue(rawData) as Record<string, unknown>;
              return {
                ...normalized,
                [cfg.idField]: (normalized[cfg.idField] as string) || d.id,
              };
            });
            const mergedDocs = mergeDocsWithPendingQueue(cfg.colName, cfg.idField, rawDocs);
            (store as unknown as Record<string, unknown>)[cfg.storeKey] = mergedDocs;
          }
        })
      );
      const remaining = loadPendingSyncQueue().length;
      emitCloudSyncStatus({
        state: remaining > 0 ? 'syncing' : 'synced',
        lastSyncedAt: nowIso(),
        lastError: null,
        pendingCount: remaining,
      });
    } catch (err) {
      emitCloudSyncStatus({
        state: 'error',
        pendingCount: loadPendingSyncQueue().length,
        lastError: describeFirestoreError(err),
      });
      try {
        handleFirestoreError(err, OperationType.LIST, 'bootstrap');
      } catch {
        // Fallback gracefully to local cache when offline or waiting on Firebase rules
      }
    }
  } else {
    emitCloudSyncStatus({
      state: 'offline',
      pendingCount: loadPendingSyncQueue().length,
      lastError: getLastFirebaseAuthError() || 'Sincronização em nuvem aguardando conexão.',
    });
  }

  let profile =
    store.usersList.find(
      (u) =>
        (firebaseUser && u.uid === firebaseUser.uid) ||
        (firebaseUser?.email && u.email.toLowerCase() === firebaseUser.email.toLowerCase()) ||
        u.uid === user.uid ||
        u.uid === effectiveUid
    ) || null;
  if (firebaseUser && !firebaseUser.isAnonymous && firebaseUser.email) {
    const fbEmail = firebaseUser.email;
    const isRoot = isRootAdminEmail(fbEmail);
    const existingByUid = store.usersList.find((u) => u.uid === firebaseUser.uid);
    if (!existingByUid) {
      const createdProfile: UserProfile = {
        uid: firebaseUser.uid,
        email: fbEmail,
        displayName: firebaseUser.displayName || fbEmail.split('@')[0] || 'Operador',
        role: isRoot ? 'admin' : 'visualizador',
        status: 'ativo',
        createdAt: stamp,
        updatedAt: stamp,
      };
      store.usersList.push(createdProfile);
      profile = createdProfile;
    } else {
      if (isRoot && existingByUid.role !== 'admin') {
        existingByUid.role = 'admin';
        existingByUid.status = 'ativo';
        existingByUid.updatedAt = stamp;
      }
      profile = existingByUid;
    }
  } else if (!profile) {
    profile = {
      uid: user.uid,
      email: user.email || '',
      displayName: user.displayName || 'El Nathan Transportes',
      role: 'admin',
      status: 'ativo',
      createdAt: stamp,
      updatedAt: stamp,
    };
    store.usersList.push(profile);
  }

  if (store.categories.length === 0) {
    store.categories = INITIAL_VEHICLE_CATEGORIES.map((cat) => ({
      id: `cat_${cat.code.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`,
      ownerId: effectiveUid,
      authorizedUids,
      code: cat.code,
      label: cat.label,
      description: cat.description,
      isOfficial: cat.isOfficial,
      active: cat.active,
      createdAt: stamp,
      updatedAt: stamp,
    }));
  }

  const savedDefaultPricing = loadSavedDefaultPricing();
  const currentCloudPricing = resolveActivePricingTable(store.pricingTables);
  let shouldPushCustomPricingToCloud = false;

  if (store.pricingTables.length === 0) {
    const basePricing = savedDefaultPricing ?? {
      version: OFFICIAL_PRICING_CONFIG.version,
      name: 'Tabelas Oficiais El Nathan Transportes',
      aggregateBrackets: OFFICIAL_PRICING_CONFIG.aggregateBrackets,
      clientBrackets: OFFICIAL_PRICING_CONFIG.clientBrackets,
      bonusCampaigns: DEFAULT_BONUS_CAMPAIGNS,
      updatedBy: 'Sistema',
    };
    store.pricingTables = [
      {
        id: 'official_v1',
        ownerId: effectiveUid,
        authorizedUids,
        name: basePricing.name,
        version: basePricing.version,
        aggregateBrackets: basePricing.aggregateBrackets,
        clientBrackets: basePricing.clientBrackets,
        bonusCampaigns: basePricing.bonusCampaigns ?? DEFAULT_BONUS_CAMPAIGNS,
        updatedBy: basePricing.updatedBy,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ];
  } else if (
    savedDefaultPricing &&
    currentCloudPricing &&
    (savedDefaultPricing.version > currentCloudPricing.version ||
      (currentCloudPricing.updatedBy === 'Sistema' &&
        currentCloudPricing.version <= 1 &&
        savedDefaultPricing.updatedBy !== 'Sistema'))
  ) {
    store.pricingTables = [
      {
        ...currentCloudPricing,
        id: currentCloudPricing.id || 'official_v1',
        ownerId: effectiveUid,
        authorizedUids,
        name: savedDefaultPricing.name,
        version: savedDefaultPricing.version,
        aggregateBrackets: savedDefaultPricing.aggregateBrackets,
        clientBrackets: savedDefaultPricing.clientBrackets,
        bonusCampaigns:
          savedDefaultPricing.bonusCampaigns ??
          currentCloudPricing.bonusCampaigns ??
          DEFAULT_BONUS_CAMPAIGNS,
        updatedBy: savedDefaultPricing.updatedBy || 'Administração',
        updatedAt: stamp,
      },
    ];
    shouldPushCustomPricingToCloud = true;
  } else if (currentCloudPricing) {
    const resolvedCampaigns = Array.isArray(currentCloudPricing.bonusCampaigns)
      ? currentCloudPricing.bonusCampaigns
      : savedDefaultPricing?.bonusCampaigns ?? DEFAULT_BONUS_CAMPAIGNS;
    if (!Array.isArray(currentCloudPricing.bonusCampaigns)) {
      store.pricingTables = store.pricingTables.map((pt) =>
        pt.id === currentCloudPricing.id
          ? { ...pt, bonusCampaigns: resolvedCampaigns, updatedAt: stamp }
          : pt
      );
      shouldPushCustomPricingToCloud = true;
    }
    if (currentCloudPricing.version > 1 || currentCloudPricing.updatedBy !== 'Sistema') {
      saveCustomDefaultPricing({
        version: currentCloudPricing.version,
        name: currentCloudPricing.name,
        aggregateBrackets: currentCloudPricing.aggregateBrackets,
        clientBrackets: currentCloudPricing.clientBrackets,
        bonusCampaigns: resolvedCampaigns,
        updatedBy: currentCloudPricing.updatedBy,
        updatedAt: typeof currentCloudPricing.updatedAt === 'string' ? currentCloudPricing.updatedAt : stamp,
      });
    }
  }

  if (store.settingsList.length === 0) {
    store.settingsList = [
      {
        id: 'main',
        ownerId: effectiveUid,
        authorizedUids,
        companyName: 'El Nathan Transportes',
        defaultTollRule: 'reembolsavel_cliente',
        requireConfirmationBeforeSave: true,
        autoReceiveClientOnDriverPay: true,
        defaultClientName: 'DHL',
        agentCommissionByCategory: { ...DEFAULT_AGENT_COMMISSION_BY_CATEGORY },
        nextTripSeq: 1,
        nextInvoiceSeq: 1,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ];
  }

  const purged = purgeReversedPaymentsInStore(store);
  const cleanupOps: SyncOp[] = [];
  for (const id of purged.deletedPaymentIds) {
    const cacheKey = `payments:${id}`;
    attemptedReversedCleanupKeys.add(cacheKey);
    cleanupOps.push({ kind: 'delete', path: ['payments', id] });
  }
  for (const id of purged.deletedAgentPaymentIds) {
    const cacheKey = `agentPayments:${id}`;
    attemptedReversedCleanupKeys.add(cacheKey);
    cleanupOps.push({ kind: 'delete', path: ['agentPayments', id] });
  }
  for (const id of purged.deletedInvoiceIds) {
    cleanupOps.push({ kind: 'delete', path: ['clientInvoices', id] });
  }
  for (const trip of purged.updatedTrips) {
    cleanupOps.push({
      kind: 'set',
      path: ['trips', trip.id],
      data: trip as unknown as Record<string, unknown>,
    });
  }

  persistWorkspace(store, { syncToCloud: false });

  // Push local unsynced documents or missing seed defaults to Firestore
  if (cloudReachable && firebaseUser) {
    const seedOps: SyncOp[] = [...cleanupOps];
    if (!cloudHasCategories) {
      for (const cat of store.categories) {
        seedOps.push({
          kind: 'set',
          path: ['vehicleCategories', cat.id],
          data: cat as unknown as Record<string, unknown>,
        });
      }
    }
    if (!cloudHasPricing || shouldPushCustomPricingToCloud) {
      for (const pt of store.pricingTables) {
        seedOps.push({
          kind: 'set',
          path: ['pricingTables', pt.id],
          data: pt as unknown as Record<string, unknown>,
        });
      }
    }
    if (!cloudHasSettings) {
      for (const st of store.settingsList) {
        seedOps.push({
          kind: 'set',
          path: ['appSettings', st.id],
          data: st as unknown as Record<string, unknown>,
        });
      }
    }
    for (const cfg of COLLECTION_SYNC_MAP) {
      if (cfg.colName === 'users' || cfg.colName === 'auditLogs') continue;
      const list = store[cfg.storeKey] as unknown as Array<Record<string, unknown>>;
      for (const item of list) {
        const id = String(item[cfg.idField] || '');
        if (id && !cloudMetaCache.has(`${cfg.colName}/${id}`)) {
          seedOps.push({ kind: 'set', path: [cfg.colName, id], data: item });
        }
      }
    }
    if (seedOps.length > 0) {
      enqueuePendingSyncOps(seedOps);
    }
    if (loadPendingSyncQueue().length > 0) {
      await flushPendingSyncQueue();
    }
  }

  startFirestoreSync(firebaseUser ? effectiveUid : null);
  if (cloudReachable && firebaseUser) {
    void prefetchMissingPrivatePiiFromCloud();
  }
  return { profile, authorizedUids };
}

export function getCachedDriverPiiMap(): Record<string, DriverPrivatePII> {
  return { ...loadWorkspace().driverPii };
}

export function getCachedAgentPiiMap(): Record<string, AgentPrivatePII> {
  return { ...loadWorkspace().agentPii };
}

export async function prefetchMissingPrivatePiiFromCloud(): Promise<void> {
  const session = await ensureFirebaseSession();
  if (!session) return;
  const initialStore = loadWorkspace();
  const missingDrivers = initialStore.drivers.filter((d) => !initialStore.driverPii[d.id]).slice(0, 80);
  const missingAgents = initialStore.agents.filter((a) => !initialStore.agentPii[a.id]).slice(0, 50);
  if (missingDrivers.length === 0 && missingAgents.length === 0) return;

  const foundDriverPii: Record<string, DriverPrivatePII> = {};
  const foundAgentPii: Record<string, AgentPrivatePII> = {};

  await Promise.allSettled([
    ...missingDrivers.map(async (d) => {
      try {
        const snap = await getDoc(doc(db, 'drivers', d.id, 'private', 'pii'));
        if (snap.exists()) {
          const raw = snap.data() as Record<string, unknown>;
          recordCloudMeta(`drivers/${d.id}/private/pii`, raw);
          foundDriverPii[d.id] = normalizeFirestoreValue(raw) as DriverPrivatePII;
        }
      } catch {
        // Ignore restricted/offline PII docs
      }
    }),
    ...missingAgents.map(async (a) => {
      try {
        const snap = await getDoc(doc(db, 'agents', a.id, 'private', 'pii'));
        if (snap.exists()) {
          const raw = snap.data() as Record<string, unknown>;
          recordCloudMeta(`agents/${a.id}/private/pii`, raw);
          foundAgentPii[a.id] = normalizeFirestoreValue(raw) as AgentPrivatePII;
        }
      } catch {
        // Ignore restricted/offline PII docs
      }
    }),
  ]);

  if (Object.keys(foundDriverPii).length === 0 && Object.keys(foundAgentPii).length === 0) {
    return;
  }
  const latest = cloneStore(loadWorkspace());
  latest.driverPii = { ...foundDriverPii, ...latest.driverPii };
  latest.agentPii = { ...foundAgentPii, ...latest.agentPii };
  persistWorkspace(latest, { syncToCloud: false });
}

export async function fetchDriverPIIQuiet(driver: Driver): Promise<DriverPrivatePII | null> {
  const current = loadWorkspace();
  const cached = current.driverPii[driver.id];
  if (cached) return cached;
  try {
    const session = await ensureFirebaseSession();
    if (!session) return null;
    const snap = await getDoc(doc(db, 'drivers', driver.id, 'private', 'pii'));
    if (snap.exists()) {
      const raw = snap.data() as Record<string, unknown>;
      recordCloudMeta(`drivers/${driver.id}/private/pii`, raw);
      const pii = normalizeFirestoreValue(raw) as DriverPrivatePII;
      const updated = cloneStore(loadWorkspace());
      updated.driverPii[driver.id] = pii;
      persistWorkspace(updated, { syncToCloud: false });
      return pii;
    }
  } catch {
    // Ignore permission or network failures silently
  }
  return null;
}

export async function forceCloudResync(user: AppSessionUser): Promise<CloudSyncStatus> {
  const session = await ensureFirebaseSession();
  if (!session) {
    emitCloudSyncStatus({
      state: 'offline',
      pendingCount: loadPendingSyncQueue().length,
      lastError: getLastFirebaseAuthError() || 'Autenticação Firebase indisponível.',
    });
    return cloudSyncStatus;
  }

  // Snapshot local records before pulling from Firestore so offline edits/records are preserved
  const localBeforePull = cloneStore(loadWorkspace());

  // 1. Pull cloud documents first so cloudMetaCache has exact ownerId/createdAt of existing docs
  await bootstrapWorkspaceForUser(user);

  // 2. Push any local records that do not yet exist in Firestore (skipping factory/system-only defaults if cloud has them)
  const afterPull = cloneStore(loadWorkspace());
  const missingLocalOps: SyncOp[] = [];
  let mergedAny = false;

  for (const cfg of COLLECTION_SYNC_MAP) {
    if (cfg.colName === 'users' || cfg.colName === 'auditLogs') continue;
    const localList = localBeforePull[cfg.storeKey] as unknown as Array<Record<string, unknown>>;
    const currentList = afterPull[cfg.storeKey] as unknown as Array<Record<string, unknown>>;
    const existingIds = new Set(currentList.map((item) => String(item[cfg.idField] || '')));

    for (const item of localList) {
      const id = String(item[cfg.idField] || '');
      if (!id) continue;
      if (!cloudMetaCache.has(`${cfg.colName}/${id}`)) {
        if (!existingIds.has(id)) {
          currentList.push(item);
          existingIds.add(id);
          mergedAny = true;
        }
        missingLocalOps.push({ kind: 'set', path: [cfg.colName, id], data: item });
      }
    }
  }

  for (const [driverId, pii] of Object.entries(localBeforePull.driverPii)) {
    if (!cloudMetaCache.has(`drivers/${driverId}/private/pii`)) {
      if (!afterPull.driverPii[driverId]) {
        afterPull.driverPii[driverId] = pii;
        mergedAny = true;
      }
      missingLocalOps.push({
        kind: 'set',
        path: ['drivers', driverId, 'private', 'pii'],
        data: pii as unknown as Record<string, unknown>,
      });
    }
  }

  for (const [agentId, pii] of Object.entries(localBeforePull.agentPii)) {
    if (!cloudMetaCache.has(`agents/${agentId}/private/pii`)) {
      if (!afterPull.agentPii[agentId]) {
        afterPull.agentPii[agentId] = pii;
        mergedAny = true;
      }
      missingLocalOps.push({
        kind: 'set',
        path: ['agents', agentId, 'private', 'pii'],
        data: pii as unknown as Record<string, unknown>,
      });
    }
  }

  if (mergedAny) {
    persistWorkspace(afterPull, { syncToCloud: false });
  }
  if (missingLocalOps.length > 0) {
    await commitFirestoreOps(missingLocalOps);
  } else if (loadPendingSyncQueue().length > 0) {
    await flushPendingSyncQueue();
  }
  return cloudSyncStatus;
}

export async function connectGoogleCloudSync(user: AppSessionUser): Promise<CloudSyncStatus> {
  await signInWithGoogleForSync();
  await forceCloudResync(user);
  return cloudSyncStatus;
}

export async function disconnectGoogleCloudSync(user: AppSessionUser): Promise<void> {
  stopFirestoreSync();
  await signOutFirebaseSync();
  await bootstrapWorkspaceForUser(user);
}

// --- Drivers & Protected PII ---
export async function saveDriverWithPII(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  existingDriver?: Driver;
  name: string;
  cpf: string;
  phone: string;
  pixKey?: string;
  vehicles: DriverVehicle[];
  status: RecordStatus;
  notes?: string;
  preserveBlankPii?: boolean;
}): Promise<string> {
  const store = cloneStore(loadWorkspace());
  const driverId = params.existingDriver?.id ?? makeId('drv');
  const primaryVehicle = params.vehicles[0];
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();
  const hasNewPiiInput = Boolean(
    params.cpf.trim() || params.phone.trim() || params.pixKey?.trim()
  );
  const preservePii = Boolean(
    params.existingDriver && params.preserveBlankPii && !hasNewPiiInput
  );

  const driverRecord = cleanObj({
    id: driverId,
    ownerId: params.existingDriver?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    name: params.name.trim(),
    phonePreview: preservePii
      ? params.existingDriver?.phonePreview || 'Não informado'
      : maskPhonePreview(params.phone),
    cpfMasked: preservePii
      ? params.existingDriver?.cpfMasked || 'Não informado'
      : maskCpf(params.cpf),
    defaultVehicleCategory: primaryVehicle.category,
    defaultPlate: primaryVehicle.plate.toUpperCase(),
    vehicles: params.vehicles.map((v) => ({
      id: v.id,
      category: v.category,
      plate: v.plate.toUpperCase(),
      model: v.model?.trim() || '',
    })),
    status: params.status,
    notes: params.notes?.trim() || undefined,
    createdAt: params.existingDriver?.createdAt ?? stamp,
    updatedAt: stamp,
  }) as unknown as Driver;

  const idx = store.drivers.findIndex((d) => d.id === driverId);
  if (idx >= 0) store.drivers[idx] = driverRecord;
  else store.drivers.push(driverRecord);

  if (!preservePii) {
    const existingPii = store.driverPii[driverId];
    const piiRecord = cleanObj({
      ownerId: params.existingDriver?.ownerId ?? params.user.uid,
      cpf: params.cpf.trim() || 'Não informado',
      phone: params.phone.trim() || 'Não informado',
      pixKey: params.pixKey?.trim() || undefined,
      createdAt: existingPii?.createdAt ?? stamp,
      updatedAt: stamp,
    }) as unknown as DriverPrivatePII;
    store.driverPii[driverId] = piiRecord;
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'driver',
    entityId: driverId,
    action: params.existingDriver ? 'update' : 'create',
    summary: `${params.existingDriver ? 'Atualizou' : 'Cadastrou'} motorista ${params.name.trim()} (${primaryVehicle.category} - ${primaryVehicle.plate.toUpperCase()})`,
  });

  persistWorkspace(store);
  return driverId;
}

export async function revealDriverPII(
  user: AppSessionUser,
  authorizedUids: string[],
  driver: Driver
): Promise<DriverPrivatePII | null> {
  const store = cloneStore(loadWorkspace());
  let pii = store.driverPii[driver.id] ?? null;
  if (!pii) {
    try {
      await ensureFirebaseSession();
      const snap = await getDoc(doc(db, 'drivers', driver.id, 'private', 'pii'));
      if (snap.exists()) {
        const raw = snap.data() as Record<string, unknown>;
        recordCloudMeta(`drivers/${driver.id}/private/pii`, raw);
        pii = normalizeFirestoreValue(raw) as DriverPrivatePII;
        store.driverPii[driver.id] = pii;
      }
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.GET, `drivers/${driver.id}/private/pii`);
      } catch {
        // Logged cleanly
      }
    }
  }
  appendAuditEntry(store, {
    user,
    authorizedUids,
    entityType: 'driver_pii',
    entityId: driver.id,
    action: 'reveal_pii',
    summary: `Visualizou CPF/dados protegidos do motorista ${driver.name}`,
  });
  persistWorkspace(store);
  return pii;
}

// --- Agents (Agenciadores) & Protected PII ---
export async function saveAgentWithPII(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  existingAgent?: Agent;
  name: string;
  cpf: string;
  phone: string;
  pixKey?: string;
  status: RecordStatus;
  notes?: string;
  preserveBlankPii?: boolean;
}): Promise<string> {
  const store = cloneStore(loadWorkspace());
  const agentId = params.existingAgent?.id ?? makeId('agt');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();
  const cleanName = params.name.trim();
  const hasNewPiiInput = Boolean(
    params.cpf.trim() || params.phone.trim() || params.pixKey?.trim()
  );
  const preservePii = Boolean(
    params.existingAgent && params.preserveBlankPii && !hasNewPiiInput
  );

  const agentRecord = cleanObj({
    id: agentId,
    ownerId: params.existingAgent?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    name: cleanName,
    phonePreview: preservePii
      ? params.existingAgent?.phonePreview || 'Não informado'
      : maskPhonePreview(params.phone),
    cpfMasked: preservePii
      ? params.existingAgent?.cpfMasked || 'Não informado'
      : maskCpf(params.cpf),
    status: params.status,
    notes: params.notes?.trim() || undefined,
    createdAt: params.existingAgent?.createdAt ?? stamp,
    updatedAt: stamp,
  }) as unknown as Agent;

  const idx = store.agents.findIndex((a) => a.id === agentId);
  if (idx >= 0) store.agents[idx] = agentRecord;
  else store.agents.push(agentRecord);

  if (!preservePii) {
    const existingPii = store.agentPii[agentId];
    const piiRecord = cleanObj({
      ownerId: params.existingAgent?.ownerId ?? params.user.uid,
      cpf: params.cpf.trim() || 'Não informado',
      phone: params.phone.trim() || 'Não informado',
      pixKey: params.pixKey?.trim() || undefined,
      createdAt: existingPii?.createdAt ?? stamp,
      updatedAt: stamp,
    }) as unknown as AgentPrivatePII;
    store.agentPii[agentId] = piiRecord;
  }

  // Keep agentName synced on pending trips if renamed
  if (params.existingAgent && params.existingAgent.name !== cleanName) {
    store.trips = store.trips.map((t) =>
      t.agentId === agentId ? { ...t, agentName: cleanName, updatedAt: stamp } : t
    );
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'agent',
    entityId: agentId,
    action: params.existingAgent ? 'update' : 'create',
    summary: `${params.existingAgent ? 'Atualizou' : 'Cadastrou'} agenciador ${cleanName}`,
  });

  persistWorkspace(store);
  return agentId;
}

export async function revealAgentPII(
  user: AppSessionUser,
  authorizedUids: string[],
  agent: Agent
): Promise<AgentPrivatePII | null> {
  const store = cloneStore(loadWorkspace());
  let pii = store.agentPii[agent.id] ?? null;
  if (!pii) {
    try {
      await ensureFirebaseSession();
      const snap = await getDoc(doc(db, 'agents', agent.id, 'private', 'pii'));
      if (snap.exists()) {
        const raw = snap.data() as Record<string, unknown>;
        recordCloudMeta(`agents/${agent.id}/private/pii`, raw);
        pii = normalizeFirestoreValue(raw) as AgentPrivatePII;
        store.agentPii[agent.id] = pii;
      }
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.GET, `agents/${agent.id}/private/pii`);
      } catch {
        // Logged cleanly
      }
    }
  }
  appendAuditEntry(store, {
    user,
    authorizedUids,
    entityType: 'agent_pii',
    entityId: agent.id,
    action: 'reveal_pii',
    summary: `Visualizou CPF/telefone protegidos do agenciador ${agent.name}`,
  });
  persistWorkspace(store);
  return pii;
}

export async function deleteAgentWithPIIAdmin(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  agent: Agent;
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const hasConfirmedPay = store.agentPayments.some(
    (p) => p.agentId === params.agent.id && p.status !== 'estornado'
  );
  if (hasConfirmedPay) {
    throw new Error(
      'Este agenciador possui pagamentos de comissão confirmados. Estorne o pagamento primeiro ou altere a situação para Inativo.'
    );
  }
  const hasPaidTrip = store.trips.some(
    (t) => t.agentId === params.agent.id && t.agentCommissionStatus === 'pago'
  );
  if (hasPaidTrip) {
    throw new Error(
      'Este agenciador possui viagens com comissão já quitada. Inative o cadastro para preservar o histórico.'
    );
  }

  store.agents = store.agents.filter((a) => a.id !== params.agent.id);
  delete store.agentPii[params.agent.id];

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'agent',
    entityId: params.agent.id,
    action: 'delete',
    summary: `Excluiu cadastro do agenciador ${params.agent.name}`,
  });

  persistWorkspace(store);
}

// --- Clients ---
export async function saveClient(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  existingClient?: Client;
  name: string;
  document?: string;
  contactName?: string;
  phone?: string;
  defaultTollRule: TollReimbursementStatus;
  status: RecordStatus;
  notes?: string;
}): Promise<string> {
  const store = cloneStore(loadWorkspace());
  const clientId = params.existingClient?.id ?? makeId('cli');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();

  const clientRecord = cleanObj({
    id: clientId,
    ownerId: params.existingClient?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    name: params.name.trim(),
    document: params.document?.trim() || undefined,
    contactName: params.contactName?.trim() || undefined,
    phone: params.phone?.trim() || undefined,
    defaultTollRule: params.defaultTollRule,
    status: params.status,
    notes: params.notes?.trim() || undefined,
    createdAt: params.existingClient?.createdAt ?? stamp,
    updatedAt: stamp,
  }) as unknown as Client;

  const idx = store.clients.findIndex((c) => c.id === clientId);
  if (idx >= 0) store.clients[idx] = clientRecord;
  else store.clients.push(clientRecord);

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'client',
    entityId: clientId,
    action: params.existingClient ? 'update' : 'create',
    summary: `${params.existingClient ? 'Atualizou' : 'Cadastrou'} cliente ${params.name.trim()}`,
  });

  persistWorkspace(store);
  return clientId;
}

// --- Trips & Tolls Creation / Update ---
export async function createTripWithTolls(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  settings: AppSettings | null;
  pricingConfig: OfficialPricingConfig;
  driver: Driver;
  vehicleCategory: string;
  vehiclePlate: string;
  client?: Client | null;
  clientName?: string;
  agent?: Agent | null;
  agentCommissionAmount?: number;
  km: number;
  tripDate: string;
  tolls: ParsedTollDraft[];
  companyExpenses: number;
  driverExtraPayment?: number;
  bonusOverride?: { clientBonusAmount: number; driverBonusAmount: number; label?: string } | null;
  customOverride?: { clientBilling: number; aggregatePayment: number } | null;
  receiptRef?: string;
  notes?: string;
  source: TripSource;
}): Promise<{ tripId: string; tripNumber: string }> {
  if (!Number.isFinite(params.km) || params.km <= 0 || params.km > 5000) {
    throw new Error('A quilometragem deve estar entre 1 e 5000 km.');
  }
  if (params.tolls.length > 450) {
    throw new Error('Quantidade de pedágios excede o limite de uma única transação (450).');
  }

  const tripId = makeId('trp');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const calc = calculateTripFinancials({
    km: params.km,
    vehicleCategory: params.vehicleCategory,
    tripDate: params.tripDate,
    clientId: params.client?.id,
    tolls: params.tolls.map((t) => ({
      amount: roundCurrency(Number(t.amount || 0)),
      reimbursementStatus: t.reimbursementStatus,
    })),
    companyExpenses: params.companyExpenses,
    driverExtraPayment: params.driverExtraPayment,
    agentCommissionAmount: params.agentCommissionAmount,
    bonusOverride: params.bonusOverride,
    pricingConfig: params.pricingConfig,
    customOverride: params.customOverride,
  });

  if (calc.outOfRange) {
    throw new Error(calc.errorMessage || 'Quilometragem ou categoria fora da tabela.');
  }

  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  const settingsIdx = params.settings
    ? store.settingsList.findIndex((s) => s.id === params.settings!.id)
    : 0;
  const currentSettings = settingsIdx >= 0 ? store.settingsList[settingsIdx] : null;
  const seq = currentSettings ? Number(currentSettings.nextTripSeq || 1) : store.trips.length + 1;
  const tripNumber = `ELN-${String(seq).padStart(4, '0')}`;

  const tripRecord = cleanObj({
    id: tripId,
    ownerId: params.user.uid,
    authorizedUids: uids,
    tripNumber,
    tripDate: params.tripDate,
    driverId: params.driver.id,
    driverName: params.driver.name,
    vehicleCategory: calc.vehicleCategory,
    vehiclePlate: params.vehiclePlate.toUpperCase(),
    clientId: params.client?.id || undefined,
    clientName: params.client?.name || params.clientName?.trim() || undefined,
    km: calc.km,
    clientBracketLabel: calc.clientBracketLabel,
    aggregateBracketLabel: calc.aggregateBracketLabel,
    clientBilling: calc.clientBilling,
    clientBonusAmount: calc.clientBonusAmount > 0 ? calc.clientBonusAmount : undefined,
    driverBonusAmount: calc.driverBonusAmount > 0 ? calc.driverBonusAmount : undefined,
    bonusCampaignLabel:
      calc.clientBonusAmount > 0 || calc.driverBonusAmount > 0
        ? calc.appliedBonusLabel || undefined
        : undefined,
    driverExtraPayment: calc.driverExtraPayment > 0 ? calc.driverExtraPayment : undefined,
    aggregatePayment: calc.aggregatePayment,
    grossProfit: calc.grossProfit,
    tollsTotal: calc.tollsTotal,
    tollsReimbursedByClient: calc.tollsReimbursedByClient,
    tollsPaidByCompany: calc.tollsPaidByCompany,
    tollsAdvancedByDriver: calc.tollsAdvancedByDriver,
    tollsSeparateSettlement: calc.tollsSeparateSettlement,
    tollsCount: params.tolls.length,
    companyExpenses: calc.companyExpenses,
    agentId: params.agent?.id || undefined,
    agentName: params.agent?.name || undefined,
    agentCommissionAmount: calc.agentCommissionAmount > 0 ? calc.agentCommissionAmount : undefined,
    agentCommissionStatus: calc.agentCommissionAmount > 0 ? 'pendente' : undefined,
    netResult: calc.netResult,
    paymentStatus: 'pendente',
    clientBillingStatus: 'a_faturar',
    customNegotiatedPricing: calc.customNegotiatedPricing ? true : undefined,
    receiptRef: params.receiptRef?.trim() || undefined,
    notes: params.notes?.trim() || undefined,
    pricingSnapshot: calc.pricingSnapshot,
    source: params.source,
    createdBy: params.user.displayName || 'Operador',
    createdAt: stamp,
    updatedAt: stamp,
  }) as unknown as Trip;

  store.trips.push(tripRecord);

  for (const t of params.tolls) {
    const tollAmount = roundCurrency(Number(t.amount));
    if (tollAmount <= 0) continue;
    const tollId = makeId('tol');
    const tollRecord = cleanObj({
      id: tollId,
      ownerId: params.user.uid,
      authorizedUids: uids,
      tripId,
      tripNumber,
      driverId: params.driver.id,
      driverName: params.driver.name,
      clientId: params.client?.id || undefined,
      clientName: params.client?.name || undefined,
      amount: tollAmount,
      highway: t.highway?.trim() || undefined,
      plaza: t.plaza?.trim() || undefined,
      tollDate: params.tripDate,
      paidBy: t.paidBy,
      paymentMethod: t.paymentMethod,
      tagOperator: t.tagOperator,
      reimbursementStatus: t.reimbursementStatus,
      receiptRef: t.receiptRef?.trim() || undefined,
      createdAt: stamp,
      updatedAt: stamp,
    }) as unknown as Toll;
    store.tolls.push(tollRecord);
  }

  if (settingsIdx >= 0 && currentSettings) {
    store.settingsList[settingsIdx] = {
      ...currentSettings,
      nextTripSeq: seq + 1,
      updatedAt: stamp,
    };
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'trip',
    entityId: tripId,
    action: 'create',
    summary: `Lançou viagem ${tripNumber}: ${params.driver.name}, ${calc.vehicleCategory}, ${calc.km} km, Fat. R$ ${calc.clientBilling}, Agreg. R$ ${calc.aggregatePayment}${calc.driverBonusAmount > 0 ? ` (Bonif. R$ ${calc.driverBonusAmount})` : ''}${calc.driverExtraPayment > 0 ? ` (Adic. R$ ${calc.driverExtraPayment})` : ''}${calc.agentCommissionAmount > 0 ? ` (Agenc.${params.agent?.name ? ` ${params.agent.name}` : ''}: -R$ ${calc.agentCommissionAmount})` : ''}, Pedágios R$ ${calc.tollsTotal}`,
  });

  persistWorkspace(store);
  return { tripId, tripNumber };
}

export async function updateTripFinancialsAndRecalcTolls(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  trip: Trip;
  allTolls: Toll[];
  pricingConfig: OfficialPricingConfig;
  updates: {
    tripDate: string;
    driver: Driver;
    vehicleCategory: string;
    vehiclePlate: string;
    client?: Client | null;
    agent?: Agent | null;
    agentCommissionAmount?: number;
    km: number;
    companyExpenses: number;
    driverExtraPayment?: number;
    clientBonusAmount?: number;
    driverBonusAmount?: number;
    bonusCampaignLabel?: string;
    customOverride?: { clientBilling: number; aggregatePayment: number } | null;
    receiptRef?: string;
    notes?: string;
    recalculateFromTable: boolean;
  };
}): Promise<void> {
  if (params.trip.paymentStatus === 'cancelada') {
    throw new Error('Viagens canceladas não podem ser editadas.');
  }
  if (!Number.isFinite(params.updates.km) || params.updates.km <= 0 || params.updates.km > 5000) {
    throw new Error('A quilometragem deve estar entre 1 e 5000 km.');
  }

  const tripTolls = params.allTolls.filter((t) => t.tripId === params.trip.id);
  const sanitizedExpenses = Math.max(0, roundCurrency(Number(params.updates.companyExpenses || 0)));
  const sanitizedExtraPay = Math.max(
    0,
    roundCurrency(Number(params.updates.driverExtraPayment ?? params.trip.driverExtraPayment ?? 0))
  );
  const sanitizedAgentCommission = Math.max(
    0,
    roundCurrency(
      Number(params.updates.agentCommissionAmount ?? params.trip.agentCommissionAmount ?? 0)
    )
  );

  if (
    params.trip.agentCommissionStatus === 'pago' &&
    (sanitizedAgentCommission !== roundCurrency(Number(params.trip.agentCommissionAmount ?? 0)) ||
      (params.updates.agent?.id || '') !== (params.trip.agentId || ''))
  ) {
    throw new Error(
      'A comissão do agenciador desta viagem já foi quitada. Estorne o pagamento do agenciador antes de alterar comissão ou agenciador.'
    );
  }

  const existingBaseClient =
    typeof params.trip.pricingSnapshot?.clientBilling === 'number' &&
    params.trip.pricingSnapshot.clientBilling > 0
      ? params.trip.pricingSnapshot.clientBilling
      : Math.max(0, roundCurrency(params.trip.clientBilling - (params.trip.clientBonusAmount ?? 0)));

  const existingBaseAggregate =
    typeof params.trip.pricingSnapshot?.aggregatePayment === 'number' &&
    params.trip.pricingSnapshot.aggregatePayment > 0
      ? params.trip.pricingSnapshot.aggregatePayment
      : Math.max(
          0,
          roundCurrency(
            params.trip.aggregatePayment -
              (params.trip.driverBonusAmount ?? 0) -
              (params.trip.driverExtraPayment ?? 0)
          )
        );

  const calc = calculateTripFinancials({
    km: params.updates.km,
    vehicleCategory: params.updates.vehicleCategory,
    tripDate: params.updates.tripDate,
    clientId: params.updates.client?.id,
    tolls: tripTolls.map((t) => ({
      amount: t.amount,
      reimbursementStatus: t.reimbursementStatus,
    })),
    companyExpenses: sanitizedExpenses,
    driverExtraPayment: sanitizedExtraPay,
    agentCommissionAmount: sanitizedAgentCommission,
    pricingConfig: params.pricingConfig,
    customOverride: params.updates.customOverride,
  });

  let clientBonusAmount = Math.max(
    0,
    roundCurrency(
      Number(
        params.updates.recalculateFromTable
          ? params.updates.clientBonusAmount ?? calc.clientBonusAmount
          : params.updates.clientBonusAmount ?? params.trip.clientBonusAmount ?? 0
      )
    )
  );
  let driverBonusAmount = Math.max(
    0,
    roundCurrency(
      Number(
        params.updates.recalculateFromTable
          ? params.updates.driverBonusAmount ?? calc.driverBonusAmount
          : params.updates.driverBonusAmount ?? params.trip.driverBonusAmount ?? 0
      )
    )
  );
  let bonusCampaignLabel = params.updates.recalculateFromTable
    ? params.updates.bonusCampaignLabel ?? calc.appliedBonusLabel
    : params.updates.bonusCampaignLabel ?? params.trip.bonusCampaignLabel;

  let clientBilling = roundCurrency(existingBaseClient + clientBonusAmount);
  let aggregatePayment = roundCurrency(existingBaseAggregate + driverBonusAmount + sanitizedExtraPay);
  let clientBracketLabel = params.trip.clientBracketLabel;
  let aggregateBracketLabel = params.trip.aggregateBracketLabel;
  let pricingSnapshot = params.trip.pricingSnapshot;
  let customNegotiated = Boolean(params.trip.customNegotiatedPricing);

  if (params.updates.recalculateFromTable) {
    if (calc.outOfRange) {
      throw new Error(calc.errorMessage || 'Quilometragem ou categoria fora da tabela.');
    }
    clientBilling = roundCurrency(calc.baseClientBilling + clientBonusAmount);
    aggregatePayment = roundCurrency(calc.baseAggregatePayment + driverBonusAmount + sanitizedExtraPay);
    clientBracketLabel = calc.clientBracketLabel;
    aggregateBracketLabel = calc.aggregateBracketLabel;
    pricingSnapshot = calc.pricingSnapshot;
    customNegotiated = calc.customNegotiatedPricing;
  }

  if (clientBonusAmount <= 0 && driverBonusAmount <= 0) {
    clientBonusAmount = 0;
    driverBonusAmount = 0;
    bonusCampaignLabel = undefined;
  } else if (!bonusCampaignLabel?.trim()) {
    bonusCampaignLabel = 'Bonificação Repasse';
  }

  const grossProfit = roundCurrency(clientBilling - aggregatePayment);
  const netResult = roundCurrency(
    grossProfit - calc.tollsPaidByCompany - sanitizedExpenses - sanitizedAgentCommission
  );

  const isDriverSettled = params.trip.paymentStatus === 'pago' || Boolean(params.trip.paymentId);
  const isClientSettled =
    params.trip.clientBillingStatus === 'faturado' ||
    params.trip.clientBillingStatus === 'recebido' ||
    Boolean(params.trip.clientInvoiceId);
  if (isDriverSettled || isClientSettled) {
    const financialOrRouteChanged =
      params.updates.tripDate !== params.trip.tripDate ||
      params.updates.driver.id !== params.trip.driverId ||
      normalizeCategoryKey(params.updates.vehicleCategory) !==
        normalizeCategoryKey(params.trip.vehicleCategory) ||
      params.updates.vehiclePlate.trim().toUpperCase() !==
        params.trip.vehiclePlate.trim().toUpperCase() ||
      (params.updates.client?.id || '') !== (params.trip.clientId || '') ||
      (params.updates.agent?.id || '') !== (params.trip.agentId || '') ||
      Math.abs(params.updates.km - params.trip.km) > 0.0001 ||
      sanitizedExpenses !== roundCurrency(params.trip.companyExpenses) ||
      sanitizedExtraPay !== roundCurrency(params.trip.driverExtraPayment ?? 0) ||
      sanitizedAgentCommission !== roundCurrency(params.trip.agentCommissionAmount ?? 0) ||
      clientBonusAmount !== roundCurrency(params.trip.clientBonusAmount ?? 0) ||
      driverBonusAmount !== roundCurrency(params.trip.driverBonusAmount ?? 0) ||
      clientBilling !== roundCurrency(params.trip.clientBilling) ||
      aggregatePayment !== roundCurrency(params.trip.aggregatePayment) ||
      Boolean(params.updates.customOverride);

    if (financialOrRouteChanged) {
      if (isDriverSettled && isClientSettled) {
        throw new Error(
          'Esta viagem já foi paga ao motorista e faturada ao cliente. Estorne o pagamento e a fatura antes de alterar valores, KM ou motorista (somente Referência e Observações podem ser atualizadas).'
        );
      }
      if (isDriverSettled) {
        throw new Error(
          'Esta viagem já foi paga ao motorista. Estorne o pagamento antes de alterar valores, KM ou motorista (somente Referência e Observações podem ser atualizadas).'
        );
      }
      throw new Error(
        'Esta viagem já está faturada ou recebida pelo cliente. Cancele/estorne a fatura antes de alterar valores, KM ou cliente (somente Referência e Observações podem ser atualizadas).'
      );
    }
  }

  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();

  const tripIdx = store.trips.findIndex((t) => t.id === params.trip.id);
  if (tripIdx >= 0) {
    const existingTrip = store.trips[tripIdx];
    const nextTrip: Trip = {
      ...existingTrip,
      tripDate: params.updates.tripDate,
      driverId: params.updates.driver.id,
      driverName: params.updates.driver.name,
      vehicleCategory: calc.vehicleCategory,
      vehiclePlate: params.updates.vehiclePlate.toUpperCase(),
      km: params.updates.km,
      clientBracketLabel,
      aggregateBracketLabel,
      clientBilling,
      aggregatePayment,
      grossProfit,
      tollsTotal: calc.tollsTotal,
      tollsReimbursedByClient: calc.tollsReimbursedByClient,
      tollsPaidByCompany: calc.tollsPaidByCompany,
      tollsAdvancedByDriver: calc.tollsAdvancedByDriver,
      tollsSeparateSettlement: calc.tollsSeparateSettlement,
      tollsCount: tripTolls.length,
      companyExpenses: sanitizedExpenses,
      netResult,
      pricingSnapshot,
      updatedAt: stamp,
    };
    if (clientBonusAmount > 0) nextTrip.clientBonusAmount = clientBonusAmount;
    else delete nextTrip.clientBonusAmount;

    if (driverBonusAmount > 0) nextTrip.driverBonusAmount = driverBonusAmount;
    else delete nextTrip.driverBonusAmount;

    if (bonusCampaignLabel && (clientBonusAmount > 0 || driverBonusAmount > 0)) {
      nextTrip.bonusCampaignLabel = bonusCampaignLabel.trim();
    } else {
      delete nextTrip.bonusCampaignLabel;
    }

    if (sanitizedExtraPay > 0) {
      nextTrip.driverExtraPayment = sanitizedExtraPay;
    } else {
      delete nextTrip.driverExtraPayment;
    }

    if (params.updates.agent?.id) {
      nextTrip.agentId = params.updates.agent.id;
      nextTrip.agentName = params.updates.agent.name;
    } else {
      delete nextTrip.agentId;
      delete nextTrip.agentName;
    }

    if (sanitizedAgentCommission > 0) {
      nextTrip.agentCommissionAmount = sanitizedAgentCommission;
      nextTrip.agentCommissionStatus = existingTrip.agentCommissionStatus || 'pendente';
    } else {
      delete nextTrip.agentCommissionAmount;
      delete nextTrip.agentCommissionStatus;
      delete nextTrip.agentPaymentId;
    }

    if (params.updates.client?.id) {
      nextTrip.clientId = params.updates.client.id;
      nextTrip.clientName = params.updates.client.name;
    } else {
      delete nextTrip.clientId;
      delete nextTrip.clientName;
    }
    if (customNegotiated) nextTrip.customNegotiatedPricing = true;
    else delete nextTrip.customNegotiatedPricing;

    if (params.updates.receiptRef?.trim()) nextTrip.receiptRef = params.updates.receiptRef.trim();
    else delete nextTrip.receiptRef;

    if (params.updates.notes?.trim()) nextTrip.notes = params.updates.notes.trim();
    else delete nextTrip.notes;

    store.trips[tripIdx] = nextTrip;
  }

  store.tolls = store.tolls.map((toll) => {
    if (toll.tripId !== params.trip.id) return toll;
    const nextToll: Toll = {
      ...toll,
      driverId: params.updates.driver.id,
      driverName: params.updates.driver.name,
      updatedAt: stamp,
    };
    if (params.updates.client?.id) {
      nextToll.clientId = params.updates.client.id;
      nextToll.clientName = params.updates.client.name;
    } else {
      delete nextToll.clientId;
      delete nextToll.clientName;
    }
    return nextToll;
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'trip',
    entityId: params.trip.id,
    action: 'update',
    summary: `Corrigiu viagem ${params.trip.tripNumber} (${params.updates.driver.name}, ${params.updates.km} km${driverBonusAmount > 0 ? `, Bonif. R$ ${driverBonusAmount.toFixed(2)}` : ''}${sanitizedExtraPay > 0 ? `, Adic. R$ ${sanitizedExtraPay.toFixed(2)}` : ''}${sanitizedAgentCommission > 0 ? `, Agenc. -R$ ${sanitizedAgentCommission.toFixed(2)}` : ''}, Lucro Bruto R$ ${grossProfit.toFixed(2)})`,
  });

  persistWorkspace(store);
}

export async function cancelTrip(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  trip: Trip;
  reason?: string;
}): Promise<void> {
  if (params.trip.paymentStatus === 'pago') {
    throw new Error('Esta viagem já foi paga. Estorne o pagamento primeiro antes de cancelá-la.');
  }
  if (params.trip.agentCommissionStatus === 'pago') {
    throw new Error(
      'A comissão do agenciador desta viagem já foi paga. Estorne o pagamento ao agenciador primeiro.'
    );
  }
  if (
    params.trip.clientBillingStatus === 'faturado' ||
    params.trip.clientBillingStatus === 'recebido' ||
    Boolean(params.trip.clientInvoiceId)
  ) {
    throw new Error(
      'Esta viagem está vinculada a uma fatura de cliente. Cancele ou estorne a fatura primeiro em Contas a Receber.'
    );
  }
  if (params.trip.paymentStatus === 'cancelada') return;

  const store = cloneStore(loadWorkspace());
  const idx = store.trips.findIndex((t) => t.id === params.trip.id);
  if (idx >= 0) {
    store.trips[idx] = {
      ...store.trips[idx],
      paymentStatus: 'cancelada',
      updatedAt: nowIso(),
    };
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'trip',
    entityId: params.trip.id,
    action: 'update',
    summary: `Cancelou viagem ${params.trip.tripNumber}${params.reason ? ` (${params.reason})` : ''}`,
  });

  persistWorkspace(store);
}

export async function deleteTripWithTollsAdmin(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  trip: Trip;
  tripTolls: Toll[];
}): Promise<void> {
  if (params.trip.paymentStatus === 'pago') {
    throw new Error('Não é possível excluir uma viagem já liquidada. Estorne o pagamento primeiro.');
  }
  if (params.trip.agentCommissionStatus === 'pago') {
    throw new Error(
      'Não é possível excluir uma viagem com comissão do agenciador já quitada. Estorne o pagamento ao agenciador primeiro.'
    );
  }
  if (
    params.trip.clientBillingStatus === 'faturado' ||
    params.trip.clientBillingStatus === 'recebido' ||
    Boolean(params.trip.clientInvoiceId)
  ) {
    throw new Error(
      'Esta viagem está vinculada a uma fatura de cliente. Cancele ou estorne a fatura primeiro em Contas a Receber.'
    );
  }

  const store = cloneStore(loadWorkspace());
  const tollIds = new Set(params.tripTolls.map((t) => t.id));
  store.tolls = store.tolls.filter((t) => t.tripId !== params.trip.id && !tollIds.has(t.id));
  store.trips = store.trips.filter((t) => t.id !== params.trip.id);

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'trip',
    entityId: params.trip.id,
    action: 'delete',
    summary: `Excluiu viagem ${params.trip.tripNumber} (${params.trip.driverName}, ${params.trip.km} km) e ${params.tripTolls.length} pedágio(s)`,
  });

  persistWorkspace(store);
}

function summarizeTollsForTrip(
  trip: Trip,
  tollsList: Array<{ amount: number; reimbursementStatus: TollReimbursementStatus }>
) {
  let tollsTotal = 0;
  let tollsReimbursedByClient = 0;
  let tollsPaidByCompany = 0;
  let tollsAdvancedByDriver = 0;
  let tollsSeparateSettlement = 0;

  for (const item of tollsList) {
    const amt = roundCurrency(Number(item.amount || 0));
    if (amt <= 0) continue;
    tollsTotal += amt;
    if (item.reimbursementStatus === 'reembolsavel_cliente') tollsReimbursedByClient += amt;
    if (item.reimbursementStatus === 'pago_empresa') tollsPaidByCompany += amt;
    if (item.reimbursementStatus === 'adiantado_motorista') tollsAdvancedByDriver += amt;
    if (item.reimbursementStatus === 'acerto_separado') tollsSeparateSettlement += amt;
  }

  const paidByCompanyRounded = roundCurrency(tollsPaidByCompany);
  const agentCommission = Math.max(0, roundCurrency(Number(trip.agentCommissionAmount ?? 0)));
  const netResult = roundCurrency(
    trip.grossProfit - paidByCompanyRounded - trip.companyExpenses - agentCommission
  );

  return {
    tollsTotal: roundCurrency(tollsTotal),
    tollsReimbursedByClient: roundCurrency(tollsReimbursedByClient),
    tollsPaidByCompany: paidByCompanyRounded,
    tollsAdvancedByDriver: roundCurrency(tollsAdvancedByDriver),
    tollsSeparateSettlement: roundCurrency(tollsSeparateSettlement),
    tollsCount: tollsList.length,
    netResult,
  };
}

function assertTripAllowsTollMutation(trip: Trip): void {
  if (trip.paymentStatus === 'cancelada') {
    throw new Error('Não é possível lançar, editar ou remover pedágio de viagem cancelada.');
  }
  if (trip.paymentStatus === 'pago' || Boolean(trip.paymentId)) {
    throw new Error(
      `A viagem ${trip.tripNumber} já foi paga ao motorista. Estorne o pagamento antes de alterar pedágios.`
    );
  }
  if (
    trip.clientBillingStatus === 'faturado' ||
    trip.clientBillingStatus === 'recebido' ||
    Boolean(trip.clientInvoiceId)
  ) {
    throw new Error(
      `A viagem ${trip.tripNumber} já está faturada ou recebida pelo cliente. Cancele/estorne a fatura antes de alterar pedágios.`
    );
  }
}

export async function addOrUpdateTollAndSyncTrip(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  trip: Trip;
  existingToll?: Toll;
  allTollsForTrip: Toll[];
  tollInput: {
    amount: number;
    highway?: string;
    plaza?: string;
    tollDate: string;
    paidBy: Toll['paidBy'];
    paymentMethod: Toll['paymentMethod'];
    tagOperator: Toll['tagOperator'];
    reimbursementStatus: TollReimbursementStatus;
    receiptRef?: string;
    notes?: string;
  };
}): Promise<string> {
  assertTripAllowsTollMutation(params.trip);
  const sanitizedAmount = roundCurrency(Number(params.tollInput.amount));
  if (!Number.isFinite(sanitizedAmount) || sanitizedAmount <= 0) {
    throw new Error('O valor do pedágio deve ser maior que zero.');
  }

  const tollId = params.existingToll?.id ?? makeId('tol');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const otherTolls = params.allTollsForTrip.filter((t) => t.id !== tollId);
  const nextTollsList = [
    ...otherTolls.map((t) => ({
      amount: t.amount,
      reimbursementStatus: t.reimbursementStatus,
    })),
    {
      amount: sanitizedAmount,
      reimbursementStatus: params.tollInput.reimbursementStatus,
    },
  ];

  const tripTollSummary = summarizeTollsForTrip(params.trip, nextTollsList);
  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();

  const tollRecord = cleanObj({
    id: tollId,
    ownerId: params.existingToll?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    tripId: params.trip.id,
    tripNumber: params.trip.tripNumber,
    driverId: params.trip.driverId,
    driverName: params.trip.driverName,
    clientId: params.trip.clientId || undefined,
    clientName: params.trip.clientName || undefined,
    amount: sanitizedAmount,
    highway: params.tollInput.highway?.trim() || undefined,
    plaza: params.tollInput.plaza?.trim() || undefined,
    tollDate: params.tollInput.tollDate,
    paidBy: params.tollInput.paidBy,
    paymentMethod: params.tollInput.paymentMethod,
    tagOperator: params.tollInput.tagOperator,
    reimbursementStatus: params.tollInput.reimbursementStatus,
    receiptRef: params.tollInput.receiptRef?.trim() || undefined,
    notes: params.tollInput.notes?.trim() || undefined,
    createdAt: params.existingToll?.createdAt ?? stamp,
    updatedAt: stamp,
  }) as unknown as Toll;

  const tollIdx = store.tolls.findIndex((t) => t.id === tollId);
  if (tollIdx >= 0) store.tolls[tollIdx] = tollRecord;
  else store.tolls.push(tollRecord);

  const tripIdx = store.trips.findIndex((t) => t.id === params.trip.id);
  if (tripIdx >= 0) {
    store.trips[tripIdx] = {
      ...store.trips[tripIdx],
      ...tripTollSummary,
      updatedAt: stamp,
    };
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'toll',
    entityId: tollId,
    action: params.existingToll ? 'update' : 'create',
    summary: `${params.existingToll ? 'Atualizou' : 'Lançou'} pedágio R$ ${sanitizedAmount.toFixed(2)} na viagem ${params.trip.tripNumber}`,
  });

  persistWorkspace(store);
  return tollId;
}

export async function batchAddTollsAndSyncTrips(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  trips: Trip[];
  existingTolls: Toll[];
  items: Array<{
    tripId: string;
    amount: number;
    highway?: string;
    plaza?: string;
    tollDate: string;
    paidBy: Toll['paidBy'];
    paymentMethod: Toll['paymentMethod'];
    tagOperator: Toll['tagOperator'];
    reimbursementStatus: TollReimbursementStatus;
    receiptRef?: string;
    notes?: string;
  }>;
}): Promise<{ importedCount: number; updatedTripsCount: number }> {
  const validItems = params.items.filter((it) => {
    const amt = roundCurrency(Number(it.amount));
    return Number.isFinite(amt) && amt > 0;
  });
  if (validItems.length === 0) {
    throw new Error('Nenhum pedágio válido para importar.');
  }

  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const tripMap = new Map(params.trips.map((t) => [t.id, t]));
  const itemsByTrip = new Map<string, typeof validItems>();

  for (const item of validItems) {
    if (!tripMap.has(item.tripId)) continue;
    const list = itemsByTrip.get(item.tripId) ?? [];
    list.push(item);
    itemsByTrip.set(item.tripId, list);
  }

  if (itemsByTrip.size === 0) {
    throw new Error('Nenhuma viagem válida vinculada aos pedágios selecionados.');
  }

  for (const tripId of itemsByTrip.keys()) {
    assertTripAllowsTollMutation(tripMap.get(tripId)!);
  }

  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  let importedCount = 0;

  for (const [tripId, tripItems] of itemsByTrip.entries()) {
    const trip = tripMap.get(tripId)!;
    const existingForTrip = store.tolls.filter((t) => t.tripId === tripId);
    const combinedList: Array<{ amount: number; reimbursementStatus: TollReimbursementStatus }> = [
      ...existingForTrip.map((t) => ({
        amount: t.amount,
        reimbursementStatus: t.reimbursementStatus,
      })),
    ];

    for (const item of tripItems) {
      const sanitizedAmount = roundCurrency(Number(item.amount));
      const tollId = makeId('tol');
      const tollRecord = cleanObj({
        id: tollId,
        ownerId: params.user.uid,
        authorizedUids: uids,
        tripId: trip.id,
        tripNumber: trip.tripNumber,
        driverId: trip.driverId,
        driverName: trip.driverName,
        clientId: trip.clientId || undefined,
        clientName: trip.clientName || undefined,
        amount: sanitizedAmount,
        highway: item.highway?.trim() || undefined,
        plaza: item.plaza?.trim() || undefined,
        tollDate: item.tollDate,
        paidBy: item.paidBy,
        paymentMethod: item.paymentMethod,
        tagOperator: item.tagOperator,
        reimbursementStatus: item.reimbursementStatus,
        receiptRef: item.receiptRef?.trim() || undefined,
        notes: item.notes?.trim() || undefined,
        createdAt: stamp,
        updatedAt: stamp,
      }) as unknown as Toll;
      store.tolls.push(tollRecord);
      combinedList.push({
        amount: sanitizedAmount,
        reimbursementStatus: item.reimbursementStatus,
      });
      importedCount++;
    }

    const summary = summarizeTollsForTrip(trip, combinedList);
    const tripIdx = store.trips.findIndex((t) => t.id === trip.id);
    if (tripIdx >= 0) {
      store.trips[tripIdx] = {
        ...store.trips[tripIdx],
        ...summary,
        updatedAt: stamp,
      };
    }
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'toll',
    entityId: 'bulk_import',
    action: 'create',
    summary: `Importou em lote ${importedCount} pedágio(s) em ${itemsByTrip.size} viagem(ns)`,
  });

  persistWorkspace(store);
  return { importedCount, updatedTripsCount: itemsByTrip.size };
}

export async function deleteTollAndSyncTrip(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  toll: Toll;
  trip: Trip;
  allTollsForTrip: Toll[];
}): Promise<void> {
  assertTripAllowsTollMutation(params.trip);
  const remaining = params.allTollsForTrip.filter((t) => t.id !== params.toll.id);
  const summary = summarizeTollsForTrip(
    params.trip,
    remaining.map((t) => ({ amount: t.amount, reimbursementStatus: t.reimbursementStatus }))
  );

  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  store.tolls = store.tolls.filter((t) => t.id !== params.toll.id);

  const tripIdx = store.trips.findIndex((t) => t.id === params.trip.id);
  if (tripIdx >= 0) {
    store.trips[tripIdx] = {
      ...store.trips[tripIdx],
      ...summary,
      updatedAt: stamp,
    };
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'toll',
    entityId: params.toll.id,
    action: 'delete',
    summary: `Removeu pedágio R$ ${params.toll.amount.toFixed(2)} da viagem ${params.trip.tripNumber}`,
  });

  persistWorkspace(store);
}

// --- Payments Settlement ---
function autoSettleClientReceivablesInStore(
  store: WorkspaceSnapshot,
  params: {
    user: AppSessionUser;
    uids: string[];
    tripsToReceive: Trip[];
    receivedDate: string;
    paymentMethod: ReceivablePaymentMethod;
    fallbackClientName: string;
    receiptRef?: string;
    notesContext: string;
    autoSettledPaymentId?: string;
    stamp: string;
  }
): {
  receivedTripsCount: number;
  createdInvoiceNumbers: string[];
  closedInvoiceNumbers: string[];
} {
  const createdInvoiceNumbers: string[] = [];
  const closedInvoiceNumbers: string[] = [];
  const unbilledTrips = params.tripsToReceive.filter(
    (t) =>
      t.paymentStatus !== 'cancelada' &&
      !t.clientInvoiceId &&
      (!t.clientBillingStatus || t.clientBillingStatus === 'a_faturar')
  );
  const invoicedTrips = params.tripsToReceive.filter(
    (t) =>
      t.paymentStatus !== 'cancelada' &&
      Boolean(t.clientInvoiceId) &&
      t.clientBillingStatus !== 'recebido'
  );

  // 1. Group unbilled trips by client and create received ClientInvoice records
  const groups = new Map<string, { clientId?: string; clientName: string; trips: Trip[] }>();
  for (const trip of unbilledTrips) {
    const resolvedName = trip.clientName?.trim() || params.fallbackClientName;
    const matchedClient =
      (trip.clientId ? store.clients.find((c) => c.id === trip.clientId) : undefined) ??
      store.clients.find((c) => c.name.trim().toLowerCase() === resolvedName.toLowerCase());
    const resolvedId = trip.clientId || matchedClient?.id;
    const key = `${resolvedId || ''}::${resolvedName.toLowerCase()}`;
    const existingGroup = groups.get(key);
    if (existingGroup) {
      existingGroup.trips.push(trip);
    } else {
      groups.set(key, {
        clientId: resolvedId,
        clientName: matchedClient?.name || resolvedName,
        trips: [trip],
      });
    }
  }

  const tripLinkUpdates = new Map<
    string,
    { invoiceId: string; invoiceNumber: string }
  >();
  let seqOffset = 1;
  const dateCompact = params.receivedDate.replace(/-/g, '');

  for (const group of groups.values()) {
    const invoiceId = makeId('inv');
    const seqNum = store.clientInvoices.length + seqOffset;
    seqOffset += 1;
    const invoiceNumber = `AUTO-${dateCompact}-${String(seqNum).padStart(3, '0')}`;
    const freightAmount = roundCurrency(
      group.trips.reduce((sum, t) => sum + t.clientBilling, 0)
    );
    const reimbursableTollsAmount = roundCurrency(
      group.trips.reduce((sum, t) => sum + t.tollsReimbursedByClient, 0)
    );
    const totalBilled = roundCurrency(Math.max(0, freightAmount + reimbursableTollsAmount));

    const invoiceRecord = cleanObj({
      id: invoiceId,
      ownerId: params.user.uid,
      authorizedUids: params.uids,
      invoiceNumber,
      clientId: group.clientId || undefined,
      clientName: group.clientName,
      tripIds: group.trips.map((t) => t.id),
      freightAmount,
      reimbursableTollsAmount,
      adjustmentsAmount: 0,
      totalBilled,
      issueDate: params.receivedDate,
      dueDate: params.receivedDate,
      paidDate: params.receivedDate,
      paymentMethod: params.paymentMethod,
      receiptRef: (params.receiptRef?.trim()
        ? `Auto (${params.receiptRef.trim()})`
        : 'Recebimento automático (pgto motorista)'
      ).slice(0, 300),
      notes: `Baixa automática de ${group.clientName}: ${params.notesContext}`.slice(0, 1000),
      status: 'recebida',
      autoSettledPaymentId: params.autoSettledPaymentId || undefined,
      createdBy: params.user.displayName || 'Financeiro',
      createdAt: params.stamp,
      updatedAt: params.stamp,
    }) as unknown as ClientInvoice;

    store.clientInvoices.push(invoiceRecord);
    createdInvoiceNumbers.push(invoiceNumber);

    for (const t of group.trips) {
      tripLinkUpdates.set(t.id, { invoiceId, invoiceNumber });
    }
  }

  // 2. Update trips to clientBillingStatus: 'recebido'
  const invoicedTripIds = new Set(invoicedTrips.map((t) => t.id));
  const touchedInvoiceIds = new Set<string>();
  for (const t of invoicedTrips) {
    if (t.clientInvoiceId) touchedInvoiceIds.add(t.clientInvoiceId);
  }

  store.trips = store.trips.map((trip) => {
    const newLink = tripLinkUpdates.get(trip.id);
    if (newLink) {
      return {
        ...trip,
        clientBillingStatus: 'recebido',
        clientInvoiceId: newLink.invoiceId,
        clientInvoiceNumber: newLink.invoiceNumber,
        updatedAt: params.stamp,
      };
    }
    if (invoicedTripIds.has(trip.id)) {
      return {
        ...trip,
        clientBillingStatus: 'recebido',
        updatedAt: params.stamp,
      };
    }
    return trip;
  });

  // 3. Close any existing 'aberta' invoices whose linked trips are all now 'recebido'
  if (touchedInvoiceIds.size > 0) {
    const tripStatusById = new Map(store.trips.map((t) => [t.id, t.clientBillingStatus]));
    store.clientInvoices = store.clientInvoices.map((inv) => {
      if (!touchedInvoiceIds.has(inv.id) || inv.status !== 'aberta') return inv;
      const allTripsReceived =
        inv.tripIds.length > 0 &&
        inv.tripIds.every((id) => tripStatusById.get(id) === 'recebido');
      if (!allTripsReceived) return inv;
      closedInvoiceNumbers.push(inv.invoiceNumber);
      return {
        ...inv,
        status: 'recebida',
        paidDate: params.receivedDate,
        paymentMethod: inv.paymentMethod ?? params.paymentMethod,
        receiptRef:
          inv.receiptRef || `Recebimento automático (${params.notesContext})`.slice(0, 300),
        updatedAt: params.stamp,
      };
    });
  }

  return {
    receivedTripsCount: unbilledTrips.length + invoicedTrips.length,
    createdInvoiceNumbers,
    closedInvoiceNumbers,
  };
}

export async function settleDriverPayments(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  driver: Driver;
  selectedTrips: Trip[];
  adjustmentsAmount: number;
  paymentDate: string;
  paymentMethod: SettlementMethod;
  receiptRef?: string;
  notes?: string;
  autoReceiveClient?: boolean;
  clientReceiveMethod?: ReceivablePaymentMethod;
  defaultClientName?: string;
}): Promise<string> {
  const alreadyPaid = params.selectedTrips.find((t) => t.paymentStatus === 'pago' || t.paymentId);
  if (alreadyPaid) {
    throw new Error(`A viagem ${alreadyPaid.tripNumber} já foi paga e não pode ser liquidada novamente.`);
  }
  if (params.selectedTrips.length === 0) {
    throw new Error('Selecione ao menos uma viagem pendente para registrar o pagamento.');
  }

  const paymentId = makeId('pay');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();

  const tripsAmount = roundCurrency(
    params.selectedTrips.reduce((sum, t) => sum + t.aggregatePayment, 0)
  );
  const tollReimbursementAmount = roundCurrency(
    params.selectedTrips.reduce((sum, t) => sum + t.tollsAdvancedByDriver, 0)
  );
  const adjustmentsAmount = roundCurrency(Number(params.adjustmentsAmount || 0));
  const totalPaid = roundCurrency(tripsAmount + tollReimbursementAmount + adjustmentsAmount);
  if (totalPaid < 0) {
    throw new Error(
      'O total líquido do pagamento não pode ser negativo. Reduza o desconto aplicado.'
    );
  }

  const paymentRecord = cleanObj({
    id: paymentId,
    ownerId: params.user.uid,
    authorizedUids: uids,
    driverId: params.driver.id,
    driverName: params.driver.name,
    tripIds: params.selectedTrips.map((t) => t.id),
    tripsAmount,
    tollReimbursementAmount,
    adjustmentsAmount,
    totalPaid,
    paymentDate: params.paymentDate,
    paymentMethod: params.paymentMethod,
    receiptRef: params.receiptRef?.trim() || undefined,
    notes: params.notes?.trim() || undefined,
    status: 'confirmado',
    createdBy: params.user.displayName || 'Financeiro',
    createdAt: stamp,
    updatedAt: stamp,
  }) as unknown as Payment;

  const store = cloneStore(loadWorkspace());
  store.payments.push(paymentRecord);

  const selectedIds = new Set(params.selectedTrips.map((t) => t.id));
  store.trips = store.trips.map((trip) =>
    selectedIds.has(trip.id)
      ? { ...trip, paymentStatus: 'pago', paymentId, updatedAt: stamp }
      : trip
  );

  let autoSummary = '';
  if (params.autoReceiveClient !== false) {
    const fallbackClientName = params.defaultClientName?.trim() || 'DHL';
    const clientReceiveMethod: ReceivablePaymentMethod = params.clientReceiveMethod ?? 'TED';
    const settledTrips = store.trips.filter((t) => selectedIds.has(t.id));
    const autoResult = autoSettleClientReceivablesInStore(store, {
      user: params.user,
      uids,
      tripsToReceive: settledTrips,
      receivedDate: params.paymentDate,
      paymentMethod: clientReceiveMethod,
      fallbackClientName,
      receiptRef: params.receiptRef,
      notesContext: `pgto motorista ${params.driver.name} (${params.paymentDate})`,
      autoSettledPaymentId: paymentId,
      stamp,
    });
    if (autoResult.receivedTripsCount > 0) {
      autoSummary = ` + baixa automática de ${autoResult.receivedTripsCount} viagem(ns) do cliente (${fallbackClientName})`;
    }
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'payment',
    entityId: paymentId,
    action: 'payment_settle',
    summary: `Registrou pagamento R$ ${totalPaid.toFixed(2)} para ${params.driver.name} (${params.selectedTrips.length} viagens via ${params.paymentMethod})${autoSummary}`,
  });

  persistWorkspace(store);
  return paymentId;
}

export async function syncPaidDriverTripsToClientReceived(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  defaultClientName?: string;
  paymentMethod?: ReceivablePaymentMethod;
  receivedDate: string;
}): Promise<{
  syncedTripsCount: number;
  createdInvoicesCount: number;
  closedInvoicesCount: number;
}> {
  const store = cloneStore(loadWorkspace());
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();
  const fallbackClientName = params.defaultClientName?.trim() || 'DHL';
  const method = params.paymentMethod ?? 'TED';

  const pendingClientOnPaidTrips = store.trips.filter(
    (t) =>
      t.paymentStatus === 'pago' &&
      (!t.clientBillingStatus || t.clientBillingStatus !== 'recebido')
  );

  if (pendingClientOnPaidTrips.length === 0) {
    return { syncedTripsCount: 0, createdInvoicesCount: 0, closedInvoicesCount: 0 };
  }

  const result = autoSettleClientReceivablesInStore(store, {
    user: params.user,
    uids,
    tripsToReceive: pendingClientOnPaidTrips,
    receivedDate: params.receivedDate,
    paymentMethod: method,
    fallbackClientName,
    notesContext: 'sincronização de rotas já pagas aos motoristas',
    stamp,
  });

  if (result.receivedTripsCount > 0) {
    appendAuditEntry(store, {
      user: params.user,
      authorizedUids: uids,
      entityType: 'client_invoice',
      entityId: 'auto_sync_paid_trips',
      action: 'payment_settle',
      summary: `Baixou automaticamente ${result.receivedTripsCount} viagem(ns) com motorista já pago como recebidas de ${fallbackClientName}`,
    });
    persistWorkspace(store);
  }

  return {
    syncedTripsCount: result.receivedTripsCount,
    createdInvoicesCount: result.createdInvoiceNumbers.length,
    closedInvoicesCount: result.closedInvoiceNumbers.length,
  };
}

export async function reverseDriverPayment(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  payment: Payment;
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  const wasConfirmed = params.payment.status !== 'estornado';

  store.payments = store.payments.filter((p) => p.id !== params.payment.id);

  const tripIds = new Set(params.payment.tripIds);
  const autoRevertedTripIds = new Set<string>();
  const removedAutoInvoiceIds = new Set<string>();

  store.clientInvoices = store.clientInvoices.filter((inv) => {
    if (inv.autoSettledPaymentId === params.payment.id) {
      removedAutoInvoiceIds.add(inv.id);
      if (inv.status === 'recebida') {
        for (const id of inv.tripIds) autoRevertedTripIds.add(id);
      }
      return false;
    }
    return true;
  });

  store.trips = store.trips.map((trip) => {
    const revertDriverPay =
      (wasConfirmed && tripIds.has(trip.id)) || trip.paymentId === params.payment.id;
    const revertClientAuto =
      autoRevertedTripIds.has(trip.id) ||
      Boolean(trip.clientInvoiceId && removedAutoInvoiceIds.has(trip.clientInvoiceId));

    if (!revertDriverPay && !revertClientAuto) return trip;

    const next: Trip = {
      ...trip,
      ...(revertDriverPay ? { paymentStatus: 'pendente' as const } : {}),
      ...(revertClientAuto ? { clientBillingStatus: 'a_faturar' as const } : {}),
      updatedAt: stamp,
    };
    if (revertDriverPay) {
      delete next.paymentId;
    }
    if (revertClientAuto) {
      delete next.clientInvoiceId;
      delete next.clientInvoiceNumber;
    }
    return next;
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'payment',
    entityId: params.payment.id,
    action: 'delete',
    summary: `Estornou e excluiu pagamento R$ ${params.payment.totalPaid.toFixed(2)} de ${params.payment.driverName} (${params.payment.tripIds.length} viagem(ns) retornaram para Pendente${autoRevertedTripIds.size > 0 ? ' e baixa automática do cliente revertida' : ''})`,
  });

  persistWorkspace(store);
}

// --- Agent Commission Settlement ---
export async function settleAgentCommissions(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  agent: Agent;
  selectedTrips: Trip[];
  adjustmentsAmount: number;
  paymentDate: string;
  paymentMethod: SettlementMethod;
  receiptRef?: string;
  notes?: string;
}): Promise<string> {
  if (params.selectedTrips.length === 0) {
    throw new Error('Selecione ao menos uma rota com comissão pendente.');
  }
  const invalidTrip = params.selectedTrips.find(
    (t) =>
      t.paymentStatus === 'cancelada' ||
      t.agentCommissionStatus === 'pago' ||
      Boolean(t.agentPaymentId) ||
      Number(t.agentCommissionAmount ?? 0) <= 0
  );
  if (invalidTrip) {
    throw new Error(
      `A viagem ${invalidTrip.tripNumber} não possui comissão pendente válida para fechamento.`
    );
  }

  const paymentId = makeId('agpay');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();

  const commissionsAmount = roundCurrency(
    params.selectedTrips.reduce((sum, t) => sum + Number(t.agentCommissionAmount ?? 0), 0)
  );
  const adjustmentsAmount = roundCurrency(Number(params.adjustmentsAmount || 0));
  const totalPaid = roundCurrency(Math.max(0, commissionsAmount + adjustmentsAmount));

  const record = cleanObj({
    id: paymentId,
    ownerId: params.user.uid,
    authorizedUids: uids,
    agentId: params.agent.id,
    agentName: params.agent.name,
    tripIds: params.selectedTrips.map((t) => t.id),
    commissionsAmount,
    adjustmentsAmount,
    totalPaid,
    paymentDate: params.paymentDate,
    paymentMethod: params.paymentMethod,
    receiptRef: params.receiptRef?.trim() || undefined,
    notes: params.notes?.trim() || undefined,
    status: 'confirmado',
    createdBy: params.user.displayName || 'Financeiro',
    createdAt: stamp,
    updatedAt: stamp,
  }) as unknown as AgentCommissionPayment;

  const store = cloneStore(loadWorkspace());
  store.agentPayments.push(record);

  const selectedIds = new Set(params.selectedTrips.map((t) => t.id));
  store.trips = store.trips.map((trip) =>
    selectedIds.has(trip.id)
      ? {
          ...trip,
          agentId: trip.agentId || params.agent.id,
          agentName: trip.agentName || params.agent.name,
          agentCommissionStatus: 'pago',
          agentPaymentId: paymentId,
          updatedAt: stamp,
        }
      : trip
  );

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'agent_payment',
    entityId: paymentId,
    action: 'payment_settle',
    summary: `Pagou comissão R$ ${totalPaid.toFixed(2)} ao agenciador ${params.agent.name} (${params.selectedTrips.length} rota(s) via ${params.paymentMethod})`,
  });

  persistWorkspace(store);
  return paymentId;
}

export async function reverseAgentPayment(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  payment: AgentCommissionPayment;
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  const wasConfirmed = params.payment.status !== 'estornado';

  store.agentPayments = store.agentPayments.filter((p) => p.id !== params.payment.id);

  const tripIds = new Set(params.payment.tripIds);
  store.trips = store.trips.map((trip) => {
    const shouldRevert =
      (wasConfirmed && tripIds.has(trip.id)) || trip.agentPaymentId === params.payment.id;
    if (!shouldRevert) return trip;
    const next: Trip = {
      ...trip,
      agentCommissionStatus: 'pendente',
      updatedAt: stamp,
    };
    delete next.agentPaymentId;
    return next;
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'agent_payment',
    entityId: params.payment.id,
    action: 'delete',
    summary: `Estornou e excluiu comissão R$ ${params.payment.totalPaid.toFixed(2)} de ${params.payment.agentName} (${params.payment.tripIds.length} rota(s) retornaram para Pendente)`,
  });

  persistWorkspace(store);
}

// --- Client Receivables / Invoices ---
export function suggestNextInvoiceNumber(
  invoices: ClientInvoice[],
  settings?: AppSettings | null
): string {
  const year = new Date().getFullYear();
  let maxSeq = Math.max(0, Number(settings?.nextInvoiceSeq ?? 1) - 1);
  for (const inv of invoices) {
    const match = inv.invoiceNumber.match(/(\d+)\s*$/);
    if (match && !inv.invoiceNumber.startsWith('AUTO-')) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n < 1_000_000) {
        maxSeq = Math.max(maxSeq, n);
      }
    }
  }
  return `FAT-${year}-${String(maxSeq + 1).padStart(4, '0')}`;
}

export async function createClientInvoice(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  invoiceNumber: string;
  client?: Client | null;
  clientName: string;
  selectedTrips: Trip[];
  adjustmentsAmount: number;
  issueDate: string;
  dueDate: string;
  notes?: string;
}): Promise<string> {
  if (params.selectedTrips.length === 0) {
    throw new Error('Selecione ao menos uma viagem para emitir a fatura.');
  }
  const alreadyBilled = params.selectedTrips.find(
    (t) =>
      t.paymentStatus === 'cancelada' ||
      (t.clientBillingStatus && t.clientBillingStatus !== 'a_faturar') ||
      t.clientInvoiceId
  );
  if (alreadyBilled) {
    throw new Error(
      `A viagem ${alreadyBilled.tripNumber} já está vinculada a uma fatura ou cancelada.`
    );
  }
  const cleanNumber = params.invoiceNumber.trim();
  if (!cleanNumber) {
    throw new Error('Informe o número da fatura / NF.');
  }

  const store = cloneStore(loadWorkspace());
  const duplicateNumber = store.clientInvoices.find(
    (inv) =>
      inv.status !== 'cancelada' &&
      inv.invoiceNumber.trim().toLowerCase() === cleanNumber.toLowerCase()
  );
  if (duplicateNumber) {
    throw new Error(`Já existe uma fatura ativa com o número "${cleanNumber}".`);
  }

  const invoiceId = makeId('inv');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();

  const freightAmount = roundCurrency(
    params.selectedTrips.reduce((sum, t) => sum + t.clientBilling, 0)
  );
  const reimbursableTollsAmount = roundCurrency(
    params.selectedTrips.reduce((sum, t) => sum + t.tollsReimbursedByClient, 0)
  );
  const adjustmentsAmount = roundCurrency(Number(params.adjustmentsAmount || 0));
  const totalBilled = roundCurrency(
    Math.max(0, freightAmount + reimbursableTollsAmount + adjustmentsAmount)
  );

  const invoiceRecord = cleanObj({
    id: invoiceId,
    ownerId: params.user.uid,
    authorizedUids: uids,
    invoiceNumber: cleanNumber,
    clientId: params.client?.id || undefined,
    clientName: params.clientName.trim() || 'Cliente avulso',
    tripIds: params.selectedTrips.map((t) => t.id),
    freightAmount,
    reimbursableTollsAmount,
    adjustmentsAmount,
    totalBilled,
    issueDate: params.issueDate,
    dueDate: params.dueDate,
    notes: params.notes?.trim() || undefined,
    status: 'aberta',
    createdBy: params.user.displayName || 'Financeiro',
    createdAt: stamp,
    updatedAt: stamp,
  }) as unknown as ClientInvoice;

  store.clientInvoices.push(invoiceRecord);

  // Advance sequential invoice counter in AppSettings
  if (store.settingsList.length > 0) {
    const s = store.settingsList[0];
    const parsedNum = cleanNumber.match(/(\d+)\s*$/);
    const usedSeq = parsedNum ? Number(parsedNum[1]) : 0;
    const currentSeq = Number(s.nextInvoiceSeq ?? 1);
    const nextSeq =
      Number.isFinite(usedSeq) && usedSeq >= currentSeq && usedSeq < 1_000_000
        ? usedSeq + 1
        : currentSeq + 1;
    store.settingsList[0] = {
      ...s,
      nextInvoiceSeq: nextSeq,
      updatedAt: stamp,
    };
  }

  const selectedIds = new Set(params.selectedTrips.map((t) => t.id));
  store.trips = store.trips.map((trip) =>
    selectedIds.has(trip.id)
      ? {
          ...trip,
          clientBillingStatus: 'faturado',
          clientInvoiceId: invoiceId,
          clientInvoiceNumber: cleanNumber,
          updatedAt: stamp,
        }
      : trip
  );

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'client_invoice',
    entityId: invoiceId,
    action: 'create',
    summary: `Emitiu fatura ${cleanNumber} para ${params.clientName.trim()} no valor de R$ ${totalBilled.toFixed(2)} (${params.selectedTrips.length} viagens)`,
  });

  persistWorkspace(store);
  return invoiceId;
}

export async function markClientInvoiceReceived(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  invoice: ClientInvoice;
  paidDate: string;
  paymentMethod: ReceivablePaymentMethod;
  receiptRef?: string;
  notes?: string;
}): Promise<void> {
  if (params.invoice.status !== 'aberta') {
    throw new Error('Somente faturas em aberto podem ser baixadas como recebidas.');
  }

  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  const invIdx = store.clientInvoices.findIndex((inv) => inv.id === params.invoice.id);
  if (invIdx >= 0) {
    const nextInv: ClientInvoice = {
      ...store.clientInvoices[invIdx],
      status: 'recebida',
      paidDate: params.paidDate,
      paymentMethod: params.paymentMethod,
      updatedAt: stamp,
    };
    if (params.receiptRef?.trim()) nextInv.receiptRef = params.receiptRef.trim();
    else delete nextInv.receiptRef;
    if (params.notes?.trim()) nextInv.notes = params.notes.trim();
    else delete nextInv.notes;
    store.clientInvoices[invIdx] = nextInv;
  }

  const tripIds = new Set(params.invoice.tripIds);
  store.trips = store.trips.map((trip) =>
    tripIds.has(trip.id)
      ? { ...trip, clientBillingStatus: 'recebido', updatedAt: stamp }
      : trip
  );

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'client_invoice',
    entityId: params.invoice.id,
    action: 'payment_settle',
    summary: `Recebeu fatura ${params.invoice.invoiceNumber} de ${params.invoice.clientName} (R$ ${params.invoice.totalBilled.toFixed(2)} via ${params.paymentMethod})`,
  });

  persistWorkspace(store);
}

export async function cancelClientInvoice(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  invoice: ClientInvoice;
}): Promise<void> {
  if (params.invoice.status === 'cancelada') {
    throw new Error('Esta fatura já foi cancelada.');
  }

  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  const invIdx = store.clientInvoices.findIndex((inv) => inv.id === params.invoice.id);
  if (invIdx >= 0) {
    store.clientInvoices[invIdx] = {
      ...store.clientInvoices[invIdx],
      status: 'cancelada',
      updatedAt: stamp,
    };
  }

  const tripIds = new Set(params.invoice.tripIds);
  store.trips = store.trips.map((trip) => {
    if (!tripIds.has(trip.id) && trip.clientInvoiceId !== params.invoice.id) return trip;
    const next = { ...trip, clientBillingStatus: 'a_faturar' as const, updatedAt: stamp };
    delete next.clientInvoiceId;
    delete next.clientInvoiceNumber;
    return next;
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'client_invoice',
    entityId: params.invoice.id,
    action: 'update',
    summary: `Cancelou/estornou fatura ${params.invoice.invoiceNumber} (${params.invoice.clientName}) e retornou ${params.invoice.tripIds.length} viagem(ns) para A Faturar`,
  });

  persistWorkspace(store);
}

export async function reverseAndDeleteClientInvoice(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  invoice: ClientInvoice;
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  const tripIds = new Set(params.invoice.tripIds);

  store.clientInvoices = store.clientInvoices.filter((inv) => inv.id !== params.invoice.id);
  store.trips = store.trips.map((trip) => {
    if (!tripIds.has(trip.id) && trip.clientInvoiceId !== params.invoice.id) return trip;
    const next = { ...trip, clientBillingStatus: 'a_faturar' as const, updatedAt: stamp };
    delete next.clientInvoiceId;
    delete next.clientInvoiceNumber;
    return next;
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'client_invoice',
    entityId: params.invoice.id,
    action: 'delete',
    summary: `Estornou e excluiu fatura ${params.invoice.invoiceNumber} (${params.invoice.clientName}) — ${params.invoice.tripIds.length} viagem(ns) retornaram para A Faturar`,
  });

  persistWorkspace(store);
}

// --- Admin: Vehicle Categories, Clients, Drivers, Pricing Tables, Users, Settings ---
export async function saveVehicleCategory(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  code: string;
  label: string;
  description?: string;
}): Promise<string> {
  const cleanCode = params.code.trim().toUpperCase();
  const catId = `cat_${cleanCode.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}_${Date.now().toString(36)}`;
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const stamp = nowIso();

  const store = cloneStore(loadWorkspace());
  const catRecord = cleanObj({
    id: catId,
    ownerId: params.user.uid,
    authorizedUids: uids,
    code: cleanCode,
    label: params.label.trim(),
    description: params.description?.trim() || undefined,
    isOfficial: false,
    active: true,
    createdAt: stamp,
    updatedAt: stamp,
  }) as unknown as VehicleCategory;
  store.categories.push(catRecord);

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'vehicle_category',
    entityId: catId,
    action: 'create',
    summary: `Cadastrou nova categoria de veículo: ${cleanCode}`,
  });

  persistWorkspace(store);
  return catId;
}

export async function updateVehicleCategory(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  category: VehicleCategory;
  updates: {
    label: string;
    description?: string;
    active: boolean;
  };
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const idx = store.categories.findIndex((c) => c.id === params.category.id);
  if (idx >= 0) {
    const nextCat: VehicleCategory = {
      ...store.categories[idx],
      label: params.updates.label.trim(),
      active: params.updates.active,
      updatedAt: nowIso(),
    };
    if (params.updates.description?.trim()) nextCat.description = params.updates.description.trim();
    else delete nextCat.description;
    store.categories[idx] = nextCat;
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'vehicle_category',
    entityId: params.category.id,
    action: 'update',
    summary: `Atualizou categoria ${params.category.code} (${params.updates.active ? 'Ativa' : 'Inativa'})`,
  });

  persistWorkspace(store);
}

export async function deleteVehicleCategoryAdmin(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  category: VehicleCategory;
}): Promise<void> {
  if (params.category.isOfficial) {
    throw new Error('Categorias oficiais não podem ser excluídas.');
  }
  const store = cloneStore(loadWorkspace());
  store.categories = store.categories.filter((c) => c.id !== params.category.id);

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'vehicle_category',
    entityId: params.category.id,
    action: 'delete',
    summary: `Excluiu categoria personalizada ${params.category.code}`,
  });

  persistWorkspace(store);
}

export async function deleteClientAdmin(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  client: Client;
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  store.clients = store.clients.filter((c) => c.id !== params.client.id);

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'client',
    entityId: params.client.id,
    action: 'delete',
    summary: `Excluiu cliente ${params.client.name}`,
  });

  persistWorkspace(store);
}

export async function deleteDriverWithPIIAdmin(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  driver: Driver;
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const hasConfirmedPay = store.payments.some(
    (p) => p.driverId === params.driver.id && p.status !== 'estornado'
  );
  if (hasConfirmedPay) {
    throw new Error(
      'Este motorista possui pagamentos confirmados. Estorne os pagamentos primeiro ou altere a situação para Inativo.'
    );
  }
  const hasLinkedTrips = store.trips.some((t) => t.driverId === params.driver.id);
  if (hasLinkedTrips) {
    throw new Error(
      'Este motorista possui viagens vinculadas no histórico. Altere a situação para Inativo para preservar os lançamentos.'
    );
  }
  store.drivers = store.drivers.filter((d) => d.id !== params.driver.id);
  delete store.driverPii[params.driver.id];

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'driver',
    entityId: params.driver.id,
    action: 'delete',
    summary: `Excluiu cadastro do motorista ${params.driver.name}`,
  });

  persistWorkspace(store);
}

export async function savePricingTable(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  tableDoc?: PricingTableDoc | null;
  aggregateBrackets: PricingTableDoc['aggregateBrackets'];
  clientBrackets: PricingTableDoc['clientBrackets'];
  bonusCampaigns?: BonusCampaign[];
  name?: string;
}): Promise<number> {
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const store = cloneStore(loadWorkspace());
  const existingDoc =
    (params.tableDoc
      ? store.pricingTables.find((p) => p.id === params.tableDoc?.id)
      : null) ??
    resolveActivePricingTable(store.pricingTables) ??
    params.tableDoc ??
    null;

  const targetId = existingDoc?.id || 'official_v1';
  const nextVersion = Math.max(1, Number(existingDoc?.version ?? 1)) + 1;
  const stamp = nowIso();
  const updatedBy = params.user.displayName || 'Administração';
  const tableName =
    params.name || existingDoc?.name || 'Tabela Padrão El Nathan Transportes';
  const nextBonusCampaigns =
    params.bonusCampaigns ??
    (Array.isArray(existingDoc?.bonusCampaigns)
      ? existingDoc.bonusCampaigns
      : DEFAULT_BONUS_CAMPAIGNS);

  const nextDoc: PricingTableDoc = {
    id: targetId,
    ownerId: existingDoc?.ownerId || params.user.uid,
    authorizedUids: uids,
    name: tableName,
    version: nextVersion,
    aggregateBrackets: params.aggregateBrackets,
    clientBrackets: params.clientBrackets,
    bonusCampaigns: nextBonusCampaigns,
    updatedBy,
    createdAt: existingDoc?.createdAt || stamp,
    updatedAt: stamp,
  };

  if (existingDoc && Number(existingDoc.version ?? 0) >= 1 && Number(existingDoc.version) < nextVersion) {
    const archiveId = `archive_v${existingDoc.version}`;
    if (!store.pricingTables.some((p) => p.id === archiveId)) {
      const archiveSnapshot: PricingTableDoc = {
        id: archiveId,
        ownerId: existingDoc.ownerId || params.user.uid,
        authorizedUids: uids,
        name: `${existingDoc.name || 'Tabela Oficial'} (Histórico v${existingDoc.version})`,
        version: existingDoc.version,
        aggregateBrackets: existingDoc.aggregateBrackets,
        clientBrackets: existingDoc.clientBrackets,
        bonusCampaigns: existingDoc.bonusCampaigns ?? DEFAULT_BONUS_CAMPAIGNS,
        updatedBy: existingDoc.updatedBy || 'Sistema',
        createdAt: existingDoc.createdAt || stamp,
        updatedAt: typeof existingDoc.updatedAt === 'string' ? existingDoc.updatedAt : stamp,
      };
      store.pricingTables.push(archiveSnapshot);
    }
    const archives = store.pricingTables
      .filter((p) => p.id !== targetId)
      .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0))
      .slice(0, 8);
    store.pricingTables = store.pricingTables
      .filter((p) => p.id === targetId)
      .concat(archives);
  }

  const idx = store.pricingTables.findIndex((p) => p.id === targetId);
  if (idx >= 0) {
    store.pricingTables[idx] = nextDoc;
  } else {
    store.pricingTables = [nextDoc, ...store.pricingTables];
  }

  saveCustomDefaultPricing({
    version: nextVersion,
    name: tableName,
    aggregateBrackets: params.aggregateBrackets,
    clientBrackets: params.clientBrackets,
    bonusCampaigns: nextBonusCampaigns,
    updatedBy,
    updatedAt: stamp,
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'pricing_table',
    entityId: targetId,
    action: 'update',
    summary: `Atualizou e definiu como padrão a tabela de preços v${nextVersion} (viagens antigas preservam snapshot)`,
  });

  persistWorkspace(store);
  return nextVersion;
}

export async function saveBonusCampaigns(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  tableDoc?: PricingTableDoc | null;
  bonusCampaigns: BonusCampaign[];
}): Promise<number> {
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const store = cloneStore(loadWorkspace());
  const existingDoc =
    (params.tableDoc
      ? store.pricingTables.find((p) => p.id === params.tableDoc?.id)
      : null) ??
    resolveActivePricingTable(store.pricingTables) ??
    params.tableDoc ??
    null;

  const targetId = existingDoc?.id || 'official_v1';
  const nextVersion = Math.max(1, Number(existingDoc?.version ?? 1)) + 1;
  const stamp = nowIso();
  const updatedBy = params.user.displayName || 'Administração';
  const aggregateBrackets =
    existingDoc?.aggregateBrackets ?? OFFICIAL_PRICING_CONFIG.aggregateBrackets;
  const clientBrackets =
    existingDoc?.clientBrackets ?? OFFICIAL_PRICING_CONFIG.clientBrackets;
  const tableName = existingDoc?.name || 'Tabela Padrão El Nathan Transportes';

  const nextDoc: PricingTableDoc = {
    id: targetId,
    ownerId: existingDoc?.ownerId || params.user.uid,
    authorizedUids: uids,
    name: tableName,
    version: nextVersion,
    aggregateBrackets,
    clientBrackets,
    bonusCampaigns: params.bonusCampaigns,
    updatedBy,
    createdAt: existingDoc?.createdAt || stamp,
    updatedAt: stamp,
  };

  const idx = store.pricingTables.findIndex((p) => p.id === targetId);
  if (idx >= 0) {
    store.pricingTables[idx] = nextDoc;
  } else {
    store.pricingTables = [nextDoc, ...store.pricingTables];
  }

  saveCustomDefaultPricing({
    version: nextVersion,
    name: tableName,
    aggregateBrackets,
    clientBrackets,
    bonusCampaigns: params.bonusCampaigns,
    updatedBy,
    updatedAt: stamp,
  });

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'pricing_table',
    entityId: targetId,
    action: 'update',
    summary: `Atualizou campanhas de bonificação por período (${params.bonusCampaigns.filter((c) => c.active).length} ativa(s))`,
  });

  persistWorkspace(store);
  return nextVersion;
}

export async function applyBonusCampaignsToPendingTrips(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  pricingConfig: OfficialPricingConfig;
  startDate: string;
  endDate: string;
  clientId?: string;
}): Promise<{ updatedCount: number; skippedInvoicedCount: number }> {
  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  let updatedCount = 0;
  let skippedInvoicedCount = 0;

  store.trips = store.trips.map((trip) => {
    if (trip.paymentStatus !== 'pendente') return trip;
    if (trip.tripDate < params.startDate || trip.tripDate > params.endDate) return trip;
    if (params.clientId && trip.clientId !== params.clientId) return trip;

    if (
      trip.clientBillingStatus === 'faturado' ||
      trip.clientBillingStatus === 'recebido' ||
      Boolean(trip.clientInvoiceId)
    ) {
      skippedInvoicedCount++;
      return trip;
    }

    const resolvedBonus = resolveTripBonus({
      tripDate: trip.tripDate,
      clientId: trip.clientId,
      pricingConfig: params.pricingConfig,
    });

    const baseClientBilling =
      typeof trip.pricingSnapshot?.clientBilling === 'number' &&
      trip.pricingSnapshot.clientBilling > 0
        ? trip.pricingSnapshot.clientBilling
        : Math.max(0, roundCurrency(trip.clientBilling - (trip.clientBonusAmount ?? 0)));

    const baseAggregatePayment =
      typeof trip.pricingSnapshot?.aggregatePayment === 'number' &&
      trip.pricingSnapshot.aggregatePayment > 0
        ? trip.pricingSnapshot.aggregatePayment
        : Math.max(
            0,
            roundCurrency(
              trip.aggregatePayment -
                (trip.driverBonusAmount ?? 0) -
                (trip.driverExtraPayment ?? 0)
            )
          );

    const extraPay = Math.max(0, roundCurrency(Number(trip.driverExtraPayment ?? 0)));
    const agentCommission = Math.max(0, roundCurrency(Number(trip.agentCommissionAmount ?? 0)));
    const nextClientBilling = roundCurrency(baseClientBilling + resolvedBonus.clientBonusAmount);
    const nextAggregatePayment = roundCurrency(
      baseAggregatePayment + resolvedBonus.driverBonusAmount + extraPay
    );
    const nextGrossProfit = roundCurrency(nextClientBilling - nextAggregatePayment);
    const nextNetResult = roundCurrency(
      nextGrossProfit - trip.tollsPaidByCompany - trip.companyExpenses - agentCommission
    );

    const prevClientBonus = roundCurrency(Number(trip.clientBonusAmount ?? 0));
    const prevDriverBonus = roundCurrency(Number(trip.driverBonusAmount ?? 0));
    if (
      prevClientBonus === resolvedBonus.clientBonusAmount &&
      prevDriverBonus === resolvedBonus.driverBonusAmount &&
      trip.clientBilling === nextClientBilling &&
      trip.aggregatePayment === nextAggregatePayment
    ) {
      return trip;
    }

    updatedCount++;
    const nextTrip: Trip = {
      ...trip,
      clientBilling: nextClientBilling,
      aggregatePayment: nextAggregatePayment,
      grossProfit: nextGrossProfit,
      netResult: nextNetResult,
      updatedAt: stamp,
    };
    if (resolvedBonus.clientBonusAmount > 0) {
      nextTrip.clientBonusAmount = resolvedBonus.clientBonusAmount;
    } else {
      delete nextTrip.clientBonusAmount;
    }
    if (resolvedBonus.driverBonusAmount > 0) {
      nextTrip.driverBonusAmount = resolvedBonus.driverBonusAmount;
    } else {
      delete nextTrip.driverBonusAmount;
    }
    if (
      resolvedBonus.label &&
      (resolvedBonus.clientBonusAmount > 0 || resolvedBonus.driverBonusAmount > 0)
    ) {
      nextTrip.bonusCampaignLabel = resolvedBonus.label;
    } else {
      delete nextTrip.bonusCampaignLabel;
    }
    return nextTrip;
  });

  if (updatedCount > 0) {
    appendAuditEntry(store, {
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'trip',
      entityId: 'bonus_batch',
      action: 'update',
      summary: `Aplicou bonificação por período (${params.startDate} a ${params.endDate}) em ${updatedCount} viagem(ns) pendente(s)`,
    });
    persistWorkspace(store);
  }

  return { updatedCount, skippedInvoicedCount };
}

export async function updateAppSettings(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  settings: AppSettings;
  updates: {
    companyName: string;
    defaultTollRule: TollReimbursementStatus;
    requireConfirmationBeforeSave: boolean;
    autoReceiveClientOnDriverPay?: boolean;
    defaultClientName?: string;
    agentCommissionByCategory?: Record<string, number>;
    defaultAgentId?: string;
  };
}): Promise<void> {
  const store = cloneStore(loadWorkspace());
  const idx = store.settingsList.findIndex((s) => s.id === params.settings.id);
  if (idx >= 0) {
    const cleanDefaultClient = params.updates.defaultClientName?.trim() || 'DHL';
    const nextSettings: AppSettings = {
      ...store.settingsList[idx],
      companyName: params.updates.companyName.trim(),
      defaultTollRule: params.updates.defaultTollRule,
      requireConfirmationBeforeSave: params.updates.requireConfirmationBeforeSave,
      autoReceiveClientOnDriverPay: params.updates.autoReceiveClientOnDriverPay ?? true,
      defaultClientName: cleanDefaultClient,
      agentCommissionByCategory:
        params.updates.agentCommissionByCategory ??
        store.settingsList[idx].agentCommissionByCategory ?? { ...DEFAULT_AGENT_COMMISSION_BY_CATEGORY },
      updatedAt: nowIso(),
    };
    if (params.updates.defaultAgentId?.trim()) {
      nextSettings.defaultAgentId = params.updates.defaultAgentId.trim();
    } else {
      delete nextSettings.defaultAgentId;
    }
    store.settingsList[idx] = nextSettings;
  }

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: params.authorizedUids,
    entityType: 'settings',
    entityId: params.settings.id,
    action: 'update',
    summary: `Atualizou configurações operacionais (pedágio: ${params.updates.defaultTollRule}, baixa automática cliente: ${params.updates.autoReceiveClientOnDriverPay === false ? 'Não' : 'Sim'})`,
  });

  persistWorkspace(store);
}

export async function updateUserAccess(params: {
  actor: AppSessionUser;
  authorizedUids: string[];
  targetUser: UserProfile;
  role: UserRole;
  status: RecordStatus;
}): Promise<void> {
  if (isRootAdminEmail(params.targetUser.email) && params.role !== 'admin') {
    throw new Error('O administrador principal não pode ter o perfil rebaixado.');
  }
  const store = cloneStore(loadWorkspace());
  const idx = store.usersList.findIndex((u) => u.uid === params.targetUser.uid);
  if (idx >= 0) {
    store.usersList[idx] = {
      ...store.usersList[idx],
      role: params.role,
      status: params.status,
      updatedAt: nowIso(),
    };
  }

  appendAuditEntry(store, {
    user: params.actor,
    authorizedUids: params.authorizedUids,
    entityType: 'user',
    entityId: params.targetUser.uid,
    action: 'update',
    summary: `Alterou acesso de ${params.targetUser.displayName || params.targetUser.uid} para ${params.role} (${params.status})`,
  });

  persistWorkspace(store);

  // Sync admin registry document when promoting/demoting a real Google user
  if (
    isFirebaseRootAdminActive() &&
    params.targetUser.uid &&
    params.targetUser.uid !== 'elnathan_admin' &&
    params.targetUser.email
  ) {
    try {
      const adminRef = doc(db, 'admins', params.targetUser.uid);
      const batch = writeBatch(db);
      if (params.role === 'admin' && params.status === 'ativo') {
        batch.set(adminRef, {
          uid: params.targetUser.uid,
          email: params.targetUser.email,
          grantedBy: auth.currentUser?.uid || params.actor.uid,
          createdAt: serverTimestamp(),
        });
      } else {
        batch.delete(adminRef);
      }
      await batch.commit();
    } catch {
      // Non-fatal if admins doc already exists or permission differs
    }
  }
}

export async function syncTeamAuthorizedUids(params: {
  user: AppSessionUser;
  teamUids: string[];
  drivers: Driver[];
  agents?: Agent[];
  clients: Client[];
  categories: VehicleCategory[];
  pricingTables: PricingTableDoc[];
  settingsList: AppSettings[];
  trips: Trip[];
  tolls: Toll[];
  payments: Payment[];
  agentPayments?: AgentCommissionPayment[];
  clientInvoices: ClientInvoice[];
}): Promise<number> {
  const uids = Array.from(new Set([params.user.uid, ...params.teamUids])).slice(0, 25);
  const store = cloneStore(loadWorkspace());
  const stamp = nowIso();
  let updated = 0;

  const stampList = <T extends { authorizedUids: string[]; updatedAt?: unknown }>(items: T[]) =>
    items.map((item) => {
      updated++;
      return { ...item, authorizedUids: uids, updatedAt: stamp };
    });

  store.drivers = stampList(store.drivers);
  store.agents = stampList(store.agents);
  store.clients = stampList(store.clients);
  store.categories = stampList(store.categories);
  store.pricingTables = stampList(store.pricingTables);
  store.settingsList = stampList(store.settingsList);
  store.trips = stampList(store.trips);
  store.tolls = stampList(store.tolls);
  store.payments = stampList(store.payments);
  store.agentPayments = stampList(store.agentPayments);
  store.clientInvoices = stampList(store.clientInvoices);

  appendAuditEntry(store, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'settings',
    entityId: 'team_sync',
    action: 'update',
    summary: `Sincronizou permissões para ${uids.length} usuário(s) em ${updated} registro(s)`,
  });

  persistWorkspace(store);
  return updated;
}

export async function resetWorkspaceForFreshStart(
  user: AppSessionUser,
  options?: { resetPricingToFactory?: boolean }
): Promise<void> {
  const stamp = nowIso();
  const authorizedUids = [user.uid];
  const currentStore = loadWorkspace();
  const currentPricing = resolveActivePricingTable(currentStore.pricingTables);
  const savedDefaultPricing = loadSavedDefaultPricing();

  const preservedPricing = options?.resetPricingToFactory
    ? null
    : currentPricing ??
      (savedDefaultPricing
        ? {
            id: 'official_v1',
            ownerId: user.uid,
            authorizedUids,
            name: savedDefaultPricing.name,
            version: savedDefaultPricing.version,
            aggregateBrackets: savedDefaultPricing.aggregateBrackets,
            clientBrackets: savedDefaultPricing.clientBrackets,
            bonusCampaigns: savedDefaultPricing.bonusCampaigns ?? DEFAULT_BONUS_CAMPAIGNS,
            updatedBy: savedDefaultPricing.updatedBy || 'Administração',
            createdAt: stamp,
            updatedAt: stamp,
          }
        : null);

  if (options?.resetPricingToFactory) {
    try {
      localStorage.removeItem(CUSTOM_DEFAULT_PRICING_KEY);
    } catch {
      // ignore
    }
  }

  const fresh: WorkspaceSnapshot = {
    drivers: [],
    driverPii: {},
    agents: [],
    agentPii: {},
    clients: [],
    categories:
      currentStore.categories.length > 0
        ? currentStore.categories.map((cat) => ({
            ...cat,
            ownerId: user.uid,
            authorizedUids,
            updatedAt: stamp,
          }))
        : INITIAL_VEHICLE_CATEGORIES.map((cat) => ({
            id: `cat_${cat.code.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`,
            ownerId: user.uid,
            authorizedUids,
            code: cat.code,
            label: cat.label,
            description: cat.description,
            isOfficial: cat.isOfficial,
            active: cat.active,
            createdAt: stamp,
            updatedAt: stamp,
          })),
    pricingTables: [
      preservedPricing
        ? {
            ...preservedPricing,
            id: preservedPricing.id || 'official_v1',
            ownerId: user.uid,
            authorizedUids,
            bonusCampaigns: Array.isArray(preservedPricing.bonusCampaigns)
              ? preservedPricing.bonusCampaigns
              : DEFAULT_BONUS_CAMPAIGNS,
            updatedAt: stamp,
          }
        : {
            id: 'official_v1',
            ownerId: user.uid,
            authorizedUids,
            name: 'Tabelas Oficiais El Nathan Transportes',
            version: OFFICIAL_PRICING_CONFIG.version,
            aggregateBrackets: OFFICIAL_PRICING_CONFIG.aggregateBrackets,
            clientBrackets: OFFICIAL_PRICING_CONFIG.clientBrackets,
            bonusCampaigns: DEFAULT_BONUS_CAMPAIGNS,
            updatedBy: 'Sistema',
            createdAt: stamp,
            updatedAt: stamp,
          },
    ],
    trips: [],
    tolls: [],
    payments: [],
    agentPayments: [],
    clientInvoices: [],
    auditLogs: [],
    settingsList: [
      {
        id: 'main',
        ownerId: user.uid,
        authorizedUids,
        companyName: 'El Nathan Transportes',
        defaultTollRule: 'reembolsavel_cliente',
        requireConfirmationBeforeSave: true,
        autoReceiveClientOnDriverPay: true,
        defaultClientName: 'DHL',
        agentCommissionByCategory: { ...DEFAULT_AGENT_COMMISSION_BY_CATEGORY },
        nextTripSeq: 1,
        nextInvoiceSeq: 1,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
    usersList: [
      {
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || 'El Nathan Transportes',
        role: 'admin',
        status: 'ativo',
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
  };

  persistWorkspace(fresh);
}

export function buildFullWorkspaceBackupPayload(): Record<string, unknown> {
  const store = loadWorkspace();
  return {
    schemaVersion: 2,
    exportedAt: nowIso(),
    app: 'EL NATHAN INTELIGENTE',
    drivers: store.drivers,
    driverPii: store.driverPii,
    agents: store.agents,
    agentPii: store.agentPii,
    clients: store.clients,
    vehicleCategories: store.categories,
    pricingTables: store.pricingTables,
    pricingTable: resolveActivePricingTable(store.pricingTables),
    trips: store.trips,
    tolls: store.tolls,
    payments: store.payments,
    agentPayments: store.agentPayments,
    clientInvoices: store.clientInvoices,
    settingsList: store.settingsList,
    settings: store.settingsList[0] ?? null,
  };
}

export async function restoreWorkspaceFromBackup(params: {
  user: AppSessionUser;
  authorizedUids: string[];
  rawJson: string;
}): Promise<{
  driversCount: number;
  tripsCount: number;
  paymentsCount: number;
  invoicesCount: number;
}> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(params.rawJson) as Record<string, unknown>;
  } catch {
    throw new Error('O arquivo selecionado não é um JSON válido.');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray(parsed.drivers) ||
    !Array.isArray(parsed.trips)
  ) {
    throw new Error(
      'Arquivo de backup incompatível. Selecione um backup JSON gerado pelo EL NATHAN INTELIGENTE.'
    );
  }

  const stamp = nowIso();
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const current = loadWorkspace();

  const restoreAuth = <T extends Record<string, unknown>>(list: unknown): T[] => {
    if (!Array.isArray(list)) return [];
    return list
      .filter((item): item is T => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        ...item,
        ownerId:
          typeof item.ownerId === 'string' && item.ownerId ? item.ownerId : params.user.uid,
        authorizedUids: uids,
      }));
  };

  const pricingTablesArr: PricingTableDoc[] = Array.isArray(parsed.pricingTables)
    ? restoreAuth<PricingTableDoc & Record<string, unknown>>(parsed.pricingTables)
    : parsed.pricingTable && typeof parsed.pricingTable === 'object'
    ? restoreAuth<PricingTableDoc & Record<string, unknown>>([parsed.pricingTable])
    : current.pricingTables;

  const activePricing = resolveActivePricingTable(pricingTablesArr);
  if (activePricing) {
    saveCustomDefaultPricing({
      version: activePricing.version,
      name: activePricing.name,
      aggregateBrackets: activePricing.aggregateBrackets,
      clientBrackets: activePricing.clientBrackets,
      bonusCampaigns: activePricing.bonusCampaigns,
      updatedBy: activePricing.updatedBy || 'Backup Restaurado',
      updatedAt: stamp,
    });
  }

  const rawSettingsList = Array.isArray(parsed.settingsList)
    ? restoreAuth<AppSettings & Record<string, unknown>>(parsed.settingsList)
    : parsed.settings && typeof parsed.settings === 'object'
    ? restoreAuth<AppSettings & Record<string, unknown>>([parsed.settings])
    : current.settingsList;

  const nextStore: WorkspaceSnapshot = {
    drivers: restoreAuth<Driver & Record<string, unknown>>(parsed.drivers),
    driverPii:
      parsed.driverPii && typeof parsed.driverPii === 'object' && !Array.isArray(parsed.driverPii)
        ? (parsed.driverPii as Record<string, DriverPrivatePII>)
        : current.driverPii,
    agents: restoreAuth<Agent & Record<string, unknown>>(parsed.agents),
    agentPii:
      parsed.agentPii && typeof parsed.agentPii === 'object' && !Array.isArray(parsed.agentPii)
        ? (parsed.agentPii as Record<string, AgentPrivatePII>)
        : current.agentPii,
    clients: restoreAuth<Client & Record<string, unknown>>(parsed.clients),
    categories: Array.isArray(parsed.vehicleCategories)
      ? restoreAuth<VehicleCategory & Record<string, unknown>>(parsed.vehicleCategories)
      : current.categories,
    pricingTables: pricingTablesArr.length > 0 ? pricingTablesArr : current.pricingTables,
    trips: restoreAuth<Trip & Record<string, unknown>>(parsed.trips),
    tolls: restoreAuth<Toll & Record<string, unknown>>(parsed.tolls),
    payments: restoreAuth<Payment & Record<string, unknown>>(parsed.payments),
    agentPayments: restoreAuth<AgentCommissionPayment & Record<string, unknown>>(
      parsed.agentPayments
    ),
    clientInvoices: restoreAuth<ClientInvoice & Record<string, unknown>>(parsed.clientInvoices),
    auditLogs: current.auditLogs,
    settingsList: rawSettingsList.length > 0 ? rawSettingsList : current.settingsList,
    usersList: current.usersList,
  };

  appendAuditEntry(nextStore, {
    user: params.user,
    authorizedUids: uids,
    entityType: 'settings',
    entityId: 'backup_restore',
    action: 'update',
    summary: `Restaurou backup JSON (${nextStore.drivers.length} motoristas, ${nextStore.trips.length} viagens, ${nextStore.payments.length} pagamentos)`,
  });

  recordBackupTimestamp(stamp);
  persistWorkspace(nextStore);

  return {
    driversCount: nextStore.drivers.length,
    tripsCount: nextStore.trips.length,
    paymentsCount: nextStore.payments.length,
    invoicesCount: nextStore.clientInvoices.length,
  };
}


