import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  History,
  Link2,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  Webhook,
  X,
} from 'lucide-react';
import firebaseConfig from '../../firebase-applet-config.json';
import type { NetlifyDeployRecord, NetlifyMonitorSnapshot } from '../lib/netlifyServer';
import {
  DEFAULT_AGENT_COMMISSION_BY_CATEGORY,
  DEFAULT_BONUS_CAMPAIGNS,
  OFFICIAL_PRICING_CONFIG,
  calculateTripFinancials,
  formatBRL,
  normalizeCategoryKey,
  resolveDefaultAgentCommission,
  runMandatoryFinancialTests,
  type BonusCampaign,
  type OfficialPricingConfig,
  type PricingBracket,
  type TollReimbursementStatus,
} from '../lib/pricing';
import {
  applyBonusCampaignsToPendingTrips,
  buildFullWorkspaceBackupPayload,
  connectGoogleCloudSync,
  createTripWithTolls,
  deleteClientAdmin,
  deleteVehicleCategoryAdmin,
  disconnectGoogleCloudSync,
  forceCloudResync,
  getLastBackupAt,
  makeId,
  recordBackupTimestamp,
  resetWorkspaceForFreshStart,
  restoreWorkspaceFromBackup,
  saveBonusCampaigns,
  saveClient,
  saveDriverWithPII,
  savePricingTable,
  saveVehicleCategory,
  syncTeamAuthorizedUids,
  updateAppSettings,
  updateUserAccess,
  updateVehicleCategory,
} from '../lib/dataService';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { getLocalIsoDate } from '../lib/date';
import {
  downloadCsvTemplate,
  normalizeBrazilianDate,
  parseBrazilianMoney,
  parseSpreadsheetFile,
  pickRowField,
} from '../lib/importers';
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
  RecordStatus,
  Toll,
  Trip,
  UserProfile,
  UserRole,
  VehicleCategory,
} from '../types';

interface AdminViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  isAdmin: boolean;
  clients: Client[];
  categories: VehicleCategory[];
  pricingTableDoc: PricingTableDoc | null;
  pricingTables: PricingTableDoc[];
  pricingConfig: OfficialPricingConfig;
  settings: AppSettings | null;
  settingsList: AppSettings[];
  usersList: UserProfile[];
  auditLogs: AuditLog[];
  drivers: Driver[];
  agents?: Agent[];
  trips: Trip[];
  tolls: Toll[];
  payments: Payment[];
  agentPayments?: AgentCommissionPayment[];
  clientInvoices: ClientInvoice[];
  cloudSyncStatus?: CloudSyncStatus;
  requestedTab?: { tab: AdminTab; nonce: number } | null;
  onNotify: (msg: string) => void;
}

export type AdminTab =
  | 'clientes'
  | 'tabelas'
  | 'bonificacoes'
  | 'veiculos'
  | 'config'
  | 'importar'
  | 'usuarios'
  | 'auditoria';

