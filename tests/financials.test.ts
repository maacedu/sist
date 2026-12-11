import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BONUS_CAMPAIGNS,
  OFFICIAL_PRICING_CONFIG,
  calculateTripFinancials,
  normalizeCategoryKey,
  resolveDefaultAgentCommission,
  resolveTripBonus,
  runMandatoryFinancialTests,
} from '../src/lib/pricing';
import {
  auditTripsAnomalies,
  computeClosingAdjustmentsImpact,
  computeReceivablesSummary,
} from '../src/lib/financials';
import type { AgentCommissionPayment, ClientInvoice, Payment, Trip } from '../src/types';

test('runMandatoryFinancialTests passes all official 4 vehicle categories and 1-500km boundaries', () => {
  const result = runMandatoryFinancialTests(OFFICIAL_PRICING_CONFIG);
  assert.equal(result.isCustomPricing, false);
  assert.equal(result.allPassed, true);
  assert.equal(result.boundaryTestsPassed, result.boundaryTestsTotal);
  assert.equal(result.mandatoryTests.length, 4);
});

test('normalizeCategoryKey normalizes 3/4 aliases to MÉDIO 3/4', () => {
  assert.equal(normalizeCategoryKey('3/4'), 'MÉDIO 3/4');
  assert.equal(normalizeCategoryKey('medio 3/4'), 'MÉDIO 3/4');
  assert.equal(normalizeCategoryKey('médio'), 'MÉDIO 3/4');
  assert.equal(normalizeCategoryKey(' van '), 'VAN');
});

test('resolveDefaultAgentCommission returns R$5 for VAN/HR and R$10 for VUC/MÉDIO 3/4', () => {
  assert.equal(resolveDefaultAgentCommission('VAN'), 5);
  assert.equal(resolveDefaultAgentCommission('HR'), 5);
  assert.equal(resolveDefaultAgentCommission('VUC'), 10);
  assert.equal(resolveDefaultAgentCommission('MÉDIO 3/4'), 10);
  assert.equal(resolveDefaultAgentCommission('3/4'), 10);
  assert.equal(resolveDefaultAgentCommission('VAN', { VAN: 7.5 }), 7.5);
});

test('bonus campaigns apply strictly inside active date window and neutralize profit impact', () => {
  const config = {
    ...OFFICIAL_PRICING_CONFIG,
    bonusCampaigns: DEFAULT_BONUS_CAMPAIGNS,
  };

  const inside = resolveTripBonus({ tripDate: '2026-12-09', pricingConfig: config });
  assert.equal(inside.clientBonusAmount, 100);
  assert.equal(inside.driverBonusAmount, 100);

  const endBoundary = resolveTripBonus({ tripDate: '2027-01-02', pricingConfig: config });
  assert.equal(endBoundary.clientBonusAmount, 100);
  assert.equal(endBoundary.driverBonusAmount, 100);

  const outside = resolveTripBonus({ tripDate: '2027-01-03', pricingConfig: config });
  assert.equal(outside.clientBonusAmount, 0);
  assert.equal(outside.driverBonusAmount, 0);

  const calc = calculateTripFinancials({
    km: 275,
    vehicleCategory: 'VAN',
    tripDate: '2026-12-15',
    pricingConfig: config,
    agentCommissionAmount: 5,
  });

  assert.equal(calc.baseClientBilling, 521);
  assert.equal(calc.clientBilling, 621);
  assert.equal(calc.baseAggregatePayment, 471);
  assert.equal(calc.aggregatePayment, 571);
  assert.equal(calc.grossProfit, 50);
  assert.equal(calc.netResult, 45);
});

