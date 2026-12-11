import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCheck,
  CheckCircle2,
  Edit3,
  FileCheck2,
  FileUp,
  Loader2,
  MessageSquareText,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
  Truck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  calculateTripFinancials,
  formatBRL,
  resolveDefaultAgentCommission,
  resolveTripBonus,
  type OfficialPricingConfig,
  type TollReimbursementStatus,
} from '../lib/pricing';
import { auditTripsAnomalies, computeReceivablesSummary } from '../lib/financials';
import { getLocalIsoDate } from '../lib/date';
import { createTripWithTolls, deleteTripWithTollsAdmin, makeId } from '../lib/dataService';
import type {
  Agent,
  AgentCommissionPayment,
  AppSessionUser,
  AppSettings,
  Client,
  ClientInvoice,
  Driver,
  ParsedTollDraft,
  ParsedTripDraft,
  Payment,
  Toll,
  TollPaidBy,
  TollPaymentMethod,
  TollTagOperator,
  Trip,
  VehicleCategory,
} from '../types';

interface AIAssistantViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  drivers: Driver[];
  agents?: Agent[];
  clients: Client[];
  categories: VehicleCategory[];
  trips: Trip[];
  tolls: Toll[];
  invoices?: ClientInvoice[];
  payments?: Payment[];
  agentPayments?: AgentCommissionPayment[];
  settings: AppSettings | null;
  pricingConfig: OfficialPricingConfig;
  canEdit: boolean;
  isAdmin: boolean;
  preselectDriverRequest?: { driverId: string; nonce: number } | null;
  duplicateTripRequest?: { trip: Trip; nonce: number } | null;
  manualDraftSignal?: number;
  onOpenDriverModal: () => void;
  onTripSaved: (msg: string) => void;
  onEditTrip?: (trip: Trip) => void;
  onViewAllTrips?: () => void;
}

type WorkspaceTab = 'manual' | 'copilot' | 'conferencia';

interface ReconcileDhlItem {
  tripDate: string;
  driverMentionedName: string;
  driverMatchId: string | null;
  vehiclePlate: string;
  vehicleCategory: string;
  km: number;
  statementAmount: number;
  tollAmount: number;
  status: 'conferido' | 'divergente' | 'nao_lancada';
  matchedTripId: string | null;
  matchedTripNumber: string | null;
  systemAmount: number | null;
  note: string;
}

const COPILOT_SUGGESTIONS = [
  'Qual motorista deu mais lucro este mês?',
  'Quanto falta receber da DHL e quantas faturas estão abertas?',
  'Quanto paguei de pedágio por conta da empresa?',
  'Qual categoria de veículo tem melhor margem líquida?',
];

const TOLL_STATUS_OPTIONS: Array<{ value: TollReimbursementStatus; label: string }> = [
  { value: 'reembolsavel_cliente', label: 'Reembolsado pelo Cliente' },
  { value: 'adiantado_motorista', label: 'Adiantado pelo Motorista' },
  { value: 'pago_empresa', label: 'Pago pela Empresa' },
  { value: 'acerto_separado', label: 'Acerto Separado' },
];

