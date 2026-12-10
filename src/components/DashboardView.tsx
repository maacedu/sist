import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CalendarClock,
  RotateCcw,
  Truck,
  Wallet,
} from 'lucide-react';
import { addDaysLocalIso, getLocalIsoDate } from '../lib/date';
import { getLastBackupAt } from '../lib/dataService';
import {
  computeClosingAdjustmentsImpact,
  computeReceivablesSummary,
} from '../lib/financials';
import { formatBRL, roundCurrency } from '../lib/pricing';
import type {
  AgentCommissionPayment,
  Client,
  ClientInvoice,
  Driver,
  Payment,
  Toll,
  Trip,
  VehicleCategory,
} from '../types';

function RadialRing({
  percent,
  size = 54,
  strokeWidth = 5,
  color = '#007AFF',
  trackColor = 'rgba(148, 163, 184, 0.22)',
  label,
}: {
  percent: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
  trackColor?: string;
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (clamped / 100) * circ;
  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={circ}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      {label !== undefined && (
        <span className="absolute font-mono text-[11px] font-bold text-[#1D1D1F] dark:text-white">
          {label}
        </span>
      )}
    </div>
  );
}

function AreaSparkline({
  values,
  tone,
  gradId,
}: {
  values: number[];
  tone: 'green' | 'red';
  gradId: string;
}) {
  const pts = values.length >= 2 ? values : values.length === 1 ? [values[0], values[0]] : [0, 0];
  const maxVal = Math.max(...pts, 1);
  const w = 260;
  const h = 74;
  const padX = 6;
  const padTop = 8;
  const padBottom = 8;
  const usableH = h - padTop - padBottom;

  const coords = pts.map((v, idx) => {
    const x = padX + (idx / Math.max(1, pts.length - 1)) * (w - padX * 2);
    const y = padTop + usableH - (Math.max(0, v) / maxVal) * usableH;
    return { x, y };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${h} L ${coords[0].x.toFixed(1)} ${h} Z`;
  const stroke = tone === 'green' ? '#22C55E' : '#EF4444';
  const fillTop = tone === 'green' ? 'rgba(34, 197, 94, 0.32)' : 'rgba(239, 68, 68, 0.28)';
  const fillBottom = tone === 'green' ? 'rgba(34, 197, 94, 0.02)' : 'rgba(239, 68, 68, 0.02)';

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-20 w-full overflow-visible">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fillTop} />
          <stop offset="100%" stopColor={fillBottom} />
        </linearGradient>
      </defs>
      {[0.25, 0.65].map((f) => (
        <line
          key={f}
          x1={padX}
          y1={h * f}
          x2={w - padX}
          y2={h * f}
          stroke="currentColor"
          className="text-black/[0.06] dark:text-white/[0.08]"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
      ))}
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={linePath} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      {coords.map((c, idx) => (
        <circle
          key={idx}
          cx={c.x}
          cy={c.y}
          r={idx === coords.length - 1 ? 3.5 : 2.3}
          fill="#FFFFFF"
          stroke={stroke}
          strokeWidth="1.8"
        />
      ))}
    </svg>
  );
}

interface DashboardViewProps {
  trips: Trip[];
  tolls: Toll[];
  drivers: Driver[];
  clients: Client[];
  categories: VehicleCategory[];
  invoices?: ClientInvoice[];
  payments?: Payment[];
  agentPayments?: AgentCommissionPayment[];
  onGoToAssistant?: () => void;
  onNavigate?: (
    module: 'assistente' | 'receber' | 'pagamentos' | 'viagens' | 'agenciadores' | 'admin'
  ) => void;
}

type DatePreset = 'all' | 'today' | '7d' | 'month' | 'prev_month' | 'custom';

function getPresetRange(preset: Exclude<DatePreset, 'custom' | 'all'>): { from: string; to: string } {
  const now = new Date();
  const todayIso = getLocalIsoDate(now);

  if (preset === 'today') {
    return { from: todayIso, to: todayIso };
  }
  if (preset === '7d') {
    return { from: addDaysLocalIso(todayIso, -6), to: todayIso };
  }
  if (preset === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { from: getLocalIsoDate(start), to: todayIso };
  }
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  return { from: getLocalIsoDate(start), to: getLocalIsoDate(end) };
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  trips,
  tolls,
  drivers,
  clients,
  categories,
  invoices = [],
  payments = [],
  agentPayments = [],
  onGoToAssistant,
  onNavigate,
}) => {
  const [preset, setPreset] = useState<DatePreset>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [driverFilter, setDriverFilter] = useState('');
  const [vehicleFilter, setVehicleFilter] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const alerts = useMemo(() => {
    const todayIso = getLocalIsoDate();
    const plus3Iso = addDaysLocalIso(todayIso, 3);
    const minus7Iso = addDaysLocalIso(todayIso, -7);

    const overdueInvoices = invoices.filter(
      (inv) => inv.status === 'aberta' && inv.dueDate < todayIso
    );
    const dueSoonInvoices = invoices.filter(
      (inv) => inv.status === 'aberta' && inv.dueDate >= todayIso && inv.dueDate <= plus3Iso
    );
    const oldUnbilledTrips = trips.filter(
      (t) =>
        t.paymentStatus !== 'cancelada' &&
        (!t.clientBillingStatus || t.clientBillingStatus === 'a_faturar') &&
        !t.clientInvoiceId &&
        t.tripDate <= minus7Iso
    );
    const oldUnpaidDriverTrips = trips.filter(
      (t) => t.paymentStatus === 'pendente' && !t.paymentId && t.tripDate <= minus7Iso
    );
    const oldUnpaidAgentTrips = trips.filter(
      (t) =>
        t.paymentStatus !== 'cancelada' &&
        Number(t.agentCommissionAmount ?? 0) > 0 &&
        t.agentCommissionStatus !== 'pago' &&
        !t.agentPaymentId &&
        t.tripDate <= minus7Iso
    );

    const list: Array<{
      id: string;
      severity: 'critical' | 'warning' | 'info';
      title: string;
      detail: string;
      actionLabel: string;
      target: 'receber' | 'pagamentos' | 'agenciadores' | 'admin';
    }> = [];

    if (overdueInvoices.length > 0) {
      const sum = overdueInvoices.reduce((s, inv) => s + inv.totalBilled, 0);
      list.push({
        id: 'overdue_inv',
        severity: 'critical',
        title: `${overdueInvoices.length} fatura(s) de cliente vencida(s)`,
        detail: `${formatBRL(sum)} em aberto após o vencimento.`,
        actionLabel: 'Cobrar em A Receber',
        target: 'receber',
      });
    }

    if (dueSoonInvoices.length > 0) {
      const sum = dueSoonInvoices.reduce((s, inv) => s + inv.totalBilled, 0);
      list.push({
        id: 'duesoon_inv',
        severity: 'warning',
        title: `${dueSoonInvoices.length} fatura(s) vencendo em até 3 dias`,
        detail: `${formatBRL(sum)} com vencimento próximo.`,
        actionLabel: 'Ver faturas',
        target: 'receber',
      });
    }

    if (oldUnbilledTrips.length > 0) {
      const sum = oldUnbilledTrips.reduce((s, t) => s + t.clientBilling + t.tollsReimbursedByClient, 0);
      list.push({
        id: 'old_unbilled',
        severity: 'warning',
        title: `${oldUnbilledTrips.length} viagem(ns) há mais de 7 dias sem faturar`,
        detail: `${formatBRL(sum)} aguardando emissão de fatura ao cliente.`,
        actionLabel: 'Emitir fatura',
        target: 'receber',
      });
    }

    if (oldUnpaidDriverTrips.length > 0) {
      const sum = oldUnpaidDriverTrips.reduce(
        (s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver,
        0
      );
      list.push({
        id: 'old_unpaid_drv',
        severity: 'info',
        title: `${oldUnpaidDriverTrips.length} viagem(ns) pendente(s) de repasse há > 7 dias`,
        detail: `${formatBRL(sum)} aguardando fechamento com agregado.`,
        actionLabel: 'Ir para Pagamentos',
        target: 'pagamentos',
      });
    }

    if (oldUnpaidAgentTrips.length > 0) {
      const sum = oldUnpaidAgentTrips.reduce(
        (s, t) => s + Number(t.agentCommissionAmount ?? 0),
        0
      );
      list.push({
        id: 'old_unpaid_agt',
        severity: 'info',
        title: `${oldUnpaidAgentTrips.length} comissão(ões) de agenciador há > 7 dias`,
        detail: `${formatBRL(sum)} aguardando acerto com agenciador.`,
        actionLabel: 'Ir para Agenciadores',
        target: 'agenciadores',
      });
    }

    if (trips.length > 0) {
      const lastBackup = getLastBackupAt();
      const backupAgeMs = lastBackup ? Date.now() - Date.parse(lastBackup) : Infinity;
      const isBackupOverdue = !lastBackup || !Number.isFinite(backupAgeMs) || backupAgeMs > 7 * 24 * 60 * 60 * 1000;
      if (isBackupOverdue) {
        list.push({
          id: 'backup_overdue',
          severity: lastBackup ? 'warning' : 'info',
          title: lastBackup
            ? 'Backup JSON desatualizado (+7 dias)'
            : 'Nenhum backup JSON realizado ainda',
          detail: lastBackup
            ? `Última cópia salva em ${new Date(lastBackup).toLocaleDateString('pt-BR')}. Baixe uma cópia atualizada.`
            : 'Exporte uma cópia de segurança em JSON para proteger todos os registros.',
          actionLabel: 'Fazer Backup',
          target: 'admin',
        });
      }
    }

    return list;
  }, [invoices, trips]);

  const applyPreset = (p: Exclude<DatePreset, 'custom'>) => {
    setPreset(p);
    if (p === 'all') {
      setDateFrom('');
      setDateTo('');
    } else {
      const r = getPresetRange(p);
      setDateFrom(r.from);
      setDateTo(r.to);
    }
  };

  const filteredTrips = useMemo(() => {
    return trips.filter((t) => {
      if (t.paymentStatus === 'cancelada') return false;
      if (dateFrom && t.tripDate < dateFrom) return false;
      if (dateTo && t.tripDate > dateTo) return false;
      if (driverFilter && t.driverId !== driverFilter) return false;
      if (vehicleFilter && t.vehicleCategory !== vehicleFilter) return false;
      if (clientFilter && t.clientId !== clientFilter) return false;
      return true;
    });
  }, [trips, dateFrom, dateTo, driverFilter, vehicleFilter, clientFilter]);

  const filteredTripIds = useMemo(
    () => new Set(filteredTrips.map((t) => t.id)),
    [filteredTrips]
  );

  const filteredTolls = useMemo(
    () => tolls.filter((tl) => filteredTripIds.has(tl.tripId)),
    [tolls, filteredTripIds]
  );

  const hasActiveFilters = Boolean(
    dateFrom || dateTo || driverFilter || vehicleFilter || clientFilter
  );

  const metrics = useMemo(() => {
    const totalBilling = roundCurrency(filteredTrips.reduce((s, t) => s + t.clientBilling, 0));
    const totalAggregate = roundCurrency(
      filteredTrips.reduce((s, t) => s + t.aggregatePayment, 0)
    );
    const grossProfit = roundCurrency(filteredTrips.reduce((s, t) => s + t.grossProfit, 0));
    const totalTolls = roundCurrency(filteredTolls.reduce((s, t) => s + t.amount, 0));
    const companyTollExpenses = roundCurrency(
      filteredTrips.reduce((s, t) => s + t.tollsPaidByCompany, 0)
    );
    const otherExpenses = roundCurrency(filteredTrips.reduce((s, t) => s + t.companyExpenses, 0));
    const totalExpenses = roundCurrency(companyTollExpenses + otherExpenses);
    const totalAgentCommissions = roundCurrency(
      filteredTrips.reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)
    );
    const pendingAgentCommissions = roundCurrency(
      filteredTrips
        .filter(
          (t) =>
            Number(t.agentCommissionAmount ?? 0) > 0 &&
            t.agentCommissionStatus !== 'pago' &&
            !t.agentPaymentId
        )
        .reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)
    );

    const adjustmentsImpact = computeClosingAdjustmentsImpact({
      payments,
      agentPayments,
      invoices,
      filteredTripIds,
      hasActiveFilters,
    });

    const tripsNetResult = roundCurrency(filteredTrips.reduce((s, t) => s + t.netResult, 0));
    const netResult = roundCurrency(tripsNetResult + adjustmentsImpact.netAdjustmentImpact);
    const totalKm = filteredTrips.reduce((s, t) => s + t.km, 0);
    const activeDriversCount = drivers.filter((d) => d.status === 'ativo').length;
    const pendingPayments = roundCurrency(
      filteredTrips
        .filter((t) => t.paymentStatus === 'pendente')
        .reduce((s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver, 0)
    );
    const paidDriverAmount = roundCurrency(
      filteredTrips
        .filter((t) => t.paymentStatus === 'pago')
        .reduce((s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver, 0)
    );

    const scopedInvoices = hasActiveFilters
      ? invoices.filter((inv) => inv.tripIds.some((id) => filteredTripIds.has(id)))
      : invoices;
    const recSummary = computeReceivablesSummary(
      hasActiveFilters ? filteredTrips : trips,
      scopedInvoices
    );
    const clientReceivable = recSummary.totalPendingToReceive;
    const collectedClientAmount = recSummary.receivedAmount;
    const collectedClientsPct = recSummary.collectedPct;

    const totalDriverObligation = paidDriverAmount + pendingPayments;
    const settledDriversPct =
      totalDriverObligation > 0 ? Math.round((paidDriverAmount / totalDriverObligation) * 100) : 100;

    const effectiveBillingBase = totalBilling + adjustmentsImpact.invoiceAdjustments;
    const marginPct = effectiveBillingBase > 0 ? (netResult / effectiveBillingBase) * 100 : 0;
    const avgTicket = filteredTrips.length > 0 ? totalBilling / filteredTrips.length : 0;
    const revenuePerKm = totalKm > 0 ? totalBilling / totalKm : 0;

    return {
      totalBilling,
      totalAggregate,
      grossProfit,
      totalTolls,
      totalExpenses,
      totalAgentCommissions,
      pendingAgentCommissions,
      adjustmentsImpact,
      netResult,
      tripCount: filteredTrips.length,
      totalKm,
      activeDriversCount,
      pendingPayments,
      paidDriverAmount,
      settledDriversPct,
      clientReceivable,
      collectedClientAmount,
      collectedClientsPct,
      marginPct,
      avgTicket,
      revenuePerKm,
    };
  }, [
    filteredTrips,
    filteredTolls,
    filteredTripIds,
    hasActiveFilters,
    trips,
    drivers,
    invoices,
    payments,
    agentPayments,
  ]);

  const byCategory = useMemo(() => {
    const map = new Map<string, { trips: number; billing: number; profit: number }>();
    for (const t of filteredTrips) {
      const cur = map.get(t.vehicleCategory) || { trips: 0, billing: 0, profit: 0 };
      cur.trips += 1;
      cur.billing += t.clientBilling;
      cur.profit += t.netResult;
      map.set(t.vehicleCategory, cur);
    }
    return Array.from(map.entries())
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.billing - a.billing);
  }, [filteredTrips]);

  const dailySeries = useMemo(() => {
    const map = new Map<
      string,
      { billing: number; aggregate: number; gross: number; net: number; costs: number }
    >();
    for (const t of filteredTrips) {
      const cur = map.get(t.tripDate) || { billing: 0, aggregate: 0, gross: 0, net: 0, costs: 0 };
      cur.billing += t.clientBilling;
      cur.aggregate += t.aggregatePayment;
      cur.gross += t.grossProfit;
      cur.net += t.netResult;
      cur.costs += t.tollsTotal + t.companyExpenses + Number(t.agentCommissionAmount ?? 0);
      map.set(t.tripDate, cur);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-12)
      .map(([date, v]) => ({ date, ...v }));
  }, [filteredTrips]);

  const maxSeriesVal = useMemo(() => {
    return Math.max(...dailySeries.map((d) => Math.max(d.billing, d.aggregate)), 100);
  }, [dailySeries]);

  const topDrivers = useMemo(() => {
    const map = new Map<string, { trips: number; km: number; earned: number }>();
    for (const t of filteredTrips) {
      const cur = map.get(t.driverName) || { trips: 0, km: 0, earned: 0 };
      cur.trips += 1;
      cur.km += t.km;
      cur.earned += t.aggregatePayment;
      map.set(t.driverName, cur);
    }
    return Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.earned - a.earned)
      .slice(0, 6);
  }, [filteredTrips]);

  const hoveredPoint = hoveredIdx !== null ? dailySeries[hoveredIdx] ?? null : null;

  return (
    <div className="space-y-6">
      {/* Operational & Financial Alerts */}
      {alerts.length > 0 && (
        <section className="ios-card p-5">
          <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
            <h2 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
              Alertas Operacionais e Vencimentos
            </h2>
            <span className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
              {alerts.length} pendência(s)
            </span>
          </div>
          <div className="mt-3.5 grid grid-cols-1 gap-3 md:grid-cols-2">
            {alerts.map((al) => (
              <div
                key={al.id}
                className={`flex items-center justify-between gap-3 rounded-[14px] border px-4 py-3 transition-colors ${
                  al.severity === 'critical'
                    ? 'border-red-500/20 bg-red-500/[0.06] dark:border-red-400/20 dark:bg-red-500/[0.1]'
                    : al.severity === 'warning'
                    ? 'border-amber-500/20 bg-amber-500/[0.06] dark:border-amber-400/20 dark:bg-amber-500/[0.1]'
                    : 'border-[#007AFF]/20 bg-[#007AFF]/[0.05] dark:border-[#0A84FF]/25 dark:bg-[#0A84FF]/[0.1]'
                }`}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {al.severity === 'critical' ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D92D20] dark:text-[#FF453A]" />
                  ) : al.severity === 'warning' ? (
                    <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309] dark:text-[#FF9F0A]" />
                  ) : (
                    <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
                  )}
                  <div className="min-w-0">
                    <p
                      className={`text-xs font-bold ${
                        al.severity === 'critical'
                          ? 'text-[#D92D20] dark:text-[#FF453A]'
                          : al.severity === 'warning'
                          ? 'text-[#B45309] dark:text-[#FF9F0A]'
                          : 'text-[#1D1D1F] dark:text-white'
                      }`}
                    >
                      {al.title}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                      {al.detail}
                    </p>
                  </div>
                </div>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate(al.target)}
                    className="ios-btn-secondary shrink-0 bg-white/90 px-3 py-1.5 text-xs whitespace-nowrap dark:bg-[#1C1C1E]/90"
                  >
                    {al.actionLabel}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Filters & Apple Segmented Period Presets */}
      <section className="ios-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
          <div className="ios-segmented">
            {(
              [
                ['all', 'Todo Período'],
                ['today', 'Hoje'],
                ['7d', '7 dias'],
                ['month', 'Este Mês'],
                ['prev_month', 'Mês Anterior'],
              ] as Array<[Exclude<DatePreset, 'custom'>, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyPreset(key)}
                className={`ios-segmented-item ${
                  preset === key ? 'ios-segmented-active' : 'ios-segmented-idle'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-[#636366] dark:text-[#AEAEB2]">
            <span>
              Margem Líquida (Lucro):{' '}
              <strong
                className={`font-mono ${
                  metrics.marginPct >= 0
                    ? 'text-[#15803D] dark:text-[#30D158]'
                    : 'text-[#D92D20] dark:text-[#FF453A]'
                }`}
              >
                {metrics.marginPct.toFixed(1)}%
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Ticket Médio:{' '}
              <strong className="font-mono text-[#1D1D1F] dark:text-white">
                {formatBRL(metrics.avgTicket)}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Receita/km:{' '}
              <strong className="font-mono text-[#1D1D1F] dark:text-white">
                {formatBRL(metrics.revenuePerKm)}
              </strong>
            </span>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
              Data Inicial
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setPreset('custom');
                setDateFrom(e.target.value);
              }}
              className="ios-input mt-1 py-2 font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
              Data Final
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setPreset('custom');
                setDateTo(e.target.value);
              }}
              className="ios-input mt-1 py-2 font-mono text-xs"
            />
          </div>
          <div className="min-w-[160px] flex-1">
            <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
              Motorista
            </label>
            <select
              value={driverFilter}
              onChange={(e) => setDriverFilter(e.target.value)}
              className="ios-input mt-1 w-full py-2 text-xs"
            >
              <option value="">Todos os motoristas</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[140px] flex-1">
            <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
              Veículo
            </label>
            <select
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value)}
              className="ios-input mt-1 w-full py-2 text-xs"
            >
              <option value="">Todas as categorias</option>
              {categories.map((c) => (
                <option key={c.id} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[160px] flex-1">
            <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
              Cliente
            </label>
            <select
              value={clientFilter}
              onChange={(e) => setClientFilter(e.target.value)}
              className="ios-input mt-1 w-full py-2 text-xs"
            >
              <option value="">Todos os clientes</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          {(dateFrom || dateTo || driverFilter || vehicleFilter || clientFilter) && (
            <button
              type="button"
              onClick={() => {
                setPreset('all');
                setDateFrom('');
                setDateTo('');
                setDriverFilter('');
                setVehicleFilter('');
                setClientFilter('');
              }}
              className="ios-btn-secondary"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Limpar
            </button>
          )}
        </div>
      </section>

      {/* 3-Column Fintech Executive Showcase (Cobalt Card + Rings + Area Trends) */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Card 1: Featured Cobalt Financial Card + Directional Inflow/Outflow Stream */}
        <div className="ios-card flex flex-col justify-between p-5 lg:col-span-4">
          <div className="fintech-blue-card p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold tracking-wide text-white/80 uppercase">
                  Caixa Operacional
                </p>
                <p className="mt-0.5 text-xs font-medium text-white/90">El Nathan Transportes</p>
              </div>
              <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-white/18 backdrop-blur-xs">
                <Truck className="h-4 w-4 text-white" />
              </div>
            </div>

            <div className="mt-5">
              <p className="text-[11px] font-medium text-white/75">
                Lucro da Empresa (Resultado Final)
              </p>
              <p className="mt-0.5 font-mono text-2xl font-bold tracking-tight text-white">
                {formatBRL(metrics.netResult)}
              </p>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/15 pt-3 text-[11px] text-white/85">
              <span>
                Faturamento{' '}
                <strong className="font-mono text-white">{formatBRL(metrics.totalBilling)}</strong>
              </span>
              <span className="font-mono font-semibold text-white">
                Margem {metrics.marginPct.toFixed(1)}%
              </span>
            </div>
          </div>

          <div className="mt-4 divide-y divide-black/[0.05] dark:divide-white/[0.07]">
            <div className="flex items-center justify-between py-2.5 text-xs">
              <span className="flex items-center gap-2.5 font-medium text-[#1D1D1F] dark:text-white">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#007AFF] text-white dark:bg-[#0A84FF]">
                  <ArrowDown className="h-3.5 w-3.5" />
                </span>
                Faturamento Clientes
              </span>
              <span className="font-mono font-bold text-[#15803D] dark:text-[#30D158]">
                +{formatBRL(metrics.totalBilling)}
              </span>
            </div>

            <div className="flex items-center justify-between py-2.5 text-xs">
              <span className="flex items-center gap-2.5 font-medium text-[#1D1D1F] dark:text-white">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#EF4444] text-white">
                  <ArrowUp className="h-3.5 w-3.5" />
                </span>
                Pagamento Agregados
              </span>
              <span className="font-mono font-semibold text-[#1D1D1F] dark:text-white">
                -{formatBRL(metrics.totalAggregate)}
              </span>
            </div>

            <div className="flex items-center justify-between py-2.5 text-xs">
              <span className="flex items-center gap-2.5 font-medium text-[#1D1D1F] dark:text-white">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#EF4444]/85 text-white">
                  <ArrowUp className="h-3.5 w-3.5" />
                </span>
                Pedágios ({filteredTolls.length})
              </span>
              <span className="font-mono font-semibold text-[#636366] dark:text-[#AEAEB2]">
                -{formatBRL(metrics.totalTolls)}
              </span>
            </div>

            <div className="flex items-center justify-between py-2.5 text-xs">
              <span className="flex items-center gap-2.5 font-medium text-[#1D1D1F] dark:text-white">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#D92D20] text-white">
                  <ArrowUp className="h-3.5 w-3.5" />
                </span>
                Despesas Empresa
              </span>
              <span className="font-mono font-semibold text-[#D92D20] dark:text-[#FF453A]">
                -{formatBRL(metrics.totalExpenses)}
              </span>
            </div>

            <div className="flex items-center justify-between py-2.5 text-xs">
              <span className="flex items-center gap-2.5 font-medium text-[#1D1D1F] dark:text-white">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#AF52DE] text-white">
                  <ArrowUp className="h-3.5 w-3.5" />
                </span>
                <span>
                  Comissões Agenciadores
                  {metrics.pendingAgentCommissions > 0 && (
                    <span className="block font-mono text-[10px] text-[#B45309] dark:text-[#FF9F0A]">
                      {formatBRL(metrics.pendingAgentCommissions)} a pagar
                    </span>
                  )}
                </span>
              </span>
              {onNavigate && metrics.totalAgentCommissions > 0 ? (
                <button
                  type="button"
                  onClick={() => onNavigate('agenciadores')}
                  className="font-mono font-semibold text-[#AF52DE] hover:underline dark:text-[#BF5AF2]"
                >
                  -{formatBRL(metrics.totalAgentCommissions)}
                </button>
              ) : (
                <span className="font-mono font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  -{formatBRL(metrics.totalAgentCommissions)}
                </span>
              )}
            </div>

            {metrics.adjustmentsImpact.hasAnyAdjustment && (
              <div className="flex items-center justify-between pt-2.5 text-xs">
                <span className="flex items-center gap-2.5 font-medium text-[#1D1D1F] dark:text-white">
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full text-white ${
                      metrics.adjustmentsImpact.netAdjustmentImpact >= 0
                        ? 'bg-[#34C759]'
                        : 'bg-[#FF9500]'
                    }`}
                  >
                    {metrics.adjustmentsImpact.netAdjustmentImpact >= 0 ? (
                      <ArrowDown className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowUp className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <span>
                    Ajustes de Fechamento
                    <span className="block text-[10px] text-[#8E8E93]">
                      Acertos / faturas ({metrics.adjustmentsImpact.invoiceAdjustments >= 0 ? '+' : ''}
                      {formatBRL(metrics.adjustmentsImpact.invoiceAdjustments)} cli ·{' '}
                      {formatBRL(
                        metrics.adjustmentsImpact.driverAdjustments +
                          metrics.adjustmentsImpact.agentAdjustments
                      )}{' '}
                      rep.)
                    </span>
                  </span>
                </span>
                <span
                  className={`font-mono font-semibold ${
                    metrics.adjustmentsImpact.netAdjustmentImpact >= 0
                      ? 'text-[#15803D] dark:text-[#30D158]'
                      : 'text-[#D92D20] dark:text-[#FF453A]'
                  }`}
                >
                  {metrics.adjustmentsImpact.netAdjustmentImpact >= 0 ? '+' : ''}
                  {formatBRL(metrics.adjustmentsImpact.netAdjustmentImpact)}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Card 2: Radial Donut & Settlement / Receivable Health Rings */}
        <div className="ios-card flex flex-col justify-between p-5 lg:col-span-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-bold text-[#1D1D1F] dark:text-white">
                Saúde Financeira e Recebimento
              </h2>
              <p className="text-[11px] text-[#8E8E93]">Progresso de cobrança e repasses</p>
            </div>
            <span className="font-mono text-xs font-bold text-[#007AFF] dark:text-[#0A84FF]">
              {metrics.collectedClientsPct}%
            </span>
          </div>

          <div className="my-4 flex items-center justify-center gap-5">
            <div className="relative inline-flex items-center justify-center">
              <RadialRing
                percent={metrics.collectedClientsPct}
                size={128}
                strokeWidth={11}
                color="#007AFF"
                trackColor="rgba(239, 68, 68, 0.25)"
              />
              <div className="absolute text-center">
                <p className="font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                  {formatBRL(metrics.collectedClientAmount)}
                </p>
                <p className="text-[10px] font-medium text-[#8E8E93]">Recebido</p>
              </div>
            </div>

            <div className="space-y-2.5 text-xs">
              <div>
                <p className="flex items-center gap-1.5 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                  <span className="inline-block h-2 w-2 rounded-full bg-[#007AFF]" />
                  Recebido Clientes
                </p>
                <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                  {formatBRL(metrics.collectedClientAmount)}
                </p>
              </div>
              <div>
                <p className="flex items-center gap-1.5 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                  <span className="inline-block h-2 w-2 rounded-full bg-[#EF4444]" />
                  A Receber
                </p>
                <p className="font-mono font-bold text-[#D92D20] dark:text-[#FF453A]">
                  {formatBRL(metrics.clientReceivable)}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-3 rounded-[15px] bg-[#F2F6FC] px-3.5 py-2.5 dark:bg-[#202632]">
              <div className="flex items-center gap-3">
                <RadialRing
                  percent={metrics.settledDriversPct}
                  size={44}
                  strokeWidth={4}
                  color="#007AFF"
                  label={`${metrics.settledDriversPct}%`}
                />
                <div className="text-xs">
                  <p className="font-semibold text-[#1D1D1F] dark:text-white">
                    Repasses Quitados
                  </p>
                  <p className="font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                    {formatBRL(metrics.paidDriverAmount)} pago ·{' '}
                    {formatBRL(metrics.pendingPayments)} pend.
                  </p>
                </div>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('pagamentos')}
                  className="fintech-circle-arrow"
                  aria-label="Ir para Pagamentos"
                  title="Ir para Pagamentos"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-[15px] bg-[#F2F6FC] px-3.5 py-2.5 dark:bg-[#202632]">
              <div className="flex items-center gap-3">
                <RadialRing
                  percent={Math.max(0, Math.min(100, Math.round(metrics.marginPct)))}
                  size={44}
                  strokeWidth={4}
                  color={metrics.marginPct >= 0 ? '#22C55E' : '#EF4444'}
                  label={`${Math.round(metrics.marginPct)}%`}
                />
                <div className="text-xs">
                  <p className="font-semibold text-[#1D1D1F] dark:text-white">
                    Margem vs. Faturamento
                  </p>
                  <p className="font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                    Lucro {formatBRL(metrics.netResult)} / {formatBRL(metrics.totalBilling)}
                  </p>
                </div>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('receber')}
                  className="fintech-circle-arrow"
                  aria-label="Ir para A Receber"
                  title="Ir para A Receber"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Card 3: Dual Area Sparklines (Green Profit Trend + Coral Cost Trend) */}
        <div className="ios-card flex flex-col justify-between p-5 lg:col-span-4">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Lucro da Empresa (Resultado Final)
                </p>
                <p
                  className={`mt-1 font-mono text-xl font-bold ${
                    metrics.netResult >= 0
                      ? 'text-[#15803D] dark:text-[#30D158]'
                      : 'text-[#D92D20] dark:text-[#FF453A]'
                  }`}
                >
                  {formatBRL(metrics.netResult)}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1 font-mono text-xs font-bold ${
                  metrics.marginPct >= 0
                    ? 'text-[#15803D] dark:text-[#30D158]'
                    : 'text-[#D92D20] dark:text-[#FF453A]'
                }`}
              >
                {metrics.marginPct >= 0 ? '▲' : '▼'} {metrics.marginPct.toFixed(1)}%
              </span>
            </div>
            <div className="mt-2">
              <AreaSparkline
                values={dailySeries.map((d) => d.net)}
                tone={metrics.netResult >= 0 ? 'green' : 'red'}
                gradId="dashProfitGrad"
              />
            </div>
          </div>

          <div className="mt-3 border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08]">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Pedágios e Despesas (Custos)
                </p>
                <p className="mt-1 font-mono text-xl font-bold text-[#D92D20] dark:text-[#FF453A]">
                  {formatBRL(metrics.totalTolls + metrics.totalExpenses)}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-[#D92D20] dark:text-[#FF453A]">
                ▼ {metrics.tripCount} {metrics.tripCount === 1 ? 'viagem' : 'viagens'}
              </span>
            </div>
            <div className="mt-2">
              <AreaSparkline
                values={dailySeries.map((d) => d.costs)}
                tone="red"
                gradId="dashCostGrad"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Operational & Cashflow Strip (6 symmetrical tiles) */}
      <section className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-6">
        <div className="ios-card p-4">
          <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
            Pagamento Agregados
          </p>
          <p className="mt-1.5 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
            {formatBRL(metrics.totalAggregate)}
          </p>
        </div>
        {onNavigate ? (
          <button
            type="button"
            onClick={() => onNavigate('pagamentos')}
            className="ios-card ios-card-hover p-4 text-left"
          >
            <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
              <span>Pagamentos Pendentes</span>
              <ArrowRight className="h-3 w-3 shrink-0 text-[#B45309] dark:text-[#FF9F0A]" />
            </div>
            <p className="mt-1.5 font-mono text-base font-bold text-[#B45309] dark:text-[#FF9F0A]">
              {formatBRL(metrics.pendingPayments)}
            </p>
          </button>
        ) : (
          <div className="ios-card p-4">
            <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
              Pagamentos Pendentes
            </p>
            <p className="mt-1.5 font-mono text-base font-bold text-[#B45309] dark:text-[#FF9F0A]">
              {formatBRL(metrics.pendingPayments)}
            </p>
          </div>
        )}
        {onNavigate ? (
          <button
            type="button"
            onClick={() => onNavigate('receber')}
            className="ios-card ios-card-hover p-4 text-left"
          >
            <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
              <span>A Receber (Clientes)</span>
              <ArrowRight className="h-3 w-3 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
            </div>
            <p className="mt-1.5 font-mono text-base font-bold text-[#007AFF] dark:text-[#0A84FF]">
              {formatBRL(metrics.clientReceivable)}
            </p>
          </button>
        ) : (
          <div className="ios-card p-4">
            <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
              A Receber (Clientes)
            </p>
            <p className="mt-1.5 font-mono text-base font-bold text-[#007AFF] dark:text-[#0A84FF]">
              {formatBRL(metrics.clientReceivable)}
            </p>
          </div>
        )}
        <div className="ios-card p-4">
          <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
            Ticket Médio · KM
          </p>
          <p className="mt-1.5 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
            {formatBRL(metrics.avgTicket)}
          </p>
          <p className="mt-0.5 font-mono text-[10px] text-[#8E8E93]">
            {formatBRL(metrics.revenuePerKm)}/km
          </p>
        </div>
        {onNavigate ? (
          <button
            type="button"
            onClick={() => onNavigate('viagens')}
            className="ios-card ios-card-hover p-4 text-left"
          >
            <div className="flex items-center justify-between gap-1 text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
              <span>Viagens</span>
              <ArrowRight className="h-3 w-3 shrink-0 text-[#8E8E93]" />
            </div>
            <p className="mt-1.5 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
              {metrics.tripCount}
            </p>
          </button>
        ) : (
          <div className="ios-card p-4">
            <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">Viagens</p>
            <p className="mt-1.5 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
              {metrics.tripCount}
            </p>
          </div>
        )}
        <div className="ios-card p-4">
          <p className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2]">
            KM · Frota Ativa
          </p>
          <p className="mt-1.5 font-mono text-base font-bold text-[#1D1D1F] dark:text-white">
            {metrics.totalKm.toLocaleString('pt-BR')} km
          </p>
          <p className="mt-0.5 text-[11px] text-[#8E8E93]">
            {metrics.activeDriversCount}{' '}
            {metrics.activeDriversCount === 1 ? 'motorista ativo' : 'motoristas ativos'}
          </p>
        </div>
      </section>

      {/* Visual Analytics */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Interactive Daily Revenue vs Aggregate Payment SVG Chart */}
        <div className="ios-card p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
                Faturamento vs. Pagamento aos Agregados
              </h2>
              <p className="text-[11px] text-[#8E8E93]">Últimos 12 dias com movimento</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-[#636366] dark:text-[#AEAEB2]">
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                Cliente
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#AEAEB2] dark:bg-[#636366]" />
                Agregado
              </span>
            </div>
          </div>

          <div className="mt-3 min-h-[28px] rounded-[11px] bg-[#F2F2F7]/75 px-3 py-1.5 dark:bg-[#2C2C2E]/70">
            {hoveredPoint ? (
              <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-[#3A3A3C] dark:text-[#EBEBF5]">
                <span className="font-semibold text-[#1D1D1F] dark:text-white">
                  {hoveredPoint.date}
                </span>
                <span>Fat. {formatBRL(hoveredPoint.billing)}</span>
                <span>Agreg. {formatBRL(hoveredPoint.aggregate)}</span>
                <span className="text-[#636366] dark:text-[#AEAEB2]">
                  Bruto {formatBRL(hoveredPoint.gross)}
                </span>
                <span
                  className={`font-semibold ${
                    hoveredPoint.net >= 0
                      ? 'text-[#15803D] dark:text-[#30D158]'
                      : 'text-[#D92D20] dark:text-[#FF453A]'
                  }`}
                >
                  Lucro (Res. Final) {formatBRL(hoveredPoint.net)}
                </span>
              </div>
            ) : (
              <p className="text-xs text-[#8E8E93]">
                Passe o cursor sobre qualquer dia para inspecionar faturamento, agregado e lucro.
              </p>
            )}
          </div>

          {dailySeries.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-xs text-[#8E8E93]">
                Sem dados suficientes no período selecionado.
              </p>
              {trips.length === 0 && onGoToAssistant && (
                <button
                  type="button"
                  onClick={onGoToAssistant}
                  className="ios-btn-primary mt-3"
                >
                  Lançar 1ª Viagem
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ) : (
            <div className="mt-3">
              <svg viewBox="0 0 600 225" className="h-56 w-full">
                <defs>
                  <linearGradient id="billBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3898FF" />
                    <stop offset="100%" stopColor="#0066D6" />
                  </linearGradient>
                  <linearGradient id="billBarGradActive" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0A84FF" />
                    <stop offset="100%" stopColor="#00449E" />
                  </linearGradient>
                  <linearGradient id="aggBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#C7C7CC" />
                    <stop offset="100%" stopColor="#AEAEB2" />
                  </linearGradient>
                  <linearGradient id="aggBarGradActive" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#8E8E93" />
                    <stop offset="100%" stopColor="#636366" />
                  </linearGradient>
                </defs>

                {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = 185 - frac * 155;
                  const val = Math.round(maxSeriesVal * frac);
                  const shortLabel =
                    val >= 1000 ? `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k` : String(val);
                  return (
                    <g key={frac}>
                      <line
                        x1="48"
                        y1={y}
                        x2="585"
                        y2={y}
                        stroke="currentColor"
                        className="text-black/[0.06] dark:text-white/[0.08]"
                        strokeDasharray={frac > 0 ? '3 3' : undefined}
                        strokeWidth="1"
                      />
                      {(frac === 0 || frac === 0.5 || frac === 1) && (
                        <text
                          x="42"
                          y={y + 3}
                          textAnchor="end"
                          className="fill-[#8E8E93] font-mono text-[9px]"
                        >
                          {shortLabel}
                        </text>
                      )}
                    </g>
                  );
                })}
                {dailySeries.map((pt, i) => {
                  const chartW = 532;
                  const groupW = chartW / dailySeries.length;
                  const barW = Math.min(20, Math.max(8, groupW * 0.3));
                  const gap = 4;
                  const xBase = 54 + i * groupW + (groupW - (barW * 2 + gap)) / 2;
                  const hBill = (pt.billing / maxSeriesVal) * 155;
                  const hAgg = (pt.aggregate / maxSeriesVal) * 155;
                  const active = hoveredIdx === i;
                  return (
                    <g
                      key={pt.date}
                      onMouseEnter={() => setHoveredIdx(i)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={54 + i * groupW}
                        y="20"
                        width={groupW}
                        height="172"
                        fill={active ? 'rgba(0, 122, 255, 0.08)' : 'transparent'}
                        rx="9"
                      />
                      <rect
                        x={xBase}
                        y={185 - hBill}
                        width={barW}
                        height={Math.max(3, hBill)}
                        rx="5"
                        fill={active ? 'url(#billBarGradActive)' : 'url(#billBarGrad)'}
                      />
                      <rect
                        x={xBase + barW + gap}
                        y={185 - hAgg}
                        width={barW}
                        height={Math.max(3, hAgg)}
                        rx="5"
                        fill={active ? 'url(#aggBarGradActive)' : 'url(#aggBarGrad)'}
                      />
                      <text
                        x={xBase + barW + gap / 2}
                        y="207"
                        textAnchor="middle"
                        className={`font-mono text-[9px] ${
                          active
                            ? 'fill-[#007AFF] font-bold dark:fill-[#0A84FF]'
                            : 'fill-[#8E8E93]'
                        }`}
                      >
                        {pt.date.slice(5)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>

        {/* Category Breakdown & Top Drivers */}
        <div className="ios-card p-6">
          <h2 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
            Desempenho por Categoria de Veículo
          </h2>
          {byCategory.length === 0 ? (
            <p className="py-12 text-center text-xs text-[#8E8E93]">
              Nenhuma viagem para agrupar por categoria.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {byCategory.map((item) => {
                const pct =
                  metrics.totalBilling > 0
                    ? Math.round((item.billing / metrics.totalBilling) * 100)
                    : 0;
                return (
                  <div key={item.category} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#1D1D1F] dark:text-white">
                        {item.category}{' '}
                        <span className="font-normal text-[#8E8E93]">
                          · {item.trips} {item.trips === 1 ? 'viagem' : 'viagens'} · {pct}%
                        </span>
                      </span>
                      <span className="font-mono text-[#636366] dark:text-[#AEAEB2]">
                        Fat. {formatBRL(item.billing)} ·{' '}
                        <strong
                          className={
                            item.profit >= 0
                              ? 'text-[#15803D] dark:text-[#30D158]'
                              : 'text-[#D92D20] dark:text-[#FF453A]'
                          }
                        >
                          Lucro {formatBRL(item.profit)}
                        </strong>
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.1]">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#007AFF] to-[#3898FF] transition-all duration-300 dark:from-[#0A84FF] dark:to-[#5AC8FA]"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {topDrivers.length > 0 && (
            <div className="mt-6 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <h3 className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                Principais Motoristas no Período
              </h3>
              <div className="mt-2.5 divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                {topDrivers.map((d, idx) => (
                  <div key={d.name} className="flex items-center justify-between py-2.5 text-xs">
                    <span className="flex items-center gap-2.5 font-semibold text-[#1D1D1F] dark:text-white">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-black/[0.05] font-mono text-[10px] font-bold text-[#636366] dark:bg-white/[0.08] dark:text-[#AEAEB2]">
                        {idx + 1}
                      </span>
                      <span>{d.name}</span>
                    </span>
                    <span className="font-mono text-[#636366] dark:text-[#AEAEB2]">
                      {d.trips} viagens · {d.km.toLocaleString('pt-BR')} km ·{' '}
                      <strong className="text-[#1D1D1F] dark:text-white">
                        {formatBRL(d.earned)}
                      </strong>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