export const AdminView: React.FC<AdminViewProps> = ({
  user,
  authorizedUids,
  isAdmin,
  clients,
  categories,
  pricingTableDoc,
  pricingTables,
  pricingConfig,
  settings,
  settingsList,
  usersList,
  auditLogs,
  drivers,
  agents = [],
  trips,
  tolls,
  payments,
  agentPayments = [],
  clientInvoices,
  cloudSyncStatus,
  requestedTab,
  onNotify,
}) => {
  const [tab, setTab] = useState<AdminTab>(requestedTab?.tab ?? 'tabelas');
  const [auditSearch, setAuditSearch] = useState('');
  const [syncingTeam, setSyncingTeam] = useState(false);

  useEffect(() => {
    if (requestedTab?.tab) {
      setTab(requestedTab.tab);
    }
  }, [requestedTab]);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(() => getLastBackupAt());
  const [restorePreview, setRestorePreview] = useState<{
    filename: string;
    rawJson: string;
    driversCount: number;
    tripsCount: number;
    paymentsCount: number;
    invoicesCount: number;
  } | null>(null);
  const [pasteBackupOpen, setPasteBackupOpen] = useState(false);
  const [pasteBackupText, setPasteBackupText] = useState('');
  const [exportedBackupJson, setExportedBackupJson] = useState<string | null>(null);
  const backupRestoreInputRef = useRef<HTMLInputElement | null>(null);

  // Bulk CSV/Excel Import
  type ImportTarget = 'drivers' | 'clients' | 'trips';
  interface BulkPreviewRow {
    rowIndex: number;
    label: string;
    detail: string;
    status: 'ready' | 'duplicate' | 'error';
    reason?: string;
    payload?: unknown;
  }
  const [importTarget, setImportTarget] = useState<ImportTarget>('drivers');
  const [importRows, setImportRows] = useState<BulkPreviewRow[]>([]);
  const [importFilename, setImportFilename] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importStatusMsg, setImportStatusMsg] = useState<string | null>(null);
  const bulkFileRef = useRef<HTMLInputElement | null>(null);

  // Client Modal
  const [clientModal, setClientModal] = useState(false);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [confirmDeleteClientId, setConfirmDeleteClientId] = useState<string | null>(null);
  const [savingClient, setSavingClient] = useState(false);
  const [deletingClientId, setDeletingClientId] = useState<string | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);
  const [clientForm, setClientForm] = useState({
    name: '',
    document: '',
    contactName: '',
    phone: '',
    defaultTollRule: 'reembolsavel_cliente' as TollReimbursementStatus,
    status: 'ativo' as RecordStatus,
    notes: '',
  });

  // New Vehicle Category
  const [catCode, setCatCode] = useState('');
  const [catLabel, setCatLabel] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);
  const [busyCategoryId, setBusyCategoryId] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [confirmResetWorkspace, setConfirmResetWorkspace] = useState(false);
  const [resettingWorkspace, setResettingWorkspace] = useState(false);
  const [netlifyCheckBusy, setNetlifyCheckBusy] = useState(false);
  const [netlifyTriggerBusy, setNetlifyTriggerBusy] = useState<false | 'normal' | 'clear_cache'>(false);
  const [netlifyWebhookBusy, setNetlifyWebhookBusy] = useState(false);
  const [netlifyMonitor, setNetlifyMonitor] = useState<NetlifyMonitorSnapshot | null>(null);
  const [netlifyLocalLogs, setNetlifyLocalLogs] = useState<NetlifyDeployRecord[]>(() => {
    try {
      const raw = localStorage.getItem('elnathan_netlify_webhook_logs_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as NetlifyDeployRecord[]).slice(0, 30) : [];
    } catch {
      return [];
    }
  });
  const [deployLogFilter, setDeployLogFilter] = useState<'all' | 'ready' | 'building' | 'error' | 'webhook'>('all');
  const [selectedDeployDetail, setSelectedDeployDetail] = useState<NetlifyDeployRecord | null>(null);
  const [loadingDeployId, setLoadingDeployId] = useState<string | null>(null);
  const [deployDetailError, setDeployDetailError] = useState<string | null>(null);
  const [netlifyCheckResult, setNetlifyCheckResult] = useState<{
    checkedAt: string;
    currentOrigin: string;
    isOnNetlifyProduction: boolean;
    localApiOk: boolean;
    localRuntime: string;
    localDirectAccess: boolean;
    remoteReachable: 'ok' | 'cors_or_offline';
    remoteRuntime?: string;
    remoteNote: string;
    firebaseProjectId: string;
    firebaseSynced: boolean;
  } | null>(null);

  useEscapeKey(clientModal, () => {
    if (!savingClient) setClientModal(false);
  });

  // Editable Pricing Tables
  const [aggBrackets, setAggBrackets] = useState<PricingBracket[]>(pricingConfig.aggregateBrackets);
  const [cliBrackets, setCliBrackets] = useState<PricingBracket[]>(pricingConfig.clientBrackets);
  const [savingTables, setSavingTables] = useState(false);
  const [confirmRestoreFactory, setConfirmRestoreFactory] = useState(false);
  const [newBracketMin, setNewBracketMin] = useState<number>(501);
  const [newBracketMax, setNewBracketMax] = useState<number>(550);
  const [newBracketTarget, setNewBracketTarget] = useState<'both' | 'aggregate' | 'client'>('both');

  // Bonus Campaigns state
  const bonusCampaigns = useMemo(
    () =>
      Array.isArray(pricingConfig.bonusCampaigns)
        ? pricingConfig.bonusCampaigns
        : DEFAULT_BONUS_CAMPAIGNS,
    [pricingConfig.bonusCampaigns]
  );
  const [bonusFormOpen, setBonusFormOpen] = useState(false);
  const [editingBonusId, setEditingBonusId] = useState<string | null>(null);
  const [bonusForm, setBonusForm] = useState({
    name: '',
    startDate: '2026-12-09',
    endDate: '2027-01-02',
    clientId: '',
    clientBonusAmount: 100,
    driverBonusAmount: 100,
    active: true,
  });
  const [savingBonus, setSavingBonus] = useState(false);
  const [applyingBonusId, setApplyingBonusId] = useState<string | null>(null);
  const [confirmDeleteBonusId, setConfirmDeleteBonusId] = useState<string | null>(null);

  const savedPricingSignature = useMemo(
    () =>
      JSON.stringify({
        agg: pricingConfig.aggregateBrackets,
        cli: pricingConfig.clientBrackets,
      }),
    [pricingConfig]
  );

  const editorPricingSignature = useMemo(
    () =>
      JSON.stringify({
        agg: aggBrackets,
        cli: cliBrackets,
      }),
    [aggBrackets, cliBrackets]
  );

  const factoryPricingSignature = useMemo(
    () =>
      JSON.stringify({
        agg: OFFICIAL_PRICING_CONFIG.aggregateBrackets,
        cli: OFFICIAL_PRICING_CONFIG.clientBrackets,
      }),
    []
  );

  const lastSyncedSignatureRef = useRef<string>(savedPricingSignature);

  React.useEffect(() => {
    if (savedPricingSignature === lastSyncedSignatureRef.current) {
      return;
    }
    const editorWasClean = editorPricingSignature === lastSyncedSignatureRef.current;
    lastSyncedSignatureRef.current = savedPricingSignature;
    if (!editorWasClean) {
      return;
    }
    setAggBrackets(pricingConfig.aggregateBrackets);
    setCliBrackets(pricingConfig.clientBrackets);
    const maxExisting = Math.max(
      ...pricingConfig.aggregateBrackets.map((b) => b.maxKm),
      ...pricingConfig.clientBrackets.map((b) => b.maxKm),
      500
    );
    setNewBracketMin(maxExisting + 1);
    setNewBracketMax(maxExisting + 50);
  }, [pricingConfig, savedPricingSignature, editorPricingSignature]);

  const hasUnsavedTableChanges = editorPricingSignature !== savedPricingSignature;
  const isCustomDefaultActive =
    (pricingTableDoc?.version ?? 1) > 1 ||
    (Boolean(pricingTableDoc?.updatedBy) && pricingTableDoc?.updatedBy !== 'Sistema') ||
    savedPricingSignature !== factoryPricingSignature;

  // Settings Form
  const [companyName, setCompanyName] = useState(settings?.companyName || 'El Nathan Transportes');
  const [defaultTollRule, setDefaultTollRule] = useState<TollReimbursementStatus>(
    settings?.defaultTollRule || 'reembolsavel_cliente'
  );
  const [autoReceiveClient, setAutoReceiveClient] = useState(
    settings?.autoReceiveClientOnDriverPay ?? true
  );
  const [defaultClientName, setDefaultClientName] = useState(
    settings?.defaultClientName?.trim() || 'DHL'
  );
  const [defaultAgentId, setDefaultAgentId] = useState(settings?.defaultAgentId || '');
  const [agentRates, setAgentRates] = useState<Record<string, number>>(() => ({
    ...DEFAULT_AGENT_COMMISSION_BY_CATEGORY,
    ...(settings?.agentCommissionByCategory ?? {}),
  }));

  React.useEffect(() => {
    if (settings) {
      setCompanyName(settings.companyName);
      setDefaultTollRule(settings.defaultTollRule);
      setAutoReceiveClient(settings.autoReceiveClientOnDriverPay ?? true);
      setDefaultClientName(settings.defaultClientName?.trim() || 'DHL');
      setDefaultAgentId(settings.defaultAgentId || '');
      setAgentRates({
        ...DEFAULT_AGENT_COMMISSION_BY_CATEGORY,
        ...(settings.agentCommissionByCategory ?? {}),
      });
    }
  }, [settings]);

  const testResults = useMemo(
    () =>
      runMandatoryFinancialTests({
        version: pricingConfig.version,
        aggregateBrackets: aggBrackets,
        clientBrackets: cliBrackets,
      }),
    [aggBrackets, cliBrackets, pricingConfig.version]
  );

  const activeCategoryCodes = useMemo(
    () => categories.filter((c) => c.active).map((c) => c.code),
    [categories]
  );

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter(
      (l) =>
        l.summary.toLowerCase().includes(q) ||
        l.actorEmail.toLowerCase().includes(q) ||
        l.entityType.toLowerCase().includes(q)
    );
  }, [auditLogs, auditSearch]);

  const openClientCreate = () => {
    setEditingClient(null);
    setClientError(null);
    setClientForm({
      name: '',
      document: '',
      contactName: '',
      phone: '',
      defaultTollRule: settings?.defaultTollRule || 'reembolsavel_cliente',
      status: 'ativo',
      notes: '',
    });
    setClientModal(true);
  };

  const openClientEdit = (cli: Client) => {
    setEditingClient(cli);
    setClientError(null);
    setClientForm({
      name: cli.name,
      document: cli.document || '',
      contactName: cli.contactName || '',
      phone: cli.phone || '',
      defaultTollRule: cli.defaultTollRule,
      status: cli.status,
      notes: cli.notes || '',
    });
    setClientModal(true);
  };

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientForm.name.trim()) {
      setClientError('Informe o nome do cliente.');
      return;
    }
    setSavingClient(true);
    setClientError(null);
    try {
      await saveClient({
        user,
        authorizedUids,
        existingClient: editingClient ?? undefined,
        ...clientForm,
      });
      onNotify(`Cliente ${clientForm.name} salvo.`);
      setClientModal(false);
    } catch (err) {
      setClientError(err instanceof Error ? err.message : 'Erro ao salvar cliente.');
    } finally {
      setSavingClient(false);
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catCode.trim() || !catLabel.trim()) return;
    setSavingCategory(true);
    try {
      await saveVehicleCategory({
        user,
        authorizedUids,
        code: catCode,
        label: catLabel,
        description: catDesc,
      });
      onNotify(`Categoria ${catCode.toUpperCase()} cadastrada.`);
      setCatCode('');
      setCatLabel('');
      setCatDesc('');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao cadastrar categoria.');
    } finally {
      setSavingCategory(false);
    }
  };

  const handleAddCustomBracket = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    const min = Math.floor(Number(newBracketMin));
    const max = Math.floor(Number(newBracketMax));
    if (min <= 500 || max < min || max > 5000) {
      onNotify('Faixas adicionais devem começar acima de 500 km (501 até 5000 km).');
      return;
    }

    const overlaps = (list: PricingBracket[]) =>
      list.some((b) => min <= b.maxKm && max >= b.minKm);

    if (
      (newBracketTarget === 'both' || newBracketTarget === 'aggregate') &&
      overlaps(aggBrackets)
    ) {
      onNotify(`A faixa ${min}–${max} km conflita com uma faixa existente na tabela dos agregados.`);
      return;
    }
    if (
      (newBracketTarget === 'both' || newBracketTarget === 'client') &&
      overlaps(cliBrackets)
    ) {
      onNotify(`A faixa ${min}–${max} km conflita com uma faixa existente na tabela dos clientes.`);
      return;
    }

    const baseRates: Record<string, number> = {};
    for (const code of activeCategoryCodes) {
      baseRates[code] = 0;
    }
    const label = `${min}–${max}`;

    if (newBracketTarget === 'both' || newBracketTarget === 'aggregate') {
      setAggBrackets((prev) =>
        [
          ...prev,
          { id: `custom_agg_${min}_${max}_${Date.now()}`, minKm: min, maxKm: max, label, rates: { ...baseRates } },
        ].sort((a, b) => a.minKm - b.minKm)
      );
    }
    if (newBracketTarget === 'both' || newBracketTarget === 'client') {
      setCliBrackets((prev) =>
        [
          ...prev,
          { id: `custom_cli_${min}_${max}_${Date.now()}`, minKm: min, maxKm: max, label, rates: { ...baseRates } },
        ].sort((a, b) => a.minKm - b.minKm)
      );
    }

    setNewBracketMin(max + 1);
    setNewBracketMax(max + 50);
    onNotify(`Faixa ${label} km adicionada. Preencha os valores e clique em "Salvar Tabelas".`);
  };

  const handleSaveTables = async () => {
    setSavingTables(true);
    try {
      const nextVersion = await savePricingTable({
        user,
        authorizedUids,
        tableDoc: pricingTableDoc,
        aggregateBrackets: aggBrackets,
        clientBrackets: cliBrackets,
      });
      lastSyncedSignatureRef.current = editorPricingSignature;
      setConfirmRestoreFactory(false);
      onNotify(
        `Tabela salva e definida como padrão na Administração (Versão ${nextVersion}). Todas as novas rotas usarão esses valores.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao salvar tabelas.');
    } finally {
      setSavingTables(false);
    }
  };

  const handleDiscardUnsavedTableChanges = () => {
    setAggBrackets(pricingConfig.aggregateBrackets);
    setCliBrackets(pricingConfig.clientBrackets);
    lastSyncedSignatureRef.current = savedPricingSignature;
    onNotify('Alterações não salvas descartadas. Valores do padrão atual restaurados.');
  };

  const handleRestoreOfficialTables = () => {
    setAggBrackets(OFFICIAL_PRICING_CONFIG.aggregateBrackets);
    setCliBrackets(OFFICIAL_PRICING_CONFIG.clientBrackets);
    setConfirmRestoreFactory(false);
    onNotify(
      'Valores originais de fábrica carregados no editor. Clique em "Salvar e Manter como Padrão" para aplicar.'
    );
  };

  const formatBrDate = (iso: string) => {
    const parts = iso.split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : iso;
  };

  const openNewBonusForm = () => {
    setEditingBonusId(null);
    setBonusForm({
      name: '',
      startDate: getLocalIsoDate(),
      endDate: getLocalIsoDate(),
      clientId: '',
      clientBonusAmount: 100,
      driverBonusAmount: 100,
      active: true,
    });
    setBonusFormOpen(true);
  };

  const openEditBonusForm = (campaign: BonusCampaign) => {
    setEditingBonusId(campaign.id);
    setBonusForm({
      name: campaign.name,
      startDate: campaign.startDate,
      endDate: campaign.endDate,
      clientId: campaign.clientId || '',
      clientBonusAmount: campaign.clientBonusAmount,
      driverBonusAmount: campaign.driverBonusAmount,
      active: campaign.active,
    });
    setBonusFormOpen(true);
  };

  const handleSaveBonusCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    const cleanName = bonusForm.name.trim();
    if (!cleanName) {
      onNotify('Informe o nome da campanha de bonificação.');
      return;
    }
    if (!bonusForm.startDate || !bonusForm.endDate || bonusForm.endDate < bonusForm.startDate) {
      onNotify('A data final deve ser igual ou posterior à data inicial.');
      return;
    }

    const selectedClient = clients.find((c) => c.id === bonusForm.clientId);
    const nextItem: BonusCampaign = {
      id: editingBonusId || makeId('bon'),
      name: cleanName,
      startDate: bonusForm.startDate,
      endDate: bonusForm.endDate,
      clientBonusAmount: Math.max(0, Number(bonusForm.clientBonusAmount || 0)),
      driverBonusAmount: Math.max(0, Number(bonusForm.driverBonusAmount || 0)),
      active: bonusForm.active,
      ...(selectedClient ? { clientId: selectedClient.id, clientName: selectedClient.name } : {}),
    };

    const nextList = editingBonusId
      ? bonusCampaigns.map((c) => (c.id === editingBonusId ? nextItem : c))
      : [nextItem, ...bonusCampaigns];

    setSavingBonus(true);
    try {
      await saveBonusCampaigns({
        user,
        authorizedUids,
        tableDoc: pricingTableDoc,
        bonusCampaigns: nextList,
      });
      setBonusFormOpen(false);
      setEditingBonusId(null);
      onNotify(
        `Bonificação "${cleanName}" (${formatBrDate(nextItem.startDate)} a ${formatBrDate(
          nextItem.endDate
        )}) salva com sucesso.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao salvar bonificação.');
    } finally {
      setSavingBonus(false);
    }
  };

  const handleToggleBonusCampaign = async (campaign: BonusCampaign) => {
    if (!isAdmin) return;
    setSavingBonus(true);
    try {
      const nextList = bonusCampaigns.map((c) =>
        c.id === campaign.id ? { ...c, active: !c.active } : c
      );
      await saveBonusCampaigns({
        user,
        authorizedUids,
        tableDoc: pricingTableDoc,
        bonusCampaigns: nextList,
      });
      onNotify(
        `Bonificação "${campaign.name}" ${!campaign.active ? 'ativada' : 'pausada'}.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao atualizar bonificação.');
    } finally {
      setSavingBonus(false);
    }
  };

  const handleDeleteBonusCampaign = async (id: string) => {
    if (!isAdmin) return;
    setSavingBonus(true);
    try {
      const nextList = bonusCampaigns.filter((c) => c.id !== id);
      await saveBonusCampaigns({
        user,
        authorizedUids,
        tableDoc: pricingTableDoc,
        bonusCampaigns: nextList,
      });
      setConfirmDeleteBonusId(null);
      onNotify('Campanha de bonificação removida.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao remover bonificação.');
    } finally {
      setSavingBonus(false);
    }
  };

  const handleApplyBonusToPending = async (campaign: BonusCampaign) => {
    if (!isAdmin) return;
    setApplyingBonusId(campaign.id);
    try {
      const result = await applyBonusCampaignsToPendingTrips({
        user,
        authorizedUids,
        pricingConfig: {
          ...pricingConfig,
          bonusCampaigns,
        },
        startDate: campaign.startDate,
        endDate: campaign.endDate,
        clientId: campaign.clientId,
      });
      if (result.updatedCount === 0 && result.skippedInvoicedCount === 0) {
        onNotify(
          `Todas as viagens pendentes de ${formatBrDate(campaign.startDate)} a ${formatBrDate(
            campaign.endDate
          )} já estão atualizadas.`
        );
      } else {
        onNotify(
          `Bonificação aplicada em ${result.updatedCount} viagem(ns) pendente(s)${
            result.skippedInvoicedCount > 0
              ? ` (${result.skippedInvoicedCount} já faturada(s) mantida(s) sem alteração)`
              : ''
          }.`
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao aplicar bonificação nas viagens.');
    } finally {
      setApplyingBonusId(null);
    }
  };

  const handleDeleteClient = async (cli: Client) => {
    const hasLinks =
      trips.some((t) => t.clientId === cli.id) ||
      clientInvoices.some((inv) => inv.clientId === cli.id);
    if (hasLinks) {
      onNotify(
        `Cliente ${cli.name} possui viagens/faturas vinculadas. Altere a situação para Inativo para preservar o histórico.`
      );
      setConfirmDeleteClientId(null);
      return;
    }
    setDeletingClientId(cli.id);
    try {
      await deleteClientAdmin({ user, authorizedUids, client: cli });
      onNotify(`Cliente ${cli.name} excluído.`);
      setConfirmDeleteClientId(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao excluir cliente.');
    } finally {
      setDeletingClientId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingSettings(true);
    try {
      await updateAppSettings({
        user,
        authorizedUids,
        settings,
        updates: {
          companyName,
          defaultTollRule,
          requireConfirmationBeforeSave: settings.requireConfirmationBeforeSave ?? true,
          autoReceiveClientOnDriverPay: autoReceiveClient,
          defaultClientName,
          defaultAgentId,
          agentCommissionByCategory: agentRates,
        },
      });
      onNotify('Configurações operacionais salvas.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSyncTeamAccess = async () => {
    if (!isAdmin) return;
    setSyncingTeam(true);
    try {
      const teamUids = usersList.filter((u) => u.status === 'ativo').map((u) => u.uid);
      const count = await syncTeamAuthorizedUids({
        user,
        teamUids,
        drivers,
        agents,
        clients,
        categories,
        pricingTables,
        settingsList,
        trips,
        tolls,
        payments,
        agentPayments,
        clientInvoices,
      });
      onNotify(`Permissões da equipe sincronizadas em ${count} registros.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao sincronizar equipe.');
    } finally {
      setSyncingTeam(false);
    }
  };

  const handleDownloadBackup = async () => {
    const backup = buildFullWorkspaceBackupPayload();
    const jsonText = JSON.stringify(backup, null, 2);
    const filename = `elnathan_backup_${getLocalIsoDate()}.json`;

    const win = window as Window & {
      showSaveFilePicker?: (options?: {
        suggestedName?: string;
        types?: Array<{ description?: string; accept: Record<string, string[]> }>;
      }) => Promise<{
        createWritable: () => Promise<{
          write: (data: string) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    };

    if (window.self === window.top && typeof win.showSaveFilePicker === 'function') {
      try {
        const fileHandle = await win.showSaveFilePicker({
          suggestedName: filename,
          types: [
            {
              description: 'Arquivo de Backup JSON',
              accept: { 'application/json': ['.json'] },
            },
          ],
        });
        const writable = await fileHandle.createWritable();
        await writable.write(jsonText);
        await writable.close();
        const ts = recordBackupTimestamp();
        setLastBackupAt(ts);
        setExportedBackupJson(null);
        onNotify('Backup salvo diretamente no seu computador!');
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fallback to standard browser download below
      }
    }

    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);

    if (window.self !== window.top) {
      setExportedBackupJson(jsonText);
    }

    const ts = recordBackupTimestamp();
    setLastBackupAt(ts);
    onNotify('Backup JSON gerado para salvar no seu computador.');
  };

  const handleCopyBackupJson = async () => {
    try {
      const backup = buildFullWorkspaceBackupPayload();
      await navigator.clipboard.writeText(JSON.stringify(backup, null, 2));
      const ts = recordBackupTimestamp();
      setLastBackupAt(ts);
      onNotify('Backup JSON copiado para a área de transferência.');
    } catch {
      onNotify('Não foi possível copiar automaticamente. Use Baixar Backup JSON.');
    }
  };

  const handleParsePastedBackup = () => {
    try {
      const parsed = JSON.parse(pasteBackupText) as Record<string, unknown>;
      if (!parsed || !Array.isArray(parsed.drivers) || !Array.isArray(parsed.trips)) {
        onNotify('Texto JSON incompatível com backup do EL NATHAN INTELIGENTE.');
        return;
      }
      setRestorePreview({
        filename: 'Backup colado manualmente',
        rawJson: pasteBackupText,
        driversCount: parsed.drivers.length,
        tripsCount: parsed.trips.length,
        paymentsCount: Array.isArray(parsed.payments) ? parsed.payments.length : 0,
        invoicesCount: Array.isArray(parsed.clientInvoices) ? parsed.clientInvoices.length : 0,
      });
      setPasteBackupOpen(false);
    } catch {
      onNotify('O texto colado não é um JSON válido.');
    }
  };

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!parsed || !Array.isArray(parsed.drivers) || !Array.isArray(parsed.trips)) {
        onNotify('Arquivo JSON incompatível com backup do EL NATHAN INTELIGENTE.');
        return;
      }
      setRestorePreview({
        filename: file.name,
        rawJson: text,
        driversCount: parsed.drivers.length,
        tripsCount: parsed.trips.length,
        paymentsCount: Array.isArray(parsed.payments) ? parsed.payments.length : 0,
        invoicesCount: Array.isArray(parsed.clientInvoices) ? parsed.clientInvoices.length : 0,
      });
    } catch {
      onNotify('Não foi possível ler o arquivo JSON selecionado.');
    }
  };

  const handleConfirmRestoreBackup = async () => {
    if (!restorePreview || !isAdmin) return;
    setRestoreBusy(true);
    try {
      const res = await restoreWorkspaceFromBackup({
        user,
        authorizedUids,
        rawJson: restorePreview.rawJson,
      });
      setLastBackupAt(getLastBackupAt());
      setRestorePreview(null);
      onNotify(
        `Backup restaurado: ${res.driversCount} motorista(s), ${res.tripsCount} viagem(ns) e ${res.paymentsCount} pagamento(s).`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao restaurar backup JSON.');
    } finally {
      setRestoreBusy(false);
    }
  };

  const handleForceCloudResync = async () => {
    setCloudBusy(true);
    try {
      const res = await forceCloudResync(user);
      if (res.state === 'synced') {
        onNotify('Sincronização com a nuvem Firebase concluída.');
      } else {
        onNotify(res.lastError || 'Não foi possível conectar à nuvem no momento.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Falha na sincronização com a nuvem.');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleConnectGoogleCloud = async () => {
    setCloudBusy(true);
    try {
      const res = await connectGoogleCloudSync(user);
      if (res.state === 'synced') {
        onNotify(
          `Conta Google conectada (${res.firebaseEmail || 'ativa'}) e dados sincronizados.`
        );
      } else {
        onNotify(res.lastError || 'Autenticação concluída. Aguardando sincronização.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao conectar conta Google.');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleDisconnectGoogleCloud = async () => {
    setCloudBusy(true);
    try {
      await disconnectGoogleCloudSync(user);
      onNotify('Sessão Google desconectada. Sistema mantido com cópia local.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao desconectar conta Google.');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleCopyDeployValue = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`${label} copiado: ${text}`);
    } catch {
      onNotify(`Não foi possível copiar automaticamente. Valor: ${text}`);
    }
  };

  const handleValidateNetlifyDeploy = async () => {
    setNetlifyCheckBusy(true);
    const targetOrigin = 'https://sisteminhaw.netlify.app';
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const isOnNetlifyProduction = currentOrigin.toLowerCase().includes('sisteminhaw.netlify.app');

    let localApiOk = false;
    let localRuntime = 'indisponível';
    let localDirectAccess = false;

    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 4500);
      try {
        const [healthRes, authRes] = await Promise.all([
          fetch('/api/health', { cache: 'no-store', signal: controller.signal }),
          fetch('/api/auth/status', { cache: 'no-store', signal: controller.signal }),
        ]);
        if (healthRes.ok) {
          const hData = (await healthRes.json()) as { status?: string; runtime?: string };
          localApiOk = hData.status === 'ok';
          localRuntime = hData.runtime || 'express';
        }
        if (authRes.ok) {
          const aData = (await authRes.json()) as { directAccess?: boolean };
          localDirectAccess = Boolean(aData.directAccess);
        }
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      // ignore local check error
    }

    let remoteReachable: 'ok' | 'cors_or_offline' = 'cors_or_offline';
    let remoteRuntime: string | undefined;
    let remoteNote = '';

    if (isOnNetlifyProduction) {
      remoteReachable = localApiOk ? 'ok' : 'cors_or_offline';
      remoteRuntime = localRuntime;
      remoteNote = localApiOk
        ? 'Você já está acessando diretamente em sisteminhaw.netlify.app e a API /api/health respondeu normalmente.'
        : 'Você está em sisteminhaw.netlify.app, mas a função /api/health não respondeu. Confira o deploy em Functions na Netlify.';
    } else {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 5000);
        try {
          const remoteRes = await fetch(`${targetOrigin}/api/health`, {
            cache: 'no-store',
            signal: controller.signal,
          });
          if (remoteRes.ok) {
            const rData = (await remoteRes.json()) as { status?: string; runtime?: string };
            if (rData.status === 'ok') {
              remoteReachable = 'ok';
              remoteRuntime = rData.runtime || 'netlify';
              remoteNote = `Endpoint remoto ${targetOrigin}/api/health online e atualizado (runtime: ${remoteRuntime}).`;
            } else {
              remoteNote = `O endereço ${targetOrigin}/api/health respondeu sem status ok. Verifique a aba Deploys na Netlify.`;
            }
          } else {
            remoteNote = `O site respondeu HTTP ${remoteRes.status} em ${targetOrigin}/api/health. Confira o último deploy e redirecionamentos do netlify.toml.`;
          }
        } finally {
          window.clearTimeout(timer);
        }
      } catch {
        remoteNote =
          'O navegador bloqueou a leitura cruzada de outro domínio ou o site remoto ainda está com a versão anterior. Clique em "Testar /api/health" para abrir em nova aba e confirmar {"status":"ok"}.';
      }
    }

    setNetlifyCheckResult({
      checkedAt: new Date().toLocaleTimeString('pt-BR'),
      currentOrigin: currentOrigin || 'Navegador',
      isOnNetlifyProduction,
      localApiOk,
      localRuntime,
      localDirectAccess,
      remoteReachable,
      remoteRuntime,
      remoteNote,
      firebaseProjectId: firebaseConfig.projectId,
      firebaseSynced: cloudSyncStatus?.state === 'synced',
    });

    try {
      const token = await user.getIdToken();
      if (token && token !== 'local_session') {
        const monRes = await fetch('/api/netlify/monitor', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (monRes.ok) {
          const snap = (await monRes.json()) as NetlifyMonitorSnapshot;
          setNetlifyMonitor(snap);
          if (Array.isArray(snap.webhookEvents) && snap.webhookEvents.length > 0) {
            persistLocalNetlifyLogs([...snap.webhookEvents, ...netlifyLocalLogs]);
          }
        }
      }
    } catch {
      // Ignore monitor error when running purely offline
    }

    setNetlifyCheckBusy(false);
    onNotify('Monitoramento e validação Netlify atualizados.');
  };

  const persistLocalNetlifyLogs = (items: NetlifyDeployRecord[]) => {
    const seen = new Set<string>();
    const deduped: NetlifyDeployRecord[] = [];
    for (const item of items) {
      const key = `${item.id}:${item.state}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
      if (deduped.length >= 30) break;
    }
    deduped.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    setNetlifyLocalLogs(deduped);
    try {
      localStorage.setItem('elnathan_netlify_webhook_logs_v1', JSON.stringify(deduped));
    } catch {
      // ignore storage quota errors
    }
  };

  const mergedNetlifyLogs = useMemo(() => {
    const combined = [
      ...(netlifyMonitor?.deploys ?? []),
      ...(netlifyMonitor?.webhookEvents ?? []),
      ...netlifyLocalLogs,
    ];
    const seen = new Set<string>();
    const out: NetlifyDeployRecord[] = [];
    for (const item of combined) {
      const key = `${item.id}:${item.state}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [netlifyMonitor, netlifyLocalLogs]);

  const filteredNetlifyLogs = useMemo(() => {
    return mergedNetlifyLogs.filter((item) => {
      if (deployLogFilter === 'ready') return ['ready', 'published', 'success'].includes(item.state);
      if (deployLogFilter === 'building') return ['building', 'enqueued', 'new', 'uploading', 'processing'].includes(item.state);
      if (deployLogFilter === 'error') return ['error', 'failed', 'canceled', 'cancelled'].includes(item.state);
      if (deployLogFilter === 'webhook') return item.source === 'webhook' || item.source === 'test';
      return true;
    });
  }, [mergedNetlifyLogs, deployLogFilter]);

  const handleTriggerNetlifyBuild = async (clearCache: boolean) => {
    setNetlifyTriggerBusy(clearCache ? 'clear_cache' : 'normal');
    try {
      const token = await user.getIdToken();
      if (!token || token === 'local_session') {
        onNotify('Servidor backend inativo no momento. Conecte o site na Netlify ou inicie o servidor.');
        return;
      }
      const res = await fetch('/api/netlify/trigger-build', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ clearCache }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok) {
        onNotify(data.message || data.error || 'Build Hook não configurado no servidor.');
      } else {
        onNotify(data.message || 'Build disparado no Netlify!');
        await handleValidateNetlifyDeploy();
      }
    } catch {
      onNotify('Falha ao acionar Build Hook do Netlify.');
    } finally {
      setNetlifyTriggerBusy(false);
    }
  };

  const handleTestNetlifyWebhook = async () => {
    setNetlifyWebhookBusy(true);
    try {
      const token = await user.getIdToken();
      if (!token || token === 'local_session') {
        onNotify('Sessão backend indisponível para simular o webhook.');
        return;
      }
      const res = await fetch('/api/netlify/webhook/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      const data = (await res.json()) as { event?: NetlifyDeployRecord; error?: string };
      if (!res.ok || !data.event) {
        onNotify(data.error || 'Erro ao simular evento de webhook.');
        return;
      }
      persistLocalNetlifyLogs([data.event, ...netlifyLocalLogs]);
      setSelectedDeployDetail(data.event);
      setDeployDetailError(null);
      onNotify('Webhook de teste recebido e registrado no histórico de logs.');
      await handleValidateNetlifyDeploy();
    } catch {
      onNotify('Não foi possível testar o endpoint de webhook agora.');
    } finally {
      setNetlifyWebhookBusy(false);
    }
  };

  const handleInspectDeployLog = async (item: NetlifyDeployRecord) => {
    setSelectedDeployDetail(item);
    setDeployDetailError(null);
    setLoadingDeployId(item.id);
    try {
      const token = await user.getIdToken();
      if (!token || token === 'local_session') return;
      const res = await fetch(`/api/netlify/deploys/${encodeURIComponent(item.id)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as { deploy?: NetlifyDeployRecord };
        if (data.deploy) {
          setSelectedDeployDetail(data.deploy);
        }
      } else if (item.source === 'netlify_api') {
        const errData = (await res.json()) as { error?: string };
        setDeployDetailError(errData.error || 'Detalhes indisponíveis.');
      }
    } catch {
      // Keep basic item details visible
    } finally {
      setLoadingDeployId(null);
    }
  };

  const handleClearNetlifyWebhookLogs = async () => {
    setNetlifyLocalLogs([]);
    setSelectedDeployDetail(null);
    try {
      localStorage.removeItem('elnathan_netlify_webhook_logs_v1');
    } catch {
      // ignore
    }
    try {
      const token = await user.getIdToken();
      if (token && token !== 'local_session') {
        await fetch('/api/netlify/webhook', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      }
      if (netlifyMonitor) {
        setNetlifyMonitor({ ...netlifyMonitor, webhookEvents: [] });
      }
    } catch {
      // ignore
    }
    onNotify('Histórico local de logs de webhook limpo.');
  };

  const handleResetWorkspace = async () => {
    if (!isAdmin) return;
    setResettingWorkspace(true);
    try {
      await resetWorkspaceForFreshStart(user);
      setConfirmResetWorkspace(false);
      onNotify('Sistema zerado! Pronto para iniciar os novos cadastros.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao zerar os dados.');
    } finally {
      setResettingWorkspace(false);
    }
  };

  const handleBulkSpreadsheetFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportBusy(true);
    setImportStatusMsg(null);
    setImportFilename(file.name);
    try {
      const parsed = await parseSpreadsheetFile(file);
      const todayIso = getLocalIsoDate();
      const preview: BulkPreviewRow[] = [];

      if (importTarget === 'drivers') {
        const existingPlates = new Set(
          drivers.flatMap((d) => d.vehicles.map((v) => v.plate.toUpperCase().replace(/[^A-Z0-9]/g, '')))
        );
        const existingNames = new Set(drivers.map((d) => d.name.trim().toLowerCase()));

        parsed.rows.forEach((row, idx) => {
          const name = pickRowField(row, ['nome', 'motorista', 'nome_completo', 'name']);
          const phone = pickRowField(row, ['telefone', 'celular', 'whatsapp', 'phone']);
          const cpf = pickRowField(row, ['cpf', 'documento']);
          const pixKey = pickRowField(row, ['pix', 'chave_pix', 'pix_key']);
          const rawCat = pickRowField(row, ['categoria', 'veiculo', 'tipo_veiculo', 'category']) || 'VAN';
          const category = normalizeCategoryKey(rawCat);
          const plate = pickRowField(row, ['placa', 'plate'])
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '');
          const model = pickRowField(row, ['modelo', 'model']);

          if (!name || !plate) {
            preview.push({
              rowIndex: idx + 2,
              label: name || '(Sem nome)',
              detail: plate || 'Sem placa',
              status: 'error',
              reason: 'Nome e placa são obrigatórios.',
            });
            return;
          }
          if (existingPlates.has(plate) || existingNames.has(name.toLowerCase())) {
            preview.push({
              rowIndex: idx + 2,
              label: name,
              detail: `${category} · ${plate}`,
              status: 'duplicate',
              reason: 'Motorista ou placa já cadastrado.',
            });
            return;
          }
          existingPlates.add(plate);
          existingNames.add(name.toLowerCase());
          preview.push({
            rowIndex: idx + 2,
            label: name,
            detail: `${category} · ${plate}${phone ? ` · ${phone}` : ''}`,
            status: 'ready',
            payload: {
              name,
              phone: phone || 'Não informado',
              cpf: cpf || 'Não informado',
              pixKey,
              vehicles: [{ id: `veh_${Date.now()}_${idx}`, category, plate, model }],
            },
          });
        });
      } else if (importTarget === 'clients') {
        const existingClients = new Set(clients.map((c) => c.name.trim().toLowerCase()));
        parsed.rows.forEach((row, idx) => {
          const name = pickRowField(row, ['nome', 'cliente', 'razao_social', 'name']);
          const document = pickRowField(row, ['cnpj', 'cpf', 'cnpj_cpf', 'documento']);
          const contactName = pickRowField(row, ['contato', 'responsavel', 'contact']);
          const phone = pickRowField(row, ['telefone', 'celular', 'whatsapp', 'phone']);
          const ruleRaw = pickRowField(row, ['regra_pedagio', 'pedagio', 'toll_rule']).toLowerCase();
          let defaultTollRule: TollReimbursementStatus = settings?.defaultTollRule || 'reembolsavel_cliente';
          if (ruleRaw.includes('motorista') || ruleRaw.includes('adiant')) defaultTollRule = 'adiantado_motorista';
          else if (ruleRaw.includes('empresa')) defaultTollRule = 'pago_empresa';
          else if (ruleRaw.includes('separado')) defaultTollRule = 'acerto_separado';

          if (!name || name.length < 2) {
            preview.push({
              rowIndex: idx + 2,
              label: '(Sem nome)',
              detail: '-',
              status: 'error',
              reason: 'Nome do cliente obrigatório.',
            });
            return;
          }
          if (existingClients.has(name.toLowerCase())) {
            preview.push({
              rowIndex: idx + 2,
              label: name,
              detail: document || 'Sem CNPJ/CPF',
              status: 'duplicate',
              reason: 'Cliente já cadastrado.',
            });
            return;
          }
          existingClients.add(name.toLowerCase());
          preview.push({
            rowIndex: idx + 2,
            label: name,
            detail: `${document || 'Sem doc.'}${phone ? ` · ${phone}` : ''}`,
            status: 'ready',
            payload: { name, document, contactName, phone, defaultTollRule },
          });
        });
      } else {
        const activeAgents = agents.filter((a) => a.status === 'ativo');
        const defaultAgent = settings?.defaultAgentId
          ? activeAgents.find((a) => a.id === settings.defaultAgentId) ?? null
          : null;

        parsed.rows.forEach((row, idx) => {
          const tripDate = normalizeBrazilianDate(
            pickRowField(row, ['data', 'data_viagem', 'date']),
            todayIso
          );
          const driverRaw = pickRowField(row, ['motorista', 'driver', 'nome_motorista']);
          const catRaw = pickRowField(row, ['categoria', 'veiculo', 'category']);
          const plateRaw = pickRowField(row, ['placa', 'plate'])
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '');
          const clientRaw = pickRowField(row, ['cliente', 'client']);
          const agentRaw = pickRowField(row, ['agenciador', 'agente', 'agent', 'nome_agenciador']);
          const agentCommRaw = pickRowField(row, [
            'comissao_agenciador',
            'comissao',
            'agent_commission',
          ]);
          const km = Number(
            String(pickRowField(row, ['km', 'quilometragem', 'distancia'])).replace(',', '.')
          );
          const tollAmt = parseBrazilianMoney(pickRowField(row, ['pedagio', 'pedagios', 'toll']));
          const companyExpenses = parseBrazilianMoney(
            pickRowField(row, ['despesas', 'despesa', 'expenses'])
          );
          const customClient = parseBrazilianMoney(
            pickRowField(row, ['frete_cliente_combinado', 'valor_cliente_combinado'])
          );
          const customAgg = parseBrazilianMoney(
            pickRowField(row, ['frete_agregado_combinado', 'valor_agregado_combinado'])
          );
          const notes = pickRowField(row, ['observacoes', 'obs', 'notes']);

          const matchedDriver = drivers.find(
            (d) =>
              d.name.trim().toLowerCase() === driverRaw.trim().toLowerCase() ||
              (driverRaw.trim().length >= 3 &&
                d.name.trim().toLowerCase().includes(driverRaw.trim().toLowerCase()))
          );
          if (!matchedDriver) {
            preview.push({
              rowIndex: idx + 2,
              label: driverRaw || '(Sem motorista)',
              detail: `${tripDate} · ${km || 0} km`,
              status: 'error',
              reason: 'Motorista não encontrado no cadastro.',
            });
            return;
          }
          if (!Number.isFinite(km) || km <= 0 || km > 5000) {
            preview.push({
              rowIndex: idx + 2,
              label: matchedDriver.name,
              detail: `${tripDate}`,
              status: 'error',
              reason: 'KM inválido (deve ser entre 0,1 e 5000).',
            });
            return;
          }

          const vehicleCategory = catRaw
            ? normalizeCategoryKey(catRaw)
            : matchedDriver.defaultVehicleCategory;
          const vehiclePlate =
            plateRaw ||
            matchedDriver.vehicles.find((v) => v.category.toUpperCase() === vehicleCategory)?.plate ||
            matchedDriver.defaultPlate;
          const matchedClient = clientRaw
            ? clients.find((c) => c.name.trim().toLowerCase() === clientRaw.trim().toLowerCase()) ??
              clients.find((c) => c.name.trim().toLowerCase().includes(clientRaw.trim().toLowerCase())) ??
              null
            : null;
          const tollRule: TollReimbursementStatus =
            matchedClient?.defaultTollRule || settings?.defaultTollRule || 'reembolsavel_cliente';

          const normalizedAgentInput = agentRaw.trim().toLowerCase();
          const explicitlyNoAgent = ['nenhum', 'sem', 'não', 'nao', 'none', '-'].includes(
            normalizedAgentInput
          );
          let matchedAgent = defaultAgent;
          if (agentRaw.trim()) {
            if (explicitlyNoAgent) {
              matchedAgent = null;
            } else {
              matchedAgent =
                activeAgents.find(
                  (a) =>
                    a.name.trim().toLowerCase() === normalizedAgentInput ||
                    (normalizedAgentInput.length >= 3 &&
                      a.name.trim().toLowerCase().includes(normalizedAgentInput))
                ) ?? null;
              if (!matchedAgent) {
                preview.push({
                  rowIndex: idx + 2,
                  label: `${matchedDriver.name} (${vehicleCategory})`,
                  detail: `${tripDate} · Agenciador: ${agentRaw}`,
                  status: 'error',
                  reason: `Agenciador "${agentRaw}" não encontrado ou inativo.`,
                });
                return;
              }
            }
          }

          const hasExplicitAgentComm = agentCommRaw.trim() !== '';
          const agentCommissionAmount = matchedAgent
            ? hasExplicitAgentComm
              ? Math.max(0, parseBrazilianMoney(agentCommRaw))
              : resolveDefaultAgentCommission(vehicleCategory, settings?.agentCommissionByCategory)
            : 0;

          const calc = calculateTripFinancials({
            km,
            vehicleCategory,
            tripDate,
            clientId: matchedClient?.id,
            tolls: tollAmt > 0 ? [{ amount: tollAmt, reimbursementStatus: tollRule }] : [],
            companyExpenses,
            agentCommissionAmount,
            pricingConfig,
            customOverride:
              customClient > 0 && customAgg > 0
                ? { clientBilling: customClient, aggregatePayment: customAgg }
                : null,
          });

          if (calc.outOfRange) {
            preview.push({
              rowIndex: idx + 2,
              label: `${matchedDriver.name} (${vehicleCategory})`,
              detail: `${tripDate} · ${km} km`,
              status: 'error',
              reason: calc.errorMessage || 'KM ou categoria fora da tabela.',
            });
            return;
          }

          preview.push({
            rowIndex: idx + 2,
            label: `${matchedDriver.name} · ${vehicleCategory} (${km} km)`,
            detail: `${tripDate} · Fat. ${formatBRL(calc.clientBilling)} · Agreg. ${formatBRL(
              calc.aggregatePayment
            )}${calc.driverBonusAmount > 0 ? ` (incl. bonif. ${formatBRL(calc.driverBonusAmount)})` : ''}${
              matchedAgent && calc.agentCommissionAmount > 0
                ? ` · Agenc. ${matchedAgent.name} (${formatBRL(calc.agentCommissionAmount)})`
                : ''
            } · Lucro ${formatBRL(calc.netResult)}`,
            status: 'ready',
            payload: {
              driver: matchedDriver,
              vehicleCategory,
              vehiclePlate,
              client: matchedClient,
              clientName: !matchedClient && clientRaw.trim() ? clientRaw.trim() : undefined,
              agent: matchedAgent,
              agentCommissionAmount,
              km,
              tripDate,
              tolls:
                tollAmt > 0
                  ? [
                      {
                        id: `tol_imp_${idx}`,
                        amount: tollAmt,
                        highway: '',
                        plaza: '',
                        paidBy: tollRule === 'adiantado_motorista' ? 'motorista' : 'empresa',
                        paymentMethod: 'tag',
                        tagOperator: 'Sem Parar',
                        reimbursementStatus: tollRule,
                        receiptRef: 'Importado em lote',
                      },
                    ]
                  : [],
              companyExpenses,
              customOverride:
                calc.customNegotiatedPricing && customClient > 0 && customAgg > 0
                  ? { clientBilling: customClient, aggregatePayment: customAgg }
                  : null,
              notes: notes || '',
            },
          });
        });
      }

      setImportRows(preview);
      const readyCount = preview.filter((r) => r.status === 'ready').length;
      setImportStatusMsg(`${preview.length} linha(s) lida(s): ${readyCount} pronta(s) para importar.`);
    } catch (err) {
      setImportStatusMsg(err instanceof Error ? err.message : 'Erro ao ler planilha.');
    } finally {
      setImportBusy(false);
    }
  };

  const handleCommitBulkImport = async () => {
    const readyRows = importRows.filter((r) => r.status === 'ready' && r.payload);
    if (readyRows.length === 0 || !isAdmin) return;

    setImportBusy(true);
    try {
      let imported = 0;
      for (const row of readyRows) {
        if (importTarget === 'drivers') {
          const p = row.payload as {
            name: string;
            phone: string;
            cpf: string;
            pixKey?: string;
            vehicles: Array<{ id: string; category: string; plate: string; model?: string }>;
          };
          await saveDriverWithPII({
            user,
            authorizedUids,
            name: p.name,
            phone: p.phone,
            cpf: p.cpf,
            pixKey: p.pixKey,
            vehicles: p.vehicles,
            status: 'ativo',
            notes: 'Importado em lote',
          });
        } else if (importTarget === 'clients') {
          const p = row.payload as {
            name: string;
            document?: string;
            contactName?: string;
            phone?: string;
            defaultTollRule: TollReimbursementStatus;
          };
          await saveClient({
            user,
            authorizedUids,
            name: p.name,
            document: p.document,
            contactName: p.contactName,
            phone: p.phone,
            defaultTollRule: p.defaultTollRule,
            status: 'ativo',
            notes: 'Importado em lote',
          });
        } else {
          const p = row.payload as Parameters<typeof createTripWithTolls>[0];
          await createTripWithTolls({
            user,
            authorizedUids,
            settings,
            pricingConfig,
            driver: p.driver,
            vehicleCategory: p.vehicleCategory,
            vehiclePlate: p.vehiclePlate,
            client: p.client,
            clientName: p.clientName,
            agent: p.agent,
            agentCommissionAmount: p.agentCommissionAmount,
            km: p.km,
            tripDate: p.tripDate,
            tolls: p.tolls,
            companyExpenses: p.companyExpenses,
            customOverride: p.customOverride,
            notes: p.notes,
            source: 'manual',
          });
        }
        imported++;
      }
      onNotify(`${imported} registro(s) importado(s) em lote com sucesso.`);
      setImportRows([]);
      setImportFilename('');
      setImportStatusMsg(`${imported} registro(s) gravado(s) no banco.`);
    } catch (err) {
      setImportStatusMsg(err instanceof Error ? err.message : 'Erro durante a gravação em lote.');
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Apple Segmented Sub-navigation */}
      <div className="ios-card p-3">
        <div className="ios-segmented w-full sm:w-auto">
          {(
            [
              ['tabelas', 'Tabelas Oficiais'],
              ['bonificacoes', 'Bonificações por Período'],
              ['clientes', 'Clientes'],
              ['veiculos', 'Categorias de Veículos'],
              ['config', 'Configurações & Backup'],
              ['importar', 'Importar Planilhas'],
              ['usuarios', 'Usuários e Permissões'],
              ['auditoria', 'Auditoria & Testes'],
            ] as Array<[AdminTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`ios-segmented-item ${
                tab === key ? 'ios-segmented-active' : 'ios-segmented-idle'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB: TABELAS OFICIAIS */}
      {tab === 'tabelas' && (
        <div className="space-y-6">
          <div className="ios-card flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  Tabelas de Preços (Versão {pricingTableDoc?.version ?? 1})
                </h2>
                {hasUnsavedTableChanges ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                    · Alterações não salvas
                  </span>
                ) : isCustomDefaultActive ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15803D] dark:text-[#30D158]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Padrão Personalizado Ativo
                  </span>
                ) : (
                  <span className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
                    · Padrão Inicial
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-[#636366] dark:text-[#AEAEB2]">
                Qualquer alteração salva aqui passa a ser o padrão permanente da Administração para todas as novas viagens e simulações. Viagens antigas mantêm seus valores originais.
              </p>
            </div>
            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2">
                {hasUnsavedTableChanges && (
                  <button
                    type="button"
                    disabled={savingTables}
                    onClick={handleDiscardUnsavedTableChanges}
                    className="ios-btn-secondary"
                  >
                    Descartar Edições
                  </button>
                )}
                {!confirmRestoreFactory ? (
                  <button
                    type="button"
                    disabled={savingTables}
                    onClick={() => setConfirmRestoreFactory(true)}
                    className="ios-btn-secondary"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restaurar Fábrica
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-[10px] border border-amber-300/70 bg-amber-50 px-2.5 py-1 text-xs dark:border-amber-800/60 dark:bg-amber-950/35">
                    <span className="font-semibold text-amber-900 dark:text-amber-200">
                      Carregar original de fábrica?
                    </span>
                    <button
                      type="button"
                      onClick={handleRestoreOfficialTables}
                      className="rounded-md bg-amber-600 px-2 py-1 font-semibold text-white hover:bg-amber-700"
                    >
                      Sim
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRestoreFactory(false)}
                      className="px-1.5 py-1 font-medium text-[#636366] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:text-white"
                    >
                      Não
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  disabled={savingTables}
                  onClick={handleSaveTables}
                  className="ios-btn-primary"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingTables ? 'Salvando...' : 'Salvar e Manter como Padrão'}
                </button>
              </div>
            )}
          </div>

          <div className="ios-card flex flex-wrap items-center justify-between gap-3 border border-[#007AFF]/20 bg-[#007AFF]/[0.05] px-5 py-3.5 dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.1]">
            <div className="text-xs">
              <p className="font-semibold text-[#1D1D1F] dark:text-white">
                Bonificações por Período ({bonusCampaigns.filter((c) => c.active).length} ativa(s))
              </p>
              <p className="text-[#636366] dark:text-[#AEAEB2]">
                {bonusCampaigns.filter((c) => c.active).length > 0
                  ? bonusCampaigns
                      .filter((c) => c.active)
                      .map(
                        (c) =>
                          `${formatBrDate(c.startDate)} a ${formatBrDate(c.endDate)}: Cliente +${formatBRL(
                            c.clientBonusAmount
                          )} → Motorista +${formatBRL(c.driverBonusAmount)}`
                      )
                      .join(' · ')
                  : 'Nenhuma bonificação por período ativa no momento.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setTab('bonificacoes')}
              className="ios-btn-secondary text-[#007AFF] dark:text-[#0A84FF]"
            >
              Gerenciar Bonificações
            </button>
          </div>

          {isAdmin && (
            <form
              onSubmit={handleAddCustomBracket}
              className="ios-card flex flex-wrap items-end justify-between gap-4 p-5"
            >
              <div>
                <h3 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                  Adicionar Nova Faixa de KM (&gt; 500 km)
                </h3>
                <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  As faixas oficiais de 1 a 500 km são preservadas. Adicione novas faixas estendidas conforme necessidade.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    KM Inicial
                  </label>
                  <input
                    type="number"
                    min={501}
                    max={5000}
                    value={newBracketMin}
                    onChange={(e) => setNewBracketMin(Number(e.target.value))}
                    className="ios-input mt-1 w-24 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    KM Final
                  </label>
                  <input
                    type="number"
                    min={501}
                    max={5000}
                    value={newBracketMax}
                    onChange={(e) => setNewBracketMax(Number(e.target.value))}
                    className="ios-input mt-1 w-24 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Aplicar em
                  </label>
                  <select
                    value={newBracketTarget}
                    onChange={(e) =>
                      setNewBracketTarget(e.target.value as 'both' | 'aggregate' | 'client')
                    }
                    className="ios-input mt-1 py-1.5 text-xs"
                  >
                    <option value="both">Ambas as Tabelas</option>
                    <option value="aggregate">Somente Agregados</option>
                    <option value="client">Somente Clientes</option>
                  </select>
                </div>
                <button type="submit" className="ios-btn-secondary">
                  <Plus className="h-3.5 w-3.5" />
                  Adicionar Faixa
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {/* Tabela Agregados */}
            <div className="ios-card overflow-hidden">
              <div className="border-b border-black/[0.06] px-5 py-3.5 dark:border-white/[0.08]">
                <h3 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                  1. Tabela Oficial de Pagamento dos Agregados
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                      <th className="px-4 py-2.5">Faixa KM</th>
                      {activeCategoryCodes.map((code) => (
                        <th key={code} className="px-3 py-2.5 text-right">
                          {code}
                        </th>
                      ))}
                      {isAdmin && <th className="px-2 py-2.5" />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                    {aggBrackets.map((b, bIdx) => {
                      const isCustom = !b.id.startsWith('agg_');
                      return (
                        <tr key={b.id}>
                          <td className="px-4 py-2 font-mono font-semibold whitespace-nowrap">
                            {b.label}
                          </td>
                          {activeCategoryCodes.map((code) => (
                            <td key={code} className="px-2 py-1.5 text-right">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                disabled={!isAdmin}
                                value={b.rates[code] ?? 0}
                                onChange={(e) => {
                                  const raw = Number(e.target.value);
                                  const val = Number.isFinite(raw) && raw >= 0 ? raw : 0;
                                  setAggBrackets((prev) =>
                                    prev.map((row, idx) =>
                                      idx === bIdx
                                        ? { ...row, rates: { ...row.rates, [code]: val } }
                                        : row
                                    )
                                  );
                                }}
                                className="ios-input w-20 px-2 py-1 text-right font-mono text-xs disabled:border-transparent disabled:bg-transparent"
                              />
                            </td>
                          ))}
                          {isAdmin && (
                            <td className="px-2 py-1.5 text-right">
                              {isCustom && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setAggBrackets((prev) => prev.filter((row) => row.id !== b.id))
                                  }
                                  className="rounded-lg p-1 text-[#D92D20] hover:bg-red-50 dark:text-[#FF453A] dark:hover:bg-red-950/40"
                                  title="Remover faixa personalizada"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Tabela Clientes */}
            <div className="ios-card overflow-hidden">
              <div className="border-b border-black/[0.06] px-5 py-3.5 dark:border-white/[0.08]">
                <h3 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                  2. Tabela Oficial de Faturamento dos Clientes
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                      <th className="px-4 py-2.5">Faixa KM Cliente</th>
                      {activeCategoryCodes.map((code) => (
                        <th key={code} className="px-3 py-2.5 text-right">
                          {code}
                        </th>
                      ))}
                      {isAdmin && <th className="px-2 py-2.5" />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                    {cliBrackets.map((b, bIdx) => {
                      const isCustom = !b.id.startsWith('cli_');
                      return (
                        <tr key={b.id}>
                          <td className="px-4 py-2 font-mono font-semibold whitespace-nowrap">
                            {b.label}
                          </td>
                          {activeCategoryCodes.map((code) => (
                            <td key={code} className="px-2 py-1.5 text-right">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                disabled={!isAdmin}
                                value={b.rates[code] ?? 0}
                                onChange={(e) => {
                                  const raw = Number(e.target.value);
                                  const val = Number.isFinite(raw) && raw >= 0 ? raw : 0;
                                  setCliBrackets((prev) =>
                                    prev.map((row, idx) =>
                                      idx === bIdx
                                        ? { ...row, rates: { ...row.rates, [code]: val } }
                                        : row
                                    )
                                  );
                                }}
                                className="ios-input w-20 px-2 py-1 text-right font-mono text-xs disabled:border-transparent disabled:bg-transparent"
                              />
                            </td>
                          ))}
                          {isAdmin && (
                            <td className="px-2 py-1.5 text-right">
                              {isCustom && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCliBrackets((prev) => prev.filter((row) => row.id !== b.id))
                                  }
                                  className="rounded-lg p-1 text-[#D92D20] hover:bg-red-50 dark:text-[#FF453A] dark:hover:bg-red-950/40"
                                  title="Remover faixa personalizada"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {isAdmin && hasUnsavedTableChanges && (
            <div className="ios-card flex flex-wrap items-center justify-between gap-3 border border-amber-300/70 bg-amber-50/90 p-4 dark:border-amber-800/60 dark:bg-amber-950/35">
              <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                Você fez alterações na tabela. Salve para gravar e manter esses valores como padrão na Administração.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingTables}
                  onClick={handleDiscardUnsavedTableChanges}
                  className="ios-btn-secondary"
                >
                  Descartar
                </button>
                <button
                  type="button"
                  disabled={savingTables}
                  onClick={handleSaveTables}
                  className="ios-btn-primary"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingTables ? 'Salvando...' : 'Salvar e Manter como Padrão'}
                </button>
              </div>
            </div>
          )}

          {(() => {
            const archivedVersions = pricingTables
              .filter(
                (p) =>
                  p.id !== pricingTableDoc?.id &&
                  p.version !== pricingTableDoc?.version &&
                  Array.isArray(p.aggregateBrackets) &&
                  Array.isArray(p.clientBrackets)
              )
              .sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
            if (archivedVersions.length === 0) return null;
            return (
              <div className="ios-card p-5">
                <div className="flex items-center gap-2 border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
                  <History className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  <div>
                    <h3 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                      Histórico de Versões Anteriores da Tabela
                    </h3>
                    <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                      Carregue qualquer versão anterior no editor caso precise consultar ou reverter valores.
                    </p>
                  </div>
                </div>
                <div className="mt-3 divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                  {archivedVersions.map((v) => (
                    <div
                      key={v.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs"
                    >
                      <div>
                        <span className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                          Versão v{v.version}
                        </span>
                        <span className="ml-2 text-[#636366] dark:text-[#AEAEB2]">
                          {v.updatedBy || 'Sistema'} ·{' '}
                          {typeof v.updatedAt === 'string' || typeof v.updatedAt === 'number'
                            ? new Date(v.updatedAt).toLocaleString('pt-BR')
                            : v.updatedAt &&
                              typeof v.updatedAt === 'object' &&
                              'seconds' in v.updatedAt
                            ? new Date(
                                Number((v.updatedAt as { seconds: number }).seconds) * 1000
                              ).toLocaleString('pt-BR')
                            : '—'}
                        </span>
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setAggBrackets(v.aggregateBrackets);
                            setCliBrackets(v.clientBrackets);
                            onNotify(
                              `Versão v${v.version} carregada no editor. Clique em "Salvar e Manter como Padrão" para ativá-la.`
                            );
                          }}
                          className="ios-btn-secondary px-3 py-1.5 text-xs"
                        >
                          <RotateCcw className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                          Carregar no Editor
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* TAB: BONIFICAÇÕES POR PERÍODO */}
      {tab === 'bonificacoes' && (
        <div className="space-y-6">
          <div className="ios-card flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Bonificações por Período (Repasse ao Motorista)
              </h2>
              <p className="mt-0.5 max-w-2xl text-xs text-[#636366] dark:text-[#AEAEB2]">
                Configure campanhas temporárias em que o cliente paga uma bonificação por rota e o valor é repassado ao motorista dentro do período definido, mantendo o seu lucro bruto preservado.
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={openNewBonusForm}
                className="ios-btn-primary"
              >
                <Plus className="h-4 w-4" />
                Nova Bonificação por Período
              </button>
            )}
          </div>

          {bonusFormOpen && isAdmin && (
            <form onSubmit={handleSaveBonusCampaign} className="ios-card p-6">
              <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
                <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                  {editingBonusId ? 'Editar Campanha de Bonificação' : 'Cadastrar Bonificação por Período'}
                </h3>
                <button
                  type="button"
                  onClick={() => setBonusFormOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Nome / Descrição da Campanha *
                  </label>
                  <input
                    type="text"
                    required
                    value={bonusForm.name}
                    onChange={(e) => setBonusForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Ex: Bonificação Fim de Ano (Cliente → Motorista)"
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data Inicial *
                  </label>
                  <input
                    type="date"
                    required
                    value={bonusForm.startDate}
                    onChange={(e) => setBonusForm((f) => ({ ...f, startDate: e.target.value }))}
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data Final *
                  </label>
                  <input
                    type="date"
                    required
                    value={bonusForm.endDate}
                    onChange={(e) => setBonusForm((f) => ({ ...f, endDate: e.target.value }))}
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Aplicar em quais rotas
                  </label>
                  <select
                    value={bonusForm.clientId}
                    onChange={(e) => setBonusForm((f) => ({ ...f, clientId: e.target.value }))}
                    className="ios-input mt-1 w-full py-2"
                  >
                    <option value="">Todas as rotas (Todos os clientes)</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        Somente cliente: {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Bonificação Cobrada do Cliente (R$) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={bonusForm.clientBonusAmount}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setBonusForm((f) => ({
                        ...f,
                        clientBonusAmount: val,
                        driverBonusAmount: f.driverBonusAmount === f.clientBonusAmount ? val : f.driverBonusAmount,
                      }));
                    }}
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Repasse ao Motorista (R$) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={bonusForm.driverBonusAmount}
                    onChange={(e) =>
                      setBonusForm((f) => ({
                        ...f,
                        driverBonusAmount: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#1D1D1F] dark:text-white">
                    <input
                      type="checkbox"
                      checked={bonusForm.active}
                      onChange={(e) => setBonusForm((f) => ({ ...f, active: e.target.checked }))}
                      className="h-4 w-4 accent-[#007AFF]"
                    />
                    Campanha ativa para lançamentos no período
                  </label>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                <span className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Impacto por rota no lucro bruto:{' '}
                  <strong className="font-mono text-[#1D1D1F] dark:text-white">
                    {formatBRL(bonusForm.clientBonusAmount - bonusForm.driverBonusAmount)}
                  </strong>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingBonus}
                    onClick={() => setBonusFormOpen(false)}
                    className="ios-btn-secondary"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingBonus}
                    className="ios-btn-primary"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingBonus ? 'Salvando...' : 'Salvar Bonificação'}
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="space-y-4">
            {bonusCampaigns.length === 0 ? (
              <div className="ios-card p-10 text-center text-xs text-[#8E8E93]">
                Nenhuma campanha de bonificação cadastrada. Clique em "Nova Bonificação por Período" para criar uma.
              </div>
            ) : (
              bonusCampaigns.map((c) => {
                const todayIso = getLocalIsoDate();
                const statusInfo = !c.active
                  ? { label: 'Pausada', color: 'text-[#8E8E93]' }
                  : todayIso < c.startDate
                  ? { label: 'Agendada (Automática no período)', color: 'text-[#007AFF] dark:text-[#0A84FF]' }
                  : todayIso > c.endDate
                  ? { label: 'Encerrada', color: 'text-[#636366] dark:text-[#AEAEB2]' }
                  : { label: 'Ativa Agora', color: 'text-[#15803D] dark:text-[#30D158]' };

                const matchingPendingCount = trips.filter(
                  (t) =>
                    t.paymentStatus === 'pendente' &&
                    t.tripDate >= c.startDate &&
                    t.tripDate <= c.endDate &&
                    (!c.clientId || t.clientId === c.clientId) &&
                    t.clientBillingStatus !== 'faturado' &&
                    t.clientBillingStatus !== 'recebido' &&
                    !t.clientInvoiceId
                ).length;

                return (
                  <div key={c.id} className="ios-card p-5">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                            {c.name}
                          </h3>
                          <span className={`text-xs font-bold ${statusInfo.color}`}>
                            · {statusInfo.label}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                          Período:{' '}
                          <strong className="font-mono text-[#1D1D1F] dark:text-white">
                            {formatBrDate(c.startDate)} a {formatBrDate(c.endDate)}
                          </strong>{' '}
                          · Escopo:{' '}
                          <strong className="text-[#1D1D1F] dark:text-white">
                            {c.clientId ? c.clientName || 'Cliente específico' : 'Todas as rotas (Todos os clientes)'}
                          </strong>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              disabled={applyingBonusId === c.id}
                              onClick={() => handleApplyBonusToPending(c)}
                              className="ios-btn-secondary text-xs text-[#007AFF] dark:text-[#0A84FF]"
                              title="Recalcular viagens já lançadas neste período que ainda estão pendentes"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${
                                  applyingBonusId === c.id ? 'animate-spin' : ''
                                }`}
                              />
                              {applyingBonusId === c.id
                                ? 'Aplicando...'
                                : `Aplicar em pendentes (${matchingPendingCount})`}
                            </button>
                            <button
                              type="button"
                              disabled={savingBonus}
                              onClick={() => handleToggleBonusCampaign(c)}
                              className="ios-btn-secondary text-xs"
                            >
                              {c.active ? 'Pausar' : 'Ativar'}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditBonusForm(c)}
                              className="rounded-lg p-1.5 text-[#636366] hover:bg-[#007AFF]/10 hover:text-[#007AFF] dark:text-[#AEAEB2] dark:hover:bg-[#0A84FF]/20"
                              title="Editar bonificação"
                            >
                              <Edit3 className="h-4 w-4" />
                            </button>
                            {confirmDeleteBonusId === c.id ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={savingBonus}
                                  onClick={() => handleDeleteBonusCampaign(c.id)}
                                  className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] dark:bg-[#FF453A]"
                                >
                                  Excluir
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteBonusId(null)}
                                  className="ios-btn-secondary px-2 py-1 text-[11px]"
                                >
                                  Não
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteBonusId(c.id)}
                                className="rounded-lg p-1.5 text-[#636366] hover:bg-red-50 hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:bg-red-950/40 dark:hover:text-[#FF453A]"
                                title="Excluir bonificação"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-3 rounded-[14px] bg-[#F2F2F7] p-4 text-xs sm:grid-cols-3 dark:bg-[#2C2C2E]">
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">
                          Acréscimo na Fatura do Cliente
                        </span>
                        <p className="mt-0.5 font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                          + {formatBRL(c.clientBonusAmount)} / rota
                        </p>
                      </div>
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">
                          Repasse Pago ao Motorista
                        </span>
                        <p className="mt-0.5 font-mono text-sm font-bold text-[#15803D] dark:text-[#30D158]">
                          + {formatBRL(c.driverBonusAmount)} / rota
                        </p>
                      </div>
                      <div>
                        <span className="text-[#636366] dark:text-[#AEAEB2]">
                          Impacto no Lucro (Res. Final)
                        </span>
                        <p className="mt-0.5 font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                          {c.clientBonusAmount === c.driverBonusAmount
                            ? 'R$ 0,00 (Repasse integral 1:1)'
                            : formatBRL(c.clientBonusAmount - c.driverBonusAmount)}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB: CLIENTES */}
      {tab === 'clientes' && (
        <div className="space-y-4">
          <div className="ios-card flex items-center justify-between p-5">
            <div>
              <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Clientes / Embarcadores
              </h2>
              <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                Configure a regra padrão de reembolso de pedágios por cliente.
              </p>
            </div>
            {isAdmin && (
              <button type="button" onClick={openClientCreate} className="ios-btn-primary">
                <Plus className="h-4 w-4" />
                Novo Cliente
              </button>
            )}
          </div>

          <div className="ios-card overflow-hidden">
            {clients.length === 0 ? (
              <p className="px-6 py-10 text-center text-xs text-[#8E8E93]">
                Nenhum cliente cadastrado ainda.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-xs font-semibold text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                      <th className="px-5 py-3">Cliente</th>
                      <th className="px-3 py-3">CNPJ/Doc</th>
                      <th className="px-3 py-3">Contato</th>
                      <th className="px-3 py-3">Regra Padrão Pedágio</th>
                      <th className="px-3 py-3">Situação</th>
                      <th className="px-5 py-3 text-right">Editar</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                    {clients.map((cli) => (
                      <tr key={cli.id}>
                        <td className="px-5 py-3 font-medium">{cli.name}</td>
                        <td className="px-3 py-3 font-mono text-xs">{cli.document || '—'}</td>
                        <td className="px-3 py-3 text-xs">{cli.contactName || cli.phone || '—'}</td>
                        <td className="px-3 py-3 text-xs">{cli.defaultTollRule}</td>
                        <td className="px-3 py-3 text-xs font-semibold">{cli.status}</td>
                        <td className="px-5 py-3 text-right">
                          {isAdmin && (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openClientEdit(cli)}
                                className="rounded-lg p-1.5 text-[#636366] hover:bg-[#007AFF]/10 hover:text-[#007AFF] dark:text-[#AEAEB2] dark:hover:bg-[#0A84FF]/20"
                                title="Editar cliente"
                              >
                                <Edit3 className="h-4 w-4" />
                              </button>
                              {confirmDeleteClientId === cli.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={deletingClientId === cli.id}
                                    onClick={() => handleDeleteClient(cli)}
                                    className="rounded-lg bg-[#D92D20] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                                  >
                                    {deletingClientId === cli.id ? '...' : 'Excluir'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteClientId(null)}
                                    className="ios-btn-secondary px-2 py-1 text-[11px]"
                                  >
                                    Não
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteClientId(cli.id)}
                                  className="rounded-lg p-1.5 text-[#636366] hover:bg-red-50 hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:bg-red-950/40 dark:hover:text-[#FF453A]"
                                  title="Excluir cliente"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </div>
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

      {/* TAB: VEICULOS */}
      {tab === 'veiculos' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="ios-card p-5">
            <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
              Categorias Cadastradas
            </h3>
            <div className="mt-4 divide-y divide-black/[0.05] dark:divide-white/[0.08]">
              {categories.map((cat) => (
                <div key={cat.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-bold">{cat.code}</p>
                      <span
                        className={`text-[11px] font-semibold ${
                          cat.active
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : 'text-[#8E8E93]'
                        }`}
                      >
                        {cat.active ? 'Ativa' : 'Inativa'}
                      </span>
                    </div>
                    <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                      {cat.description || cat.label}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-[#8E8E93]">
                      {cat.isOfficial ? 'Oficial' : 'Personalizada'}
                    </span>
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          disabled={busyCategoryId === cat.id}
                          onClick={async () => {
                            setBusyCategoryId(cat.id);
                            try {
                              await updateVehicleCategory({
                                user,
                                authorizedUids,
                                category: cat,
                                updates: {
                                  label: cat.label,
                                  description: cat.description,
                                  active: !cat.active,
                                },
                              });
                              onNotify(
                                `Categoria ${cat.code} marcada como ${!cat.active ? 'Ativa' : 'Inativa'}.`
                              );
                            } catch (err) {
                              onNotify(
                                err instanceof Error ? err.message : 'Erro ao atualizar categoria.'
                              );
                            } finally {
                              setBusyCategoryId(null);
                            }
                          }}
                          className="ios-btn-secondary px-2.5 py-1 text-[11px] disabled:opacity-50"
                        >
                          {busyCategoryId === cat.id ? '...' : cat.active ? 'Desativar' : 'Ativar'}
                        </button>
                        {!cat.isOfficial && (
                          <button
                            type="button"
                            disabled={busyCategoryId === cat.id}
                            onClick={async () => {
                              setBusyCategoryId(cat.id);
                              try {
                                await deleteVehicleCategoryAdmin({
                                  user,
                                  authorizedUids,
                                  category: cat,
                                });
                                onNotify(`Categoria ${cat.code} removida.`);
                              } catch (err) {
                                onNotify(
                                  err instanceof Error ? err.message : 'Erro ao excluir categoria.'
                                );
                              } finally {
                                setBusyCategoryId(null);
                              }
                            }}
                            className="rounded-lg p-1.5 text-[#D92D20] hover:bg-red-50 disabled:opacity-50 dark:text-[#FF453A] dark:hover:bg-red-950/40"
                            title="Excluir categoria personalizada"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {isAdmin && (
            <form onSubmit={handleAddCategory} className="ios-card p-5">
              <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                Cadastrar Nova Categoria
              </h3>
              <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                Após cadastrar, preencha os valores dessa nova categoria na aba "Tabelas Oficiais".
              </p>
              <div className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Código (ex: TOCO, TRUCK) *
                  </label>
                  <input
                    type="text"
                    required
                    value={catCode}
                    onChange={(e) => setCatCode(e.target.value.toUpperCase())}
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Nome de Exibição *
                  </label>
                  <input
                    type="text"
                    required
                    value={catLabel}
                    onChange={(e) => setCatLabel(e.target.value)}
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Descrição
                  </label>
                  <input
                    type="text"
                    value={catDesc}
                    onChange={(e) => setCatDesc(e.target.value)}
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
                <button type="submit" disabled={savingCategory} className="ios-btn-primary">
                  {savingCategory ? 'Adicionando...' : 'Adicionar Categoria'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB: CONFIG & BACKUP */}
      {tab === 'config' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form onSubmit={handleSaveSettings} className="ios-card p-6">
            <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
              Regras Financeiras e Pedágio
            </h3>
            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Nome da Transportadora
                </label>
                <input
                  type="text"
                  disabled={!isAdmin}
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Regra Padrão de Pedágio
                </label>
                <select
                  disabled={!isAdmin}
                  value={defaultTollRule}
                  onChange={(e) => setDefaultTollRule(e.target.value as TollReimbursementStatus)}
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="reembolsavel_cliente">Reembolsado pelo Cliente</option>
                  <option value="adiantado_motorista">Adiantado pelo Motorista</option>
                  <option value="pago_empresa">Pago pela Empresa</option>
                  <option value="acerto_separado">Acerto Separado</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Cliente Principal / Padrão (Recebimento Automático)
                </label>
                <input
                  type="text"
                  disabled={!isAdmin}
                  value={defaultClientName}
                  onChange={(e) => setDefaultClientName(e.target.value)}
                  placeholder="DHL"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-[12px] bg-[#F2F2F7] px-3.5 py-2.5 dark:bg-[#2C2C2E]">
                <span className="text-xs font-medium text-[#1D1D1F] dark:text-white">
                  Baixar recebimento do cliente ({defaultClientName.trim() || 'DHL'}) automaticamente ao pagar motorista
                </span>
                <button
                  type="button"
                  role="switch"
                  disabled={!isAdmin}
                  aria-checked={autoReceiveClient}
                  onClick={() => isAdmin && setAutoReceiveClient((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                    autoReceiveClient
                      ? 'bg-[#34C759] dark:bg-[#30D158]'
                      : 'bg-black/15 dark:bg-white/20'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      autoReceiveClient ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="rounded-[14px] border border-black/[0.06] bg-[#F2F2F7]/70 p-4 dark:border-white/[0.08] dark:bg-[#2C2C2E]/70">
                <p className="text-xs font-bold text-[#1D1D1F] dark:text-white">
                  Comissão do Agenciador (desconto padrão do lucro)
                </p>
                <p className="mt-0.5 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                  Define quanto é abatido do lucro líquido por rota executada (padrão: R$ 5 VAN/HR e R$ 10 VUC/MÉDIO 3/4).
                </p>

                <div className="mt-3">
                  <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Agenciador Padrão nos Lançamentos
                  </label>
                  <select
                    disabled={!isAdmin}
                    value={defaultAgentId}
                    onChange={(e) => setDefaultAgentId(e.target.value)}
                    className="ios-input mt-1 w-full py-2 text-xs"
                  >
                    <option value="">Automático (se houver apenas 1 ativo, ou comissão avulsa)</option>
                    {agents
                      .filter((a) => a.status === 'ativo')
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {Array.from(
                    new Set([
                      ...Object.keys(DEFAULT_AGENT_COMMISSION_BY_CATEGORY),
                      ...activeCategoryCodes.map((c) => normalizeCategoryKey(c)),
                    ])
                  ).map((catKey) => (
                    <div key={catKey}>
                      <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                        {catKey} (R$)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        disabled={!isAdmin}
                        value={agentRates[catKey] ?? DEFAULT_AGENT_COMMISSION_BY_CATEGORY[catKey] ?? 0}
                        onChange={(e) =>
                          setAgentRates((prev) => ({
                            ...prev,
                            [catKey]: Math.max(0, Number(e.target.value || 0)),
                          }))
                        }
                        className="ios-input mt-1 w-full py-1.5 font-mono text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {isAdmin && (
                <button type="submit" disabled={savingSettings} className="ios-btn-primary">
                  {savingSettings ? 'Salvando...' : 'Salvar Configurações'}
                </button>
              )}
            </div>
          </form>

          <div className="space-y-6">
            <div className="ios-card p-6">
              <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                Backup no Computador (Arquivo JSON)
              </h3>
              <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                Salve e restaure todos os dados diretamente no seu computador (motoristas, agenciadores, clientes, viagens, pedágios, pagamentos e tabelas). Não precisa de nuvem nem internet.
              </p>
              <div className="mt-4 grid grid-cols-3 gap-3 rounded-[14px] bg-[#F2F2F7] p-4 text-xs text-[#636366] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                <div>
                  <span>Viagens</span>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                    {trips.length}
                  </p>
                </div>
                <div>
                  <span>Motoristas</span>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                    {drivers.length}
                  </p>
                </div>
                <div>
                  <span>Pagamentos</span>
                  <p className="mt-0.5 font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                    {payments.length}
                  </p>
                </div>
              </div>

              {(() => {
                const isOverdue =
                  trips.length > 0 &&
                  (!lastBackupAt ||
                    Date.now() - Date.parse(lastBackupAt) > 7 * 24 * 60 * 60 * 1000);
                return (
                  <div
                    className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] px-3.5 py-2.5 text-xs ${
                      isOverdue
                        ? 'border border-amber-300/60 bg-amber-50 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200'
                        : 'bg-[#F2F2F7] text-[#636366] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                    }`}
                  >
                    <span>
                      Último Backup:{' '}
                      <strong className="font-mono text-[#1D1D1F] dark:text-white">
                        {lastBackupAt
                          ? new Date(lastBackupAt).toLocaleString('pt-BR')
                          : 'Nenhum realizado ainda'}
                      </strong>
                    </span>
                    {isOverdue && (
                      <span className="font-semibold">Recomendado salvar nova cópia no PC hoje</span>
                    )}
                  </div>
                );
              })()}

              <input
                ref={backupRestoreInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleSelectBackupFile}
                className="hidden"
              />

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button type="button" onClick={handleDownloadBackup} className="ios-btn-primary">
                  <Download className="h-4 w-4" />
                  Salvar Backup no Computador
                </button>

                <button type="button" onClick={handleCopyBackupJson} className="ios-btn-secondary">
                  <Copy className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  Copiar Backup JSON
                </button>

                {isAdmin && (
                  <button
                    type="button"
                    disabled={restoreBusy}
                    onClick={() => backupRestoreInputRef.current?.click()}
                    className="ios-btn-secondary"
                  >
                    <Upload className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                    Restaurar do Computador
                  </button>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    disabled={restoreBusy}
                    onClick={() => setPasteBackupOpen((v) => !v)}
                    className="ios-btn-secondary"
                  >
                    <Copy className="h-4 w-4 text-[#636366] dark:text-[#AEAEB2]" />
                    Colar JSON
                  </button>
                )}

                {isAdmin && !confirmResetWorkspace && (
                  <button
                    type="button"
                    onClick={() => setConfirmResetWorkspace(true)}
                    className="ios-btn-secondary text-[#D92D20] dark:text-[#FF453A]"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Zerar Tudo (Novo Início)
                  </button>
                )}
              </div>

              {exportedBackupJson && (
                <div className="mt-4 space-y-2 rounded-[14px] border border-[#007AFF]/25 bg-[#F2F2F7] p-4 text-xs dark:border-[#0A84FF]/30 dark:bg-[#2C2C2E]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-[#1D1D1F] dark:text-white">
                      Se o navegador não iniciou o download na janela incorporada, copie o texto abaixo e salve em um arquivo .json no seu computador:
                    </p>
                    <button
                      type="button"
                      onClick={() => setExportedBackupJson(null)}
                      className="text-xs font-semibold text-[#636366] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:text-white"
                    >
                      Fechar
                    </button>
                  </div>
                  <textarea
                    readOnly
                    rows={4}
                    value={exportedBackupJson}
                    onFocus={(e) => e.currentTarget.select()}
                    className="ios-input w-full font-mono text-[11px]"
                  />
                </div>
              )}

              {isAdmin && pasteBackupOpen && (
                <div className="mt-4 space-y-2.5 rounded-[14px] bg-[#F2F2F7] p-4 text-xs dark:bg-[#2C2C2E]">
                  <p className="font-semibold text-[#1D1D1F] dark:text-white">
                    Cole aqui o texto copiado de "Copiar Backup JSON":
                  </p>
                  <textarea
                    rows={4}
                    value={pasteBackupText}
                    onChange={(e) => setPasteBackupText(e.target.value)}
                    placeholder='{"schemaVersion": 2, "drivers": [...], ...}'
                    className="ios-input w-full font-mono text-[11px]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!pasteBackupText.trim()}
                      onClick={handleParsePastedBackup}
                      className="ios-btn-primary py-2 text-xs"
                    >
                      Validar e Pré-visualizar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPasteBackupOpen(false);
                        setPasteBackupText('');
                      }}
                      className="ios-btn-secondary py-2 text-xs"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {isAdmin && restorePreview && (
                <div className="mt-4 rounded-[14px] border border-[#007AFF]/30 bg-[#007AFF]/5 p-4 text-xs dark:border-[#0A84FF]/35 dark:bg-[#0A84FF]/10">
                  <p className="font-bold text-[#1D1D1F] dark:text-white">
                    Confirmar restauração de "{restorePreview.filename}"?
                  </p>
                  <p className="mt-1 text-[#636366] dark:text-[#AEAEB2]">
                    Conteúdo identificado: <strong>{restorePreview.driversCount}</strong> motorista(s),{' '}
                    <strong>{restorePreview.tripsCount}</strong> viagem(ns),{' '}
                    <strong>{restorePreview.paymentsCount}</strong> pagamento(s) e{' '}
                    <strong>{restorePreview.invoicesCount}</strong> fatura(s). Os dados atuais serão substituídos pelos do backup.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={restoreBusy}
                      onClick={handleConfirmRestoreBackup}
                      className="ios-btn-primary py-2 text-xs"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {restoreBusy ? 'Restaurando...' : 'Sim, Restaurar Backup'}
                    </button>
                    <button
                      type="button"
                      disabled={restoreBusy}
                      onClick={() => setRestorePreview(null)}
                      className="ios-btn-secondary py-2 text-xs"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {isAdmin && confirmResetWorkspace && (
                <div className="mt-4 rounded-[14px] border border-red-300/70 bg-red-50 p-4 text-xs text-red-900 dark:border-red-900/50 dark:bg-red-950/35 dark:text-red-200">
                  <p className="font-bold">Confirmar limpeza completa?</p>
                  <p className="mt-1 leading-relaxed">
                    Isso apaga motoristas, clientes, viagens, pedágios, pagamentos e faturas locais, mantendo suas tabelas de preço padrão e categorias de veículos.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={resettingWorkspace}
                      onClick={handleResetWorkspace}
                      className="rounded-[10px] bg-[#D92D20] px-3.5 py-2 font-semibold text-white hover:bg-[#B42318] disabled:opacity-50"
                    >
                      {resettingWorkspace ? 'Zerando...' : 'Sim, Zerar Agora'}
                    </button>
                    <button
                      type="button"
                      disabled={resettingWorkspace}
                      onClick={() => setConfirmResetWorkspace(false)}
                      className="ios-btn-secondary py-2 text-xs"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="ios-card p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                    Sincronização em Nuvem (Firebase · Opcional)
                  </h3>
                  <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                    Opcional: sincroniza viagens, motoristas, pedágios e acertos entre dispositivos em tempo real.
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    cloudSyncStatus?.state === 'synced'
                      ? 'bg-[#34C759]/12 text-[#15803D] dark:bg-[#30D158]/15 dark:text-[#30D158]'
                      : cloudSyncStatus?.state === 'syncing'
                      ? 'bg-[#007AFF]/12 text-[#0051D5] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                      : 'bg-amber-500/12 text-[#B45309] dark:text-[#FF9F0A]'
                  }`}
                >
                  {cloudSyncStatus?.state === 'synced' ? (
                    <Cloud className="h-3.5 w-3.5" />
                  ) : (
                    <CloudOff className="h-3.5 w-3.5" />
                  )}
                  {cloudSyncStatus?.state === 'synced'
                    ? 'Sincronizado'
                    : cloudSyncStatus?.state === 'syncing'
                    ? 'Sincronizando...'
                    : cloudSyncStatus?.state === 'error'
                    ? 'Atenção na Nuvem'
                    : 'Modo Local'}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 rounded-[14px] bg-[#F2F2F7] p-4 text-xs sm:grid-cols-3 dark:bg-[#2C2C2E]">
                <div>
                  <span className="text-[#636366] dark:text-[#AEAEB2]">Sessão Firebase</span>
                  <p className="mt-0.5 font-semibold text-[#1D1D1F] dark:text-white">
                    {cloudSyncStatus?.firebaseEmail
                      ? cloudSyncStatus.firebaseEmail
                      : cloudSyncStatus?.firebaseUid
                      ? cloudSyncStatus.isAnonymous
                        ? 'Sessão Anônima Ativa'
                        : 'Conectado'
                      : 'Não conectado à nuvem'}
                  </p>
                </div>
                <div>
                  <span className="text-[#636366] dark:text-[#AEAEB2]">Última Sincronização</span>
                  <p className="mt-0.5 font-mono font-semibold text-[#1D1D1F] dark:text-white">
                    {cloudSyncStatus?.lastSyncedAt
                      ? new Date(cloudSyncStatus.lastSyncedAt).toLocaleString('pt-BR')
                      : 'Aguardando'}
                  </p>
                </div>
                <div>
                  <span className="text-[#636366] dark:text-[#AEAEB2]">Fila Offline Pendente</span>
                  <p
                    className={`mt-0.5 font-mono font-semibold ${
                      (cloudSyncStatus?.pendingCount ?? 0) > 0
                        ? 'text-[#B45309] dark:text-[#FF9F0A]'
                        : 'text-[#15803D] dark:text-[#30D158]'
                    }`}
                  >
                    {(cloudSyncStatus?.pendingCount ?? 0) > 0
                      ? `${cloudSyncStatus!.pendingCount} alteração(ões) aguardando rede`
                      : 'Em dia (0 pendente)'}
                  </p>
                </div>
              </div>

              {cloudSyncStatus?.lastError && (
                <div className="mt-3 rounded-[12px] border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                  {cloudSyncStatus.lastError}
                </div>
              )}

              {!cloudSyncStatus?.firebaseEmail && (
                <div className="mt-3 rounded-[12px] border border-[#007AFF]/20 bg-[#007AFF]/[0.05] p-3 text-xs leading-relaxed text-[#1D1D1F] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.1] dark:text-[#E5E5EA]">
                  <p className="font-bold text-[#0051D5] dark:text-[#64D2FF]">
                    Como sincronizar os mesmos dados entre o AI Studio e sisteminhaw.netlify.app:
                  </p>
                  <p className="mt-1">
                    No modo <strong>Local</strong> ou <strong>Sessão Anônima</strong>, cada endereço guarda apenas seus próprios dados separados. Para compartilhar viagens, motoristas e financeiro em tempo real entre os dois sites, clique em{' '}
                    <strong>Conectar Conta Google (Multi-Dispositivo)</strong> abaixo usando a conta{' '}
                    <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] dark:bg-white/10">
                      elnathan.transportes@gmail.com
                    </code>{' '}
                    nos dois endereços (e mantenha ambos os domínios autorizados no botão <strong>Domínios Firebase</strong>).
                  </p>
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={cloudBusy}
                  onClick={handleForceCloudResync}
                  className="ios-btn-secondary"
                >
                  <RefreshCw className={`h-4 w-4 ${cloudBusy ? 'animate-spin' : ''}`} />
                  Forçar Sincronização
                </button>
                <button
                  type="button"
                  disabled={cloudBusy}
                  onClick={handleConnectGoogleCloud}
                  className="ios-btn-primary"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {cloudSyncStatus?.firebaseEmail
                    ? 'Trocar Conta Google'
                    : 'Conectar Conta Google (Multi-Dispositivo)'}
                </button>
                {cloudSyncStatus?.firebaseEmail && (
                  <button
                    type="button"
                    disabled={cloudBusy}
                    onClick={handleDisconnectGoogleCloud}
                    className="ios-btn-secondary text-[#636366]"
                  >
                    Desconectar Google
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Deploy Contínuo no Netlify (sisteminhaw.netlify.app) */}
          <div className="ios-card p-6 lg:col-span-2">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <Globe className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                    Publicação e Deploy Contínuo no Netlify
                  </h3>
                  <a
                    href="https://app.netlify.com/projects/sisteminhaw/deploys"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Abrir histórico de deploys do projeto sisteminhaw no Netlify"
                    className="inline-flex items-center"
                  >
                    <img
                      src="https://api.netlify.com/api/v1/badges/d74ff113-8d23-4746-99c8-a7ab4ca3c325/deploy-status"
                      alt="Netlify Status"
                      loading="lazy"
                      className="h-5 w-auto rounded"
                    />
                  </a>
                </div>
                <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Atalhos e validação para manter{' '}
                  <strong className="font-mono text-[#1D1D1F] dark:text-white">
                    https://sisteminhaw.netlify.app/
                  </strong>{' '}
                  atualizado direto pelo GitHub (sem precisar baixar arquivos no computador).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={netlifyCheckBusy}
                  onClick={handleValidateNetlifyDeploy}
                  className="ios-btn-primary"
                >
                  <RefreshCw className={`h-4 w-4 ${netlifyCheckBusy ? 'animate-spin' : ''}`} />
                  {netlifyCheckBusy ? 'Validando...' : 'Validar Site & API'}
                </button>
                <a
                  href="https://sisteminhaw.netlify.app/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ios-btn-secondary"
                >
                  <ExternalLink className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  Abrir sisteminhaw.netlify.app
                </a>
                <a
                  href="https://app.netlify.com/projects/sisteminhaw/deploys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ios-btn-secondary"
                >
                  <ExternalLink className="h-4 w-4 text-[#636366] dark:text-[#AEAEB2]" />
                  Deploys (sisteminhaw)
                </a>
                <a
                  href="https://app.netlify.com/projects/sisteminhaw/configuration/deploys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ios-btn-secondary"
                >
                  <ExternalLink className="h-4 w-4 text-[#636366] dark:text-[#AEAEB2]" />
                  Config. Git/Build
                </a>
                <a
                  href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ios-btn-secondary"
                >
                  <ShieldCheck className="h-4 w-4 text-[#15803D] dark:text-[#30D158]" />
                  Domínios Firebase
                </a>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-[14px] bg-[#F2F2F7] p-4 text-xs dark:bg-[#2C2C2E]">
                <p className="font-bold text-[#1D1D1F] dark:text-white">
                  Passo a passo sem salvar no computador (AI Studio → GitHub → Netlify)
                </p>
                <ol className="mt-2.5 list-decimal space-y-2 pl-4 leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                  <li>
                    No topo do <strong className="text-[#1D1D1F] dark:text-white">AI Studio</strong>, clique no ícone do{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">GitHub</strong> e salve no mesmo repositório e mesma branch (ex.:{' '}
                    <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] dark:bg-white/10">main</code>) conectados ao site{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">sisteminhaw</strong>.
                  </li>
                  <li>
                    Na Netlify, confira em{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">
                      Site configuration → Build &amp; deploy → Continuous deployment
                    </strong>{' '}
                    se o repositório e a branch de produção correspondem aos mesmos usados no AI Studio.
                  </li>
                  <li>
                    Em <strong className="text-[#1D1D1F] dark:text-white">Environment variables</strong> na Netlify, mantenha apenas{' '}
                    <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] dark:bg-white/10">GEMINI_API_KEY</code>{' '}
                    (se usar recursos de IA). <strong className="text-[#1D1D1F] dark:text-white">Não precisa cadastrar SESSION_SECRET.</strong>
                  </li>
                  <li>
                    Se a atualização não aparecer após o deploy, clique em{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">
                      Deploys → Trigger deploy → Clear cache and deploy site
                    </strong>{' '}
                    e recarregue a página com <kbd className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] dark:bg-white/10">Ctrl + Shift + R</kbd>.
                  </li>
                </ol>
              </div>

              <div className="space-y-3 rounded-[14px] bg-[#F2F2F7] p-4 text-xs dark:bg-[#2C2C2E]">
                <p className="font-bold text-[#1D1D1F] dark:text-white">
                  Parâmetros do Projeto &amp; Atalhos de Cópia
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Build &amp; Pasta Publicada</span>
                    <p className="mt-0.5 font-mono font-semibold text-[#1D1D1F] dark:text-white">
                      npm run build → dist
                    </p>
                  </div>
                  <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Serverless Functions &amp; Node</span>
                    <p className="mt-0.5 font-mono font-semibold text-[#1D1D1F] dark:text-white">
                      netlify/functions · Node 22
                    </p>
                  </div>
                  <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Projeto Firebase Compartilhado</span>
                    <p className="mt-0.5 font-mono font-semibold text-[#1D1D1F] dark:text-white">
                      {firebaseConfig.projectId}
                    </p>
                  </div>
                  <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Acesso &amp; Sessão IA</span>
                    <p className="mt-0.5 font-mono font-semibold text-[#15803D] dark:text-[#30D158]">
                      Direto (sem SESSION_SECRET)
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleCopyDeployValue('sisteminhaw.netlify.app', 'Domínio Firebase')}
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    <Copy className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                    Copiar Domínio (Firebase)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyDeployValue('https://sisteminhaw.netlify.app/', 'URL Netlify')}
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    <Copy className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                    Copiar URL do Site
                  </button>
                  <a
                    href="https://sisteminhaw.netlify.app/api/health"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-[#15803D] dark:text-[#30D158]" />
                    Testar /api/health
                  </a>
                </div>
              </div>
            </div>

            {netlifyCheckResult && (
              <div className="mt-4 rounded-[14px] border border-[#007AFF]/20 bg-[#007AFF]/[0.04] p-4 text-xs dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.08]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-[#1D1D1F] dark:text-white">
                    Resultado da Validação ({netlifyCheckResult.checkedAt})
                  </p>
                  <span className="font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                    Origem atual: {netlifyCheckResult.currentOrigin}
                  </span>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="rounded-[10px] bg-white/90 p-3 dark:bg-[#1C1C1E]/90">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">API do Ambiente Atual</span>
                    <p
                      className={`mt-0.5 font-semibold ${
                        netlifyCheckResult.localApiOk
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : 'text-[#B45309] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {netlifyCheckResult.localApiOk
                        ? `Ativa (${netlifyCheckResult.localRuntime}) · Acesso direto ${
                            netlifyCheckResult.localDirectAccess ? 'OK' : 'pendente'
                          }`
                        : 'Sem backend local ativo'}
                    </p>
                  </div>

                  <div className="rounded-[10px] bg-white/90 p-3 dark:bg-[#1C1C1E]/90">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                      Site sisteminhaw.netlify.app
                    </span>
                    <p
                      className={`mt-0.5 font-semibold ${
                        netlifyCheckResult.remoteReachable === 'ok'
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : 'text-[#B45309] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {netlifyCheckResult.remoteReachable === 'ok'
                        ? `Online (${netlifyCheckResult.remoteRuntime || 'netlify'})`
                        : 'Verificar abrindo /api/health'}
                    </p>
                  </div>

                  <div className="rounded-[10px] bg-white/90 p-3 dark:bg-[#1C1C1E]/90">
                    <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                      Banco Compartilhado ({netlifyCheckResult.firebaseProjectId})
                    </span>
                    <p
                      className={`mt-0.5 font-semibold ${
                        netlifyCheckResult.firebaseSynced
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : 'text-[#B45309] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {netlifyCheckResult.firebaseSynced
                        ? 'Nuvem Firebase sincronizada'
                        : 'Modo local (conecte o Google acima para nuvem)'}
                    </p>
                  </div>
                </div>

                <p className="mt-2.5 leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                  {netlifyCheckResult.remoteNote}
                </p>
              </div>
            )}

            {/* Painel Avançado de Automação, Webhook & Logs de Build */}
            <div className="mt-6 border-t border-black/[0.06] pt-6 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Webhook className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                    <h4 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                      Automação, Webhook &amp; Monitoramento Avançado de Builds
                    </h4>
                  </div>
                  <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                    Receba notificações automáticas de deploy do Netlify em{' '}
                    <code className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[11px] dark:bg-white/10">
                      /api/netlify/webhook
                    </code>
                    , dispare rebuilds com 1 clique via Build Hook e acompanhe logs recentes.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={netlifyTriggerBusy !== false}
                    onClick={() => handleTriggerNetlifyBuild(false)}
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    <Rocket className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                    {netlifyTriggerBusy === 'normal' ? 'Disparando...' : 'Disparar Build'}
                  </button>
                  <button
                    type="button"
                    disabled={netlifyTriggerBusy !== false}
                    onClick={() => handleTriggerNetlifyBuild(true)}
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 text-[#B45309] dark:text-[#FF9F0A] ${netlifyTriggerBusy === 'clear_cache' ? 'animate-spin' : ''}`} />
                    {netlifyTriggerBusy === 'clear_cache' ? 'Limpando Cache...' : 'Rebuild + Limpar Cache'}
                  </button>
                  <button
                    type="button"
                    disabled={netlifyWebhookBusy}
                    onClick={handleTestNetlifyWebhook}
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    <Activity className="h-3.5 w-3.5 text-[#15803D] dark:text-[#30D158]" />
                    {netlifyWebhookBusy ? 'Testando...' : 'Simular Webhook'}
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Webhook URL + Configuração Server-side */}
                <div className="space-y-3 rounded-[14px] bg-[#F2F2F7] p-4 text-xs dark:bg-[#2C2C2E]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#1D1D1F] dark:text-white">
                      Endpoint Receptor de Outgoing Webhook (Netlify)
                    </span>
                    <a
                      href="https://app.netlify.com/projects/sisteminhaw/configuration/notifications"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                    >
                      Abrir Notificações Netlify
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-white/90 px-3 py-2 font-mono text-[11px] dark:bg-[#1C1C1E]/90">
                    <span className="break-all text-[#1D1D1F] dark:text-white">
                      https://sisteminhaw.netlify.app/api/netlify/webhook
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyDeployValue(
                          'https://sisteminhaw.netlify.app/api/netlify/webhook',
                          'URL do Webhook Netlify'
                        )
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#007AFF]/10 px-2 py-1 font-sans text-[11px] font-semibold text-[#007AFF] hover:bg-[#007AFF]/20 dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
                    >
                      <Copy className="h-3 w-3" />
                      Copiar
                    </button>
                  </div>

                  <p className="leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                    No painel da Netlify em <strong className="text-[#1D1D1F] dark:text-white">Project configuration → Notifications → HTTP Post Request</strong>, cadastre essa URL para os eventos{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">Deploy started</strong>, <strong className="text-[#1D1D1F] dark:text-white">Deploy succeeded</strong> e{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">Deploy failed</strong>.
                  </p>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                      <span className="text-[10px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                        NETLIFY_ACCESS_TOKEN
                      </span>
                      <p
                        className={`mt-0.5 font-semibold ${
                          netlifyMonitor?.apiTokenConfigured
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : 'text-[#636366] dark:text-[#AEAEB2]'
                        }`}
                      >
                        {netlifyMonitor?.apiTokenConfigured
                          ? 'Ativo no servidor'
                          : netlifyMonitor
                          ? 'Opcional (não definido)'
                          : 'Clique em Validar'}
                      </p>
                    </div>
                    <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                      <span className="text-[10px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                        NETLIFY_BUILD_HOOK_URL
                      </span>
                      <p
                        className={`mt-0.5 font-semibold ${
                          netlifyMonitor?.buildHookConfigured
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : 'text-[#636366] dark:text-[#AEAEB2]'
                        }`}
                      >
                        {netlifyMonitor?.buildHookConfigured
                          ? 'Ativo no servidor'
                          : netlifyMonitor
                          ? 'Opcional (não definido)'
                          : 'Clique em Validar'}
                      </p>
                    </div>
                    <div className="rounded-[10px] bg-white/80 p-2.5 dark:bg-[#1C1C1E]/80">
                      <span className="text-[10px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                        Badge ao vivo
                      </span>
                      <p
                        className={`mt-0.5 font-semibold ${
                          netlifyMonitor?.badgeStatus === 'success'
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : netlifyMonitor?.badgeStatus === 'failed'
                            ? 'text-[#D92D20] dark:text-[#FF453A]'
                            : netlifyMonitor?.badgeStatus === 'building'
                            ? 'text-[#007AFF] dark:text-[#0A84FF]'
                            : 'text-[#636366] dark:text-[#AEAEB2]'
                        }`}
                      >
                        {netlifyMonitor ? netlifyMonitor.badgeLabel : 'Aguardando validação'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Resumo de configuração das Variáveis Server-Side */}
                <div className="space-y-2.5 rounded-[14px] bg-[#F2F2F7] p-4 text-xs dark:bg-[#2C2C2E]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#1D1D1F] dark:text-white">
                      Variáveis de Automação (Environment Variables no Netlify)
                    </span>
                    <a
                      href="https://app.netlify.com/projects/sisteminhaw/configuration/env"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                    >
                      Abrir Env Vars
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                  <ul className="space-y-1.5 leading-relaxed text-[#636366] dark:text-[#AEAEB2]">
                    <li>
                      <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] text-[#1D1D1F] dark:bg-white/10 dark:text-white">
                        NETLIFY_SITE_ID
                      </code>{' '}
                      — já pré-configurado como{' '}
                      <code className="font-mono text-[11px]">d74ff113-8d23-4746-99c8-a7ab4ca3c325</code>.
                    </li>
                    <li>
                      <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] text-[#1D1D1F] dark:bg-white/10 dark:text-white">
                        NETLIFY_BUILD_HOOK_URL
                      </code>{' '}
                      — URL gerada em <em>Build &amp; deploy → Build hooks</em> para habilitar os botões de rebuild direto por aqui.
                    </li>
                    <li>
                      <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] text-[#1D1D1F] dark:bg-white/10 dark:text-white">
                        NETLIFY_ACCESS_TOKEN
                      </code>{' '}
                      — token pessoal (Netlify User Settings → Applications) para puxar a lista completa de deploys e etapas de log.
                    </li>
                    <li>
                      <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[11px] text-[#1D1D1F] dark:bg-white/10 dark:text-white">
                        NETLIFY_WEBHOOK_SECRET
                      </code>{' '}
                      — segredo opcional (assinatura JWS ou <code className="font-mono text-[11px]">?token=</code>) para autenticar o webhook.
                    </li>
                  </ul>
                  {netlifyMonitor?.apiError && (
                    <div className="flex items-start gap-2 rounded-[10px] border border-amber-300/60 bg-amber-50 p-2.5 text-[11px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/35 dark:text-amber-200">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{netlifyMonitor.apiError}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Feed de Deploys & Webhooks */}
              <div className="mt-4 rounded-[14px] border border-black/[0.06] bg-[#F2F2F7]/60 p-4 text-xs dark:border-white/[0.08] dark:bg-[#2C2C2E]/60">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Terminal className="mr-1 h-4 w-4 text-[#636366] dark:text-[#AEAEB2]" />
                    <span className="mr-2 font-bold text-[#1D1D1F] dark:text-white">
                      Histórico de Builds &amp; Eventos Webhook ({filteredNetlifyLogs.length})
                    </span>
                    {(
                      [
                        ['all', 'Todos'],
                        ['ready', 'Publicados'],
                        ['building', 'Em Build'],
                        ['error', 'Erros'],
                        ['webhook', 'Webhooks'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setDeployLogFilter(k)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          deployLogFilter === k
                            ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                            : 'bg-white/80 text-[#636366] hover:bg-white dark:bg-[#1C1C1E]/80 dark:text-[#AEAEB2]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {netlifyLocalLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearNetlifyWebhookLogs}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#636366] hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:text-[#FF453A]"
                    >
                      <Trash2 className="h-3 w-3" />
                      Limpar Webhooks Locais
                    </button>
                  )}
                </div>

                {filteredNetlifyLogs.length === 0 ? (
                  <p className="py-6 text-center text-[#636366] dark:text-[#AEAEB2]">
                    Nenhum evento de build ou webhook registrado ainda. Clique em{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">Validar Site &amp; API</strong> ou{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">Simular Webhook</strong> acima para testar.
                  </p>
                ) : (
                  <div className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1">
                    {filteredNetlifyLogs.map((item) => {
                      const isOk = ['ready', 'published', 'success'].includes(item.state);
                      const isFail = ['error', 'failed', 'canceled', 'cancelled'].includes(item.state);
                      const isBuild = ['building', 'enqueued', 'new', 'uploading', 'processing'].includes(item.state);
                      return (
                        <div
                          key={`${item.id}:${item.state}`}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-white/90 px-3.5 py-2.5 dark:bg-[#1C1C1E]/90"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                                  isOk
                                    ? 'bg-[#34C759]/15 text-[#15803D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                                    : isFail
                                    ? 'bg-[#D92D20]/15 text-[#D92D20] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                                    : isBuild
                                    ? 'bg-[#007AFF]/15 text-[#0051D5] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                                    : 'bg-black/5 text-[#636366] dark:bg-white/10 dark:text-[#AEAEB2]'
                                }`}
                              >
                                {item.state}
                              </span>
                              <span className="truncate font-semibold text-[#1D1D1F] dark:text-white">
                                {item.title}
                              </span>
                              <span className="rounded bg-black/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-[#636366] dark:bg-white/[0.06] dark:text-[#AEAEB2]">
                                {item.source === 'netlify_api'
                                  ? 'API Netlify'
                                  : item.source === 'test'
                                  ? 'Teste Webhook'
                                  : 'Webhook'}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                {item.createdAt ? new Date(item.createdAt).toLocaleString('pt-BR') : '-'}
                              </span>
                              <span>branch: {item.branch || 'main'}</span>
                              {item.commitRef && <span>commit: {item.commitRef.slice(0, 7)}</span>}
                              {item.deployTimeSec !== null && <span>{item.deployTimeSec}s</span>}
                            </div>
                            {item.errorMessage && (
                              <p className="mt-1 text-[11px] font-medium text-[#D92D20] dark:text-[#FF453A]">
                                {item.errorMessage}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              disabled={loadingDeployId === item.id}
                              onClick={() => handleInspectDeployLog(item)}
                              className="ios-btn-secondary py-1 text-[11px]"
                            >
                              <Terminal className="h-3 w-3" />
                              {loadingDeployId === item.id ? 'Lendo...' : 'Ver Log'}
                            </button>
                            <a
                              href={item.adminUrl || 'https://app.netlify.com/projects/sisteminhaw/deploys'}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ios-btn-secondary py-1 text-[11px]"
                              title="Abrir log completo no Netlify"
                            >
                              <Link2 className="h-3 w-3" />
                              Netlify
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {selectedDeployDetail && (
                  <div className="mt-4 rounded-[12px] border border-[#007AFF]/25 bg-white p-4 dark:border-[#0A84FF]/30 dark:bg-[#1C1C1E]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-2.5 dark:border-white/[0.08]">
                      <div>
                        <p className="font-mono text-xs font-bold text-[#1D1D1F] dark:text-white">
                          Log do Deploy: {selectedDeployDetail.id} ({selectedDeployDetail.state})
                        </p>
                        <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                          {selectedDeployDetail.title} · branch {selectedDeployDetail.branch} · contexto{' '}
                          {selectedDeployDetail.context}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDeployDetail(null);
                          setDeployDetailError(null);
                        }}
                        className="rounded-lg p-1 text-[#636366] hover:bg-black/5 dark:text-[#AEAEB2] dark:hover:bg-white/10"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    {deployDetailError && (
                      <p className="mt-2.5 text-[11px] text-[#B45309] dark:text-[#FF9F0A]">
                        {deployDetailError}
                      </p>
                    )}

                    {selectedDeployDetail.errorMessage && (
                      <div className="mt-2.5 rounded-[10px] bg-red-50 p-2.5 font-mono text-[11px] text-red-800 dark:bg-red-950/35 dark:text-red-200">
                        Erro reportado: {selectedDeployDetail.errorMessage}
                      </div>
                    )}

                    {selectedDeployDetail.summaryMessages &&
                    selectedDeployDetail.summaryMessages.length > 0 ? (
                      <div className="mt-3 space-y-1.5 rounded-[10px] bg-[#1D1D1F] p-3 font-mono text-[11px] text-zinc-100">
                        {selectedDeployDetail.summaryMessages.map((msg, i) => (
                          <div key={i} className="leading-relaxed">
                            <span
                              className={`mr-2 font-bold uppercase ${
                                msg.type === 'error'
                                  ? 'text-red-400'
                                  : msg.type === 'warning'
                                  ? 'text-amber-300'
                                  : 'text-emerald-400'
                              }`}
                            >
                              [{msg.type}]
                            </span>
                            <span className="font-semibold text-white">{msg.title}</span>
                            {msg.description ? (
                              <span className="text-zinc-300"> — {msg.description}</span>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2.5 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                        {selectedDeployDetail.source === 'netlify_api'
                          ? 'Sem etapas adicionais retornadas no resumo deste deploy. Clique em "Netlify" ao lado para abrir o console completo do build.'
                          : 'Evento recebido via webhook/teste. Para consultar etapas completas do build diretamente aqui, configure NETLIFY_ACCESS_TOKEN nas variáveis da Netlify.'}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: IMPORTAÇÃO EM LOTE */}
      {tab === 'importar' && (
        <div className="space-y-6">
          <div className="ios-card p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
              <div>
                <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                  Importação em Lote via Planilha (CSV / Excel)
                </h3>
                <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Migre motoristas, clientes ou histórico de viagens usando modelos padronizados com validação financeira oficial.
                </p>
              </div>
              <div className="ios-segmented">
                {(
                  [
                    ['drivers', 'Motoristas'],
                    ['clients', 'Clientes'],
                    ['trips', 'Viagens'],
                  ] as Array<[ImportTarget, string]>
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setImportTarget(k);
                      setImportRows([]);
                      setImportStatusMsg(null);
                      setImportFilename('');
                    }}
                    className={`ios-segmented-item ${
                      importTarget === k ? 'ios-segmented-active' : 'ios-segmented-idle'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {!isAdmin ? (
              <div className="mt-4 flex items-center gap-2 rounded-[12px] bg-amber-50 p-3.5 text-xs text-amber-800 dark:bg-amber-950/35 dark:text-amber-200">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Somente administradores podem executar importações em lote.</span>
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <input
                  ref={bulkFileRef}
                  type="file"
                  accept=".csv,.xlsx"
                  onChange={handleBulkSpreadsheetFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={importBusy}
                  onClick={() => bulkFileRef.current?.click()}
                  className="ios-btn-primary"
                >
                  <Upload className="h-4 w-4" />
                  {importBusy ? 'Processando...' : 'Selecionar Planilha (.csv ou .xlsx)'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (importTarget === 'drivers') {
                      downloadCsvTemplate(
                        'modelo_importacao_motoristas.csv',
                        ['nome', 'telefone', 'cpf', 'pix', 'categoria', 'placa', 'modelo'],
                        [
                          ['Carlos Pereira', '(11) 98888-1122', '123.456.789-00', 'carlos@pix.com', 'VAN', 'ABC1D23', 'Renault Master'],
                          ['Marcos Souza', '(11) 97777-3344', '', '11977773344', 'VUC', 'DEF4G56', 'VW Delivery'],
                        ]
                      );
                    } else if (importTarget === 'clients') {
                      downloadCsvTemplate(
                        'modelo_importacao_clientes.csv',
                        ['nome', 'cnpj_cpf', 'contato', 'telefone', 'regra_pedagio'],
                        [
                          ['Distribuidora Alfa Ltda', '12.345.678/0001-90', 'Fernanda', '(11) 94002-8922', 'reembolsavel_cliente'],
                          ['Mercado Beta S.A.', '98.765.432/0001-10', 'Ricardo', '(11) 93322-1100', 'adiantado_motorista'],
                        ]
                      );
                    } else {
                      downloadCsvTemplate(
                        'modelo_importacao_viagens.csv',
                        ['data', 'motorista', 'categoria', 'placa', 'cliente', 'km', 'pedagio', 'despesas', 'agenciador', 'observacoes'],
                        [
                          ['05/12/2026', 'Carlos Pereira', 'VAN', 'ABC1D23', 'Distribuidora Alfa Ltda', '275', '38,90', '0', '', 'Rota Campinas'],
                          ['05/12/2026', 'Marcos Souza', 'VUC', 'DEF4G56', '', '140', '0', '0', 'nenhum', 'Entrega centro'],
                        ]
                      );
                    }
                  }}
                  className="ios-btn-secondary"
                >
                  <FileSpreadsheet className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
                  Baixar Modelo CSV
                </button>

                {importFilename && (
                  <span className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                    Arquivo: {importFilename}
                  </span>
                )}
              </div>
            )}

            {importStatusMsg && (
              <p className="mt-3 text-xs font-medium text-[#0051D5] dark:text-[#64D2FF]">
                {importStatusMsg}
              </p>
            )}

            {importRows.length > 0 && (
              <div className="mt-5 space-y-4">
                <div className="max-h-80 overflow-y-auto rounded-[14px] border border-black/[0.06] dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] bg-[#F2F2F7] text-[#636366] dark:border-white/[0.08] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                        <th className="px-4 py-2">Linha</th>
                        <th className="px-3 py-2">Registro</th>
                        <th className="px-3 py-2">Resumo / Cálculo</th>
                        <th className="px-4 py-2 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                      {importRows.map((r) => (
                        <tr key={r.rowIndex}>
                          <td className="px-4 py-2 font-mono text-[#8E8E93]">#{r.rowIndex}</td>
                          <td className="px-3 py-2 font-semibold text-[#1D1D1F] dark:text-white">
                            {r.label}
                          </td>
                          <td className="px-3 py-2 font-mono text-[#636366] dark:text-[#AEAEB2]">
                            {r.detail}
                          </td>
                          <td className="px-4 py-2 text-right font-semibold">
                            {r.status === 'ready' ? (
                              <span className="text-[#15803D] dark:text-[#30D158]">Pronto</span>
                            ) : r.status === 'duplicate' ? (
                              <span className="text-[#B45309] dark:text-[#FF9F0A]">{r.reason}</span>
                            ) : (
                              <span className="text-[#D92D20] dark:text-[#FF453A]">{r.reason}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                    <span className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                      {importRows.filter((r) => r.status === 'ready').length} pronto(s) ·{' '}
                      {importRows.filter((r) => r.status === 'duplicate').length} duplicado(s) ·{' '}
                      {importRows.filter((r) => r.status === 'error').length} erro(s)
                    </span>
                    <button
                      type="button"
                      disabled={importBusy || importRows.filter((r) => r.status === 'ready').length === 0}
                      onClick={handleCommitBulkImport}
                      className="ios-btn-primary px-5 py-2.5 text-sm"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {importBusy
                        ? 'Gravando...'
                        : `Importar ${importRows.filter((r) => r.status === 'ready').length} Registro(s)`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: USUÁRIOS */}
      {tab === 'usuarios' && (
        <div className="ios-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
            <div>
              <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                Gestão de Usuários e Permissões
              </h3>
              <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                Sincronize o acesso compartilhado sempre que um novo operador entrar no sistema.
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                disabled={syncingTeam}
                onClick={handleSyncTeamAccess}
                className="ios-btn-secondary"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF] ${
                    syncingTeam ? 'animate-spin' : ''
                  }`}
                />
                {syncingTeam ? 'Sincronizando...' : 'Sincronizar Acesso da Equipe'}
              </button>
            )}
          </div>
          <div className="border-b border-black/[0.06] bg-[#F2F2F7]/70 px-5 py-2.5 text-xs text-[#636366] dark:border-white/[0.08] dark:bg-[#2C2C2E]/60 dark:text-[#AEAEB2]">
            {cloudSyncStatus?.firebaseEmail ? (
              <span>
                Governança ativa via Google (<strong className="text-[#1D1D1F] dark:text-white">{cloudSyncStatus.firebaseEmail}</strong>): novos usuários entram como <strong className="text-[#1D1D1F] dark:text-white">Visualizador</strong> até que o Administrador libere Operador ou Administrador.
              </span>
            ) : (
              <span>
                Modo Dono Local (PIN): você possui acesso integral de <strong className="text-[#1D1D1F] dark:text-white">Administrador</strong>. Para gerenciar perfis individuais por usuário, conecte uma Conta Google na aba Configurações.
              </span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-black/[0.06] text-xs font-semibold text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                  <th className="px-5 py-3">Nome</th>
                  <th className="px-3 py-3">E-mail</th>
                  <th className="px-3 py-3">Perfil</th>
                  <th className="px-5 py-3">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                {usersList.map((u) => (
                  <tr key={u.uid}>
                    <td className="px-5 py-3 font-medium">
                      <span>{u.displayName}</span>
                      {u.role === 'visualizador' && u.status === 'ativo' && (
                        <span className="ml-2 text-[11px] font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                          (Aguardando aprovação / Somente leitura)
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-xs">{u.email}</td>
                    <td className="px-3 py-3">
                      <select
                        disabled={!isAdmin || u.uid === user.uid || updatingUserId === u.uid}
                        value={u.role}
                        onChange={async (e) => {
                          setUpdatingUserId(u.uid);
                          try {
                            await updateUserAccess({
                              actor: user,
                              authorizedUids,
                              targetUser: u,
                              role: e.target.value as UserRole,
                              status: u.status,
                            });
                            onNotify(`Perfil de ${u.email} atualizado.`);
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'Erro ao atualizar perfil.'
                            );
                          } finally {
                            setUpdatingUserId(null);
                          }
                        }}
                        className="ios-input py-1.5 text-xs"
                      >
                        <option value="admin">Administrador</option>
                        <option value="operador">Operador</option>
                        <option value="visualizador">Visualizador</option>
                      </select>
                    </td>
                    <td className="px-5 py-3">
                      <select
                        disabled={!isAdmin || u.uid === user.uid || updatingUserId === u.uid}
                        value={u.status}
                        onChange={async (e) => {
                          setUpdatingUserId(u.uid);
                          try {
                            await updateUserAccess({
                              actor: user,
                              authorizedUids,
                              targetUser: u,
                              role: u.role,
                              status: e.target.value as RecordStatus,
                            });
                            onNotify(`Status de ${u.email} atualizado.`);
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'Erro ao atualizar status.'
                            );
                          } finally {
                            setUpdatingUserId(null);
                          }
                        }}
                        className="ios-input py-1.5 text-xs"
                      >
                        <option value="ativo">Ativo</option>
                        <option value="inativo">Inativo</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: AUDITORIA & TESTES OBRIGATÓRIOS */}
      {tab === 'auditoria' && (
        <div className="space-y-6">
          {/* Mandatory Financial Test Validator */}
          <div className="ios-card p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                  Verificação dos Testes Financeiros Obrigatórios
                </h3>
                <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  {testResults.isCustomPricing
                    ? `Validação da Tabela Padrão Personalizada em ${testResults.boundaryTestsTotal} limites de faixas (1–500 km).`
                    : `Cruzamento independente das duas tabelas oficiais + ${testResults.boundaryTestsTotal} limites de faixas (1–500 km).`}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-bold ${
                  testResults.allPassed
                    ? 'text-[#15803D] dark:text-[#30D158]'
                    : 'text-[#D92D20] dark:text-[#FF453A]'
                }`}
              >
                <ShieldCheck className="h-4 w-4" />
                {testResults.allPassed
                  ? `100% Aprovado (${testResults.boundaryTestsPassed}/${testResults.boundaryTestsTotal} faixas)`
                  : 'Divergência detectada'}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {testResults.mandatoryTests.map((t) => (
                <div
                  key={t.id}
                  className="rounded-[14px] bg-[#F2F2F7] p-4 text-xs dark:bg-[#2C2C2E]"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#1D1D1F] dark:text-white">{t.name}</span>
                    <CheckCircle2
                      className={`h-4 w-4 ${
                        t.passed
                          ? 'text-[#15803D] dark:text-[#30D158]'
                          : 'text-[#D92D20] dark:text-[#FF453A]'
                      }`}
                    />
                  </div>
                  <div className="mt-2 space-y-1 font-mono text-[#636366] dark:text-[#AEAEB2]">
                    <p>
                      Cliente ({t.clientBracketLabel}): {formatBRL(t.actualClient)}
                    </p>
                    <p>
                      Agregado ({t.aggregateBracketLabel}): {formatBRL(t.actualAggregate)}
                    </p>
                    <p className="font-bold text-[#15803D] dark:text-[#30D158]">
                      Lucro: {formatBRL(t.actualProfit)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Audit Logs */}
          <div className="ios-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
              <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                Histórico de Auditoria
              </h3>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Filtrar evento ou usuário..."
                  className="ios-input py-1.5 pl-8 pr-3 text-xs"
                />
              </div>
            </div>
            <div className="max-h-96 divide-y divide-black/[0.05] overflow-y-auto dark:divide-white/[0.07]">
              {filteredAuditLogs.length === 0 ? (
                <p className="px-6 py-8 text-center text-xs text-[#8E8E93]">
                  Nenhum evento registrado.
                </p>
              ) : (
                filteredAuditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex items-start justify-between gap-4 px-5 py-3 text-xs"
                  >
                    <div>
                      <p className="font-medium text-[#1D1D1F] dark:text-white">{log.summary}</p>
                      <p className="mt-0.5 text-[#636366] dark:text-[#AEAEB2]">
                        {log.actorEmail} · {log.entityType} ({log.action})
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Client iOS Sheet */}
      {clientModal && (
        <div
          className="ios-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            if (!savingClient) setClientModal(false);
          }}
        >
          <form
            onSubmit={handleSaveClient}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-md"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                {editingClient ? 'Editar Cliente' : 'Cadastrar Cliente'}
              </h3>
              <button
                type="button"
                aria-label="Fechar"
                disabled={savingClient}
                onClick={() => setClientModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] disabled:opacity-50 dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {clientError && (
              <div className="mt-3 flex items-center gap-2 rounded-[12px] bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                {clientError}
              </div>
            )}
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Nome / Razão Social *
                </label>
                <input
                  type="text"
                  required
                  value={clientForm.name}
                  onChange={(e) => setClientForm((f) => ({ ...f, name: e.target.value }))}
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  CNPJ / CPF
                </label>
                <input
                  type="text"
                  value={clientForm.document}
                  onChange={(e) => setClientForm((f) => ({ ...f, document: e.target.value }))}
                  className="ios-input mt-1 w-full py-2 font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Contato
                  </label>
                  <input
                    type="text"
                    value={clientForm.contactName}
                    onChange={(e) => setClientForm((f) => ({ ...f, contactName: e.target.value }))}
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Telefone
                  </label>
                  <input
                    type="text"
                    value={clientForm.phone}
                    onChange={(e) => setClientForm((f) => ({ ...f, phone: e.target.value }))}
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Regra Padrão de Pedágio
                </label>
                <select
                  value={clientForm.defaultTollRule}
                  onChange={(e) =>
                    setClientForm((f) => ({
                      ...f,
                      defaultTollRule: e.target.value as TollReimbursementStatus,
                    }))
                  }
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="reembolsavel_cliente">Reembolsado pelo Cliente</option>
                  <option value="adiantado_motorista">Adiantado pelo Motorista</option>
                  <option value="pago_empresa">Pago pela Empresa</option>
                  <option value="acerto_separado">Acerto Separado</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Situação
                </label>
                <select
                  value={clientForm.status}
                  onChange={(e) =>
                    setClientForm((f) => ({ ...f, status: e.target.value as RecordStatus }))
                  }
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="ativo">Ativo</option>
                  <option value="inativo">Inativo</option>
                </select>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={savingClient}
                onClick={() => setClientModal(false)}
                className="ios-btn-secondary px-4 py-2.5 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingClient}
                className="ios-btn-primary px-5 py-2.5 text-sm"
              >
                {savingClient ? 'Salvando...' : 'Salvar Cliente'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