test('driver extra payment, agent commission, and all 4 toll reimbursement rules calculate exact netResult', () => {
  const calc = calculateTripFinancials({
    km: 275,
    vehicleCategory: 'VUC',
    tripDate: '2026-11-10', // outside bonus window
    driverExtraPayment: 20,
    agentCommissionAmount: 10,
    companyExpenses: 15,
    tolls: [
      { amount: 30, reimbursementStatus: 'reembolsavel_cliente' },
      { amount: 12, reimbursementStatus: 'pago_empresa' },
      { amount: 18, reimbursementStatus: 'adiantado_motorista' },
      { amount: 9, reimbursementStatus: 'acerto_separado' },
    ],
  });

  assert.equal(calc.clientBilling, 638);
  assert.equal(calc.aggregatePayment, 548 + 20);
  assert.equal(calc.grossProfit, 638 - 568);
  assert.equal(calc.tollsTotal, 69);
  assert.equal(calc.tollsReimbursedByClient, 30);
  assert.equal(calc.tollsPaidByCompany, 12);
  assert.equal(calc.tollsAdvancedByDriver, 18);
  assert.equal(calc.tollsSeparateSettlement, 9);
  // netResult = grossProfit(70) - tollsPaidByCompany(12) - companyExpenses(15) - agentCommission(10) = 33
  assert.equal(calc.netResult, 33);
});

test('out of range km triggers error unless valid customOverride is provided', () => {
  const invalid = calculateTripFinancials({ km: 650, vehicleCategory: 'VAN' });
  assert.equal(invalid.outOfRange, true);
  assert.ok(invalid.errorMessage);

  const negotiated = calculateTripFinancials({
    km: 650,
    vehicleCategory: 'VAN',
    customOverride: { clientBilling: 1400, aggregatePayment: 1150 },
    agentCommissionAmount: 5,
  });
  assert.equal(negotiated.outOfRange, false);
  assert.equal(negotiated.customNegotiatedPricing, true);
  assert.equal(negotiated.grossProfit, 250);
  assert.equal(negotiated.netResult, 245);

  const negotiatedInsideRange = calculateTripFinancials({
    km: 275,
    vehicleCategory: 'VAN',
    tripDate: '2026-11-10',
    customOverride: { clientBilling: 600, aggregatePayment: 500 },
    agentCommissionAmount: 5,
  });
  assert.equal(negotiatedInsideRange.outOfRange, false);
  assert.equal(negotiatedInsideRange.customNegotiatedPricing, true);
  assert.equal(negotiatedInsideRange.baseClientBilling, 600);
  assert.equal(negotiatedInsideRange.baseAggregatePayment, 500);
  assert.equal(negotiatedInsideRange.netResult, 95);
});

test('decimal km rounds up with Math.ceil before matching pricing bracket', () => {
  const calc = calculateTripFinancials({
    km: 250.5,
    vehicleCategory: 'VAN',
    tripDate: '2026-11-10', // outside bonus window
  });
  assert.equal(calc.outOfRange, false);
  assert.equal(calc.km, 250.5);
  assert.equal(calc.clientBracketLabel, '251–300 km');
  assert.equal(calc.baseClientBilling, 521);
});

function makeMinimalTrip(overrides: Partial<Trip>): Trip {
  return {
    id: 'trp_1',
    ownerId: 'uid_1',
    authorizedUids: ['uid_1'],
    tripNumber: 'ELN-0001',
    tripDate: '2026-12-01',
    driverId: 'drv_1',
    driverName: 'João',
    vehicleCategory: 'VAN',
    vehiclePlate: 'ABC1D23',
    km: 275,
    clientBracketLabel: '251–300 km',
    aggregateBracketLabel: '251–300 km',
    clientBilling: 521,
    aggregatePayment: 471,
    grossProfit: 50,
    tollsTotal: 0,
    tollsReimbursedByClient: 0,
    tollsPaidByCompany: 0,
    tollsAdvancedByDriver: 0,
    tollsSeparateSettlement: 0,
    tollsCount: 0,
    companyExpenses: 0,
    netResult: 50,
    paymentStatus: 'pendente',
    pricingSnapshot: {
      tableVersion: 1,
      clientBracketId: 'cli_251_300',
      clientBracketLabel: '251–300 km',
      clientBilling: 521,
      aggregateBracketId: 'agg_251_300',
      aggregateBracketLabel: '251–300 km',
      aggregatePayment: 471,
      vehicleCategory: 'VAN',
      calculatedAtIso: '2026-12-01T10:00:00Z',
    },
    source: 'manual',
    ...overrides,
  };
}

