import React, { useMemo, useState } from 'react';
import { Ban, Copy, CopyPlus, Edit3, Eye, History, RotateCcw, Search, Trash2, Truck, X } from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import {
  calculateTripFinancials,
  formatBRL,
  resolveDefaultAgentCommission,
  resolveTripBonus,
  type OfficialPricingConfig,
} from '../lib/pricing';
import {
  cancelTrip,
  deleteTripWithTollsAdmin,
  updateTripFinancialsAndRecalcTolls,
} from '../lib/dataService';
import type {
  Agent,
  AppSessionUser,
  AppSettings,
  AuditLog,
  Client,
  Driver,
  Toll,
  Trip,
  VehicleCategory,
} from '../types';

interface TripsViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  trips: Trip[];
  tolls: Toll[];
  drivers: Driver[];
  agents?: Agent[];
  clients: Client[];
  categories?: VehicleCategory[];
  auditLogs: AuditLog[];
  settings?: AppSettings | null;
  pricingConfig: OfficialPricingConfig;
  canEdit: boolean;
  isAdmin: boolean;
  editTripRequest?: { tripId: string; nonce: number } | null;
  viewTripRequest?: { tripId: string; nonce: number } | null;
  onDuplicateTrip?: (trip: Trip) => void;
  onNotify: (msg: string) => void;
}

const STATUS_LABEL: Record<string, string> = {
  pendente: 'Pendente',
  pago: 'Pago',
  cancelada: 'Cancelada',
};

const CLIENT_BILLING_LABEL: Record<string, string> = {
  a_faturar: 'A Faturar',
  faturado: 'Faturado',
  recebido: 'Recebido',
};

const REIMB_LABEL: Record<string, string> = {
  reembolsavel_cliente: 'Reembolsado pelo Cliente',
  pago_empresa: 'Pago pela Empresa',
  adiantado_motorista: 'Adiantado pelo Motorista',
  acerto_separado: 'Acerto Separado',
};

