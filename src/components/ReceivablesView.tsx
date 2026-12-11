import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FileDown,
  FileText,
  MessageCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { addDaysLocalIso, getLocalIsoDate } from '../lib/date';
import { computeReceivablesSummary } from '../lib/financials';
import { formatBRL } from '../lib/pricing';
import {
  cancelClientInvoice,
  createClientInvoice,
  markClientInvoiceReceived,
  reverseAndDeleteClientInvoice,
  suggestNextInvoiceNumber,
  syncPaidDriverTripsToClientReceived,
} from '../lib/dataService';
import { exportReportToPDF } from '../lib/reports';
import { buildClientInvoiceWhatsAppMessage, buildWhatsAppUrl } from '../lib/whatsapp';
import type {
  AppSessionUser,
  AppSettings,
  Client,
  ClientInvoice,
  ReceivablePaymentMethod,
  Trip,
} from '../types';

interface ReceivablesViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  clients: Client[];
  trips: Trip[];
  invoices: ClientInvoice[];
  settings?: AppSettings | null;
  canEdit: boolean;
  isAdmin: boolean;
  onNotify: (msg: string) => void;
}

type ReceivablesTab = 'a_faturar' | 'faturas';
type InvoiceFilter = 'all' | 'aberta' | 'vencida' | 'recebida' | 'cancelada';