test('computeReceivablesSummary classifies unbilled, open, overdue, and received totals consistently', () => {
  const trips: Trip[] = [
    makeMinimalTrip({
      id: 't_unbilled',
      clientBilling: 500,
      tollsReimbursedByClient: 20,
      clientBillingStatus: 'a_faturar',
    }),
    makeMinimalTrip({
      id: 't_canceled',
      clientBilling: 999,
      paymentStatus: 'cancelada',
    }),
  ];

  const invoices: ClientInvoice[] = [
    {
      id: 'inv_open',
      ownerId: 'uid_1',
      authorizedUids: ['uid_1'],
      invoiceNumber: 'FAT-0001',
      clientName: 'DHL',
      tripIds: ['t_inv_1'],
      freightAmount: 400,
      reimbursableTollsAmount: 0,
      adjustmentsAmount: 0,
      totalBilled: 400,
      issueDate: '2026-12-01',
      dueDate: '2026-12-20',
      status: 'aberta',
    },
    {
      id: 'inv_overdue',
      ownerId: 'uid_1',
      authorizedUids: ['uid_1'],
      invoiceNumber: 'FAT-0002',
      clientName: 'DHL',
      tripIds: ['t_inv_2'],
      freightAmount: 300,
      reimbursableTollsAmount: 0,
      adjustmentsAmount: -20,
      totalBilled: 280,
      issueDate: '2026-11-20',
      dueDate: '2026-12-05',
      status: 'aberta',
    },
    {
      id: 'inv_paid',
      ownerId: 'uid_1',
      authorizedUids: ['uid_1'],
      invoiceNumber: 'FAT-0003',
      clientName: 'DHL',
      tripIds: ['t_inv_3'],
      freightAmount: 800,
      reimbursableTollsAmount: 0,
      adjustmentsAmount: 0,
      totalBilled: 800,
      issueDate: '2026-11-15',
      dueDate: '2026-11-30',
      paidDate: '2026-11-29',
      status: 'recebida',
    },
  ];

  const res = computeReceivablesSummary(trips, invoices, '2026-12-10');
  assert.equal(res.unbilledTrips.length, 1);
  assert.equal(res.toBillAmount, 520);
  assert.equal(res.openOnTimeAmount, 400);
  assert.equal(res.overdueAmount, 280);
  assert.equal(res.receivedAmount, 800);
  assert.equal(res.totalPendingToReceive, 1200);
  assert.equal(res.totalReceivableBase, 2000);
  assert.equal(res.collectedPct, 40);
});

test('computeClosingAdjustmentsImpact aggregates driver, agent, and invoice adjustments ignoring reversed/canceled items', () => {
  const payments: Payment[] = [
    {
      id: 'pay_1',
      ownerId: 'u',
      authorizedUids: ['u'],
      driverId: 'd1',
      driverName: 'João',
      tripIds: ['t1'],
      tripsAmount: 471,
      tollReimbursementAmount: 0,
      adjustmentsAmount: 25,
      totalPaid: 496,
      paymentDate: '2026-12-10',
      paymentMethod: 'PIX',
      status: 'confirmado',
    },
    {
      id: 'pay_rev',
      ownerId: 'u',
      authorizedUids: ['u'],
      driverId: 'd1',
      driverName: 'João',
      tripIds: ['t2'],
      tripsAmount: 471,
      tollReimbursementAmount: 0,
      adjustmentsAmount: 999,
      totalPaid: 1470,
      paymentDate: '2026-12-10',
      paymentMethod: 'PIX',
      status: 'estornado',
    },
  ];

  const agentPayments: AgentCommissionPayment[] = [
    {
      id: 'ap_1',
      ownerId: 'u',
      authorizedUids: ['u'],
      agentId: 'a1',
      agentName: 'Marcos',
      tripIds: ['t1'],
      commissionsAmount: 5,
      adjustmentsAmount: -2,
      totalPaid: 3,
      paymentDate: '2026-12-10',
      paymentMethod: 'PIX',
      status: 'confirmado',
    },
  ];

  const invoices: ClientInvoice[] = [
    {
      id: 'inv_1',
      ownerId: 'u',
      authorizedUids: ['u'],
      invoiceNumber: 'FAT-01',
      clientName: 'DHL',
      tripIds: ['t1'],
      freightAmount: 521,
      reimbursableTollsAmount: 0,
      adjustmentsAmount: 40,
      totalBilled: 561,
      issueDate: '2026-12-10',
      dueDate: '2026-12-10',
      status: 'recebida',
    },
  ];

  const impact = computeClosingAdjustmentsImpact({
    payments,
    agentPayments,
    invoices,
  });

  assert.equal(impact.driverAdjustments, 25);
  assert.equal(impact.agentAdjustments, -2);
  assert.equal(impact.invoiceAdjustments, 40);
  // net = invoice(40) - driver(25) - agent(-2) = 17
  assert.equal(impact.netAdjustmentImpact, 17);
  assert.equal(impact.hasAnyAdjustment, true);
});

