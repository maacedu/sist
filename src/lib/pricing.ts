// Motor de Cálculo Financeiro e Tabelas Oficiais — EL NATHAN INTELIGENTE

export type OfficialVehicleCategory = 'VAN' | 'HR' | 'VUC' | 'MÉDIO 3/4';

export type TollReimbursementStatus =
  | 'reembolsavel_cliente'
  | 'pago_empresa'
  | 'adiantado_motorista'
  | 'acerto_separado';

export interface PricingBracket {
  id: string;
  minKm: number;
  maxKm: number;
  label: string;
  rates: Record<string, number>;
}

export interface BonusCampaign {
  id: string;
  name: string;
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  clientBonusAmount: number; // Bonificação paga pelo cliente por rota
  driverBonusAmount: number; // Valor repassado ao motorista por rota
  clientId?: string; // Opcional: vazio = todas as rotas / todos os clientes
  clientName?: string;
  active: boolean;
}

export const DEFAULT_BONUS_CAMPAIGNS: BonusCampaign[] = [
  {
    id: 'bonus_natal_2026_2027',
    name: 'Bonificação Fim de Ano (Cliente → Motorista)',
    startDate: '2026-12-09',
    endDate: '2027-01-02',
    clientBonusAmount: 100,
    driverBonusAmount: 100,
    active: true,
  },
];

export interface OfficialPricingConfig {
  version: number;
  aggregateBrackets: PricingBracket[];
  clientBrackets: PricingBracket[];
  bonusCampaigns?: BonusCampaign[];
}

export const INITIAL_VEHICLE_CATEGORIES = [
  { code: 'VAN', label: 'VAN', description: 'Utilitário leve / Furgão', isOfficial: true, active: true },
  { code: 'HR', label: 'HR', description: 'Hyundai HR / Caminhonete baú', isOfficial: true, active: true },
  { code: 'VUC', label: 'VUC', description: 'Veículo Urbano de Carga', isOfficial: true, active: true },
  { code: 'MÉDIO 3/4', label: 'MÉDIO 3/4', description: 'Caminhão médio 3/4', isOfficial: true, active: true },
] as const;

// SEÇÃO 4: TABELA OFICIAL DE PAGAMENTO DOS AGREGADOS (VALORES EXATOS)
export const OFFICIAL_AGGREGATE_BRACKETS: PricingBracket[] = [
  { id: 'agg_1_25', minKm: 1, maxKm: 25, label: '1–25 km', rates: { VAN: 248, HR: 250, VUC: 372, 'MÉDIO 3/4': 509 } },
  { id: 'agg_26_50', minKm: 26, maxKm: 50, label: '26–50 km', rates: { VAN: 268, HR: 270, VUC: 383, 'MÉDIO 3/4': 521 } },
  { id: 'agg_51_75', minKm: 51, maxKm: 75, label: '51–75 km', rates: { VAN: 273, HR: 275, VUC: 400, 'MÉDIO 3/4': 525 } },
  { id: 'agg_76_100', minKm: 76, maxKm: 100, label: '76–100 km', rates: { VAN: 295, HR: 307, VUC: 409, 'MÉDIO 3/4': 558 } },
  { id: 'agg_101_150', minKm: 101, maxKm: 150, label: '101–150 km', rates: { VAN: 324, HR: 342, VUC: 445, 'MÉDIO 3/4': 563 } },
  { id: 'agg_151_200', minKm: 151, maxKm: 200, label: '151–200 km', rates: { VAN: 352, HR: 377, VUC: 489, 'MÉDIO 3/4': 668 } },
  { id: 'agg_201_250', minKm: 201, maxKm: 250, label: '201–250 km', rates: { VAN: 451, HR: 487, VUC: 568, 'MÉDIO 3/4': 823 } },
  { id: 'agg_251_300', minKm: 251, maxKm: 300, label: '251–300 km', rates: { VAN: 471, HR: 477, VUC: 548, 'MÉDIO 3/4': 843 } },
  { id: 'agg_301_350', minKm: 301, maxKm: 350, label: '301–350 km', rates: { VAN: 559, HR: 569, VUC: 640, 'MÉDIO 3/4': 1066 } },
  { id: 'agg_351_400', minKm: 351, maxKm: 400, label: '351–400 km', rates: { VAN: 579, HR: 589, VUC: 660, 'MÉDIO 3/4': 1086 } },
  { id: 'agg_401_450', minKm: 401, maxKm: 450, label: '401–450 km', rates: { VAN: 666, HR: 679, VUC: 748, 'MÉDIO 3/4': 1188 } },
  { id: 'agg_451_500', minKm: 451, maxKm: 500, label: '451–500 km', rates: { VAN: 686, HR: 699, VUC: 768, 'MÉDIO 3/4': 1208 } },
];

