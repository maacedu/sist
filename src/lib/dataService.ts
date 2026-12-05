import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType, ROOT_ADMIN_EMAIL } from './firebase';
import {
  INITIAL_VEHICLE_CATEGORIES,
  OFFICIAL_PRICING_CONFIG,
  calculateTripFinancials,
  type OfficialPricingConfig,
  type TollReimbursementStatus,
} from './pricing';
import type {
  AppSettings,
  AuditLog,
  Client,
  ClientInvoice,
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

export async function logAudit(params: {
  user: User;
  authorizedUids: string[];
  entityType: AuditLog['entityType'];
  entityId: string;
  action: AuditLog['action'];
  summary: string;
}) {
  const logId = makeId('log');
  const path = `auditLogs/${logId}`;
  try {
    const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
    await setDoc(doc(db, 'auditLogs', logId), {
      ownerId: params.user.uid,
      authorizedUids: uids,
      entityType: params.entityType,
      entityId: params.entityId,
      action: params.action,
      summary: params.summary.slice(0, 400),
      actorEmail: params.user.email || 'usuario@sistema',
      actorUid: params.user.uid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function bootstrapWorkspaceForUser(user: User): Promise<{
  profile: UserProfile;
  authorizedUids: string[];
}> {
  const userRef = doc(db, 'users', user.uid);
  let profile: UserProfile | null = null;

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      profile = snap.data() as UserProfile;
    } else {
      const initialRole: UserRole = isRootAdminEmail(user.email) ? 'admin' : 'visualizador';
      const newProfile: Record<string, unknown> = {
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || user.email?.split('@')[0] || 'Usuário',
        role: initialRole,
        status: 'ativo',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(userRef, newProfile);
      profile = {
        uid: user.uid,
        email: String(newProfile.email),
        displayName: String(newProfile.displayName),
        role: initialRole,
        status: 'ativo',
      };
    }

    if (isRootAdminEmail(user.email)) {
      const adminRef = doc(db, 'admins', user.uid);
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        await setDoc(adminRef, {
          uid: user.uid,
          email: user.email || ROOT_ADMIN_EMAIL,
          grantedBy: user.uid,
          createdAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
  }

  const authorizedUids = [user.uid];

  // Ensure initial official vehicle categories, pricing table & app settings exist
  try {
    const catQuery = isRootAdminEmail(user.email)
      ? collection(db, 'vehicleCategories')
      : query(collection(db, 'vehicleCategories'), where('authorizedUids', 'array-contains', user.uid));
    const catSnap = await getDocs(catQuery);

    if (catSnap.empty && (profile?.role === 'admin' || isRootAdminEmail(user.email))) {
      const batch = writeBatch(db);
      for (const cat of INITIAL_VEHICLE_CATEGORIES) {
        const catId = `cat_${cat.code.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`;
        batch.set(doc(db, 'vehicleCategories', catId), {
          ownerId: user.uid,
          authorizedUids,
          code: cat.code,
          label: cat.label,
          description: cat.description,
          isOfficial: cat.isOfficial,
          active: cat.active,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'vehicleCategories');
  }

  try {
    const ptQuery = isRootAdminEmail(user.email)
      ? collection(db, 'pricingTables')
      : query(collection(db, 'pricingTables'), where('authorizedUids', 'array-contains', user.uid));
    const ptSnap = await getDocs(ptQuery);
    if (ptSnap.empty && (profile?.role === 'admin' || isRootAdminEmail(user.email))) {
      await setDoc(doc(db, 'pricingTables', 'official_v1'), {
        ownerId: user.uid,
        authorizedUids,
        name: 'Tabelas Oficiais El Nathan Transportes',
        version: OFFICIAL_PRICING_CONFIG.version,
        aggregateBrackets: OFFICIAL_PRICING_CONFIG.aggregateBrackets,
        clientBrackets: OFFICIAL_PRICING_CONFIG.clientBrackets,
        updatedBy: user.email || 'Sistema',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'pricingTables');
  }

  try {
    const setQuery = isRootAdminEmail(user.email)
      ? collection(db, 'appSettings')
      : query(collection(db, 'appSettings'), where('authorizedUids', 'array-contains', user.uid));
    const setSnap = await getDocs(setQuery);
    if (setSnap.empty && (profile?.role === 'admin' || isRootAdminEmail(user.email))) {
      await setDoc(doc(db, 'appSettings', 'main'), {
        ownerId: user.uid,
        authorizedUids,
        companyName: 'El Nathan Transportes',
        defaultTollRule: 'reembolsavel_cliente',
        requireConfirmationBeforeSave: true,
        nextTripSeq: 1,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'appSettings');
  }

  return { profile: profile!, authorizedUids };
}

// --- Drivers & Protected PII ---
export async function saveDriverWithPII(params: {
  user: User;
  authorizedUids: string[];
  existingDriver?: Driver;
  name: string;
  cpf: string;
  phone: string;
  pixKey?: string;
  vehicles: DriverVehicle[];
  status: RecordStatus;
  notes?: string;
}): Promise<string> {
  const driverId = params.existingDriver?.id ?? makeId('drv');
  const primaryVehicle = params.vehicles[0];
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const driverData = cleanObj({
    ownerId: params.existingDriver?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    name: params.name.trim(),
    phonePreview: maskPhonePreview(params.phone),
    cpfMasked: maskCpf(params.cpf),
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
    updatedAt: serverTimestamp(),
  });

  const piiData = cleanObj({
    ownerId: params.existingDriver?.ownerId ?? params.user.uid,
    cpf: params.cpf.trim() || 'Não informado',
    phone: params.phone.trim() || 'Não informado',
    pixKey: params.pixKey?.trim() || undefined,
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    const driverRef = doc(db, 'drivers', driverId);
    const piiRef = doc(db, 'drivers', driverId, 'private', 'pii');

    if (params.existingDriver) {
      batch.update(driverRef, {
        ...driverData,
        notes: params.notes?.trim() ? params.notes.trim() : deleteField(),
      });
      const piiSnap = await getDoc(piiRef);
      if (piiSnap.exists()) {
        batch.update(piiRef, {
          cpf: piiData.cpf,
          phone: piiData.phone,
          pixKey: params.pixKey?.trim() ? params.pixKey.trim() : deleteField(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(piiRef, { ...piiData, createdAt: serverTimestamp() });
      }
    } else {
      batch.set(driverRef, { ...driverData, createdAt: serverTimestamp() });
      batch.set(piiRef, { ...piiData, createdAt: serverTimestamp() });
    }

    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'driver',
      entityId: driverId,
      action: params.existingDriver ? 'update' : 'create',
      summary: `${params.existingDriver ? 'Atualizou' : 'Cadastrou'} motorista ${params.name.trim()} (${primaryVehicle.category} - ${primaryVehicle.plate.toUpperCase()})`,
    });

    return driverId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `drivers/${driverId}`);
  }
}

export async function revealDriverPII(
  user: User,
  authorizedUids: string[],
  driver: Driver
): Promise<DriverPrivatePII | null> {
  const path = `drivers/${driver.id}/private/pii`;
  try {
    const snap = await getDoc(doc(db, 'drivers', driver.id, 'private', 'pii'));
    await logAudit({
      user,
      authorizedUids,
      entityType: 'driver_pii',
      entityId: driver.id,
      action: 'reveal_pii',
      summary: `Visualizou CPF/dados protegidos do motorista ${driver.name}`,
    });
    return snap.exists() ? (snap.data() as DriverPrivatePII) : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

// --- Clients ---
export async function saveClient(params: {
  user: User;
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
  const clientId = params.existingClient?.id ?? makeId('cli');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  const payload = cleanObj({
    ownerId: params.existingClient?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    name: params.name.trim(),
    document: params.document?.trim() || undefined,
    contactName: params.contactName?.trim() || undefined,
    phone: params.phone?.trim() || undefined,
    defaultTollRule: params.defaultTollRule,
    status: params.status,
    notes: params.notes?.trim() || undefined,
    updatedAt: serverTimestamp(),
  });

  try {
    if (params.existingClient) {
      await updateDoc(doc(db, 'clients', clientId), {
        ...payload,
        document: params.document?.trim() ? params.document.trim() : deleteField(),
        contactName: params.contactName?.trim() ? params.contactName.trim() : deleteField(),
        phone: params.phone?.trim() ? params.phone.trim() : deleteField(),
        notes: params.notes?.trim() ? params.notes.trim() : deleteField(),
      });
    } else {
      await setDoc(doc(db, 'clients', clientId), { ...payload, createdAt: serverTimestamp() });
    }
    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'client',
      entityId: clientId,
      action: params.existingClient ? 'update' : 'create',
      summary: `${params.existingClient ? 'Atualizou' : 'Cadastrou'} cliente ${params.name.trim()}`,
    });
    return clientId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `clients/${clientId}`);
  }
}

// --- Trips & Tolls Creation / Update ---
export async function createTripWithTolls(params: {
  user: User;
  authorizedUids: string[];
  settings: AppSettings | null;
  pricingConfig: OfficialPricingConfig;
  driver: Driver;
  vehicleCategory: string;
  vehiclePlate: string;
  client?: Client | null;
  km: number;
  tripDate: string;
  tolls: ParsedTollDraft[];
  companyExpenses: number;
  customOverride?: { clientBilling: number; aggregatePayment: number } | null;
  receiptRef?: string;
  notes?: string;
  source: TripSource;
}): Promise<{ tripId: string; tripNumber: string }> {
  const tripId = makeId('trp');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const calc = calculateTripFinancials({
    km: params.km,
    vehicleCategory: params.vehicleCategory,
    tolls: params.tolls.map((t) => ({
      amount: t.amount,
      reimbursementStatus: t.reimbursementStatus,
    })),
    companyExpenses: params.companyExpenses,
    pricingConfig: params.pricingConfig,
    customOverride: params.customOverride,
  });

  if (calc.outOfRange) {
    throw new Error(calc.errorMessage || 'Quilometragem ou categoria fora da tabela.');
  }

  try {
    const tripNumber = await runTransaction(db, async (tx) => {
      const settingsRef = params.settings ? doc(db, 'appSettings', params.settings.id) : null;
      const settingsSnap = settingsRef ? await tx.get(settingsRef) : null;

      const seq = settingsSnap?.exists()
        ? Number(settingsSnap.data().nextTripSeq || 1)
        : params.settings?.nextTripSeq ?? Math.floor(Date.now() % 100000);
      const nextNumber = `ELN-${String(seq).padStart(4, '0')}`;

      const tripDoc = cleanObj({
        ownerId: params.user.uid,
        authorizedUids: uids,
        tripNumber: nextNumber,
        tripDate: params.tripDate,
        driverId: params.driver.id,
        driverName: params.driver.name,
        vehicleCategory: calc.vehicleCategory,
        vehiclePlate: params.vehiclePlate.toUpperCase(),
        clientId: params.client?.id || undefined,
        clientName: params.client?.name || undefined,
        km: calc.km,
        clientBracketLabel: calc.clientBracketLabel,
        aggregateBracketLabel: calc.aggregateBracketLabel,
        clientBilling: calc.clientBilling,
        aggregatePayment: calc.aggregatePayment,
        grossProfit: calc.grossProfit,
        tollsTotal: calc.tollsTotal,
        tollsReimbursedByClient: calc.tollsReimbursedByClient,
        tollsPaidByCompany: calc.tollsPaidByCompany,
        tollsAdvancedByDriver: calc.tollsAdvancedByDriver,
        tollsSeparateSettlement: calc.tollsSeparateSettlement,
        tollsCount: params.tolls.length,
        companyExpenses: calc.companyExpenses,
        netResult: calc.netResult,
        paymentStatus: 'pendente',
        clientBillingStatus: 'a_faturar',
        customNegotiatedPricing: calc.customNegotiatedPricing ? true : undefined,
        receiptRef: params.receiptRef?.trim() || undefined,
        notes: params.notes?.trim() || undefined,
        pricingSnapshot: calc.pricingSnapshot,
        source: params.source,
        createdBy: params.user.email || 'Operador',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'trips', tripId), tripDoc);

      for (const t of params.tolls) {
        const tollId = makeId('tol');
        const tollDoc = cleanObj({
          ownerId: params.user.uid,
          authorizedUids: uids,
          tripId,
          tripNumber: nextNumber,
          driverId: params.driver.id,
          driverName: params.driver.name,
          clientId: params.client?.id || undefined,
          clientName: params.client?.name || undefined,
          amount: Number(t.amount),
          highway: t.highway?.trim() || undefined,
          plaza: t.plaza?.trim() || undefined,
          tollDate: params.tripDate,
          paidBy: t.paidBy,
          paymentMethod: t.paymentMethod,
          tagOperator: t.tagOperator,
          reimbursementStatus: t.reimbursementStatus,
          receiptRef: t.receiptRef?.trim() || undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(db, 'tolls', tollId), tollDoc);
      }

      if (settingsRef && settingsSnap?.exists()) {
        tx.update(settingsRef, {
          nextTripSeq: seq + 1,
          updatedAt: serverTimestamp(),
        });
      }

      return nextNumber;
    });

    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'trip',
      entityId: tripId,
      action: 'create',
      summary: `Lançou viagem ${tripNumber}: ${params.driver.name}, ${calc.vehicleCategory}, ${calc.km} km, Fat. R$ ${calc.clientBilling}, Agreg. R$ ${calc.aggregatePayment}, Pedágios R$ ${calc.tollsTotal}`,
    });

    return { tripId, tripNumber };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `trips/${tripId}`);
  }
}

export async function updateTripFinancialsAndRecalcTolls(params: {
  user: User;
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
    km: number;
    companyExpenses: number;
    customOverride?: { clientBilling: number; aggregatePayment: number } | null;
    receiptRef?: string;
    notes?: string;
    recalculateFromTable: boolean;
  };
}): Promise<void> {
  const tripTolls = params.allTolls.filter((t) => t.tripId === params.trip.id);

  let clientBilling = params.trip.clientBilling;
  let aggregatePayment = params.trip.aggregatePayment;
  let clientBracketLabel = params.trip.clientBracketLabel;
  let aggregateBracketLabel = params.trip.aggregateBracketLabel;
  let pricingSnapshot = params.trip.pricingSnapshot;
  let customNegotiated = Boolean(params.trip.customNegotiatedPricing);

  const calc = calculateTripFinancials({
    km: params.updates.km,
    vehicleCategory: params.updates.vehicleCategory,
    tolls: tripTolls.map((t) => ({
      amount: t.amount,
      reimbursementStatus: t.reimbursementStatus,
    })),
    companyExpenses: params.updates.companyExpenses,
    pricingConfig: params.pricingConfig,
    customOverride: params.updates.customOverride,
  });

  if (params.updates.recalculateFromTable) {
    if (calc.outOfRange) {
      throw new Error(calc.errorMessage || 'Quilometragem ou categoria fora da tabela.');
    }
    clientBilling = calc.clientBilling;
    aggregatePayment = calc.aggregatePayment;
    clientBracketLabel = calc.clientBracketLabel;
    aggregateBracketLabel = calc.aggregateBracketLabel;
    pricingSnapshot = calc.pricingSnapshot;
    customNegotiated = calc.customNegotiatedPricing;
  }

  const grossProfit = Number((clientBilling - aggregatePayment).toFixed(2));
  const netResult = Number((grossProfit - calc.tollsPaidByCompany - params.updates.companyExpenses).toFixed(2));

  const updatePayload: Record<string, unknown> = {
    tripDate: params.updates.tripDate,
    driverId: params.updates.driver.id,
    driverName: params.updates.driver.name,
    vehicleCategory: params.updates.vehicleCategory,
    vehiclePlate: params.updates.vehiclePlate.toUpperCase(),
    clientId: params.updates.client?.id ? params.updates.client.id : deleteField(),
    clientName: params.updates.client?.name ? params.updates.client.name : deleteField(),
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
    companyExpenses: params.updates.companyExpenses,
    netResult,
    customNegotiatedPricing: customNegotiated ? true : deleteField(),
    receiptRef: params.updates.receiptRef?.trim() ? params.updates.receiptRef.trim() : deleteField(),
    notes: params.updates.notes?.trim() ? params.updates.notes.trim() : deleteField(),
    pricingSnapshot,
    updatedAt: serverTimestamp(),
  };

  try {
    await updateDoc(doc(db, 'trips', params.trip.id), updatePayload);
    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'trip',
      entityId: params.trip.id,
      action: 'update',
      summary: `Corrigiu viagem ${params.trip.tripNumber} (${params.updates.driver.name}, ${params.updates.km} km, Lucro Bruto R$ ${grossProfit})`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `trips/${params.trip.id}`);
  }
}

export async function cancelTrip(params: {
  user: User;
  authorizedUids: string[];
  trip: Trip;
  reason?: string;
}): Promise<void> {
  if (params.trip.paymentStatus === 'pago') {
    throw new Error('Esta viagem já foi paga. Estorne o pagamento primeiro antes de cancelá-la.');
  }
  if (params.trip.paymentStatus === 'cancelada') return;

  try {
    await updateDoc(doc(db, 'trips', params.trip.id), {
      paymentStatus: 'cancelada',
      updatedAt: serverTimestamp(),
    });
    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'trip',
      entityId: params.trip.id,
      action: 'update',
      summary: `Cancelou viagem ${params.trip.tripNumber}${params.reason ? ` (${params.reason})` : ''}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `trips/${params.trip.id}`);
  }
}

export async function deleteTripWithTollsAdmin(params: {
  user: User;
  authorizedUids: string[];
  trip: Trip;
  tripTolls: Toll[];
}): Promise<void> {
  if (params.trip.paymentStatus === 'pago') {
    throw new Error('Não é possível excluir uma viagem já liquidada. Estorne o pagamento primeiro.');
  }
  try {
    const batch = writeBatch(db);
    for (const toll of params.tripTolls) {
      batch.delete(doc(db, 'tolls', toll.id));
    }
    batch.delete(doc(db, 'trips', params.trip.id));
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'trip',
      entityId: params.trip.id,
      action: 'delete',
      summary: `Excluiu viagem ${params.trip.tripNumber} (${params.trip.driverName}, ${params.trip.km} km) e ${params.tripTolls.length} pedágio(s)`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `trips/${params.trip.id}`);
  }
}

export async function addOrUpdateTollAndSyncTrip(params: {
  user: User;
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
  const tollId = params.existingToll?.id ?? makeId('tol');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const otherTolls = params.allTollsForTrip.filter((t) => t.id !== tollId);
  const nextTollsList = [
    ...otherTolls.map((t) => ({
      amount: t.amount,
      reimbursementStatus: t.reimbursementStatus,
    })),
    {
      amount: Number(params.tollInput.amount),
      reimbursementStatus: params.tollInput.reimbursementStatus,
    },
  ];

  let tollsTotal = 0;
  let tollsReimbursedByClient = 0;
  let tollsPaidByCompany = 0;
  let tollsAdvancedByDriver = 0;
  let tollsSeparateSettlement = 0;

  for (const item of nextTollsList) {
    tollsTotal += item.amount;
    if (item.reimbursementStatus === 'reembolsavel_cliente') tollsReimbursedByClient += item.amount;
    if (item.reimbursementStatus === 'pago_empresa') tollsPaidByCompany += item.amount;
    if (item.reimbursementStatus === 'adiantado_motorista') tollsAdvancedByDriver += item.amount;
    if (item.reimbursementStatus === 'acerto_separado') tollsSeparateSettlement += item.amount;
  }

  const netResult = Number(
    (params.trip.grossProfit - tollsPaidByCompany - params.trip.companyExpenses).toFixed(2)
  );

  const tollPayload = cleanObj({
    ownerId: params.existingToll?.ownerId ?? params.user.uid,
    authorizedUids: uids,
    tripId: params.trip.id,
    tripNumber: params.trip.tripNumber,
    driverId: params.trip.driverId,
    driverName: params.trip.driverName,
    clientId: params.trip.clientId || undefined,
    clientName: params.trip.clientName || undefined,
    amount: Number(params.tollInput.amount),
    highway: params.tollInput.highway?.trim() || undefined,
    plaza: params.tollInput.plaza?.trim() || undefined,
    tollDate: params.tollInput.tollDate,
    paidBy: params.tollInput.paidBy,
    paymentMethod: params.tollInput.paymentMethod,
    tagOperator: params.tollInput.tagOperator,
    reimbursementStatus: params.tollInput.reimbursementStatus,
    receiptRef: params.tollInput.receiptRef?.trim() || undefined,
    notes: params.tollInput.notes?.trim() || undefined,
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    const tollRef = doc(db, 'tolls', tollId);
    if (params.existingToll) {
      batch.update(tollRef, {
        amount: tollPayload.amount,
        highway: tollPayload.highway ?? '',
        plaza: tollPayload.plaza ?? '',
        tollDate: tollPayload.tollDate,
        paidBy: tollPayload.paidBy,
        paymentMethod: tollPayload.paymentMethod,
        tagOperator: tollPayload.tagOperator,
        reimbursementStatus: tollPayload.reimbursementStatus,
        receiptRef: tollPayload.receiptRef ?? '',
        notes: tollPayload.notes ?? '',
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(tollRef, { ...tollPayload, createdAt: serverTimestamp() });
    }

    batch.update(doc(db, 'trips', params.trip.id), {
      tollsTotal: Number(tollsTotal.toFixed(2)),
      tollsReimbursedByClient: Number(tollsReimbursedByClient.toFixed(2)),
      tollsPaidByCompany: Number(tollsPaidByCompany.toFixed(2)),
      tollsAdvancedByDriver: Number(tollsAdvancedByDriver.toFixed(2)),
      tollsSeparateSettlement: Number(tollsSeparateSettlement.toFixed(2)),
      tollsCount: nextTollsList.length,
      netResult,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'toll',
      entityId: tollId,
      action: params.existingToll ? 'update' : 'create',
      summary: `${params.existingToll ? 'Atualizou' : 'Lançou'} pedágio R$ ${Number(params.tollInput.amount).toFixed(2)} na viagem ${params.trip.tripNumber}`,
    });

    return tollId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `tolls/${tollId}`);
  }
}

export async function deleteTollAndSyncTrip(params: {
  user: User;
  authorizedUids: string[];
  toll: Toll;
  trip: Trip;
  allTollsForTrip: Toll[];
}): Promise<void> {
  const remaining = params.allTollsForTrip.filter((t) => t.id !== params.toll.id);
  let tollsTotal = 0;
  let tollsReimbursedByClient = 0;
  let tollsPaidByCompany = 0;
  let tollsAdvancedByDriver = 0;
  let tollsSeparateSettlement = 0;

  for (const item of remaining) {
    tollsTotal += item.amount;
    if (item.reimbursementStatus === 'reembolsavel_cliente') tollsReimbursedByClient += item.amount;
    if (item.reimbursementStatus === 'pago_empresa') tollsPaidByCompany += item.amount;
    if (item.reimbursementStatus === 'adiantado_motorista') tollsAdvancedByDriver += item.amount;
    if (item.reimbursementStatus === 'acerto_separado') tollsSeparateSettlement += item.amount;
  }

  const netResult = Number(
    (params.trip.grossProfit - tollsPaidByCompany - params.trip.companyExpenses).toFixed(2)
  );

  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'tolls', params.toll.id));
    batch.update(doc(db, 'trips', params.trip.id), {
      tollsTotal: Number(tollsTotal.toFixed(2)),
      tollsReimbursedByClient: Number(tollsReimbursedByClient.toFixed(2)),
      tollsPaidByCompany: Number(tollsPaidByCompany.toFixed(2)),
      tollsAdvancedByDriver: Number(tollsAdvancedByDriver.toFixed(2)),
      tollsSeparateSettlement: Number(tollsSeparateSettlement.toFixed(2)),
      tollsCount: remaining.length,
      netResult,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'toll',
      entityId: params.toll.id,
      action: 'delete',
      summary: `Removeu pedágio R$ ${params.toll.amount.toFixed(2)} da viagem ${params.trip.tripNumber}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `tolls/${params.toll.id}`);
  }
}

// --- Payments Settlement (Prevents Duplicate Payments) ---
export async function settleDriverPayments(params: {
  user: User;
  authorizedUids: string[];
  driver: Driver;
  selectedTrips: Trip[];
  adjustmentsAmount: number;
  paymentDate: string;
  paymentMethod: SettlementMethod;
  receiptRef?: string;
  notes?: string;
}): Promise<string> {
  // Double check no selected trip is already paid
  const alreadyPaid = params.selectedTrips.find((t) => t.paymentStatus === 'pago' || t.paymentId);
  if (alreadyPaid) {
    throw new Error(`A viagem ${alreadyPaid.tripNumber} já foi paga e não pode ser liquidada novamente.`);
  }
  if (params.selectedTrips.length === 0) {
    throw new Error('Selecione ao menos uma viagem pendente para registrar o pagamento.');
  }

  const paymentId = makeId('pay');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const tripsAmount = Number(
    params.selectedTrips.reduce((sum, t) => sum + t.aggregatePayment, 0).toFixed(2)
  );
  const tollReimbursementAmount = Number(
    params.selectedTrips.reduce((sum, t) => sum + t.tollsAdvancedByDriver, 0).toFixed(2)
  );
  const adjustmentsAmount = Number(params.adjustmentsAmount || 0);
  const totalPaid = Number((tripsAmount + tollReimbursementAmount + adjustmentsAmount).toFixed(2));

  const paymentDoc = cleanObj({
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
    createdBy: params.user.email || 'Financeiro',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'payments', paymentId), paymentDoc);
    for (const trip of params.selectedTrips) {
      batch.update(doc(db, 'trips', trip.id), {
        paymentStatus: 'pago',
        paymentId,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'payment',
      entityId: paymentId,
      action: 'payment_settle',
      summary: `Registrou pagamento R$ ${totalPaid.toFixed(2)} para ${params.driver.name} (${params.selectedTrips.length} viagens via ${params.paymentMethod})`,
    });

    return paymentId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `payments/${paymentId}`);
  }
}

export async function reverseDriverPayment(params: {
  user: User;
  authorizedUids: string[];
  payment: Payment;
}): Promise<void> {
  if (params.payment.status === 'estornado') {
    throw new Error('Este pagamento já foi estornado.');
  }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'payments', params.payment.id), {
      status: 'estornado',
      updatedAt: serverTimestamp(),
    });
    for (const tripId of params.payment.tripIds) {
      batch.update(doc(db, 'trips', tripId), {
        paymentStatus: 'pendente',
        paymentId: deleteField(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'payment',
      entityId: params.payment.id,
      action: 'update',
      summary: `Estornou pagamento R$ ${params.payment.totalPaid.toFixed(2)} de ${params.payment.driverName} (${params.payment.tripIds.length} viagens retornaram para Pendente)`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `payments/${params.payment.id}`);
  }
}

// --- Client Receivables / Invoices ---
export async function createClientInvoice(params: {
  user: User;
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

  const invoiceId = makeId('inv');
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  const freightAmount = Number(
    params.selectedTrips.reduce((sum, t) => sum + t.clientBilling, 0).toFixed(2)
  );
  const reimbursableTollsAmount = Number(
    params.selectedTrips.reduce((sum, t) => sum + t.tollsReimbursedByClient, 0).toFixed(2)
  );
  const adjustmentsAmount = Number(params.adjustmentsAmount || 0);
  const totalBilled = Number(
    Math.max(0, freightAmount + reimbursableTollsAmount + adjustmentsAmount).toFixed(2)
  );

  const invoiceDoc = cleanObj({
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
    createdBy: params.user.email || 'Financeiro',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'clientInvoices', invoiceId), invoiceDoc);
    for (const trip of params.selectedTrips) {
      batch.update(doc(db, 'trips', trip.id), {
        clientBillingStatus: 'faturado',
        clientInvoiceId: invoiceId,
        clientInvoiceNumber: cleanNumber,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'client_invoice',
      entityId: invoiceId,
      action: 'create',
      summary: `Emitiu fatura ${cleanNumber} para ${params.clientName.trim()} no valor de R$ ${totalBilled.toFixed(2)} (${params.selectedTrips.length} viagens)`,
    });

    return invoiceId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `clientInvoices/${invoiceId}`);
  }
}

export async function markClientInvoiceReceived(params: {
  user: User;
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

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'clientInvoices', params.invoice.id), {
      status: 'recebida',
      paidDate: params.paidDate,
      paymentMethod: params.paymentMethod,
      receiptRef: params.receiptRef?.trim() ? params.receiptRef.trim() : deleteField(),
      notes: params.notes?.trim() ? params.notes.trim() : deleteField(),
      updatedAt: serverTimestamp(),
    });
    for (const tripId of params.invoice.tripIds) {
      batch.update(doc(db, 'trips', tripId), {
        clientBillingStatus: 'recebido',
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'client_invoice',
      entityId: params.invoice.id,
      action: 'payment_settle',
      summary: `Recebeu fatura ${params.invoice.invoiceNumber} de ${params.invoice.clientName} (R$ ${params.invoice.totalBilled.toFixed(2)} via ${params.paymentMethod})`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `clientInvoices/${params.invoice.id}`);
  }
}

export async function cancelClientInvoice(params: {
  user: User;
  authorizedUids: string[];
  invoice: ClientInvoice;
}): Promise<void> {
  if (params.invoice.status === 'cancelada') {
    throw new Error('Esta fatura já foi cancelada.');
  }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'clientInvoices', params.invoice.id), {
      status: 'cancelada',
      updatedAt: serverTimestamp(),
    });
    for (const tripId of params.invoice.tripIds) {
      batch.update(doc(db, 'trips', tripId), {
        clientBillingStatus: 'a_faturar',
        clientInvoiceId: deleteField(),
        clientInvoiceNumber: deleteField(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'client_invoice',
      entityId: params.invoice.id,
      action: 'update',
      summary: `Cancelou/estornou fatura ${params.invoice.invoiceNumber} (${params.invoice.clientName}) e retornou ${params.invoice.tripIds.length} viagem(ns) para A Faturar`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `clientInvoices/${params.invoice.id}`);
  }
}

// --- Admin: Vehicle Categories, Clients, Drivers, Pricing Tables, Users, Settings ---
export async function saveVehicleCategory(params: {
  user: User;
  authorizedUids: string[];
  code: string;
  label: string;
  description?: string;
}): Promise<string> {
  const cleanCode = params.code.trim().toUpperCase();
  const catId = `cat_${cleanCode.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}_${Date.now().toString(36)}`;
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);

  try {
    await setDoc(
      doc(db, 'vehicleCategories', catId),
      cleanObj({
        ownerId: params.user.uid,
        authorizedUids: uids,
        code: cleanCode,
        label: params.label.trim(),
        description: params.description?.trim() || undefined,
        isOfficial: false,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'vehicle_category',
      entityId: catId,
      action: 'create',
      summary: `Cadastrou nova categoria de veículo: ${cleanCode}`,
    });
    return catId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `vehicleCategories/${catId}`);
  }
}

export async function updateVehicleCategory(params: {
  user: User;
  authorizedUids: string[];
  category: VehicleCategory;
  updates: {
    label: string;
    description?: string;
    active: boolean;
  };
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'vehicleCategories', params.category.id), {
      label: params.updates.label.trim(),
      description: params.updates.description?.trim()
        ? params.updates.description.trim()
        : deleteField(),
      active: params.updates.active,
      updatedAt: serverTimestamp(),
    });
    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'vehicle_category',
      entityId: params.category.id,
      action: 'update',
      summary: `Atualizou categoria ${params.category.code} (${params.updates.active ? 'Ativa' : 'Inativa'})`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `vehicleCategories/${params.category.id}`);
  }
}

export async function deleteVehicleCategoryAdmin(params: {
  user: User;
  authorizedUids: string[];
  category: VehicleCategory;
}): Promise<void> {
  if (params.category.isOfficial) {
    throw new Error('Categorias oficiais não podem ser excluídas.');
  }
  try {
    await deleteDoc(doc(db, 'vehicleCategories', params.category.id));
    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'vehicle_category',
      entityId: params.category.id,
      action: 'delete',
      summary: `Excluiu categoria personalizada ${params.category.code}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `vehicleCategories/${params.category.id}`);
  }
}

export async function deleteClientAdmin(params: {
  user: User;
  authorizedUids: string[];
  client: Client;
}): Promise<void> {
  try {
    await deleteDoc(doc(db, 'clients', params.client.id));
    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'client',
      entityId: params.client.id,
      action: 'delete',
      summary: `Excluiu cliente ${params.client.name}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `clients/${params.client.id}`);
  }
}

export async function deleteDriverWithPIIAdmin(params: {
  user: User;
  authorizedUids: string[];
  driver: Driver;
}): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'drivers', params.driver.id, 'private', 'pii'));
    batch.delete(doc(db, 'drivers', params.driver.id));
    await batch.commit();

    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'driver',
      entityId: params.driver.id,
      action: 'delete',
      summary: `Excluiu cadastro do motorista ${params.driver.name}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `drivers/${params.driver.id}`);
  }
}

export async function savePricingTable(params: {
  user: User;
  authorizedUids: string[];
  tableDoc: PricingTableDoc;
  aggregateBrackets: PricingTableDoc['aggregateBrackets'];
  clientBrackets: PricingTableDoc['clientBrackets'];
}): Promise<void> {
  const uids = Array.from(new Set([params.user.uid, ...params.authorizedUids])).slice(0, 25);
  try {
    await updateDoc(doc(db, 'pricingTables', params.tableDoc.id), {
      version: params.tableDoc.version + 1,
      aggregateBrackets: params.aggregateBrackets,
      clientBrackets: params.clientBrackets,
      updatedBy: params.user.email || 'Admin',
      authorizedUids: uids,
      updatedAt: serverTimestamp(),
    });
    await logAudit({
      user: params.user,
      authorizedUids: uids,
      entityType: 'pricing_table',
      entityId: params.tableDoc.id,
      action: 'update',
      summary: `Atualizou tabelas de preços para versão ${params.tableDoc.version + 1} (viagens antigas preservam snapshot)`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `pricingTables/${params.tableDoc.id}`);
  }
}

export async function updateAppSettings(params: {
  user: User;
  authorizedUids: string[];
  settings: AppSettings;
  updates: {
    companyName: string;
    defaultTollRule: TollReimbursementStatus;
    requireConfirmationBeforeSave: boolean;
  };
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'appSettings', params.settings.id), {
      companyName: params.updates.companyName.trim(),
      defaultTollRule: params.updates.defaultTollRule,
      requireConfirmationBeforeSave: params.updates.requireConfirmationBeforeSave,
      updatedAt: serverTimestamp(),
    });
    await logAudit({
      user: params.user,
      authorizedUids: params.authorizedUids,
      entityType: 'settings',
      entityId: params.settings.id,
      action: 'update',
      summary: `Atualizou configurações operacionais (regra padrão de pedágio: ${params.updates.defaultTollRule})`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `appSettings/${params.settings.id}`);
  }
}

export async function updateUserAccess(params: {
  actor: User;
  authorizedUids: string[];
  targetUser: UserProfile;
  role: UserRole;
  status: RecordStatus;
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', params.targetUser.uid), {
      role: params.role,
      status: params.status,
      updatedAt: serverTimestamp(),
    });
    if (params.role === 'admin' && params.status === 'ativo') {
      const adminSnap = await getDoc(doc(db, 'admins', params.targetUser.uid));
      if (!adminSnap.exists()) {
        await setDoc(doc(db, 'admins', params.targetUser.uid), {
          uid: params.targetUser.uid,
          email: params.targetUser.email,
          grantedBy: params.actor.uid,
          createdAt: serverTimestamp(),
        });
      }
    } else if (!isRootAdminEmail(params.targetUser.email)) {
      const adminSnap = await getDoc(doc(db, 'admins', params.targetUser.uid));
      if (adminSnap.exists()) {
        await deleteDoc(doc(db, 'admins', params.targetUser.uid));
      }
    }
    await logAudit({
      user: params.actor,
      authorizedUids: params.authorizedUids,
      entityType: 'user',
      entityId: params.targetUser.uid,
      action: 'update',
      summary: `Alterou acesso de ${params.targetUser.email} para ${params.role} (${params.status})`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${params.targetUser.uid}`);
  }
}

