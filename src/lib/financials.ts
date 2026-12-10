import { getLocalIsoDate } from './date';
import { roundCurrency } from './pricing';
import type {
  AgentCommissionPayment,
  ClientInvoice,
  Payment,
  Trip,
} from '../types';

export interface ReceivablesSummary {
  unbilledTrips: Trip[];
  toBillAmount: number;
  openOnTimeAmount: number;
  overdueAmount: number;
  receivedAmount: number;
  totalPendingToReceive: number;
  totalReceivableBase: number;
  collectedPct: number;
}

/**
 * Fonte única de verdade para Contas a Receber e Dashboard:
 * - A Faturar: viagens ativas ainda sem fatura (ou com clientBillingStatus = 'a_faturar')
 * - Em Aberto / Vencidas: faturas com status 'aberta' (considerando adjustmentsAmount em totalBilled)
 * - Recebido: faturas com status 'recebida' + eventuais viagens antigas recebidas sem fatura
 */
export function computeReceivablesSummary(
  trips: Trip[],
  invoices: ClientInvoice[],
  todayIso = getLocalIsoDate()
): ReceivablesSummary {
  const activeTrips = trips.filter((t) => t.paymentStatus !== 'cancelada');

  const unbilledTrips = activeTrips.filter(
    (t) =>
      (!t.clientBillingStatus || t.clientBillingStatus === 'a_faturar') &&
      !t.clientInvoiceId
  );

  const toBillAmount = roundCurrency(
    unbilledTrips.reduce(
      (sum, t) => sum + t.clientBilling + t.tollsReimbursedByClient,
      0
    )
  );

  const orphanBilledAmount = roundCurrency(
    activeTrips
      .filter((t) => t.clientBillingStatus === 'faturado' && !t.clientInvoiceId)
      .reduce((sum, t) => sum + t.clientBilling + t.tollsReimbursedByClient, 0)
  );

  const orphanReceivedAmount = roundCurrency(
    activeTrips
      .filter((t) => t.clientBillingStatus === 'recebido' && !t.clientInvoiceId)
      .reduce((sum, t) => sum + t.clientBilling + t.tollsReimbursedByClient, 0)
  );

  const openOnTimeAmount = roundCurrency(
    invoices
      .filter((inv) => inv.status === 'aberta' && inv.dueDate >= todayIso)
      .reduce((sum, inv) => sum + inv.totalBilled, 0)
  );

  const overdueAmount = roundCurrency(
    invoices
      .filter((inv) => inv.status === 'aberta' && inv.dueDate < todayIso)
      .reduce((sum, inv) => sum + inv.totalBilled, 0)
  );

  const invoiceReceivedAmount = roundCurrency(
    invoices
      .filter((inv) => inv.status === 'recebida')
      .reduce((sum, inv) => sum + inv.totalBilled, 0)
  );

  const receivedAmount = roundCurrency(invoiceReceivedAmount + orphanReceivedAmount);
  const totalPendingToReceive = roundCurrency(
    toBillAmount + orphanBilledAmount + openOnTimeAmount + overdueAmount
  );
  const totalReceivableBase = roundCurrency(totalPendingToReceive + receivedAmount);
  const collectedPct =
    totalReceivableBase > 0
      ? Math.min(100, Math.max(0, Math.round((receivedAmount / totalReceivableBase) * 100)))
      : 0;

  return {
    unbilledTrips,
    toBillAmount,
    openOnTimeAmount,
    overdueAmount,
    receivedAmount,
    totalPendingToReceive,
    totalReceivableBase,
    collectedPct,
  };
}

export interface ClosingAdjustmentsImpact {
  driverAdjustments: number;
  agentAdjustments: number;
  invoiceAdjustments: number;
  netAdjustmentImpact: number;
  hasAnyAdjustment: boolean;
}

/**
 * Calcula o impacto líquido dos ajustes de fechamento (acréscimos/descontos em acertos de
 * motoristas, agenciadores e faturas de clientes) sobre o Lucro da Empresa (Resultado Final):
 * - Ajuste positivo na fatura do cliente (+): aumenta o lucro
 * - Ajuste positivo no acerto do motorista (-): reduz o lucro
 * - Ajuste positivo no acerto do agenciador (-): reduz o lucro
 */