// SEÇÃO 5: TABELA OFICIAL DE FATURAMENTO DOS CLIENTES (VALORES EXATOS)
export const OFFICIAL_CLIENT_BRACKETS: PricingBracket[] = [
  { id: 'cli_1_50', minKm: 1, maxKm: 50, label: '1–50 km', rates: { VAN: 298, HR: 305, VUC: 443, 'MÉDIO 3/4': 581 } },
  { id: 'cli_51_100', minKm: 51, maxKm: 100, label: '51–100 km', rates: { VAN: 325, HR: 337, VUC: 469, 'MÉDIO 3/4': 618 } },
  { id: 'cli_101_150', minKm: 101, maxKm: 150, label: '101–150 km', rates: { VAN: 359, HR: 377, VUC: 505, 'MÉDIO 3/4': 623 } },
  { id: 'cli_151_200', minKm: 151, maxKm: 200, label: '151–200 km', rates: { VAN: 392, HR: 417, VUC: 549, 'MÉDIO 3/4': 728 } },
  { id: 'cli_201_250', minKm: 201, maxKm: 250, label: '201–250 km', rates: { VAN: 521, HR: 537, VUC: 638, 'MÉDIO 3/4': 933 } },
  { id: 'cli_251_300', minKm: 251, maxKm: 300, label: '251–300 km', rates: { VAN: 521, HR: 537, VUC: 638, 'MÉDIO 3/4': 933 } },
  { id: 'cli_301_350', minKm: 301, maxKm: 350, label: '301–350 km', rates: { VAN: 629, HR: 649, VUC: 750, 'MÉDIO 3/4': 1176 } },
  { id: 'cli_351_400', minKm: 351, maxKm: 400, label: '351–400 km', rates: { VAN: 629, HR: 649, VUC: 750, 'MÉDIO 3/4': 1176 } },
  { id: 'cli_401_450', minKm: 401, maxKm: 450, label: '401–450 km', rates: { VAN: 736, HR: 759, VUC: 858, 'MÉDIO 3/4': 1298 } },
  { id: 'cli_451_500', minKm: 451, maxKm: 500, label: '451–500 km', rates: { VAN: 736, HR: 759, VUC: 858, 'MÉDIO 3/4': 1298 } },
];

export const OFFICIAL_PRICING_CONFIG: OfficialPricingConfig = {
  version: 1,
  aggregateBrackets: OFFICIAL_AGGREGATE_BRACKETS,
  clientBrackets: OFFICIAL_CLIENT_BRACKETS,
};

export const DEFAULT_AGENT_COMMISSION_BY_CATEGORY: Record<string, number> = {
  VAN: 5,
  HR: 5,
  VUC: 10,
  'MÉDIO 3/4': 10,
};

export interface TollSummaryItem {
  amount: number;
  reimbursementStatus: TollReimbursementStatus;
}

