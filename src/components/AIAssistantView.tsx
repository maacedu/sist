import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calculator,
  CheckCheck,
  CheckCircle2,
  Edit3,
  FileUp,
  Loader2,
  Mic,
  MicOff,
  Plus,
  Send,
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
import { getLocalIsoDate } from '../lib/date';
import { createTripWithTolls, deleteTripWithTollsAdmin, makeId } from '../lib/dataService';
import type {
  Agent,
  AppSessionUser,
  AppSettings,
  Client,
  Driver,
  ParsedTollDraft,
  ParsedTripDraft,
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

const EXAMPLE_COMMANDS = [
  'João, 275 quilômetros.',
  'João, 275 quilômetros, pedágio de 38,90.',
  'Maria, 120 km, pedágio de 22 reais.',
  'Carlos, VUC, 320 km, dois pedágios, 18,50 e 12,90.',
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
  const [command, setCommand] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [isParsingRomaneio, setIsParsingRomaneio] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [assistantMsg, setAssistantMsg] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ParsedTripDraft[]>([]);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [showSimulator, setShowSimulator] = useState(false);

  // Quick Simulator state
  const [simCategory, setSimCategory] = useState('VAN');
  const [simKm, setSimKm] = useState<number>(275);
  const [simDate, setSimDate] = useState<string>(() => getLocalIsoDate());
  const [simExtraPay, setSimExtraPay] = useState<number>(0);
  const [simWithAgent, setSimWithAgent] = useState<boolean>(true);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const romaneioInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<unknown>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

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

  // Recording duration timer
  useEffect(() => {
    if (!isListening) {
      setRecordingSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isListening]);

  // Handle preselected driver launch from DriversView or Command Palette
  useEffect(() => {
    if (!preselectDriverRequest) return;
    const drv = activeDrivers.find((d) => d.id === preselectDriverRequest.driverId);
    if (!drv) return;
    openManualDraft(drv, simKm || 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectDriverRequest?.nonce]);

  useEffect(() => {
    if (manualDraftSignal && manualDraftSignal > 0) {
      openManualDraft(activeDrivers[0] ?? null, 100);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const mapParsedTripsToDrafts = (
    rawTrips: unknown[],
    sourceMode: 'ia_texto' | 'ia_voz',
    todayDate: string
  ): ParsedTripDraft[] => {
    return rawTrips.map((item) => {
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
        source: sourceMode,
      };
    });
  };

  const handleParseCommand = async (
    inputText?: string,
    sourceMode: 'ia_texto' | 'ia_voz' = 'ia_texto'
  ) => {
    const text = (inputText ?? command).trim();
    if (!text) return;
    setErrorMsg(null);
    setAssistantMsg(null);
    setIsParsing(true);

    try {
      const token = await user.getIdToken();
      const todayDate = getLocalIsoDate();

      const response = await fetch('/api/ai/parse-trips', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          command: text,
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
      const rawText = await response.text();
      if (!contentType.includes('application/json')) {
        throw new Error(
          'Assistente de IA indisponível neste modo sem servidor ativo. Utilize o lançamento manual.'
        );
      }
      const data = rawText ? JSON.parse(rawText) : {};
      if (!response.ok) {
        throw new Error(data.error || 'Erro ao interpretar comando.');
      }

      setAssistantMsg(data.assistantMessage || null);

      const parsedTrips = mapParsedTripsToDrafts(
        Array.isArray(data.trips) ? data.trips : [],
        sourceMode,
        todayDate
      );

      if (parsedTrips.length === 0) {
        setErrorMsg(
          'Não foi possível identificar nenhuma viagem no comando. Tente informar motorista e quilometragem.'
        );
      } else {
        setDrafts(parsedTrips);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao processar comando.');
    } finally {
      setIsParsing(false);
    }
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
      if (file.type && ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type.toLowerCase())) {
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

      const parsedTrips = mapParsedTripsToDrafts(
        Array.isArray(data.trips) ? data.trips : [],
        'ia_texto',
        todayDate
      );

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

  // Fallback audio recorder -> Gemini 3.5 Transcribe
  const startAudioFallbackRecorder = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;
      setIsListening(true);

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        setIsListening(false);
        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size < 200) return;

        setIsTranscribing(true);
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const result = String(reader.result || '');
              resolve(result.split(',')[1] || '');
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });

          const token = await user.getIdToken();
          const res = await fetch('/api/ai/transcribe', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              audioBase64: base64,
              mimeType: blob.type || 'audio/webm',
            }),
          });
          const contentType = (res.headers.get('content-type') || '').toLowerCase();
          const rawText = await res.text();
          if (!contentType.includes('application/json')) {
            throw new Error(
              'Transcrição por servidor indisponível neste modo estático. Digite o comando ou use o lançamento manual.'
            );
          }
          const data = rawText ? JSON.parse(rawText) : {};
          if (!res.ok) throw new Error(data.error || 'Erro ao transcrever áudio.');
          if (data.transcript) {
            setCommand(data.transcript);
            await handleParseCommand(data.transcript, 'ia_voz');
          } else {
            setErrorMsg('Não foi possível reconhecer fala no áudio gravado.');
          }
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Falha na transcrição.');
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start();
    } catch {
      setIsListening(false);
      setErrorMsg('Permissão de microfone negada ou indisponível neste dispositivo.');
    }
  };

  // Voice Input: tries Web Speech API first, seamlessly falls back to MediaRecorder + Gemini 3.5 Transcribe
  const startVoiceCapture = async () => {
    setErrorMsg(null);
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        maxAlternatives: number;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: (e: { error: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        maxAlternatives: number;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: (e: { error: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
    };

    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.lang = 'pt-BR';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        recognitionRef.current = rec;
        setIsListening(true);

        rec.onresult = (event) => {
          const transcript = event.results[0]?.[0]?.transcript || '';
          if (transcript.trim()) {
            setCommand(transcript);
            handleParseCommand(transcript, 'ia_voz');
          }
        };
        rec.onerror = (ev) => {
          setIsListening(false);
          if (ev.error === 'not-allowed' || ev.error === 'permission-denied') {
            setErrorMsg('Permissão de microfone negada pelo navegador.');
          } else {
            startAudioFallbackRecorder();
          }
        };
        rec.onend = () => {
          setIsListening(false);
        };
        rec.start();
        return;
      } catch {
        setIsListening(false);
      }
    }

    await startAudioFallbackRecorder();
  };

  const stopVoiceCapture = () => {
    const rec = recognitionRef.current as { stop?: () => void } | null;
    if (rec?.stop) {
      rec.stop();
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsListening(false);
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
        setCommand('');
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
          setCommand('');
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
              Assistente Operacional Inteligente
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-[#636366] dark:text-[#AEAEB2]">
              Digite ou fale o motorista, quilometragem e pedágios. O sistema cruza as duas tabelas oficiais e pede confirmação antes de gravar.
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
                  disabled={isParsingRomaneio || isParsing}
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
                <button
                  type="button"
                  onClick={() => openManualDraft(activeDrivers[0] ?? null, 100)}
                  className="ios-btn-secondary"
                >
                  <Plus className="h-4 w-4" />
                  Lançamento Manual
                </button>
              </>
            )}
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
                    min={1}
                    max={5000}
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

        {/* Spotlight-Inspired Command Input Box */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleParseCommand(undefined, 'ia_texto');
          }}
          className="mt-6"
        >
          <div
            className={`ios-command-box flex flex-col gap-2 sm:flex-row sm:items-center ${
              isListening
                ? 'border-[#D92D20]/50 ring-4 ring-[#D92D20]/12 dark:border-[#FF453A]/55 dark:ring-[#FF453A]/15'
                : ''
            }`}
          >
            <div className="relative flex-1">
              <input
                ref={inputRef}
                type="text"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder='Ex: "João, 275 quilômetros, pedágio de 38,90"'
                disabled={isParsing || isTranscribing}
                className="w-full bg-transparent px-3.5 py-2.5 pr-10 text-base text-[#1D1D1F] placeholder:text-[#8E8E93] focus:outline-none dark:text-white"
              />
              {command && (
                <button
                  type="button"
                  onClick={() => setCommand('')}
                  className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/[0.08] text-[#636366] hover:bg-black/[0.14] dark:bg-white/[0.12] dark:text-[#AEAEB2]"
                  aria-label="Limpar texto"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={isListening ? stopVoiceCapture : startVoiceCapture}
                disabled={isParsing || isTranscribing}
                className={`inline-flex flex-1 sm:flex-none items-center justify-center gap-2 rounded-[12px] px-4 py-2.5 text-sm font-semibold transition-all active:scale-[0.98] whitespace-nowrap shrink-0 ${
                  isListening
                    ? 'bg-[#D92D20] text-white hover:bg-[#B42318] dark:bg-[#FF453A]'
                    : 'bg-white text-[#1D1D1F] shadow-xs hover:bg-[#E5E5EA] dark:bg-[#3A3A3C] dark:text-white dark:hover:bg-[#48484A]'
                }`}
              >
                {isListening ? (
                  <>
                    <MicOff className="h-4 w-4" />
                    Parar ({String(Math.floor(recordingSeconds / 60)).padStart(2, '0')}:
                    {String(recordingSeconds % 60).padStart(2, '0')})
                  </>
                ) : (
                  <>
                    <Mic className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                    {isTranscribing ? 'Transcrevendo...' : 'Falar'}
                  </>
                )}
              </button>

              <button
                type="submit"
                disabled={isParsing || isTranscribing || !command.trim()}
                className="ios-btn-primary flex-1 sm:flex-none px-5 py-2.5 text-sm"
              >
                {isParsing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Interpretar
              </button>
            </div>
          </div>
        </form>

        {/* Quick Driver Shortcuts + Examples */}
        <div className="mt-4 space-y-2.5">
          {activeDrivers.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
                Motoristas rápidos:
              </span>
              {activeDrivers.slice(0, 8).map((drv) => (
                <button
                  key={drv.id}
                  type="button"
                  onClick={() => {
                    const firstName = drv.name.split(' ')[0];
                    setCommand((prev) =>
                      prev.trim() ? `${prev.trim()} e ${firstName}, ` : `${firstName}, `
                    );
                    inputRef.current?.focus();
                  }}
                  className="rounded-[10px] bg-[#F2F2F7] px-3 py-1.5 text-xs font-semibold text-[#1D1D1F] transition-colors hover:bg-[#007AFF]/12 hover:text-[#007AFF] dark:bg-[#2C2C2E] dark:text-[#F5F5F7] dark:hover:bg-[#0A84FF]/20 dark:hover:text-[#0A84FF] whitespace-nowrap"
                >
                  {drv.name} · {drv.defaultVehicleCategory}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
              Exemplos:
            </span>
            {EXAMPLE_COMMANDS.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => {
                  setCommand(ex);
                  inputRef.current?.focus();
                }}
                className="rounded-[10px] border border-black/[0.06] bg-white/80 px-2.5 py-1 text-xs text-[#3A3A3C] transition-colors hover:border-[#007AFF]/40 hover:text-[#007AFF] dark:border-white/[0.08] dark:bg-[#2C2C2E]/70 dark:text-[#AEAEB2] dark:hover:text-[#0A84FF]"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>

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
                      {draft.source === 'ia_voz'
                        ? 'Comando de Voz'
                        : draft.source === 'ia_texto'
                        ? 'Comando de Texto'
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
                      min={1}
                      max={5000}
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
                ? 'Cadastre seus motoristas agregados primeiro e depois digite ou fale o comando acima.'
                : 'Digite ou fale um comando acima para calcular e confirmar sua primeira viagem.'}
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