export const ReceivablesView: React.FC<ReceivablesViewProps> = ({
  user,
  authorizedUids,
  clients,
  trips,
  invoices,
  settings,
  canEdit,
  isAdmin,
  onNotify,
}) => {
  const todayIso = getLocalIsoDate();
  const defaultClientLabel = settings?.defaultClientName?.trim() || 'DHL';

  const [tab, setTab] = useState<ReceivablesTab>('a_faturar');
  const [clientFilter, setClientFilter] = useState<string>('ALL');
  const [tripSearch, setTripSearch] = useState('');
  const [selectedTripIds, setSelectedTripIds] = useState<Set<string>>(new Set());

  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [customClientName, setCustomClientName] = useState('');
  const [clientNameManuallyEdited, setClientNameManuallyEdited] = useState(false);
  const [issueDate, setIssueDate] = useState(todayIso);
  const [dueDate, setDueDate] = useState(addDaysLocalIso(todayIso, 15));
  const [adjustments, setAdjustments] = useState(0);
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceFilter>('all');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [settlingInvoice, setSettlingInvoice] = useState<ClientInvoice | null>(null);
  const [paidDate, setPaidDate] = useState(todayIso);
  const [paymentMethod, setPaymentMethod] = useState<ReceivablePaymentMethod>('Boleto');
  const [receiptRef, setReceiptRef] = useState('');
  const [settleNotes, setSettleNotes] = useState('');
  const [savingSettle, setSavingSettle] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [confirmDeleteInvId, setConfirmDeleteInvId] = useState<string | null>(null);
  const [deletingInvId, setDeletingInvId] = useState<string | null>(null);
  const [syncingPaidTrips, setSyncingPaidTrips] = useState(false);

  useEscapeKey(Boolean(settlingInvoice), () => {
    if (!savingSettle) setSettlingInvoice(null);
  });

  const unbilledTrips = useMemo(() => {
    return trips.filter(
      (t) =>
        t.paymentStatus !== 'cancelada' &&
        (!t.clientBillingStatus || t.clientBillingStatus === 'a_faturar') &&
        !t.clientInvoiceId
    );
  }, [trips]);

  const paidDriverPendingClientTrips = useMemo(() => {
    return trips.filter(
      (t) =>
        t.paymentStatus === 'pago' &&
        (!t.clientBillingStatus || t.clientBillingStatus !== 'recebido')
    );
  }, [trips]);

  const unbilledClientOptions = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number; total: number }>();
    for (const t of unbilledTrips) {
      const key = t.clientId || (t.clientName ? `name:${t.clientName}` : 'UNLINKED');
      const label = t.clientName || 'Sem cliente vinculado';
      const cur = map.get(key) || { key, label, count: 0, total: 0 };
      cur.count += 1;
      cur.total += t.clientBilling + t.tollsReimbursedByClient;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [unbilledTrips]);

  const visibleUnbilledTrips = useMemo(() => {
    const q = tripSearch.trim().toLowerCase();
    return unbilledTrips.filter((t) => {
      const key = t.clientId || (t.clientName ? `name:${t.clientName}` : 'UNLINKED');
      if (clientFilter !== 'ALL' && key !== clientFilter) return false;
      if (!q) return true;
      return (
        t.tripNumber.toLowerCase().includes(q) ||
        t.driverName.toLowerCase().includes(q) ||
        (t.clientName ?? '').toLowerCase().includes(q) ||
        t.vehiclePlate.toLowerCase().includes(q)
      );
    });
  }, [unbilledTrips, clientFilter, tripSearch]);

  const selectedTrips = useMemo(
    () => unbilledTrips.filter((t) => selectedTripIds.has(t.id)),
    [unbilledTrips, selectedTripIds]
  );

  // Suggest sequential invoice number from settings & existing invoices
  useEffect(() => {
    if (!invoiceNumber) {
      setInvoiceNumber(suggestNextInvoiceNumber(invoices, settings));
    }
  }, [invoices, settings, invoiceNumber]);

  useEffect(() => {
    if (clientNameManuallyEdited) return;
    if (selectedTrips.length === 0) {
      setCustomClientName('');
      return;
    }
    const named = selectedTrips.find((t) => t.clientName)?.clientName;
    setCustomClientName(named || defaultClientLabel);
  }, [selectedTrips, clientNameManuallyEdited, defaultClientLabel]);

  const billingCalc = useMemo(() => {
    const freight = selectedTrips.reduce((s, t) => s + t.clientBilling, 0);
    const reimbTolls = selectedTrips.reduce((s, t) => s + t.tollsReimbursedByClient, 0);
    const total = Math.max(0, freight + reimbTolls + Number(adjustments || 0));
    return { freight, reimbTolls, total };
  }, [selectedTrips, adjustments]);

  const metrics = useMemo(() => {
    const summary = computeReceivablesSummary(trips, invoices, todayIso);
    return {
      toBill: summary.toBillAmount,
      openOnTime: summary.openOnTimeAmount,
      overdue: summary.overdueAmount,
      received: summary.receivedAmount,
    };
  }, [trips, invoices, todayIso]);

  const filteredInvoices = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    return invoices.filter((inv) => {
      const isOverdue = inv.status === 'aberta' && inv.dueDate < todayIso;
      if (invoiceFilter === 'aberta' && (inv.status !== 'aberta' || isOverdue)) return false;
      if (invoiceFilter === 'vencida' && !isOverdue) return false;
      if (invoiceFilter === 'recebida' && inv.status !== 'recebida') return false;
      if (invoiceFilter === 'cancelada' && inv.status !== 'cancelada') return false;
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.clientName.toLowerCase().includes(q) ||
        (inv.receiptRef ?? '').toLowerCase().includes(q)
      );
    });
  }, [invoices, invoiceFilter, invoiceSearch, todayIso]);

  const toggleTrip = (id: string) => {
    setSelectedTripIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleIssueInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || selectedTrips.length === 0) return;

    const firstClientId = selectedTrips.find((t) => t.clientId)?.clientId;
    const matchedClient = firstClientId ? clients.find((c) => c.id === firstClientId) ?? null : null;
    const finalClientName =
      customClientName.trim() || matchedClient?.name || selectedTrips[0]?.clientName || '';

    if (!finalClientName) {
      setErrorMsg('Informe o nome do cliente para emissão da fatura.');
      return;
    }

    setCreatingInvoice(true);
    setErrorMsg(null);
    try {
      await createClientInvoice({
        user,
        authorizedUids,
        invoiceNumber,
        client: matchedClient,
        clientName: finalClientName,
        selectedTrips,
        adjustmentsAmount: Number(adjustments || 0),
        issueDate,
        dueDate,
        notes: invoiceNotes,
      });
      onNotify(
        `Fatura ${invoiceNumber} emitida para ${finalClientName} (${formatBRL(billingCalc.total)}).`
      );
      setSelectedTripIds(new Set());
      setAdjustments(0);
      setInvoiceNotes('');
      setCustomClientName('');
      setClientNameManuallyEdited(false);
      setInvoiceNumber('');
      setTab('faturas');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao emitir fatura.');
    } finally {
      setCreatingInvoice(false);
    }
  };

  const handleConfirmReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settlingInvoice || !canEdit) return;
    setSavingSettle(true);
    setErrorMsg(null);
    try {
      await markClientInvoiceReceived({
        user,
        authorizedUids,
        invoice: settlingInvoice,
        paidDate,
        paymentMethod,
        receiptRef,
        notes: settleNotes,
      });
      onNotify(`Fatura ${settlingInvoice.invoiceNumber} baixada como Recebida.`);
      setSettlingInvoice(null);
      setReceiptRef('');
      setSettleNotes('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao baixar fatura.');
    } finally {
      setSavingSettle(false);
    }
  };

  const handleCancelInvoice = async (inv: ClientInvoice) => {
    if (!isAdmin) return;
    setCancelingId(inv.id);
    try {
      await cancelClientInvoice({ user, authorizedUids, invoice: inv });
      onNotify(`Fatura ${inv.invoiceNumber} cancelada. Viagens retornaram para A Faturar.`);
      setConfirmCancelId(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao cancelar fatura.');
    } finally {
      setCancelingId(null);
    }
  };

  const handleReverseAndDeleteInvoice = async (inv: ClientInvoice) => {
    if (!isAdmin) return;
    setDeletingInvId(inv.id);
    try {
      await reverseAndDeleteClientInvoice({ user, authorizedUids, invoice: inv });
      onNotify(`Fatura ${inv.invoiceNumber} estornada e excluída. Viagens retornaram para A Faturar.`);
      setConfirmDeleteInvId(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao estornar e excluir fatura.');
    } finally {
      setDeletingInvId(null);
    }
  };

  const handleSyncPaidTripsToReceived = async () => {
    if (!canEdit || paidDriverPendingClientTrips.length === 0) return;
    setSyncingPaidTrips(true);
    setErrorMsg(null);
    try {
      const result = await syncPaidDriverTripsToClientReceived({
        user,
        authorizedUids,
        defaultClientName: defaultClientLabel,
        paymentMethod: 'TED',
        receivedDate: todayIso,
      });
      onNotify(
        `${result.syncedTripsCount} rota(s) já pagas ao motorista foram baixadas automaticamente como recebidas (${defaultClientLabel}).`
      );
      setTab('faturas');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao baixar rotas pagas ao motorista.'
      );
    } finally {
      setSyncingPaidTrips(false);
    }
  };

  const handleExportInvoicePDF = (inv: ClientInvoice) => {
    const linkedTrips = trips.filter((t) => inv.tripIds.includes(t.id));
    exportReportToPDF({
      title: `Fatura / Cobrança ${inv.invoiceNumber} — ${inv.clientName}`,
      subtitle: `Emissão: ${inv.issueDate} · Vencimento: ${inv.dueDate} · Status: ${
        inv.status === 'recebida'
          ? `Recebida em ${inv.paidDate || '-'}`
          : inv.status === 'cancelada'
          ? 'Cancelada'
          : inv.dueDate < todayIso
          ? 'Vencida'
          : 'Em Aberto'
      }`,
      filename: `fatura_${inv.invoiceNumber.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
      headers: [
        'Viagem',
        'Data',
        'Motorista / Veículo',
        'KM',
        'Frete Tabela',
        'Pedágio Reemb.',
        'Subtotal',
      ],
      rows: linkedTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        `${t.driverName} · ${t.vehicleCategory} (${t.vehiclePlate})`,
        `${t.km} km`,
        formatBRL(t.clientBilling),
        formatBRL(t.tollsReimbursedByClient),
        formatBRL(t.clientBilling + t.tollsReimbursedByClient),
      ]),
      totalsRow: [
        'TOTAL FATURA',
        `${inv.tripIds.length} viagens`,
        `Ajustes: ${formatBRL(inv.adjustmentsAmount)}`,
        '-',
        formatBRL(inv.freightAmount),
        formatBRL(inv.reimbursableTollsAmount),
        formatBRL(inv.totalBilled),
      ],
    });
  };

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="ios-card ios-card-hover p-5">
          <p className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
            Viagens a Faturar ({unbilledTrips.length})
          </p>
          <p className="mt-2 font-mono text-xl font-bold text-[#007AFF] dark:text-[#0A84FF]">
            {formatBRL(metrics.toBill)}
          </p>
        </div>
        <div className="ios-card ios-card-hover p-5">
          <p className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
            Faturas em Aberto
          </p>
          <p className="mt-2 font-mono text-xl font-bold text-[#B45309] dark:text-[#FF9F0A]">
            {formatBRL(metrics.openOnTime)}
          </p>
        </div>
        <div className="ios-card ios-card-hover p-5">
          <p className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
            Faturas Vencidas
          </p>
          <p
            className={`mt-2 font-mono text-xl font-bold ${
              metrics.overdue > 0
                ? 'text-[#D92D20] dark:text-[#FF453A]'
                : 'text-[#1D1D1F] dark:text-white'
            }`}
          >
            {formatBRL(metrics.overdue)}
          </p>
        </div>
        <div className="ios-card ios-card-hover p-5">
          <p className="text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
            Total Recebido
          </p>
          <p className="mt-2 font-mono text-xl font-bold text-[#15803D] dark:text-[#30D158]">
            {formatBRL(metrics.received)}
          </p>
        </div>
      </section>

      {/* Retroactive Sync Banner for Paid Driver Trips */}
      {canEdit && paidDriverPendingClientTrips.length > 0 && (
        <div className="ios-card flex flex-wrap items-center justify-between gap-3 border border-[#15803D]/25 bg-[#15803D]/[0.06] px-5 py-3.5 dark:border-[#30D158]/30 dark:bg-[#30D158]/[0.1]">
          <div className="text-xs">
            <p className="font-semibold text-[#1D1D1F] dark:text-white">
              {paidDriverPendingClientTrips.length} rota(s) já paga(s) ao motorista ainda aguardando baixa de {defaultClientLabel}
            </p>
            <p className="text-[#636366] dark:text-[#AEAEB2]">
              Total de {formatBRL(
                paidDriverPendingClientTrips.reduce(
                  (s, t) => s + t.clientBilling + t.tollsReimbursedByClient,
                  0
                )
              )}. Se você já recebeu do cliente para liberar os motoristas, dê baixa em 1 clique.
              {paidDriverPendingClientTrips.some((t) => !t.clientName && !t.clientId)
                ? ` Viagens sem cliente vinculado serão baixadas como ${defaultClientLabel}.`
                : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={syncingPaidTrips}
            onClick={handleSyncPaidTripsToReceived}
            className="inline-flex items-center gap-1.5 rounded-[12px] bg-[#15803D] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#166534] disabled:opacity-50 dark:bg-[#248A3D]"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {syncingPaidTrips
              ? 'Baixando...'
              : `Dar Baixa Automática (${paidDriverPendingClientTrips.length})`}
          </button>
        </div>
      )}

      {/* Segmented Switch */}
      <div className="ios-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="ios-segmented">
          <button
            type="button"
            onClick={() => setTab('a_faturar')}
            className={`ios-segmented-item ${
              tab === 'a_faturar' ? 'ios-segmented-active' : 'ios-segmented-idle'
            }`}
          >
            Viagens a Faturar ({unbilledTrips.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('faturas')}
            className={`ios-segmented-item ${
              tab === 'faturas' ? 'ios-segmented-active' : 'ios-segmented-idle'
            }`}
          >
            Faturas Emitidas ({invoices.filter((inv) => inv.status !== 'cancelada').length})
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-[14px] border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TAB 1: VIAGENS A FATURAR */}
      {tab === 'a_faturar' && (
        <div className="space-y-6">
          <section className="ios-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
                  <input
                    type="text"
                    value={tripSearch}
                    onChange={(e) => setTripSearch(e.target.value)}
                    placeholder="Buscar viagem, cliente ou placa..."
                    className="ios-input py-1.5 pl-8 pr-3 text-xs"
                  />
                </div>
                <select
                  value={clientFilter}
                  onChange={(e) => {
                    setClientFilter(e.target.value);
                    setSelectedTripIds(new Set());
                    setCustomClientName('');
                    setClientNameManuallyEdited(false);
                  }}
                  className="ios-input py-1.5 text-xs"
                >
                  <option value="ALL">Todos os clientes ({unbilledTrips.length})</option>
                  {unbilledClientOptions.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label} ({c.count} · {formatBRL(c.total)})
                    </option>
                  ))}
                </select>
              </div>

              {visibleUnbilledTrips.length > 0 && (
                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTripIds(new Set(visibleUnbilledTrips.map((t) => t.id)))
                    }
                    className="font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                  >
                    Selecionar todas visíveis ({visibleUnbilledTrips.length})
                  </button>
                  {selectedTripIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTripIds(new Set());
                        setCustomClientName('');
                        setClientNameManuallyEdited(false);
                      }}
                      className="text-[#636366] hover:underline dark:text-[#AEAEB2]"
                    >
                      Limpar
                    </button>
                  )}
                </div>
              )}
            </div>

            {visibleUnbilledTrips.length === 0 ? (
              <p className="px-6 py-10 text-center text-xs text-[#8E8E93]">
                Nenhuma viagem pendente de faturamento com os filtros atuais.
              </p>
            ) : (
              <>
                {/* Mobile Unbilled Trips Cards */}
                <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
                  {visibleUnbilledTrips.map((t) => {
                    const rowTotal = t.clientBilling + t.tollsReimbursedByClient;
                    return (
                      <div
                        key={t.id}
                        onClick={() => toggleTrip(t.id)}
                        className="flex items-start justify-between gap-3 p-4 text-xs"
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
                            </p>
                            <p className="font-medium text-[#1D1D1F] dark:text-white">
                              {t.clientName || 'Sem cliente vinculado'}
                            </p>
                            <p className="text-[#636366] dark:text-[#AEAEB2]">
                              {t.driverName} · {t.vehicleCategory} · {t.km} km
                            </p>
                          </div>
                        </div>
                        <span className="font-mono font-bold text-[#007AFF] dark:text-[#0A84FF]">
                          {formatBRL(rowTotal)}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Unbilled Trips Table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] bg-black/[0.02] text-[11px] font-semibold tracking-wide text-[#636366] uppercase dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#AEAEB2]">
                        <th className="px-4 py-3">Sel.</th>
                        <th className="px-3 py-3">Viagem</th>
                        <th className="px-3 py-3">Data</th>
                        <th className="px-3 py-3">Cliente</th>
                        <th className="px-3 py-3">Motorista</th>
                        <th className="px-3 py-3 text-right">KM</th>
                        <th className="px-3 py-3 text-right">Frete</th>
                        <th className="px-3 py-3 text-right">Pedágio Reemb.</th>
                        <th className="px-5 py-3 text-right">Total Cobrar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                      {visibleUnbilledTrips.map((t) => {
                        const rowTotal = t.clientBilling + t.tollsReimbursedByClient;
                        return (
                          <tr
                            key={t.id}
                            onClick={() => toggleTrip(t.id)}
                            className="cursor-pointer transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                          >
                            <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={selectedTripIds.has(t.id)}
                                onChange={() => toggleTrip(t.id)}
                                className="h-4 w-4 accent-[#007AFF]"
                              />
                            </td>
                            <td className="px-3 py-2.5 font-mono font-semibold">{t.tripNumber}</td>
                            <td className="px-3 py-2.5 font-mono text-[#636366] dark:text-[#AEAEB2]">
                              {t.tripDate}
                            </td>
                            <td className="px-3 py-2.5 font-medium">
                              {t.clientName || 'Sem cliente vinculado'}
                            </td>
                            <td className="px-3 py-2.5 text-[#636366] dark:text-[#AEAEB2]">
                              {t.driverName} · {t.vehicleCategory}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">{t.km} km</td>
                            <td className="px-3 py-2.5 text-right font-mono">
                              {formatBRL(t.clientBilling)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">
                              {formatBRL(t.tollsReimbursedByClient)}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono font-bold text-[#007AFF] dark:text-[#0A84FF]">
                              {formatBRL(rowTotal)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Emitir Fatura */}
          {canEdit && (
            <form onSubmit={handleIssueInvoice} className="ios-card p-6">
              <div className="border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
                <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  Emitir Fatura / Cobrança ao Cliente
                </h3>
                <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Agrupe as viagens selecionadas em uma fatura para acompanhar vencimento e recebimento.
                </p>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Nº Fatura / NF *
                  </label>
                  <input
                    type="text"
                    required
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="FAT-001 / NF-123"
                    className="ios-input mt-1 w-full py-2 font-mono text-xs"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Cliente de Cobrança *
                  </label>
                  <input
                    type="text"
                    required
                    value={customClientName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomClientName(val);
                      setClientNameManuallyEdited(val.trim().length > 0);
                    }}
                    placeholder="Razão social / Nome do cliente"
                    className="ios-input mt-1 w-full py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data de Emissão *
                  </label>
                  <input
                    type="date"
                    required
                    value={issueDate}
                    onChange={(e) => setIssueDate(e.target.value)}
                    className="ios-input mt-1 w-full py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Vencimento *
                  </label>
                  <input
                    type="date"
                    required
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="ios-input mt-1 w-full py-2 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Ajustes / Descontos (R$)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={adjustments}
                    onChange={(e) => setAdjustments(Number(e.target.value))}
                    className="ios-input mt-1 w-full py-2 font-mono text-xs"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Observações da Cobrança
                  </label>
                  <input
                    type="text"
                    value={invoiceNotes}
                    onChange={(e) => setInvoiceNotes(e.target.value)}
                    placeholder="Ex: Fechamento quinzenal, dados bancários ou referência CT-e"
                    className="ios-input mt-1 w-full py-2 text-xs"
                  />
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
                  <span>{selectedTrips.length} viagem(ns)</span>
                  <span>Frete: {formatBRL(billingCalc.freight)}</span>
                  <span>Pedágio Reemb.: {formatBRL(billingCalc.reimbTolls)}</span>
                  <span className="text-sm font-bold text-[#007AFF] dark:text-[#0A84FF]">
                    Total da Fatura: {formatBRL(billingCalc.total)}
                  </span>
                </div>

                <button
                  type="submit"
                  disabled={creatingInvoice || selectedTrips.length === 0}
                  className="ios-btn-primary px-5 py-2.5 text-sm"
                >
                  <FileText className="h-4 w-4" />
                  {creatingInvoice ? 'Emitindo...' : 'Emitir Fatura'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 2: FATURAS EMITIDAS */}
      {tab === 'faturas' && (
        <section className="ios-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
            <div className="ios-segmented">
              {(
                [
                  ['all', 'Todas'],
                  ['aberta', 'Em Aberto'],
                  ['vencida', 'Vencidas'],
                  ['recebida', 'Recebidas'],
                  ['cancelada', 'Canceladas'],
                ] as Array<[InvoiceFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setInvoiceFilter(key)}
                  className={`ios-segmented-item ${
                    invoiceFilter === key ? 'ios-segmented-active' : 'ios-segmented-idle'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
              <input
                type="text"
                value={invoiceSearch}
                onChange={(e) => setInvoiceSearch(e.target.value)}
                placeholder="Buscar NF, cliente..."
                className="ios-input py-1.5 pl-8 pr-3 text-xs"
              />
            </div>
          </div>

          {filteredInvoices.length === 0 ? (
            <p className="px-6 py-12 text-center text-xs text-[#8E8E93]">
              Nenhuma fatura encontrada neste filtro.
            </p>
          ) : (
            <>
              {/* Mobile Invoices Cards */}
              <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
                {filteredInvoices.map((inv) => {
                  const isOverdue = inv.status === 'aberta' && inv.dueDate < todayIso;
                  return (
                    <div key={inv.id} className="space-y-2.5 p-4 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                            {inv.invoiceNumber}
                          </p>
                          <p className="font-semibold text-[#1D1D1F] dark:text-white">
                            {inv.clientName}
                          </p>
                          <p className="font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                            Emissão {inv.issueDate} · Venc. {inv.dueDate} · {inv.tripIds.length} viagem(ns)
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                            {formatBRL(inv.totalBilled)}
                          </p>
                          {inv.status === 'recebida' ? (
                            <span className="font-semibold text-[#15803D] dark:text-[#30D158]">
                              Recebida
                            </span>
                          ) : inv.status === 'cancelada' ? (
                            <span className="font-semibold text-[#8E8E93]">Cancelada</span>
                          ) : isOverdue ? (
                            <span className="font-semibold text-[#D92D20] dark:text-[#FF453A]">
                              Vencida
                            </span>
                          ) : (
                            <span className="font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                              Em Aberto
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleExportInvoicePDF(inv)}
                          className="ios-btn-secondary px-2.5 py-1 text-xs"
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          PDF
                        </button>
                        {canEdit && inv.status === 'aberta' && (
                          <button
                            type="button"
                            onClick={() => {
                              setSettlingInvoice(inv);
                              setPaidDate(todayIso);
                              setPaymentMethod('Boleto');
                              setReceiptRef('');
                              setSettleNotes('');
                            }}
                            className="ios-btn-primary px-2.5 py-1 text-xs"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Dar Baixa
                          </button>
                        )}
                        {isAdmin &&
                          (confirmDeleteInvId === inv.id ? (
                            <>
                              <button
                                type="button"
                                disabled={deletingInvId === inv.id}
                                onClick={() => handleReverseAndDeleteInvoice(inv)}
                                className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-xs font-semibold text-white dark:bg-[#FF453A]"
                              >
                                {deletingInvId === inv.id ? '...' : 'Estornar e Excluir'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteInvId(null)}
                                className="ios-btn-secondary px-2.5 py-1 text-xs"
                              >
                                Não
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmCancelId(null);
                                setConfirmDeleteInvId(inv.id);
                              }}
                              className="ios-btn-secondary px-2.5 py-1 text-xs text-[#D92D20] dark:text-[#FF453A]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Excluir
                            </button>
                          ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Invoices Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                      <th className="px-5 py-3">Fatura / NF</th>
                      <th className="px-3 py-3">Cliente</th>
                      <th className="px-3 py-3">Emissão</th>
                      <th className="px-3 py-3">Vencimento</th>
                      <th className="px-3 py-3 text-right">Viagens</th>
                      <th className="px-3 py-3 text-right">Total</th>
                      <th className="px-3 py-3">Situação</th>
                      <th className="px-5 py-3 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                    {filteredInvoices.map((inv) => {
                      const isOverdue = inv.status === 'aberta' && inv.dueDate < todayIso;
                      return (
                        <tr
                          key={inv.id}
                          className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                        >
                          <td className="px-5 py-3 font-mono font-semibold text-[#1D1D1F] dark:text-white">
                            {inv.invoiceNumber}
                          </td>
                          <td className="px-3 py-3 font-medium">{inv.clientName}</td>
                          <td className="px-3 py-3 font-mono text-[#636366] dark:text-[#AEAEB2]">
                            {inv.issueDate}
                          </td>
                          <td
                            className={`px-3 py-3 font-mono ${
                              isOverdue
                                ? 'font-bold text-[#D92D20] dark:text-[#FF453A]'
                                : 'text-[#636366] dark:text-[#AEAEB2]'
                            }`}
                          >
                            {inv.dueDate}
                          </td>
                          <td className="px-3 py-3 text-right font-mono">{inv.tripIds.length}</td>
                          <td className="px-3 py-3 text-right font-mono font-bold text-[#1D1D1F] dark:text-white">
                            {formatBRL(inv.totalBilled)}
                          </td>
                          <td className="px-3 py-3 font-semibold">
                            {inv.status === 'recebida' ? (
                              <span className="text-[#15803D] dark:text-[#30D158]">
                                Recebida ({inv.paidDate || inv.paymentMethod})
                              </span>
                            ) : inv.status === 'cancelada' ? (
                              <span className="text-[#8E8E93]">Cancelada</span>
                            ) : isOverdue ? (
                              <span className="text-[#D92D20] dark:text-[#FF453A]">Vencida</span>
                            ) : (
                              <span className="text-[#B45309] dark:text-[#FF9F0A]">Em Aberto</span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {(() => {
                                const linkedTrips = trips.filter((t) => inv.tripIds.includes(t.id));
                                const matchedClient = inv.clientId
                                  ? clients.find((c) => c.id === inv.clientId)
                                  : clients.find((c) => c.name.toLowerCase() === inv.clientName.toLowerCase());
                                const waMsg = buildClientInvoiceWhatsAppMessage({
                                  invoice: inv,
                                  linkedTrips,
                                  todayIso,
                                });
                                const waHref = buildWhatsAppUrl(waMsg, matchedClient?.phone);
                                return (
                                  <a
                                    href={waHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => {
                                      void navigator.clipboard
                                        ?.writeText(waMsg)
                                        .then(() =>
                                          onNotify(`Cobrança ${inv.invoiceNumber} copiada e aberta no WhatsApp.`)
                                        )
                                        .catch(() =>
                                          onNotify(`Cobrança ${inv.invoiceNumber} aberta no WhatsApp.`)
                                        );
                                    }}
                                    className="rounded-lg p-1.5 text-[#15803D] hover:bg-[#15803D]/10 dark:text-[#30D158] dark:hover:bg-[#30D158]/15"
                                    title="Enviar cobrança por WhatsApp"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" />
                                  </a>
                                );
                              })()}
                              <button
                                type="button"
                                onClick={() => handleExportInvoicePDF(inv)}
                                className="rounded-lg p-1.5 text-[#636366] hover:bg-black/[0.06] hover:text-[#1D1D1F] dark:text-[#AEAEB2] dark:hover:bg-white/[0.1] dark:hover:text-white"
                                title="Baixar Fatura / Demonstrativo em PDF"
                              >
                                <FileDown className="h-3.5 w-3.5" />
                              </button>

                              {canEdit && inv.status === 'aberta' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSettlingInvoice(inv);
                                    setPaidDate(todayIso);
                                    setPaymentMethod('Boleto');
                                    setReceiptRef('');
                                    setSettleNotes('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#15803D]/12 px-2.5 py-1 text-[11px] font-semibold text-[#15803D] hover:bg-[#15803D]/20 dark:bg-[#30D158]/20 dark:text-[#30D158]"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Dar Baixa
                                </button>
                              )}

                              {isAdmin &&
                                inv.status !== 'cancelada' &&
                                (confirmCancelId === inv.id ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={cancelingId === inv.id}
                                      onClick={() => handleCancelInvoice(inv)}
                                      className="rounded-lg bg-[#D92D20] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                                    >
                                      {cancelingId === inv.id ? '...' : 'Estornar'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmCancelId(null)}
                                      className="ios-btn-secondary px-2 py-1 text-[11px]"
                                    >
                                      Não
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteInvId(null);
                                      setConfirmCancelId(inv.id);
                                    }}
                                    className="rounded-lg p-1.5 text-[#636366] hover:bg-red-50 hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:bg-red-950/40 dark:hover:text-[#FF453A]"
                                    title="Cancelar / Estornar Fatura"
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                  </button>
                                ))}

                              {isAdmin &&
                                (confirmDeleteInvId === inv.id ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={deletingInvId === inv.id}
                                      onClick={() => handleReverseAndDeleteInvoice(inv)}
                                      className="rounded-lg bg-[#D92D20] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                                    >
                                      {deletingInvId === inv.id ? '...' : 'Estornar e Excluir'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteInvId(null)}
                                      className="ios-btn-secondary px-2 py-1 text-[11px]"
                                    >
                                      Não
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmCancelId(null);
                                      setConfirmDeleteInvId(inv.id);
                                    }}
                                    className="rounded-lg p-1.5 text-[#636366] hover:bg-red-50 hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:bg-red-950/40 dark:hover:text-[#FF453A]"
                                    title="Estornar e Excluir Fatura Permanentemente"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* Receive Payment iOS Sheet */}
      {settlingInvoice && (
        <div className="ios-modal-backdrop" onClick={() => setSettlingInvoice(null)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={`Registrar Recebimento da fatura ${settlingInvoice.invoiceNumber}`}
            onSubmit={handleConfirmReceive}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-md"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <div>
                <p className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                  {settlingInvoice.invoiceNumber} · {formatBRL(settlingInvoice.totalBilled)}
                </p>
                <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  Registrar Recebimento
                </h3>
              </div>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setSettlingInvoice(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data do Recebimento *
                  </label>
                  <input
                    type="date"
                    required
                    value={paidDate}
                    onChange={(e) => setPaidDate(e.target.value)}
                    className="ios-input mt-1 w-full py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Forma de Recebimento
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as ReceivablePaymentMethod)}
                    className="ios-input mt-1 w-full py-2"
                  >
                    <option value="Boleto">Boleto</option>
                    <option value="PIX">PIX</option>
                    <option value="TED">TED</option>
                    <option value="Carteira">Carteira</option>
                    <option value="Outro">Outro</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Comprovante / Autenticação Bancária
                </label>
                <input
                  type="text"
                  value={receiptRef}
                  onChange={(e) => setReceiptRef(e.target.value)}
                  placeholder="ID PIX, nº boleto ou extrato"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Observações
                </label>
                <input
                  type="text"
                  value={settleNotes}
                  onChange={(e) => setSettleNotes(e.target.value)}
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSettlingInvoice(null)}
                className="ios-btn-secondary px-4 py-2.5"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingSettle}
                className="inline-flex items-center gap-1.5 rounded-[12px] bg-[#15803D] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#166534] disabled:opacity-50 dark:bg-[#248A3D]"
              >
                <CheckCircle2 className="h-4 w-4" />
                {savingSettle ? 'Confirmando...' : 'Confirmar Recebimento'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