export async function syncTeamAuthorizedUids(params: {
  user: User;
  teamUids: string[];
  drivers: Driver[];
  clients: Client[];
  categories: VehicleCategory[];
  pricingTables: PricingTableDoc[];
  settingsList: AppSettings[];
  trips: Trip[];
  tolls: Toll[];
  payments: Payment[];
  clientInvoices: ClientInvoice[];
}): Promise<number> {
  const uids = Array.from(new Set([params.user.uid, ...params.teamUids])).slice(0, 25);
  const targets: Array<{ col: string; id: string }> = [
    ...params.drivers.map((d) => ({ col: 'drivers', id: d.id })),
    ...params.clients.map((c) => ({ col: 'clients', id: c.id })),
    ...params.categories.map((c) => ({ col: 'vehicleCategories', id: c.id })),
    ...params.pricingTables.map((p) => ({ col: 'pricingTables', id: p.id })),
    ...params.settingsList.map((s) => ({ col: 'appSettings', id: s.id })),
    ...params.trips.map((t) => ({ col: 'trips', id: t.id })),
    ...params.tolls.map((tl) => ({ col: 'tolls', id: tl.id })),
    ...params.payments.map((py) => ({ col: 'payments', id: py.id })),
    ...params.clientInvoices.map((inv) => ({ col: 'clientInvoices', id: inv.id })),
  ];

  let updated = 0;
  for (let i = 0; i < targets.length; i += 400) {
    const slice = targets.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const item of slice) {
      batch.update(doc(db, item.col, item.id), {
        authorizedUids: uids,
        updatedAt: serverTimestamp(),
      });
      updated++;
    }
    await batch.commit();
  }

  await logAudit({
    user: params.user,
    authorizedUids: uids,
    entityType: 'settings',
    entityId: 'team_sync',
    action: 'update',
    summary: `Sincronizou permissões de equipe para ${uids.length} usuário(s) em ${updated} registro(s)`,
  });

  return updated;
}