export interface TripCalculationResult {
  km: number;
  vehicleCategory: string;
  clientBracket: PricingBracket | null;
  aggregateBracket: PricingBracket | null;
  clientBracketLabel: string;
  aggregateBracketLabel: string;
  baseClientBilling: number;
  clientBonusAmount: number;
  clientBilling: number;
  baseAggregatePayment: number;
  driverBonusAmount: number;
  driverExtraPayment: number;
  aggregatePayment: number;
  appliedBonusLabel?: string;
  grossProfit: number;
  tollsTotal: number;
  tollsReimbursedByClient: number;
  tollsPaidByCompany: number;
  tollsAdvancedByDriver: number;
  tollsSeparateSettlement: number;
  companyExpenses: number;
  agentCommissionAmount: number;
  netResult: number;
  pricingSnapshot: {
    tableVersion: number;
    clientBracketId: string;
    clientBracketLabel: string;
    clientBilling: number;
    aggregateBracketId: string;
    aggregateBracketLabel: string;
    aggregatePayment: number;
    vehicleCategory: string;
    calculatedAtIso: string;
  };
  outOfRange: boolean;
  customNegotiatedPricing: boolean;
  errorMessage?: string;
}

export function normalizeCategoryKey(category: string): string {
  const upper = category.trim().toUpperCase();
  if (upper === '3/4' || upper === 'MEDIO 3/4' || upper === 'MÉDIO 3/4' || upper === 'MEDIO' || upper === 'MÉDIO') {
    return 'MÉDIO 3/4';
  }
  return upper;
}

export function findBracketForKm(brackets: PricingBracket[], km: number): PricingBracket | null {
  if (!Number.isFinite(km) || km <= 0) return null;
  // Support fractional km by rounding or inclusive ceiling within bracket bounds:
  // e.g., 25.4 km -> if strictly between brackets, match Math.ceil(km) or floor?
  // Standard KM tables use integer boundaries; for e.g. 25 -> 1-25, 26 -> 26-50.
  const normalizedKm = Math.ceil(km);
  return brackets.find((b) => normalizedKm >= b.minKm && normalizedKm <= b.maxKm) ?? null;
}

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function resolveDefaultAgentCommission(
  vehicleCategory: string,
  customRates?: Record<string, number>
): number {
  const cat = normalizeCategoryKey(vehicleCategory);
  if (customRates) {
    for (const [k, val] of Object.entries(customRates)) {
      if (normalizeCategoryKey(k) === cat && Number.isFinite(Number(val))) {
        return Math.max(0, roundCurrency(Number(val)));
      }
    }
  }
  const fallback = DEFAULT_AGENT_COMMISSION_BY_CATEGORY[cat] ?? 0;
  return Math.max(0, roundCurrency(fallback));
}

export function resolveTripBonus(params: {
  tripDate?: string;
  clientId?: string;
  pricingConfig?: OfficialPricingConfig;
}): {
  clientBonusAmount: number;
  driverBonusAmount: number;
  matchedCampaigns: BonusCampaign[];
  label?: string;
} {
  const date = (params.tripDate ?? '').trim();
  const campaigns = params.pricingConfig?.bonusCampaigns ?? [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || campaigns.length === 0) {
    return { clientBonusAmount: 0, driverBonusAmount: 0, matchedCampaigns: [] };
  }

  const matched = campaigns.filter((c) => {
    if (!c.active) return false;
    if (!c.startDate || !c.endDate) return false;
    if (date < c.startDate || date > c.endDate) return false;
    if (c.clientId && c.clientId !== (params.clientId ?? '')) return false;
    return true;
  });

  if (matched.length === 0) {
    return { clientBonusAmount: 0, driverBonusAmount: 0, matchedCampaigns: [] };
  }

  const clientBonusAmount = roundCurrency(
    matched.reduce((s, c) => s + Math.max(0, Number(c.clientBonusAmount || 0)), 0)
  );
  const driverBonusAmount = roundCurrency(
    matched.reduce((s, c) => s + Math.max(0, Number(c.driverBonusAmount || 0)), 0)
  );
  const label = matched.map((c) => c.name).join(' + ');

  return { clientBonusAmount, driverBonusAmount, matchedCampaigns: matched, label };
}