export function computeClosingAdjustmentsImpact(params: {
  payments: Payment[];
  agentPayments: AgentCommissionPayment[];
  invoices: ClientInvoice[];
  filteredTripIds?: Set<string>;
  hasActiveFilters?: boolean;
}): ClosingAdjustmentsImpact {
  const { payments, agentPayments, invoices, filteredTripIds, hasActiveFilters } = params;

  const overlapsTrips = (tripIds: string[]): boolean => {
    if (!hasActiveFilters || !filteredTripIds) return true;
    return tripIds.some((id) => filteredTripIds.has(id));
  };

  const driverAdjustments = roundCurrency(
    payments
      .filter((p) => p.status !== 'estornado' && overlapsTrips(p.tripIds))
      .reduce((sum, p) => sum + Number(p.adjustmentsAmount || 0), 0)
  );

  const agentAdjustments = roundCurrency(
    agentPayments
      .filter((ap) => ap.status !== 'estornado' && overlapsTrips(ap.tripIds))
      .reduce((sum, ap) => sum + Number(ap.adjustmentsAmount || 0), 0)
  );

  const invoiceAdjustments = roundCurrency(
    invoices
      .filter((inv) => inv.status !== 'cancelada' && overlapsTrips(inv.tripIds))
      .reduce((sum, inv) => sum + Number(inv.adjustmentsAmount || 0), 0)
  );

  const netAdjustmentImpact = roundCurrency(
    invoiceAdjustments - driverAdjustments - agentAdjustments
  );

  const hasAnyAdjustment =
    driverAdjustments !== 0 || agentAdjustments !== 0 || invoiceAdjustments !== 0;

  return {
    driverAdjustments,
    agentAdjustments,
    invoiceAdjustments,
    netAdjustmentImpact,
    hasAnyAdjustment,
  };
}

export interface TripAuditFinding {
  id: string;
  tripId: string;
  tripNumber: string;
  tripDate: string;
  driverName: string;
  severity: 'critical' | 'warning';
  kind: 'duplicidade' | 'lucro_negativo' | 'pedagio_alto';
  title: string;
  detail: string;
}

/**
 * Auditoria determinística antes do fechamento:
 * - Possível duplicidade: mesmo motorista + mesma data + mesma placa + mesma km (> 0)
 * - Lucro líquido negativo ou zerado em viagem ativa
 * - Pedágio muito elevado em relação ao faturamento (>= 45% e >= R$ 80)
 */
export function auditTripsAnomalies(trips: Trip[]): TripAuditFinding[] {
  const active = trips.filter((t) => t.paymentStatus !== 'cancelada');
  const findings: TripAuditFinding[] = [];
  const dupGroups = new Map<string, Trip[]>();

  for (const t of active) {
    const key = `${t.driverId}|${t.tripDate}|${(t.vehiclePlate || '').toUpperCase()}|${t.km}`;
    const arr = dupGroups.get(key) || [];
    arr.push(t);
    dupGroups.set(key, arr);

    if (t.netResult <= 0) {
      findings.push({
        id: `neg_${t.id}`,
        tripId: t.id,
        tripNumber: t.tripNumber,
        tripDate: t.tripDate,
        driverName: t.driverName,
        severity: 'critical',
        kind: 'lucro_negativo',
        title: `${t.tripNumber} com lucro ${t.netResult < 0 ? 'negativo' : 'zerado'}`,
        detail: `${t.driverName} em ${t.tripDate}: resultado final de R$ ${t.netResult.toFixed(2).replace('.', ',')}.`,
      });
    }

    if (t.clientBilling > 0 && t.tollsTotal >= 80 && t.tollsTotal > t.clientBilling * 0.45) {
      findings.push({
        id: `toll_${t.id}`,
        tripId: t.id,
        tripNumber: t.tripNumber,
        tripDate: t.tripDate,
        driverName: t.driverName,
        severity: 'warning',
        kind: 'pedagio_alto',
        title: `${t.tripNumber} com pedágio acima de 45% do frete`,
        detail: `${t.driverName} em ${t.tripDate}: R$ ${t.tollsTotal.toFixed(2).replace('.', ',')} de pedágio vs. R$ ${t.clientBilling.toFixed(2).replace('.', ',')} cobrado.`,
      });
    }
  }

  for (const group of dupGroups.values()) {
    if (group.length > 1) {
      const sorted = [...group].sort((a, b) => a.tripNumber.localeCompare(b.tripNumber));
      for (let i = 1; i < sorted.length; i++) {
        const dup = sorted[i];
        findings.push({
          id: `dup_${dup.id}`,
          tripId: dup.id,
          tripNumber: dup.tripNumber,
          tripDate: dup.tripDate,
          driverName: dup.driverName,
          severity: 'critical',
          kind: 'duplicidade',
          title: `Possível rota duplicada (${dup.tripNumber})`,
          detail: `${dup.driverName} possui ${group.length} viagens idênticas de ${dup.km} km (${dup.vehiclePlate}) em ${dup.tripDate}.`,
        });
      }
    }
  }

  return findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'critical' ? -1 : 1;
    return b.tripDate.localeCompare(a.tripDate);
  });
}
