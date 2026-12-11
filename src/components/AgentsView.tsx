import React, { useEffect, useMemo, useState } from 'react';
import {
  Briefcase,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  FileDown,
  Lock,
  MessageCircle,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { getLocalIsoDate } from '../lib/date';
import {
  deleteAgentWithPIIAdmin,
  formatCpfInput,
  formatPhoneInput,
  getCachedAgentPiiMap,
  revealAgentPII,
  reverseAgentPayment,
  saveAgentWithPII,
  settleAgentCommissions,
} from '../lib/dataService';
import {
  DEFAULT_AGENT_COMMISSION_BY_CATEGORY,
  formatBRL,
  normalizeCategoryKey,
} from '../lib/pricing';
import { exportReportToPDF } from '../lib/reports';
import {
  buildAgentCommissionReceiptMessage,
  buildAgentPendingCommissionMessage,
  buildWhatsAppUrl,
} from '../lib/whatsapp';
import type {
  Agent,
  AgentCommissionPayment,
  AgentPrivatePII,
  AppSessionUser,
  AppSettings,
  RecordStatus,
  SettlementMethod,
  Trip,
} from '../types';

interface AgentsViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  agents: Agent[];
  trips: Trip[];
  agentPayments: AgentCommissionPayment[];
  settings?: AppSettings | null;
  canEdit: boolean;
  isAdmin: boolean;
  openModalSignal?: number;
  selectAgentRequest?: { agentId: string; nonce: number } | null;
  onNotify: (msg: string) => void;
}