export function calculateTripFinancials(params: {
  km: number;
  vehicleCategory: string;
  tripDate?: string;
  clientId?: string;
  tolls?: TollSummaryItem[];
  companyExpenses?: number;
  driverExtraPayment?: number;
  agentCommissionAmount?: number;
  bonusOverride?: { clientBonusAmount: number; driverBonusAmount: number; label?: string } | null;
  pricingConfig?: OfficialPricingConfig;
  customOverride?: { clientBilling: number; aggregatePayment: number } | null;
}): TripCalculationResult {
  const config = params.pricingConfig ?? OFFICIAL_PRICING_CONFIG;
  const cat = normalizeCategoryKey(params.vehicleCategory);
  const km = Number(params.km);
  const rawExpenses = Number(params.companyExpenses ?? 0);
  const companyExpenses = Math.max(0, Number.isFinite(rawExpenses) ? roundCurrency(rawExpenses) : 0);
  const rawExtraPay = Number(params.driverExtraPayment ?? 0);
  const driverExtraPayment = Math.max(0, Number.isFinite(rawExtraPay) ? roundCurrency(rawExtraPay) : 0);
  const rawAgentComm = Number(params.agentCommissionAmount ?? 0);
  const agentCommissionAmount = Math.max(
    0,
    Number.isFinite(rawAgentComm) ? roundCurrency(rawAgentComm) : 0
  );

  const clientBracket = findBracketForKm(config.clientBrackets, km);
  const aggregateBracket = findBracketForKm(config.aggregateBrackets, km);

  const tableClientBilling = clientBracket ? roundCurrency(Number(clientBracket.rates[cat] ?? 0)) : 0;
  const tableAggregatePayment = aggregateBracket ? roundCurrency(Number(aggregateBracket.rates[cat] ?? 0)) : 0;

  const isMissingFromTables =
    !clientBracket || !aggregateBracket || tableClientBilling <= 0 || tableAggregatePayment <= 0;

  const overrideClient = Number(params.customOverride?.clientBilling ?? 0);
  const overrideAgg = Number(params.customOverride?.aggregatePayment ?? 0);

  const canUseCustomOverride =
    Number.isFinite(km) &&
    km > 0 &&
    isMissingFromTables &&
    Boolean(params.customOverride) &&
    Number.isFinite(overrideClient) &&
    Number.isFinite(overrideAgg) &&
    overrideClient > 0 &&
    overrideAgg > 0;

  const resolvedBonus =
    params.bonusOverride === null
      ? { clientBonusAmount: 0, driverBonusAmount: 0, label: undefined }
      : params.bonusOverride !== undefined
      ? {
          clientBonusAmount: Math.max(0, roundCurrency(Number(params.bonusOverride.clientBonusAmount || 0))),
          driverBonusAmount: Math.max(0, roundCurrency(Number(params.bonusOverride.driverBonusAmount || 0))),
          label: params.bonusOverride.label,
        }
      : resolveTripBonus({
          tripDate: params.tripDate,
          clientId: params.clientId,
          pricingConfig: config,
        });

  const baseClientBilling = canUseCustomOverride
    ? roundCurrency(overrideClient)
    : tableClientBilling;
  const clientBonusAmount = resolvedBonus.clientBonusAmount;
  const clientBilling = roundCurrency(baseClientBilling + clientBonusAmount);

  const baseAggregatePayment = canUseCustomOverride
    ? roundCurrency(overrideAgg)
    : tableAggregatePayment;
  const driverBonusAmount = resolvedBonus.driverBonusAmount;
  const aggregatePayment = roundCurrency(
    baseAggregatePayment + driverBonusAmount + driverExtraPayment
  );
  const grossProfit = roundCurrency(clientBilling - aggregatePayment);

  const tolls = params.tolls ?? [];
  let tollsTotal = 0;
  let tollsReimbursedByClient = 0;
  let tollsPaidByCompany = 0;
  let tollsAdvancedByDriver = 0;
  let tollsSeparateSettlement = 0;

  for (const t of tolls) {
    const rawAmt = Number(t.amount || 0);
    const amt = Number.isFinite(rawAmt) && rawAmt > 0 ? roundCurrency(rawAmt) : 0;
    if (amt <= 0) continue;
    tollsTotal += amt;
    switch (t.reimbursementStatus) {
      case 'reembolsavel_cliente':
        tollsReimbursedByClient += amt;
        break;
      case 'pago_empresa':
        tollsPaidByCompany += amt;
        break;
      case 'adiantado_motorista':
        tollsAdvancedByDriver += amt;
        break;
      case 'acerto_separado':
        tollsSeparateSettlement += amt;
        break;
    }
  }

  tollsTotal = roundCurrency(tollsTotal);
  tollsReimbursedByClient = roundCurrency(tollsReimbursedByClient);
  tollsPaidByCompany = roundCurrency(tollsPaidByCompany);
  tollsAdvancedByDriver = roundCurrency(tollsAdvancedByDriver);
  tollsSeparateSettlement = roundCurrency(tollsSeparateSettlement);

  // Regra Seção 7:
  // Resultado após despesas = lucro bruto - despesas empresa - comissão do agenciador
  // (Pedágio pago pela empresa reduz o resultado; pedágio reembolsado pelo cliente ou acerto separado não reduz duas vezes)
  const netResult = roundCurrency(
    grossProfit - tollsPaidByCompany - companyExpenses - agentCommissionAmount
  );

  const maxConfiguredKm = Math.max(
    500,
    ...config.clientBrackets.map((b) => b.maxKm),
    ...config.aggregateBrackets.map((b) => b.maxKm)
  );

  const outOfRange = !canUseCustomOverride && isMissingFromTables;
  let errorMessage: string | undefined;
  if (!Number.isFinite(km) || km <= 0) {
    errorMessage = 'Quilometragem deve ser maior que zero.';
  } else if (outOfRange && km > maxConfiguredKm) {
    errorMessage = `Quilometragem (${km} km) acima da maior faixa cadastrada (${maxConfiguredKm} km). Informe um frete combinado abaixo ou adicione esta faixa em Administração > Tabelas.`;
  } else if (outOfRange && (!clientBracket || !aggregateBracket)) {
    errorMessage = 'Faixa de quilometragem não encontrada nas tabelas oficiais.';
  } else if (outOfRange && (tableClientBilling <= 0 || tableAggregatePayment <= 0)) {
    errorMessage = `Categoria "${cat}" não possui valor cadastrado nesta faixa. Cadastre o valor na tabela oficial no Admin ou use valor combinado.`;
  }

  const clientLabel = canUseCustomOverride
    ? `Combinado (${km} km)`
    : clientBracket?.label ?? 'Fora da faixa';
  const aggLabel = canUseCustomOverride
    ? `Combinado (${km} km)`
    : aggregateBracket?.label ?? 'Fora da faixa';

  return {
    km,
    vehicleCategory: cat,
    clientBracket,
    aggregateBracket,
    clientBracketLabel: clientLabel,
    aggregateBracketLabel: aggLabel,
    baseClientBilling,
    clientBonusAmount,
    clientBilling,
    baseAggregatePayment,
    driverBonusAmount,
    driverExtraPayment,
    aggregatePayment,
    appliedBonusLabel: resolvedBonus.label,
    grossProfit,
    tollsTotal,
    tollsReimbursedByClient,
    tollsPaidByCompany,
    tollsAdvancedByDriver,
    tollsSeparateSettlement,
    companyExpenses,
    agentCommissionAmount,
    netResult,
    pricingSnapshot: {
      tableVersion: config.version,
      clientBracketId: canUseCustomOverride ? 'custom_negotiated' : clientBracket?.id ?? 'custom',
      clientBracketLabel: clientLabel,
      clientBilling: baseClientBilling,
      aggregateBracketId: canUseCustomOverride ? 'custom_negotiated' : aggregateBracket?.id ?? 'custom',
      aggregateBracketLabel: aggLabel,
      aggregatePayment: baseAggregatePayment,
      vehicleCategory: cat,
      calculatedAtIso: new Date().toISOString(),
    },
    outOfRange,
    customNegotiatedPricing: canUseCustomOverride,
    errorMessage,
  };
}

