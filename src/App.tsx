/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  Cloud,
  CloudOff,
  CreditCard,
  Delete,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Lock,
  LogOut,
  Menu,
  Moon,
  PlusCircle,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  DEFAULT_BONUS_CAMPAIGNS,
  formatBRL,
  OFFICIAL_PRICING_CONFIG,
  type OfficialPricingConfig,
} from './lib/pricing';
import {
  bootstrapWorkspaceForUser,
  forceCloudResync,
  isRootAdminEmail,
  resolveActivePricingTable,
  stopFirestoreSync,
  subscribeCloudSyncStatus,
  subscribeWorkspace,
} from './lib/dataService';
import {
  hasLocalPinConfigured,
  registerLocalPin,
  verifyLocalPin,
} from './lib/localPinAuth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { AIAssistantView } from './components/AIAssistantView';
import { DashboardView } from './components/DashboardView';
import { TripsView } from './components/TripsView';
import { TollsView } from './components/TollsView';
import { DriversView } from './components/DriversView';
import { AgentsView } from './components/AgentsView';
import { PaymentsView } from './components/PaymentsView';
import { ReceivablesView } from './components/ReceivablesView';
import { ReportsView } from './components/ReportsView';
import { AdminView } from './components/AdminView';
import { CommandPalette } from './components/CommandPalette';
import type {
  Agent,
  AgentCommissionPayment,
  AppSessionUser,
  AppSettings,
  AuditLog,
  Client,
  ClientInvoice,
  CloudSyncStatus,
  Driver,
  Payment,
  PricingTableDoc,
  Toll,
  Trip,
  UserProfile,
  UserRole,
  VehicleCategory,
} from './types';

type ActiveModule =
  | 'assistente'
  | 'dashboard'
  | 'viagens'
  | 'pedagios'
  | 'motoristas'
  | 'agenciadores'
  | 'pagamentos'
  | 'receber'
  | 'relatorios'
  | 'admin';

type NavItem = { id: ActiveModule; label: string; icon: React.FC<{ className?: string }> };

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Operação',
    items: [
      { id: 'assistente', label: 'Lançar Viagens', icon: PlusCircle },
      { id: 'dashboard', label: 'Dashboard', icon: BarChart3 },
      { id: 'viagens', label: 'Viagens', icon: ClipboardList },
      { id: 'pedagios', label: 'Pedágios', icon: Receipt },
      { id: 'motoristas', label: 'Motoristas', icon: Users },
      { id: 'agenciadores', label: 'Agenciadores', icon: Briefcase },
    ],
  },
  {
    title: 'Financeiro',
    items: [
      { id: 'pagamentos', label: 'Pagamentos', icon: CreditCard },
      { id: 'receber', label: 'A Receber', icon: Wallet },
      { id: 'relatorios', label: 'Relatórios', icon: FileSpreadsheet },
    ],
  },
  {
    title: 'Sistema',
    items: [{ id: 'admin', label: 'Administração', icon: Settings }],
  },
];

const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

