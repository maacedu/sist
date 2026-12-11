import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Eye,
  FileDown,
  Layers,
  MessageCircle,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { addDaysLocalIso, getLocalIsoDate } from '../lib/date';
import { auditTripsAnomalies } from '../lib/financials';
import { formatBRL } from '../lib/pricing';
import { useEscapeKey } from '../hooks/useEscapeKey';
import {
  fetchDriverPIIQuiet,
  getCachedDriverPiiMap,
  revealDriverPII,
  reverseDriverPayment,
  settleDriverPayments,
} from '../lib/dataService';
import { exportReportToPDF } from '../lib/reports';
import {
  buildDriverPaymentReceiptMessage,
  buildDriverPendingClosingMessage,
  buildWhatsAppUrl,
} from '../lib/whatsapp';
import type {
  AppSessionUser,
  AppSettings,
  Driver,
  DriverPrivatePII,
  Payment,
  ReceivablePaymentMethod,
  SettlementMethod,
  Trip,
} from '../types';

interface PaymentsViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  drivers: Driver[];
  trips: Trip[];
  payments: Payment[];
  settings?: AppSettings | null;
  canEdit: boolean;
  isAdmin: boolean;
  onNotify: (msg: string) => void;
}

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  user,
  authorizedUids,
  drivers,
  trips,
  payments,
  settings,
  canEdit,
  isAdmin,
  onNotify,
}) => {
  const [selectedDriverId, setSelectedDriverId] = useState<string>('');
  const [driverSearch, setDriverSearch] = useState('');
  const [onlyPendingDrivers, setOnlyPendingDrivers] = useState(false);
  const [selectedTripIds, setSelectedTripIds] = useState<Set<string>>(new Set());
  const [adjustments, setAdjustments] = useState(0);
  const [paymentDate, setPaymentDate] = useState(getLocalIsoDate());
  const [paymentMethod, setPaymentMethod] = useState<SettlementMethod>('PIX');
  const [receiptRef, setReceiptRef] = useState('');
  const [notes, setNotes] = useState('');
  const [settling, setSettling] = useState(false);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [confirmReverseId, setConfirmReverseId] = useState<string | null>(null);
  const [driverPiiMap, setDriverPiiMap] = useState<Record<string, DriverPrivatePII>>(() =>
    getCachedDriverPiiMap()
  );
  const [loadingPix, setLoadingPix] = useState(false);
  const [statementStatus, setStatementStatus] = useState<'all' | 'pendente' | 'pago'>('all');
  const [statementFrom, setStatementFrom] = useState('');
  const [statementTo, setStatementTo] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const defaultAutoReceive = settings?.autoReceiveClientOnDriverPay ?? true;
  const defaultClientLabel = settings?.defaultClientName?.trim() || 'DHL';
  const [autoReceiveClient, setAutoReceiveClient] = useState<boolean>(defaultAutoReceive);
  const [clientReceiveMethod, setClientReceiveMethod] = useState<ReceivablePaymentMethod>('TED');

  // Batch weekly settlement state
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchDateFrom, setBatchDateFrom] = useState(() => addDaysLocalIso(getLocalIsoDate(), -6));
  const [batchDateTo, setBatchDateTo] = useState(() => getLocalIsoDate());
  const [batchSelectedDrivers, setBatchSelectedDrivers] = useState<Set<string>>(new Set());
  const [batchPayDate, setBatchPayDate] = useState(() => getLocalIsoDate());
  const [batchMethod, setBatchMethod] = useState<SettlementMethod>('PIX');
  const [batchAutoReceive, setBatchAutoReceive] = useState<boolean>(defaultAutoReceive);
  const [batchClientMethod, setBatchClientMethod] = useState<ReceivablePaymentMethod>('TED');
  const [batchNotes, setBatchNotes] = useState('');
  const [batchSettling, setBatchSettling] = useState(false);

  useEscapeKey(batchOpen, () => {
    if (!batchSettling) setBatchOpen(false);
  });

  useEffect(() => {
    setAutoReceiveClient(defaultAutoReceive);
    setBatchAutoReceive(defaultAutoReceive);
  }, [defaultAutoReceive]);

  useEffect(() => {
    const cached = getCachedDriverPiiMap();
    if (Object.keys(cached).length > 0) {
      setDriverPiiMap((prev) => ({ ...cached, ...prev }));
    }
  }, [drivers, payments]);

  const driverSummaries = useMemo(() => {
    const q = driverSearch.trim().toLowerCase();
    return drivers
      .map((d) => {
        const pendingTrips = trips.filter(
          (t) => t.driverId === d.id && t.paymentStatus === 'pendente' && !t.paymentId
        );
        const pendingTotal = pendingTrips.reduce(
          (s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver,
          0
        );
        const paidTotal = payments
          .filter((p) => p.driverId === d.id && p.status === 'confirmado')
          .reduce((s, p) => s + p.totalPaid, 0);
        return {
          driver: d,
          pendingCount: pendingTrips.length,
          pendingTotal,
          paidTotal,
        };
      })
      .filter((item) => {
        if (onlyPendingDrivers && item.pendingCount === 0) return false;
        if (!q) return true;
        return item.driver.name.toLowerCase().includes(q);
      })
      .sort((a, b) => b.pendingTotal - a.pendingTotal || a.driver.name.localeCompare(b.driver.name));
  }, [drivers, trips, payments, driverSearch, onlyPendingDrivers]);

  const computeBatchDriverRows = (fromIso: string, toIso: string) => {
    return drivers
      .map((d) => {
        const matchedTrips = trips.filter((t) => {
          if (t.driverId !== d.id || t.paymentStatus !== 'pendente' || t.paymentId) return false;
          if (fromIso && t.tripDate < fromIso) return false;
          if (toIso && t.tripDate > toIso) return false;
          return true;
        });
        const tripsAmount = matchedTrips.reduce((s, t) => s + t.aggregatePayment, 0);
        const tollReimb = matchedTrips.reduce((s, t) => s + t.tollsAdvancedByDriver, 0);
        const total = tripsAmount + tollReimb;
        return {
          driver: d,
          trips: matchedTrips,
          tripsAmount,
          tollReimb,
          total,
        };
      })
      .filter((r) => r.trips.length > 0)
      .sort((a, b) => b.total - a.total || a.driver.name.localeCompare(b.driver.name));
  };

  const batchDriverRows = useMemo(
    () => computeBatchDriverRows(batchDateFrom, batchDateTo),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drivers, trips, batchDateFrom, batchDateTo]
  );

  const selectedBatchRows = useMemo(
    () => batchDriverRows.filter((r) => batchSelectedDrivers.has(r.driver.id)),
    [batchDriverRows, batchSelectedDrivers]
  );

  const batchGrandTotal = useMemo(
    () => selectedBatchRows.reduce((s, r) => s + r.total, 0),
    [selectedBatchRows]
  );

  const batchTotalTripsCount = useMemo(
    () => selectedBatchRows.reduce((s, r) => s + r.trips.length, 0),
    [selectedBatchRows]
  );

  const batchAuditWarnings = useMemo(
    () => auditTripsAnomalies(selectedBatchRows.flatMap((r) => r.trips)),
    [selectedBatchRows]
  );

  const openBatchClosureModal = () => {
    const defFrom = addDaysLocalIso(getLocalIsoDate(), -6);
    const defTo = getLocalIsoDate();
    const rows = computeBatchDriverRows(defFrom, defTo);
    if (rows.length === 0) {
      setBatchDateFrom('');
      setBatchDateTo('');
      const allRows = computeBatchDriverRows('', '');
      setBatchSelectedDrivers(new Set(allRows.map((r) => r.driver.id)));
    } else {
      setBatchDateFrom(defFrom);
      setBatchDateTo(defTo);
      setBatchSelectedDrivers(new Set(rows.map((r) => r.driver.id)));
    }
    setBatchPayDate(getLocalIsoDate());
    setBatchAutoReceive(defaultAutoReceive);
    setBatchNotes('');
    setBatchOpen(true);
  };

  const applyBatchDatePreset = (fromIso: string, toIso: string) => {
    setBatchDateFrom(fromIso);
    setBatchDateTo(toIso);
    const rows = computeBatchDriverRows(fromIso, toIso);
    setBatchSelectedDrivers(new Set(rows.map((r) => r.driver.id)));
  };

  const handleBatchExportPdf = () => {
    if (selectedBatchRows.length === 0) return;
    exportReportToPDF({
      title: 'Fechamento em Lote de Agregados',
      subtitle: `Período: ${batchDateFrom || 'início'} a ${batchDateTo || 'hoje'} · ${selectedBatchRows.length} motorista(s) · ${batchTotalTripsCount} viagens`,
      filename: `fechamento_lote_${batchPayDate}`,
      headers: ['Motorista', 'Veículo Padrão', 'Viagens', 'Frete Agregado', 'Pedágio Adiant.', 'Total a Pagar'],
      rows: selectedBatchRows.map((r) => [
        r.driver.name,
        `${r.driver.defaultVehicleCategory} (${r.driver.defaultPlate})`,
        String(r.trips.length),
        formatBRL(r.tripsAmount),
        formatBRL(r.tollReimb),
        formatBRL(r.total),
      ]),
      totalsRow: [
        'TOTAL GERAL',
        `${selectedBatchRows.length} motoristas`,
        String(batchTotalTripsCount),
        formatBRL(selectedBatchRows.reduce((s, r) => s + r.tripsAmount, 0)),
        formatBRL(selectedBatchRows.reduce((s, r) => s + r.tollReimb, 0)),
        formatBRL(batchGrandTotal),
      ],
    });
  };

  const handleBatchSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || selectedBatchRows.length === 0) return;
    setBatchSettling(true);
    setErrorMsg(null);
    let settledDrivers = 0;
    let totalAmount = 0;
    try {
      for (const row of selectedBatchRows) {
        await settleDriverPayments({
          user,
          authorizedUids,
          driver: row.driver,
          selectedTrips: row.trips,
          adjustmentsAmount: 0,
          paymentDate: batchPayDate,
          paymentMethod: batchMethod,
          receiptRef: '',
          notes: batchNotes.trim() || 'Fechamento semanal em lote',
          autoReceiveClient: batchAutoReceive,
          clientReceiveMethod: batchClientMethod,
          defaultClientName: defaultClientLabel,
        });
        settledDrivers += 1;
        totalAmount += row.total;
      }
      setBatchOpen(false);
      onNotify(
        batchAutoReceive
          ? `Lote liquidado: ${settledDrivers} motorista(s) (${formatBRL(totalAmount)}) pagos e baixados do cliente ${defaultClientLabel}.`
          : `Lote liquidado: ${settledDrivers} motorista(s) pagos totalizando ${formatBRL(totalAmount)}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao liquidar fechamento em lote.');
    } finally {
      setBatchSettling(false);
    }
  };

  useEffect(() => {
    if (!selectedDriverId && driverSummaries.length > 0) {
      setSelectedDriverId(driverSummaries[0].driver.id);
    }
  }, [driverSummaries, selectedDriverId]);

  const activeDriver = useMemo(
    () =>
      drivers.find((d) => d.id === selectedDriverId) ??
      driverSummaries[0]?.driver ??
      drivers[0] ??
      null,
    [drivers, driverSummaries, selectedDriverId]
  );

  useEffect(() => {
    let cancelled = false;
    const targets: Driver[] = [];
    const seen = new Set<string>();
    if (activeDriver && !driverPiiMap[activeDriver.id]) {
      targets.push(activeDriver);
      seen.add(activeDriver.id);
    }
    for (const p of payments) {
      if (p.status === 'estornado' || seen.has(p.driverId) || driverPiiMap[p.driverId]) continue;
      const drv = drivers.find((d) => d.id === p.driverId);
      if (drv) {
        targets.push(drv);
        seen.add(drv.id);
      }
      if (targets.length >= 25) break;
    }
    if (targets.length === 0) return;

    void (async () => {
      const updates: Record<string, DriverPrivatePII> = {};
      for (const drv of targets) {
        if (cancelled) break;
        const pii = await fetchDriverPIIQuiet(drv);
        if (pii) updates[drv.id] = pii;
      }
      if (!cancelled && Object.keys(updates).length > 0) {
        setDriverPiiMap((prev) => ({ ...prev, ...updates }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeDriver, payments, drivers, driverPiiMap]);

  const pendingTripsForDriver = useMemo(() => {
    if (!activeDriver) return [];
    return trips.filter(
      (t) => t.driverId === activeDriver.id && t.paymentStatus === 'pendente' && !t.paymentId
    );
  }, [activeDriver, trips]);

  const selectedTrips = useMemo(
    () => pendingTripsForDriver.filter((t) => selectedTripIds.has(t.id)),
    [pendingTripsForDriver, selectedTripIds]
  );

  const settlementCalc = useMemo(() => {
    const tripsAmount = selectedTrips.reduce((s, t) => s + t.aggregatePayment, 0);
    const tollReimb = selectedTrips.reduce((s, t) => s + t.tollsAdvancedByDriver, 0);
    const total = tripsAmount + tollReimb + Number(adjustments || 0);
    return { tripsAmount, tollReimb, total };
  }, [selectedTrips, adjustments]);

  const toggleTrip = (tripId: string) => {
    setSelectedTripIds((prev) => {
      const next = new Set(prev);
      if (next.has(tripId)) next.delete(tripId);
      else next.add(tripId);
      return next;
    });
  };

  const handleRevealAndCopyPix = async () => {
    if (!activeDriver || !isAdmin) return;
    setErrorMsg(null);
    let pii = driverPiiMap[activeDriver.id];
    if (!pii) {
      setLoadingPix(true);
      try {
        const fetched = await revealDriverPII(user, authorizedUids, activeDriver);
        if (fetched) {
          pii = fetched;
          setDriverPiiMap((prev) => ({ ...prev, [activeDriver.id]: fetched }));
        } else {
          onNotify(`Nenhum dado PIX privado cadastrado para ${activeDriver.name}.`);
          return;
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Erro ao buscar chave PIX.');
        return;
      } finally {
        setLoadingPix(false);
      }
    }
    if (pii?.pixKey) {
      try {
        await navigator.clipboard.writeText(pii.pixKey);
        onNotify(`Chave PIX de ${activeDriver.name} copiada: ${pii.pixKey}`);
      } catch {
        onNotify(`Chave PIX: ${pii.pixKey}`);
      }
    } else if (pii) {
      onNotify(`${activeDriver.name} não possui chave PIX cadastrada.`);
    }
  };

  const handleSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDriver || selectedTrips.length === 0) return;
    if (settlementCalc.total < 0) {
      setErrorMsg('O total líquido do pagamento não pode ser negativo. Reduza o desconto aplicado.');
      return;
    }
    setSettling(true);
    setErrorMsg(null);
    try {
      await settleDriverPayments({
        user,
        authorizedUids,
        driver: activeDriver,
        selectedTrips,
        adjustmentsAmount: Number(adjustments || 0),
        paymentDate,
        paymentMethod,
        receiptRef,
        notes,
        autoReceiveClient,
        clientReceiveMethod,
        defaultClientName: defaultClientLabel,
      });
      onNotify(
        autoReceiveClient
          ? `Pagamento de ${formatBRL(settlementCalc.total)} registrado para ${activeDriver.name} e recebimento do cliente (${defaultClientLabel}) baixado automaticamente.`
          : `Pagamento de ${formatBRL(settlementCalc.total)} registrado para ${activeDriver.name}.`
      );
      setSelectedTripIds(new Set());
      setAdjustments(0);
      setReceiptRef('');
      setNotes('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao registrar pagamento.');
    } finally {
      setSettling(false);
    }
  };

  const handleReversePayment = async (p: Payment) => {
    if (!isAdmin) return;
    setReversingId(p.id);
    try {
      await reverseDriverPayment({ user, authorizedUids, payment: p });
      onNotify(
        `Pagamento para ${p.driverName} estornado e excluído. As viagens voltaram para Pendente.`
      );
      setConfirmReverseId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao estornar e excluir pagamento.');
    } finally {
      setReversingId(null);
    }
  };

  const handleExportDriverStatement = () => {
    if (!activeDriver) return;
    const driverTrips = trips.filter((t) => {
      if (t.driverId !== activeDriver.id || t.paymentStatus === 'cancelada') return false;
      if (statementStatus !== 'all' && t.paymentStatus !== statementStatus) return false;
      if (statementFrom && t.tripDate < statementFrom) return false;
      if (statementTo && t.tripDate > statementTo) return false;
      return true;
    });
    const statusDesc =
      statementStatus === 'pendente'
        ? 'Somente Pendentes'
        : statementStatus === 'pago'
        ? 'Somente Pagas'
        : 'Todas (Pendentes + Pagas)';
    const periodDesc =
      statementFrom || statementTo
        ? `Período: ${statementFrom || 'início'} a ${statementTo || 'hoje'}`
        : 'Todo o período';
    exportReportToPDF({
      title: `Demonstrativo Individual — ${activeDriver.name}`,
      subtitle: `Veículo padrão: ${activeDriver.defaultVehicleCategory} (${activeDriver.defaultPlate}) · ${statusDesc} · ${periodDesc}`,
      filename: `demonstrativo_${activeDriver.name.toLowerCase().replace(/\s+/g, '_')}`,
      headers: ['Viagem', 'Data', 'KM', 'Agregado', 'Pedágio Adiant.', 'Total', 'Status'],
      rows: driverTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        `${t.km} km`,
        formatBRL(t.aggregatePayment),
        formatBRL(t.tollsAdvancedByDriver),
        formatBRL(t.aggregatePayment + t.tollsAdvancedByDriver),
        t.paymentStatus === 'pago' ? 'Pago' : 'Pendente',
      ]),
      totalsRow: [
        'TOTAL',
        `${driverTrips.length} viagens`,
        `${driverTrips.reduce((s, t) => s + t.km, 0)} km`,
        formatBRL(driverTrips.reduce((s, t) => s + t.aggregatePayment, 0)),
        formatBRL(driverTrips.reduce((s, t) => s + t.tollsAdvancedByDriver, 0)),
        formatBRL(
          driverTrips.reduce((s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver, 0)
        ),
        '-',
      ],
    });
  };

  const handleExportSinglePaymentReceipt = (p: Payment) => {
    const linkedTrips = trips.filter((t) => p.tripIds.includes(t.id));
    exportReportToPDF({
      title: `Recibo de Liquidação — ${p.driverName}`,
      subtitle: `Data: ${p.paymentDate} · Forma: ${p.paymentMethod} · Ref: ${p.receiptRef || 'N/I'}`,
      filename: `recibo_${p.driverName.toLowerCase().replace(/\s+/g, '_')}_${p.paymentDate}`,
      headers: ['Viagem', 'Data', 'Veículo', 'KM', 'Frete Agregado', 'Pedágio Adiant.', 'Subtotal'],
      rows: linkedTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        `${t.vehicleCategory} (${t.vehiclePlate})`,
        `${t.km} km`,
        formatBRL(t.aggregatePayment),
        formatBRL(t.tollsAdvancedByDriver),
        formatBRL(t.aggregatePayment + t.tollsAdvancedByDriver),
      ]),
      totalsRow: [
        'TOTAL PAGO',
        `${p.tripIds.length} viagens`,
        `Ajustes: ${formatBRL(p.adjustmentsAmount)}`,
        '-',
        formatBRL(p.tripsAmount),
        formatBRL(p.tollReimbursementAmount),
        formatBRL(p.totalPaid),
      ],
    });
  };

  const activePix = activeDriver ? driverPiiMap[activeDriver.id]?.pixKey : undefined;
  const activePhone = activeDriver ? driverPiiMap[activeDriver.id]?.phone : undefined;

  const pendingWhatsAppHref = useMemo(() => {
    if (!activeDriver || selectedTrips.length === 0) return '#';
    const msg = buildDriverPendingClosingMessage({
      driverName: activeDriver.name,
      trips: selectedTrips,
      adjustments: Number(adjustments || 0),
      total: settlementCalc.total,
      pixKey: activePix,
    });
    return buildWhatsAppUrl(msg, activePhone);
  }, [activeDriver, selectedTrips, adjustments, settlementCalc.total, activePix, activePhone]);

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
      {/* Driver Financial Balances */}
      <section className="ios-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
          <h2 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
            Posição Financeira por Motorista Agregado
          </h2>

          <div className="flex flex-wrap items-center gap-3">
            {canEdit && (
              <button
                type="button"
                onClick={openBatchClosureModal}
                className="ios-btn-primary py-1.5 text-xs"
              >
                <Layers className="h-3.5 w-3.5" />
                Fechamento em Lote
              </button>
            )}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8E8E93]" />
              <input
                type="text"
                value={driverSearch}
                onChange={(e) => setDriverSearch(e.target.value)}
                placeholder="Filtrar motorista..."
                className="ios-input py-1.5 pl-8 pr-3 text-xs"
              />
            </div>

            <div className="flex items-center gap-2 text-xs text-[#636366] dark:text-[#AEAEB2]">
              <span>Somente com saldo a pagar</span>
              <button
                type="button"
                role="switch"
                aria-checked={onlyPendingDrivers}
                onClick={() => setOnlyPendingDrivers((v) => !v)}
                className={`relative inline-flex h-5.5 w-10 shrink-0 items-center rounded-full transition-colors ${
                  onlyPendingDrivers
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : 'bg-black/15 dark:bg-white/20'
                }`}
              >
                <span
                  className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform ${
                    onlyPendingDrivers ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {driverSummaries.length === 0 ? (
          <p className="px-6 py-8 text-center text-xs text-[#8E8E93]">
            Nenhum motorista corresponde aos filtros atuais.
          </p>
        ) : (
          <>
            {/* Mobile Driver Balance Cards */}
            <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
              {driverSummaries.map((item) => {
                const isSelected = activeDriver?.id === item.driver.id;
                return (
                  <div
                    key={item.driver.id}
                    onClick={() => {
                      setSelectedDriverId(item.driver.id);
                      setSelectedTripIds(new Set());
                    }}
                    className={`flex items-center justify-between gap-3 p-4 transition-colors ${
                      isSelected ? 'bg-[#007AFF]/[0.08] dark:bg-[#0A84FF]/[0.14]' : ''
                    }`}
                  >
                    <div>
                      <p className="font-semibold text-[#1D1D1F] dark:text-white">
                        {item.driver.name}
                      </p>
                      <p className="mt-0.5 text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {item.pendingCount} pendente(s) · A pagar:{' '}
                        <strong className="font-mono text-[#B45309] dark:text-[#FF9F0A]">
                          {formatBRL(item.pendingTotal)}
                        </strong>
                      </p>
                      <p className="text-[11px] text-[#8E8E93]">
                        Já pago:{' '}
                        <span className="font-mono text-[#15803D] dark:text-[#30D158]">
                          {formatBRL(item.paidTotal)}
                        </span>
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedDriverId(item.driver.id);
                        setSelectedTripIds(new Set());
                      }}
                      className={
                        isSelected ? 'ios-btn-primary px-3 py-1.5 text-xs' : 'ios-btn-secondary px-3 py-1.5 text-xs'
                      }
                    >
                      {isSelected ? 'Selecionado' : 'Acertar'}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Desktop Driver Balance Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-black/[0.06] bg-black/[0.02] text-[11px] font-semibold tracking-wide text-[#636366] uppercase dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-[#AEAEB2]">
                    <th className="px-5 py-3">Motorista</th>
                    <th className="px-3 py-3 text-right">Viagens Pendentes</th>
                    <th className="px-3 py-3 text-right">Total a Pagar</th>
                    <th className="px-3 py-3 text-right">Total Já Pago</th>
                    <th className="px-5 py-3 text-right">Selecionar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                  {driverSummaries.map((item) => {
                    const isSelected = activeDriver?.id === item.driver.id;
                    return (
                      <tr
                        key={item.driver.id}
                        onClick={() => {
                          setSelectedDriverId(item.driver.id);
                          setSelectedTripIds(new Set());
                        }}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[#007AFF]/[0.08] dark:bg-[#0A84FF]/[0.14]'
                            : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.03]'
                        }`}
                      >
                        <td className="px-5 py-3 font-semibold text-[#1D1D1F] dark:text-white">
                          {item.driver.name}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs">
                          {item.pendingCount}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-bold text-[#B45309] dark:text-[#FF9F0A]">
                          {formatBRL(item.pendingTotal)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-bold text-[#15803D] dark:text-[#30D158]">
                          {formatBRL(item.paidTotal)}
                        </td>
                        <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDriverId(item.driver.id);
                              setSelectedTripIds(new Set());
                            }}
                            className={
                              isSelected ? 'ios-btn-primary px-3 py-1.5' : 'ios-btn-secondary px-3 py-1.5'
                            }
                          >
                            {isSelected ? 'Selecionado' : 'Acertar'}
                          </button>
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

      {/* Settlement Form */}
      {activeDriver && (
        <section className="ios-card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
            <div>
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Fechamento de Pagamento — {activeDriver.name}
              </h3>
              <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                Somente viagens pendentes aparecem abaixo para impedir pagamentos duplicados.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && (
                <button
                  type="button"
                  disabled={loadingPix}
                  onClick={handleRevealAndCopyPix}
                  className="ios-btn-secondary"
                >
                  {activePix ? (
                    <Copy className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                  ) : (
                    <Eye className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                  )}
                  {loadingPix
                    ? 'Buscando PIX...'
                    : activePix
                    ? `PIX: ${activePix}`
                    : 'Revelar / Copiar PIX'}
                </button>
              )}
              <div className="flex flex-wrap items-center gap-1.5 rounded-[12px] bg-[#F2F2F7] px-2.5 py-1.5 dark:bg-[#2C2C2E]">
                <select
                  aria-label="Filtrar status do demonstrativo"
                  value={statementStatus}
                  onChange={(e) =>
                    setStatementStatus(e.target.value as 'all' | 'pendente' | 'pago')
                  }
                  className="ios-input py-1 text-[11px]"
                >
                  <option value="all">Todas</option>
                  <option value="pendente">Pendentes</option>
                  <option value="pago">Pagas</option>
                </select>
                <input
                  type="date"
                  aria-label="Data inicial do demonstrativo"
                  value={statementFrom}
                  onChange={(e) => setStatementFrom(e.target.value)}
                  className="ios-input py-1 font-mono text-[11px]"
                />
                <input
                  type="date"
                  aria-label="Data final do demonstrativo"
                  value={statementTo}
                  onChange={(e) => setStatementTo(e.target.value)}
                  className="ios-input py-1 font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={handleExportDriverStatement}
                  className="ios-btn-secondary py-1.5 text-xs"
                >
                  <FileDown className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                  Demonstrativo (PDF)
                </button>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="mt-4 flex items-center gap-2 rounded-[12px] bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          {pendingTripsForDriver.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#8E8E93]">
              Nenhuma viagem pendente de pagamento para {activeDriver.name}.
            </p>
          ) : (
            <form onSubmit={handleSettle} className="mt-4 space-y-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTripIds(new Set(pendingTripsForDriver.map((t) => t.id)))
                    }
                    className="text-xs font-semibold text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                  >
                    Selecionar todas as {pendingTripsForDriver.length} viagens pendentes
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
                {/* Mobile Pending Trip Cards */}
                <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
                  {pendingTripsForDriver.map((t) => (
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
                          </p>
                          <p className="text-[#636366] dark:text-[#AEAEB2]">
                            {t.km} km · Agreg. {formatBRL(t.aggregatePayment)}
                            {t.tollsAdvancedByDriver > 0
                              ? ` · Ped. ${formatBRL(t.tollsAdvancedByDriver)}`
                              : ''}
                          </p>
                        </div>
                      </div>
                      <span className="font-mono font-bold text-[#1D1D1F] dark:text-white">
                        {formatBRL(t.aggregatePayment + t.tollsAdvancedByDriver)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Desktop Pending Trips Table */}
                <table className="hidden w-full text-left text-xs md:table">
                  <thead>
                    <tr className="border-b border-black/[0.06] text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                      <th className="px-3 py-2.5">Sel.</th>
                      <th className="px-3 py-2.5">Viagem</th>
                      <th className="px-3 py-2.5">Data</th>
                      <th className="px-3 py-2.5 text-right">KM</th>
                      <th className="px-3 py-2.5 text-right">Frete Agregado</th>
                      <th className="px-3 py-2.5 text-right">Pedágio Adiant.</th>
                      <th className="px-3 py-2.5 text-right">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                    {pendingTripsForDriver.map((t) => (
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
                        <td className="px-3 py-2.5 font-mono font-semibold">{t.tripNumber}</td>
                        <td className="px-3 py-2.5 font-mono">{t.tripDate}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{t.km} km</td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          <span>{formatBRL(t.aggregatePayment)}</span>
                          {(t.driverBonusAmount ?? 0) > 0 && (
                            <span className="block text-[10px] font-semibold text-[#15803D] dark:text-[#30D158]">
                              +{formatBRL(t.driverBonusAmount ?? 0)} bonif.
                            </span>
                          )}
                          {(t.driverExtraPayment ?? 0) > 0 && (
                            <span className="block text-[10px] font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                              +{formatBRL(t.driverExtraPayment ?? 0)} adic.
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          {formatBRL(t.tollsAdvancedByDriver)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold">
                          {formatBRL(t.aggregatePayment + t.tollsAdvancedByDriver)}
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
                    Ajustes / Descontos (R$)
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
                    Comprovante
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

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#007AFF]/15 bg-[#007AFF]/[0.05] px-4 py-3 dark:border-[#0A84FF]/25 dark:bg-[#0A84FF]/[0.08]">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoReceiveClient}
                    onClick={() => setAutoReceiveClient((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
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
                  <div className="text-xs">
                    <p className="font-semibold text-[#1D1D1F] dark:text-white">
                      Baixar recebimento do cliente ({defaultClientLabel}) automaticamente
                    </p>
                    <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                      Ao pagar o motorista, as rotas selecionadas já são marcadas como Recebidas em Contas a Receber.
                    </p>
                  </div>
                </div>
                {autoReceiveClient && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Receb. {defaultClientLabel}:
                    </span>
                    <select
                      value={clientReceiveMethod}
                      onChange={(e) =>
                        setClientReceiveMethod(e.target.value as ReceivablePaymentMethod)
                      }
                      className="ios-input py-1.5 text-xs"
                    >
                      <option value="TED">TED</option>
                      <option value="PIX">PIX</option>
                      <option value="Boleto">Boleto</option>
                      <option value="Carteira">Carteira</option>
                      <option value="Outro">Outro</option>
                    </select>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                <div className="flex flex-wrap items-center gap-5 font-mono text-xs">
                  <span>Viagens: {formatBRL(settlementCalc.tripsAmount)}</span>
                  <span>Reemb. Pedágios: {formatBRL(settlementCalc.tollReimb)}</span>
                  <span
                    className={`text-sm font-bold ${
                      settlementCalc.total < 0
                        ? 'text-[#D92D20] dark:text-[#FF453A]'
                        : 'text-[#15803D] dark:text-[#30D158]'
                    }`}
                  >
                    Total a Liquidar: {formatBRL(settlementCalc.total)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedTrips.length > 0 && (
                    <a
                      href={pendingWhatsAppHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        if (!activeDriver) return;
                        const msg = buildDriverPendingClosingMessage({
                          driverName: activeDriver.name,
                          trips: selectedTrips,
                          adjustments: Number(adjustments || 0),
                          total: settlementCalc.total,
                          pixKey: activePix,
                        });
                        void copyMessageSilently(msg, 'Resumo do fechamento');
                      }}
                      className="ios-btn-secondary text-[#15803D] dark:text-[#30D158]"
                      title="Abrir WhatsApp com o resumo selecionado"
                    >
                      <MessageCircle className="h-4 w-4" />
                      Enviar Prévia WhatsApp
                    </a>
                  )}

                  {canEdit && (
                    <button
                      type="submit"
                      disabled={settling || selectedTrips.length === 0 || settlementCalc.total < 0}
                      className="inline-flex items-center gap-2 rounded-[12px] bg-[#15803D] px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#166534] active:scale-[0.98] disabled:opacity-45 dark:bg-[#248A3D]"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {settling ? 'Liquidando...' : 'Confirmar Pagamento'}
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Payment History */}
      <section className="ios-card overflow-hidden">
        <div className="border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.08]">
          <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
            Histórico de Pagamentos Realizados
          </h3>
        </div>
        {payments.filter((p) => p.status !== 'estornado').length === 0 ? (
          <p className="px-6 py-8 text-center text-xs text-[#8E8E93]">
            Nenhum pagamento liquidado ainda.
          </p>
        ) : (
          <>
            {/* Mobile Payment History Cards */}
            <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
              {payments
                .filter((p) => p.status !== 'estornado')
                .map((p) => (
                  <div key={p.id} className="space-y-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-[#1D1D1F] dark:text-white">
                          {p.driverName}
                        </p>
                        <p className="font-mono text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                          {p.paymentDate} · {p.paymentMethod} · {p.tripIds.length} viagem(ns)
                        </p>
                      </div>
                      <span className="font-mono text-sm font-bold text-[#15803D] dark:text-[#30D158]">
                        {formatBRL(p.totalPaid)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <a
                        href={buildWhatsAppUrl(
                          buildDriverPaymentReceiptMessage({
                            payment: p,
                            linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                          }),
                          driverPiiMap[p.driverId]?.phone
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ios-btn-secondary px-2.5 py-1 text-xs text-[#15803D] dark:text-[#30D158]"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                      <button
                        type="button"
                        onClick={() => handleExportSinglePaymentReceipt(p)}
                        className="ios-btn-secondary px-2.5 py-1 text-xs"
                      >
                        <FileDown className="h-3.5 w-3.5" />
                        PDF
                      </button>
                      {isAdmin &&
                        (confirmReverseId === p.id ? (
                          <>
                            <button
                              type="button"
                              disabled={reversingId === p.id}
                              onClick={() => handleReversePayment(p)}
                              className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-xs font-semibold text-white dark:bg-[#FF453A]"
                            >
                              {reversingId === p.id ? '...' : 'Confirmar Estorno'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmReverseId(null)}
                              className="ios-btn-secondary px-2.5 py-1 text-xs"
                            >
                              Não
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmReverseId(p.id)}
                            className="ios-btn-secondary px-2.5 py-1 text-xs text-[#D92D20] dark:text-[#FF453A]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Estornar
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
            </div>

            {/* Desktop Payment History Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-black/[0.06] text-xs font-semibold text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                    <th className="px-5 py-3">Data</th>
                    <th className="px-3 py-3">Motorista</th>
                    <th className="px-3 py-3">Forma</th>
                    <th className="px-3 py-3 text-right">Viagens</th>
                    <th className="px-3 py-3 text-right">Frete</th>
                    <th className="px-3 py-3 text-right">Pedágios</th>
                    <th className="px-3 py-3 text-right">Total Pago</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">Comprovante</th>
                    <th className="px-5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                  {payments
                    .filter((p) => p.status !== 'estornado')
                    .map((p) => (
                    <tr
                      key={p.id}
                      className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-5 py-3 font-mono text-xs">{p.paymentDate}</td>
                      <td className="px-3 py-3 font-medium">{p.driverName}</td>
                      <td className="px-3 py-3 text-xs">{p.paymentMethod}</td>
                      <td className="px-3 py-3 text-right font-mono text-xs">{p.tripIds.length}</td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {formatBRL(p.tripsAmount)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs">
                        {formatBRL(p.tollReimbursementAmount)}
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
                              buildDriverPaymentReceiptMessage({
                                payment: p,
                                linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                              }),
                              driverPiiMap[p.driverId]?.phone
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              const msg = buildDriverPaymentReceiptMessage({
                                payment: p,
                                linkedTrips: trips.filter((t) => p.tripIds.includes(t.id)),
                              });
                              void copyMessageSilently(msg, `Comprovante de ${p.driverName}`);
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
                                  onClick={() => handleReversePayment(p)}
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

      {/* Batch Weekly Settlement Modal */}
      {batchOpen && (
        <div
          className="ios-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !batchSettling) setBatchOpen(false);
          }}
        >
          <div className="ios-modal-sheet max-w-3xl">
            <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4 dark:border-white/[0.08]">
              <div>
                <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  Fechamento Semanal em Lote
                </h3>
                <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Selecione o período e liquide vários motoristas agregados em uma única operação.
                </p>
              </div>
              <button
                type="button"
                disabled={batchSettling}
                onClick={() => setBatchOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleBatchSettle} className="space-y-4 p-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      De
                    </label>
                    <input
                      type="date"
                      value={batchDateFrom}
                      onChange={(e) => applyBatchDatePreset(e.target.value, batchDateTo)}
                      className="ios-input mt-1 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Até
                    </label>
                    <input
                      type="date"
                      value={batchDateTo}
                      onChange={(e) => applyBatchDatePreset(batchDateFrom, e.target.value)}
                      className="ios-input mt-1 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      applyBatchDatePreset(addDaysLocalIso(getLocalIsoDate(), -6), getLocalIsoDate())
                    }
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    Últimos 7 dias
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBatchDatePreset('', '')}
                    className="ios-btn-secondary py-1.5 text-xs"
                  >
                    Todas Pendentes
                  </button>
                </div>
              </div>

              {batchDriverRows.length === 0 ? (
                <div className="rounded-[14px] bg-[#F2F2F7] px-4 py-8 text-center text-xs text-[#8E8E93] dark:bg-[#2C2C2E]">
                  Nenhuma viagem pendente encontrada para este período. Tente clicar em "Todas Pendentes".
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto rounded-[14px] bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                        <th className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={
                              batchDriverRows.length > 0 &&
                              selectedBatchRows.length === batchDriverRows.length
                            }
                            onChange={(e) => {
                              if (e.target.checked) {
                                setBatchSelectedDrivers(
                                  new Set(batchDriverRows.map((r) => r.driver.id))
                                );
                              } else {
                                setBatchSelectedDrivers(new Set());
                              }
                            }}
                            className="h-4 w-4 accent-[#007AFF]"
                          />
                        </th>
                        <th className="px-3 py-2.5">Motorista</th>
                        <th className="px-3 py-2.5 text-right">Viagens</th>
                        <th className="px-3 py-2.5 text-right">Frete Agreg.</th>
                        <th className="px-3 py-2.5 text-right">Pedágio</th>
                        <th className="px-4 py-2.5 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                      {batchDriverRows.map((row) => {
                        const checked = batchSelectedDrivers.has(row.driver.id);
                        return (
                          <tr
                            key={row.driver.id}
                            onClick={() => {
                              setBatchSelectedDrivers((prev) => {
                                const next = new Set(prev);
                                if (next.has(row.driver.id)) next.delete(row.driver.id);
                                else next.add(row.driver.id);
                                return next;
                              });
                            }}
                            className="cursor-pointer transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                          >
                            <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setBatchSelectedDrivers((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(row.driver.id)) next.delete(row.driver.id);
                                    else next.add(row.driver.id);
                                    return next;
                                  });
                                }}
                                className="h-4 w-4 accent-[#007AFF]"
                              />
                            </td>
                            <td className="px-3 py-2.5 font-semibold text-[#1D1D1F] dark:text-white">
                              {row.driver.name}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">{row.trips.length}</td>
                            <td className="px-3 py-2.5 text-right font-mono">
                              {formatBRL(row.tripsAmount)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">
                              {formatBRL(row.tollReimb)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono font-bold text-[#15803D] dark:text-[#30D158]">
                              {formatBRL(row.total)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {batchAuditWarnings.length > 0 && (
                <div className="rounded-[14px] border border-[#FF9500]/30 bg-[#FF9500]/10 px-4 py-3 text-xs dark:border-[#FF9F0A]/30 dark:bg-[#FF9F0A]/12">
                  <div className="flex items-center gap-2 font-semibold text-[#B45309] dark:text-[#FF9F0A]">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>
                      Auditoria pré-fechamento: {batchAuditWarnings.length} alerta(s) nas viagens selecionadas
                    </span>
                  </div>
                  <ul className="mt-2 space-y-1 text-[11px] text-[#78350F] dark:text-[#FDE68A]">
                    {batchAuditWarnings.slice(0, 4).map((w) => (
                      <li key={w.id} className="flex items-start gap-1.5">
                        <span
                          className={`mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                            w.severity === 'critical'
                              ? 'bg-[#D92D20] dark:bg-[#FF453A]'
                              : 'bg-[#D97706] dark:bg-[#FF9F0A]'
                          }`}
                        />
                        <span>
                          <strong>{w.title}:</strong> {w.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {batchAuditWarnings.length > 4 && (
                    <p className="mt-1.5 text-[11px] font-medium text-[#92400E] dark:text-[#FCD34D]">
                      +{batchAuditWarnings.length - 4} alerta(s) adicional(is) na aba Lançar Viagens &gt; Conferência DHL &amp; Auditoria.
                    </p>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Data do Pagamento
                  </label>
                  <input
                    type="date"
                    required
                    value={batchPayDate}
                    onChange={(e) => setBatchPayDate(e.target.value)}
                    className="ios-input mt-1 w-full py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Forma de Pagamento
                  </label>
                  <select
                    value={batchMethod}
                    onChange={(e) => setBatchMethod(e.target.value as SettlementMethod)}
                    className="ios-input mt-1 w-full py-2 text-xs"
                  >
                    <option value="PIX">PIX</option>
                    <option value="TED">TED</option>
                    <option value="Dinheiro">Dinheiro</option>
                    <option value="Outro">Outro</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                    Observações do Lote
                  </label>
                  <input
                    type="text"
                    value={batchNotes}
                    onChange={(e) => setBatchNotes(e.target.value)}
                    placeholder="Ex: Fechamento semana 49"
                    className="ios-input mt-1 w-full py-2 text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#007AFF]/15 bg-[#007AFF]/[0.05] px-4 py-3 dark:border-[#0A84FF]/25 dark:bg-[#0A84FF]/[0.08]">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={batchAutoReceive}
                    onClick={() => setBatchAutoReceive((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      batchAutoReceive
                        ? 'bg-[#34C759] dark:bg-[#30D158]'
                        : 'bg-black/15 dark:bg-white/20'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        batchAutoReceive ? 'translate-x-5.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <span className="text-xs font-semibold text-[#1D1D1F] dark:text-white">
                    Baixar recebimento do cliente ({defaultClientLabel}) automaticamente
                  </span>
                </div>
                {batchAutoReceive && (
                  <select
                    value={batchClientMethod}
                    onChange={(e) =>
                      setBatchClientMethod(e.target.value as ReceivablePaymentMethod)
                    }
                    className="ios-input py-1.5 text-xs"
                  >
                    <option value="TED">TED</option>
                    <option value="PIX">PIX</option>
                    <option value="Boleto">Boleto</option>
                    <option value="Carteira">Carteira</option>
                    <option value="Outro">Outro</option>
                  </select>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                <div className="font-mono text-xs">
                  <span className="text-[#636366] dark:text-[#AEAEB2]">
                    {selectedBatchRows.length} motorista(s) · {batchTotalTripsCount} viagem(ns) ·{' '}
                  </span>
                  <strong className="text-sm text-[#15803D] dark:text-[#30D158]">
                    {formatBRL(batchGrandTotal)}
                  </strong>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedBatchRows.length === 0}
                    onClick={handleBatchExportPdf}
                    className="ios-btn-secondary py-2 text-xs"
                  >
                    <FileDown className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                    Resumo em PDF
                  </button>
                  <button
                    type="submit"
                    disabled={batchSettling || selectedBatchRows.length === 0}
                    className="inline-flex items-center gap-2 rounded-[12px] bg-[#15803D] px-4 py-2 text-xs font-semibold text-white transition-all hover:bg-[#166534] disabled:opacity-45 dark:bg-[#248A3D]"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {batchSettling
                      ? 'Liquidando Lote...'
                      : `Liquidar ${selectedBatchRows.length} Motorista(s)`}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
