import React, { useMemo, useState } from 'react';
import { FileSpreadsheet, FileText, RotateCcw } from 'lucide-react';
import {
  buildReportData,
  exportReportToExcel,
  exportReportToPDF,
  type ReportType,
} from '../lib/reports';
import type { Agent, AgentCommissionPayment, ClientInvoice, Payment, Toll, Trip } from '../types';

interface ReportsViewProps {
  trips: Trip[];
  tolls: Toll[];
  payments: Payment[];
  invoices?: ClientInvoice[];
  agents?: Agent[];
  agentPayments?: AgentCommissionPayment[];
}

const REPORT_OPTIONS: Array<{ id: ReportType; label: string; description: string }> = [
  { id: 'billing_by_client', label: 'Faturamento por Cliente', description: 'Totais faturados e pedágios reembolsáveis por embarcador.' },
  { id: 'client_receivables', label: 'Contas a Receber (Faturas)', description: 'Faturas emitidas, vencimentos e recebimentos de clientes.' },
  { id: 'cash_flow', label: 'Fluxo de Caixa Real', description: 'Regime de caixa: recebimentos efetivos vs. pagamentos e despesas.' },
  { id: 'payments_by_driver', label: 'Pagamentos por Motorista', description: 'Valores a pagar e já pagos por motorista agregado.' },
  { id: 'commissions_by_agent', label: 'Comissões por Agenciador', description: 'Rotas agenciadas (VAN/HR vs VUC/MÉDIO), saldo a receber e pago.' },
  { id: 'profit_by_trip', label: 'Lucro por Viagem', description: 'Detalhamento completo de faturamento, agregado, comissão, lucro e pedágios.' },
  { id: 'profit_by_vehicle', label: 'Lucro por Veículo', description: 'Desempenho consolidado por categoria (VAN, HR, VUC, MÉDIO 3/4).' },
  { id: 'tolls_by_driver', label: 'Pedágios por Motorista', description: 'Totais de pedágio adiantados, reembolsáveis e pagos pela empresa.' },
  { id: 'tolls_by_period', label: 'Pedágios por Período', description: 'Extrato detalhado de praças, rodovias e operadoras de tag.' },
  { id: 'mileage', label: 'Quilometragem', description: 'Quilometragem acumulada e média por viagem.' },
  { id: 'monthly_summary', label: 'Resumo Financeiro Mensal', description: 'Fechamento consolidado mês a mês com ajustes.' },
  { id: 'payment_statement', label: 'Demonstrativo de Pagamentos', description: 'Histórico de liquidações e comprovantes emitidos.' },
];