export const TripsView: React.FC<TripsViewProps> = ({
  user,
  authorizedUids,
  trips,
  tolls,
  drivers,
  agents = [],
  clients,
  categories = [],
  auditLogs,
  settings,
  pricingConfig,
  canEdit,
  isAdmin,
  editTripRequest,
  viewTripRequest,
  onDuplicateTrip,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [driverFilter, setDriverFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 25;
  const [selectedTrip, setSelectedTrip] = useState<Trip | null>(null);
  const [editingTrip, setEditingTrip] = useState<Trip | null>(null);
  const [confirmAction, setConfirmAction] = useState<'cancel' | 'delete' | null>(null);
  const [confirmRowDeleteId, setConfirmRowDeleteId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({
    tripDate: '',
    driverId: '',
    vehicleCategory: '',
    vehiclePlate: '',
    clientId: '',
    agentId: '',
    agentCommissionAmount: 0,
    km: 0,
    companyExpenses: 0,
    driverExtraPayment: 0,
    clientBonusAmount: 0,
    driverBonusAmount: 0,
    bonusCampaignLabel: '',
    useCustomNegotiated: false,
    customClientBilling: 0,
    customAggregatePayment: 0,
    receiptRef: '',
    notes: '',
    recalculateFromTable: true,
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEscapeKey(Boolean(editingTrip), () => {
    if (!saving) setEditingTrip(null);
  });
  useEscapeKey(Boolean(selectedTrip) && !editingTrip, () => {
    if (!saving) {
      setConfirmAction(null);
      setSelectedTrip(null);
    }
  });

  React.useEffect(() => {
    if (!editTripRequest?.tripId) return;
    const target = trips.find((t) => t.id === editTripRequest.tripId);
    if (target) {
      openEdit(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editTripRequest]);

  React.useEffect(() => {
    if (!viewTripRequest?.tripId) return;
    const target = trips.find((t) => t.id === viewTripRequest.tripId);
    if (target) {
      setConfirmAction(null);
      setSelectedTrip(target);
    }
  }, [viewTripRequest, trips]);

  const clientFilterOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const c of clients) {
      names.set(c.name.trim().toLowerCase(), c.name.trim());
    }
    for (const t of trips) {
      const n = t.clientName?.trim();
      if (n && !names.has(n.toLowerCase())) {
        names.set(n.toLowerCase(), n);
      }
    }
    return Array.from(names.values()).sort((a, b) => a.localeCompare(b));
  }, [clients, trips]);

  const filteredTrips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return trips.filter((t) => {
      if (statusFilter && t.paymentStatus !== statusFilter) return false;
      if (driverFilter && t.driverId !== driverFilter) return false;
      if (clientFilter) {
        if (clientFilter === '__NO_CLIENT__') {
          if (t.clientName?.trim()) return false;
        } else if ((t.clientName ?? '').trim().toLowerCase() !== clientFilter.toLowerCase()) {
          return false;
        }
      }
      if (agentFilter) {
        if (agentFilter === '__NO_AGENT__') {
          if (t.agentId || (t.agentCommissionAmount ?? 0) > 0) return false;
        } else if (t.agentId !== agentFilter) {
          return false;
        }
      }
      if (dateFrom && t.tripDate < dateFrom) return false;
      if (dateTo && t.tripDate > dateTo) return false;
      if (!q) return true;
      return (
        t.tripNumber.toLowerCase().includes(q) ||
        t.driverName.toLowerCase().includes(q) ||
        t.vehiclePlate.toLowerCase().includes(q) ||
        t.vehicleCategory.toLowerCase().includes(q) ||
        (t.clientName ?? '').toLowerCase().includes(q)
      );
    });
  }, [trips, search, statusFilter, driverFilter, clientFilter, agentFilter, dateFrom, dateTo]);

  React.useEffect(() => {
    setCurrentPage(1);
  }, [search, statusFilter, driverFilter, clientFilter, agentFilter, dateFrom, dateTo]);

  const totalPages = Math.max(1, Math.ceil(filteredTrips.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedTrips = useMemo(
    () => filteredTrips.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredTrips, safePage]
  );

  const filteredTotals = useMemo(() => {
    const active = filteredTrips.filter((t) => t.paymentStatus !== 'cancelada');
    return {
      count: active.length,
      km: active.reduce((s, t) => s + t.km, 0),
      billing: active.reduce((s, t) => s + t.clientBilling, 0),
      gross: active.reduce((s, t) => s + t.grossProfit, 0),
      net: active.reduce((s, t) => s + t.netResult, 0),
    };
  }, [filteredTrips]);

  const selectedTripTolls = useMemo(() => {
    if (!selectedTrip) return [];
    return tolls.filter((t) => t.tripId === selectedTrip.id);
  }, [selectedTrip, tolls]);

  const isTripFinanciallyLocked = (trip: Trip) =>
    trip.paymentStatus === 'pago' ||
    Boolean(trip.paymentId) ||
    trip.clientBillingStatus === 'faturado' ||
    trip.clientBillingStatus === 'recebido' ||
    Boolean(trip.clientInvoiceId);

  const editModalLocked = editingTrip ? isTripFinanciallyLocked(editingTrip) : false;

  const openEdit = (trip: Trip) => {
    setErrorMsg(null);
    setConfirmRowDeleteId(null);
    setEditingTrip(trip);
    const locked = isTripFinanciallyLocked(trip);
    const baseClient =
      typeof trip.pricingSnapshot?.clientBilling === 'number' &&
      trip.pricingSnapshot.clientBilling > 0
        ? trip.pricingSnapshot.clientBilling
        : Math.max(0, trip.clientBilling - (trip.clientBonusAmount ?? 0));
    const baseAgg =
      typeof trip.pricingSnapshot?.aggregatePayment === 'number' &&
      trip.pricingSnapshot.aggregatePayment > 0
        ? trip.pricingSnapshot.aggregatePayment
        : Math.max(
            0,
            trip.aggregatePayment -
              (trip.driverBonusAmount ?? 0) -
              (trip.driverExtraPayment ?? 0)
          );
    setEditForm({
      tripDate: trip.tripDate,
      driverId: trip.driverId,
      vehicleCategory: trip.vehicleCategory,
      vehiclePlate: trip.vehiclePlate,
      clientId: trip.clientId || '',
      agentId: trip.agentId || '',
      agentCommissionAmount: trip.agentCommissionAmount ?? 0,
      km: trip.km,
      companyExpenses: trip.companyExpenses,
      driverExtraPayment: trip.driverExtraPayment ?? 0,
      clientBonusAmount: trip.clientBonusAmount ?? 0,
      driverBonusAmount: trip.driverBonusAmount ?? 0,
      bonusCampaignLabel: trip.bonusCampaignLabel || '',
      useCustomNegotiated: Boolean(trip.customNegotiatedPricing),
      customClientBilling: baseClient,
      customAggregatePayment: baseAgg,
      receiptRef: trip.receiptRef || '',
      notes: trip.notes || '',
      recalculateFromTable: !locked,
    });
  };

  const editBaseCalc = useMemo(() => {
    if (!editingTrip) return null;
    const customOverride = editForm.useCustomNegotiated
      ? {
          clientBilling: Number(editForm.customClientBilling || 0),
          aggregatePayment: Number(editForm.customAggregatePayment || 0),
        }
      : null;
    return calculateTripFinancials({
      km: Number(editForm.km || 0),
      vehicleCategory: editForm.vehicleCategory,
      tripDate: editForm.tripDate,
      clientId: editForm.clientId || undefined,
      tolls: tolls
        .filter((t) => t.tripId === editingTrip.id)
        .map((t) => ({ amount: t.amount, reimbursementStatus: t.reimbursementStatus })),
      companyExpenses: Number(editForm.companyExpenses || 0),
      driverExtraPayment: Number(editForm.driverExtraPayment || 0),
      agentCommissionAmount: Number(editForm.agentCommissionAmount || 0),
      bonusOverride: {
        clientBonusAmount: Number(editForm.clientBonusAmount || 0),
        driverBonusAmount: Number(editForm.driverBonusAmount || 0),
        label: editForm.bonusCampaignLabel || undefined,
      },
      pricingConfig,
      customOverride,
    });
  }, [editingTrip, editForm, tolls, pricingConfig]);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTrip) return;
    const driver =
      drivers.find((d) => d.id === editForm.driverId) ||
      (editForm.driverId === editingTrip.driverId
        ? ({
            id: editingTrip.driverId,
            ownerId: editingTrip.ownerId,
            authorizedUids: editingTrip.authorizedUids,
            name: editingTrip.driverName,
            defaultVehicleCategory: editingTrip.vehicleCategory,
            defaultPlate: editingTrip.vehiclePlate,
            vehicles: [],
            status: 'inativo',
            createdAt: editingTrip.createdAt,
            updatedAt: editingTrip.updatedAt,
          } as Driver)
        : undefined);
    if (!driver) {
      setErrorMsg('Motorista inválido.');
      return;
    }
    const client = clients.find((c) => c.id === editForm.clientId) ?? null;
    const agent =
      agents.find((a) => a.id === editForm.agentId) ??
      (editForm.agentId && editForm.agentId === editingTrip.agentId
        ? ({
            id: editingTrip.agentId,
            ownerId: editingTrip.ownerId,
            authorizedUids: editingTrip.authorizedUids,
            name: editingTrip.agentName || 'Agenciador',
            status: 'inativo',
            createdAt: editingTrip.createdAt,
            updatedAt: editingTrip.updatedAt,
          } as Agent)
        : null);

    setSaving(true);
    setErrorMsg(null);
    try {
      const customOverride =
        !editModalLocked && editForm.recalculateFromTable && editForm.useCustomNegotiated
          ? {
              clientBilling: Number(editForm.customClientBilling || 0),
              aggregatePayment: Number(editForm.customAggregatePayment || 0),
            }
          : null;

      await updateTripFinancialsAndRecalcTolls({
        user,
        authorizedUids,
        trip: editingTrip,
        allTolls: tolls,
        pricingConfig,
        updates: {
          tripDate: editForm.tripDate,
          driver,
          vehicleCategory: editForm.vehicleCategory,
          vehiclePlate: editForm.vehiclePlate,
          client,
          agent,
          agentCommissionAmount: Math.max(0, Number(editForm.agentCommissionAmount || 0)),
          km: Number(editForm.km),
          companyExpenses: Number(editForm.companyExpenses),
          driverExtraPayment: Math.max(0, Number(editForm.driverExtraPayment || 0)),
          clientBonusAmount: Math.max(0, Number(editForm.clientBonusAmount || 0)),
          driverBonusAmount: Math.max(0, Number(editForm.driverBonusAmount || 0)),
          bonusCampaignLabel: editForm.bonusCampaignLabel || undefined,
          customOverride,
          receiptRef: editForm.receiptRef,
          notes: editForm.notes,
          recalculateFromTable: editForm.recalculateFromTable,
        },
      });
      onNotify(`Viagem ${editingTrip.tripNumber} atualizada com sucesso.`);
      setEditingTrip(null);
      setSelectedTrip(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao atualizar viagem.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyTripSummary = async (trip: Trip) => {
    const aggNotes = [
      (trip.driverBonusAmount ?? 0) > 0
        ? `bonif. ${formatBRL(trip.driverBonusAmount ?? 0)}`
        : null,
      (trip.driverExtraPayment ?? 0) > 0
        ? `adic. ${formatBRL(trip.driverExtraPayment ?? 0)}`
        : null,
    ].filter(Boolean);
    const text = [
      `*EL NATHAN TRANSPORTES — ${trip.tripNumber}*`,
      `Data: ${trip.tripDate}`,
      `Motorista: ${trip.driverName}`,
      `Veículo: ${trip.vehicleCategory} (${trip.vehiclePlate})`,
      trip.clientName ? `Cliente: ${trip.clientName}` : null,
      `Quilometragem: ${trip.km} km`,
      `Valor Agregado: ${formatBRL(trip.aggregatePayment)}${
        aggNotes.length > 0 ? ` (incl. ${aggNotes.join(' + ')})` : ''
      }`,
      trip.tollsTotal > 0 ? `Pedágios: ${formatBRL(trip.tollsTotal)}` : null,
      `Status: ${STATUS_LABEL[trip.paymentStatus] || trip.paymentStatus}`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Resumo da viagem ${trip.tripNumber} copiado para a área de transferência.`);
    } catch {
      onNotify('Não foi possível copiar automaticamente.');
    }
  };

  const handleCancelSelectedTrip = async () => {
    if (!selectedTrip) return;
    setSaving(true);
    try {
      await cancelTrip({ user, authorizedUids, trip: selectedTrip });
      onNotify(`Viagem ${selectedTrip.tripNumber} cancelada.`);
      setConfirmAction(null);
      setSelectedTrip(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao cancelar viagem.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTrip = async (trip: Trip) => {
    setSaving(true);
    try {
      const tripTolls = tolls.filter((t) => t.tripId === trip.id);
      await deleteTripWithTollsAdmin({
        user,
        authorizedUids,
        trip,
        tripTolls,
      });
      onNotify(`Viagem ${trip.tripNumber} excluída.`);
      setConfirmAction(null);
      setConfirmRowDeleteId(null);
      setSelectedTrip(null);
      if (editingTrip?.id === trip.id) {
        setEditingTrip(null);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao excluir viagem.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSelectedTrip = async () => {
    if (!selectedTrip) return;
    await handleDeleteTrip(selectedTrip);
  };

  const hasFilters = Boolean(
    search || statusFilter || driverFilter || clientFilter || agentFilter || dateFrom || dateTo
  );

  return (
    <div className="space-y-6">
      <section className="ios-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por ID, motorista, placa, categoria ou cliente..."
              className="ios-input w-full py-2.5 pl-10 pr-4 text-sm"
            />
          </div>

          <div className="ios-segmented">
            {(['', 'pendente', 'pago', 'cancelada'] as const).map((st) => (
              <button
                key={st || 'all'}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`ios-segmented-item ${
                  statusFilter === st ? 'ios-segmented-active' : 'ios-segmented-idle'
                }`}
              >
                {st ? STATUS_LABEL[st] : 'Todas'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08]">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                De
              </label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="ios-input mt-1 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                Até
              </label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="ios-input mt-1 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                Motorista
              </label>
              <select
                value={driverFilter}
                onChange={(e) => setDriverFilter(e.target.value)}
                className="ios-input mt-1 py-1.5 text-xs"
              >
                <option value="">Todos</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                Cliente
              </label>
              <select
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
                className="ios-input mt-1 py-1.5 text-xs"
              >
                <option value="">Todos</option>
                <option value="__NO_CLIENT__">Sem cliente</option>
                {clientFilterOptions.map((cName) => (
                  <option key={cName} value={cName}>
                    {cName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                Agenciador
              </label>
              <select
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                className="ios-input mt-1 py-1.5 text-xs"
              >
                <option value="">Todos</option>
                <option value="__NO_AGENT__">Sem agenciador</option>
                {agents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name}
                  </option>
                ))}
              </select>
            </div>
            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('');
                  setDriverFilter('');
                  setClientFilter('');
                  setAgentFilter('');
                  setDateFrom('');
                  setDateTo('');
                }}
                className="ios-btn-secondary py-1.5"
              >
                <RotateCcw className="h-3 w-3" />
                Limpar
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
            <span className="font-mono">
              {filteredTotals.count} ativas · {filteredTotals.km.toLocaleString('pt-BR')} km
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono font-semibold text-[#1D1D1F] dark:text-white">
              Fat. {formatBRL(filteredTotals.billing)}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={`font-mono font-semibold ${
                filteredTotals.net >= 0
                  ? 'text-[#15803D] dark:text-[#30D158]'
                  : 'text-[#D92D20] dark:text-[#FF453A]'
              }`}
            >
              Lucro (Res. Final) {formatBRL(filteredTotals.net)}
            </span>
          </div>
        </div>
      </section>

      <div className="ios-card overflow-hidden">
        {filteredTrips.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <Truck className="h-8 w-8 text-[#C7C7CC] dark:text-[#48484A]" />
            <p className="mt-3 text-sm font-semibold text-[#1D1D1F] dark:text-white">
              Nenhuma viagem encontrada com os filtros atuais
            </p>
            <p className="mt-1 text-xs text-[#8E8E93]">
              Ajuste os filtros acima ou lance uma nova viagem na aba Lançar Viagens.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
              {paginatedTrips.map((trip) => (
                <div key={trip.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#1D1D1F] dark:text-white">
                          {trip.tripNumber}
                        </span>
                        <span className="font-mono text-[11px] text-[#8E8E93]">
                          {trip.tripDate}
                        </span>
                      </div>
                      <p className="mt-0.5 text-sm font-semibold text-[#1D1D1F] dark:text-white">
                        {trip.driverName}
                      </p>
                      <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {trip.vehicleCategory} · {trip.vehiclePlate} · {trip.km} km
                        {trip.clientName ? ` · ${trip.clientName}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <span
                        className={`text-xs font-semibold ${
                          trip.paymentStatus === 'pago'
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : trip.paymentStatus === 'pendente'
                            ? 'text-[#B45309] dark:text-[#FF9F0A]'
                            : 'text-[#D92D20] dark:text-[#FF453A]'
                        }`}
                      >
                        {STATUS_LABEL[trip.paymentStatus] || trip.paymentStatus}
                      </span>
                      {trip.paymentStatus !== 'cancelada' && (
                        <p className="mt-0.5 text-[10px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                          {CLIENT_BILLING_LABEL[trip.clientBillingStatus || 'a_faturar']}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-[12px] bg-[#F2F2F7] p-2.5 text-xs dark:bg-[#2C2C2E]">
                    <div>
                      <span className="block text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                        Faturado
                      </span>
                      <span className="font-mono font-semibold text-[#1D1D1F] dark:text-white">
                        {formatBRL(trip.clientBilling)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                        Agregado
                      </span>
                      <span className="font-mono font-semibold text-[#1D1D1F] dark:text-white">
                        {formatBRL(trip.aggregatePayment)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="block text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                        Lucro Final
                      </span>
                      <span
                        className={`font-mono font-bold ${
                          trip.netResult >= 0
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : 'text-[#D92D20] dark:text-[#FF453A]'
                        }`}
                      >
                        {formatBRL(trip.netResult)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyTripSummary(trip)}
                      className="ios-btn-secondary px-2.5 py-1.5 text-xs"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copiar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmAction(null);
                        setSelectedTrip(trip);
                      }}
                      className="ios-btn-secondary px-2.5 py-1.5 text-xs"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Ver
                    </button>
                    {canEdit && onDuplicateTrip && (
                      <button
                        type="button"
                        onClick={() => onDuplicateTrip(trip)}
                        className="ios-btn-secondary px-2.5 py-1.5 text-xs text-[#007AFF] dark:text-[#0A84FF]"
                      >
                        <CopyPlus className="h-3.5 w-3.5" />
                        Duplicar
                      </button>
                    )}
                    {canEdit && (trip.paymentStatus !== 'pago' || isAdmin) && (
                      <button
                        type="button"
                        onClick={() => openEdit(trip)}
                        className="ios-btn-secondary px-2.5 py-1.5 text-xs text-[#007AFF] dark:text-[#0A84FF]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Editar
                      </button>
                    )}
                    {isAdmin &&
                      (confirmRowDeleteId === trip.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleDeleteTrip(trip)}
                            className="rounded-lg bg-[#D92D20] px-2.5 py-1.5 text-xs font-semibold text-white dark:bg-[#FF453A]"
                          >
                            {saving ? '...' : 'Confirmar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRowDeleteId(null)}
                            className="ios-btn-secondary px-2.5 py-1.5 text-xs"
                          >
                            Não
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRowDeleteId(trip.id)}
                          className="ios-btn-secondary px-2.5 py-1.5 text-xs text-[#D92D20] dark:text-[#FF453A]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Excluir
                        </button>
                      ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-black/[0.02] text-[11px] font-semibold tracking-wide text-[#636366] uppercase dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#AEAEB2]">
                    <th className="px-5 py-3">ID</th>
                    <th className="px-3 py-3">Data</th>
                    <th className="px-3 py-3">Motorista</th>
                    <th className="px-3 py-3">Veículo</th>
                    <th className="px-3 py-3">Cliente</th>
                    <th className="px-3 py-3 text-right">KM</th>
                    <th className="px-3 py-3 text-right">Faturado</th>
                    <th className="px-3 py-3 text-right">Agregado</th>
                    <th className="px-3 py-3 text-right">Lucro Bruto</th>
                    <th className="px-3 py-3 text-right">Pedágios</th>
                    <th className="px-3 py-3 text-right">Lucro (Res. Final)</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                  {paginatedTrips.map((trip) => (
                    <tr
                      key={trip.id}
                      className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-5 py-3 font-mono text-xs font-semibold text-[#1D1D1F] dark:text-white">
                        {trip.tripNumber}
                      </td>
                      <td className="px-3 py-3 font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {trip.tripDate}
                      </td>
                      <td className="px-3 py-3 font-medium text-[#1D1D1F] dark:text-white">
                        {trip.driverName}
                      </td>
                      <td className="px-3 py-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {trip.vehicleCategory} · {trip.vehiclePlate}
                      </td>
                      <td className="px-3 py-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {trip.clientName || '—'}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">{trip.km} km</td>
                      <td className="px-3 py-3 text-right font-mono text-xs font-medium">
                        <span>{formatBRL(trip.clientBilling)}</span>
                        {(trip.clientBonusAmount ?? 0) > 0 && (
                          <span className="block text-[10px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                            +{formatBRL(trip.clientBonusAmount ?? 0)} bonif.
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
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
                      <td className="px-3 py-3 text-right font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {formatBRL(trip.grossProfit)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {formatBRL(trip.tollsTotal)}
                      </td>
                      <td
                        className={`px-3 py-3 text-right font-mono text-xs font-semibold ${
                          trip.netResult >= 0
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : 'text-[#D92D20] dark:text-[#FF453A]'
                        }`}
                      >
                        <span>{formatBRL(trip.netResult)}</span>
                        {(trip.agentCommissionAmount ?? 0) > 0 && (
                          <span className="block text-[10px] font-medium text-[#B45309] dark:text-[#FF9F0A]">
                            -{formatBRL(trip.agentCommissionAmount ?? 0)}{' '}
                            {trip.agentName ? trip.agentName.split(' ')[0] : 'agenc.'}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-xs font-semibold">
                        <span
                          className={
                            trip.paymentStatus === 'pago'
                              ? 'text-[#15803D] dark:text-[#30D158]'
                              : trip.paymentStatus === 'pendente'
                              ? 'text-[#B45309] dark:text-[#FF9F0A]'
                              : 'text-[#D92D20] dark:text-[#FF453A]'
                          }
                        >
                          {STATUS_LABEL[trip.paymentStatus] || trip.paymentStatus}
                        </span>
                        {trip.paymentStatus !== 'cancelada' && (
                          <p className="mt-0.5 text-[10px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                            {CLIENT_BILLING_LABEL[trip.clientBillingStatus || 'a_faturar']}
                            {trip.clientInvoiceNumber ? ` · ${trip.clientInvoiceNumber}` : ''}
                          </p>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleCopyTripSummary(trip)}
                            className="rounded-lg p-1.5 text-[#636366] hover:bg-black/[0.06] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:bg-white/[0.1] dark:hover:text-white"
                            title="Copiar resumo para WhatsApp"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmAction(null);
                              setSelectedTrip(trip);
                            }}
                            className="rounded-lg p-1.5 text-[#636366] hover:bg-black/[0.06] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:bg-white/[0.1] dark:hover:text-white"
                            title="Ver detalhes"
                          >
                            <Eye className="h-4 w-4" />
                          </button>
                          {canEdit && onDuplicateTrip && (
                            <button
                              type="button"
                              onClick={() => onDuplicateTrip(trip)}
                              className="rounded-lg p-1.5 text-[#007AFF] hover:bg-[#007AFF]/10 dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/20"
                              title="Duplicar rota para nova data"
                            >
                              <CopyPlus className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canEdit && trip.paymentStatus !== 'cancelada' && (trip.paymentStatus !== 'pago' || isAdmin) && (
                            <button
                              type="button"
                              onClick={() => openEdit(trip)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[#007AFF] hover:bg-[#007AFF]/10 dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/20"
                              title={
                                isTripFinanciallyLocked(trip)
                                  ? 'Editar referência/observações (financeiro bloqueado)'
                                  : 'Editar / Corrigir rota'
                              }
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline">Editar</span>
                            </button>
                          )}
                          {isAdmin &&
                            !isTripFinanciallyLocked(trip) &&
                            trip.agentCommissionStatus !== 'pago' &&
                            (confirmRowDeleteId === trip.id ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => handleDeleteTrip(trip)}
                                  className="rounded-lg bg-[#D92D20] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                                >
                                  {saving ? '...' : 'Excluir'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRowDeleteId(null)}
                                  className="ios-btn-secondary px-2 py-1 text-[11px]"
                                >
                                  Não
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRowDeleteId(trip.id)}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[#D92D20] hover:bg-red-50 dark:text-[#FF453A] dark:hover:bg-red-950/40"
                                title="Excluir rota/viagem"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span className="hidden xl:inline">Excluir</span>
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

        {filteredTrips.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] px-5 py-3 text-xs text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
            <span className="font-mono">
              Exibindo {(safePage - 1) * PAGE_SIZE + 1}–
              {Math.min(safePage * PAGE_SIZE, filteredTrips.length)} de {filteredTrips.length} rotas
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="ios-btn-secondary px-3 py-1 disabled:opacity-40"
              >
                Anterior
              </button>
              <span className="font-mono font-semibold text-[#1D1D1F] dark:text-white">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="ios-btn-secondary px-3 py-1 disabled:opacity-40"
              >
                Próxima
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Trip Details iOS Sheet */}
      {selectedTrip && (
        <div
          className="ios-modal-backdrop"
          onClick={() => {
            setConfirmAction(null);
            setSelectedTrip(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Detalhes da viagem ${selectedTrip.tripNumber}`}
            className="ios-modal-sheet max-w-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
              <div>
                <p className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                  {selectedTrip.tripNumber} · {STATUS_LABEL[selectedTrip.paymentStatus]}
                </p>
                <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  {selectedTrip.driverName} · {selectedTrip.vehicleCategory} (
                  {selectedTrip.vehiclePlate})
                </h3>
              </div>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => {
                  setConfirmAction(null);
                  setSelectedTrip(null);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-3">
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Data</span>
                <p className="mt-0.5 font-mono font-semibold">{selectedTrip.tripDate}</p>
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Cliente</span>
                <p className="mt-0.5 font-semibold">{selectedTrip.clientName || 'Não informado'}</p>
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Quilometragem</span>
                <p className="mt-0.5 font-mono font-semibold">{selectedTrip.km} km</p>
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">
                  Faixa Cliente ({selectedTrip.clientBracketLabel})
                </span>
                <p className="mt-0.5 font-mono font-semibold">
                  {formatBRL(selectedTrip.clientBilling)}
                </p>
                {(selectedTrip.clientBonusAmount ?? 0) > 0 && (
                  <p className="font-mono text-[11px] font-medium text-[#007AFF] dark:text-[#0A84FF]">
                    Tab. {formatBRL(selectedTrip.clientBilling - (selectedTrip.clientBonusAmount ?? 0))} +{' '}
                    {formatBRL(selectedTrip.clientBonusAmount ?? 0)} bonif.
                  </p>
                )}
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">
                  Faixa Agregado ({selectedTrip.aggregateBracketLabel})
                </span>
                <p className="mt-0.5 font-mono font-semibold">
                  {formatBRL(selectedTrip.aggregatePayment)}
                </p>
                {((selectedTrip.driverBonusAmount ?? 0) > 0 ||
                  (selectedTrip.driverExtraPayment ?? 0) > 0) && (
                  <p className="font-mono text-[11px] font-medium text-[#B45309] dark:text-[#FF9F0A]">
                    Tab.{' '}
                    {formatBRL(
                      selectedTrip.aggregatePayment -
                        (selectedTrip.driverBonusAmount ?? 0) -
                        (selectedTrip.driverExtraPayment ?? 0)
                    )}
                    {(selectedTrip.driverBonusAmount ?? 0) > 0
                      ? ` + ${formatBRL(selectedTrip.driverBonusAmount ?? 0)} bonif.`
                      : ''}
                    {(selectedTrip.driverExtraPayment ?? 0) > 0
                      ? ` + ${formatBRL(selectedTrip.driverExtraPayment ?? 0)} adic.`
                      : ''}
                  </p>
                )}
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Lucro Bruto</span>
                <p className="mt-0.5 font-mono font-semibold text-[#1D1D1F] dark:text-white">
                  {formatBRL(selectedTrip.grossProfit)}
                </p>
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Pedágios Total</span>
                <p className="mt-0.5 font-mono font-semibold">
                  {formatBRL(selectedTrip.tollsTotal)}
                </p>
              </div>
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Despesas Empresa</span>
                <p className="mt-0.5 font-mono font-semibold">
                  {formatBRL(selectedTrip.companyExpenses + selectedTrip.tollsPaidByCompany)}
                </p>
              </div>
              {(selectedTrip.agentCommissionAmount ?? 0) > 0 && (
                <div>
                  <span className="text-[#636366] dark:text-[#AEAEB2]">
                    Agenciador ({selectedTrip.agentName || 'Avulso'})
                  </span>
                  <p className="mt-0.5 font-mono font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                    -{formatBRL(selectedTrip.agentCommissionAmount ?? 0)} (
                    {selectedTrip.agentCommissionStatus === 'pago' ? 'Pago' : 'Pendente'})
                  </p>
                </div>
              )}
              <div>
                <span className="text-[#636366] dark:text-[#AEAEB2]">Lucro (Resultado Final)</span>
                <p
                  className={`mt-0.5 font-mono font-bold ${
                    selectedTrip.netResult >= 0
                      ? 'text-[#15803D] dark:text-[#30D158]'
                      : 'text-[#D92D20] dark:text-[#FF453A]'
                  }`}
                >
                  {formatBRL(selectedTrip.netResult)}
                </p>
              </div>
              {selectedTrip.paymentStatus !== 'cancelada' && (
                <div>
                  <span className="text-[#636366] dark:text-[#AEAEB2]">Cobrança Cliente</span>
                  <p className="mt-0.5 font-semibold text-[#1D1D1F] dark:text-white">
                    {CLIENT_BILLING_LABEL[selectedTrip.clientBillingStatus || 'a_faturar']}
                    {selectedTrip.clientInvoiceNumber
                      ? ` (${selectedTrip.clientInvoiceNumber})`
                      : ''}
                  </p>
                </div>
              )}
            </div>

            {/* Linked Tolls (Apple Grouped Inset List) */}
            <div className="mt-5 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <p className="text-xs font-semibold text-[#1D1D1F] dark:text-white">
                Pedágios Vinculados ({selectedTripTolls.length})
              </p>
              {selectedTripTolls.length === 0 ? (
                <p className="mt-1 text-xs text-[#8E8E93]">Nenhum pedágio vinculado.</p>
              ) : (
                <div className="mt-2 divide-y divide-black/[0.05] rounded-[14px] bg-[#F2F2F7] dark:divide-white/[0.08] dark:bg-[#2C2C2E]">
                  {selectedTripTolls.map((tl) => (
                    <div
                      key={tl.id}
                      className="flex items-center justify-between px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-[#1D1D1F] dark:text-white">
                          {[tl.highway, tl.plaza].filter(Boolean).join(' · ') || 'Pedágio na rota'}
                        </p>
                        <p className="text-[#636366] dark:text-[#AEAEB2]">
                          {tl.tagOperator} · {tl.paymentMethod} ·{' '}
                          {REIMB_LABEL[tl.reimbursementStatus] || tl.reimbursementStatus}
                        </p>
                      </div>
                      <span className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                        {formatBRL(tl.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-5 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <p className="text-xs font-semibold text-[#1D1D1F] dark:text-white">
                Snapshot da Tabela no Lançamento (v{selectedTrip.pricingSnapshot.tableVersion})
              </p>
              <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
                Cliente: {selectedTrip.pricingSnapshot.clientBracketLabel} (
                {formatBRL(selectedTrip.pricingSnapshot.clientBilling)}) · Agregado:{' '}
                {selectedTrip.pricingSnapshot.aggregateBracketLabel} (
                {formatBRL(selectedTrip.pricingSnapshot.aggregatePayment)})
              </p>
              {selectedTrip.receiptRef && (
                <p className="mt-1.5 text-xs text-[#3A3A3C] dark:text-[#EBEBF5]/85">
                  Comprovante / Referência: <strong>{selectedTrip.receiptRef}</strong>
                </p>
              )}
              {selectedTrip.notes && (
                <p className="mt-1.5 text-xs text-[#3A3A3C] dark:text-[#EBEBF5]/85">
                  Observações: {selectedTrip.notes}
                </p>
              )}
            </div>

            {/* Trip Audit History */}
            <div className="mt-5 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F] dark:text-white">
                <History className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                Histórico de Alterações desta Viagem
              </div>
              <div className="mt-2 space-y-1.5">
                {auditLogs.filter((l) => l.entityId === selectedTrip.id).length === 0 ? (
                  <p className="text-xs text-[#8E8E93]">Sem registros adicionais.</p>
                ) : (
                  auditLogs
                    .filter((l) => l.entityId === selectedTrip.id)
                    .map((log) => (
                      <div key={log.id} className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                        <span className="font-semibold text-[#1D1D1F] dark:text-white">
                          {log.actorEmail}:
                        </span>{' '}
                        {log.summary}
                      </div>
                    ))
                )}
              </div>
            </div>

            {/* Action Footer */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyTripSummary(selectedTrip)}
                  className="ios-btn-secondary"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copiar Resumo
                </button>
                {canEdit && onDuplicateTrip && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedTrip;
                      setSelectedTrip(null);
                      onDuplicateTrip(target);
                    }}
                    className="ios-btn-secondary text-[#007AFF] dark:text-[#0A84FF]"
                  >
                    <CopyPlus className="h-3.5 w-3.5" />
                    Duplicar Rota
                  </button>
                )}
              </div>

              {confirmAction ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-[#D92D20] dark:text-[#FF453A]">
                    {confirmAction === 'cancel'
                      ? 'Confirmar cancelamento?'
                      : 'Excluir viagem e pedágios permanentemente?'}
                  </span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={
                      confirmAction === 'cancel'
                        ? handleCancelSelectedTrip
                        : handleDeleteSelectedTrip
                    }
                    className="rounded-[10px] bg-[#D92D20] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                  >
                    {saving ? 'Processando...' : 'Confirmar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="ios-btn-secondary py-1.5"
                  >
                    Voltar
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {canEdit && selectedTrip.paymentStatus === 'pendente' && (
                    <button
                      type="button"
                      onClick={() => setConfirmAction('cancel')}
                      className="ios-btn-secondary text-[#B45309] dark:text-[#FF9F0A]"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Cancelar Viagem
                    </button>
                  )}
                  {isAdmin &&
                    !isTripFinanciallyLocked(selectedTrip) &&
                    selectedTrip.agentCommissionStatus !== 'pago' && (
                    <button
                      type="button"
                      onClick={() => setConfirmAction('delete')}
                      className="ios-btn-secondary text-[#D92D20] dark:text-[#FF453A]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Excluir
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit / Correct Trip iOS Sheet */}
      {editingTrip && (
        <div className="ios-modal-backdrop" onClick={() => setEditingTrip(null)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={`Corrigir Viagem ${editingTrip.tripNumber}`}
            onSubmit={handleSaveEdit}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-lg"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Corrigir Viagem {editingTrip.tripNumber}
              </h3>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setEditingTrip(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 rounded-[12px] border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                {errorMsg}
              </div>
            )}

            {editModalLocked && (
              <div className="mt-3 rounded-[12px] border border-amber-300/60 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-200">
                Viagem já paga ao motorista e/ou faturada ao cliente. Estorne o pagamento ou a fatura antes de alterar valores, KM, motorista ou cliente; apenas <strong>Comprovante / Referência</strong> e <strong>Observações</strong> podem ser editados.
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Data
                </label>
                <input
                  type="date"
                  disabled={editModalLocked}
                  value={editForm.tripDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setEditForm((f) => {
                      if (!f.recalculateFromTable) {
                        return { ...f, tripDate: nextDate };
                      }
                      const bonus = resolveTripBonus({
                        tripDate: nextDate,
                        clientId: f.clientId || undefined,
                        pricingConfig,
                      });
                      return {
                        ...f,
                        tripDate: nextDate,
                        clientBonusAmount: bonus.clientBonusAmount,
                        driverBonusAmount: bonus.driverBonusAmount,
                        bonusCampaignLabel: bonus.label || '',
                      };
                    });
                  }}
                  required
                  className="ios-input mt-1 w-full py-2 disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Motorista
                </label>
                <select
                  disabled={editModalLocked}
                  value={editForm.driverId}
                  onChange={(e) => {
                    const drv = drivers.find((d) => d.id === e.target.value);
                    setEditForm((f) => ({
                      ...f,
                      driverId: e.target.value,
                      vehicleCategory: drv?.defaultVehicleCategory ?? f.vehicleCategory,
                      vehiclePlate: drv?.defaultPlate ?? f.vehiclePlate,
                    }));
                  }}
                  className="ios-input mt-1 w-full py-2 disabled:opacity-60"
                >
                  {!drivers.some((d) => d.id === editForm.driverId) && editingTrip && (
                    <option value={editingTrip.driverId}>{editingTrip.driverName}</option>
                  )}
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Categoria Veículo
                </label>
                <select
                  disabled={editModalLocked}
                  value={editForm.vehicleCategory}
                  onChange={(e) => {
                    const nextCat = e.target.value.toUpperCase();
                    setEditForm((f) => ({
                      ...f,
                      vehicleCategory: nextCat,
                      agentCommissionAmount:
                        f.recalculateFromTable && (f.agentCommissionAmount > 0 || Boolean(f.agentId))
                          ? resolveDefaultAgentCommission(nextCat, settings?.agentCommissionByCategory)
                          : f.agentCommissionAmount,
                    }));
                  }}
                  required
                  className="ios-input mt-1 w-full py-2 disabled:opacity-60"
                >
                  {!categories.some(
                    (c) => c.code.toUpperCase() === editForm.vehicleCategory.toUpperCase()
                  ) &&
                    editForm.vehicleCategory && (
                      <option value={editForm.vehicleCategory}>{editForm.vehicleCategory}</option>
                    )}
                  {(categories.length > 0
                    ? categories.filter(
                        (c) =>
                          c.active ||
                          c.code.toUpperCase() === editForm.vehicleCategory.toUpperCase()
                      )
                    : [
                        { code: 'VAN', label: 'VAN' },
                        { code: 'HR', label: 'HR' },
                        { code: 'VUC', label: 'VUC' },
                        { code: 'MÉDIO 3/4', label: 'MÉDIO 3/4' },
                      ]
                  ).map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code}
                      {'label' in c && c.label && c.label !== c.code ? ` — ${c.label}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Placa
                </label>
                <input
                  type="text"
                  disabled={editModalLocked}
                  value={editForm.vehiclePlate}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, vehiclePlate: e.target.value.toUpperCase() }))
                  }
                  required
                  className="ios-input mt-1 w-full py-2 disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Quilometragem (km)
                </label>
                <input
                  type="number"
                  disabled={editModalLocked}
                  min={0.1}
                  max={5000}
                  step="any"
                  value={editForm.km}
                  onChange={(e) => setEditForm((f) => ({ ...f, km: Number(e.target.value) }))}
                  required
                  className="ios-input mt-1 w-full py-2 font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Adicional p/ Fechar Rota (R$)
                </label>
                <input
                  type="number"
                  disabled={editModalLocked}
                  min={0}
                  step="0.01"
                  value={editForm.driverExtraPayment}
                  onChange={(e) =>
                    setEditForm((f) => ({
                      ...f,
                      driverExtraPayment: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="ios-input mt-1 w-full py-2 font-mono disabled:opacity-60"
                />
                <p className="mt-0.5 text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                  Soma no pagamento do agregado e abate do lucro
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Despesas Empresa (R$)
                </label>
                <input
                  type="number"
                  disabled={editModalLocked}
                  min={0}
                  step="0.01"
                  value={editForm.companyExpenses}
                  onChange={(e) =>
                    setEditForm((f) => ({
                      ...f,
                      companyExpenses: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="ios-input mt-1 w-full py-2 font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Bonificação Cliente (R$)
                </label>
                <input
                  type="number"
                  disabled={editModalLocked}
                  min={0}
                  step="0.01"
                  value={editForm.clientBonusAmount}
                  onChange={(e) =>
                    setEditForm((f) => ({
                      ...f,
                      clientBonusAmount: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="ios-input mt-1 w-full py-2 font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Repasse Bonificação Motorista (R$)
                </label>
                <input
                  type="number"
                  disabled={editModalLocked}
                  min={0}
                  step="0.01"
                  value={editForm.driverBonusAmount}
                  onChange={(e) =>
                    setEditForm((f) => ({
                      ...f,
                      driverBonusAmount: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="ios-input mt-1 w-full py-2 font-mono disabled:opacity-60"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Cliente
                </label>
                <select
                  disabled={editModalLocked}
                  value={editForm.clientId}
                  onChange={(e) => {
                    const nextClientId = e.target.value;
                    setEditForm((f) => {
                      if (!f.recalculateFromTable) {
                        return { ...f, clientId: nextClientId };
                      }
                      const bonus = resolveTripBonus({
                        tripDate: f.tripDate,
                        clientId: nextClientId || undefined,
                        pricingConfig,
                      });
                      return {
                        ...f,
                        clientId: nextClientId,
                        clientBonusAmount: bonus.clientBonusAmount,
                        driverBonusAmount: bonus.driverBonusAmount,
                        bonusCampaignLabel: bonus.label || '',
                      };
                    });
                  }}
                  className="ios-input mt-1 w-full py-2 disabled:opacity-60"
                >
                  <option value="">Não informado</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Agenciador
                </label>
                <select
                  disabled={editModalLocked || editingTrip?.agentCommissionStatus === 'pago'}
                  value={editForm.agentId}
                  onChange={(e) => {
                    const nextAgentId = e.target.value;
                    setEditForm((f) => ({
                      ...f,
                      agentId: nextAgentId,
                      agentCommissionAmount:
                        nextAgentId && f.agentCommissionAmount === 0
                          ? resolveDefaultAgentCommission(
                              f.vehicleCategory,
                              settings?.agentCommissionByCategory
                            )
                          : f.agentCommissionAmount,
                    }));
                  }}
                  className="ios-input mt-1 w-full py-2 disabled:opacity-60"
                >
                  <option value="">Sem vínculo / Avulso</option>
                  {editingTrip?.agentId && !agents.some((a) => a.id === editingTrip.agentId) && (
                    <option value={editingTrip.agentId}>{editingTrip.agentName}</option>
                  )}
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Comissão Agenciador (R$)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  disabled={editModalLocked || editingTrip?.agentCommissionStatus === 'pago'}
                  value={editForm.agentCommissionAmount}
                  onChange={(e) =>
                    setEditForm((f) => ({
                      ...f,
                      agentCommissionAmount: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="ios-input mt-1 w-full py-2 font-mono disabled:opacity-60"
                />
                <p className="mt-0.5 text-[10px] text-[#636366] dark:text-[#AEAEB2]">
                  Abate do resultado líquido
                </p>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Comprovante / Referência
                </label>
                <input
                  type="text"
                  value={editForm.receiptRef}
                  onChange={(e) => setEditForm((f) => ({ ...f, receiptRef: e.target.value }))}
                  placeholder="Ex: CT-e 4412, NF 998"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Observações
                </label>
                <textarea
                  rows={2}
                  value={editForm.notes}
                  onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  className="ios-input mt-1 w-full py-2"
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-[12px] bg-[#F2F2F7] px-3.5 py-2.5 sm:col-span-2 dark:bg-[#2C2C2E]">
                <span className="text-xs font-medium text-[#1D1D1F] dark:text-white">
                  Recalcular faturamento e agregado pela tabela oficial atual
                </span>
                <button
                  type="button"
                  role="switch"
                  disabled={editModalLocked}
                  aria-checked={editForm.recalculateFromTable}
                  onClick={() =>
                    setEditForm((f) => {
                      const nextRecalc = !f.recalculateFromTable;
                      if (!nextRecalc) {
                        return { ...f, recalculateFromTable: false };
                      }
                      const bonus = resolveTripBonus({
                        tripDate: f.tripDate,
                        clientId: f.clientId || undefined,
                        pricingConfig,
                      });
                      return {
                        ...f,
                        recalculateFromTable: true,
                        clientBonusAmount: bonus.clientBonusAmount,
                        driverBonusAmount: bonus.driverBonusAmount,
                        bonusCampaignLabel: bonus.label || '',
                      };
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                    editForm.recalculateFromTable
                      ? 'bg-[#34C759] dark:bg-[#30D158]'
                      : 'bg-black/15 dark:bg-white/20'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      editForm.recalculateFromTable ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {!editModalLocked && editForm.recalculateFromTable && (
                <div className="space-y-3 rounded-[12px] border border-amber-300/60 bg-amber-50 p-3.5 sm:col-span-2 dark:border-amber-700/50 dark:bg-amber-950/35">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                      {editBaseCalc?.outOfRange
                        ? 'KM/Categoria fora das faixas — usar valor combinado'
                        : 'Usar valor combinado manual (sobrescrever tabela)'}
                    </span>
                    <input
                      type="checkbox"
                      checked={editForm.useCustomNegotiated}
                      onChange={(e) =>
                        setEditForm((f) => ({ ...f, useCustomNegotiated: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#007AFF]"
                    />
                  </div>
                  {editForm.useCustomNegotiated && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                          Cliente Combinado (R$)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={editForm.customClientBilling}
                          onChange={(e) =>
                            setEditForm((f) => ({
                              ...f,
                              customClientBilling: Number(e.target.value),
                            }))
                          }
                          className="ios-input mt-1 w-full bg-white py-1.5 font-mono text-xs dark:bg-[#1C1C1E]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                          Agregado Combinado (R$)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={editForm.customAggregatePayment}
                          onChange={(e) =>
                            setEditForm((f) => ({
                              ...f,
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

              {editingTrip && (() => {
                const extraPay = Math.max(0, Number(editForm.driverExtraPayment || 0));
                const expPay = Math.max(0, Number(editForm.companyExpenses || 0));
                const cliBonus = Math.max(0, Number(editForm.clientBonusAmount || 0));
                const drvBonus = Math.max(0, Number(editForm.driverBonusAmount || 0));
                const baseCli =
                  editForm.recalculateFromTable && editBaseCalc && !editBaseCalc.outOfRange
                    ? editBaseCalc.baseClientBilling
                    : typeof editingTrip.pricingSnapshot?.clientBilling === 'number' &&
                      editingTrip.pricingSnapshot.clientBilling > 0
                    ? editingTrip.pricingSnapshot.clientBilling
                    : Math.max(0, editingTrip.clientBilling - (editingTrip.clientBonusAmount ?? 0));
                const previewClient = baseCli + cliBonus;
                const baseAgg =
                  editForm.recalculateFromTable && editBaseCalc && !editBaseCalc.outOfRange
                    ? editBaseCalc.baseAggregatePayment
                    : typeof editingTrip.pricingSnapshot?.aggregatePayment === 'number' &&
                      editingTrip.pricingSnapshot.aggregatePayment > 0
                    ? editingTrip.pricingSnapshot.aggregatePayment
                    : Math.max(
                        0,
                        editingTrip.aggregatePayment -
                          (editingTrip.driverBonusAmount ?? 0) -
                          (editingTrip.driverExtraPayment ?? 0)
                      );
                const previewAgg = baseAgg + drvBonus + extraPay;
                const agentCommPay = Math.max(0, Number(editForm.agentCommissionAmount || 0));
                const previewGross = previewClient - previewAgg;
                const previewNet =
                  previewGross -
                  (editBaseCalc?.tollsPaidByCompany ?? editingTrip.tollsPaidByCompany) -
                  expPay -
                  agentCommPay;
                return (
                  <div className="grid grid-cols-2 gap-3 rounded-[12px] bg-[#F2F2F7] p-3 text-xs sm:col-span-2 sm:grid-cols-4 dark:bg-[#2C2C2E]">
                    <div>
                      <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Cliente</span>
                      <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                        {formatBRL(previewClient)}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Agregado Total</span>
                      <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                        {formatBRL(previewAgg)}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">Lucro Bruto</span>
                      <p className="font-mono font-bold text-[#636366] dark:text-[#AEAEB2]">
                        {formatBRL(previewGross)}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                        Lucro (Res. Final)
                      </span>
                      <p
                        className={`font-mono font-bold ${
                          previewNet >= 0
                            ? 'text-[#15803D] dark:text-[#30D158]'
                            : 'text-[#D92D20] dark:text-[#FF453A]'
                        }`}
                      >
                        {formatBRL(previewNet)}
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <div>
                {isAdmin &&
                  editingTrip &&
                  !editModalLocked &&
                  editingTrip.agentCommissionStatus !== 'pago' && (
                  confirmRowDeleteId === editingTrip.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleDeleteTrip(editingTrip)}
                        className="rounded-[10px] bg-[#D92D20] px-3 py-2 text-xs font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                      >
                        {saving ? 'Excluindo...' : 'Confirmar Exclusão'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRowDeleteId(null)}
                        className="ios-btn-secondary px-3 py-2 text-xs"
                      >
                        Voltar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRowDeleteId(editingTrip.id)}
                      className="ios-btn-secondary px-3.5 py-2.5 text-[#D92D20] dark:text-[#FF453A]"
                    >
                      <Trash2 className="h-4 w-4" />
                      Excluir Viagem
                    </button>
                  )
                )}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingTrip(null)}
                  className="ios-btn-secondary px-4 py-2.5"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="ios-btn-primary px-5 py-2.5 text-sm"
                >
                  {saving ? 'Salvando...' : 'Salvar Correção'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
