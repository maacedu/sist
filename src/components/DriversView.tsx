import React, { useMemo, useState } from 'react';
import {
  Copy,
  Edit3,
  Eye,
  FileDown,
  Lock,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { formatBRL } from '../lib/pricing';
import {
  deleteDriverWithPIIAdmin,
  fetchDriverPIIQuiet,
  formatCpfInput,
  formatPhoneInput,
  getCachedDriverPiiMap,
  makeId,
  revealDriverPII,
  saveDriverWithPII,
} from '../lib/dataService';
import { exportReportToPDF } from '../lib/reports';
import type {
  AppSessionUser,
  Driver,
  DriverPrivatePII,
  DriverVehicle,
  Payment,
  RecordStatus,
  Trip,
  VehicleCategory,
} from '../types';

interface DriversViewProps {
  user: AppSessionUser;
  authorizedUids: string[];
  drivers: Driver[];
  trips: Trip[];
  payments: Payment[];
  categories: VehicleCategory[];
  canEdit: boolean;
  isAdmin: boolean;
  openModalSignal?: number;
  onQuickLaunchTrip?: (driverId: string) => void;
  onEditTrip?: (trip: Trip) => void;
  onNotify: (msg: string) => void;
}

export const DriversView: React.FC<DriversViewProps> = ({
  user,
  authorizedUids,
  drivers,
  trips,
  payments,
  categories,
  canEdit,
  isAdmin,
  openModalSignal,
  onQuickLaunchTrip,
  onEditTrip,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ativo' | 'inativo'>('ativo');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingDriver, setEditingDriver] = useState<Driver | null>(null);
  const [selectedDriverHistory, setSelectedDriverHistory] = useState<Driver | null>(null);
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | 'pendente' | 'pago' | 'cancelada'>('all');
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');
  const [revealedPII, setRevealedPII] = useState<Record<string, DriverPrivatePII>>(() =>
    getCachedDriverPiiMap()
  );
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteDriverId, setConfirmDeleteDriverId] = useState<string | null>(null);
  const [deletingDriverId, setDeletingDriverId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  React.useEffect(() => {
    const cached = getCachedDriverPiiMap();
    if (Object.keys(cached).length > 0) {
      setRevealedPII((prev) => ({ ...cached, ...prev }));
    }
  }, [drivers]);

  const selectedDriverHistoryTrips = useMemo(() => {
    if (!selectedDriverHistory) return [];
    return trips.filter((t) => {
      if (t.driverId !== selectedDriverHistory.id) return false;
      if (historyStatusFilter !== 'all' && t.paymentStatus !== historyStatusFilter) return false;
      if (historyDateFrom && t.tripDate < historyDateFrom) return false;
      if (historyDateTo && t.tripDate > historyDateTo) return false;
      return true;
    });
  }, [selectedDriverHistory, trips, historyStatusFilter, historyDateFrom, historyDateTo]);

  const [form, setForm] = useState<{
    name: string;
    phone: string;
    cpf: string;
    pixKey: string;
    status: RecordStatus;
    notes: string;
    vehicles: DriverVehicle[];
    piiLoaded: boolean;
  }>({
    name: '',
    phone: '',
    cpf: '',
    pixKey: '',
    status: 'ativo',
    notes: '',
    vehicles: [{ id: makeId('veh'), category: 'VAN', plate: '', model: '' }],
    piiLoaded: true,
  });

  React.useEffect(() => {
    if (openModalSignal && openModalSignal > 0) {
      openCreate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openModalSignal]);

  useEscapeKey(modalOpen, () => {
    if (!saving) setModalOpen(false);
  });
  useEscapeKey(Boolean(selectedDriverHistory) && !modalOpen, () => {
    setSelectedDriverHistory(null);
  });

  const filteredDrivers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return drivers.filter((d) => {
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.defaultPlate.toLowerCase().includes(q) ||
        d.vehicles.some(
          (v) =>
            v.plate.toLowerCase().includes(q) ||
            v.category.toLowerCase().includes(q) ||
            (v.model ?? '').toLowerCase().includes(q)
        )
      );
    });
  }, [drivers, search, statusFilter]);

  const driverStats = useMemo(() => {
    const map = new Map<
      string,
      { tripCount: number; totalKm: number; pendingAmount: number; paidAmount: number }
    >();
    for (const d of drivers) {
      map.set(d.id, { tripCount: 0, totalKm: 0, pendingAmount: 0, paidAmount: 0 });
    }
    for (const t of trips) {
      if (t.paymentStatus === 'cancelada') continue;
      const s = map.get(t.driverId);
      if (!s) continue;
      s.tripCount += 1;
      s.totalKm += t.km;
      if (t.paymentStatus === 'pendente') {
        s.pendingAmount += t.aggregatePayment + t.tollsAdvancedByDriver;
      }
    }
    for (const p of payments) {
      if (p.status !== 'confirmado') continue;
      const s = map.get(p.driverId);
      if (!s) continue;
      s.paidAmount += p.totalPaid;
    }
    return map;
  }, [drivers, trips, payments]);

  const openCreate = () => {
    setErrorMsg(null);
    setConfirmDeleteDriverId(null);
    setEditingDriver(null);
    setForm({
      name: '',
      phone: '',
      cpf: '',
      pixKey: '',
      status: 'ativo',
      notes: '',
      vehicles: [{ id: makeId('veh'), category: categories[0]?.code || 'VAN', plate: '', model: '' }],
      piiLoaded: true,
    });
    setModalOpen(true);
  };

  const openEdit = async (driver: Driver) => {
    setErrorMsg(null);
    setConfirmDeleteDriverId(null);
    setEditingDriver(driver);
    let pii = revealedPII[driver.id] ?? getCachedDriverPiiMap()[driver.id];
    if (!pii) {
      try {
        const fetched = isAdmin
          ? await revealDriverPII(user, authorizedUids, driver)
          : await fetchDriverPIIQuiet(driver);
        if (fetched) {
          pii = fetched;
          setRevealedPII((prev) => ({ ...prev, [driver.id]: fetched }));
        }
      } catch {
        // ignore if restricted
      }
    }
    setForm({
      name: driver.name,
      phone: pii?.phone && pii.phone !== 'Não informado' ? pii.phone : '',
      cpf: pii?.cpf && pii.cpf !== 'Não informado' ? pii.cpf : '',
      pixKey: pii?.pixKey || '',
      status: driver.status,
      notes: driver.notes || '',
      vehicles: driver.vehicles.length
        ? driver.vehicles
        : [
            {
              id: makeId('veh'),
              category: driver.defaultVehicleCategory,
              plate: driver.defaultPlate,
              model: '',
            },
          ],
      piiLoaded: Boolean(pii),
    });
    setModalOpen(true);
  };

  const handleRevealPII = async (driver: Driver) => {
    if (!isAdmin) return;
    setRevealingId(driver.id);
    try {
      const pii = await revealDriverPII(user, authorizedUids, driver);
      if (pii) {
        setRevealedPII((prev) => ({ ...prev, [driver.id]: pii }));
      } else {
        onNotify(`Nenhum dado protegido cadastrado para ${driver.name}.`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao consultar dados protegidos.');
    } finally {
      setRevealingId(null);
    }
  };

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(`${label} copiado.`);
    } catch {
      onNotify('Não foi possível copiar automaticamente.');
    }
  };

  const handleExportHistoryPDF = (driver: Driver) => {
    const driverTrips = trips.filter((t) => {
      if (t.driverId !== driver.id) return false;
      if (historyStatusFilter === 'all') {
        if (t.paymentStatus === 'cancelada') return false;
      } else if (t.paymentStatus !== historyStatusFilter) {
        return false;
      }
      if (historyDateFrom && t.tripDate < historyDateFrom) return false;
      if (historyDateTo && t.tripDate > historyDateTo) return false;
      return true;
    });
    const statusDesc =
      historyStatusFilter === 'pendente'
        ? 'Somente Pendentes'
        : historyStatusFilter === 'pago'
        ? 'Somente Pagas'
        : historyStatusFilter === 'cancelada'
        ? 'Somente Canceladas'
        : 'Todas Ativas';
    const periodDesc =
      historyDateFrom || historyDateTo
        ? `Período: ${historyDateFrom || 'início'} a ${historyDateTo || 'hoje'}`
        : 'Todo o período';
    exportReportToPDF({
      title: `Extrato do Motorista — ${driver.name}`,
      subtitle: `Veículo padrão: ${driver.defaultVehicleCategory} (${driver.defaultPlate}) · ${statusDesc} · ${periodDesc}`,
      filename: `extrato_${driver.name.toLowerCase().replace(/\s+/g, '_')}`,
      headers: ['Viagem', 'Data', 'Veículo', 'KM', 'Agregado', 'Pedágio Adiant.', 'Status'],
      rows: driverTrips.map((t) => [
        t.tripNumber,
        t.tripDate,
        `${t.vehicleCategory} (${t.vehiclePlate})`,
        `${t.km} km`,
        formatBRL(t.aggregatePayment),
        formatBRL(t.tollsAdvancedByDriver),
        t.paymentStatus === 'pago'
          ? 'Pago'
          : t.paymentStatus === 'cancelada'
          ? 'Cancelada'
          : 'Pendente',
      ]),
      totalsRow: [
        'TOTAL',
        `${driverTrips.length} viagens`,
        '-',
        `${driverTrips.reduce((s, t) => s + t.km, 0)} km`,
        formatBRL(driverTrips.reduce((s, t) => s + t.aggregatePayment, 0)),
        formatBRL(driverTrips.reduce((s, t) => s + t.tollsAdvancedByDriver, 0)),
        '-',
      ],
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setErrorMsg('Informe o nome completo do motorista.');
      return;
    }
    if (form.vehicles.some((v) => !v.plate.trim())) {
      setErrorMsg('Informe a placa de todos os veículos cadastrados.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await saveDriverWithPII({
        user,
        authorizedUids,
        existingDriver: editingDriver ?? undefined,
        name: form.name,
        cpf: form.cpf,
        phone: form.phone,
        pixKey: form.pixKey,
        vehicles: form.vehicles,
        status: form.status,
        notes: form.notes,
        preserveBlankPii: Boolean(editingDriver && !form.piiLoaded),
      });
      onNotify(
        editingDriver
          ? `Cadastro de ${form.name} atualizado.`
          : `Motorista ${form.name} cadastrado com sucesso.`
      );
      setModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar motorista.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDriver = async (driver: Driver) => {
    if (!isAdmin) return;
    setDeletingDriverId(driver.id);
    setErrorMsg(null);
    try {
      await deleteDriverWithPIIAdmin({ user, authorizedUids, driver });
      onNotify(`Cadastro do motorista ${driver.name} excluído.`);
      setConfirmDeleteDriverId(null);
      if (editingDriver?.id === driver.id) {
        setModalOpen(false);
        setEditingDriver(null);
      }
      if (selectedDriverHistory?.id === driver.id) {
        setSelectedDriverHistory(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao excluir motorista.';
      setErrorMsg(msg);
      onNotify(msg);
      setConfirmDeleteDriverId(null);
    } finally {
      setDeletingDriverId(null);
    }
  };

  const handleInactivateDriver = async (driver: Driver) => {
    if (!canEdit) return;
    setDeletingDriverId(driver.id);
    try {
      let pii = revealedPII[driver.id] ?? getCachedDriverPiiMap()[driver.id];
      if (!pii) {
        try {
          const fetched = await fetchDriverPIIQuiet(driver);
          if (fetched) pii = fetched;
        } catch {
          // ignore if unavailable
        }
      }
      await saveDriverWithPII({
        user,
        authorizedUids,
        existingDriver: driver,
        name: driver.name,
        cpf: pii?.cpf && pii.cpf !== 'Não informado' ? pii.cpf : '',
        phone: pii?.phone && pii.phone !== 'Não informado' ? pii.phone : '',
        pixKey: pii?.pixKey || '',
        vehicles: driver.vehicles,
        status: 'inativo',
        notes: driver.notes,
        preserveBlankPii: !pii,
      });
      onNotify(`Motorista ${driver.name} marcado como Inativo.`);
      setConfirmDeleteDriverId(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Erro ao inativar motorista.');
    } finally {
      setDeletingDriverId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="ios-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
              Motoristas Agregados e Frota
            </h2>
            <p className="text-xs text-[#636366] dark:text-[#AEAEB2]">
              CPF e chaves PIX são isolados em subcoleção protegida e auditada.
            </p>
          </div>

          {canEdit && (
            <button type="button" onClick={openCreate} className="ios-btn-primary">
              <UserPlus className="h-4 w-4" />
              Novo Motorista
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar motorista, placa ou categoria..."
              className="ios-input w-full py-2 pl-10 pr-4 text-xs"
            />
          </div>

          <div className="ios-segmented">
            {(
              [
                ['ativo', 'Ativos'],
                ['inativo', 'Inativos'],
                ['all', 'Todos'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`ios-segmented-item ${
                  statusFilter === key ? 'ios-segmented-active' : 'ios-segmented-idle'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filteredDrivers.length === 0 ? (
        <div className="ios-card px-6 py-12 text-center">
          <p className="text-sm font-semibold text-[#1D1D1F] dark:text-white">
            {drivers.length === 0
              ? 'Nenhum motorista agregado cadastrado'
              : 'Nenhum motorista encontrado com os filtros atuais'}
          </p>
          <p className="mt-1 text-xs text-[#636366] dark:text-[#AEAEB2]">
            Cadastre seus motoristas com veículo e placa padrão para agilizar os lançamentos e fechamentos.
          </p>
          {drivers.length === 0 && canEdit && (
            <button type="button" onClick={openCreate} className="ios-btn-primary mt-4">
              <Plus className="h-4 w-4" />
              Cadastrar Primeiro Motorista
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filteredDrivers.map((driver) => {
            const st = driverStats.get(driver.id) || {
              tripCount: 0,
              totalKm: 0,
              pendingAmount: 0,
              paidAmount: 0,
            };
            const pii = revealedPII[driver.id];

            return (
              <div key={driver.id} className="ios-card ios-card-hover p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-[#636366] dark:text-[#AEAEB2]">
                      <span
                        className={
                          driver.status === 'ativo'
                            ? 'font-semibold text-[#15803D] dark:text-[#30D158]'
                            : 'font-semibold text-[#D92D20] dark:text-[#FF453A]'
                        }
                      >
                        {driver.status === 'ativo' ? 'Ativo' : 'Inativo'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {driver.vehicles.length}{' '}
                        {driver.vehicles.length === 1 ? 'veículo' : 'veículos'}
                      </span>
                    </div>
                    <h3 className="mt-1 font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                      {driver.name}
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {canEdit && driver.status === 'ativo' && onQuickLaunchTrip && (
                      <button
                        type="button"
                        onClick={() => onQuickLaunchTrip(driver.id)}
                        className="ios-btn-primary px-3 py-1.5"
                        title="Lançar viagem para este motorista"
                      >
                        <Send className="h-3 w-3" />
                        Lançar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedDriverHistory(driver)}
                      className="ios-btn-secondary px-3 py-1.5"
                    >
                      Histórico
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openEdit(driver)}
                        className="ios-btn-secondary px-2.5 py-1.5 text-[#007AFF] dark:text-[#0A84FF]"
                        title="Editar motorista"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Editar</span>
                      </button>
                    )}
                    {isAdmin &&
                      (confirmDeleteDriverId === driver.id ? (
                        <div className="inline-flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingDriverId === driver.id}
                            onClick={() => handleDeleteDriver(driver)}
                            className="rounded-lg bg-[#D92D20] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                          >
                            {deletingDriverId === driver.id ? '...' : 'Confirmar Exclusão'}
                          </button>
                          {(st.tripCount > 0 || st.paidAmount > 0) && driver.status === 'ativo' && (
                            <button
                              type="button"
                              disabled={deletingDriverId === driver.id}
                              onClick={() => handleInactivateDriver(driver)}
                              className="ios-btn-secondary px-2 py-1 text-[11px] text-[#B45309] dark:text-[#FF9F0A]"
                            >
                              Inativar
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDriverId(null)}
                            className="ios-btn-secondary px-2 py-1 text-[11px]"
                          >
                            Não
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDriverId(driver.id)}
                          className="ios-btn-secondary px-2.5 py-1.5 text-[#D92D20] dark:text-[#FF453A]"
                          title="Excluir motorista"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Excluir</span>
                        </button>
                      ))}
                  </div>
                </div>

                {/* Vehicles (clean inset text line instead of chip borders) */}
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-[#3A3A3C] dark:text-[#EBEBF5]/85">
                  {driver.vehicles.map((v) => (
                    <span
                      key={v.id}
                      className="rounded-[9px] bg-[#F2F2F7] px-2.5 py-1 dark:bg-[#2C2C2E]"
                    >
                      {v.category} · {v.plate} {v.model ? `(${v.model})` : ''}
                    </span>
                  ))}
                </div>

                {/* Protected CPF & Phone (Inset Grouped Row) */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[#F2F2F7] px-3.5 py-2.5 text-xs dark:bg-[#2C2C2E]">
                  <div className="flex flex-wrap items-center gap-3 text-[#636366] dark:text-[#AEAEB2]">
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Lock className="h-3 w-3 text-[#8E8E93]" />
                      CPF: {pii ? pii.cpf : driver.cpfMasked || '***.***.***-**'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      Tel: {pii ? pii.phone : driver.phonePreview || '—'}
                    </span>
                    {pii?.pixKey && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => handleCopyText(pii.pixKey!, 'Chave PIX')}
                          className="inline-flex items-center gap-1 font-mono text-[#007AFF] hover:underline dark:text-[#0A84FF]"
                          title="Copiar PIX"
                        >
                          PIX: {pii.pixKey}
                          <Copy className="h-3 w-3" />
                        </button>
                      </>
                    )}
                  </div>

                  {isAdmin && !pii && (
                    <button
                      type="button"
                      disabled={revealingId === driver.id}
                      onClick={() => handleRevealPII(driver)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#007AFF] hover:opacity-80 dark:text-[#0A84FF]"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {revealingId === driver.id ? 'Carregando...' : 'Revelar CPF'}
                    </button>
                  )}
                  {pii && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#15803D] dark:text-[#30D158]">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Acesso auditado
                    </span>
                  )}
                </div>

                {/* Financial Totals */}
                <div className="mt-4 grid grid-cols-4 gap-2 border-t border-black/[0.06] pt-3.5 text-xs dark:border-white/[0.08]">
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">Viagens</span>
                    <p className="mt-0.5 font-mono font-bold">{st.tripCount}</p>
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">Total KM</span>
                    <p className="mt-0.5 font-mono font-bold">
                      {st.totalKm.toLocaleString('pt-BR')} km
                    </p>
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">A Receber</span>
                    <p className="mt-0.5 font-mono font-bold text-[#B45309] dark:text-[#FF9F0A]">
                      {formatBRL(st.pendingAmount)}
                    </p>
                  </div>
                  <div>
                    <span className="text-[#636366] dark:text-[#AEAEB2]">Já Recebido</span>
                    <p className="mt-0.5 font-mono font-bold text-[#15803D] dark:text-[#30D158]">
                      {formatBRL(st.paidAmount)}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create/Edit Driver iOS Sheet */}
      {modalOpen && (
        <div className="ios-modal-backdrop" onClick={() => setModalOpen(false)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={editingDriver ? 'Editar Motorista' : 'Cadastrar Motorista Agregado'}
            onSubmit={handleSave}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-sheet max-w-xl"
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex items-center justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                {editingDriver ? 'Editar Motorista' : 'Cadastrar Motorista Agregado'}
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

            {editingDriver && !form.piiLoaded && (
              <div className="mt-3 rounded-[12px] border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-200">
                CPF, telefone e chave PIX protegidos não foram carregados neste navegador. Deixe esses campos em branco para preservar os dados originais na nuvem.
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Nome Completo *
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="Ex: João Silva"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Telefone
                </label>
                <input
                  type="text"
                  value={form.phone}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, phone: formatPhoneInput(e.target.value) }))
                  }
                  placeholder="(11) 99999-9999"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  CPF (Acesso Protegido)
                </label>
                <input
                  type="text"
                  value={form.cpf}
                  onChange={(e) => setForm((f) => ({ ...f, cpf: formatCpfInput(e.target.value) }))}
                  placeholder="000.000.000-00"
                  className="ios-input mt-1 w-full py-2 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Chave PIX (Protegida)
                </label>
                <input
                  type="text"
                  value={form.pixKey}
                  onChange={(e) => setForm((f) => ({ ...f, pixKey: e.target.value }))}
                  placeholder="CPF, telefone ou e-mail"
                  className="ios-input mt-1 w-full py-2"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#636366] dark:text-[#AEAEB2]">
                  Situação
                </label>
                <select
                  value={form.status}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, status: e.target.value as RecordStatus }))
                  }
                  className="ios-input mt-1 w-full py-2"
                >
                  <option value="ativo">Ativo</option>
                  <option value="inativo">Inativo</option>
                </select>
              </div>
            </div>

            {/* Multiple Vehicles */}
            <div className="mt-5 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1D1D1F] dark:text-white">
                  Veículos do Motorista
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      vehicles: [
                        ...f.vehicles,
                        {
                          id: makeId('veh'),
                          category: categories[0]?.code || 'VAN',
                          plate: '',
                          model: '',
                        },
                      ],
                    }))
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#007AFF] dark:text-[#0A84FF]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Adicionar Veículo
                </button>
              </div>

              <div className="mt-2.5 space-y-2">
                {form.vehicles.map((veh, idx) => (
                  <div key={veh.id} className="grid grid-cols-12 gap-2">
                    <select
                      value={veh.category}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          vehicles: f.vehicles.map((v, i) =>
                            i === idx ? { ...v, category: e.target.value } : v
                          ),
                        }))
                      }
                      className="ios-input col-span-4 py-2 text-xs"
                    >
                      {categories.map((c) => (
                        <option key={c.id} value={c.code}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      required
                      placeholder="Placa *"
                      value={veh.plate}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          vehicles: f.vehicles.map((v, i) =>
                            i === idx ? { ...v, plate: e.target.value.toUpperCase() } : v
                          ),
                        }))
                      }
                      className="ios-input col-span-3 py-2 font-mono text-xs uppercase"
                    />
                    <input
                      type="text"
                      placeholder="Modelo (opcional)"
                      value={veh.model || ''}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          vehicles: f.vehicles.map((v, i) =>
                            i === idx ? { ...v, model: e.target.value } : v
                          ),
                        }))
                      }
                      className="ios-input col-span-4 py-2 text-xs"
                    />
                    {form.vehicles.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            vehicles: f.vehicles.filter((_, i) => i !== idx),
                          }))
                        }
                        className="col-span-1 flex items-center justify-center rounded-lg text-[#D92D20] hover:bg-red-50 dark:text-[#FF453A] dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <div>
                {editingDriver && isAdmin && (
                  confirmDeleteDriverId === editingDriver.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deletingDriverId === editingDriver.id}
                        onClick={() => handleDeleteDriver(editingDriver)}
                        className="rounded-[10px] bg-[#D92D20] px-3 py-2 text-xs font-semibold text-white hover:bg-[#B42318] disabled:opacity-50 dark:bg-[#FF453A]"
                      >
                        {deletingDriverId === editingDriver.id ? 'Excluindo...' : 'Confirmar Exclusão'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDriverId(null)}
                        className="ios-btn-secondary px-3 py-2 text-xs"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteDriverId(editingDriver.id)}
                      className="ios-btn-secondary px-3.5 py-2.5 text-[#D92D20] dark:text-[#FF453A]"
                    >
                      <Trash2 className="h-4 w-4" />
                      Excluir Motorista
                    </button>
                  )
                )}
              </div>
              <div className="flex justify-end gap-2">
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
                  {saving ? 'Salvando...' : 'Salvar Motorista'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Driver Trip History iOS Sheet */}
      {selectedDriverHistory && (
        <div
          className="ios-modal-backdrop"
          onClick={() => setSelectedDriverHistory(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Histórico de Viagens de ${selectedDriverHistory.name}`}
            className="ios-modal-sheet max-w-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-black/15 sm:hidden dark:bg-white/20" />
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-3 dark:border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#1D1D1F] dark:text-white">
                Histórico de Viagens — {selectedDriverHistory.name}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleExportHistoryPDF(selectedDriverHistory)}
                  className="ios-btn-secondary py-1.5"
                >
                  <FileDown className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                  Exportar PDF
                </button>
                <button
                  type="button"
                  aria-label="Fechar"
                  onClick={() => setSelectedDriverHistory(null)}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] bg-[#F2F2F7] p-2.5 dark:bg-[#2C2C2E]">
              <select
                aria-label="Status do histórico"
                value={historyStatusFilter}
                onChange={(e) =>
                  setHistoryStatusFilter(
                    e.target.value as 'all' | 'pendente' | 'pago' | 'cancelada'
                  )
                }
                className="ios-input py-1.5 text-xs"
              >
                <option value="all">Todos status</option>
                <option value="pendente">Pendentes</option>
                <option value="pago">Pagas</option>
                <option value="cancelada">Canceladas</option>
              </select>
              <input
                type="date"
                aria-label="Histórico de"
                value={historyDateFrom}
                onChange={(e) => setHistoryDateFrom(e.target.value)}
                className="ios-input py-1.5 font-mono text-xs"
              />
              <input
                type="date"
                aria-label="Histórico até"
                value={historyDateTo}
                onChange={(e) => setHistoryDateTo(e.target.value)}
                className="ios-input py-1.5 font-mono text-xs"
              />
              {(historyStatusFilter !== 'all' || historyDateFrom || historyDateTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setHistoryStatusFilter('all');
                    setHistoryDateFrom('');
                    setHistoryDateTo('');
                  }}
                  className="ios-btn-secondary py-1.5 text-xs"
                >
                  Limpar
                </button>
              )}
            </div>
            <div className="mt-4 divide-y divide-black/[0.05] dark:divide-white/[0.08]">
              {selectedDriverHistoryTrips.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#8E8E93]">
                  Nenhuma viagem encontrada com os filtros atuais.
                </p>
              ) : (
                selectedDriverHistoryTrips.map((t) => (
                    <div key={t.id} className="flex items-center justify-between gap-3 py-3 text-xs">
                      <div>
                        <p className="font-semibold text-[#1D1D1F] dark:text-white">
                          {t.tripNumber} · {t.tripDate} · {t.vehicleCategory} ({t.vehiclePlate})
                        </p>
                        <p className="text-[#636366] dark:text-[#AEAEB2]">
                          {t.km} km · Faixa agregado: {t.aggregateBracketLabel}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-right font-mono">
                          <p className="font-bold text-[#1D1D1F] dark:text-white">
                            {formatBRL(t.aggregatePayment)}
                          </p>
                          <p
                            className={
                              t.paymentStatus === 'pago'
                                ? 'text-[#15803D] dark:text-[#30D158]'
                                : t.paymentStatus === 'cancelada'
                                ? 'text-[#D92D20] dark:text-[#FF453A]'
                                : 'text-[#B45309] dark:text-[#FF9F0A]'
                            }
                          >
                            {t.paymentStatus === 'pago'
                              ? 'Pago'
                              : t.paymentStatus === 'cancelada'
                              ? 'Cancelada'
                              : 'Pendente'}
                          </p>
                        </div>
                        {canEdit && onEditTrip && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDriverHistory(null);
                              onEditTrip(t);
                            }}
                            className="rounded-lg p-1.5 text-[#636366] hover:bg-[#007AFF]/10 hover:text-[#007AFF] dark:text-[#AEAEB2] dark:hover:bg-[#0A84FF]/20 dark:hover:text-[#0A84FF]"
                            title="Editar rota/viagem"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