export const ReportsView: React.FC<ReportsViewProps> = ({
  trips,
  tolls,
  payments,
  invoices = [],
  agents = [],
  agentPayments = [],
}) => {
  const [selectedReport, setSelectedReport] = useState<ReportType>('profit_by_trip');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const filteredTrips = useMemo(() => {
    return trips.filter((t) => {
      if (dateFrom && t.tripDate < dateFrom) return false;
      if (dateTo && t.tripDate > dateTo) return false;
      return true;
    });
  }, [trips, dateFrom, dateTo]);

  const canceledTripIds = useMemo(() => {
    return new Set(trips.filter((t) => t.paymentStatus === 'cancelada').map((t) => t.id));
  }, [trips]);

  const filteredTolls = useMemo(() => {
    return tolls.filter((t) => {
      if (canceledTripIds.has(t.tripId)) return false;
      if (dateFrom && t.tollDate < dateFrom) return false;
      if (dateTo && t.tollDate > dateTo) return false;
      return true;
    });
  }, [tolls, canceledTripIds, dateFrom, dateTo]);

  const filteredPayments = useMemo(() => {
    return payments.filter((p) => {
      if (dateFrom && p.paymentDate < dateFrom) return false;
      if (dateTo && p.paymentDate > dateTo) return false;
      return true;
    });
  }, [payments, dateFrom, dateTo]);

  const filteredAgentPayments = useMemo(() => {
    return agentPayments.filter((ap) => {
      if (dateFrom && ap.paymentDate < dateFrom) return false;
      if (dateTo && ap.paymentDate > dateTo) return false;
      return true;
    });
  }, [agentPayments, dateFrom, dateTo]);

  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      const refDate =
        selectedReport === 'cash_flow' ? inv.paidDate || inv.issueDate : inv.issueDate;
      if (dateFrom && refDate < dateFrom) return false;
      if (dateTo && refDate > dateTo) return false;
      return true;
    });
  }, [invoices, dateFrom, dateTo, selectedReport]);

  const periodLabel = useMemo(() => {
    if (dateFrom && dateTo) return `${dateFrom} a ${dateTo}`;
    if (dateFrom) return `A partir de ${dateFrom}`;
    if (dateTo) return `Até ${dateTo}`;
    return 'Todo o histórico';
  }, [dateFrom, dateTo]);

  const reportData = useMemo(
    () =>
      buildReportData(selectedReport, {
        trips: filteredTrips,
        tolls: filteredTolls,
        payments: filteredPayments,
        invoices: filteredInvoices,
        agents,
        agentPayments: filteredAgentPayments,
        periodLabel,
      }),
    [
      selectedReport,
      filteredTrips,
      filteredTolls,
      filteredPayments,
      filteredInvoices,
      agents,
      filteredAgentPayments,
      periodLabel,
    ]
  );

  return (
    <div className="space-y-6">
      <section className="ios-card p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                Data Inicial
              </label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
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
                onChange={(e) => setDateTo(e.target.value)}
                className="ios-input mt-1 py-2 font-mono text-xs"
              />
            </div>
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                className="ios-btn-secondary py-2"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Limpar
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => exportReportToExcel(reportData)}
              className="ios-btn-secondary text-[#15803D] dark:text-[#30D158]"
            >
              <FileSpreadsheet className="h-4 w-4" />
              Exportar Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => exportReportToPDF(reportData)}
              className="ios-btn-primary"
            >
              <FileText className="h-4 w-4" />
              Exportar PDF
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {REPORT_OPTIONS.map((opt) => {
            const active = selectedReport === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSelectedReport(opt.id)}
                className={`rounded-[14px] p-3.5 text-left transition-all ${
                  active
                    ? 'bg-[#007AFF]/12 ring-1 ring-[#007AFF]/40 dark:bg-[#0A84FF]/20 dark:ring-[#0A84FF]/50'
                    : 'bg-[#F2F2F7] hover:bg-[#E5E5EA] dark:bg-[#2C2C2E] dark:hover:bg-[#3A3A3C]'
                }`}
              >
                <p
                  className={`text-xs font-bold ${
                    active ? 'text-[#007AFF] dark:text-[#0A84FF]' : 'text-[#1D1D1F] dark:text-white'
                  }`}
                >
                  {opt.label}
                </p>
                <p className="mt-0.5 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                  {opt.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Live Preview Table */}
      <section className="ios-card overflow-hidden">
        <div className="border-b border-black/[0.06] px-6 py-4 dark:border-white/[0.08]">
          <h3 className="font-display text-base font-bold text-[#1D1D1F] dark:text-white">
            {reportData.title}
          </h3>
          <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">{reportData.subtitle}</p>
        </div>

        {reportData.rows.length === 0 ? (
          <p className="px-6 py-12 text-center text-sm text-[#8E8E93]">
            Nenhum dado disponível para este relatório no período selecionado.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-black/[0.06] bg-[#F2F2F7]/70 font-semibold text-[#636366] dark:border-white/[0.08] dark:bg-[#2C2C2E]/60 dark:text-[#AEAEB2]">
                  {reportData.headers.map((h) => (
                    <th key={h} className="px-4 py-3 whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                {reportData.rows.map((row, idx) => (
                  <tr
                    key={idx}
                    className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                  >
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="px-4 py-2.5 font-mono whitespace-nowrap">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
                {reportData.totalsRow && (
                  <tr className="bg-[#F2F2F7] font-bold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white">
                    {reportData.totalsRow.map((cell, cIdx) => (
                      <td key={cIdx} className="px-4 py-3 font-mono whitespace-nowrap">
                        {cell}
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
