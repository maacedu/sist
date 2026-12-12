/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  Cloud,
  CloudOff,
  CreditCard,
  FileSpreadsheet,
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
import { AdminView, type AdminTab } from './components/AdminView';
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
  const [sessionToken, setSessionToken] = useState<string>('local_session');
  const sessionTokenRef = useRef<string>('local_session');
  const directSessionPromiseRef = useRef<Promise<string> | null>(null);
  sessionTokenRef.current = sessionToken;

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
  const [adminTabRequest, setAdminTabRequest] = useState<{
    tab: AdminTab;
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

  const user: AppSessionUser = useMemo(
    () => ({
      uid: 'elnathan_admin',
      email: '',
      displayName: 'El Nathan Transportes',
      phoneNumber: null,
      isAnonymous: false,
      getIdToken: async () => {
        if (sessionTokenRef.current && sessionTokenRef.current !== 'local_session') {
          return sessionTokenRef.current;
        }
        if (directSessionPromiseRef.current) {
          try {
            const resolved = await directSessionPromiseRef.current;
            if (resolved) return resolved;
          } catch {
            // Keep local_session fallback
          }
        }
        return sessionTokenRef.current;
      },
    }),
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
    let pendingSession: Promise<string> | null = null;
    pendingSession = (async (): Promise<string> => {
      try {
        const res = await fetch('/api/auth/direct-session', {
          method: 'POST',
          cache: 'no-store',
          signal: controller.signal,
        });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as { token?: string };
          if (!cancelled && typeof data.token === 'string' && data.token) {
            sessionTokenRef.current = data.token;
            setSessionToken(data.token);
            return data.token;
          }
        }
      } catch {
        // Keep local_session fallback when running without an active backend
      } finally {
        window.clearTimeout(timer);
        if (directSessionPromiseRef.current === pendingSession) {
          directSessionPromiseRef.current = null;
        }
      }
      return sessionTokenRef.current;
    })();
    directSessionPromiseRef.current = pendingSession;
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
      if (directSessionPromiseRef.current === pendingSession) {
        directSessionPromiseRef.current = null;
      }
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
                if (!cloudSyncStatus.firebaseEmail) {
                  setAdminTabRequest({ tab: 'config', nonce: Date.now() });
                  setActiveModule('admin');
                  return;
                }
                if (
                  (cloudSyncStatus.state === 'error' || cloudSyncStatus.state === 'offline') &&
                  cloudSyncStatus.pendingCount === 0
                ) {
                  setAdminTabRequest({ tab: 'config', nonce: Date.now() });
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
                  setAdminTabRequest({ tab: 'config', nonce: Date.now() });
                  setActiveModule('admin');
                }
              }}
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors sm:inline-flex ${
                cloudSyncStatus.state === 'synced' &&
                cloudSyncStatus.pendingCount === 0 &&
                cloudSyncStatus.firebaseEmail
                  ? 'border-[#34C759]/30 bg-[#34C759]/10 text-[#15803D] dark:border-[#30D158]/30 dark:bg-[#30D158]/15 dark:text-[#30D158]'
                  : cloudSyncStatus.state === 'syncing' || cloudSyncStatus.pendingCount > 0
                  ? 'border-[#007AFF]/30 bg-[#007AFF]/10 text-[#0051D5] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/15 dark:text-[#64D2FF]'
                  : 'border-amber-400/40 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-300'
              }`}
              title={
                cloudSyncStatus.lastError ||
                (cloudSyncStatus.pendingCount > 0
                  ? `${cloudSyncStatus.pendingCount} alteração(ões) salva(s) localmente aguardando envio à nuvem`
                  : cloudSyncStatus.state === 'synced' && cloudSyncStatus.firebaseEmail
                  ? `Sincronizado com ${cloudSyncStatus.firebaseEmail} · Clique para re-sincronizar`
                  : cloudSyncStatus.state === 'synced'
                  ? 'Sessão isolada neste site · Clique para conectar sua conta Google e sincronizar com o Netlify'
                  : 'Sincronização em modo local · Clique para conectar sua conta Google em Configurações')
              }
            >
              {cloudSyncStatus.state === 'syncing' ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : cloudSyncStatus.state === 'synced' &&
                cloudSyncStatus.pendingCount === 0 &&
                cloudSyncStatus.firebaseEmail ? (
                <Cloud className="h-3 w-3" />
              ) : (
                <CloudOff className="h-3 w-3" />
              )}
              <span>
                {cloudSyncStatus.pendingCount > 0
                  ? `Fila (${cloudSyncStatus.pendingCount})`
                  : cloudSyncStatus.state === 'synced' && cloudSyncStatus.firebaseEmail
                  ? 'Nuvem'
                  : cloudSyncStatus.state === 'synced'
                  ? 'Só este site'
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
                categories={categories}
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
                requestedTab={adminTabRequest}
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