export const AIAssistantView: React.FC<AIAssistantViewProps> = ({
  user,
  authorizedUids,
  drivers,
  agents = [],
  clients,
  categories,
  trips,
  tolls,
  invoices = [],
  payments = [],
  agentPayments = [],
  settings,
  pricingConfig,
  canEdit,
  isAdmin,
  preselectDriverRequest,
  duplicateTripRequest,
  manualDraftSignal,
  onOpenDriverModal,
  onTripSaved,
  onEditTrip,
  onViewAllTrips,
}) => {
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('manual');
  const [isParsingRomaneio, setIsParsingRomaneio] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [assistantMsg, setAssistantMsg] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ParsedTripDraft[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [showSimulator, setShowSimulator] = useState(false);

  // Manual-first quick form state
  const [quickDriverId, setQuickDriverId] = useState<string>('');
  const [quickVehicleKey, setQuickVehicleKey] = useState<string>('');
  const [quickKm, setQuickKm] = useState<string>('');
  const [quickTripDate, setQuickTripDate] = useState<string>(() => getLocalIsoDate());
  const [quickClientId, setQuickClientId] = useState<string>('');
  const [quickAgentId, setQuickAgentId] = useState<string>('');
  const [quickAgentComm, setQuickAgentComm] = useState<number>(0);
  const [quickAgentManual, setQuickAgentManual] = useState<boolean>(false);
  const [quickTollAmount, setQuickTollAmount] = useState<string>('');
  const [quickTollRule, setQuickTollRule] = useState<TollReimbursementStatus>('reembolsavel_cliente');
  const [quickExtraPay, setQuickExtraPay] = useState<string>('');
  const [quickExpenses, setQuickExpenses] = useState<string>('');
  const [quickNotes, setQuickNotes] = useState<string>('');
  const [savingQuick, setSavingQuick] = useState<boolean>(false);

  // Financial Copilot AI state
  const [copilotQuestion, setCopilotQuestion] = useState<string>('');
  const [copilotAnswer, setCopilotAnswer] = useState<string | null>(null);
  const [copilotLoading, setCopilotLoading] = useState<boolean>(false);
  const [copilotError, setCopilotError] = useState<string | null>(null);

  // DHL Reconciliation AI state
  const [reconcileLoading, setReconcileLoading] = useState<boolean>(false);
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [reconcileSummary, setReconcileSummary] = useState<string | null>(null);
  const [reconcileItems, setReconcileItems] = useState<ReconcileDhlItem[]>([]);

  // Quick Simulator state
  const [simCategory, setSimCategory] = useState('VAN');
  const [simKm, setSimKm] = useState<number>(275);
  const [simDate, setSimDate] = useState<string>(() => getLocalIsoDate());
  const [simExtraPay, setSimExtraPay] = useState<number>(0);
  const [simWithAgent, setSimWithAgent] = useState<boolean>(true);

  const quickKmInputRef = useRef<HTMLInputElement | null>(null);
  const romaneioInputRef = useRef<HTMLInputElement | null>(null);
  const reconcileInputRef = useRef<HTMLInputElement | null>(null);

  const activeDrivers = useMemo(
    () => drivers.filter((d) => d.status === 'ativo'),
    [drivers]
  );
  const activeAgents = useMemo(
    () => agents.filter((a) => a.status === 'ativo'),
    [agents]
  );
  const defaultAgentForDraft = useMemo(() => {
    if (settings?.defaultAgentId) {
      const configured = activeAgents.find((a) => a.id === settings.defaultAgentId);
      if (configured) return configured;
    }
    if (activeAgents.length === 1) return activeAgents[0];
    return null;
  }, [activeAgents, settings?.defaultAgentId]);
  const activeClients = useMemo(
    () => clients.filter((c) => c.status === 'ativo'),
    [clients]
  );
  const defaultClientLabel = settings?.defaultClientName?.trim() || 'DHL';
  const defaultClientForDraft = useMemo(() => {
    const target = defaultClientLabel.toLowerCase();
    return (
      activeClients.find((c) => c.name.trim().toLowerCase() === target) ||
      activeClients.find((c) => c.name.trim().toLowerCase().includes(target)) ||
      null
    );
  }, [activeClients, defaultClientLabel]);
  const activeCategories = useMemo(
    () => categories.filter((c) => c.active).map((c) => c.code),
    [categories]
  );

  const defaultTollRule: TollReimbursementStatus =
    settings?.defaultTollRule ?? 'reembolsavel_cliente';

  // Initialize Quick Form defaults cleanly when drivers/settings load
  useEffect(() => {
    if (!quickDriverId && activeDrivers.length > 0) {
      const first = activeDrivers[0];
      setQuickDriverId(first.id);
      const firstVeh = first.vehicles[0];
      const cat = firstVeh?.category || first.defaultVehicleCategory || 'VAN';
      const plate = firstVeh?.plate || first.defaultPlate || '';
      setQuickVehicleKey(`${cat}|${plate}`);
      if (!quickAgentManual) {
        setQuickAgentComm(resolveDefaultAgentCommission(cat, settings?.agentCommissionByCategory));
      }
    }
  }, [activeDrivers, quickDriverId, quickAgentManual, settings?.agentCommissionByCategory]);

  useEffect(() => {
    if (!quickClientId && defaultClientForDraft) {
      setQuickClientId(defaultClientForDraft.id);
      setQuickTollRule(defaultClientForDraft.defaultTollRule ?? defaultTollRule);
    }
  }, [defaultClientForDraft, quickClientId, defaultTollRule]);

  useEffect(() => {
    if (!quickAgentId && defaultAgentForDraft) {
      setQuickAgentId(defaultAgentForDraft.id);
    }
  }, [defaultAgentForDraft, quickAgentId]);

  // Handle preselected driver launch from DriversView or Command Palette
  useEffect(() => {
    if (!preselectDriverRequest) return;
    const drv = activeDrivers.find((d) => d.id === preselectDriverRequest.driverId);
    if (!drv) return;
    setWorkspaceTab('manual');
    setQuickDriverId(drv.id);
    const v0 = drv.vehicles[0];
    const cat = v0?.category || drv.defaultVehicleCategory || 'VAN';
    const plate = v0?.plate || drv.defaultPlate || '';
    setQuickVehicleKey(`${cat}|${plate}`);
    if (!quickAgentManual && quickAgentId !== '__none__') {
      setQuickAgentComm(resolveDefaultAgentCommission(cat, settings?.agentCommissionByCategory));
    }
    setTimeout(() => quickKmInputRef.current?.focus(), 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectDriverRequest?.nonce]);

  useEffect(() => {
    if (manualDraftSignal && manualDraftSignal > 0) {
      setWorkspaceTab('manual');
      setTimeout(() => quickKmInputRef.current?.focus(), 60);
    }
  }, [manualDraftSignal]);

  useEffect(() => {
    if (!duplicateTripRequest?.trip) return;
    const src = duplicateTripRequest.trip;
    const matchedDriver = activeDrivers.find((d) => d.id === src.driverId) ?? null;
    const matchedClient =
      (src.clientId ? activeClients.find((c) => c.id === src.clientId) : null) ??
      (src.clientName
        ? activeClients.find(
            (c) => c.name.trim().toLowerCase() === src.clientName?.trim().toLowerCase()
          )
        : null) ??
      null;
    const hasAgent = Boolean(src.agentId || (src.agentCommissionAmount ?? 0) > 0);
    const matchedAgent = src.agentId
      ? activeAgents.find((a) => a.id === src.agentId) ?? null
      : null;

    const clonedTolls: ParsedTollDraft[] = tolls
      .filter((tl) => tl.tripId === src.id)
      .map((tl) => ({
        id: makeId('dtol'),
        amount: tl.amount,
        highway: tl.highway || '',
        plaza: tl.plaza || '',
        paidBy: tl.paidBy,
        paymentMethod: tl.paymentMethod,
        tagOperator: tl.tagOperator,
        reimbursementStatus: tl.reimbursementStatus,
        receiptRef: tl.receiptRef || '',
      }));

    const isCustom = Boolean(src.customNegotiatedPricing);
    const baseClient =
      typeof src.pricingSnapshot?.clientBilling === 'number' && src.pricingSnapshot.clientBilling > 0
        ? src.pricingSnapshot.clientBilling
        : Math.max(0, src.clientBilling - (src.clientBonusAmount ?? 0));
    const baseAgg =
      typeof src.pricingSnapshot?.aggregatePayment === 'number' &&
      src.pricingSnapshot.aggregatePayment > 0
        ? src.pricingSnapshot.aggregatePayment
        : Math.max(
            0,
            src.aggregatePayment - (src.driverBonusAmount ?? 0) - (src.driverExtraPayment ?? 0)
          );

    const newDraft: ParsedTripDraft = {
      draftId: makeId('dup'),
      driverMatchId: matchedDriver?.id ?? null,
      driverMatchedName: matchedDriver?.name ?? null,
      driverMentionedName: src.driverName,
      needsDriverClarification: !matchedDriver,
      vehicleCategory: src.vehicleCategory,
      vehiclePlate: src.vehiclePlate,
      needsVehicleClarification: false,
      clientId: matchedClient?.id ?? '',
      clientName: matchedClient?.name ?? src.clientName ?? '',
      agentId: hasAgent ? matchedAgent?.id ?? '__none__' : '__none__',
      agentName: hasAgent ? matchedAgent?.name ?? src.agentName ?? '' : '',
      agentCommissionAmount: hasAgent
        ? Number(
            src.agentCommissionAmount ??
              resolveDefaultAgentCommission(src.vehicleCategory, settings?.agentCommissionByCategory)
          )
        : 0,
      agentCommissionManual: hasAgent,
      km: src.km,
      tripDate: getLocalIsoDate(),
      tolls: clonedTolls,
      companyExpenses: src.companyExpenses || 0,
      driverExtraPayment: src.driverExtraPayment ?? 0,
      useCustomNegotiated: isCustom,
      customClientBilling: isCustom ? baseClient : 0,
      customAggregatePayment: isCustom ? baseAgg : 0,
      notes: src.notes?.trim() ? src.notes : `Duplicada de ${src.tripNumber}`,
      ambiguityReason: matchedDriver
        ? null
        : `Motorista original (${src.driverName}) está inativo ou não encontrado. Selecione o motorista.`,
      source: 'manual',
    };

    setErrorMsg(null);
    setWorkspaceTab('manual');
    setAssistantMsg(
      `Rota ${src.tripNumber} (${src.driverName} · ${src.km} km) duplicada com a data de hoje. Revise ou clique em Confirmar e Salvar.`
    );
    setDrafts((prev) => [newDraft, ...prev]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duplicateTripRequest?.nonce]);

  const simAgentCommission = useMemo(
    () =>
      simWithAgent
        ? resolveDefaultAgentCommission(simCategory, settings?.agentCommissionByCategory)
        : 0,
    [simWithAgent, simCategory, settings?.agentCommissionByCategory]
  );

  const simCalc = useMemo(
    () =>
      calculateTripFinancials({
        km: simKm,
        vehicleCategory: simCategory,
        tripDate: simDate,
        driverExtraPayment: simExtraPay,
        agentCommissionAmount: simAgentCommission,
        pricingConfig,
      }),
    [simKm, simCategory, simDate, simExtraPay, simAgentCommission, pricingConfig]
  );

  const todaySummary = useMemo(() => {
    const today = getLocalIsoDate();
    const todayTrips = trips.filter((t) => t.tripDate === today && t.paymentStatus !== 'cancelada');
    return {
      count: todayTrips.length,
      km: todayTrips.reduce((s, t) => s + t.km, 0),
      billing: todayTrips.reduce((s, t) => s + t.clientBilling, 0),
      profit: todayTrips.reduce((s, t) => s + t.netResult, 0),
    };
  }, [trips]);

  const quickSelectedDriver = useMemo(
    () => activeDrivers.find((d) => d.id === quickDriverId) ?? null,
    [activeDrivers, quickDriverId]
  );

  const [quickCategory, quickPlate] = useMemo(() => {
    if (quickVehicleKey.includes('|')) {
      const [c, p] = quickVehicleKey.split('|');
      return [c || 'VAN', p || ''];
    }
    return [
      quickSelectedDriver?.defaultVehicleCategory || 'VAN',
      quickSelectedDriver?.defaultPlate || '',
    ];
  }, [quickVehicleKey, quickSelectedDriver]);

  const quickKmNumber = Math.max(0, Number(quickKm || 0));
  const quickTollNumber = Math.max(0, Number(quickTollAmount || 0));
  const quickExtraNumber = Math.max(0, Number(quickExtraPay || 0));
  const quickExpensesNumber = Math.max(0, Number(quickExpenses || 0));
  const quickEffectiveAgentComm =
    quickAgentId === '__none__'
      ? 0
      : Math.max(
          0,
          Number(
            quickAgentComm ??
              resolveDefaultAgentCommission(quickCategory, settings?.agentCommissionByCategory)
          )
        );

  const quickCalc = useMemo(
    () =>
      calculateTripFinancials({
        km: quickKmNumber > 0 ? quickKmNumber : 1,
        vehicleCategory: quickCategory,
        tripDate: quickTripDate,
        clientId: quickClientId && quickClientId !== '__unlinked__' ? quickClientId : undefined,
        tolls:
          quickTollNumber > 0
            ? [{ amount: quickTollNumber, reimbursementStatus: quickTollRule }]
            : [],
        companyExpenses: quickExpensesNumber,
        driverExtraPayment: quickExtraNumber,
        agentCommissionAmount: quickEffectiveAgentComm,
        pricingConfig,
      }),
    [
      quickKmNumber,
      quickCategory,
      quickTripDate,
      quickClientId,
      quickTollNumber,
      quickTollRule,
      quickExpensesNumber,
      quickExtraNumber,
      quickEffectiveAgentComm,
      pricingConfig,
    ]
  );

  const tripAuditFindings = useMemo(() => auditTripsAnomalies(trips), [trips]);

  const handleSelectQuickDriver = (drvId: string) => {
    setQuickDriverId(drvId);
    const drv = activeDrivers.find((d) => d.id === drvId);
    if (!drv) return;
    const v0 = drv.vehicles[0];
    const cat = v0?.category || drv.defaultVehicleCategory || 'VAN';
    const plate = v0?.plate || drv.defaultPlate || '';
    setQuickVehicleKey(`${cat}|${plate}`);
    if (!quickAgentManual && quickAgentId !== '__none__') {
      setQuickAgentComm(resolveDefaultAgentCommission(cat, settings?.agentCommissionByCategory));
    }
  };

  const handleQuickSaveTrip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) {
      setErrorMsg('Seu perfil é apenas visualizador.');
      return;
    }
    if (!quickSelectedDriver) {
      setErrorMsg('Selecione um motorista antes de confirmar.');
      return;
    }
    if (!quickPlate || !quickCategory) {
      setErrorMsg('Selecione o veículo e a placa utilizados nesta rota.');
      return;
    }
    if (!quickKmNumber || quickKmNumber <= 0) {
      setErrorMsg('Informe uma quilometragem válida.');
      return;
    }
    if (quickCalc.outOfRange) {
      setErrorMsg(
        'KM fora da tabela padrão. Clique em "Abrir em Rascunho Detalhado" para informar valor combinado.'
      );
      return;
    }

    const client =
      quickClientId && quickClientId !== '__unlinked__'
        ? activeClients.find((c) => c.id === quickClientId) ?? defaultClientForDraft
        : null;
    const clientNameStr =
      quickClientId === '__unlinked__' ? undefined : client?.name || defaultClientLabel;
    const agent =
      quickAgentId && quickAgentId !== '__none__'
        ? activeAgents.find((a) => a.id === quickAgentId) ?? null
        : null;

    const quickTolls: ParsedTollDraft[] =
      quickTollNumber > 0
        ? [
            {
              id: makeId('qtol'),
              amount: quickTollNumber,
              highway: '',
              plaza: '',
              paidBy: quickTollRule === 'adiantado_motorista' ? 'motorista' : 'empresa',
              paymentMethod: quickTollRule === 'adiantado_motorista' ? 'dinheiro' : 'tag',
              tagOperator: 'Sem Parar',
              reimbursementStatus: quickTollRule,
              receiptRef: '',
            },
          ]
        : [];

    setSavingQuick(true);
    setErrorMsg(null);
    setAssistantMsg(null);
    try {
      const res = await createTripWithTolls({
        user,
        authorizedUids,
        settings,
        pricingConfig,
        driver: quickSelectedDriver,
        vehicleCategory: quickCategory,
        vehiclePlate: quickPlate,
        client,
        clientName: clientNameStr,
        agent,
        agentCommissionAmount: quickEffectiveAgentComm,
        km: quickKmNumber,
        tripDate: quickTripDate,
        tolls: quickTolls,
        companyExpenses: quickExpensesNumber,
        driverExtraPayment: quickExtraNumber,
        notes: quickNotes.trim(),
        source: 'manual',
      });
      onTripSaved(
        `Viagem ${res.tripNumber} (${quickSelectedDriver.name}, ${quickKmNumber} km) lançada com sucesso.`
      );
      setQuickKm('');
      setQuickTollAmount('');
      setQuickExtraPay('');
      setQuickExpenses('');
      setQuickNotes('');
      quickKmInputRef.current?.focus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar viagem.');
    } finally {
      setSavingQuick(false);
    }
  };

  const handlePushQuickToDraft = () => {
    const client =
      quickClientId && quickClientId !== '__unlinked__'
        ? activeClients.find((c) => c.id === quickClientId) ?? defaultClientForDraft
        : null;
    const agent =
      quickAgentId && quickAgentId !== '__none__'
        ? activeAgents.find((a) => a.id === quickAgentId) ?? null
        : null;
    const quickTolls: ParsedTollDraft[] =
      quickTollNumber > 0
        ? [
            {
              id: makeId('qtol'),
              amount: quickTollNumber,
              highway: '',
              plaza: '',
              paidBy: quickTollRule === 'adiantado_motorista' ? 'motorista' : 'empresa',
              paymentMethod: quickTollRule === 'adiantado_motorista' ? 'dinheiro' : 'tag',
              tagOperator: 'Sem Parar',
              reimbursementStatus: quickTollRule,
              receiptRef: '',
            },
          ]
        : [];

    setDrafts((prev) => [
      {
        draftId: makeId('manual'),
        driverMatchId: quickSelectedDriver?.id ?? null,
        driverMatchedName: quickSelectedDriver?.name ?? null,
        driverMentionedName: quickSelectedDriver?.name ?? '',
        needsDriverClarification: !quickSelectedDriver,
        vehicleCategory: quickCategory,
        vehiclePlate: quickPlate,
        needsVehicleClarification: false,
        clientId: quickClientId === '__unlinked__' ? '' : client?.id ?? '',
        clientName:
          quickClientId === '__unlinked__' ? '' : client?.name ?? defaultClientLabel,
        agentId: quickAgentId === '__none__' ? '__none__' : agent?.id ?? '',
        agentName: quickAgentId === '__none__' ? '' : agent?.name ?? '',
        agentCommissionAmount: quickEffectiveAgentComm,
        agentCommissionManual: quickAgentManual,
        km: quickKmNumber > 0 ? quickKmNumber : 100,
        tripDate: quickTripDate,
        tolls: quickTolls,
        companyExpenses: quickExpensesNumber,
        driverExtraPayment: quickExtraNumber,
        notes: quickNotes.trim(),
        ambiguityReason: null,
        source: 'manual',
      },
      ...prev,
    ]);
    setQuickKm('');
    setQuickTollAmount('');
    setQuickExtraPay('');
    setQuickExpenses('');
    setQuickNotes('');
  };

  const handleRomaneioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const isTextLike =
      ext === 'csv' ||
      ext === 'txt' ||
      file.type.startsWith('text/') ||
      file.type === 'application/csv';

    const inferMimeType = (): string => {
      if (
        file.type &&
        ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type.toLowerCase())
      ) {
        return file.type.toLowerCase();
      }
      if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
      if (ext === 'png') return 'image/png';
      if (ext === 'webp') return 'image/webp';
      if (ext === 'pdf') return 'application/pdf';
      return '';
    };

    const resolvedMime = isTextLike ? '' : inferMimeType();
    if (!isTextLike && !resolvedMime) {
      setErrorMsg('Formato não suportado. Envie foto (JPG, PNG, WEBP), PDF ou planilha CSV/TXT.');
      return;
    }

    if (!isTextLike && file.size > 7 * 1024 * 1024) {
      setErrorMsg('Arquivo muito grande. Envie uma foto ou PDF de até 7 MB.');
      return;
    }

    setErrorMsg(null);
    setAssistantMsg(null);
    setWorkspaceTab('manual');
    setIsParsingRomaneio(true);

    try {
      const token = await user.getIdToken();
      const todayDate = getLocalIsoDate();
      let fileBase64: string | undefined;
      let rawTextContent: string | undefined;

      if (isTextLike) {
        rawTextContent = await file.text();
      } else {
        fileBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const result = String(reader.result || '');
            resolve(result.split(',')[1] || '');
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }

      const response = await fetch('/api/ai/parse-romaneio', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fileBase64,
          mimeType: resolvedMime || undefined,
          rawText: rawTextContent,
          drivers: activeDrivers.map((d) => ({
            id: d.id,
            name: d.name,
            defaultVehicleCategory: d.defaultVehicleCategory,
            defaultPlate: d.defaultPlate,
            vehicles: d.vehicles,
          })),
          clients: activeClients.map((c) => ({
            id: c.id,
            name: c.name,
            defaultTollRule: c.defaultTollRule,
          })),
          categories: activeCategories.length
            ? activeCategories
            : ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'],
          defaultTollRule,
          todayDate,
        }),
      });

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const bodyText = await response.text();
      if (!contentType.includes('application/json')) {
        throw new Error(
          'Leitura de romaneio por IA indisponível neste modo sem servidor ativo. Utilize o lançamento manual.'
        );
      }
      const data = bodyText ? JSON.parse(bodyText) : {};
      if (!response.ok) {
        throw new Error(data.error || 'Erro ao ler romaneio.');
      }

      const rawList = Array.isArray(data.trips) ? data.trips : [];
      const parsedTrips: ParsedTripDraft[] = rawList.map((item: unknown) => {
        const t = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const matchedDriver = activeDrivers.find((d) => d.id === t.driverMatchId);
        const matchedClient = activeClients.find((c) => c.id === t.clientId);
        const clientRule = matchedClient?.defaultTollRule ?? defaultTollRule;

        const rawTolls = Array.isArray(t.tolls) ? t.tolls : [];
        const parsedTolls: ParsedTollDraft[] = rawTolls.map((tl: Record<string, unknown>) => {
          const reimb = (tl.reimbursementStatus as TollReimbursementStatus) || clientRule;
          const paidBy: TollPaidBy =
            (tl.paidBy as TollPaidBy) ||
            (reimb === 'adiantado_motorista' ? 'motorista' : 'empresa');
          const op = (tl.tagOperator as TollTagOperator) || 'Sem Parar';
          return {
            id: makeId('dtol'),
            amount: Number(tl.amount || 0),
            highway: typeof tl.highway === 'string' ? tl.highway : '',
            plaza: typeof tl.plaza === 'string' ? tl.plaza : '',
            paidBy,
            paymentMethod: paidBy === 'motorista' ? 'dinheiro' : 'tag',
            tagOperator: op,
            reimbursementStatus: reimb,
            receiptRef: '',
          };
        });

        const parsedCategory =
          (typeof t.vehicleCategory === 'string' && t.vehicleCategory) ||
          matchedDriver?.defaultVehicleCategory ||
          'VAN';

        return {
          draftId: makeId('draft'),
          driverMatchId: matchedDriver?.id ?? null,
          driverMatchedName: matchedDriver?.name ?? null,
          driverMentionedName: String(t.driverMentionedName || ''),
          needsDriverClarification: Boolean(t.needsDriverClarification) || !matchedDriver,
          vehicleCategory: parsedCategory,
          vehiclePlate:
            (typeof t.vehiclePlate === 'string' && t.vehiclePlate) ||
            matchedDriver?.defaultPlate ||
            '',
          needsVehicleClarification: Boolean(t.needsVehicleClarification),
          clientId: matchedClient?.id ?? defaultClientForDraft?.id ?? '',
          clientName:
            matchedClient?.name ?? defaultClientForDraft?.name ?? defaultClientLabel,
          agentId: defaultAgentForDraft?.id ?? '',
          agentName: defaultAgentForDraft?.name ?? '',
          agentCommissionAmount: resolveDefaultAgentCommission(
            parsedCategory,
            settings?.agentCommissionByCategory
          ),
          agentCommissionManual: false,
          km: Number(t.km || 0),
          tripDate:
            typeof t.tripDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.tripDate)
              ? t.tripDate
              : todayDate,
          tolls: parsedTolls,
          companyExpenses: 0,
          driverExtraPayment: 0,
          notes: typeof t.notes === 'string' ? t.notes : '',
          ambiguityReason: typeof t.ambiguityReason === 'string' ? t.ambiguityReason : null,
          source: 'ia_texto',
        };
      });

      if (parsedTrips.length === 0) {
        setErrorMsg(
          `Não foi possível identificar rotas no arquivo "${file.name}". Verifique se a imagem/PDF está legível.`
        );
      } else {
        setAssistantMsg(
          data.assistantMessage ||
            `${parsedTrips.length} rota(s) extraída(s) de "${file.name}". Revise e confirme antes de gravar.`
        );
        setDrafts((prev) => [...parsedTrips, ...prev]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao interpretar romaneio.');
    } finally {
      setIsParsingRomaneio(false);
    }
  };

  const buildCopilotSummaryContext = () => {
    const activeTrips = trips.filter((t) => t.paymentStatus !== 'cancelada');
    const nowIso = getLocalIsoDate();
    const currentMonthPrefix = nowIso.slice(0, 7);
    const monthTrips = activeTrips.filter((t) => t.tripDate.startsWith(currentMonthPrefix));
    const recSummary = computeReceivablesSummary(activeTrips, invoices, nowIso);

    const byDriverMap = new Map<
      string,
      { viagens: number; km: number; faturamento: number; agregado: number; lucroFinal: number }
    >();
    const byCategoryMap = new Map<
      string,
      { viagens: number; faturamento: number; lucroFinal: number }
    >();
    let companyTolls = 0;
    let reimbursedTolls = 0;
    let driverAdvancedTolls = 0;

    for (const t of activeTrips) {
      companyTolls += t.tollsPaidByCompany;
      reimbursedTolls += t.tollsReimbursedByClient;
      driverAdvancedTolls += t.tollsAdvancedByDriver;

      const dCur = byDriverMap.get(t.driverName) || {
        viagens: 0,
        km: 0,
        faturamento: 0,
        agregado: 0,
        lucroFinal: 0,
      };
      dCur.viagens += 1;
      dCur.km += t.km;
      dCur.faturamento += t.clientBilling;
      dCur.agregado += t.aggregatePayment;
      dCur.lucroFinal += t.netResult;
      byDriverMap.set(t.driverName, dCur);

      const cCur = byCategoryMap.get(t.vehicleCategory) || {
        viagens: 0,
        faturamento: 0,
        lucroFinal: 0,
      };
      cCur.viagens += 1;
      cCur.faturamento += t.clientBilling;
      cCur.lucroFinal += t.netResult;
      byCategoryMap.set(t.vehicleCategory, cCur);
    }

    return {
      dataHoje: nowIso,
      mesAtual: currentMonthPrefix,
      resumoGeral: {
        totalViagensAtivas: activeTrips.length,
        faturamentoTotal: activeTrips.reduce((s, t) => s + t.clientBilling, 0),
        pagamentoAgregadosTotal: activeTrips.reduce((s, t) => s + t.aggregatePayment, 0),
        lucroFinalTotal: activeTrips.reduce((s, t) => s + t.netResult, 0),
        comissoesAgenciadoresTotal: activeTrips.reduce(
          (s, t) => s + Number(t.agentCommissionAmount ?? 0),
          0
        ),
        pagamentosPendentesAgregados: activeTrips
          .filter((t) => t.paymentStatus === 'pendente')
          .reduce((s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver, 0),
        pagamentosRealizadosCount: payments.filter((p) => p.status !== 'estornado').length,
        comissoesPagasCount: agentPayments.filter((ap) => ap.status !== 'estornado').length,
      },
      resumoMesAtual: {
        viagens: monthTrips.length,
        faturamento: monthTrips.reduce((s, t) => s + t.clientBilling, 0),
        lucroFinal: monthTrips.reduce((s, t) => s + t.netResult, 0),
        porMotoristaNoMes: Array.from(
          monthTrips.reduce((acc, t) => {
            const cur = acc.get(t.driverName) || { viagens: 0, faturamento: 0, lucroFinal: 0 };
            cur.viagens += 1;
            cur.faturamento += t.clientBilling;
            cur.lucroFinal += t.netResult;
            acc.set(t.driverName, cur);
            return acc;
          }, new Map<string, { viagens: number; faturamento: number; lucroFinal: number }>())
        )
          .map(([motorista, v]) => ({ motorista, ...v }))
          .sort((a, b) => b.lucroFinal - a.lucroFinal)
          .slice(0, 15),
      },
      pedagios: {
        pagoPelaEmpresa: companyTolls,
        reembolsadoPeloCliente: reimbursedTolls,
        adiantadoPeloMotorista: driverAdvancedTolls,
      },
      contasAReceber: {
        aFaturar: recSummary.toBillAmount,
        faturasEmAbertoNoPrazo: recSummary.openOnTimeAmount,
        faturasVencidas: recSummary.overdueAmount,
        totalPendenteAReceber: recSummary.totalPendingToReceive,
        jaRecebido: recSummary.receivedAmount,
        faturasAbertasCount: invoices.filter((i) => i.status === 'aberta').length,
      },
      porMotoristaGeral: Array.from(byDriverMap.entries())
        .map(([motorista, v]) => ({ motorista, ...v }))
        .sort((a, b) => b.lucroFinal - a.lucroFinal)
        .slice(0, 15),
      porCategoria: Array.from(byCategoryMap.entries()).map(([categoria, v]) => ({
        categoria,
        ...v,
      })),
    };
  };

  const handleAskCopilot = async (customQuestion?: string) => {
    const q = (customQuestion ?? copilotQuestion).trim();
    if (!q) return;
    if (customQuestion) setCopilotQuestion(customQuestion);
    setCopilotError(null);
    setCopilotAnswer(null);
    setCopilotLoading(true);
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/ai/financial-copilot', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          question: q,
          summaryContext: buildCopilotSummaryContext(),
        }),
      });
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const rawText = await response.text();
      if (!contentType.includes('application/json')) {
        throw new Error('Consultor financeiro indisponível sem o servidor ativo.');
      }
      const data = rawText ? JSON.parse(rawText) : {};
      if (!response.ok) throw new Error(data.error || 'Erro ao consultar analista financeiro.');
      setCopilotAnswer(data.answer || 'Sem resposta.');
    } catch (err) {
      setCopilotError(err instanceof Error ? err.message : 'Erro ao consultar analista.');
    } finally {
      setCopilotLoading(false);
    }
  };

  const handleReconcileDhlUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const isTextLike =
      ext === 'csv' ||
      ext === 'txt' ||
      file.type.startsWith('text/') ||
      file.type === 'application/csv';
    const inferMimeType = (): string => {
      if (
        file.type &&
        ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type.toLowerCase())
      ) {
        return file.type.toLowerCase();
      }
      if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
      if (ext === 'png') return 'image/png';
      if (ext === 'webp') return 'image/webp';
      if (ext === 'pdf') return 'application/pdf';
      return '';
    };

    const resolvedMime = isTextLike ? '' : inferMimeType();
    if (!isTextLike && !resolvedMime) {
      setReconcileError('Formato não suportado. Envie JPG, PNG, WEBP, PDF ou CSV/TXT.');
      return;
    }
    if (!isTextLike && file.size > 7 * 1024 * 1024) {
      setReconcileError('Arquivo muito grande. Limite máximo de 7 MB.');
      return;
    }

    setReconcileError(null);
    setReconcileSummary(null);
    setReconcileItems([]);
    setReconcileLoading(true);
    try {
      const token = await user.getIdToken();
      const todayDate = getLocalIsoDate();
      let fileBase64: string | undefined;
      let rawTextContent: string | undefined;

      if (isTextLike) {
        rawTextContent = await file.text();
      } else {
        fileBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const result = String(reader.result || '');
            resolve(result.split(',')[1] || '');
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
      }

      const existingTripsSlice = trips
        .filter((t) => t.paymentStatus !== 'cancelada')
        .slice(0, 250)
        .map((t) => ({
          id: t.id,
          tripNumber: t.tripNumber,
          tripDate: t.tripDate,
          driverId: t.driverId,
          driverName: t.driverName,
          vehiclePlate: t.vehiclePlate,
          vehicleCategory: t.vehicleCategory,
          km: t.km,
          clientBilling: t.clientBilling,
          tollsReimbursedByClient: t.tollsReimbursedByClient,
          totalClientWithTolls: t.clientBilling + t.tollsReimbursedByClient,
        }));

      const response = await fetch('/api/ai/reconcile-dhl', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fileBase64,
          mimeType: resolvedMime || undefined,
          rawText: rawTextContent,
          existingTrips: existingTripsSlice,
          drivers: activeDrivers.map((d) => ({
            id: d.id,
            name: d.name,
            defaultVehicleCategory: d.defaultVehicleCategory,
            defaultPlate: d.defaultPlate,
            vehicles: d.vehicles,
          })),
          todayDate,
        }),
      });
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const bodyText = await response.text();
      if (!contentType.includes('application/json')) {
        throw new Error('Conciliação com IA indisponível sem o servidor ativo.');
      }
      const data = bodyText ? JSON.parse(bodyText) : {};
      if (!response.ok) throw new Error(data.error || 'Erro ao conciliar extrato DHL.');
      setReconcileSummary(data.summary || null);
      setReconcileItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setReconcileError(err instanceof Error ? err.message : 'Erro ao conciliar extrato.');
    } finally {
      setReconcileLoading(false);
    }
  };

  const handleCreateDraftFromReconcile = (item: ReconcileDhlItem) => {
    const matchedDriver =
      (item.driverMatchId ? activeDrivers.find((d) => d.id === item.driverMatchId) : null) ??
      activeDrivers.find(
        (d) =>
          d.name.trim().toLowerCase() === item.driverMentionedName.trim().toLowerCase() ||
          (item.vehiclePlate &&
            d.vehicles.some((v) => v.plate.toUpperCase() === item.vehiclePlate.toUpperCase()))
      ) ??
      null;

    const category =
      item.vehicleCategory || matchedDriver?.defaultVehicleCategory || 'VAN';
    const plate = item.vehiclePlate || matchedDriver?.defaultPlate || '';
    const tollDrafts: ParsedTollDraft[] =
      item.tollAmount > 0
        ? [
            {
              id: makeId('dtol'),
              amount: item.tollAmount,
              highway: '',
              plaza: '',
              paidBy: 'empresa',
              paymentMethod: 'tag',
              tagOperator: 'Sem Parar',
              reimbursementStatus: 'reembolsavel_cliente',
              receiptRef: '',
            },
          ]
        : [];

    setDrafts((prev) => [
      {
        draftId: makeId('dhl'),
        driverMatchId: matchedDriver?.id ?? null,
        driverMatchedName: matchedDriver?.name ?? null,
        driverMentionedName: item.driverMentionedName,
        needsDriverClarification: !matchedDriver,
        vehicleCategory: category,
        vehiclePlate: plate,
        needsVehicleClarification: false,
        clientId: defaultClientForDraft?.id ?? '',
        clientName: defaultClientForDraft?.name ?? defaultClientLabel,
        agentId: defaultAgentForDraft?.id ?? '',
        agentName: defaultAgentForDraft?.name ?? '',
        agentCommissionAmount: resolveDefaultAgentCommission(
          category,
          settings?.agentCommissionByCategory
        ),
        agentCommissionManual: false,
        km: item.km > 0 ? item.km : 100,
        tripDate: item.tripDate || getLocalIsoDate(),
        tolls: tollDrafts,
        companyExpenses: 0,
        driverExtraPayment: 0,
        notes: item.note || 'Importado da conferência de extrato DHL',
        ambiguityReason: !matchedDriver
          ? `Motorista "${item.driverMentionedName}" não localizado automaticamente. Selecione o motorista abaixo.`
          : item.km <= 0
          ? 'Quilometragem não constava no extrato; preencha o KM antes de confirmar.'
          : null,
        source: 'ia_texto',
      },
      ...prev,
    ]);
    setWorkspaceTab('manual');
    setAssistantMsg(
      `Rota de ${item.driverMentionedName} (${item.tripDate}) enviada para confirmação abaixo.`
    );
  };

  const updateDraft = (draftId: string, updater: (d: ParsedTripDraft) => ParsedTripDraft) => {
    setDrafts((prev) => prev.map((d) => (d.draftId === draftId ? updater(d) : d)));
  };

  const openManualDraft = (
    driver: Driver | null,
    kmValue = 100,
    categoryOverride?: string,
    extraPayOverride = 0,
    tripDateOverride?: string,
    withAgentOverride = true
  ) => {
    const todayDate = tripDateOverride || getLocalIsoDate();
    const chosenCat = categoryOverride || driver?.defaultVehicleCategory || 'VAN';
    const matchingVehicle = driver?.vehicles.find(
      (v) => v.category.toUpperCase() === chosenCat.toUpperCase()
    );
    const defAgent = defaultAgentForDraft;
    setDrafts((prev) => [
      ...prev,
      {
        draftId: makeId('manual'),
        driverMatchId: driver?.id ?? null,
        driverMatchedName: driver?.name ?? null,
        driverMentionedName: driver?.name ?? '',
        needsDriverClarification: !driver,
        vehicleCategory: chosenCat,
        vehiclePlate: matchingVehicle?.plate || driver?.defaultPlate || '',
        needsVehicleClarification: Boolean(driver && driver.vehicles.length > 1 && !categoryOverride),
        clientId: defaultClientForDraft?.id ?? '',
        clientName: defaultClientForDraft?.name ?? defaultClientLabel,
        agentId: withAgentOverride ? defAgent?.id ?? '' : '__none__',
        agentName: withAgentOverride ? defAgent?.name ?? '' : '',
        agentCommissionAmount: withAgentOverride
          ? resolveDefaultAgentCommission(chosenCat, settings?.agentCommissionByCategory)
          : 0,
        agentCommissionManual: false,
        km: kmValue,
        tripDate: todayDate,
        tolls: [],
        companyExpenses: 0,
        driverExtraPayment: Math.max(0, Number(extraPayOverride || 0)),
        notes: '',
        ambiguityReason:
          driver && driver.vehicles.length > 1 && !categoryOverride
            ? `${driver.name} possui ${driver.vehicles.length} veículos cadastrados. Confirme qual foi usado.`
            : null,
        source: 'manual',
      },
    ]);
  };

  const handleConfirmSaveDraft = async (draft: ParsedTripDraft): Promise<boolean> => {
    if (!canEdit) {
      setErrorMsg('Seu perfil é apenas visualizador.');
      return false;
    }
    const driver = activeDrivers.find((d) => d.id === draft.driverMatchId);
    if (!driver) {
      setErrorMsg('Selecione um motorista cadastrado antes de confirmar.');
      return false;
    }
    if (!draft.vehiclePlate || !draft.vehicleCategory) {
      setErrorMsg('Informe o veículo e a placa utilizados nesta viagem.');
      return false;
    }
    if (!draft.km || draft.km <= 0) {
      setErrorMsg('Informe uma quilometragem válida.');
      return false;
    }

    const client = activeClients.find((c) => c.id === draft.clientId) ?? null;
    const agent =
      draft.agentId && draft.agentId !== '__none__'
        ? activeAgents.find((a) => a.id === draft.agentId) ?? null
        : null;
    const agentComm =
      draft.agentId === '__none__' ? 0 : Math.max(0, Number(draft.agentCommissionAmount ?? 0));

    setSavingId(draft.draftId);
    setErrorMsg(null);
    try {
      const customOverride = draft.useCustomNegotiated
        ? {
            clientBilling: Number(draft.customClientBilling || 0),
            aggregatePayment: Number(draft.customAggregatePayment || 0),
          }
        : null;

      const res = await createTripWithTolls({
        user,
        authorizedUids,
        settings,
        pricingConfig,
        driver,
        vehicleCategory: draft.vehicleCategory,
        vehiclePlate: draft.vehiclePlate,
        client,
        clientName: client?.name || draft.clientName || undefined,
        agent,
        agentCommissionAmount: agentComm,
        km: draft.km,
        tripDate: draft.tripDate,
        tolls: draft.tolls,
        companyExpenses: draft.companyExpenses,
        driverExtraPayment: draft.driverExtraPayment ?? 0,
        bonusOverride: draft.bonusDisabled ? null : undefined,
        customOverride,
        notes: draft.notes,
        source: draft.source,
      });

      setDrafts((prev) => prev.filter((d) => d.draftId !== draft.draftId));
      onTripSaved(`Viagem ${res.tripNumber} (${driver.name}, ${draft.km} km) salva com sucesso.`);
      if (drafts.length <= 1) {
        setAssistantMsg(null);
      }
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar viagem.');
      return false;
    } finally {
      setSavingId(null);
    }
  };

  const readyDrafts = useMemo(() => {
    return drafts.filter((d) => {
      const drv = activeDrivers.find((x) => x.id === d.driverMatchId);
      if (!drv || !d.vehiclePlate || d.needsVehicleClarification) return false;
      const customOverride = d.useCustomNegotiated
        ? {
            clientBilling: Number(d.customClientBilling || 0),
            aggregatePayment: Number(d.customAggregatePayment || 0),
          }
        : null;
      const calc = calculateTripFinancials({
        km: d.km,
        vehicleCategory: d.vehicleCategory,
        tripDate: d.tripDate,
        clientId: d.clientId || undefined,
        bonusOverride: d.bonusDisabled ? null : undefined,
        pricingConfig,
        customOverride,
      });
      return !calc.outOfRange;
    });
  }, [drafts, activeDrivers, pricingConfig]);

  const handleConfirmAllReady = async () => {
    if (!canEdit || readyDrafts.length === 0) return;
    setSavingAll(true);
    setErrorMsg(null);
    let savedCount = 0;
    try {
      for (const draft of readyDrafts) {
        const driver = activeDrivers.find((d) => d.id === draft.driverMatchId);
        if (!driver) continue;
        const client = activeClients.find((c) => c.id === draft.clientId) ?? null;
        const agent =
          draft.agentId && draft.agentId !== '__none__'
            ? activeAgents.find((a) => a.id === draft.agentId) ?? null
            : null;
        const agentComm =
          draft.agentId === '__none__' ? 0 : Math.max(0, Number(draft.agentCommissionAmount ?? 0));
        const customOverride = draft.useCustomNegotiated
          ? {
              clientBilling: Number(draft.customClientBilling || 0),
              aggregatePayment: Number(draft.customAggregatePayment || 0),
            }
          : null;
        await createTripWithTolls({
          user,
          authorizedUids,
          settings,
          pricingConfig,
          driver,
          vehicleCategory: draft.vehicleCategory,
          vehiclePlate: draft.vehiclePlate,
          client,
          clientName: client?.name || draft.clientName || undefined,
          agent,
          agentCommissionAmount: agentComm,
          km: draft.km,
          tripDate: draft.tripDate,
          tolls: draft.tolls,
          companyExpenses: draft.companyExpenses,
          driverExtraPayment: draft.driverExtraPayment ?? 0,
          bonusOverride: draft.bonusDisabled ? null : undefined,
          customOverride,
          notes: draft.notes,
          source: draft.source,
        });
        savedCount++;
        setDrafts((prev) => prev.filter((d) => d.draftId !== draft.draftId));
      }
      if (savedCount > 0) {
        onTripSaved(`${savedCount} viagens confirmadas e lançadas com sucesso.`);
        if (readyDrafts.length === drafts.length) {
          setAssistantMsg(null);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar viagens em lote.');
    } finally {
      setSavingAll(false);
    }
  };

  const recentTrips = useMemo(() => trips.slice(0, 6), [trips]);
  const [confirmDeleteTripId, setConfirmDeleteTripId] = useState<string | null>(null);
  const [deletingTripId, setDeletingTripId] = useState<string | null>(null);

  const handleDeleteRecentTrip = async (trip: Trip) => {
    setDeletingTripId(trip.id);
    try {
      const tripTolls = tolls.filter((t) => t.tripId === trip.id);
      await deleteTripWithTollsAdmin({ user, authorizedUids, trip, tripTolls });
      onTripSaved(`Viagem ${trip.tripNumber} excluída.`);
      setConfirmDeleteTripId(null);
    } catch (err) {
      onTripSaved(err instanceof Error ? err.message : 'Erro ao excluir viagem.');
    } finally {
      setDeletingTripId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Main AI Operational Command Center */}
      <section className="ios-card p-6 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#636366] dark:text-[#AEAEB2]">
              <span>Hoje</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{todaySummary.count} viagens</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{todaySummary.km.toLocaleString('pt-BR')} km</span>
              <span aria-hidden="true">·</span>
              <span
                className={`font-mono font-semibold ${
                  todaySummary.profit >= 0
                    ? 'text-[#15803D] dark:text-[#30D158]'
                    : 'text-[#D92D20] dark:text-[#FF453A]'
                }`}
              >
                Lucro {formatBRL(todaySummary.profit)}
              </span>
            </div>
            <h1 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-[#1D1D1F] dark:text-white sm:text-[28px]">
              Central Operacional de Viagens
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-[#636366] dark:text-[#AEAEB2]">
              Lançamento manual direto com cálculo automático pelas tabelas oficiais, além de leitura de romaneios, consultor financeiro e conferência DHL por IA.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSimulator((s) => !s)}
              className={showSimulator ? 'ios-btn-primary' : 'ios-btn-secondary'}
            >
              <Calculator className="h-4 w-4" />
              Simular Tabela
            </button>
            {activeDrivers.length === 0 && canEdit && (
              <button
                type="button"
                onClick={onOpenDriverModal}
                className="ios-btn-secondary text-[#007AFF] dark:text-[#0A84FF]"
              >
                <UserPlus className="h-4 w-4" />
                Cadastrar 1º Motorista
              </button>
            )}
            {canEdit && (
              <>
                <input
                  ref={romaneioInputRef}
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,.pdf,.csv,.txt"
                  onChange={handleRomaneioUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isParsingRomaneio}
                  onClick={() => romaneioInputRef.current?.click()}
                  className="ios-btn-secondary"
                  title="Ler foto, PDF ou CSV de romaneio/manifesto com IA"
                >
                  {isParsingRomaneio ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#007AFF] dark:text-[#0A84FF]" />
                  ) : (
                    <FileUp className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  )}
                  {isParsingRomaneio ? 'Lendo Romaneio...' : 'Importar Romaneio'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Workspace Mode Switcher */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
          <div className="ios-segmented">
            <button
              type="button"
              onClick={() => setWorkspaceTab('manual')}
              className={`ios-segmented-item whitespace-nowrap shrink-0 ${
                workspaceTab === 'manual' ? 'ios-segmented-active' : 'ios-segmented-idle'
              }`}
            >
              Lançamento Manual
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceTab('copilot')}
              className={`ios-segmented-item whitespace-nowrap shrink-0 ${
                workspaceTab === 'copilot' ? 'ios-segmented-active' : 'ios-segmented-idle'
              }`}
            >
              Consultor Financeiro IA
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceTab('conferencia')}
              className={`ios-segmented-item whitespace-nowrap shrink-0 ${
                workspaceTab === 'conferencia' ? 'ios-segmented-active' : 'ios-segmented-idle'
              }`}
            >
              Conferência DHL & Auditoria
              {tripAuditFindings.length > 0 ? ` (${tripAuditFindings.length})` : ''}
            </button>
          </div>
        </div>

        {/* Instant Route Quote Simulator (Inset Surface) */}
        {showSimulator && (
          <div className="mt-5 rounded-[16px] bg-[#F2F2F7] p-4 dark:bg-[#2C2C2E]">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Categoria
                  </label>
                  <select
                    value={simCategory}
                    onChange={(e) => setSimCategory(e.target.value)}
                    className="ios-input mt-1 bg-white py-2 text-xs font-semibold dark:bg-[#1C1C1E]"
                  >
                    {(activeCategories.length
                      ? activeCategories
                      : ['VAN', 'HR', 'VUC', 'MÉDIO 3/4']
                    ).map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Quilometragem (km)
                  </label>
                  <input
                    type="number"
                    min={0.1}
                    max={5000}
                    step="any"
                    value={simKm || ''}
                    onChange={(e) => setSimKm(Number(e.target.value))}
                    className="ios-input mt-1 w-28 bg-white py-2 font-mono text-xs font-semibold dark:bg-[#1C1C1E]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data da Rota
                  </label>
                  <input
                    type="date"
                    value={simDate}
                    onChange={(e) => setSimDate(e.target.value)}
                    className="ios-input mt-1 bg-white py-2 font-mono text-xs font-semibold dark:bg-[#1C1C1E]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Adicional Agregado (R$)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={simExtraPay || ''}
                    placeholder="0,00"
                    onChange={(e) => setSimExtraPay(Math.max(0, Number(e.target.value) || 0))}
                    className="ios-input mt-1 w-32 bg-white py-2 font-mono text-xs font-semibold dark:bg-[#1C1C1E]"
                  />
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 pb-2 text-xs font-semibold text-[#1D1D1F] dark:text-white">
                  <input
                    type="checkbox"
                    checked={simWithAgent}
                    onChange={(e) => setSimWithAgent(e.target.checked)}
                    className="h-4 w-4 accent-[#007AFF]"
                  />
                  Comissão Agenc. ({formatBRL(resolveDefaultAgentCommission(simCategory, settings?.agentCommissionByCategory))})
                </label>
              </div>

              {simCalc.outOfRange ? (
                <p className="text-xs font-medium text-[#B45309] dark:text-[#FF9F0A]">
                  {simCalc.errorMessage}
                </p>
              ) : (
                <div className="flex flex-wrap items-center gap-5 text-xs">
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">
                      Cliente ({simCalc.clientBracketLabel})
                    </span>
                    <p className="font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(simCalc.clientBilling)}
                    </p>
                    {simCalc.clientBonusAmount > 0 && (
                      <p className="font-mono text-[10px] text-[#007AFF] dark:text-[#0A84FF]">
                        {formatBRL(simCalc.baseClientBilling)} + {formatBRL(simCalc.clientBonusAmount)} bonif.
                      </p>
                    )}
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">
                      Agregado ({simCalc.aggregateBracketLabel})
                    </span>
                    <p className="font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(simCalc.aggregatePayment)}
                    </p>
                    {(simCalc.driverBonusAmount > 0 || simExtraPay > 0) && (
                      <p className="font-mono text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                        {formatBRL(simCalc.baseAggregatePayment)}
                        {simCalc.driverBonusAmount > 0
                          ? ` + ${formatBRL(simCalc.driverBonusAmount)} bonif.`
                          : ''}
                        {simExtraPay > 0 ? ` + ${formatBRL(simExtraPay)} adic.` : ''}
                      </p>
                    )}
                  </div>
                  {simWithAgent && (
                    <div>
                      <span className="text-[#636366] dark:text-[#AEAEB2]">Agenciador</span>
                      <p className="font-mono text-sm font-bold text-[#B45309] dark:text-[#FF9F0A]">
                        -{formatBRL(simCalc.agentCommissionAmount)}
                      </p>
                    </div>
                  )}
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">
                      Lucro da Empresa (Res. Final)
                    </span>
                    <p
                      className={`font-mono text-sm font-bold ${
                        simCalc.netResult > 0
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : simCalc.netResult < 0
                          ? 'text-[#D92D20] dark:text-[#FF453A]'
                          : 'text-[#B45309] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {formatBRL(simCalc.netResult)}
                    </p>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() =>
                        openManualDraft(
                          activeDrivers[0] ?? null,
                          simKm,
                          simCategory,
                          simExtraPay,
                          simDate,
                          simWithAgent
                        )
                      }
                      className="ios-btn-primary"
                    >
                      Usar no Lançamento
                    </button>
                  )}
                </div>
              )}
            </div>
            {(pricingConfig.bonusCampaigns ?? []).some(
              (c) => c.active && c.endDate >= getLocalIsoDate()
            ) && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.06] pt-2.5 text-[11px] dark:border-white/[0.08]">
                <span className="text-[#007AFF] dark:text-[#0A84FF]">
                  {simCalc.clientBonusAmount > 0 || simCalc.driverBonusAmount > 0
                    ? `Bonificação ativa aplicada nesta data (${simCalc.appliedBonusLabel}): Cliente +${formatBRL(
                        simCalc.clientBonusAmount
                      )} → Motorista +${formatBRL(simCalc.driverBonusAmount)}.`
                    : (() => {
                        const upcoming = (pricingConfig.bonusCampaigns ?? []).find(
                          (c) => c.active && c.endDate >= getLocalIsoDate()
                        );
                        return upcoming
                          ? `Campanha programada: ${upcoming.name} (+${formatBRL(
                              upcoming.driverBonusAmount
                            )} por rota de ${upcoming.startDate.split('-').reverse().join('/')} a ${upcoming.endDate
                              .split('-')
                              .reverse()
                              .join('/')}).`
                          : '';
                      })()}
                </span>
                {simCalc.clientBonusAmount === 0 &&
                  simCalc.driverBonusAmount === 0 &&
                  (() => {
                    const upcoming = (pricingConfig.bonusCampaigns ?? []).find(
                      (c) => c.active && c.endDate >= getLocalIsoDate()
                    );
                    if (!upcoming) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => setSimDate(upcoming.startDate)}
                        className="font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                      >
                        Simular com data da bonificação ({upcoming.startDate.split('-').reverse().join('/')})
                      </button>
                    );
                  })()}
              </div>
            )}
          </div>
        )}

        {/* TAB 1: LANÇAMENTO MANUAL DIRETO */}
        {workspaceTab === 'manual' && (
          <div className="mt-5 space-y-5">
            {!canEdit ? (
              <p className="rounded-[14px] bg-[#F2F2F7] px-4 py-6 text-center text-xs text-[#636366] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                Seu perfil atual é apenas visualizador. Solicite perfil de Operador ou Administrador para lançar viagens.
              </p>
            ) : activeDrivers.length === 0 ? (
              <div className="rounded-[14px] bg-[#F2F2F7] px-5 py-6 text-center dark:bg-[#2C2C2E]">
                <p className="text-sm font-semibold text-[#1D1D1F] dark:text-white">
                  Cadastre o primeiro motorista para lançar viagens
                </p>
                <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Com o motorista e veículo cadastrados, o lançamento manual calcula automaticamente frete, pedágio, comissão e lucro final.
                </p>
                <button
                  type="button"
                  onClick={onOpenDriverModal}
                  className="ios-btn-primary mt-4"
                >
                  <UserPlus className="h-4 w-4" />
                  Cadastrar 1º Motorista
                </button>
              </div>
            ) : (
              <form onSubmit={handleQuickSaveTrip} className="space-y-4">
                {/* Quick Driver Pick Chips */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
                    Motoristas rápidos:
                  </span>
                  {activeDrivers.slice(0, 8).map((drv) => {
                    const selected = quickDriverId === drv.id;
                    return (
                      <button
                        key={drv.id}
                        type="button"
                        onClick={() => {
                          handleSelectQuickDriver(drv.id);
                          quickKmInputRef.current?.focus();
                        }}
                        className={`rounded-[10px] px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          selected
                            ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                            : 'bg-[#F2F2F7] text-[#1D1D1F] hover:bg-[#007AFF]/12 hover:text-[#007AFF] dark:bg-[#2C2C2E] dark:text-[#F5F5F7] dark:hover:bg-[#0A84FF]/20 dark:hover:text-[#0A84FF]'
                        }`}
                      >
                        {drv.name} · {drv.defaultVehicleCategory}
                      </button>
                    );
                  })}
                </div>

                {/* Primary Entry Row */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Motorista *
                    </label>
                    <select
                      required
                      value={quickDriverId}
                      onChange={(e) => handleSelectQuickDriver(e.target.value)}
                      className="ios-input mt-1 w-full py-2 text-xs font-medium"
                    >
                      <option value="">Selecionar motorista...</option>
                      {activeDrivers.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Veículo / Placa *
                    </label>
                    {quickSelectedDriver && quickSelectedDriver.vehicles.length > 0 ? (
                      <select
                        value={quickVehicleKey}
                        onChange={(e) => {
                          setQuickVehicleKey(e.target.value);
                          const [newCat] = e.target.value.split('|');
                          if (!quickAgentManual && quickAgentId !== '__none__' && newCat) {
                            setQuickAgentComm(
                              resolveDefaultAgentCommission(
                                newCat,
                                settings?.agentCommissionByCategory
                              )
                            );
                          }
                        }}
                        className="ios-input mt-1 w-full py-2 text-xs font-medium"
                      >
                        {quickSelectedDriver.vehicles.map((v) => (
                          <option key={v.id} value={`${v.category}|${v.plate}`}>
                            {v.category} · {v.plate} {v.model ? `(${v.model})` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        readOnly
                        value={quickPlate ? `${quickCategory} · ${quickPlate}` : 'Selecione o motorista'}
                        className="ios-input mt-1 w-full py-2 text-xs opacity-75"
                      />
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Quilometragem (km) *
                    </label>
                    <input
                      ref={quickKmInputRef}
                      type="number"
                      required
                      min={0.1}
                      max={5000}
                      step="any"
                      placeholder="Ex: 275"
                      value={quickKm}
                      onChange={(e) => setQuickKm(e.target.value)}
                      className="ios-input mt-1 w-full py-2 font-mono text-sm font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Cliente
                    </label>
                    <select
                      value={quickClientId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuickClientId(val);
                        const cli = activeClients.find((c) => c.id === val);
                        if (cli?.defaultTollRule) setQuickTollRule(cli.defaultTollRule);
                      }}
                      className="ios-input mt-1 w-full py-2 text-xs"
                    >
                      <option value="">{defaultClientLabel} (Padrão)</option>
                      <option value="__unlinked__">Sem cliente vinculado</option>
                      {activeClients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Data da Rota *
                    </label>
                    <input
                      type="date"
                      required
                      value={quickTripDate}
                      onChange={(e) => setQuickTripDate(e.target.value)}
                      className="ios-input mt-1 w-full py-2 font-mono text-xs"
                    />
                  </div>
                </div>

                {/* Secondary Financial Adjustments Row */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Agenciador
                    </label>
                    <select
                      value={quickAgentId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setQuickAgentId(val);
                        if (val === '__none__') {
                          setQuickAgentComm(0);
                        } else if (!quickAgentManual) {
                          setQuickAgentComm(
                            resolveDefaultAgentCommission(
                              quickCategory,
                              settings?.agentCommissionByCategory
                            )
                          );
                        }
                      }}
                      className="ios-input mt-1 w-full py-1.5 text-xs"
                    >
                      <option value="">Comissão padrão</option>
                      <option value="__none__">Sem agenciador</option>
                      {activeAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Comissão Agenc. (R$)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      disabled={quickAgentId === '__none__'}
                      value={quickAgentId === '__none__' ? 0 : quickAgentComm}
                      onChange={(e) => {
                        setQuickAgentComm(Math.max(0, Number(e.target.value) || 0));
                        setQuickAgentManual(true);
                      }}
                      className="ios-input mt-1 w-full py-1.5 font-mono text-xs disabled:opacity-50"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Pedágio Total (R$)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="0,00"
                      value={quickTollAmount}
                      onChange={(e) => setQuickTollAmount(e.target.value)}
                      className="ios-input mt-1 w-full py-1.5 font-mono text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Regra do Pedágio
                    </label>
                    <select
                      value={quickTollRule}
                      onChange={(e) => setQuickTollRule(e.target.value as TollReimbursementStatus)}
                      className="ios-input mt-1 w-full py-1.5 text-xs"
                    >
                      {TOLL_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Adicional Agregado (R$)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="0,00"
                      value={quickExtraPay}
                      onChange={(e) => setQuickExtraPay(e.target.value)}
                      className="ios-input mt-1 w-full py-1.5 font-mono text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Despesas Empresa (R$)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="0,00"
                      value={quickExpenses}
                      onChange={(e) => setQuickExpenses(e.target.value)}
                      className="ios-input mt-1 w-full py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>

                {/* Live Financial Calculation Strip + Actions */}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-[16px] bg-[#F2F2F7] p-4 dark:bg-[#2C2C2E]">
                  {quickKmNumber <= 0 ? (
                    <span className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                      Informe a quilometragem (km) acima para visualizar faturamento, repasse ao agregado e lucro líquido em tempo real.
                    </span>
                  ) : quickCalc.outOfRange ? (
                    <span className="text-xs font-medium text-[#B45309] dark:text-[#FF9F0A]">
                      {quickCalc.errorMessage} Use "Adicionar em Rascunhos" para informar valor combinado.
                    </span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-5 text-xs">
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">
                          Cliente ({quickCalc.clientBracketLabel})
                        </span>
                        <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                          {formatBRL(quickCalc.clientBilling)}
                        </p>
                      </div>
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">
                          Agregado ({quickCalc.aggregateBracketLabel})
                        </span>
                        <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                          {formatBRL(quickCalc.aggregatePayment)}
                        </p>
                      </div>
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">Agenciador</span>
                        <p className="font-mono font-bold text-[#B45309] dark:text-[#FF9F0A]">
                          -{formatBRL(quickCalc.agentCommissionAmount)}
                        </p>
                      </div>
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">
                          Lucro Final (Res.)
                        </span>
                        <p
                          className={`font-mono text-sm font-bold ${
                            quickCalc.netResult > 0
                              ? 'text-[#15803D] dark:text-[#30D158]'
                              : 'text-[#D92D20] dark:text-[#FF453A]'
                          }`}
                        >
                          {formatBRL(quickCalc.netResult)}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={quickNotes}
                      onChange={(e) => setQuickNotes(e.target.value)}
                      placeholder="Obs. opcional (DT / destino)"
                      className="ios-input w-48 bg-white py-2 text-xs dark:bg-[#1C1C1E]"
                    />
                    <button
                      type="button"
                      onClick={handlePushQuickToDraft}
                      className="ios-btn-secondary py-2 text-xs"
                      title="Enviar para lista de rascunhos caso queira adicionar várias praças de pedágio ou valor combinado"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Rascunho Detalhado
                    </button>
                    <button
                      type="submit"
                      disabled={savingQuick || !quickSelectedDriver || quickKmNumber <= 0 || quickCalc.outOfRange}
                      className="inline-flex items-center gap-2 rounded-[12px] bg-[#15803D] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#166534] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-[#248A3D] whitespace-nowrap shrink-0"
                    >
                      {savingQuick ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" />
                      )}
                      Confirmar e Lançar Viagem
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        )}

        {/* TAB 2: CONSULTOR FINANCEIRO IA */}
        {workspaceTab === 'copilot' && (
          <div className="mt-5 space-y-4">
            <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
              Faça perguntas em linguagem simples sobre faturamento, lucro por motorista, pedágios, comissões de agenciadores e contas a receber da DHL.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAskCopilot();
              }}
              className="ios-command-box flex flex-col gap-2 sm:flex-row sm:items-center"
            >
              <div className="relative flex-1">
                <input
                  type="text"
                  value={copilotQuestion}
                  onChange={(e) => setCopilotQuestion(e.target.value)}
                  placeholder="Ex: Qual motorista deu mais lucro este mês?"
                  disabled={copilotLoading}
                  className="w-full bg-transparent px-3.5 py-2.5 pr-9 text-sm text-[#1D1D1F] placeholder:text-[#8E8E93] focus:outline-none dark:text-white"
                />
                {copilotQuestion && (
                  <button
                    type="button"
                    onClick={() => setCopilotQuestion('')}
                    className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-black/[0.08] text-[#636366] dark:bg-white/[0.12] dark:text-[#AEAEB2]"
                    aria-label="Limpar pergunta"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={copilotLoading || !copilotQuestion.trim()}
                className="ios-btn-primary px-5 py-2.5 text-sm"
              >
                {copilotLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Perguntar
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
                Perguntas rápidas:
              </span>
              {COPILOT_SUGGESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={copilotLoading}
                  onClick={() => void handleAskCopilot(q)}
                  className="rounded-[10px] border border-black/[0.06] bg-white/80 px-2.5 py-1 text-xs text-[#3A3A3C] transition-colors hover:border-[#007AFF]/40 hover:text-[#007AFF] dark:border-white/[0.08] dark:bg-[#2C2C2E]/70 dark:text-[#AEAEB2] dark:hover:text-[#0A84FF]"
                >
                  {q}
                </button>
              ))}
            </div>

            {copilotError && (
              <div className="flex items-start gap-2 rounded-[14px] border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{copilotError}</span>
              </div>
            )}

            {copilotAnswer && (
              <div className="rounded-[16px] border border-[#007AFF]/20 bg-[#007AFF]/[0.06] p-5 dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.12]">
                <div className="flex items-center gap-2 text-xs font-bold text-[#007AFF] dark:text-[#0A84FF]">
                  <MessageSquareText className="h-4 w-4" />
                  Análise Financeira Baseada nos Seus Registros
                </div>
                <p className="mt-2.5 whitespace-pre-wrap text-sm leading-relaxed text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {copilotAnswer}
                </p>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: CONFERÊNCIA DHL & AUDITORIA */}
        {workspaceTab === 'conferencia' && (
          <div className="mt-5 space-y-6">
            {/* Deterministic Operational Audit */}
            <div className="rounded-[16px] bg-[#F2F2F7] p-4 dark:bg-[#2C2C2E]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-[#B45309] dark:text-[#FF9F0A]" />
                  <h2 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                    Auditoria Automática da Operação
                  </h2>
                </div>
                <span className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                  {tripAuditFindings.length === 0
                    ? '0 alertas detectados'
                    : `${tripAuditFindings.length} ponto(s) para revisão`}
                </span>
              </div>

              {tripAuditFindings.length === 0 ? (
                <p className="mt-2.5 flex items-center gap-2 text-xs font-medium text-[#15803D] dark:text-[#30D158]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  Nenhuma viagem duplicada, lucro negativo ou pedágio acima do padrão encontrado.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {tripAuditFindings.slice(0, 12).map((finding) => {
                    const targetTrip = trips.find((t) => t.id === finding.tripId);
                    return (
                      <div
                        key={finding.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-white px-3.5 py-2.5 text-xs dark:bg-[#1C1C1E]"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <AlertTriangle
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              finding.severity === 'critical'
                                ? 'text-[#D92D20] dark:text-[#FF453A]'
                                : 'text-[#B45309] dark:text-[#FF9F0A]'
                            }`}
                          />
                          <div className="min-w-0">
                            <p className="font-bold text-[#1D1D1F] dark:text-white">
                              {finding.title}
                            </p>
                            <p className="text-[#636366] dark:text-[#AEAEB2]">{finding.detail}</p>
                          </div>
                        </div>
                        {onEditTrip && targetTrip && (
                          <button
                            type="button"
                            onClick={() => onEditTrip(targetTrip)}
                            className="ios-btn-secondary px-3 py-1.5 text-xs whitespace-nowrap"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Revisar Viagem
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* AI DHL Statement Reconciliation */}
            <div className="space-y-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                    Conferência de Extrato / Fechamento DHL (IA)
                  </h2>
                  <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                    Envie o demonstrativo de pagamento ou planilha da DHL para localizar rotas esquecidas ou divergências de valor.
                  </p>
                </div>

                <input
                  ref={reconcileInputRef}
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,.pdf,.csv,.txt"
                  onChange={handleReconcileDhlUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={reconcileLoading}
                  onClick={() => reconcileInputRef.current?.click()}
                  className="ios-btn-primary"
                >
                  {reconcileLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FileCheck2 className="h-4 w-4" />
                  )}
                  {reconcileLoading ? 'Conferindo Extrato...' : 'Enviar Extrato DHL'}
                </button>
              </div>

              {reconcileError && (
                <div className="flex items-start gap-2 rounded-[12px] border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{reconcileError}</span>
                </div>
              )}

              {reconcileSummary && (
                <div className="rounded-[12px] border border-[#007AFF]/20 bg-[#007AFF]/[0.06] px-4 py-3 text-xs font-medium text-[#1D1D1F] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/15 dark:text-white">
                  {reconcileSummary}
                </div>
              )}

              {reconcileItems.length > 0 && (
                <div className="overflow-x-auto rounded-[14px] border border-black/[0.06] dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] bg-[#F2F2F7] text-[#636366] dark:border-white/[0.08] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                        <th className="px-4 py-2.5">Data</th>
                        <th className="px-3 py-2.5">Motorista / Placa</th>
                        <th className="px-3 py-2.5 text-right">KM</th>
                        <th className="px-3 py-2.5 text-right">Extrato DHL</th>
                        <th className="px-3 py-2.5 text-right">Sistema</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                      {reconcileItems.map((it, i) => (
                        <tr key={`${it.tripDate}_${i}`}>
                          <td className="px-4 py-2.5 font-mono">{it.tripDate}</td>
                          <td className="px-3 py-2.5">
                            <span className="font-semibold text-[#1D1D1F] dark:text-white">
                              {it.driverMentionedName}
                            </span>
                            {it.vehiclePlate && (
                              <span className="ml-1.5 font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                                ({it.vehiclePlate})
                              </span>
                            )}
                            {it.note && (
                              <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                                {it.note}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono">
                            {it.km > 0 ? `${it.km} km` : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold">
                            {formatBRL(it.statementAmount)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono">
                            {it.systemAmount !== null ? formatBRL(it.systemAmount) : '—'}
                          </td>
                          <td className="px-3 py-2.5 font-semibold">
                            {it.status === 'conferido' ? (
                              <span className="text-[#15803D] dark:text-[#30D158]">
                                Conferido {it.matchedTripNumber ? `(${it.matchedTripNumber})` : ''}
                              </span>
                            ) : it.status === 'divergente' ? (
                              <span className="text-[#B45309] dark:text-[#FF9F0A]">
                                Divergente {it.matchedTripNumber ? `(${it.matchedTripNumber})` : ''}
                              </span>
                            ) : (
                              <span className="text-[#D92D20] dark:text-[#FF453A]">
                                Não Lançada
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            {it.status === 'nao_lancada' && canEdit && (
                              <button
                                type="button"
                                onClick={() => handleCreateDraftFromReconcile(it)}
                                className="ios-btn-secondary px-2.5 py-1 text-[11px]"
                              >
                                <Plus className="h-3 w-3" />
                                Criar Rascunho
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mt-4 flex items-start gap-2.5 rounded-[14px] border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {assistantMsg && (
          <div className="mt-4 flex items-start gap-2.5 rounded-[14px] border border-[#007AFF]/20 bg-[#007AFF]/8 px-4 py-3 text-sm text-[#1D1D1F] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/15 dark:text-white">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
            <span>{assistantMsg}</span>
          </div>
        )}
      </section>

      {/* Confirmation Summary Cards */}
      {drafts.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
              Resumo para Confirmação ({drafts.length}{' '}
              {drafts.length === 1 ? 'viagem' : 'viagens'})
            </h2>
            <div className="flex items-center gap-3">
              {readyDrafts.length > 1 && canEdit && (
                <button
                  type="button"
                  disabled={savingAll}
                  onClick={handleConfirmAllReady}
                  className="inline-flex items-center gap-1.5 rounded-[12px] bg-[#15803D] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#166534] disabled:opacity-50 dark:bg-[#248A3D] whitespace-nowrap shrink-0"
                >
                  {savingAll ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCheck className="h-3.5 w-3.5" />
                  )}
                  Confirmar Todas Prontas ({readyDrafts.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setDrafts([])}
                className="text-xs font-semibold text-[#636366] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:text-white"
              >
                Descartar rascunhos
              </button>
            </div>
          </div>

          {drafts.map((draft, idx) => {
            const selectedDriver = activeDrivers.find((d) => d.id === draft.driverMatchId);
            const tableCheck = calculateTripFinancials({
              km: draft.km,
              vehicleCategory: draft.vehicleCategory,
              tripDate: draft.tripDate,
              clientId: draft.clientId || undefined,
              pricingConfig,
            });
            const eligibleBonus = resolveTripBonus({
              tripDate: draft.tripDate,
              clientId: draft.clientId || undefined,
              pricingConfig,
            });
            const customOverride = draft.useCustomNegotiated
              ? {
                  clientBilling: Number(draft.customClientBilling || 0),
                  aggregatePayment: Number(draft.customAggregatePayment || 0),
                }
              : null;
            const draftAgentComm =
              draft.agentId === '__none__'
                ? 0
                : Math.max(
                    0,
                    Number(
                      draft.agentCommissionAmount ??
                        resolveDefaultAgentCommission(
                          draft.vehicleCategory,
                          settings?.agentCommissionByCategory
                        )
                    )
                  );
            const calc = calculateTripFinancials({
              km: draft.km,
              vehicleCategory: draft.vehicleCategory,
              tripDate: draft.tripDate,
              clientId: draft.clientId || undefined,
              tolls: draft.tolls.map((t) => ({
                amount: t.amount,
                reimbursementStatus: t.reimbursementStatus,
              })),
              companyExpenses: draft.companyExpenses,
              driverExtraPayment: draft.driverExtraPayment ?? 0,
              agentCommissionAmount: draftAgentComm,
              bonusOverride: draft.bonusDisabled ? null : undefined,
              pricingConfig,
              customOverride,
            });
            const hasBlocker =
              !selectedDriver ||
              !draft.vehiclePlate ||
              calc.outOfRange ||
              draft.needsVehicleClarification;

            return (
              <div key={draft.draftId} className="ios-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
                  <div>
                    <p className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Pré-lançamento #{idx + 1} ·{' '}
                      {draft.source === 'ia_texto'
                        ? 'Leitura IA (Romaneio / Conferência)'
                        : 'Manual'}{' '}
                      · Aguardando confirmação
                    </p>
                    <h3 className="mt-0.5 font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                      {selectedDriver
                        ? `${selectedDriver.name} — ${draft.vehicleCategory} (${draft.vehiclePlate || 'Sem placa'})`
                        : `Motorista citado: "${draft.driverMentionedName || 'Não identificado'}"`}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2">
                    {!selectedDriver && canEdit && (
                      <button
                        type="button"
                        onClick={onOpenDriverModal}
                        className="ios-btn-secondary text-[#007AFF] dark:text-[#0A84FF]"
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        Cadastrar Motorista
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setDrafts((prev) => prev.filter((d) => d.draftId !== draft.draftId))
                      }
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
                      aria-label="Remover rascunho"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {(draft.ambiguityReason ||
                  !selectedDriver ||
                  draft.needsVehicleClarification ||
                  calc.outOfRange) && (
                  <div className="mt-4 rounded-[12px] border border-amber-300/60 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-200">
                    {draft.ambiguityReason ||
                      calc.errorMessage ||
                      (!selectedDriver
                        ? 'Motorista não encontrado no cadastro. Selecione abaixo ou cadastre um novo motorista.'
                        : 'Confirme qual veículo do motorista foi utilizado.')}
                  </div>
                )}

                {tableCheck.outOfRange && draft.km > 0 && (
                  <div className="mt-4 rounded-[14px] bg-[#F2F2F7] p-4 dark:bg-[#2C2C2E]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-[#1D1D1F] dark:text-white">
                          Valor Combinado Fora da Tabela ({draft.km} km)
                        </p>
                        <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                          Como esta quilometragem/categoria não possui faixa cadastrada, informe o frete combinado (ou cadastre novas faixas em Administração).
                        </p>
                      </div>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                        <input
                          type="checkbox"
                          checked={Boolean(draft.useCustomNegotiated)}
                          onChange={(e) =>
                            updateDraft(draft.draftId, (cur) => ({
                              ...cur,
                              useCustomNegotiated: e.target.checked,
                              customClientBilling: cur.customClientBilling ?? 0,
                              customAggregatePayment: cur.customAggregatePayment ?? 0,
                            }))
                          }
                          className="h-4 w-4 accent-[#007AFF]"
                        />
                        Informar valor combinado
                      </label>
                    </div>

                    {draft.useCustomNegotiated && (
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                            Valor Cliente Combinado (R$)
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={draft.customClientBilling ?? 0}
                            onChange={(e) =>
                              updateDraft(draft.draftId, (cur) => ({
                                ...cur,
                                customClientBilling: Number(e.target.value),
                              }))
                            }
                            className="ios-input mt-1 w-full bg-white py-1.5 font-mono text-xs dark:bg-[#1C1C1E]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                            Valor Agregado Combinado (R$)
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={draft.customAggregatePayment ?? 0}
                            onChange={(e) =>
                              updateDraft(draft.draftId, (cur) => ({
                                ...cur,
                                customAggregatePayment: Number(e.target.value),
                              }))
                            }
                            className="ios-input mt-1 w-full bg-white py-1.5 font-mono text-xs dark:bg-[#1C1C1E]"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Editable confirmation fields */}
                <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Motorista *
                    </label>
                    <select
                      value={draft.driverMatchId ?? ''}
                      onChange={(e) => {
                        const drv = activeDrivers.find((d) => d.id === e.target.value);
                        updateDraft(draft.draftId, (cur) => {
                          const nextCat = drv?.defaultVehicleCategory ?? cur.vehicleCategory;
                          return {
                            ...cur,
                            driverMatchId: drv?.id ?? null,
                            driverMatchedName: drv?.name ?? null,
                            needsDriverClarification: !drv,
                            vehicleCategory: nextCat,
                            vehiclePlate: drv?.defaultPlate ?? '',
                            needsVehicleClarification: (drv?.vehicles.length ?? 0) > 1,
                            agentCommissionAmount:
                              !cur.agentCommissionManual && cur.agentId !== '__none__'
                                ? resolveDefaultAgentCommission(
                                    nextCat,
                                    settings?.agentCommissionByCategory
                                  )
                                : cur.agentCommissionAmount,
                            ambiguityReason:
                              (drv?.vehicles.length ?? 0) > 1
                                ? `${drv?.name} possui ${drv?.vehicles.length} veículos. Confirme qual foi usado.`
                                : null,
                          };
                        });
                      }}
                      className="ios-input mt-1.5 w-full py-2"
                    >
                      <option value="">Selecionar motorista...</option>
                      {activeDrivers.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Veículo / Placa *
                    </label>
                    {selectedDriver && selectedDriver.vehicles.length > 0 ? (
                      <select
                        value={`${draft.vehicleCategory}|${draft.vehiclePlate}`}
                        onChange={(e) => {
                          const [cat, plate] = e.target.value.split('|');
                          updateDraft(draft.draftId, (cur) => ({
                            ...cur,
                            vehicleCategory: cat,
                            vehiclePlate: plate,
                            needsVehicleClarification: false,
                            ambiguityReason: null,
                            agentCommissionAmount:
                              !cur.agentCommissionManual && cur.agentId !== '__none__'
                                ? resolveDefaultAgentCommission(
                                    cat,
                                    settings?.agentCommissionByCategory
                                  )
                                : cur.agentCommissionAmount,
                          }));
                        }}
                        className="ios-input mt-1.5 w-full py-2"
                      >
                        {selectedDriver.vehicles.map((v) => (
                          <option key={v.id} value={`${v.category}|${v.plate}`}>
                            {v.category} · {v.plate} {v.model ? `(${v.model})` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={draft.vehiclePlate}
                        onChange={(e) =>
                          updateDraft(draft.draftId, (cur) => ({
                            ...cur,
                            vehiclePlate: e.target.value.toUpperCase(),
                          }))
                        }
                        placeholder="Placa"
                        className="ios-input mt-1.5 w-full py-2"
                      />
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Quilometragem (km) *
                    </label>
                    <input
                      type="number"
                      min={0.1}
                      max={5000}
                      step="any"
                      value={draft.km || ''}
                      onChange={(e) =>
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          km: Number(e.target.value),
                        }))
                      }
                      className="ios-input mt-1.5 w-full py-2 font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Cliente (opcional)
                    </label>
                      <select
                        value={draft.clientId || (!draft.clientName ? '__unlinked__' : '')}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__unlinked__') {
                            updateDraft(draft.draftId, (cur) => ({
                              ...cur,
                              clientId: '',
                              clientName: '',
                            }));
                            return;
                          }
                          const cli = activeClients.find((c) => c.id === val);
                          updateDraft(draft.draftId, (cur) => ({
                            ...cur,
                            clientId: cli?.id ?? '',
                            clientName: cli?.name ?? defaultClientLabel,
                            tolls: cur.tolls.map((t) => ({
                              ...t,
                              reimbursementStatus: cli?.defaultTollRule ?? t.reimbursementStatus,
                            })),
                          }));
                        }}
                        className="ios-input mt-1.5 w-full py-2"
                      >
                        <option value="">{defaultClientLabel} (Cliente Padrão)</option>
                        <option value="__unlinked__">Sem cliente vinculado</option>
                        {activeClients.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Data da Viagem
                    </label>
                    <input
                      type="date"
                      value={draft.tripDate}
                      onChange={(e) =>
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          tripDate: e.target.value,
                        }))
                      }
                      className="ios-input mt-1.5 w-full py-2 font-mono"
                    />
                  </div>
                </div>

                {(eligibleBonus.clientBonusAmount > 0 || eligibleBonus.driverBonusAmount > 0) && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[#007AFF]/20 bg-[#007AFF]/[0.06] px-4 py-2.5 text-xs dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.14]">
                    <div>
                      <span className="font-bold text-[#007AFF] dark:text-[#0A84FF]">
                        {draft.bonusDisabled
                          ? 'Bonificação do período desativada nesta rota'
                          : `Bonificação do período aplicada (${eligibleBonus.label})`}
                      </span>
                      <span className="ml-2 text-[#3A3A3C] dark:text-[#EBEBF5]/85">
                        Cliente +{formatBRL(eligibleBonus.clientBonusAmount)} → Motorista +
                        {formatBRL(eligibleBonus.driverBonusAmount)}
                      </span>
                    </div>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-[#1D1D1F] dark:text-white">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.bonusDisabled)}
                        onChange={(e) =>
                          updateDraft(draft.draftId, (cur) => ({
                            ...cur,
                            bonusDisabled: e.target.checked,
                          }))
                        }
                        className="h-3.5 w-3.5 accent-[#007AFF]"
                      />
                      Desativar nesta rota
                    </label>
                  </div>
                )}

                {/* Official Cross-Table Financial Breakdown */}
                <div className="mt-5 grid grid-cols-2 gap-4 rounded-[16px] bg-[#F2F2F7]/85 p-4 sm:grid-cols-4 lg:grid-cols-8 dark:bg-[#2C2C2E]/80">
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Faixa Cliente ({calc.clientBracketLabel})
                    </p>
                    <p className="mt-1 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(calc.clientBilling)}
                    </p>
                    {calc.clientBonusAmount > 0 && (
                      <p className="font-mono text-[10px] font-medium text-[#007AFF] dark:text-[#0A84FF]">
                        Tab. {formatBRL(calc.baseClientBilling)} + {formatBRL(calc.clientBonusAmount)} bonif.
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Faixa Agregado ({calc.aggregateBracketLabel})
                    </p>
                    <p className="mt-1 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(calc.aggregatePayment)}
                    </p>
                    {(calc.driverBonusAmount > 0 || calc.driverExtraPayment > 0) && (
                      <p className="font-mono text-[10px] font-medium text-[#B45309] dark:text-[#FF9F0A]">
                        Tab. {formatBRL(calc.baseAggregatePayment)}
                        {calc.driverBonusAmount > 0
                          ? ` + ${formatBRL(calc.driverBonusAmount)} bonif.`
                          : ''}
                        {calc.driverExtraPayment > 0
                          ? ` + ${formatBRL(calc.driverExtraPayment)} adic.`
                          : ''}
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Adicional Fechar Rota
                    </p>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={draft.driverExtraPayment ?? 0}
                      onChange={(e) =>
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          driverExtraPayment: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="ios-input mt-0.5 w-28 bg-white py-1 font-mono text-sm font-semibold dark:bg-[#1C1C1E]"
                    />
                    <p className="mt-0.5 text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                      Abate do lucro
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Lucro Bruto
                    </p>
                    <p className="mt-1 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(calc.grossProfit)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Agenciador (Comissão)
                    </p>
                    <select
                      value={draft.agentId ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const matchedAgent = activeAgents.find((a) => a.id === val);
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          agentId: val,
                          agentName: matchedAgent?.name ?? '',
                          agentCommissionAmount:
                            val === '__none__'
                              ? 0
                              : cur.agentCommissionManual
                              ? cur.agentCommissionAmount
                              : resolveDefaultAgentCommission(
                                  cur.vehicleCategory,
                                  settings?.agentCommissionByCategory
                                ),
                        }));
                      }}
                      className="ios-input mt-0.5 w-full bg-white py-1 text-[11px] dark:bg-[#1C1C1E]"
                    >
                      <option value="">Comissão avulsa</option>
                      <option value="__none__">Sem agenciador (R$ 0)</option>
                      {activeAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      disabled={draft.agentId === '__none__'}
                      value={draftAgentComm}
                      onChange={(e) =>
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          agentCommissionAmount: Math.max(0, Number(e.target.value) || 0),
                          agentCommissionManual: true,
                        }))
                      }
                      className="ios-input mt-1 w-28 bg-white py-1 font-mono text-xs font-semibold disabled:opacity-50 dark:bg-[#1C1C1E]"
                    />
                    <p className="mt-0.5 text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                      Abate do lucro
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Pedágios ({draft.tolls.length})
                    </p>
                    <p className="mt-1 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(calc.tollsTotal)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Despesas Empresa
                    </p>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={draft.companyExpenses}
                      onChange={(e) =>
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          companyExpenses: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="ios-input mt-0.5 w-28 bg-white py-1 font-mono text-sm font-semibold dark:bg-[#1C1C1E]"
                    />
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                      Lucro (Res. Final)
                    </p>
                    <p
                      className={`mt-1 font-mono text-base font-bold ${
                        calc.netResult >= 0
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : 'text-[#D92D20] dark:text-[#FF453A]'
                      }`}
                    >
                      {formatBRL(calc.netResult)}
                    </p>
                  </div>
                </div>

                {/* Tolls Breakdown */}
                <div className="mt-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                      Pedágios da Rota ({draft.tolls.length})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft(draft.draftId, (cur) => ({
                          ...cur,
                          tolls: [
                            ...cur.tolls,
                            {
                              id: makeId('dtol'),
                              amount: 0,
                              highway: '',
                              plaza: '',
                              paidBy: 'motorista',
                              paymentMethod: 'dinheiro',
                              tagOperator: 'Sem Parar',
                              reimbursementStatus: defaultTollRule,
                              receiptRef: '',
                            },
                          ],
                        }))
                      }
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#007AFF] hover:opacity-80 dark:text-[#0A84FF]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Adicionar Pedágio
                    </button>
                  </div>

                  {draft.tolls.length > 0 && (
                    <div className="mt-2.5 divide-y divide-black/[0.06] overflow-hidden rounded-[16px] bg-[#F2F2F7]/85 dark:divide-white/[0.08] dark:bg-[#2C2C2E]/80">
                      {draft.tolls.map((toll) => (
                        <div
                          key={toll.id}
                          className="grid grid-cols-1 gap-2.5 p-3.5 sm:grid-cols-6"
                        >
                          <div>
                            <label className="block text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                              Valor (R$)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              value={toll.amount}
                              onChange={(e) =>
                                updateDraft(draft.draftId, (cur) => ({
                                  ...cur,
                                  tolls: cur.tolls.map((x) =>
                                    x.id === toll.id ? { ...x, amount: Number(e.target.value) } : x
                                  ),
                                }))
                              }
                              className="ios-input mt-1 w-full bg-white py-1.5 font-mono text-xs dark:bg-[#1C1C1E]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                              Rodovia / Praça
                            </label>
                            <input
                              type="text"
                              value={toll.highway || toll.plaza}
                              placeholder="Ex: Anhanguera"
                              onChange={(e) =>
                                updateDraft(draft.draftId, (cur) => ({
                                  ...cur,
                                  tolls: cur.tolls.map((x) =>
                                    x.id === toll.id ? { ...x, highway: e.target.value } : x
                                  ),
                                }))
                              }
                              className="ios-input mt-1 w-full bg-white py-1.5 text-xs dark:bg-[#1C1C1E]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                              Operadora Tag
                            </label>
                            <select
                              value={toll.tagOperator}
                              onChange={(e) =>
                                updateDraft(draft.draftId, (cur) => ({
                                  ...cur,
                                  tolls: cur.tolls.map((x) =>
                                    x.id === toll.id
                                      ? { ...x, tagOperator: e.target.value as TollTagOperator }
                                      : x
                                  ),
                                }))
                              }
                              className="ios-input mt-1 w-full bg-white py-1.5 text-xs dark:bg-[#1C1C1E]"
                            >
                              <option value="Sem Parar">Sem Parar</option>
                              <option value="ConectCar">ConectCar</option>
                              <option value="Veloe">Veloe</option>
                              <option value="Outras">Outras</option>
                              <option value="Nenhum">Nenhum</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                              Forma
                            </label>
                            <select
                              value={toll.paymentMethod}
                              onChange={(e) =>
                                updateDraft(draft.draftId, (cur) => ({
                                  ...cur,
                                  tolls: cur.tolls.map((x) =>
                                    x.id === toll.id
                                      ? {
                                          ...x,
                                          paymentMethod: e.target.value as TollPaymentMethod,
                                        }
                                      : x
                                  ),
                                }))
                              }
                              className="ios-input mt-1 w-full bg-white py-1.5 text-xs dark:bg-[#1C1C1E]"
                            >
                              <option value="tag">Tag</option>
                              <option value="dinheiro">Dinheiro</option>
                              <option value="cartao">Cartão</option>
                              <option value="pix">PIX</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                              Reembolso
                            </label>
                            <select
                              value={toll.reimbursementStatus}
                              onChange={(e) =>
                                updateDraft(draft.draftId, (cur) => ({
                                  ...cur,
                                  tolls: cur.tolls.map((x) =>
                                    x.id === toll.id
                                      ? {
                                          ...x,
                                          reimbursementStatus: e.target
                                            .value as TollReimbursementStatus,
                                        }
                                      : x
                                  ),
                                }))
                              }
                              className="ios-input mt-1 w-full bg-white py-1.5 text-xs dark:bg-[#1C1C1E]"
                            >
                              {TOLL_STATUS_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-end justify-end">
                            <button
                              type="button"
                              onClick={() =>
                                updateDraft(draft.draftId, (cur) => ({
                                  ...cur,
                                  tolls: cur.tolls.filter((x) => x.id !== toll.id),
                                }))
                              }
                              className="inline-flex items-center gap-1 rounded-[10px] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#D92D20] hover:bg-red-50 dark:bg-[#1C1C1E] dark:text-[#FF453A] dark:hover:bg-red-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remover
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Actions */}
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 pt-2">
                  <input
                    type="text"
                    value={draft.notes}
                    onChange={(e) =>
                      updateDraft(draft.draftId, (cur) => ({ ...cur, notes: e.target.value }))
                    }
                    placeholder="Observações da rota (opcional)"
                    className="ios-input w-full max-w-md py-2 text-xs"
                  />

                  <button
                    type="button"
                    disabled={hasBlocker || savingId === draft.draftId || !canEdit}
                    onClick={() => handleConfirmSaveDraft(draft)}
                    className="inline-flex items-center gap-2 rounded-[12px] bg-[#15803D] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#166534] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-[#248A3D] whitespace-nowrap shrink-0"
                  >
                    {savingId === draft.draftId ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    Confirmar e Salvar Viagem
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Recent Trips Quick Ledger */}
      <section className="ios-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4 dark:border-white/[0.08]">
          <h2 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
            Últimas Viagens Confirmadas
          </h2>
          <div className="flex items-center gap-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
            <span>
              {trips.length} {trips.length === 1 ? 'registro' : 'registros'} no histórico
            </span>
            {trips.length > 0 && onViewAllTrips && (
              <button
                type="button"
                onClick={onViewAllTrips}
                className="font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
              >
                Ver todas
              </button>
            )}
          </div>
        </div>

        {recentTrips.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <Truck className="h-8 w-8 text-[#C7C7CC] dark:text-[#48484A]" />
            <p className="mt-3 text-sm font-semibold text-[#1D1D1F] dark:text-white">
              Nenhuma viagem lançada ainda
            </p>
            <p className="mt-1 max-w-sm text-xs text-[#636366] dark:text-[#AEAEB2]">
              {activeDrivers.length === 0
                ? 'Cadastre seus motoristas agregados primeiro e depois lance as rotas no formulário manual acima.'
                : 'Preencha os campos do lançamento manual acima ou importe um romaneio para registrar sua primeira viagem.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-black/[0.06] bg-black/[0.02] text-[11px] font-semibold tracking-wide text-[#636366] uppercase dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#AEAEB2]">
                  <th className="px-6 py-3">ID</th>
                  <th className="px-4 py-3">Data</th>
                  <th className="px-4 py-3">Motorista</th>
                  <th className="px-4 py-3">Veículo</th>
                  <th className="px-4 py-3 text-right">KM</th>
                  <th className="px-4 py-3 text-right">Faturamento</th>
                  <th className="px-4 py-3 text-right">Agregado</th>
                  <th className="px-4 py-3 text-right">Lucro Bruto</th>
                  <th className="px-4 py-3 text-right">Pedágios</th>
                  <th className="px-4 py-3 text-right">Lucro (Res. Final)</th>
                  <th className="px-6 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                {recentTrips.map((trip) => (
                  <tr
                    key={trip.id}
                    className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                  >
                    <td className="px-6 py-3 font-mono text-xs font-semibold text-[#1D1D1F] dark:text-white">
                      {trip.tripNumber}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                      {trip.tripDate}
                    </td>
                    <td className="px-4 py-3 font-medium text-[#1D1D1F] dark:text-white">
                      {trip.driverName}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
                      {trip.vehicleCategory} · {trip.vehiclePlate}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs">
                      {trip.km} km
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-medium text-[#1D1D1F] dark:text-white">
                      <span>{formatBRL(trip.clientBilling)}</span>
                      {(trip.clientBonusAmount ?? 0) > 0 && (
                        <span className="block text-[10px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                          +{formatBRL(trip.clientBonusAmount ?? 0)} bonif.
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                      <span>{formatBRL(trip.aggregatePayment)}</span>
                      {(trip.driverBonusAmount ?? 0) > 0 && (
                        <span className="block text-[10px] font-semibold text-[#15803D] dark:text-[#30D158]">
                          +{formatBRL(trip.driverBonusAmount ?? 0)} bonif.
                        </span>
                      )}
                      {(trip.driverExtraPayment ?? 0) > 0 && (
                        <span className="block text-[10px] font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                          +{formatBRL(trip.driverExtraPayment ?? 0)} adic.
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                      {formatBRL(trip.grossProfit)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                      {formatBRL(trip.tollsTotal)}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono text-xs font-semibold ${
                        trip.netResult >= 0
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : 'text-[#D92D20] dark:text-[#FF453A]'
                      }`}
                    >
                      <span>{formatBRL(trip.netResult)}</span>
                      {(trip.agentCommissionAmount ?? 0) > 0 && (
                        <span className="block text-[10px] font-medium text-[#B45309] dark:text-[#FF9F0A]">
                          -{formatBRL(trip.agentCommissionAmount ?? 0)} agenc.
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {canEdit && onEditTrip && (trip.paymentStatus !== 'pago' || isAdmin) && (
                          <button
                            type="button"
                            onClick={() => onEditTrip(trip)}
                            className="rounded-lg p-1.5 text-[#007AFF] hover:bg-[#007AFF]/10 dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/20"
                            title="Editar rota/viagem"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {isAdmin &&
                          (confirmDeleteTripId === trip.id ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={deletingTripId === trip.id}
                                onClick={() => handleDeleteRecentTrip(trip)}
                                className="rounded-lg bg-[#D92D20] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                              >
                                {deletingTripId === trip.id ? '...' : 'Excluir'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTripId(null)}
                                className="ios-btn-secondary px-2 py-1 text-[11px]"
                              >
                                Não
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTripId(trip.id)}
                              className="rounded-lg p-1.5 text-[#D92D20] hover:bg-red-50 dark:text-[#FF453A] dark:hover:bg-red-950/40"
                              title="Excluir rota/viagem"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
