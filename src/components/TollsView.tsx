import React, { useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { getLocalIsoDate } from '../lib/date';
import { formatBRL, type TollReimbursementStatus } from '../lib/pricing';
import {
  addOrUpdateTollAndSyncTrip,
  batchAddTollsAndSyncTrips,
  deleteTollAndSyncTrip,
} from '../lib/dataService';
import {
  downloadCsvTemplate,
  extractLocalTollCsvRows,
  parseSpreadsheetFile,
} from '../lib/importers';
import type {
  AppSessionUser,
  ExtractedTollCandidate,
  Toll,
  TollPaidBy,
  TollPaymentMethod,
  TollTagOperator,
  Trip,
} from '../types';

interface TollsViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  tolls: Toll[];
  trips: Trip[];
  canEdit: boolean;
  onNotify: (msg: string) => void;
}

const REIMB_LABEL: Record<TollReimbursementStatus, string> = {
  reembolsavel_cliente: 'Reembolsado pelo Cliente',
  pago_empresa: 'Pago pela Empresa',
  adiantado_motorista: 'Adiantado pelo Motorista',
  acerto_separado: 'Acerto Separado',
};

export const TollsView: React.FC<TollsViewProps> = ({
  user,
  authorizedUids,
  tolls,
  trips,
  canEdit,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [operatorFilter, setOperatorFilter] = useState('');
  const [reimbFilter, setReimbFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingToll, setEditingToll] = useState<Toll | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [form, setForm] = useState({
    tripId: '',
    amount: 0,
    highway: '',
    plaza: '',
    tollDate: getLocalIsoDate(),
    paidBy: 'empresa' as TollPaidBy,
    paymentMethod: 'tag' as TollPaymentMethod,
    tagOperator: 'Sem Parar' as TollTagOperator,
    reimbursementStatus: 'reembolsavel_cliente' as TollReimbursementStatus,
    receiptRef: '',
    notes: '',
  });

  // Import CSV / AI Photo Receipt state
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importParsing, setImportParsing] = useState(false);
  const [importSaving, setImportSaving] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ExtractedTollCandidate[]>([]);
  const [importPaidBy, setImportPaidBy] = useState<TollPaidBy>('empresa');
  const [importMethod, setImportMethod] = useState<TollPaymentMethod>('tag');
  const [importReimb, setImportReimb] = useState<TollReimbursementStatus>('reembolsavel_cliente');
  const csvFileRef = useRef<HTMLInputElement | null>(null);
  const imgFileRef = useRef<HTMLInputElement | null>(null);

  useEscapeKey(modalOpen, () => {
    if (!saving) setModalOpen(false);
  });
  useEscapeKey(importModalOpen, () => {
    if (!importSaving) setImportModalOpen(false);
  });

  const filteredTolls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tolls.filter((t) => {
      if (operatorFilter && t.tagOperator !== operatorFilter) return false;
      if (reimbFilter && t.reimbursementStatus !== reimbFilter) return false;
      if (dateFrom && t.tollDate < dateFrom) return false;
      if (dateTo && t.tollDate > dateTo) return false;
      if (!q) return true;
      return (
        (t.tripNumber ?? '').toLowerCase().includes(q) ||
        (t.driverName ?? '').toLowerCase().includes(q) ||
        (t.highway ?? '').toLowerCase().includes(q) ||
        (t.plaza ?? '').toLowerCase().includes(q) ||
        (t.receiptRef ?? '').toLowerCase().includes(q)
      );
    });
  }, [tolls, search, dateFrom, dateTo, operatorFilter, reimbFilter]);

  const summary = useMemo(() => {
    return {
      total: filteredTolls.reduce((s, t) => s + t.amount, 0),
      client: filteredTolls
        .filter((t) => t.reimbursementStatus === 'reembolsavel_cliente')
        .reduce((s, t) => s + t.amount, 0),
      driverAdv: filteredTolls
        .filter((t) => t.reimbursementStatus === 'adiantado_motorista')
        .reduce((s, t) => s + t.amount, 0),
      company: filteredTolls
        .filter((t) => t.reimbursementStatus === 'pago_empresa')
        .reduce((s, t) => s + t.amount, 0),
    };
  }, [filteredTolls]);

  const isTripLockedForTolls = (trip?: Trip) =>
    !trip ||
    trip.paymentStatus === 'cancelada' ||
    trip.paymentStatus === 'pago' ||
    Boolean(trip.paymentId) ||
    trip.clientBillingStatus === 'faturado' ||
    trip.clientBillingStatus === 'recebido' ||
    Boolean(trip.clientInvoiceId);

  const tripById = useMemo(() => new Map(trips.map((t) => [t.id, t])), [trips]);

  const unlockedTrips = useMemo(
    () => trips.filter((t) => !isTripLockedForTolls(t)),
    [trips]
  );

  const openCreate = () => {
    setErrorMsg(null);
    setEditingToll(null);
    const defaultTrip = unlockedTrips[0];
    if (!defaultTrip) {
      onNotify(
        'Não há viagens em aberto (pendentes e não faturadas) para vincular novos pedágios.'
      );
      return;
    }
    setForm({
      tripId: defaultTrip.id,
      amount: 0,
      highway: '',
      plaza: '',
      tollDate: defaultTrip.tripDate ?? getLocalIsoDate(),
      paidBy: 'empresa',
      paymentMethod: 'tag',
      tagOperator: 'Sem Parar',
      reimbursementStatus: 'reembolsavel_cliente',
      receiptRef: '',
      notes: '',
    });
    setModalOpen(true);
  };

  const openEdit = (toll: Toll) => {
    setErrorMsg(null);
    setEditingToll(toll);
    setForm({
      tripId: toll.tripId,
      amount: toll.amount,
      highway: toll.highway || '',
      plaza: toll.plaza || '',
      tollDate: toll.tollDate,
      paidBy: toll.paidBy,
      paymentMethod: toll.paymentMethod,
      tagOperator: toll.tagOperator,
      reimbursementStatus: toll.reimbursementStatus,
      receiptRef: toll.receiptRef || '',
      notes: toll.notes || '',
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trip = trips.find((t) => t.id === form.tripId);
    if (!trip) {
      setErrorMsg('Selecione uma viagem válida.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const tripTolls = tolls.filter((t) => t.tripId === trip.id);
      await addOrUpdateTollAndSyncTrip({
        user,
        authorizedUids,
        trip,
        existingToll: editingToll ?? undefined,
        allTollsForTrip: tripTolls,
        tollInput: {
          amount: Number(form.amount),
          highway: form.highway,
          plaza: form.plaza,
          tollDate: form.tollDate,
          paidBy: form.paidBy,
          paymentMethod: form.paymentMethod,
          tagOperator: form.tagOperator,
          reimbursementStatus: form.reimbursementStatus,
          receiptRef: form.receiptRef,
          notes: form.notes,
        },
      });
      onNotify(
        editingToll
          ? `Pedágio atualizado na viagem ${trip.tripNumber}.`
          : `Pedágio adicionado à viagem ${trip.tripNumber}.`
      );
      setModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar pedágio.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (toll: Toll) => {
    const trip = trips.find((t) => t.id === toll.tripId);
    if (!trip) return;
    const tripTolls = tolls.filter((t) => t.tripId === trip.id);
    setDeletingId(toll.id);
    try {
      await deleteTollAndSyncTrip({
        user,
        authorizedUids,
        toll,
        trip,
        allTollsForTrip: tripTolls,
      });
      setConfirmDeleteId(null);
      onNotify(`Pedágio removido da viagem ${trip.tripNumber}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao remover pedágio.');
    } finally {
      setDeletingId(null);
    }
  };

  const hasFilters = Boolean(search || dateFrom || dateTo || operatorFilter || reimbFilter);

  const matchTripForToll = (plate: string, tollDate: string): string => {
    const pool = unlockedTrips;
    if (pool.length === 0) return '';
    const cleanPlate = plate.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleanPlate) {
      const exactPlateAndDate = pool.find(
        (t) => t.vehiclePlate.toUpperCase().replace(/[^A-Z0-9]/g, '') === cleanPlate && t.tripDate === tollDate
      );
      if (exactPlateAndDate) return exactPlateAndDate.id;
      const exactPlate = pool.find(
        (t) => t.vehiclePlate.toUpperCase().replace(/[^A-Z0-9]/g, '') === cleanPlate
      );
      if (exactPlate) return exactPlate.id;
    }
    const sameDate = pool.filter((t) => t.tripDate === tollDate);
    if (sameDate.length === 1) return sameDate[0].id;
    return '';
  };

  const openImportModal = () => {
    setImportError(null);
    setImportSummary(null);
    setCandidates([]);
    setImportPaidBy('empresa');
    setImportMethod('tag');
    setImportReimb('reembolsavel_cliente');
    setImportModalOpen(true);
  };

  const toCandidates = (
    rawItems: Array<{
      amount: number;
      tollDate: string;
      highway: string;
      plaza: string;
      tagOperator: TollTagOperator;
      vehiclePlate: string;
      receiptRef: string;
    }>
  ): ExtractedTollCandidate[] =>
    rawItems.map((it, idx) => {
      const matchedTripId = matchTripForToll(it.vehiclePlate, it.tollDate);
      return {
        tempId: `imp_${Date.now()}_${idx}`,
        amount: it.amount,
        tollDate: it.tollDate,
        highway: it.highway,
        plaza: it.plaza,
        tagOperator: it.tagOperator,
        vehiclePlate: it.vehiclePlate,
        receiptRef: it.receiptRef,
        matchedTripId,
        selected: Boolean(matchedTripId),
      };
    });

  const callAiTollParser = async (payload: { imageBase64?: string; mimeType?: string; rawText?: string }) => {
    const token = await user.getIdToken();
    const res = await fetch('/api/ai/parse-toll-receipt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...payload,
        todayDate: getLocalIsoDate(),
      }),
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();
    if (!contentType.includes('application/json')) {
      throw new Error(
        'Leitura de comprovante por IA indisponível neste modo sem servidor ativo. Importe via CSV/Excel ou cadastre manualmente.'
      );
    }
    const data = rawText ? JSON.parse(rawText) : {};
    if (!res.ok) {
      throw new Error(data.error || 'Falha ao analisar o arquivo com IA.');
    }
    return data as {
      summary: string;
      items: Array<{
        amount: number;
        tollDate: string;
        highway: string;
        plaza: string;
        tagOperator: TollTagOperator;
        vehiclePlate: string;
        receiptRef: string;
      }>;
    };
  };

  const handleTollSpreadsheetUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportParsing(true);
    setImportError(null);
    setImportSummary(null);
    try {
      const todayIso = getLocalIsoDate();
      const parsed = await parseSpreadsheetFile(file);
      const localItems = extractLocalTollCsvRows(parsed.rows, todayIso);

      if (localItems.length > 0) {
        setCandidates(toCandidates(localItems));
        setImportSummary(
          `${localItems.length} lançamento(s) extraído(s) da planilha "${file.name}". Confira os vínculos antes de salvar.`
        );
      } else if (!file.name.toLowerCase().endsWith('.xlsx')) {
        const rawText = await file.text();
        const aiResult = await callAiTollParser({ rawText });
        setCandidates(toCandidates(aiResult.items));
        setImportSummary(aiResult.summary);
        if (aiResult.items.length === 0) {
          setImportError('Nenhum valor de pedágio encontrado no arquivo. Baixe o modelo CSV ou envie um print/foto.');
        }
      } else {
        setImportError('Não foi possível identificar colunas de valor e data nesta planilha. Use o modelo CSV.');
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Erro ao ler o arquivo.');
    } finally {
      setImportParsing(false);
    }
  };

  const handleTollImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportParsing(true);
    setImportError(null);
    setImportSummary(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? '');
          const idx = result.indexOf(',');
          resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = () => reject(new Error('Erro ao ler a imagem selecionada.'));
        reader.readAsDataURL(file);
      });

      const aiResult = await callAiTollParser({
        imageBase64: base64,
        mimeType: file.type || 'image/jpeg',
      });
      setCandidates(toCandidates(aiResult.items));
      setImportSummary(aiResult.summary);
      if (aiResult.items.length === 0) {
        setImportError('A IA não encontrou valores de pedágio legíveis na imagem.');
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Erro ao analisar comprovante.');
    } finally {
      setImportParsing(false);
    }
  };

  const handleConfirmImportTolls = async () => {
    const selected = candidates.filter((c) => c.selected && c.matchedTripId && c.amount > 0);
    if (selected.length === 0) {
      setImportError('Selecione ao menos um lançamento vinculado a uma viagem.');
      return;
    }

    setImportSaving(true);
    setImportError(null);
    try {
      const { importedCount, updatedTripsCount } = await batchAddTollsAndSyncTrips({
        user,
        authorizedUids,
        trips,
        existingTolls: tolls,
        items: selected.map((item) => ({
          tripId: item.matchedTripId,
          amount: item.amount,
          highway: item.highway,
          plaza: item.plaza,
          tollDate: item.tollDate,
          paidBy: importPaidBy,
          paymentMethod: importMethod,
          tagOperator: item.tagOperator,
          reimbursementStatus: importReimb,
          receiptRef: item.receiptRef,
          notes: item.vehiclePlate ? `Importado (Placa ${item.vehiclePlate})` : 'Importado de extrato',
        })),
      });

      onNotify(
        `${importedCount} pedágio(s) importado(s) e sincronizado(s) em ${updatedTripsCount} viagem(ns).`
      );
      setImportModalOpen(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Erro ao salvar pedágios importados.');
    } finally {
      setImportSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="ios-card p-4">
          <p className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
            Total de Pedágios
          </p>
          <p className="mt-1.5 font-mono text-xl font-bold text-[#1D1D1F] dark:text-white">
            {formatBRL(summary.total)}
          </p>
        </div>
        <div className="ios-card p-4">
          <p className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
            Reembolsado pelo Cliente
          </p>
          <p className="mt-1.5 font-mono text-xl font-bold text-[#007AFF] dark:text-[#0A84FF]">
            {formatBRL(summary.client)}
          </p>
        </div>
        <div className="ios-card p-4">
          <p className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
            Adiantado pelo Motorista
          </p>
          <p className="mt-1.5 font-mono text-xl font-bold text-[#B45309] dark:text-[#FF9F0A]">
            {formatBRL(summary.driverAdv)}
          </p>
        </div>
        <div className="ios-card p-4">
          <p className="text-xs font-medium text-[#636366] dark:text-[#AEAEB2]">
            Pago pela Empresa
          </p>
          <p className="mt-1.5 font-mono text-xl font-bold text-[#D92D20] dark:text-[#FF453A]">
            {formatBRL(summary.company)}
          </p>
        </div>
      </section>

      <div className="ios-card flex flex-wrap items-end justify-between gap-3 p-4">
        <div className="flex flex-1 flex-wrap items-end gap-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar viagem, motorista, rodovia ou praça..."
              className="ios-input w-full py-2 pl-10 pr-3 text-xs"
            />
          </div>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Data inicial"
            className="ios-input py-2 font-mono text-xs"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            aria-label="Data final"
            className="ios-input py-2 font-mono text-xs"
          />

          <select
            value={operatorFilter}
            onChange={(e) => setOperatorFilter(e.target.value)}
            className="ios-input py-2 text-xs"
          >
            <option value="">Todas as operadoras</option>
            <option value="Sem Parar">Sem Parar</option>
            <option value="ConectCar">ConectCar</option>
            <option value="Veloe">Veloe</option>
            <option value="Outras">Outras</option>
            <option value="Nenhum">Sem Tag</option>
          </select>

          <select
            value={reimbFilter}
            onChange={(e) => setReimbFilter(e.target.value)}
            className="ios-input py-2 text-xs"
          >
            <option value="">Todas as situações</option>
            {Object.entries(REIMB_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setDateFrom('');
                setDateTo('');
                setOperatorFilter('');
                setReimbFilter('');
              }}
              className="ios-btn-secondary"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Limpar
            </button>
          )}
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={unlockedTrips.length === 0}
              onClick={openImportModal}
              title={
                unlockedTrips.length === 0
                  ? 'Nenhuma viagem pendente e não faturada disponível'
                  : 'Importar extrato ou foto de pedágio'
              }
              className="ios-btn-secondary disabled:opacity-45"
            >
              <Upload className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
              Importar Extrato / Foto
            </button>
            <button
              type="button"
              disabled={unlockedTrips.length === 0}
              onClick={openCreate}
              title={
                unlockedTrips.length === 0
                  ? 'Nenhuma viagem pendente e não faturada disponível'
                  : 'Lançar novo pedágio'
              }
              className="ios-btn-primary disabled:opacity-45"
            >
              <Plus className="h-4 w-4" />
              Lançar Pedágio
            </button>
          </div>
        )}
      </div>

      <div className="ios-card overflow-hidden">
        {filteredTolls.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-[#8E8E93]">
            Nenhum pedágio registrado com os filtros atuais.
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-black/[0.06] md:hidden dark:divide-white/[0.08]">
              {filteredTolls.map((toll) => (
                <div key={toll.id} className="space-y-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#1D1D1F] dark:text-white">
                          {toll.tripNumber || toll.tripId}
                        </span>
                        <span className="font-mono text-[11px] text-[#8E8E93]">
                          {toll.tollDate}
                        </span>
                      </div>
                      <p className="mt-0.5 text-sm font-semibold text-[#1D1D1F] dark:text-white">
                        {toll.driverName}
                      </p>
                      <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {[toll.highway, toll.plaza].filter(Boolean).join(' · ') || 'Pedágio'}
                      </p>
                    </div>
                    <span className="font-mono text-sm font-bold text-[#1D1D1F] dark:text-white">
                      {formatBRL(toll.amount)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                    <span>
                      {toll.tagOperator} · {toll.paymentMethod} ({toll.paidBy})
                    </span>
                    <span className="font-medium text-[#1D1D1F] dark:text-white">
                      {REIMB_LABEL[toll.reimbursementStatus]}
                    </span>
                  </div>
                  {canEdit &&
                    (isTripLockedForTolls(tripById.get(toll.tripId)) ? (
                      <div className="flex items-center justify-end">
                        <span className="text-[11px] font-medium text-[#8E8E93]">
                          Viagem quitada/faturada
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-end gap-1.5">
                        {confirmDeleteId === toll.id ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingId === toll.id}
                              onClick={() => handleDelete(toll)}
                              className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-xs font-semibold text-white dark:bg-[#FF453A]"
                            >
                              {deletingId === toll.id ? '...' : 'Confirmar'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="ios-btn-secondary px-2.5 py-1 text-xs"
                            >
                              Não
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => openEdit(toll)}
                              className="ios-btn-secondary px-2.5 py-1 text-xs text-[#007AFF] dark:text-[#0A84FF]"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(toll.id)}
                              className="ios-btn-secondary px-2.5 py-1 text-xs text-[#D92D20] dark:text-[#FF453A]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Excluir
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-black/[0.06] text-xs font-semibold text-[#636366] dark:border-white/[0.08] dark:text-[#AEAEB2]">
                    <th className="px-5 py-3">Data</th>
                    <th className="px-3 py-3">Viagem</th>
                    <th className="px-3 py-3">Motorista</th>
                    <th className="px-3 py-3">Rodovia / Praça</th>
                    <th className="px-3 py-3">Operadora / Forma</th>
                    <th className="px-3 py-3">Reembolso</th>
                    <th className="px-3 py-3 text-right">Valor</th>
                    <th className="px-5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                  {filteredTolls.map((toll) => (
                    <tr
                      key={toll.id}
                      className="transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-5 py-3 font-mono text-xs">{toll.tollDate}</td>
                      <td className="px-3 py-3 font-mono text-xs font-semibold">
                        {toll.tripNumber || toll.tripId}
                      </td>
                      <td className="px-3 py-3 text-xs font-medium">{toll.driverName}</td>
                      <td className="px-3 py-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {[toll.highway, toll.plaza].filter(Boolean).join(' · ') || 'Não informado'}
                      </td>
                      <td className="px-3 py-3 text-xs text-[#636366] dark:text-[#AEAEB2]">
                        {toll.tagOperator} · {toll.paymentMethod} ({toll.paidBy})
                      </td>
                      <td className="px-3 py-3 text-xs font-medium">
                        {REIMB_LABEL[toll.reimbursementStatus]}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs font-bold">
                        {formatBRL(toll.amount)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {canEdit &&
                          (isTripLockedForTolls(tripById.get(toll.tripId)) ? (
                            <span className="text-[11px] font-medium text-[#8E8E93]">
                              Quitada / Faturada
                            </span>
                          ) : confirmDeleteId === toll.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingId === toll.id}
                                onClick={() => handleDelete(toll)}
                                className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                              >
                                {deletingId === toll.id ? '...' : 'Excluir'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="ios-btn-secondary px-2 py-1 text-[11px]"
                              >
                                Não
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEdit(toll)}
                                className="rounded-lg p-1.5 text-[#636366] hover:bg-[#007AFF]/10 hover:text-[#007AFF] dark:text-[#AEAEB2] dark:hover:bg-[#0A84FF]/20 dark:hover:text-[#0A84FF]"
                                title="Editar pedágio"
                              >
                                <Edit3 className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(toll.id)}
                                className="rounded-lg p-1.5 text-[#636366] hover:bg-red-50 hover:text-[#D92D20] dark:text-[#AEAEB2] dark:hover:bg-red-950/40 dark:hover:text-[#FF453A]"
                                title="Remover pedágio"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {modalOpen && (
        <div className="ios-modal-backdrop" onClick={() => setModalOpen(false)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={editingToll ? 'Editar Pedágio' : 'Novo Lançamento de Pedágio'}
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-lg"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                {editingToll ? 'Editar Pedágio' : 'Novo Lançamento de Pedágio'}
              </h3>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {errorMsg && (
              <div className="mt-3 rounded-[12px] bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {errorMsg}
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Viagem Vinculada *
                </label>
                <select
                  value={form.tripId}
                  disabled={Boolean(editingToll)}
                  onChange={(e) => {
                    const trp = trips.find((x) => x.id === e.target.value);
                    setForm((f) => ({
                      ...f,
                      tripId: e.target.value,
                      tollDate: trp?.tripDate ?? f.tollDate,
                    }));
                  }}
                  className="ios-input mt-1 w-full py-2"
                >
                  {(editingToll ? trips.filter((t) => t.id === editingToll.tripId || !isTripLockedForTolls(t)) : unlockedTrips).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.tripNumber} — {t.driverName} ({t.tripDate}, {t.km} km)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Valor (R$) *
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  required
                  value={form.amount}
                  onChange={(e) => setForm((f) => ({ ...f, amount: Number(e.target.value) }))}
                  className="ios-input mt-1 w-full py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Data
                </label>
                <input
                  type="date"
                  required
                  value={form.tollDate}
                  onChange={(e) => setForm((f) => ({ ...f, tollDate: e.target.value }))}
                  className="ios-input mt-1 w-full py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Rodovia
                </label>
                <input
                  type="text"
                  value={form.highway}
                  onChange={(e) => setForm((f) => ({ ...f, highway: e.target.value }))}
                  placeholder="Ex: Bandeirantes"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Praça de Pedágio
                </label>
                <input
                  type="text"
                  value={form.plaza}
                  onChange={(e) => setForm((f) => ({ ...f, plaza: e.target.value }))}
                  placeholder="Ex: Campo Limpo"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Situação de Reembolso
                </label>
                <select
                  value={form.reimbursementStatus}
                  onChange={(e) => {
                    const nextReimb = e.target.value as TollReimbursementStatus;
                    setForm((f) => ({
                      ...f,
                      reimbursementStatus: nextReimb,
                      paidBy:
                        !editingToll && nextReimb === 'adiantado_motorista'
                          ? 'motorista'
                          : !editingToll && nextReimb === 'pago_empresa'
                          ? 'empresa'
                          : f.paidBy,
                    }));
                  }}
                  className="ios-input mt-1 w-full py-2"
                >
                  {Object.entries(REIMB_LABEL).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Quem Pagou
                </label>
                <select
                  value={form.paidBy}
                  onChange={(e) => setForm((f) => ({ ...f, paidBy: e.target.value as TollPaidBy }))}
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="motorista">Motorista</option>
                  <option value="empresa">Empresa</option>
                  <option value="cliente">Cliente</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Forma de Pagamento
                </label>
                <select
                  value={form.paymentMethod}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, paymentMethod: e.target.value as TollPaymentMethod }))
                  }
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="tag">Tag</option>
                  <option value="dinheiro">Dinheiro</option>
                  <option value="cartao">Cartão</option>
                  <option value="pix">PIX</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Operadora da Tag
                </label>
                <select
                  value={form.tagOperator}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, tagOperator: e.target.value as TollTagOperator }))
                  }
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="Sem Parar">Sem Parar</option>
                  <option value="ConectCar">ConectCar</option>
                  <option value="Veloe">Veloe</option>
                  <option value="Outras">Outras</option>
                  <option value="Nenhum">Nenhum</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Comprovante / Referência
                </label>
                <input
                  type="text"
                  value={form.receiptRef}
                  onChange={(e) => setForm((f) => ({ ...f, receiptRef: e.target.value }))}
                  placeholder="Número do cupom ou referência do extrato da Tag"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="ios-btn-secondary px-4 py-2.5"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="ios-btn-primary px-5 py-2.5 text-sm"
              >
                {saving ? 'Salvando...' : 'Salvar Pedágio'}
              </button>
            </div>
          </form>
        </div>
      )}
      {importModalOpen && (
        <div className="ios-modal-backdrop" onClick={() => setImportModalOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Importar Extrato de Pedágio"
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-4xl"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <div>
                <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                  Importar Extrato de Pedágio / Foto de Comprovante
                </h3>
                <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
                  Envie uma planilha CSV/Excel (Sem Parar, Veloe, ConectCar, PagBem) ou foto do recibo para a IA ler automaticamente.
                </p>
              </div>
              <button
                type="button"
                aria-label="Fechar"
                onClick={() => setImportModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <input
                ref={csvFileRef}
                type="file"
                accept=".csv,.txt,.xlsx"
                onChange={handleTollSpreadsheetUpload}
                className="hidden"
              />
              <input
                ref={imgFileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleTollImageUpload}
                className="hidden"
              />

              <button
                type="button"
                disabled={importParsing}
                onClick={() => csvFileRef.current?.click()}
                className="ios-btn-primary"
              >
                {importParsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
                Enviar CSV / Excel / TXT
              </button>

              <button
                type="button"
                disabled={importParsing}
                onClick={() => imgFileRef.current?.click()}
                className="ios-btn-secondary"
              >
                {importParsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />}
                Ler Foto / Print com IA
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadCsvTemplate(
                    'modelo_extrato_pedagios.csv',
                    ['data', 'placa', 'rodovia', 'praca', 'operadora', 'valor', 'comprovante'],
                    [
                      ['05/12/2026', 'ABC1D23', 'Bandeirantes', 'Campo Limpo', 'Sem Parar', '38,90', 'NSU-10293'],
                      ['05/12/2026', 'ABC1D23', 'Anhanguera', 'Valinhos', 'PagBem', '14,20', 'VPO-5541'],
                    ]
                  )
                }
                className="ios-btn-secondary"
              >
                <Download className="h-3.5 w-3.5" />
                Modelo CSV
              </button>
            </div>

            {importSummary && (
              <div className="mt-3 flex items-center gap-2 rounded-[12px] bg-[#007AFF]/10 px-3.5 py-2.5 text-xs text-[#0051D5] dark:bg-[#0A84FF]/15 dark:text-[#64D2FF]">
                <Sparkles className="h-4 w-4 shrink-0" />
                <span>{importSummary}</span>
              </div>
            )}

            {importError && (
              <div className="mt-3 rounded-[12px] bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {importError}
              </div>
            )}

            {candidates.length > 0 && (
              <div className="mt-4 space-y-4">
                <div className="grid grid-cols-1 gap-3 rounded-[14px] bg-[#F2F2F7] p-3.5 sm:grid-cols-3 dark:bg-[#2C2C2E]">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Quem Pagou (padrão do lote)
                    </label>
                    <select
                      value={importPaidBy}
                      onChange={(e) => setImportPaidBy(e.target.value as TollPaidBy)}
                      className="ios-input mt-1 w-full py-1.5 text-xs"
                    >
                      <option value="empresa">Empresa</option>
                      <option value="motorista">Motorista</option>
                      <option value="cliente">Cliente</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Forma de Pagamento
                    </label>
                    <select
                      value={importMethod}
                      onChange={(e) => setImportMethod(e.target.value as TollPaymentMethod)}
                      className="ios-input mt-1 w-full py-1.5 text-xs"
                    >
                      <option value="tag">Tag</option>
                      <option value="cartao">Cartão</option>
                      <option value="pix">PIX</option>
                      <option value="dinheiro">Dinheiro</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                      Situação de Reembolso
                    </label>
                    <select
                      value={importReimb}
                      onChange={(e) => setImportReimb(e.target.value as TollReimbursementStatus)}
                      className="ios-input mt-1 w-full py-1.5 text-xs"
                    >
                      {Object.entries(REIMB_LABEL).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="max-h-72 overflow-y-auto rounded-[14px] border border-black/[0.06] dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] bg-[#F2F2F7] text-[#636366] dark:border-white/[0.08] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                        <th className="px-3 py-2">Sel.</th>
                        <th className="px-2 py-2">Data</th>
                        <th className="px-2 py-2">Rodovia / Praça</th>
                        <th className="px-2 py-2">Operadora</th>
                        <th className="px-2 py-2">Viagem Vinculada</th>
                        <th className="px-3 py-2 text-right">Valor (R$)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                      {candidates.map((cand) => (
                        <tr key={cand.tempId} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={cand.selected}
                              onChange={(e) =>
                                setCandidates((prev) =>
                                  prev.map((x) =>
                                    x.tempId === cand.tempId ? { ...x, selected: e.target.checked } : x
                                  )
                                )
                              }
                              className="h-4 w-4 accent-[#007AFF]"
                            />
                          </td>
                          <td className="px-2 py-2 font-mono">{cand.tollDate}</td>
                          <td className="px-2 py-2">
                            <p className="font-medium text-[#1D1D1F] dark:text-white">
                              {[cand.highway, cand.plaza].filter(Boolean).join(' · ') || 'Pedágio extraído'}
                            </p>
                            {(cand.vehiclePlate || cand.receiptRef) && (
                              <p className="font-mono text-[10px] text-[#8E8E93]">
                                {[cand.vehiclePlate ? `Placa ${cand.vehiclePlate}` : '', cand.receiptRef]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            )}
                          </td>
                          <td className="px-2 py-2 text-[#636366] dark:text-[#AEAEB2]">{cand.tagOperator}</td>
                          <td className="px-2 py-2">
                            <select
                              value={cand.matchedTripId}
                              onChange={(e) =>
                                setCandidates((prev) =>
                                  prev.map((x) =>
                                    x.tempId === cand.tempId
                                      ? {
                                          ...x,
                                          matchedTripId: e.target.value,
                                          selected: e.target.value ? x.selected : false,
                                        }
                                      : x
                                  )
                                )
                              }
                              className={`ios-input max-w-[240px] py-1 text-[11px] ${
                                !cand.matchedTripId
                                  ? 'border-[#B45309]/50 bg-[#B45309]/10 text-[#B45309] dark:border-[#FF9F0A]/50 dark:bg-[#FF9F0A]/15 dark:text-[#FF9F0A]'
                                  : ''
                              }`}
                            >
                              <option value="">-- Selecione a viagem --</option>
                              {unlockedTrips.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.tripNumber} · {t.driverName} ({t.vehiclePlate} · {t.tripDate})
                                  </option>
                                ))}
                            </select>
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold">
                            {formatBRL(cand.amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                  <span className="font-mono text-xs text-[#636366] dark:text-[#AEAEB2]">
                    {candidates.filter((c) => c.selected).length} selecionado(s) · Total{' '}
                    <strong className="text-[#1D1D1F] dark:text-white">
                      {formatBRL(
                        candidates.filter((c) => c.selected).reduce((s, c) => s + c.amount, 0)
                      )}
                    </strong>
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setImportModalOpen(false)}
                      className="ios-btn-secondary px-4 py-2"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={importSaving || candidates.filter((c) => c.selected && c.matchedTripId).length === 0}
                      onClick={handleConfirmImportTolls}
                      className="ios-btn-primary px-5 py-2 text-sm"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {importSaving ? 'Importando...' : 'Confirmar Importação'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