export function formatBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(value);
}

export interface MandatoryTestCaseResult {
  id: string;
  name: string;
  category: string;
  km: number;
  expectedClient: number;
  expectedAggregate: number;
  expectedProfit: number;
  actualClient: number;
  actualAggregate: number;
  actualProfit: number;
  clientBracketLabel: string;
  aggregateBracketLabel: string;
  passed: boolean;
}

export function runMandatoryFinancialTests(config: OfficialPricingConfig = OFFICIAL_PRICING_CONFIG): {
  mandatoryTests: MandatoryTestCaseResult[];
  boundaryTestsPassed: number;
  boundaryTestsTotal: number;
  isCustomPricing: boolean;
  allPassed: boolean;
} {
  const isCustomPricing =
    JSON.stringify(config.aggregateBrackets) !== JSON.stringify(OFFICIAL_PRICING_CONFIG.aggregateBrackets) ||
    JSON.stringify(config.clientBrackets) !== JSON.stringify(OFFICIAL_PRICING_CONFIG.clientBrackets);

  const cases = [
    { id: 'T1', name: 'Teste 1 — VAN, 275 km', category: 'VAN', km: 275, expectedClient: 521, expectedAggregate: 471, expectedProfit: 50 },
    { id: 'T2', name: 'Teste 2 — HR, 275 km', category: 'HR', km: 275, expectedClient: 537, expectedAggregate: 477, expectedProfit: 60 },
    { id: 'T3', name: 'Teste 3 — VUC, 275 km', category: 'VUC', km: 275, expectedClient: 638, expectedAggregate: 548, expectedProfit: 90 },
    { id: 'T4', name: 'Teste 4 — MÉDIO 3/4, 325 km', category: 'MÉDIO 3/4', km: 325, expectedClient: 1176, expectedAggregate: 1066, expectedProfit: 110 },
  ];

  const mandatoryTests: MandatoryTestCaseResult[] = cases.map((c) => {
    const res = calculateTripFinancials({ km: c.km, vehicleCategory: c.category, pricingConfig: config });
    const profitConsistent =
      Math.abs(res.grossProfit - roundCurrency(res.clientBilling - res.aggregatePayment)) < 0.01;
    const passed = isCustomPricing
      ? !res.outOfRange && res.clientBilling > 0 && res.aggregatePayment > 0 && profitConsistent
      : res.clientBilling === c.expectedClient &&
        res.aggregatePayment === c.expectedAggregate &&
        res.grossProfit === c.expectedProfit;
    return {
      ...c,
      actualClient: res.clientBilling,
      actualAggregate: res.aggregatePayment,
      actualProfit: res.grossProfit,
      clientBracketLabel: res.clientBracketLabel,
      aggregateBracketLabel: res.aggregateBracketLabel,
      passed,
    };
  });

  // Boundary tests across all 1-500 km limits
  const boundaryKms = [1, 25, 26, 50, 51, 75, 76, 100, 101, 150, 151, 200, 201, 250, 251, 300, 301, 350, 351, 400, 401, 450, 451, 500];
  const categories = ['VAN', 'HR', 'VUC', 'MÉDIO 3/4'];
  let boundaryTestsPassed = 0;
  let boundaryTestsTotal = 0;

  for (const km of boundaryKms) {
    for (const cat of categories) {
      boundaryTestsTotal++;
      const r = calculateTripFinancials({ km, vehicleCategory: cat, pricingConfig: config });
      const profitOk =
        Math.abs(r.grossProfit - roundCurrency(r.clientBilling - r.aggregatePayment)) < 0.01;
      if (!r.outOfRange && r.clientBilling > 0 && r.aggregatePayment > 0 && profitOk) {
        boundaryTestsPassed++;
      }
    }
  }

  return {
    mandatoryTests,
    boundaryTestsPassed,
    boundaryTestsTotal,
    isCustomPricing,
    allPassed: mandatoryTests.every((t) => t.passed) && boundaryTestsPassed === boundaryTestsTotal,
  };
}
