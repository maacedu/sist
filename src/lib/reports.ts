import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { getLocalIsoDate } from './date';
import { formatBRL, roundCurrency } from './pricing';
import type { Agent, AgentCommissionPayment, ClientInvoice, Payment, Toll, Trip } from '../types';

export type ReportType =
  | 'billing_by_client'
  | 'client_receivables'
  | 'payments_by_driver'
  | 'commissions_by_agent'
  | 'profit_by_trip'
  | 'profit_by_vehicle'
  | 'tolls_by_driver'
  | 'tolls_by_period'
  | 'mileage'
  | 'monthly_summary'
  | 'cash_flow'
  | 'payment_statement';

export interface ReportTableData {
  title: string;
  subtitle: string;
  filename: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  totalsRow?: Array<string | number>;
}

const REIMBURSEMENT_LABELS: Record<string, string> = {
  reembolsavel_cliente: 'Reembolsado pelo Cliente',
  pago_empresa: 'Pago pela Empresa',
  adiantado_motorista: 'Adiantado pelo Motorista',
  acerto_separado: 'Acerto Separado',
};

export function buildReportData(
  type: ReportType,
  params: {
    trips: Trip[];
    tolls: Toll[];
    payments: Payment[];
    invoices?: ClientInvoice[];
    agents?: Agent[];
    agentPayments?: AgentCommissionPayment[];
    periodLabel: string;
  }
): ReportTableData {
  const { trips, tolls, payments, invoices = [], periodLabel } = params;
  const activeTrips = trips.filter((t) => t.paymentStatus !== 'cancelada');

  switch (type) {
    case 'billing_by_client': {
      const map = new Map<string, { count: number; km: number; billing: number; tollsClient: number }>();
      for (const t of activeTrips) {
        const key = t.clientName || 'Sem cliente vinculado';
        const cur = map.get(key) || { count: 0, km: 0, billing: 0, tollsClient: 0 };
        cur.count += 1;
        cur.km += t.km;
        cur.billing += t.clientBilling;
        cur.tollsClient += t.tollsReimbursedByClient;
        map.set(key, cur);
      }
      const rows = Array.from(map.entries()).map(([client, v]) => [
        client,
        v.count,
        `${v.km} km`,
        formatBRL(v.billing),
        formatBRL(v.tollsClient),
        formatBRL(v.billing + v.tollsClient),
      ]);
      const sumTrips = activeTrips.length;
      const sumKm = activeTrips.reduce((s, t) => s + t.km, 0);
      const sumBill = activeTrips.reduce((s, t) => s + t.clientBilling, 0);
      const sumTolls = activeTrips.reduce((s, t) => s + t.tollsReimbursedByClient, 0);
      return {
        title: 'Faturamento por Cliente',
        subtitle: `Período: ${periodLabel}`,
        filename: 'faturamento_por_cliente',
        headers: ['Cliente', 'Viagens', 'KM Total', 'Frete Faturado', 'Pedágio Reembolsável', 'Total a Faturar'],
        rows,
        totalsRow: ['TOTAL GERAL', sumTrips, `${sumKm} km`, formatBRL(sumBill), formatBRL(sumTolls), formatBRL(sumBill + sumTolls)],
      };
    }

    case 'client_receivables': {
      const todayIso = getLocalIsoDate();
      const rows = invoices.map((inv) => {
        const statusLabel =
          inv.status === 'recebida'
            ? `Recebida (${inv.paidDate || '-'})`
            : inv.status === 'cancelada'
            ? 'Cancelada'
            : inv.dueDate < todayIso
            ? 'Vencida'
            : 'Em Aberto';
        return [
          inv.invoiceNumber,
          inv.clientName,
          inv.issueDate,
          inv.dueDate,
          inv.tripIds.length,
          formatBRL(inv.freightAmount),
          formatBRL(inv.reimbursableTollsAmount),
          formatBRL(inv.totalBilled),
          statusLabel,
        ];
      });
      const valid = invoices.filter((i) => i.status !== 'cancelada');
      return {
        title: 'Contas a Receber de Clientes (Faturas)',
        subtitle: `Período: ${periodLabel}`,
        filename: 'contas_a_receber_clientes',
        headers: ['Fatura', 'Cliente', 'Emissão', 'Vencimento', 'Viagens', 'Frete', 'Pedágio Reemb.', 'Total', 'Situação'],
        rows,
        totalsRow: [
          'TOTAL ATIVO',
          `${valid.length} faturas`,
          '-',
          '-',
          valid.reduce((s, i) => s + i.tripIds.length, 0),
          formatBRL(valid.reduce((s, i) => s + i.freightAmount, 0)),
          formatBRL(valid.reduce((s, i) => s + i.reimbursableTollsAmount, 0)),
          formatBRL(valid.reduce((s, i) => s + i.totalBilled, 0)),
          '-',
        ],
      };
    }

    case 'payments_by_driver': {
      const map = new Map<string, { count: number; km: number; totalAgg: number; pending: number; paid: number; tollAdv: number }>();
      for (const t of activeTrips) {
        const cur = map.get(t.driverName) || { count: 0, km: 0, totalAgg: 0, pending: 0, paid: 0, tollAdv: 0 };
        cur.count += 1;
        cur.km += t.km;
        cur.totalAgg += t.aggregatePayment;
        cur.tollAdv += t.tollsAdvancedByDriver;
        if (t.paymentStatus === 'pago') cur.paid += t.aggregatePayment + t.tollsAdvancedByDriver;
        else cur.pending += t.aggregatePayment + t.tollsAdvancedByDriver;
        map.set(t.driverName, cur);
      }
      const rows = Array.from(map.entries()).map(([driver, v]) => [
        driver,
        v.count,
        `${v.km} km`,
        formatBRL(v.totalAgg),
        formatBRL(v.tollAdv),
        formatBRL(v.pending),
        formatBRL(v.paid),
      ]);
      return {
        title: 'Pagamentos por Motorista',
        subtitle: `Período: ${periodLabel}`,
        filename: 'pagamentos_por_motorista',
        headers: ['Motorista', 'Viagens', 'KM Total', 'Valor Agregado', 'Pedágio Adiantado', 'A Pagar', 'Já Pago'],
        rows,
        totalsRow: [
          'TOTAL',
          activeTrips.length,
          `${activeTrips.reduce((s, t) => s + t.km, 0)} km`,
          formatBRL(activeTrips.reduce((s, t) => s + t.aggregatePayment, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.tollsAdvancedByDriver, 0)),
          formatBRL(activeTrips.filter((t) => t.paymentStatus === 'pendente').reduce((s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver, 0)),
          formatBRL(activeTrips.filter((t) => t.paymentStatus === 'pago').reduce((s, t) => s + t.aggregatePayment + t.tollsAdvancedByDriver, 0)),
        ],
      };
    }

    case 'commissions_by_agent': {
      const map = new Map<
        string,
        {
          name: string;
          info: string;
          routes: number;
          vanHr: number;
          vucMedio: number;
          total: number;
          pending: number;
          paid: number;
        }
      >();
      const agentLookup = new Map((params.agents ?? []).map((a) => [a.id, a]));
      for (const t of activeTrips) {
        const amt = roundCurrency(Number(t.agentCommissionAmount ?? 0));
        if (amt <= 0) continue;
        const key = t.agentId || t.agentName || 'avulso';
        const linked = t.agentId ? agentLookup.get(t.agentId) : undefined;
        const info = linked
          ? [linked.cpfMasked, linked.phonePreview].filter((x) => x && x !== 'Não informado').join(' · ') || '-'
          : '-';
        const cur = map.get(key) || {
          name: t.agentName || linked?.name || 'Comissão avulsa (sem vínculo)',
          info,
          routes: 0,
          vanHr: 0,
          vucMedio: 0,
          total: 0,
          pending: 0,
          paid: 0,
        };
        cur.routes += 1;
        const cat = t.vehicleCategory.toUpperCase();
        if (cat === 'VAN' || cat === 'HR') cur.vanHr += 1;
        else cur.vucMedio += 1;
        cur.total = roundCurrency(cur.total + amt);
        if (t.agentCommissionStatus === 'pago') cur.paid = roundCurrency(cur.paid + amt);
        else cur.pending = roundCurrency(cur.pending + amt);
        map.set(key, cur);
      }
      const commissionedTrips = activeTrips.filter((t) => Number(t.agentCommissionAmount ?? 0) > 0);
      const rows = Array.from(map.values()).map((v) => [
        v.name,
        v.info,
        v.routes,
        v.vanHr,
        v.vucMedio,
        formatBRL(v.total),
        formatBRL(v.pending),
        formatBRL(v.paid),
      ]);
      return {
        title: 'Comissões por Agenciador',
        subtitle: `Período: ${periodLabel}`,
        filename: 'comissoes_por_agenciador',
        headers: ['Agenciador', 'CPF / Telefone', 'Rotas', 'VAN/HR', 'VUC/MÉDIO', 'Comissão Total', 'A Pagar', 'Já Pago'],
        rows,
        totalsRow: [
          'TOTAL',
          '-',
          commissionedTrips.length,
          commissionedTrips.filter((t) => ['VAN', 'HR'].includes(t.vehicleCategory.toUpperCase())).length,
          commissionedTrips.filter((t) => !['VAN', 'HR'].includes(t.vehicleCategory.toUpperCase())).length,
          formatBRL(commissionedTrips.reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)),
          formatBRL(
            commissionedTrips
              .filter((t) => t.agentCommissionStatus !== 'pago')
              .reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)
          ),
          formatBRL(
            commissionedTrips
              .filter((t) => t.agentCommissionStatus === 'pago')
              .reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)
          ),
        ],
      };
    }

    case 'profit_by_trip': {
      const rows = activeTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        t.driverName,
        t.vehicleCategory,
        `${t.km} km`,
        formatBRL(t.clientBilling),
        formatBRL(t.aggregatePayment),
        formatBRL(t.grossProfit),
        formatBRL(Number(t.agentCommissionAmount ?? 0)),
        formatBRL(t.tollsTotal),
        formatBRL(t.netResult),
      ]);
      return {
        title: 'Lucro por Viagem',
        subtitle: `Período: ${periodLabel}`,
        filename: 'lucro_por_viagem',
        headers: ['Viagem', 'Data', 'Motorista', 'Veículo', 'KM', 'Faturamento', 'Agregado', 'Lucro Bruto', 'Comissão Agenc.', 'Pedágios', 'Lucro (Resultado Final)'],
        rows,
        totalsRow: [
          'TOTAL',
          '-',
          `${activeTrips.length} viagens`,
          '-',
          `${activeTrips.reduce((s, t) => s + t.km, 0)} km`,
          formatBRL(activeTrips.reduce((s, t) => s + t.clientBilling, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.aggregatePayment, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.grossProfit, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + Number(t.agentCommissionAmount ?? 0), 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.tollsTotal, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.netResult, 0)),
        ],
      };
    }

    case 'profit_by_vehicle': {
      const map = new Map<string, { count: number; km: number; billing: number; agg: number; gross: number; net: number }>();
      for (const t of activeTrips) {
        const cur = map.get(t.vehicleCategory) || { count: 0, km: 0, billing: 0, agg: 0, gross: 0, net: 0 };
        cur.count += 1;
        cur.km += t.km;
        cur.billing += t.clientBilling;
        cur.agg += t.aggregatePayment;
        cur.gross += t.grossProfit;
        cur.net += t.netResult;
        map.set(t.vehicleCategory, cur);
      }
      const rows = Array.from(map.entries()).map(([cat, v]) => [
        cat,
        v.count,
        `${v.km} km`,
        formatBRL(v.billing),
        formatBRL(v.agg),
        formatBRL(v.gross),
        formatBRL(v.net),
      ]);
      return {
        title: 'Lucro por Categoria de Veículo',
        subtitle: `Período: ${periodLabel}`,
        filename: 'lucro_por_veiculo',
        headers: ['Categoria', 'Viagens', 'KM Total', 'Faturamento', 'Agregados', 'Lucro Bruto', 'Lucro (Resultado Final)'],
        rows,
        totalsRow: [
          'TOTAL',
          activeTrips.length,
          `${activeTrips.reduce((s, t) => s + t.km, 0)} km`,
          formatBRL(activeTrips.reduce((s, t) => s + t.clientBilling, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.aggregatePayment, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.grossProfit, 0)),
          formatBRL(activeTrips.reduce((s, t) => s + t.netResult, 0)),
        ],
      };
    }

    case 'tolls_by_driver': {
      const map = new Map<string, { count: number; total: number; adv: number; client: number; company: number }>();
      for (const toll of tolls) {
        const name = toll.driverName || 'Não identificado';
        const cur = map.get(name) || { count: 0, total: 0, adv: 0, client: 0, company: 0 };
        cur.count += 1;
        cur.total += toll.amount;
        if (toll.reimbursementStatus === 'adiantado_motorista') cur.adv += toll.amount;
        if (toll.reimbursementStatus === 'reembolsavel_cliente') cur.client += toll.amount;
        if (toll.reimbursementStatus === 'pago_empresa') cur.company += toll.amount;
        map.set(name, cur);
      }
      const rows = Array.from(map.entries()).map(([driver, v]) => [
        driver,
        v.count,
        formatBRL(v.total),
        formatBRL(v.adv),
        formatBRL(v.client),
        formatBRL(v.company),
      ]);
      return {
        title: 'Pedágios por Motorista',
        subtitle: `Período: ${periodLabel}`,
        filename: 'pedagios_por_motorista',
        headers: ['Motorista', 'Qtd. Pedágios', 'Total Pedágios', 'Adiantado Motorista', 'Reembolsável Cliente', 'Pago Empresa'],
        rows,
        totalsRow: [
          'TOTAL',
          tolls.length,
          formatBRL(tolls.reduce((s, x) => s + x.amount, 0)),
          formatBRL(tolls.filter((x) => x.reimbursementStatus === 'adiantado_motorista').reduce((s, x) => s + x.amount, 0)),
          formatBRL(tolls.filter((x) => x.reimbursementStatus === 'reembolsavel_cliente').reduce((s, x) => s + x.amount, 0)),
          formatBRL(tolls.filter((x) => x.reimbursementStatus === 'pago_empresa').reduce((s, x) => s + x.amount, 0)),
        ],
      };
    }

    case 'tolls_by_period': {
      const rows = tolls.map((toll) => [
        toll.tollDate,
        toll.tripNumber || '-',
        toll.driverName || '-',
        toll.highway || '-',
        toll.plaza || '-',
        toll.tagOperator,
        REIMBURSEMENT_LABELS[toll.reimbursementStatus] || toll.reimbursementStatus,
        formatBRL(toll.amount),
      ]);
      return {
        title: 'Pedágios por Período',
        subtitle: `Período: ${periodLabel}`,
        filename: 'pedagios_por_periodo',
        headers: ['Data', 'Viagem', 'Motorista', 'Rodovia', 'Praça', 'Operadora', 'Situação', 'Valor'],
        rows,
        totalsRow: ['TOTAL', `${tolls.length} lançamentos`, '-', '-', '-', '-', '-', formatBRL(tolls.reduce((s, x) => s + x.amount, 0))],
      };
    }

    case 'mileage': {
      const map = new Map<string, { trips: number; km: number; avgKm: number }>();
      for (const t of activeTrips) {
        const key = `${t.driverName} (${t.vehicleCategory})`;
        const cur = map.get(key) || { trips: 0, km: 0, avgKm: 0 };
        cur.trips += 1;
        cur.km += t.km;
        cur.avgKm = Number((cur.km / cur.trips).toFixed(1));
        map.set(key, cur);
      }
      const rows = Array.from(map.entries()).map(([label, v]) => [
        label,
        v.trips,
        `${v.km} km`,
        `${v.avgKm} km`,
      ]);
      const totalKm = activeTrips.reduce((s, t) => s + t.km, 0);
      return {
        title: 'Relatório de Quilometragem',
        subtitle: `Período: ${periodLabel}`,
        filename: 'quilometragem',
        headers: ['Motorista / Veículo', 'Viagens', 'KM Total', 'Média por Viagem'],
        rows,
        totalsRow: [
          'TOTAL',
          activeTrips.length,
          `${totalKm} km`,
          activeTrips.length ? `${(totalKm / activeTrips.length).toFixed(1)} km` : '0 km',
        ],
      };
    }

    case 'monthly_summary': {
      const map = new Map<
        string,
        {
          trips: number;
          km: number;
          billing: number;
          agg: number;
          gross: number;
          tolls: number;
          expenses: number;
          agentComm: number;
          adjustments: number;
          net: number;
        }
      >();
      const ensureMonth = (m: string) => {
        const cur = map.get(m);
        if (cur) return cur;
        const fresh = {
          trips: 0,
          km: 0,
          billing: 0,
          agg: 0,
          gross: 0,
          tolls: 0,
          expenses: 0,
          agentComm: 0,
          adjustments: 0,
          net: 0,
        };
        map.set(m, fresh);
        return fresh;
      };
      for (const t of activeTrips) {
        const cur = ensureMonth(t.tripDate.slice(0, 7));
        cur.trips += 1;
        cur.km += t.km;
        cur.billing += t.clientBilling;
        cur.agg += t.aggregatePayment;
        cur.gross += t.grossProfit;
        cur.tolls += t.tollsTotal;
        cur.expenses += t.companyExpenses + t.tollsPaidByCompany;
        cur.agentComm += Number(t.agentCommissionAmount ?? 0);
        cur.net += t.netResult;
      }
      for (const p of payments) {
        if (p.status === 'estornado' || !p.adjustmentsAmount) continue;
        const cur = ensureMonth(p.paymentDate.slice(0, 7));
        cur.adjustments = roundCurrency(cur.adjustments - Number(p.adjustmentsAmount));
        cur.net = roundCurrency(cur.net - Number(p.adjustmentsAmount));
      }
      for (const ap of params.agentPayments ?? []) {
        if (ap.status === 'estornado' || !ap.adjustmentsAmount) continue;
        const cur = ensureMonth(ap.paymentDate.slice(0, 7));
        cur.adjustments = roundCurrency(cur.adjustments - Number(ap.adjustmentsAmount));
        cur.net = roundCurrency(cur.net - Number(ap.adjustmentsAmount));
      }
      for (const inv of invoices) {
        if (inv.status === 'cancelada' || !inv.adjustmentsAmount) continue;
        const cur = ensureMonth(inv.issueDate.slice(0, 7));
        cur.adjustments = roundCurrency(cur.adjustments + Number(inv.adjustmentsAmount));
        cur.net = roundCurrency(cur.net + Number(inv.adjustmentsAmount));
      }

      const monthValues = Array.from(map.values());
      const rows = Array.from(map.entries())
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([month, v]) => [
          month,
          v.trips,
          `${v.km} km`,
          formatBRL(v.billing),
          formatBRL(v.agg),
          formatBRL(v.gross),
          formatBRL(v.tolls),
          formatBRL(v.expenses),
          formatBRL(v.agentComm),
          formatBRL(v.adjustments),
          formatBRL(v.net),
        ]);
      return {
        title: 'Resumo Financeiro Mensal',
        subtitle: `Período: ${periodLabel}`,
        filename: 'resumo_financeiro_mensal',
        headers: [
          'Mês',
          'Viagens',
          'KM',
          'Faturamento',
          'Agregados',
          'Lucro Bruto',
          'Pedágios',
          'Despesas Emp.',
          'Agenciadores',
          'Ajustes Fech.',
          'Lucro (Resultado Final)',
        ],
        rows,
        totalsRow: [
          'TOTAL',
          activeTrips.length,
          `${activeTrips.reduce((s, t) => s + t.km, 0)} km`,
          formatBRL(monthValues.reduce((s, v) => s + v.billing, 0)),
          formatBRL(monthValues.reduce((s, v) => s + v.agg, 0)),
          formatBRL(monthValues.reduce((s, v) => s + v.gross, 0)),
          formatBRL(monthValues.reduce((s, v) => s + v.tolls, 0)),
          formatBRL(monthValues.reduce((s, v) => s + v.expenses, 0)),
          formatBRL(monthValues.reduce((s, v) => s + v.agentComm, 0)),
          formatBRL(roundCurrency(monthValues.reduce((s, v) => s + v.adjustments, 0))),
          formatBRL(roundCurrency(monthValues.reduce((s, v) => s + v.net, 0))),
        ],
      };
    }

    case 'cash_flow': {
      interface CashEvent {
        date: string;
        kind: 'Entrada' | 'Saída';
        description: string;
        inflow: number;
        outflow: number;
      }
      const events: CashEvent[] = [];

      for (const inv of invoices) {
        if (inv.status !== 'recebida') continue;
        events.push({
          date: inv.paidDate || inv.issueDate,
          kind: 'Entrada',
          description: `Recebimento Fatura ${inv.invoiceNumber} (${inv.clientName}) — ${inv.paymentMethod || 'Banco'}`,
          inflow: roundCurrency(inv.totalBilled),
          outflow: 0,
        });
      }

      for (const p of payments) {
        if (p.status === 'estornado') continue;
        events.push({
          date: p.paymentDate,
          kind: 'Saída',
          description: `Pagamento Motorista: ${p.driverName} (${p.tripIds.length} rota(s)) — ${p.paymentMethod}`,
          inflow: 0,
          outflow: roundCurrency(p.totalPaid),
        });
      }

      for (const ap of params.agentPayments ?? []) {
        if (ap.status === 'estornado') continue;
        events.push({
          date: ap.paymentDate,
          kind: 'Saída',
          description: `Comissão Agenciador: ${ap.agentName} (${ap.tripIds.length} rota(s)) — ${ap.paymentMethod}`,
          inflow: 0,
          outflow: roundCurrency(ap.totalPaid),
        });
      }

      for (const toll of tolls) {
        if (toll.reimbursementStatus !== 'pago_empresa') continue;
        events.push({
          date: toll.tollDate,
          kind: 'Saída',
          description: `Pedágio Empresa (${toll.tripNumber || toll.driverName || toll.tagOperator})`,
          inflow: 0,
          outflow: roundCurrency(toll.amount),
        });
      }

      for (const t of activeTrips) {
        if (t.companyExpenses <= 0) continue;
        events.push({
          date: t.tripDate,
          kind: 'Saída',
          description: `Despesa Operacional (${t.tripNumber} · ${t.driverName})`,
          inflow: 0,
          outflow: roundCurrency(t.companyExpenses),
        });
      }

      events.sort((a, b) => a.date.localeCompare(b.date));

      let runningBalance = 0;
      let totalInflow = 0;
      let totalOutflow = 0;
      const rows = events.map((ev) => {
        totalInflow = roundCurrency(totalInflow + ev.inflow);
        totalOutflow = roundCurrency(totalOutflow + ev.outflow);
        runningBalance = roundCurrency(runningBalance + ev.inflow - ev.outflow);
        return [
          ev.date,
          ev.kind,
          ev.description,
          ev.inflow > 0 ? formatBRL(ev.inflow) : '-',
          ev.outflow > 0 ? formatBRL(ev.outflow) : '-',
          formatBRL(runningBalance),
        ];
      });

      return {
        title: 'Fluxo de Caixa Real (Regime de Caixa)',
        subtitle: `Período: ${periodLabel} · Base: datas reais de recebimento e pagamento`,
        filename: 'fluxo_de_caixa_real',
        headers: ['Data', 'Tipo', 'Descrição', 'Entrada (+)', 'Saída (-)', 'Saldo Acumulado'],
        rows,
        totalsRow: [
          'SALDO CAIXA',
          `${events.length} mov.`,
          'Entradas efetivas menos Saídas pagas',
          formatBRL(totalInflow),
          formatBRL(totalOutflow),
          formatBRL(roundCurrency(totalInflow - totalOutflow)),
        ],
      };
    }

    case 'payment_statement': {
      const confirmed = payments.filter((p) => p.status !== 'estornado');
      const rows = payments.map((p) => [
        p.paymentDate,
        p.driverName,
        p.tripIds.length,
        p.paymentMethod,
        p.status === 'estornado' ? 'Estornado' : 'Confirmado',
        formatBRL(p.tripsAmount),
        formatBRL(p.tollReimbursementAmount),
        formatBRL(p.adjustmentsAmount),
        formatBRL(p.totalPaid),
        p.receiptRef || '-',
      ]);
      return {
        title: 'Demonstrativo de Pagamentos aos Agregados',
        subtitle: `Período: ${periodLabel}`,
        filename: 'demonstrativo_pagamentos',
        headers: [
          'Data',
          'Motorista',
          'Viagens',
          'Forma',
          'Situação',
          'Valor Viagens',
          'Reemb. Pedágios',
          'Ajustes',
          'Total Pago',
          'Comprovante',
        ],
        rows,
        totalsRow: [
          'TOTAL CONFIRMADO',
          `${confirmed.length} confirmada(s)`,
          confirmed.reduce((s, p) => s + p.tripIds.length, 0),
          '-',
          '-',
          formatBRL(roundCurrency(confirmed.reduce((s, p) => s + p.tripsAmount, 0))),
          formatBRL(roundCurrency(confirmed.reduce((s, p) => s + p.tollReimbursementAmount, 0))),
          formatBRL(roundCurrency(confirmed.reduce((s, p) => s + p.adjustmentsAmount, 0))),
          formatBRL(roundCurrency(confirmed.reduce((s, p) => s + p.totalPaid, 0))),
          '-',
        ],
      };
    }
  }
}