export const AgentsView: React.FC<AgentsViewProps> = ({
  user,
  authorizedUids,
  agents,
  trips,
  agentPayments,
  settings,
  canEdit,
  isAdmin,
  openModalSignal,
  selectAgentRequest,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ativo' | 'inativo'>('ativo');
  const [stmtStatusFilter, setStmtStatusFilter] = useState<'all' | 'pendente' | 'pago'>('all');
  const [stmtDateFrom, setStmtDateFrom] = useState('');
  const [stmtDateTo, setStmtDateTo] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [revealedPII, setRevealedPII] = useState<Record<string, AgentPrivatePII>>(() =>
    getCachedAgentPiiMap()
  );
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteAgentId, setConfirmDeleteAgentId] = useState<string | null>(null);
  const [deletingAgentId, setDeletingAgentId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const cached = getCachedAgentPiiMap();
    if (Object.keys(cached).length > 0) {
      setRevealedPII((prev) => ({ ...cached, ...prev }));
    }
  }, [agents]);

  const [form, setForm] = useState<{
    name: string;
    cpf: string;
    phone: string;
    pixKey: string;
    status: RecordStatus;
    notes: string;
    piiLoaded: boolean;
  }>({
    name: '',
    cpf: '',
    phone: '',
    pixKey: '',
    status: 'ativo',
    notes: '',
    piiLoaded: true,
  });

  // Commission Settlement state
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [includeUnassigned, setIncludeUnassigned] = useState(true);
  const [selectedTripIds, setSelectedTripIds] = useState<Set<string>>(new Set());
  const [adjustments, setAdjustments] = useState(0);
  const [paymentDate, setPaymentDate] = useState(getLocalIsoDate());
  const [paymentMethod, setPaymentMethod] = useState<SettlementMethod>('PIX');
  const [receiptRef, setReceiptRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [settling, setSettling] = useState(false);
  const [settlementError, setSettlementError] = useState<string | null>(null);
  const [confirmReverseId, setConfirmReverseId] = useState<string | null>(null);
  const [reversingId, setReversingId] = useState<string | null>(null);

  useEffect(() => {
    if (openModalSignal && openModalSignal > 0) {
      openCreate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openModalSignal]);

  useEffect(() => {
    if (!selectAgentRequest?.agentId) return;
    if (agents.some((a) => a.id === selectAgentRequest.agentId)) {
      setSelectedAgentId(selectAgentRequest.agentId);
      setSelectedTripIds(new Set());
    }
  }, [selectAgentRequest, agents]);

  useEscapeKey(modalOpen, () => {
    if (!saving) setModalOpen(false);
  });

  const commissionRates = useMemo(
    () => settings?.agentCommissionByCategory ?? DEFAULT_AGENT_COMMISSION_BY_CATEGORY,
    [settings]
  );

  const activeTripsWithCommission = useMemo(
    () =>
      trips.filter(
        (t) => t.paymentStatus !== 'cancelada' && Number(t.agentCommissionAmount ?? 0) > 0
      ),
    [trips]
  );

  const unassignedPendingTrips = useMemo(
    () =>
      activeTripsWithCommission.filter(
        (t) => !t.agentId && t.agentCommissionStatus !== 'pago' && !t.agentPaymentId
      ),
    [activeTripsWithCommission]
  );

  const agentStats = useMemo(() => {
    const map = new Map<
      string,
      {
        routeCount: number;
        vanHrCount: number;
        vucMedioCount: number;
        pendingAmount: number;
        pendingCount: number;
        paidAmount: number;
      }
    >();

    for (const a of agents) {
      map.set(a.id, {
        routeCount: 0,
        vanHrCount: 0,
        vucMedioCount: 0,
        pendingAmount: 0,
        pendingCount: 0,
        paidAmount: 0,
      });
    }

    for (const t of activeTripsWithCommission) {
      if (!t.agentId) continue;
      const st = map.get(t.agentId);
      if (!st) continue;
      const amt = Number(t.agentCommissionAmount ?? 0);
      const cat = normalizeCategoryKey(t.vehicleCategory);
      st.routeCount += 1;
      if (cat === 'VAN' || cat === 'HR') st.vanHrCount += 1;
      else st.vucMedioCount += 1;

      if (t.agentCommissionStatus !== 'pago' && !t.agentPaymentId) {
        st.pendingAmount += amt;
        st.pendingCount += 1;
      }
    }

    for (const p of agentPayments) {
      if (p.status !== 'confirmado') continue;
      const st = map.get(p.agentId);
      if (!st) continue;
      st.paidAmount += p.totalPaid;
    }

    return map;
  }, [agents, activeTripsWithCommission, agentPayments]);

  const kpiSummary = useMemo(() => {
    const activeAgentsCount = agents.filter((a) => a.status === 'ativo').length;
    let pendingTotal = 0;
    let pendingRoutes = 0;
    let vanHrTotal = 0;
    let vucMedioTotal = 0;

    for (const t of activeTripsWithCommission) {
      const cat = normalizeCategoryKey(t.vehicleCategory);
      if (cat === 'VAN' || cat === 'HR') vanHrTotal += 1;
      else vucMedioTotal += 1;

      if (t.agentCommissionStatus !== 'pago' && !t.agentPaymentId) {
        pendingTotal += Number(t.agentCommissionAmount ?? 0);
        pendingRoutes += 1;
      }
    }

    const paidTotal = agentPayments
      .filter((p) => p.status === 'confirmado')
      .reduce((s, p) => s + p.totalPaid, 0);

    return {
      activeAgentsCount,
      pendingTotal,
      pendingRoutes,
      paidTotal,
      totalRoutes: activeTripsWithCommission.length,
      vanHrTotal,
      vucMedioTotal,
    };
  }, [agents, activeTripsWithCommission, agentPayments]);

  const filteredAgents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return agents.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        (a.cpfMasked ?? '').toLowerCase().includes(q) ||
        (a.phonePreview ?? '').toLowerCase().includes(q)
      );
    });
  }, [agents, search, statusFilter]);

  // Auto-select agent for settlement (prefer one with pending commission, or default agent, or first)
  useEffect(() => {
    if (selectedAgentId && agents.some((a) => a.id === selectedAgentId)) return;
    if (agents.length === 0) return;

    const withPending = agents.find((a) => (agentStats.get(a.id)?.pendingAmount ?? 0) > 0);
    const defaultAgt = settings?.defaultAgentId
      ? agents.find((a) => a.id === settings.defaultAgentId && a.status === 'ativo')
      : undefined;
    const firstActive = agents.find((a) => a.status === 'ativo');
    const chosen = withPending ?? defaultAgt ?? firstActive ?? agents[0];
    if (chosen) setSelectedAgentId(chosen.id);
  }, [agents, agentStats, selectedAgentId, settings?.defaultAgentId]);

  const activeAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null,
    [agents, selectedAgentId]
  );

  const pendingTripsForAgent = useMemo(() => {
    if (!activeAgent) return [];
    return activeTripsWithCommission.filter((t) => {
      if (t.agentCommissionStatus === 'pago' || t.agentPaymentId) return false;
      if (t.agentId === activeAgent.id) return true;
      if (includeUnassigned && !t.agentId) return true;
      return false;
    });
  }, [activeAgent, activeTripsWithCommission, includeUnassigned]);

  const selectedTrips = useMemo(
    () => pendingTripsForAgent.filter((t) => selectedTripIds.has(t.id)),
    [pendingTripsForAgent, selectedTripIds]
  );

  const settlementCalc = useMemo(() => {
    const commissionsAmount = selectedTrips.reduce(
      (s, t) => s + Number(t.agentCommissionAmount ?? 0),
      0
    );
    const total = Math.max(0, commissionsAmount + Number(adjustments || 0));
    return { commissionsAmount, total };
  }, [selectedTrips, adjustments]);

  const openCreate = () => {
    setErrorMsg(null);
    setEditingAgent(null);
    setForm({
      name: '',
      cpf: '',
      phone: '',
      pixKey: '',
      status: 'ativo',
      notes: '',
      piiLoaded: true,
    });
    setModalOpen(true);
  };

  const openEdit = async (agent: Agent) => {
    setErrorMsg(null);
    setEditingAgent(agent);
    let pii = revealedPII[agent.id] ?? getCachedAgentPiiMap()[agent.id];
    if (!pii && isAdmin) {
      try {
        const fetched = await revealAgentPII(user, authorizedUids, agent);
        if (fetched) {
          pii = fetched;
          setRevealedPII((prev) => ({ ...prev, [agent.id]: fetched }));
        }
      } catch {
        // ignore if restricted
      }
    }
    setForm({
      name: agent.name,
      cpf: pii?.cpf && pii.cpf !== 'Não informado' ? pii.cpf : '',
      phone: pii?.phone && pii.phone !== 'Não informado' ? pii.phone : '',
      pixKey: pii?.pixKey || '',
      status: agent.status,
      notes: agent.notes || '',
      piiLoaded: Boolean(pii),
    });
    setModalOpen(true);
  };

  const handleRevealPII = async (agent: Agent) => {
    if (!isAdmin) return;
    setRevealingId(agent.id);
    try {
      const pii = await revealAgentPII(user, authorizedUids, agent);
      if (pii) {
        setRevealedPII((prev) => ({ ...prev, [agent.id]: pii }));
      } else {
        onNotify(`Nenhum dado protegido cadastrado para ${agent.name}.`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao consultar dados protegidos.');
    } finally {
      setRevealingId(null);
    }
  };

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(`${label} copiado.`);
    } catch {
      onNotify('Não foi possível copiar automaticamente.');
    }
  };

  const handleSaveAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setErrorMsg('Informe o nome completo do agenciador.');
      return;
    }
    const requirePii = !editingAgent || form.piiLoaded;
    if (requirePii && !form.cpf.trim()) {
      setErrorMsg('Informe o CPF do agenciador.');
      return;
    }
    if (requirePii && !form.phone.trim()) {
      setErrorMsg('Informe o telefone do agenciador.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const savedId = await saveAgentWithPII({
        user,
        authorizedUids,
        existingAgent: editingAgent ?? undefined,
        name: form.name,
        cpf: form.cpf,
        phone: form.phone,
        pixKey: form.pixKey,
        status: form.status,
        notes: form.notes,
        preserveBlankPii: Boolean(editingAgent && !form.piiLoaded),
      });
      setSelectedAgentId(savedId);
      onNotify(
        editingAgent
          ? `Cadastro do agenciador ${form.name} atualizado.`
          : `Agenciador ${form.name} cadastrado com sucesso.`
      );
      setModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar agenciador.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAgent = async (agent: Agent) => {
    if (!isAdmin) return;
    setDeletingAgentId(agent.id);
    try {
      await deleteAgentWithPIIAdmin({ user, authorizedUids, agent });
      onNotify(`Cadastro do agenciador ${agent.name} excluído.`);
      setConfirmDeleteAgentId(null);
      if (editingAgent?.id === agent.id) {
        setModalOpen(false);
        setEditingAgent(null);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao excluir agenciador.');
    } finally {
      setDeletingAgentId(null);
    }
  };

  const handleInactivateAgent = async (agent: Agent) => {
    if (!canEdit) return;
    setDeletingAgentId(agent.id);
    try {
      let pii = revealedPII[agent.id] ?? getCachedAgentPiiMap()[agent.id];
      if (!pii && isAdmin) {
        try {
          const fetched = await revealAgentPII(user, authorizedUids, agent);
          if (fetched) pii = fetched;
        } catch {
          // ignore
        }
      }
      await saveAgentWithPII({
        user,
        authorizedUids,
        existingAgent: agent,
        name: agent.name,
        cpf: pii?.cpf && pii.cpf !== 'Não informado' ? pii.cpf : '',
        phone: pii?.phone && pii.phone !== 'Não informado' ? pii.phone : '',
        pixKey: pii?.pixKey || '',
        status: 'inativo',
        notes: agent.notes,
        preserveBlankPii: !pii,
      });
      onNotify(`Agenciador ${agent.name} marcado como Inativo.`);
      setConfirmDeleteAgentId(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao inativar agenciador.');
    } finally {
      setDeletingAgentId(null);
    }
  };

  const handleExportAgentStatementPDF = (agent: Agent) => {
    const agentTrips = activeTripsWithCommission.filter((t) => {
      if (t.agentId !== agent.id) return false;
      const isPaid = t.agentCommissionStatus === 'pago';
      if (stmtStatusFilter === 'pendente' && isPaid) return false;
      if (stmtStatusFilter === 'pago' && !isPaid) return false;
      if (stmtDateFrom && t.tripDate < stmtDateFrom) return false;
      if (stmtDateTo && t.tripDate > stmtDateTo) return false;
      return true;
    });

    const filterParts: string[] = [];
    if (stmtStatusFilter === 'pendente') filterParts.push('Somente Pendentes');
    else if (stmtStatusFilter === 'pago') filterParts.push('Somente Pagas');
    if (stmtDateFrom && stmtDateTo) filterParts.push(`${stmtDateFrom} a ${stmtDateTo}`);
    else if (stmtDateFrom) filterParts.push(`A partir de ${stmtDateFrom}`);
    else if (stmtDateTo) filterParts.push(`Até ${stmtDateTo}`);
    const filterNote = filterParts.length > 0 ? ` · Filtro: ${filterParts.join(' · ')}` : '';

    exportReportToPDF({
      title: `Extrato de Comissões — Agenciador ${agent.name}`,
      subtitle: `CPF: ${revealedPII[agent.id]?.cpf || agent.cpfMasked || 'N/I'} · Tel: ${
        revealedPII[agent.id]?.phone || agent.phonePreview || 'N/I'
      }${filterNote}`,
      filename: `comissoes_agenciador_${agent.name.toLowerCase().replace(/\s+/g, '_')}`,
      headers: ['Viagem', 'Data', 'Motorista', 'Categoria', 'KM', 'Comissão', 'Status'],
      rows: agentTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        t.driverName,
        t.vehicleCategory,
        `${t.km} km`,
        formatBRL(Number(t.agentCommissionAmount ?? 0)),
        t.agentCommissionStatus === 'pago' ? 'Pago' : 'Pendente',
      ]),
      totalsRow: [
        'TOTAL',
        `${agentTrips.length} rota(s)`,
        '-',
        '-',
        `${agentTrips.reduce((s, t) => s + t.km, 0)} km`,
        formatBRL(agentTrips.reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)),
        '-',
      ],
    });
  };

  const handleExportSinglePaymentReceipt = (p: AgentCommissionPayment) => {
    const linkedTrips = trips.filter((t) => p.tripIds.includes(t.id));
    exportReportToPDF({
      title: `Recibo de Comissão (Agenciador) — ${p.agentName}`,
      subtitle: `Data: ${p.paymentDate} · Forma: ${p.paymentMethod} · Ref: ${p.receiptRef || 'N/I'}`,
      filename: `recibo_agenciador_${p.agentName.toLowerCase().replace(/\s+/g, '_')}_${p.paymentDate}`,
      headers: ['Viagem', 'Data', 'Motorista', 'Categoria', 'KM', 'Comissão'],
      rows: linkedTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        t.driverName,
        t.vehicleCategory,
        `${t.km} km`,
        formatBRL(Number(t.agentCommissionAmount ?? 0)),
      ]),
      totalsRow: [
        'TOTAL PAGO',
        `${p.tripIds.length} rota(s)`,
        `Ajustes: ${formatBRL(p.adjustmentsAmount)}`,
        '-',
        '-',
        formatBRL(p.totalPaid),
      ],
    });
  };

  const toggleTrip = (tripId: string) => {
    setSelectedTripIds((prev) => {
      const next = new Set(prev);
      if (next.has(tripId)) next.delete(tripId);
      else next.add(tripId);
      return next;
    });
  };

  const handleSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAgent || selectedTrips.length === 0) return;
    setSettling(true);
    setSettlementError(null);
    try {
      await settleAgentCommissions({
        user,
        authorizedUids,
        agent: activeAgent,
        selectedTrips,
        adjustmentsAmount: Number(adjustments || 0),
        paymentDate,
        paymentMethod,
        receiptRef,
        notes: payNotes,
      });
      onNotify(
        `Comissão de ${formatBRL(settlementCalc.total)} paga para ${activeAgent.name} (${selectedTrips.length} rota(s)).`
      );
      setSelectedTripIds(new Set());
      setAdjustments(0);
      setReceiptRef('');
      setPayNotes('');
    } catch (err) {
      setSettlementError(err instanceof Error ? err.message : 'Erro ao registrar pagamento.');
    } finally {
      setSettling(false);
    }
  };

  const handleReverse = async (p: AgentCommissionPayment) => {
    if (!isAdmin) return;
    setReversingId(p.id);
    try {
      await reverseAgentPayment({ user, authorizedUids, payment: p });
      onNotify(
        `Pagamento para ${p.agentName} estornado e excluído. As rotas voltaram para Pendente.`
      );
      setConfirmReverseId(null);
    } catch (err) {
      setSettlementError(
        err instanceof Error ? err.message : 'Erro ao estornar e excluir pagamento.'
      );
    } finally {
      setReversingId(null);
    }
  };

  const activeAgentPii = activeAgent ? revealedPII[activeAgent.id] : undefined;

  const pendingWhatsAppHref = useMemo(() => {
    if (!activeAgent || selectedTrips.length === 0) return '#';
    const msg = buildAgentPendingCommissionMessage({
      agentName: activeAgent.name,
      trips: selectedTrips,
      adjustments: Number(adjustments || 0),
      total: settlementCalc.total,
      pixKey: activeAgentPii?.pixKey,
    });
    return buildWhatsAppUrl(msg, activeAgentPii?.phone);
  }, [activeAgent, selectedTrips, adjustments, settlementCalc.total, activeAgentPii]);

  const copyMessageSilently = async (msg: string, label: string) => {
    try {
      await navigator.clipboard.writeText(msg);
      onNotify(`${label} copiado e aberto no WhatsApp.`);
    } catch {
      onNotify(`${label} aberto no WhatsApp.`);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="ios-card p-5">
          <p className="text-[11px] font-semibold tracking-wider text-[#636366] uppercase dark:text-[#AEAEB2]">
            Agenciadores Ativos
          </p>
          <p className="mt-1 font-display text-2xl font-bold text-[#1D1D1F] dark:text-white">
            {kpiSummary.activeAgentsCount}
          </p>
          <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
            {agents.length} cadastrado(s) no total
          </p>
        </div>

        <div className="ios-card p-5">
          <p className="text-[11px] font-semibold tracking-wider text-[#636366] uppercase dark:text-[#AEAEB2]">
            Comissões A Pagar
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#B45309] dark:text-[#FF9F0A]">
            {formatBRL(kpiSummary.pendingTotal)}
          </p>
          <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
            {kpiSummary.pendingRoutes} rota(s) aguardando acerto
          </p>
        </div>

        <div className="ios-card p-5">
          <p className="text-[11px] font-semibold tracking-wider text-[#636366] uppercase dark:text-[#AEAEB2]">
            Total Já Pago
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#15803D] dark:text-[#30D158]">
            {formatBRL(kpiSummary.paidTotal)}
          </p>
          <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
            {agentPayments.filter((p) => p.status === 'confirmado').length} fechamento(s) quitado(s)
          </p>
        </div>

        <div className="ios-card p-5">
          <p className="text-[11px] font-semibold tracking-wider text-[#636366] uppercase dark:text-[#AEAEB2]">
            Rotas com Comissão
          </p>
          <p className="mt-1 font-mono text-2xl font-bold text-[#007AFF] dark:text-[#0A84FF]">
            {kpiSummary.totalRoutes}
          </p>
          <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
            VAN/HR: {kpiSummary.vanHrTotal} · VUC/MÉDIO: {kpiSummary.vucMedioTotal}
          </p>
        </div>
      </div>

      {/* Header + Search + Rule Banner */}
      <div className="ios-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
              Agenciadores e Comissões por Rota
            </h2>
            <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
              Regra padrão ativa (abatida do resultado líquido): VAN/HR{' '}
              <strong className="font-mono text-[#1D1D1F] dark:text-white">
                {formatBRL(commissionRates.VAN ?? 5)}
              </strong>{' '}
              · VUC/MÉDIO 3/4{' '}
              <strong className="font-mono text-[#1D1D1F] dark:text-white">
                {formatBRL(commissionRates.VUC ?? 10)}
              </strong>
              . CPF e telefone ficam protegidos com auditoria.
            </p>
          </div>

          {canEdit && (
            <button type="button" onClick={openCreate} className="ios-btn-primary">
              <UserPlus className="h-4 w-4" />
              Novo Agenciador
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar agenciador por nome, CPF ou telefone..."
              className="ios-input w-full py-2 pl-10 pr-4 text-xs"
            />
          </div>

          <div className="ios-segmented">
            {(
              [
                ['ativo', 'Ativos'],
                ['inativo', 'Inativos'],
                ['all', 'Todos'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`ios-segmented-item ${
                  statusFilter === key ? 'ios-segmented-active' : 'ios-segmented-idle'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-black/[0.06] pt-3 text-xs dark:border-white/[0.08]">
          <span className="font-semibold text-[#636366] whitespace-nowrap dark:text-[#AEAEB2]">
            Filtro do Extrato PDF:
          </span>
          <select
            value={stmtStatusFilter}
            onChange={(e) => setStmtStatusFilter(e.target.value as 'all' | 'pendente' | 'pago')}
            className="ios-input py-1.5 text-xs"
            aria-label="Status do extrato PDF"
          >
            <option value="all">Todas as rotas</option>
            <option value="pendente">Somente Pendentes</option>
            <option value="pago">Somente Pagas</option>
          </select>
          <input
            type="date"
            value={stmtDateFrom}
            onChange={(e) => setStmtDateFrom(e.target.value)}
            className="ios-input py-1.5 font-mono text-xs"
            title="Extrato PDF: Data inicial"
            aria-label="Data inicial do extrato PDF"
          />
          <input
            type="date"
            value={stmtDateTo}
            onChange={(e) => setStmtDateTo(e.target.value)}
            className="ios-input py-1.5 font-mono text-xs"
            title="Extrato PDF: Data final"
            aria-label="Data final do extrato PDF"
          />
          {(stmtStatusFilter !== 'all' || stmtDateFrom || stmtDateTo) && (
            <button
              type="button"
              onClick={() => {
                setStmtStatusFilter('all');
                setStmtDateFrom('');
                setStmtDateTo('');
              }}
              className="ios-btn-secondary px-2.5 py-1.5 text-xs"
            >
              Limpar PDF
            </button>
          )}
        </div>
      </div>

      {/* Agent Directory Cards */}
      {filteredAgents.length === 0 ? (
        <div className="ios-card px-6 py-12 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
            <Briefcase className="h-5 w-5" />
          </div>
          <p className="text-sm font-semibold text-[#1D1D1F] dark:text-white">
            {agents.length === 0
              ? 'Nenhum agenciador cadastrado ainda'
              : 'Nenhum agenciador encontrado com os filtros atuais'}
          </p>
          <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
            Cadastre o agenciador com Nome, CPF e Telefone para acompanhar automaticamente quanto ele tem a receber e já recebeu por rota.
          </p>
          {agents.length === 0 && canEdit && (
            <button type="button" onClick={openCreate} className="ios-btn-primary mt-4">
              <Plus className="h-4 w-4" />
              Cadastrar Primeiro Agenciador
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filteredAgents.map((agent) => {
            const st = agentStats.get(agent.id) ?? {
              routeCount: 0,
              vanHrCount: 0,
              vucMedioCount: 0,
              pendingAmount: 0,
              pendingCount: 0,
              paidAmount: 0,
            };
            const pii = revealedPII[agent.id];
            const isSelected = activeAgent?.id === agent.id;

            return (
              <div
                key={agent.id}
                className={`ios-card ios-card-hover p-5 ${
                  isSelected ? 'ring-2 ring-[#007AFF]/40 dark:ring-[#0A84FF]/50' : ''
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-[#636366] dark:text-[#AEAEB2]">
                      <span
                        className={
                          agent.status === 'ativo'
                            ? 'font-semibold text-[#15803D] dark:text-[#30D158]'
                            : 'font-semibold text-[#D92D20] dark:text-[#FF453A]'
                        }
                      >
                        {agent.status === 'ativo' ? 'Ativo' : 'Inativo'}
                      </span>
                      {settings?.defaultAgentId === agent.id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                            Padrão nas rotas
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="mt-1 font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                      {agent.name}
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAgentId(agent.id);
                        setSelectedTripIds(new Set());
                      }}
                      className={
                        isSelected
                          ? 'ios-btn-primary px-3 py-1.5'
                          : 'ios-btn-secondary px-3 py-1.5'
                      }
                    >
                      {isSelected ? 'Acerto Selecionado' : 'Ver Acerto'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExportAgentStatementPDF(agent)}
                      className="ios-btn-secondary px-2.5 py-1.5"
                      title="Exportar extrato em PDF"
                    >
                      <FileDown className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                      <span>PDF</span>
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openEdit(agent)}
                        className="ios-btn-secondary px-2.5 py-1.5 text-[#007AFF] dark:text-[#0A84FF]"
                        title="Editar agenciador"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Editar</span>
                      </button>
                    )}
                    {isAdmin &&
                      (confirmDeleteAgentId === agent.id ? (
                        <div className="inline-flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingAgentId === agent.id}
                            onClick={() => handleDeleteAgent(agent)}
                            className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                          >
                            {deletingAgentId === agent.id ? '...' : 'Confirmar Exclusão'}
                          </button>
                          {(st.routeCount > 0 || st.paidAmount > 0) && agent.status === 'ativo' && (
                            <button
                              type="button"
                              disabled={deletingAgentId === agent.id}
                              onClick={() => handleInactivateAgent(agent)}
                              className="ios-btn-secondary px-2 py-1 text-[11px] text-[#B45309] dark:text-[#FF9F0A]"
                            >
                              Inativar
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAgentId(null)}
                            className="ios-btn-secondary px-2 py-1 text-[11px]"
                          >
                            Não
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAgentId(agent.id)}
                          className="ios-btn-secondary px-2.5 py-1.5 text-[#D92D20] dark:text-[#FF453A]"
                          title="Excluir agenciador"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ))}
                  </div>
                </div>

                {/* Protected CPF, Phone & PIX */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[#F2F2F7] px-3.5 py-2.5 text-xs dark:bg-[#2C2C2E]">
                  <div className="flex flex-wrap items-center gap-3 text-[#636366] dark:text-[#AEAEB2]">
                    {pii ? (
                      <button
                        type="button"
                        onClick={() => handleCopyText(pii.cpf, 'CPF')}
                        className="inline-flex items-center gap-1 font-mono text-[#1D1D1F] hover:underline dark:text-white"
                        title="Copiar CPF"
                      >
                        <Lock className="h-3 w-3 text-[#8E8E93]" />
                        CPF: {pii.cpf}
                        <Copy className="h-3 w-3" />
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Lock className="h-3 w-3 text-[#8E8E93]" />
                        CPF: {agent.cpfMasked || '***.***.***-**'}
                      </span>
                    )}
                    <span aria-hidden="true">·</span>
                    {pii ? (
                      <button
                        type="button"
                        onClick={() => handleCopyText(pii.phone, 'Telefone')}
                        className="inline-flex items-center gap-1 font-mono text-[#1D1D1F] hover:underline dark:text-white"
                        title="Copiar Telefone"
                      >
                        Tel: {pii.phone}
                        <Copy className="h-3 w-3" />
                      </button>
                    ) : (
                      <span className="font-mono">Tel: {agent.phonePreview || '—'}</span>
                    )}
                    {pii?.pixKey && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => handleCopyText(pii.pixKey!, 'Chave PIX')}
                          className="inline-flex items-center gap-1 font-mono text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                          title="Copiar PIX"
                        >
                          PIX: {pii.pixKey}
                          <Copy className="h-3 w-3" />
                        </button>
                      </>
                    )}
                  </div>

                  {isAdmin && !pii && (
                    <button
                      type="button"
                      disabled={revealingId === agent.id}
                      onClick={() => handleRevealPII(agent)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#007AFF] hover:opacity-80 dark:text-[#0A84FF]"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {revealingId === agent.id ? 'Carregando...' : 'Revelar CPF / Tel'}
                    </button>
                  )}
                  {pii && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#15803D] dark:text-[#30D158]">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Auditado
                    </span>
                  )}
                </div>

                {agent.notes && (
                  <p className="mt-2.5 text-xs text-[#636366] dark:text-[#AEAEB2]">{agent.notes}</p>
                )}

                {/* Commission Totals */}
                <div className="mt-4 grid grid-cols-4 gap-2 border-t border-black/[0.06] pt-3.5 text-xs dark:border-white/[0.08]">
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">Rotas</span>
                    <p className="mt-0.5 font-mono font-bold">{st.routeCount}</p>
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">VAN/HR · VUC/3/4</span>
                    <p className="mt-0.5 font-mono font-bold">
                      {st.vanHrCount} · {st.vucMedioCount}
                    </p>
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">A Receber</span>
                    <p className="mt-0.5 font-mono font-bold text-[#B45309] dark:text-[#FF9F0A]">
                      {formatBRL(st.pendingAmount)}
                    </p>
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">Já Recebido</span>
                    <p className="mt-0.5 font-mono font-bold text-[#15803D] dark:text-[#30D158]">
                      {formatBRL(st.paidAmount)}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Settlement Section */}
      {activeAgent && (
        <section className="ios-card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
            <div>
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Fechamento de Comissão — {activeAgent.name}
              </h3>
              <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                Selecione as rotas já executadas com comissão pendente para registrar o repasse ao agenciador.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {unassignedPendingTrips.length > 0 && (
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-[10px] bg-[#F2F2F7] px-3 py-1.5 text-xs font-medium text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white">
                  <input
                    type="checkbox"
                    checked={includeUnassigned}
                    onChange={(e) => {
                      setIncludeUnassigned(e.target.checked);
                      setSelectedTripIds(new Set());
                    }}
                    className="h-3.5 w-3.5 accent-[#007AFF]"
                  />
                  Incluir rotas avulsas ({unassignedPendingTrips.length})
                </label>
              )}
              {isAdmin && (
                <button
                  type="button"
                  disabled={revealingId === activeAgent.id}
                  onClick={() => handleRevealPII(activeAgent)}
                  className="ios-btn-secondary"
                >
                  <Eye className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                  {activeAgentPii?.pixKey
                    ? `PIX: ${activeAgentPii.pixKey}`
                    : activeAgentPii
                    ? `Tel: ${activeAgentPii.phone}`
                    : 'Ver Telefone / PIX'}
                </button>
              )}
            </div>
          </div>

          {settlementError && (
            <div className="mt-4 flex items-center gap-2 rounded-[12px] bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              {settlementError}
            </div>
          )}

          {pendingTripsForAgent.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#8E8E93]">
              Nenhuma rota com comissão pendente para {activeAgent.name}.
            </p>
          ) : (
            <form onSubmit={handleSettle} className="mt-4 space-y-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTripIds(new Set(pendingTripsForAgent.map((t) => t.id)))
                    }
                    className="text-xs font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                  >
                    Selecionar todas as {pendingTripsForAgent.length} rota(s)
                  </button>
                  {selectedTripIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedTripIds(new Set())}
                      className="text-xs text-[#636366] hover:underline dark:text-[#AEAEB2]"
                    >
                      Limpar seleção
                    </button>
                  )}
                </div>
                <span className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                  {selectedTrips.length} selecionada(s)
                </span>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-[14px] bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                {/* Mobile Pending Agent Commission Cards */}
                <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
                  {pendingTripsForAgent.map((t) => (
                    <div
                      key={t.id}
                      onClick={() => toggleTrip(t.id)}
                      className="flex items-start justify-between gap-3 p-3.5 text-xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={selectedTripIds.has(t.id)}
                          onChange={() => toggleTrip(t.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-0.5 h-4 w-4 accent-[#007AFF]"
                        />
                        <div>
                          <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                            {t.tripNumber} · {t.tripDate}
                            {!t.agentId && (
                              <span className="ml-1.5 text-[10px] font-medium text-[#B45309] dark:text-[#FF9F0A]">
                                (avulsa)
                              </span>
                            )}
                          </p>
                          <p className="text-[#636366] dark:text-[#AEAEB2]">
                            {t.driverName} · {t.vehicleCategory} · {t.km} km
                          </p>
                        </div>
                      </div>
                      <span className="font-mono font-bold text-[#B45309] dark:text-[#FF9F0A]">
                        {formatBRL(Number(t.agentCommissionAmount ?? 0))}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Desktop Pending Agent Commission Table */}
                <table className="hidden w-full text-left text-xs md:table">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                      <th className="px-3 py-2.5">Sel.</th>
                      <th className="px-3 py-2.5">Viagem</th>
                      <th className="px-3 py-2.5">Data</th>
                      <th className="px-3 py-2.5">Motorista</th>
                      <th className="px-3 py-2.5">Veículo</th>
                      <th className="px-3 py-2.5 text-right">KM</th>
                      <th className="px-3 py-2.5 text-right">Comissão</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                    {pendingTripsForAgent.map((t) => (
                      <tr
                        key={t.id}
                        onClick={() => toggleTrip(t.id)}
                        className="cursor-pointer transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                      >
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={selectedTripIds.has(t.id)}
                            onChange={() => toggleTrip(t.id)}
                            className="h-4 w-4 accent-[#007AFF]"
                          />
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold">
                          {t.tripNumber}
                          {!t.agentId && (
                            <span className="ml-1.5 text-[10px] font-medium text-[#B45309] dark:text-[#FF9F0A]">
                              (avulsa)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono">{t.tripDate}</td>
                        <td className="px-3 py-2.5">{t.driverName}</td>
                        <td className="px-3 py-2.5 font-mono">{t.vehicleCategory}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{t.km} km</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-[#B45309] dark:text-[#FF9F0A]">
                          {formatBRL(Number(t.agentCommissionAmount ?? 0))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data do Pagamento
                  </label>
                  <input
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Forma de Pagamento
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as SettlementMethod)}
                    className="ios-input mt-1 w-full py-2"
                  >
                    <option value="PIX">PIX</option>
                    <option value="TED">TED</option>
                    <option value="Dinheiro">Dinheiro</option>
                    <option value="Outro">Outro</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Ajustes (R$)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={adjustments}
                    onChange={(e) => setAdjustments(Number(e.target.value))}
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Comprovante / Ref.
                  </label>
                  <input
                    type="text"
                    value={receiptRef}
                    onChange={(e) => setReceiptRef(e.target.value)}
                    placeholder="ID transação / recibo"
                    className="ios-input mt-1 w-full py-2"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Observações (opcional)
                </label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  placeholder="Ex: Acerto semanal de agenciamento"
                  className="ios-input mt-1 w-full py-2 text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
                  <span>Comissões: {formatBRL(settlementCalc.commissionsAmount)}</span>
                  <span className="text-sm font-bold text-[#15803D] dark:text-[#30D158]">
                    Total ao Agenciador: {formatBRL(settlementCalc.total)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedTrips.length > 0 && (
                    <a
                      href={pendingWhatsAppHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        if (!activeAgent) return;
                        const msg = buildAgentPendingCommissionMessage({
                          agentName: activeAgent.name,
                          trips: selectedTrips,
                          adjustments: Number(adjustments || 0),
                          total: settlementCalc.total,
                          pixKey: activeAgentPii?.pixKey,
                        });
                        void copyMessageSilently(msg, 'Resumo de comissão');
                      }}
                      className="ios-btn-secondary text-[#15803D] dark:text-[#30D158]"
                    >
                      <MessageCircle className="h-4 w-4" />
                      Enviar Prévia WhatsApp
                    </a>
                  )}

                  {canEdit && (
                    <button
                      type="submit"
                      disabled={settling || selectedTrips.length === 0}
                      className="inline-flex items-center gap-2 rounded-[12px] bg-[#15803D] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#166534] active:scale-[0.98] disabled:opacity-45 dark:bg-[#248A3D]"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {settling ? 'Quitando...' : 'Confirmar Pagamento ao Agenciador'}
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Agent Payment History */}
      <section className="ios-card overflow-hidden">
        <div className="border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
          <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
            Histórico de Comissões Pagas aos Agenciadores
          </h3>
        </div>
        {agentPayments.filter((p) => p.status !== 'estornado').length === 0 ? (
          <p className="px-6 py-8 text-center text-xs text-[#8E8E93]">
            Nenhum pagamento de comissão ao agenciador registrado ainda.
          </p>
        ) : (
          <>
            {/* Mobile Agent Payment History Cards */}
            <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
              {agentPayments
                .filter((p) => p.status !== 'estornado')
                .map((p) => (
                  <div key={p.id} className="space-y-2.5 p-4 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                          {p.paymentDate} · {p.paymentMethod} · {p.tripIds.length} rota(s)
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-[#1D1D1F] dark:text-white">
                          {p.agentName}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-sm font-bold text-[#15803D] dark:text-[#30D158]">
                          {formatBRL(p.totalPaid)}
                        </p>
                        <span className="text-[11px] font-semibold text-[#15803D] dark:text-[#30D158]">
                          Confirmado
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                      <span className="font-mono">
                        Comissões: {formatBRL(p.commissionsAmount)}
                        {p.receiptRef ? ` · Ref: ${p.receiptRef}` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <a
                          href={buildWhatsAppUrl(
                            buildAgentCommissionReceiptMessage({
                              payment: p,
                              linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                            }),
                            revealedPII[p.agentId]?.phone
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            const msg = buildAgentCommissionReceiptMessage({
                              payment: p,
                              linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                            });
                            void copyMessageSilently(msg, `Comprovante de ${p.agentName}`);
                          }}
                          className="ios-btn-secondary px-2.5 py-1 text-[11px] text-[#15803D] dark:text-[#30D158]"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          WhatsApp
                        </a>
                        <button
                          type="button"
                          onClick={() => handleExportSinglePaymentReceipt(p)}
                          className="ios-btn-secondary px-2.5 py-1 text-[11px]"
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          PDF
                        </button>
                        {isAdmin &&
                          (confirmReverseId === p.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={reversingId === p.id}
                                onClick={() => handleReverse(p)}
                                className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                              >
                                {reversingId === p.id ? '...' : 'Confirmar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmReverseId(null)}
                                className="ios-btn-secondary px-2 py-1 text-[11px]"
                              >
                                Não
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmReverseId(p.id)}
                              className="ios-btn-secondary px-2 py-1 text-[11px] text-[#D92D20] dark:text-[#FF453A]"
                              title="Estornar e excluir pagamento"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ))}
                      </div>
                    </div>
                  </div>
                ))}
            </div>

            {/* Desktop Agent Payment History Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-black/[0.06] text-xs font-semibold text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                    <th className="px-5 py-3">Data</th>
                    <th className="px-3 py-3">Agenciador</th>
                    <th className="px-3 py-3">Forma</th>
                    <th className="px-3 py-3 text-right">Rotas</th>
                    <th className="px-3 py-3 text-right">Comissões</th>
                    <th className="px-3 py-3 text-right">Total Pago</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">Comprovante</th>
                    <th className="px-5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                  {agentPayments
                    .filter((p) => p.status !== 'estornado')
                    .map((p) => (
                      <tr
                        key={p.id}
                        className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                      >
                        <td className="px-5 py-3 font-mono text-xs">{p.paymentDate}</td>
                        <td className="px-3 py-3 font-medium">{p.agentName}</td>
                        <td className="px-3 py-3 text-xs">{p.paymentMethod}</td>
                        <td className="px-3 py-3 text-right font-mono text-xs">
                          {p.tripIds.length}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs">
                          {formatBRL(p.commissionsAmount)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-bold text-[#15803D] dark:text-[#30D158]">
                          {formatBRL(p.totalPaid)}
                        </td>
                        <td className="px-3 py-3 text-xs font-semibold">
                          <span className="text-[#15803D] dark:text-[#30D158]">Confirmado</span>
                        </td>
                        <td className="px-3 py-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
                          {p.receiptRef || '—'}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <a
                              href={buildWhatsAppUrl(
                                buildAgentCommissionReceiptMessage({
                                  payment: p,
                                  linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                                }),
                                revealedPII[p.agentId]?.phone
                              )}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => {
                                const msg = buildAgentCommissionReceiptMessage({
                                  payment: p,
                                  linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                                });
                                void copyMessageSilently(msg, `Comprovante de ${p.agentName}`);
                              }}
                              className="rounded-lg p-1.5 text-[#15803D] hover:bg-[#15803D]/10 dark:text-[#30D158] dark:hover:bg-[#30D158]/15"
                              title="Enviar comprovante por WhatsApp"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => handleExportSinglePaymentReceipt(p)}
                              className="rounded-lg p-1.5 text-[#636366] hover:bg-black/[0.06] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:bg-white/[0.1] dark:hover:text-white"
                              title="Baixar recibo em PDF"
                            >
                              <FileDown className="h-3.5 w-3.5" />
                            </button>
                            {isAdmin &&
                              (confirmReverseId === p.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={reversingId === p.id}
                                    onClick={() => handleReverse(p)}
                                    className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                                  >
                                    {reversingId === p.id ? '...' : 'Estornar e Excluir'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmReverseId(null)}
                                    className="ios-btn-secondary px-2 py-1 text-[11px]"
                                  >
                                    Não
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmReverseId(p.id)}
                                  className="rounded-lg p-1.5 text-[#636366] hover:bg-red-50 hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:bg-red-950/40 dark:hover:text-[#FF453A]"
                                  title="Estornar e excluir pagamento"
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
          </>
        )}
      </section>

      {/* Create / Edit Agent Modal */}
      {modalOpen && (
        <div
          className="ios-modal-backdrop"
          onClick={() => {
            if (!saving) setModalOpen(false);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={editingAgent ? 'Editar Agenciador' : 'Cadastrar Agenciador'}
            onSubmit={handleSaveAgent}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-lg"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                {editingAgent ? 'Editar Agenciador' : 'Cadastrar Agenciador'}
              </h3>
              <button
                type="button"
                aria-label="Fechar"
                disabled={saving}
                onClick={() => setModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] disabled:opacity-50 dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 rounded-[12px] bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {errorMsg}
              </div>
            )}

            {editingAgent && !form.piiLoaded && (
              <div className="mt-3 rounded-[12px] border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-200">
                CPF, telefone e chave PIX protegidos não foram carregados neste navegador. Deixe-os em branco para preservar os dados originais.
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Nome Completo *
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="Ex: Marcos Agenciador"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  CPF {!editingAgent || form.piiLoaded ? '*' : ''} (Acesso Protegido)
                </label>
                <input
                  type="text"
                  required={!editingAgent || form.piiLoaded}
                  value={form.cpf}
                  onChange={(e) => setForm((f) => ({ ...f, cpf: formatCpfInput(e.target.value) }))}
                  placeholder="000.000.000-00"
                  className="ios-input mt-1 w-full py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Telefone / WhatsApp {!editingAgent || form.piiLoaded ? '*' : ''}
                </label>
                <input
                  type="text"
                  required={!editingAgent || form.piiLoaded}
                  value={form.phone}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, phone: formatPhoneInput(e.target.value) }))
                  }
                  placeholder="(11) 99999-9999"
                  className="ios-input mt-1 w-full py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Chave PIX (Opcional)
                </label>
                <input
                  type="text"
                  value={form.pixKey}
                  onChange={(e) => setForm((f) => ({ ...f, pixKey: e.target.value }))}
                  placeholder="CPF, telefone ou e-mail"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Situação
                </label>
                <select
                  value={form.status}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, status: e.target.value as RecordStatus }))
                  }
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="ativo">Ativo</option>
                  <option value="inativo">Inativo</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Observações
                </label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Ex: Fechamento toda sexta-feira"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <div>
                {editingAgent && isAdmin && (
                  confirmDeleteAgentId === editingAgent.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deletingAgentId === editingAgent.id}
                        onClick={() => handleDeleteAgent(editingAgent)}
                        className="rounded-[10px] bg-[#D92D20] px-3 py-2 text-xs font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                      >
                        {deletingAgentId === editingAgent.id
                          ? 'Excluindo...'
                          : 'Confirmar Exclusão'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteAgentId(null)}
                        className="ios-btn-secondary px-3 py-2 text-xs"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAgentId(editingAgent.id)}
                      className="ios-btn-secondary px-3.5 py-2.5 text-[#D92D20] dark:text-[#FF453A]"
                    >
                      <Trash2 className="h-4 w-4" />
                      Excluir
                    </button>
                  )
                )}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                  className="ios-btn-secondary px-4 py-2.5"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="ios-btn-primary px-5 py-2.5 text-sm"
                >
                  {saving ? 'Salvando...' : 'Salvar Agenciador'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
