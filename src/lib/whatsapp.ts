import { formatBRL } from './pricing';
import type { AgentCommissionPayment, ClientInvoice, Payment, Trip } from '../types';

export function normalizeBrazilWhatsAppPhone(phone?: string): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  if (digits.startsWith('55') && digits.length >= 12) return digits;
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return digits;
}

export function buildWhatsAppUrl(message: string, phone?: string): string {
  const normalized = normalizeBrazilWhatsAppPhone(phone);
  const encoded = encodeURIComponent(message);
  return normalized ? `https://wa.me/${normalized}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function buildDriverPendingClosingMessage(params: {
  driverName: string;
  trips: Trip[];
  adjustments: number;
  total: number;
  pixKey?: string;
}): string {
  const lines = [
    `*EL NATHAN TRANSPORTES — Prévia de Fechamento*`,
    `Motorista: *${params.driverName}*`,
    ``,
    `*Viagens selecionadas (${params.trips.length}):*`,
    ...params.trips.slice(0, 20).map((t) => {
      const notes = [
        (t.driverBonusAmount ?? 0) > 0 ? `bonif. ${formatBRL(t.driverBonusAmount ?? 0)}` : null,
        (t.driverExtraPayment ?? 0) > 0 ? `adic. ${formatBRL(t.driverExtraPayment ?? 0)}` : null,
      ].filter(Boolean);
      return `• ${t.tripNumber} (${t.tripDate}) · ${t.km} km · Frete ${formatBRL(
        t.aggregatePayment
      )}${notes.length > 0 ? ` (incl. ${notes.join(' + ')})` : ''}${
        t.tollsAdvancedByDriver > 0 ? ` + Pedágio ${formatBRL(t.tollsAdvancedByDriver)}` : ''
      }`;
    }),
  ];
  if (params.trips.length > 20) {
    lines.push(`... e mais ${params.trips.length - 20} viagem(ns).`);
  }
  if (params.adjustments !== 0) {
    lines.push(`Ajustes/Descontos: ${formatBRL(params.adjustments)}`);
  }
  lines.push(``);
  lines.push(`*Total líquido a pagar: ${formatBRL(params.total)}*`);
  if (params.pixKey) {
    lines.push(`Chave PIX cadastrada: ${params.pixKey}`);
  }
  return lines.join('\n');
}

export function buildDriverPaymentReceiptMessage(params: {
  payment: Payment;
  linkedTrips: Trip[];
}): string {
  const p = params.payment;
  const lines = [
    `*EL NATHAN TRANSPORTES — Comprovante de Pagamento*`,
    `Motorista: *${p.driverName}*`,
    `Data: ${p.paymentDate} · Forma: ${p.paymentMethod}`,
    p.receiptRef ? `Referência: ${p.receiptRef}` : '',
    ``,
    `*Viagens quitadas (${p.tripIds.length}):*`,
    ...params.linkedTrips.slice(0, 20).map((t) => {
      const notes = [
        (t.driverBonusAmount ?? 0) > 0 ? `bonif. ${formatBRL(t.driverBonusAmount ?? 0)}` : null,
        (t.driverExtraPayment ?? 0) > 0 ? `adic. ${formatBRL(t.driverExtraPayment ?? 0)}` : null,
      ].filter(Boolean);
      return `• ${t.tripNumber} (${t.tripDate}) · ${t.km} km · ${formatBRL(
        t.aggregatePayment + t.tollsAdvancedByDriver
      )}${notes.length > 0 ? ` (incl. ${notes.join(' + ')})` : ''}`;
    }),
    params.linkedTrips.length > 20 ? `... e mais ${params.linkedTrips.length - 20} viagem(ns).` : '',
    ``,
    `Frete: ${formatBRL(p.tripsAmount)}`,
    p.tollReimbursementAmount > 0 ? `Reembolso pedágios: ${formatBRL(p.tollReimbursementAmount)}` : '',
    p.adjustmentsAmount !== 0 ? `Ajustes: ${formatBRL(p.adjustmentsAmount)}` : '',
    `*Total pago: ${formatBRL(p.totalPaid)}*`,
  ].filter(Boolean);

  return lines.join('\n');
}

export function buildClientInvoiceWhatsAppMessage(params: {
  invoice: ClientInvoice;
  linkedTrips: Trip[];
  todayIso: string;
}): string {
  const inv = params.invoice;
  const isOverdue = inv.status === 'aberta' && inv.dueDate < params.todayIso;
  const statusLabel =
    inv.status === 'recebida'
      ? `Recebida em ${inv.paidDate || '-'}`
      : inv.status === 'cancelada'
      ? 'Cancelada'
      : isOverdue
      ? `Vencida em ${inv.dueDate}`
      : `Vencimento em ${inv.dueDate}`;

  const lines = [
    `*EL NATHAN TRANSPORTES — Resumo de Cobrança*`,
    `Fatura: *${inv.invoiceNumber}*`,
    `Cliente: *${inv.clientName}*`,
    `Emissão: ${inv.issueDate} · ${statusLabel}`,
    ``,
    `*Viagens faturadas (${inv.tripIds.length}):*`,
    ...params.linkedTrips.slice(0, 15).map(
      (t) =>
        `• ${t.tripNumber} (${t.tripDate}) · ${t.vehicleCategory} (${t.vehiclePlate}) · ${t.km} km · ${formatBRL(
          t.clientBilling + t.tollsReimbursedByClient
        )}${(t.clientBonusAmount ?? 0) > 0 ? ` (incl. bonif. ${formatBRL(t.clientBonusAmount ?? 0)})` : ''}`
    ),
    params.linkedTrips.length > 15 ? `... e mais ${params.linkedTrips.length - 15} viagem(ns).` : '',
    ``,
    `Frete tabela: ${formatBRL(inv.freightAmount)}`,
    inv.reimbursableTollsAmount > 0
      ? `Pedágios reembolsáveis: ${formatBRL(inv.reimbursableTollsAmount)}`
      : '',
    inv.adjustmentsAmount !== 0 ? `Ajustes: ${formatBRL(inv.adjustmentsAmount)}` : '',
    `*Valor total da fatura: ${formatBRL(inv.totalBilled)}*`,
    inv.notes ? `Obs.: ${inv.notes}` : '',
  ].filter(Boolean);

  return lines.join('\n');
}

export function buildAgentPendingCommissionMessage(params: {
  agentName: string;
  trips: Trip[];
  adjustments: number;
  total: number;
  pixKey?: string;
}): string {
  const lines = [
    `*EL NATHAN TRANSPORTES — Prévia de Comissão (Agenciador)*`,
    `Agenciador: *${params.agentName}*`,
    ``,
    `*Rotas agenciadas (${params.trips.length}):*`,
    ...params.trips.slice(0, 25).map(
      (t) =>
        `• ${t.tripNumber} (${t.tripDate}) · ${t.driverName} · ${t.vehicleCategory} · ${formatBRL(
          Number(t.agentCommissionAmount ?? 0)
        )}`
    ),
  ];
  if (params.trips.length > 25) {
    lines.push(`... e mais ${params.trips.length - 25} rota(s).`);
  }
  if (params.adjustments !== 0) {
    lines.push(`Ajustes: ${formatBRL(params.adjustments)}`);
  }
  lines.push(``);
  lines.push(`*Total a receber: ${formatBRL(params.total)}*`);
  if (params.pixKey) {
    lines.push(`Chave PIX cadastrada: ${params.pixKey}`);
  }
  return lines.join('\n');
}

export function buildAgentCommissionReceiptMessage(params: {
  payment: AgentCommissionPayment;
  linkedTrips: Trip[];
}): string {
  const p = params.payment;
  const lines = [
    `*EL NATHAN TRANSPORTES — Comprovante de Comissão (Agenciador)*`,
    `Agenciador: *${p.agentName}*`,
    `Data: ${p.paymentDate} · Forma: ${p.paymentMethod}`,
    p.receiptRef ? `Referência: ${p.receiptRef}` : '',
    ``,
    `*Rotas quitadas (${p.tripIds.length}):*`,
    ...params.linkedTrips.slice(0, 25).map(
      (t) =>
        `• ${t.tripNumber} (${t.tripDate}) · ${t.driverName} · ${t.vehicleCategory} · ${formatBRL(
          Number(t.agentCommissionAmount ?? 0)
        )}`
    ),
    params.linkedTrips.length > 25 ? `... e mais ${params.linkedTrips.length - 25} rota(s).` : '',
    ``,
    `Comissões: ${formatBRL(p.commissionsAmount)}`,
    p.adjustmentsAmount !== 0 ? `Ajustes: ${formatBRL(p.adjustmentsAmount)}` : '',
    `*Total pago: ${formatBRL(p.totalPaid)}*`,
  ].filter(Boolean);

  return lines.join('\n');
}