function sanitizeSpreadsheetCell(value: string | number): string | number {
  if (typeof value !== 'string') return value;
  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export async function exportReportToExcel(report: ReportTableData): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Relatório');
  ws.views = [{ state: 'frozen', ySplit: 4 }];

  ws.addRow([sanitizeSpreadsheetCell(`EL NATHAN TRANSPORTES — ${report.title}`)]);
  ws.addRow([sanitizeSpreadsheetCell(report.subtitle)]);
  ws.addRow([]);

  const safeHeaders = report.headers.map(sanitizeSpreadsheetCell);
  const headerRow = ws.addRow(safeHeaders);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' },
  };

  for (const row of report.rows) {
    ws.addRow(row.map(sanitizeSpreadsheetCell));
  }

  if (report.totalsRow) {
    const totalRow = ws.addRow(report.totalsRow.map(sanitizeSpreadsheetCell));
    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF1F5F9' },
    };
  }

  const allTableRows = [
    report.headers,
    ...report.rows,
    ...(report.totalsRow ? [report.totalsRow] : []),
  ];
  ws.columns.forEach((col, colIdx) => {
    let maxLen = 10;
    for (const r of allTableRows) {
      const cellStr = String(r[colIdx] ?? '');
      if (cellStr.length > maxLen) maxLen = cellStr.length;
    }
    col.width = Math.min(44, Math.max(12, maxLen + 4));
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${report.filename}_${getLocalIsoDate()}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportReportToPDF(report: ReportTableData): void {
  const doc = new jsPDF({ orientation: report.headers.length > 7 ? 'landscape' : 'portrait' });
  doc.setFontSize(14);
  doc.text('EL NATHAN INTELIGENTE — El Nathan Transportes', 14, 16);
  doc.setFontSize(11);
  doc.text(report.title, 14, 23);
  doc.setFontSize(9);
  doc.setTextColor(100);
  doc.text(`${report.subtitle} · Emitido em ${new Date().toLocaleDateString('pt-BR')}`, 14, 29);

  const body = report.totalsRow ? [...report.rows, report.totalsRow] : report.rows;

  autoTable(doc, {
    startY: 34,
    head: [report.headers],
    body,
    theme: 'striped',
    styles: { fontSize: 8, cellPadding: 2.5 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
    didParseCell: (data) => {
      const text = String(data.cell.raw ?? '');
      if (data.section === 'body' && (/^-?R\$\s/.test(text) || /^\d+(\.\d+)?\s?km$/.test(text))) {
        data.cell.styles.halign = 'right';
      }
      if (report.totalsRow && data.section === 'body' && data.row.index === body.length - 1) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = [241, 245, 249];
        data.cell.styles.textColor = [15, 23, 42];
      }
    },
    didDrawPage: (data) => {
      const pageSize = doc.internal.pageSize;
      const pageHeight = pageSize.getHeight();
      const pageWidth = pageSize.getWidth();
      doc.setFontSize(8);
      doc.setTextColor(130);
      doc.text(`Página ${data.pageNumber}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
    },
  });

  doc.save(`${report.filename}_${getLocalIsoDate()}.pdf`);
}