test('auditTripsAnomalies detects duplicates, zero/negative profit, and high toll ratio while ignoring canceled trips', () => {
  const cleanTrips: Trip[] = [
    makeMinimalTrip({
      id: 't_clean_1',
      tripNumber: 'ELN-0010',
      tripDate: '2026-12-08',
      km: 275,
      clientBilling: 521,
      tollsTotal: 35,
      netResult: 50,
    }),
    makeMinimalTrip({
      id: 't_clean_2',
      tripNumber: 'ELN-0011',
      tripDate: '2026-12-09',
      km: 275,
      clientBilling: 521,
      tollsTotal: 20,
      netResult: 50,
    }),
  ];
  assert.equal(auditTripsAnomalies(cleanTrips).length, 0);

  const anomalousTrips: Trip[] = [
    makeMinimalTrip({
      id: 't_dup_1',
      tripNumber: 'ELN-0020',
      tripDate: '2026-12-09',
      driverId: 'drv_1',
      vehiclePlate: 'ABC1D23',
      km: 180,
      netResult: 45,
    }),
    makeMinimalTrip({
      id: 't_dup_2',
      tripNumber: 'ELN-0021',
      tripDate: '2026-12-09',
      driverId: 'drv_1',
      vehiclePlate: 'abc1d23',
      km: 180,
      netResult: 45,
    }),
    makeMinimalTrip({
      id: 't_dup_canceled',
      tripNumber: 'ELN-0022',
      tripDate: '2026-12-09',
      driverId: 'drv_1',
      vehiclePlate: 'ABC1D23',
      km: 180,
      netResult: -10,
      paymentStatus: 'cancelada',
    }),
    makeMinimalTrip({
      id: 't_neg',
      tripNumber: 'ELN-0023',
      tripDate: '2026-12-07',
      driverId: 'drv_2',
      vehiclePlate: 'XYZ9K88',
      km: 95,
      netResult: -25,
    }),
    makeMinimalTrip({
      id: 't_toll',
      tripNumber: 'ELN-0024',
      tripDate: '2026-12-06',
      driverId: 'drv_3',
      vehiclePlate: 'QWE4R56',
      km: 150,
      clientBilling: 200,
      tollsTotal: 110,
      netResult: 20,
    }),
  ];

  const findings = auditTripsAnomalies(anomalousTrips);
  assert.equal(findings.length, 3);
  assert.ok(findings.some((f) => f.kind === 'duplicidade' && f.tripId === 't_dup_2' && f.severity === 'critical'));
  assert.ok(findings.some((f) => f.kind === 'lucro_negativo' && f.tripId === 't_neg' && f.severity === 'critical'));
  assert.ok(findings.some((f) => f.kind === 'pedagio_alto' && f.tripId === 't_toll' && f.severity === 'warning'));
});

