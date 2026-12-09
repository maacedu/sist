import type { BonusCampaign, PricingBracket, TollReimbursementStatus } from '../lib/pricing';

export interface AppSessionUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  phoneNumber?: string | null;
  isAnonymous?: boolean;
  getIdToken: () => Promise<string>;
}

export type UserRole = 'admin' | 'operador' | 'visualizador';
export type RecordStatus = 'ativo' | 'inativo';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: RecordStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DriverVehicle {
  id: string;
  category: string;
  plate: string;
  model?: string;
}

export interface Driver {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  name: string;
  phonePreview?: string;
  cpfMasked?: string;
  defaultVehicleCategory: string;
  defaultPlate: string;
  vehicles: DriverVehicle[];
  status: RecordStatus;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DriverPrivatePII {
  ownerId: string;
  cpf: string;
  phone: string;
  pixKey?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Agent {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  name: string;
  phonePreview?: string;
  cpfMasked?: string;
  status: RecordStatus;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AgentPrivatePII {
  ownerId: string;
  cpf: string;
  phone: string;
  pixKey?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AgentCommissionStatus = 'pendente' | 'pago';

export interface Client {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  name: string;
  document?: string;
  contactName?: string;
  phone?: string;
  defaultTollRule: TollReimbursementStatus;
  status: RecordStatus;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VehicleCategory {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  code: string;
  label: string;
  description?: string;
  isOfficial: boolean;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PricingTableDoc {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  name: string;
  version: number;
  aggregateBrackets: PricingBracket[];
  clientBrackets: PricingBracket[];
  bonusCampaigns?: BonusCampaign[];
  updatedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type TripPaymentStatus = 'pendente' | 'pago' | 'cancelada';
export type ClientBillingStatus = 'a_faturar' | 'faturado' | 'recebido';
export type TripSource = 'ia_voz' | 'ia_texto' | 'manual';

export interface Trip {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  tripNumber: string;
  tripDate: string;
  driverId: string;
  driverName: string;
  vehicleCategory: string;
  vehiclePlate: string;
  clientId?: string;
  clientName?: string;
  km: number;
  clientBracketLabel: string;
  aggregateBracketLabel: string;
  clientBilling: number;
  clientBonusAmount?: number;
  driverBonusAmount?: number;
  bonusCampaignLabel?: string;
  driverExtraPayment?: number;
  aggregatePayment: number;
  grossProfit: number;
  tollsTotal: number;
  tollsReimbursedByClient: number;
  tollsPaidByCompany: number;
  tollsAdvancedByDriver: number;
  tollsSeparateSettlement: number;
  tollsCount: number;
  companyExpenses: number;
  agentId?: string;
  agentName?: string;
  agentCommissionAmount?: number;
  agentCommissionStatus?: AgentCommissionStatus;
  agentPaymentId?: string;
  netResult: number;
  paymentStatus: TripPaymentStatus;
  paymentId?: string;
  clientBillingStatus?: ClientBillingStatus;
  clientInvoiceId?: string;
  clientInvoiceNumber?: string;
  customNegotiatedPricing?: boolean;
  receiptRef?: string;
  notes?: string;
  pricingSnapshot: {
    tableVersion: number;
    clientBracketId: string;
    clientBracketLabel: string;
    clientBilling: number;
    aggregateBracketId: string;
    aggregateBracketLabel: string;
    aggregatePayment: number;
    vehicleCategory: string;
    calculatedAtIso: string;
  };
  source: TripSource;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type TollPaidBy = 'motorista' | 'empresa' | 'cliente';
export type TollPaymentMethod = 'tag' | 'dinheiro' | 'cartao' | 'pix';
export type TollTagOperator = 'Sem Parar' | 'ConectCar' | 'Veloe' | 'Outras' | 'Nenhum';

export interface Toll {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  tripId: string;
  tripNumber?: string;
  driverId: string;
  driverName?: string;
  clientId?: string;
  clientName?: string;
  amount: number;
  highway?: string;
  plaza?: string;
  tollDate: string;
  paidBy: TollPaidBy;
  paymentMethod: TollPaymentMethod;
  tagOperator: TollTagOperator;
  reimbursementStatus: TollReimbursementStatus;
  receiptRef?: string;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type SettlementMethod = 'PIX' | 'TED' | 'Dinheiro' | 'Outro';

export interface Payment {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  driverId: string;
  driverName: string;
  tripIds: string[];
  tripsAmount: number;
  tollReimbursementAmount: number;
  adjustmentsAmount: number;
  totalPaid: number;
  paymentDate: string;
  paymentMethod: SettlementMethod;
  receiptRef?: string;
  notes?: string;
  status: 'confirmado' | 'estornado';
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AgentCommissionPayment {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  agentId: string;
  agentName: string;
  tripIds: string[];
  commissionsAmount: number;
  adjustmentsAmount: number;
  totalPaid: number;
  paymentDate: string;
  paymentMethod: SettlementMethod;
  receiptRef?: string;
  notes?: string;
  status: 'confirmado' | 'estornado';
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type ReceivablePaymentMethod = 'Boleto' | 'PIX' | 'TED' | 'Carteira' | 'Outro';

export interface ClientInvoice {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  invoiceNumber: string;
  clientId?: string;
  clientName: string;
  tripIds: string[];
  freightAmount: number;
  reimbursableTollsAmount: number;
  adjustmentsAmount: number;
  totalBilled: number;
  issueDate: string;
  dueDate: string;
  paidDate?: string;
  paymentMethod?: ReceivablePaymentMethod;
  receiptRef?: string;
  notes?: string;
  status: 'aberta' | 'recebida' | 'cancelada';
  autoSettledPaymentId?: string;
  createdBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AuditLog {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  entityType:
    | 'trip'
    | 'toll'
    | 'driver'
    | 'driver_pii'
    | 'agent'
    | 'agent_pii'
    | 'agent_payment'
    | 'client'
    | 'payment'
    | 'client_invoice'
    | 'pricing_table'
    | 'vehicle_category'
    | 'settings'
    | 'user';
  entityId: string;
  action: 'create' | 'update' | 'delete' | 'reveal_pii' | 'payment_settle';
  summary: string;
  actorEmail: string;
  actorUid: string;
  createdAt?: unknown;
}

export interface AppSettings {
  id: string;
  ownerId: string;
  authorizedUids: string[];
  companyName: string;
  defaultTollRule: TollReimbursementStatus;
  requireConfirmationBeforeSave: boolean;
  autoReceiveClientOnDriverPay?: boolean;
  defaultClientName?: string;
  agentCommissionByCategory?: Record<string, number>;
  defaultAgentId?: string;
  nextTripSeq: number;
  nextInvoiceSeq?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CloudSyncStatus {
  state: 'synced' | 'syncing' | 'offline' | 'error';
  lastSyncedAt: string | null;
  lastError: string | null;
  pendingCount: number;
  firebaseUid: string | null;
  firebaseEmail: string | null;
  isAnonymous: boolean;
}

export interface ParsedTollDraft {
  id: string;
  amount: number;
  highway: string;
  plaza: string;
  paidBy: TollPaidBy;
  paymentMethod: TollPaymentMethod;
  tagOperator: TollTagOperator;
  reimbursementStatus: TollReimbursementStatus;
  receiptRef: string;
}

export interface ParsedTripDraft {
  draftId: string;
  driverMatchId: string | null;
  driverMatchedName: string | null;
  driverMentionedName: string;
  needsDriverClarification: boolean;
  vehicleCategory: string;
  vehiclePlate: string;
  needsVehicleClarification: boolean;
  clientId: string;
  clientName: string;
  km: number;
  tripDate: string;
  tolls: ParsedTollDraft[];
  companyExpenses: number;
  driverExtraPayment?: number;
  agentId?: string;
  agentName?: string;
  agentCommissionAmount?: number;
  agentCommissionManual?: boolean;
  bonusDisabled?: boolean;
  customClientBilling?: number;
  customAggregatePayment?: number;
  useCustomNegotiated?: boolean;
  notes: string;
  ambiguityReason: string | null;
  source: TripSource;
}

export interface ExtractedTollCandidate {
  tempId: string;
  amount: number;
  tollDate: string;
  highway: string;
  plaza: string;
  tagOperator: TollTagOperator;
  vehiclePlate: string;
  receiptRef: string;
  matchedTripId: string;
  selected: boolean;
}