function getUserInitials(name?: string | null): string {
  if (!name) return 'EN';
  const clean = name.trim();
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function MainApp() {
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<'server' | 'local'>('server');
  const [pinStatusLoading, setPinStatusLoading] = useState(true);
  const [pinConfigured, setPinConfigured] = useState(true);
  const [pinInput, setPinInput] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [baseAuthorizedUids, setBaseAuthorizedUids] = useState<string[]>([]);
  const [activeModule, setActiveModule] = useState<ActiveModule>('assistente');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('elnathan_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [driverModalSignal, setDriverModalSignal] = useState(0);
  const [agentModalSignal, setAgentModalSignal] = useState(0);
  const [manualDraftSignal, setManualDraftSignal] = useState(0);
  const [preselectDriverRequest, setPreselectDriverRequest] = useState<{
    driverId: string;
    nonce: number;
  } | null>(null);
  const [editTripRequest, setEditTripRequest] = useState<{
    tripId: string;
    nonce: number;
  } | null>(null);
  const [viewTripRequest, setViewTripRequest] = useState<{
    tripId: string;
    nonce: number;
  } | null>(null);
  const [selectAgentRequest, setSelectAgentRequest] = useState<{
    agentId: string;
    nonce: number;
  } | null>(null);
  const [duplicateTripRequest, setDuplicateTripRequest] = useState<{
    trip: Trip;
    nonce: number;
  } | null>(null);

  // Local workspace state
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [categories, setCategories] = useState<VehicleCategory[]>([]);
  const [pricingTables, setPricingTables] = useState<PricingTableDoc[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [tolls, setTolls] = useState<Toll[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [agentPayments, setAgentPayments] = useState<AgentCommissionPayment[]>([]);
  const [clientInvoices, setClientInvoices] = useState<ClientInvoice[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [settingsList, setSettingsList] = useState<AppSettings[]>([]);
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatus>({
    state: 'offline',
    lastSyncedAt: null,
    lastError: null,
    pendingCount: 0,
    firebaseUid: null,
    firebaseEmail: null,
    isAnonymous: false,
  });

  const user: AppSessionUser | null = useMemo(
    () =>
      sessionToken
        ? {
            uid: 'elnathan_admin',
            email: '',
            displayName: 'El Nathan Transportes',
            phoneNumber: null,
            isAnonymous: false,
            getIdToken: async () => sessionToken,
          }
        : null,
    [sessionToken]
  );

  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    try {
      localStorage.setItem('elnathan_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [darkMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3000);
    (async () => {
      try {
        const res = await fetch('/api/auth/status', {
          cache: 'no-store',
          signal: controller.signal,
        });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && contentType.includes('application/json')) {
          const text = await res.text();
          const data = text
            ? (JSON.parse(text) as { pinConfigured?: boolean; statelessFallback?: boolean })
            : {};
          if (!cancelled) {
            if (data.statelessFallback) {
              setAuthMode('local');
              setPinConfigured(hasLocalPinConfigured());
            } else if (typeof data.pinConfigured === 'boolean') {
              setAuthMode('server');
              setPinConfigured(data.pinConfigured);
            }
          }
        } else if (!cancelled) {
          setAuthMode('local');
          setPinConfigured(hasLocalPinConfigured());
        }
      } catch {
        if (!cancelled) {
          setAuthMode('local');
          setPinConfigured(hasLocalPinConfigured());
        }
      } finally {
        window.clearTimeout(timer);
        if (!cancelled) {
          setPinStatusLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const unsubSync = subscribeCloudSyncStatus(setCloudSyncStatus);
    return () => unsubSync();
  }, []);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    let unsub: (() => void) | undefined;

    (async () => {
      const boot = await bootstrapWorkspaceForUser(user);
      if (cancelled) return;
      setProfile(boot.profile);
      setBaseAuthorizedUids(boot.authorizedUids);

      unsub = subscribeWorkspace((snap) => {
        setDrivers(snap.drivers);
        setAgents(snap.agents);
        setClients(snap.clients);
        setCategories(snap.categories);
        setPricingTables(snap.pricingTables);
        setTrips(snap.trips);
        setTolls(snap.tolls);
        setPayments(snap.payments);
        setAgentPayments(snap.agentPayments);
        setClientInvoices(snap.clientInvoices);
        setAuditLogs(snap.auditLogs.slice(0, 120));
        setSettingsList(snap.settingsList);
        setUsersList(snap.usersList);
      });
    })();

    return () => {
      cancelled = true;
      unsub?.();
      stopFirestoreSync();
    };
  }, [user]);

  const notify = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 4500);
  };

  const completeLocalPinAuth = async (cleanPin: string) => {
    setAuthMode('local');
    if (hasLocalPinConfigured()) {
      const valid = await verifyLocalPin(cleanPin);
      if (!valid) {
        setAuthError('PIN incorreto. Verifique e tente novamente.');
        return;
      }
    } else {
      await registerLocalPin(cleanPin);
    }
    setPinConfigured(true);
    setPinInput('');
    setSessionToken('local_session');
  };

  const handlePinSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setAuthError(null);
    const cleanPin = pinInput.trim();
    if (cleanPin.length < 4) {
      setAuthError('Digite o PIN de acesso (mínimo 4 dígitos).');
      return;
    }

    setAuthBusy(true);
    try {
      if (authMode === 'local') {
        await completeLocalPinAuth(cleanPin);
        return;
      }

      const postPin = (url: string) =>
        fetch(url, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: cleanPin }),
        });

      const endpoint = pinConfigured ? '/api/auth/login-pin' : '/api/auth/claim-pin';
      let res = await postPin(endpoint);

      // Handle case where PIN state changed between status check and submit
      if (res.status === 409 && !pinConfigured) {
        setPinConfigured(true);
        res = await postPin('/api/auth/login-pin');
      } else if (res.status === 409 && pinConfigured) {
        setPinConfigured(false);
        res = await postPin('/api/auth/claim-pin');
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const rawText = await res.text();
      let data: { token?: string; error?: string; statelessFallback?: boolean } = {};
      if (contentType.includes('application/json') && rawText) {
        try {
          data = JSON.parse(rawText) as {
            token?: string;
            error?: string;
            statelessFallback?: boolean;
          };
        } catch {
          data = {};
        }
      }

      const noApiBackend =
        res.status === 404 ||
        res.status === 405 ||
        res.status === 501 ||
        !contentType.includes('application/json') ||
        Boolean(data.statelessFallback);

      if (noApiBackend) {
        await completeLocalPinAuth(cleanPin);
        return;
      }

      if (!res.ok || !data.token) {
        setAuthError(data.error || `Não foi possível entrar (status ${res.status}). Tente novamente.`);
        return;
      }

      setPinConfigured(true);
      setPinInput('');
      setSessionToken(data.token);
    } catch (err) {
      if (authMode === 'local') {
        setAuthError(
          err instanceof Error ? err.message : 'Não foi possível validar o PIN localmente.'
        );
        return;
      }
      // If server endpoint is unreachable (e.g. static host/offline), check /api/health before falling back
      let serverReachable = false;
      try {
        const healthRes = await fetch('/api/health', { cache: 'no-store' });
        const ct = (healthRes.headers.get('content-type') || '').toLowerCase();
        serverReachable = healthRes.ok && ct.includes('application/json');
      } catch {
        serverReachable = false;
      }
      if (!serverReachable) {
        try {
          await completeLocalPinAuth(cleanPin);
          return;
        } catch (localErr) {
          setAuthError(
            localErr instanceof Error ? localErr.message : 'Não foi possível validar o PIN agora.'
          );
          return;
        }
      }
      setAuthError('Erro de conexão com o servidor. Tente novamente.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLockSession = () => {
    stopFirestoreSync();
    setSessionToken(null);
    setProfile(null);
    setPinInput('');
    setAuthError(null);
  };

  const handleKeypadPress = (digit: string) => {
    setAuthError(null);
    setPinInput((prev) => (prev.length >= 32 ? prev : `${prev}${digit}`));
  };

  const handleKeypadBackspace = () => {
    setAuthError(null);
    setPinInput((prev) => prev.slice(0, -1));
  };

  const activePricingDoc = useMemo(
    () => resolveActivePricingTable(pricingTables),
    [pricingTables]
  );
  const activePricingConfig: OfficialPricingConfig = useMemo(() => {
    if (!activePricingDoc) {
      return {
        ...OFFICIAL_PRICING_CONFIG,
        bonusCampaigns: DEFAULT_BONUS_CAMPAIGNS,
      };
    }
    return {
      version: activePricingDoc.version,
      aggregateBrackets: activePricingDoc.aggregateBrackets,
      clientBrackets: activePricingDoc.clientBrackets,
      bonusCampaigns: Array.isArray(activePricingDoc.bonusCampaigns)
        ? activePricingDoc.bonusCampaigns
        : DEFAULT_BONUS_CAMPAIGNS,
    };
  }, [activePricingDoc]);

  const activeSettings = settingsList[0] ?? null;

  const authorizedUids = useMemo(() => {
    if (!user) return [];
    const activeMemberUids = usersList.filter((u) => u.status === 'ativo').map((u) => u.uid);
    const sharedFromSettings = activeSettings?.authorizedUids ?? [];
    return Array.from(
      new Set([
        user.uid,
        ...(cloudSyncStatus.firebaseUid ? [cloudSyncStatus.firebaseUid] : []),
        ...baseAuthorizedUids,
        ...activeMemberUids,
        ...sharedFromSettings,
      ])
    ).slice(0, 25);
  }, [user, cloudSyncStatus.firebaseUid, baseAuthorizedUids, usersList, activeSettings]);

  const activeCloudMember = useMemo(() => {
    const fbEmail = cloudSyncStatus.firebaseEmail?.trim().toLowerCase();
    const fbUid = cloudSyncStatus.firebaseUid;
    if (!fbEmail && !fbUid) return null;
    return (
      usersList.find(
        (u) =>
          (fbUid && u.uid === fbUid) ||
          (fbEmail && u.email.trim().toLowerCase() === fbEmail)
      ) ?? null
    );
  }, [usersList, cloudSyncStatus.firebaseEmail, cloudSyncStatus.firebaseUid]);

  const effectiveUserRole: UserRole = useMemo(() => {
    const fbEmail = cloudSyncStatus.firebaseEmail;
    // Modo proprietário único (PIN local / anônimo) ou e-mail raiz tem acesso total
    if (!fbEmail || isRootAdminEmail(fbEmail)) {
      return 'admin';
    }
    if (!activeCloudMember || activeCloudMember.status !== 'ativo') {
      return 'visualizador';
    }
    return activeCloudMember.role;
  }, [cloudSyncStatus.firebaseEmail, activeCloudMember]);

  const isAdmin = effectiveUserRole === 'admin';
  const canEdit = effectiveUserRole === 'admin' || effectiveUserRole === 'operador';

  const pendingPaymentsCount = useMemo(
    () => trips.filter((t) => t.paymentStatus === 'pendente').length,
    [trips]
  );

  const pendingReceivablesCount = useMemo(
    () =>
      trips.filter(
        (t) =>
          t.paymentStatus !== 'cancelada' &&
          (!t.clientBillingStatus || t.clientBillingStatus === 'a_faturar')
      ).length + clientInvoices.filter((inv) => inv.status === 'aberta').length,
    [trips, clientInvoices]
  );

  const pendingAgentCommissionsCount = useMemo(
    () =>
      trips.filter(
        (t) =>
          t.paymentStatus !== 'cancelada' &&
          Number(t.agentCommissionAmount ?? 0) > 0 &&
          t.agentCommissionStatus !== 'pago' &&
          !t.agentPaymentId
      ).length,
    [trips]
  );

  if (pinStatusLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F2F2F7] dark:bg-black">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-black/15 border-t-[#007AFF] dark:border-white/15 dark:border-t-[#0A84FF]" />
          <p className="mt-3 text-sm font-medium text-[#636366] dark:text-[#AEAEB2]">
            Carregando EL NATHAN INTELIGENTE...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col justify-between p-5 sm:p-8">
        <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-[11px] bg-[#007AFF] text-white shadow-[0_6px_16px_-4px_rgba(0,122,255,0.55)] dark:bg-[#0A84FF]">
              <Truck className="h-4.5 w-4.5" />
            </div>
            <div className="leading-tight">
              <span className="block font-display text-base font-bold tracking-tight text-[#1D1D1F] dark:text-white whitespace-nowrap">
                EL NATHAN INTELIGENTE
              </span>
              <span className="hidden text-[11px] font-medium text-[#636366] sm:block dark:text-[#AEAEB2]">
                El Nathan Transportes
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-black/[0.08] bg-white text-[#1D1D1F] shadow-xs transition-colors hover:bg-[#E5E5EA] dark:border-white/[0.12] dark:bg-[#1C1C1E] dark:text-white dark:hover:bg-[#2C2C2E]"
              aria-label="Alternar tema"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <main className="mx-auto my-6 grid w-full max-w-6xl grid-cols-1 items-stretch gap-6 lg:my-10 lg:grid-cols-12">
          <div className="ios-card hidden flex-col justify-between p-7 sm:p-9 lg:col-span-7 lg:flex">
            <div>
              <p className="text-xs font-semibold tracking-wide text-[#007AFF] dark:text-[#0A84FF]">
                Sistema Operacional e Financeiro · Gestão de Agregados
              </p>
              <h1 className="mt-3 font-display text-3xl font-bold leading-[1.12] tracking-tight text-[#1D1D1F] dark:text-white sm:text-[40px] [text-wrap:balance]">
                Controle de rotas, agregados e lucro em segundos.
              </h1>
              <p className="mt-3.5 max-w-xl text-[15px] leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                Lance viagens manualmente ou importe romaneios com cruzamento automático entre a tabela oficial de faturamento dos clientes e a tabela de pagamento dos motoristas agregados.
              </p>

              <div className="mt-7 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-[14px] bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]/80">
                  <p className="text-xs font-bold text-[#1D1D1F] dark:text-white">
                    Lançamento &amp; Conferência
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                    Cadastro manual rápido, leitura de romaneios, consultor financeiro e auditoria DHL.
                  </p>
                </div>
                <div className="rounded-[14px] bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]/80">
                  <p className="text-xs font-bold text-[#1D1D1F] dark:text-white">
                    Pedágios por Foto/Tag
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                    Leitura de extratos CSV/Excel e recibos com vínculo à viagem.
                  </p>
                </div>
                <div className="rounded-[14px] bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]/80">
                  <p className="text-xs font-bold text-[#1D1D1F] dark:text-white">
                    Acertos e Faturas
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                    Repasse semanal de agregados e cobrança de clientes em PDF/WhatsApp.
                  </p>
                </div>
              </div>
            </div>

            <div className="fintech-blue-card mt-7 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-white/85">
                  Cruzamento Oficial em Tempo Real (VAN · 275 km)
                </p>
                <span className="font-mono text-[11px] font-medium text-white/75">
                  Faixa 251–300 km
                </span>
              </div>
              <div className="mt-3.5 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <span className="text-[11px] font-medium text-white/75">
                    Faturamento Cliente
                  </span>
                  <p className="mt-1 font-mono text-lg font-bold text-white">
                    {formatBRL(521)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] font-medium text-white/75">
                    Pagamento Agregado
                  </span>
                  <p className="mt-1 font-mono text-lg font-bold text-white">
                    {formatBRL(471)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] font-medium text-white/75">
                    Lucro Bruto
                  </span>
                  <p className="mt-1 font-mono text-lg font-bold text-[#86EFAC]">
                    + {formatBRL(50)}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="ios-card flex flex-col justify-between p-7 sm:p-9 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-[15px] bg-[#007AFF] text-white shadow-[0_10px_24px_-6px_rgba(0,122,255,0.65)] dark:bg-[#0A84FF]">
                  <KeyRound className="h-5.5 w-5.5" />
                </div>
                <span className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  {pinConfigured ? 'Acesso por PIN' : 'Ativação do PIN'}
                </span>
              </div>

              <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-[#1D1D1F] dark:text-white">
                {pinConfigured ? 'Entrar com PIN' : 'Definir e Entrar com PIN'}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                {pinConfigured
                  ? 'Digite seu PIN de acesso para abrir o sistema.'
                  : 'Primeiro acesso: digite seu PIN desejado para ativar e entrar imediatamente.'}
              </p>

              {authError && (
                <div className="mt-4 rounded-[12px] border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                  {authError}
                </div>
              )}

              <form onSubmit={handlePinSubmit} className="mt-5 space-y-4">
                <div>
                  <label
                    htmlFor="access-pin"
                    className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]"
                  >
                    PIN de Acesso
                  </label>
                  <div className="relative mt-1.5">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
                    <input
                      id="access-pin"
                      type={showPin ? 'text' : 'password'}
                      inputMode="numeric"
                      autoComplete="off"
                      autoFocus
                      required
                      value={pinInput}
                      onChange={(e) => {
                        setAuthError(null);
                        setPinInput(e.target.value);
                      }}
                      placeholder="••••••••"
                      className="ios-input h-[50px] w-full pl-10 pr-11 text-center font-mono text-lg tracking-[0.25em]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPin((s) => !s)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#8E8E93] hover:text-[#1D1D1F] dark:hover:text-white"
                      aria-label="Mostrar ou ocultar PIN"
                    >
                      {showPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Compact numeric keypad */}
                <div className="grid grid-cols-3 gap-2">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleKeypadPress(digit)}
                      className="flex h-11 items-center justify-center rounded-[12px] bg-[#F2F2F7] font-mono text-base font-bold text-[#1D1D1F] transition-colors hover:bg-[#E5E5EA] active:scale-[0.98] dark:bg-[#2C2C2E] dark:text-white dark:hover:bg-[#3A3A3C]"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      setPinInput('');
                    }}
                    className="flex h-11 items-center justify-center rounded-[12px] bg-[#F2F2F7] text-xs font-semibold text-[#636366] transition-colors hover:bg-[#E5E5EA] dark:bg-[#2C2C2E] dark:text-[#AEAEB2] dark:hover:bg-[#3A3A3C]"
                  >
                    Limpar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('0')}
                    className="flex h-11 items-center justify-center rounded-[12px] bg-[#F2F2F7] font-mono text-base font-bold text-[#1D1D1F] transition-colors hover:bg-[#E5E5EA] active:scale-[0.98] dark:bg-[#2C2C2E] dark:text-white dark:hover:bg-[#3A3A3C]"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={handleKeypadBackspace}
                    aria-label="Apagar último dígito"
                    className="flex h-11 items-center justify-center rounded-[12px] bg-[#F2F2F7] text-[#636366] transition-colors hover:bg-[#E5E5EA] dark:bg-[#2C2C2E] dark:text-[#AEAEB2] dark:hover:bg-[#3A3A3C]"
                  >
                    <Delete className="h-4.5 w-4.5" />
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={authBusy}
                  className="ios-btn-primary w-full py-3.5 text-sm"
                >
                  <Lock className="h-4 w-4" />
                  <span>{authBusy ? 'Entrando...' : 'Entrar'}</span>
                </button>
              </form>
            </div>

            <div className="mt-6 border-t border-black/[0.06] pt-3.5 text-center text-xs text-[#8E8E93] dark:border-white/[0.08]">
              {authMode === 'local'
                ? 'Acesso por PIN · Modo local ativo neste navegador'
                : 'Acesso exclusivo com PIN · Dados salvos localmente no dispositivo'}
            </div>
          </div>
        </main>

        <footer className="mx-auto w-full max-w-6xl text-center text-xs text-[#8E8E93]">
          El Nathan Transportes · Plataforma Operacional e Financeira
        </footer>
        <OfflineIndicator />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F2F2F7] dark:bg-black">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-black/15 border-t-[#007AFF] dark:border-white/15 dark:border-t-[#0A84FF]" />
          <p className="mt-3 text-sm font-medium text-[#636366] dark:text-[#AEAEB2]">
            Preparando painel...
          </p>
        </div>
      </div>
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.id === activeModule);
  const userLabel =
    activeCloudMember?.displayName ||
    cloudSyncStatus.firebaseEmail ||
    profile.displayName ||
    'El Nathan Transportes';
  const userInitials = getUserInitials(userLabel);
  const roleLabel =
    effectiveUserRole === 'admin'
      ? 'Administrador'
      : effectiveUserRole === 'operador'
      ? 'Operador'
      : 'Visualizador (Leitura)';

  const renderSidebarNav = (onAfterSelect?: () => void) => (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {NAV_GROUPS.map((group) => (
        <div key={group.title}>
          <p className="mb-1.5 px-3 text-[10px] font-bold tracking-[0.08em] text-[#8E8E93] uppercase">
            {group.title}
          </p>
          <div className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveModule(item.id);
                    onAfterSelect?.();
                  }}
                  className={`group flex w-full items-center justify-between rounded-[11px] px-3 py-2.5 text-[13px] font-semibold transition-all duration-150 whitespace-nowrap ${
                    active
                      ? 'bg-[#007AFF]/12 text-[#007AFF] shadow-[inset_0_0_0_1px_rgba(0,122,255,0.14)] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF] dark:shadow-[inset_0_0_0_1px_rgba(10,132,255,0.22)]'
                      : 'text-[#3A3A3C] hover:bg-black/[0.045] hover:text-[#1D1D1F] dark:text-[#EBEBF5]/75 dark:hover:bg-white/[0.07] dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon
                      className={`h-4 w-4 shrink-0 transition-colors ${
                        active
                          ? 'text-[#007AFF] dark:text-[#0A84FF]'
                          : 'text-[#636366] group-hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:group-hover:text-white'
                      }`}
                    />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'pagamentos' && pendingPaymentsCount > 0 && (
                    <span
                      className={`font-mono text-xs font-bold ${
                        active
                          ? 'text-[#007AFF] dark:text-[#0A84FF]'
                          : 'text-[#B45309] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {pendingPaymentsCount}
                    </span>
                  )}
                  {item.id === 'agenciadores' && pendingAgentCommissionsCount > 0 && (
                    <span
                      className={`font-mono text-xs font-bold ${
                        active
                          ? 'text-[#007AFF] dark:text-[#0A84FF]'
                          : 'text-[#AF52DE] dark:text-[#BF5AF2]'
                      }`}
                    >
                      {pendingAgentCommissionsCount}
                    </span>
                  )}
                  {item.id === 'receber' && pendingReceivablesCount > 0 && (
                    <span className="font-mono text-xs font-bold text-[#007AFF] dark:text-[#0A84FF]">
                      {pendingReceivablesCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-screen text-[#1D1D1F] dark:text-[#F5F5F7]">
      {/* Desktop iPadOS / macOS Vibrancy Sidebar */}
      <aside className="ios-glass sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-black/[0.06] lg:flex dark:border-white/[0.08]">
        <div className="flex h-16 items-center gap-3 border-b border-black/[0.06] px-5 dark:border-white/[0.08]">
          <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#007AFF] text-white shadow-[0_4px_12px_-3px_rgba(0,122,255,0.55)] dark:bg-[#0A84FF]">
            <Truck className="h-4 w-4" />
          </div>
          <div className="min-w-0 leading-tight">
            <span className="block truncate font-display text-[13px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              EL NATHAN INTELIGENTE
            </span>
            <span className="block truncate text-[10px] font-medium text-[#8E8E93]">
              El Nathan Transportes
            </span>
          </div>
        </div>

        {renderSidebarNav()}

        <div className="border-t border-black/[0.06] p-3.5 dark:border-white/[0.08]">
          <div className="flex items-center gap-2.5 rounded-[12px] bg-black/[0.035] px-2.5 py-2 dark:bg-white/[0.05]">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#007AFF]/14 font-display text-xs font-bold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]">
              {userInitials}
            </div>
            <div className="min-w-0 flex-1 text-xs">
              <p className="truncate font-semibold text-[#1D1D1F] dark:text-white">
                {userLabel}
              </p>
              <p className="truncate text-[11px] text-[#8E8E93]">{roleLabel}</p>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Slide-Over Sheet Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="ios-glass relative z-10 flex w-72 flex-col border-r border-black/[0.08] dark:border-white/[0.12]">
            <div className="flex h-14 items-center justify-between border-b border-black/[0.06] px-5 dark:border-white/[0.08]">
              <div className="flex items-center gap-2.5">
                <div className="flex h-7 w-7 items-center justify-center rounded-[9px] bg-[#007AFF] text-white dark:bg-[#0A84FF]">
                  <Truck className="h-3.5 w-3.5" />
                </div>
                <span className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                  EL NATHAN INTELIGENTE
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
                aria-label="Fechar menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderSidebarNav(() => setMobileMenuOpen(false))}
            <div className="border-t border-black/[0.06] p-3.5 dark:border-white/[0.08]">
              <div className="flex items-center gap-2.5 rounded-[12px] bg-black/[0.035] px-2.5 py-2 dark:bg-white/[0.05]">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#007AFF]/14 font-display text-xs font-bold text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#0A84FF]">
                  {userInitials}
                </div>
                <div className="min-w-0 flex-1 text-xs">
                  <p className="truncate font-semibold text-[#1D1D1F] dark:text-white">
                    {userLabel}
                  </p>
                  <p className="truncate text-[11px] text-[#8E8E93]">{roleLabel}</p>
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 lg:pb-0">
        <header className="ios-glass sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-black/[0.06] px-4 sm:h-16 sm:px-6 dark:border-white/[0.08]">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-full text-[#1D1D1F] hover:bg-black/[0.05] lg:hidden dark:text-white dark:hover:bg-white/[0.08]"
              aria-label="Abrir menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden text-[#8E8E93] sm:inline">El Nathan Transportes</span>
              <span className="hidden text-[#C7C7CC] dark:text-[#48484A] sm:inline">/</span>
              <span className="truncate font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                {currentNav?.label}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                if (
                  (cloudSyncStatus.state === 'error' || cloudSyncStatus.state === 'offline') &&
                  cloudSyncStatus.pendingCount === 0
                ) {
                  setActiveModule('admin');
                  return;
                }
                const status = await forceCloudResync(user);
                if (status.state === 'synced' && status.pendingCount === 0) {
                  notify('Nuvem Firebase sincronizada.');
                } else if (status.pendingCount > 0) {
                  notify(
                    `${status.pendingCount} alteração(ões) na fila aguardando conexão com a nuvem.`
                  );
                } else {
                  setActiveModule('admin');
                }
              }}
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors sm:inline-flex ${
                cloudSyncStatus.state === 'synced' && cloudSyncStatus.pendingCount === 0
                  ? 'border-[#34C759]/30 bg-[#34C759]/10 text-[#15803D] dark:border-[#30D158]/30 dark:bg-[#30D158]/15 dark:text-[#30D158]'
                  : cloudSyncStatus.state === 'syncing' || cloudSyncStatus.pendingCount > 0
                  ? 'border-[#007AFF]/30 bg-[#007AFF]/10 text-[#0051D5] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/15 dark:text-[#64D2FF]'
                  : 'border-amber-400/40 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-300'
              }`}
              title={
                cloudSyncStatus.lastError ||
                (cloudSyncStatus.pendingCount > 0
                  ? `${cloudSyncStatus.pendingCount} alteração(ões) salva(s) localmente aguardando envio à nuvem`
                  : cloudSyncStatus.state === 'synced'
                  ? 'Sincronizado com Firebase · Clique para re-sincronizar'
                  : 'Sincronização em modo local · Clique para configurar na Administração')
              }
            >
              {cloudSyncStatus.state === 'syncing' ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : cloudSyncStatus.state === 'synced' && cloudSyncStatus.pendingCount === 0 ? (
                <Cloud className="h-3 w-3" />
              ) : (
                <CloudOff className="h-3 w-3" />
              )}
              <span>
                {cloudSyncStatus.pendingCount > 0
                  ? `Fila (${cloudSyncStatus.pendingCount})`
                  : cloudSyncStatus.state === 'synced'
                  ? 'Nuvem'
                  : cloudSyncStatus.state === 'syncing'
                  ? 'Sincronizando'
                  : 'Local'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="ios-btn-secondary py-1.5"
              title="Spotlight (Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
              <span className="hidden sm:inline">Busca rápida</span>
              <span className="hidden font-mono text-[10px] text-[#8E8E93] md:inline">⌘K</span>
            </button>
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-black/[0.08] bg-[#F2F2F7] text-[#1D1D1F] transition-colors hover:bg-[#E5E5EA] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:hover:bg-[#3A3A3C]"
              aria-label="Alternar tema"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLockSession}
              className="ios-btn-secondary"
              title="Bloquear painel com PIN"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        </header>

        {toastMsg && (
          <div className="fixed bottom-16 right-4 z-50 flex items-center gap-2.5 rounded-[16px] border border-white/15 bg-[#1D1D1F]/92 px-4 py-3 text-xs font-semibold text-white shadow-2xl backdrop-blur-xl lg:bottom-5 dark:bg-[#2C2C2E]/95">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#30D158]" />
            <span>{toastMsg}</span>
          </div>
        )}

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-7">
          <div key={activeModule} className="ios-view-enter">
            {activeModule === 'assistente' && (
              <AIAssistantView
                user={user}
                authorizedUids={authorizedUids}
                drivers={drivers}
                agents={agents}
                clients={clients}
                categories={categories}
                trips={trips}
                tolls={tolls}
                invoices={clientInvoices}
                payments={payments}
                agentPayments={agentPayments}
                settings={activeSettings}
                pricingConfig={activePricingConfig}
                canEdit={canEdit}
                isAdmin={isAdmin}
                preselectDriverRequest={preselectDriverRequest}
                duplicateTripRequest={duplicateTripRequest}
                manualDraftSignal={manualDraftSignal}
                onOpenDriverModal={() => {
                  setActiveModule('motoristas');
                  setDriverModalSignal((s) => s + 1);
                }}
                onTripSaved={notify}
                onEditTrip={(trip) => {
                  setEditTripRequest({ tripId: trip.id, nonce: Date.now() });
                  setActiveModule('viagens');
                }}
                onViewAllTrips={() => setActiveModule('viagens')}
              />
            )}

            {activeModule === 'dashboard' && (
              <DashboardView
                trips={trips}
                tolls={tolls}
                drivers={drivers}
                clients={clients}
                categories={categories}
                invoices={clientInvoices}
                payments={payments}
                agentPayments={agentPayments}
                onGoToAssistant={() => setActiveModule('assistente')}
                onNavigate={(mod) => setActiveModule(mod)}
              />
            )}

            {activeModule === 'viagens' && (
              <TripsView
                user={user}
                authorizedUids={authorizedUids}
                trips={trips}
                tolls={tolls}
                drivers={drivers}
                agents={agents}
                clients={clients}
                auditLogs={auditLogs}
                settings={activeSettings}
                pricingConfig={activePricingConfig}
                canEdit={canEdit}
                isAdmin={isAdmin}
                editTripRequest={editTripRequest}
                viewTripRequest={viewTripRequest}
                onDuplicateTrip={(trip) => {
                  setDuplicateTripRequest({ trip, nonce: Date.now() });
                  setActiveModule('assistente');
                }}
                onNotify={notify}
              />
            )}

            {activeModule === 'pedagios' && (
              <TollsView
                user={user}
                authorizedUids={authorizedUids}
                tolls={tolls}
                trips={trips}
                canEdit={canEdit}
                onNotify={notify}
              />
            )}

            {activeModule === 'motoristas' && (
              <DriversView
                user={user}
                authorizedUids={authorizedUids}
                drivers={drivers}
                trips={trips}
                payments={payments}
                categories={categories}
                canEdit={canEdit}
                isAdmin={isAdmin}
                openModalSignal={driverModalSignal}
                onQuickLaunchTrip={(driverId) => {
                  setActiveModule('assistente');
                  setPreselectDriverRequest({ driverId, nonce: Date.now() });
                }}
                onEditTrip={(trip) => {
                  setEditTripRequest({ tripId: trip.id, nonce: Date.now() });
                  setActiveModule('viagens');
                }}
                onNotify={notify}
              />
            )}

            {activeModule === 'agenciadores' && (
              <AgentsView
                user={user}
                authorizedUids={authorizedUids}
                agents={agents}
                trips={trips}
                agentPayments={agentPayments}
                settings={activeSettings}
                canEdit={canEdit}
                isAdmin={isAdmin}
                openModalSignal={agentModalSignal}
                selectAgentRequest={selectAgentRequest}
                onNotify={notify}
              />
            )}

            {activeModule === 'pagamentos' && (
              <PaymentsView
                user={user}
                authorizedUids={authorizedUids}
                drivers={drivers}
                trips={trips}
                payments={payments}
                settings={activeSettings}
                canEdit={canEdit}
                isAdmin={isAdmin}
                onNotify={notify}
              />
            )}

            {activeModule === 'receber' && (
              <ReceivablesView
                user={user}
                authorizedUids={authorizedUids}
                clients={clients}
                trips={trips}
                invoices={clientInvoices}
                settings={activeSettings}
                canEdit={canEdit}
                isAdmin={isAdmin}
                onNotify={notify}
              />
            )}

            {activeModule === 'relatorios' && (
              <ReportsView
                trips={trips}
                tolls={tolls}
                payments={payments}
                invoices={clientInvoices}
                agents={agents}
                agentPayments={agentPayments}
                drivers={drivers}
                clients={clients}
              />
            )}

            {activeModule === 'admin' && (
              <AdminView
                user={user}
                authorizedUids={authorizedUids}
                isAdmin={isAdmin}
                clients={clients}
                categories={categories}
                pricingTableDoc={activePricingDoc}
                pricingTables={pricingTables}
                pricingConfig={activePricingConfig}
                settings={activeSettings}
                settingsList={settingsList}
                usersList={usersList}
                auditLogs={auditLogs}
                drivers={drivers}
                agents={agents}
                trips={trips}
                tolls={tolls}
                payments={payments}
                agentPayments={agentPayments}
                clientInvoices={clientInvoices}
                cloudSyncStatus={cloudSyncStatus}
                onNotify={notify}
              />
            )}
          </div>
        </main>
      </div>

      {/* iOS Frosted Tab Bar (Mobile) */}
      <nav
        aria-label="Navegação rápida móvel"
        className="ios-glass fixed bottom-0 left-0 right-0 z-30 flex h-13 items-center justify-around border-t border-black/[0.08] lg:hidden dark:border-white/[0.1]"
      >
        {(
          [
            { id: 'assistente', label: 'Lançar', icon: PlusCircle },
            { id: 'viagens', label: 'Viagens', icon: ClipboardList },
            { id: 'motoristas', label: 'Motoristas', icon: Users },
            { id: 'pagamentos', label: 'Pagar', icon: CreditCard },
          ] as Array<{ id: ActiveModule; label: string; icon: React.FC<{ className?: string }> }>
        ).map((item) => {
          const Icon = item.icon;
          const active = activeModule === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveModule(item.id)}
              className={`flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors ${
                active
                  ? 'text-[#007AFF] dark:text-[#0A84FF]'
                  : 'text-[#8E8E93] dark:text-[#8E8E93]'
              }`}
            >
              <Icon className="h-[19px] w-[19px]" />
              <span>{item.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-semibold text-[#8E8E93]"
        >
          <Menu className="h-[19px] w-[19px]" />
          <span>Mais</span>
        </button>
      </nav>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        drivers={drivers}
        agents={agents}
        clients={clients}
        invoices={clientInvoices}
        trips={trips}
        canEdit={canEdit}
        onNavigate={(mod) => setActiveModule(mod)}
        onLaunchDriverTrip={(driverId) => {
          setActiveModule('assistente');
          setPreselectDriverRequest({ driverId, nonce: Date.now() });
        }}
        onViewTrip={(tripId) => {
          setActiveModule('viagens');
          setViewTripRequest({ tripId, nonce: Date.now() });
        }}
        onSelectAgent={(agentId) => {
          setActiveModule('agenciadores');
          setSelectAgentRequest({ agentId, nonce: Date.now() });
        }}
        onNewManualTrip={() => {
          setActiveModule('assistente');
          setManualDraftSignal((s) => s + 1);
        }}
        onNewDriver={() => {
          setActiveModule('motoristas');
          setDriverModalSignal((s) => s + 1);
        }}
        onNewAgent={() => {
          setActiveModule('agenciadores');
          setAgentModalSignal((s) => s + 1);
        }}
      />

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
