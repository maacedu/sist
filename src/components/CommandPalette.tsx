import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Bot,
  Briefcase,
  ClipboardList,
  CreditCard,
  FileSpreadsheet,
  Plus,
  Receipt,
  Search,
  Settings,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { formatBRL } from '../lib/pricing';
import type { Agent, Client, ClientInvoice, Driver, Trip } from '../types';

export type PaletteModule =
  | 'assistente'
  | 'dashboard'
  | 'viagens'
  | 'pedagios'
  | 'motoristas'
  | 'agenciadores'
  | 'pagamentos'
  | 'receber'
  | 'relatorios'
  | 'admin';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  drivers: Driver[];
  agents?: Agent[];
  clients?: Client[];
  invoices?: ClientInvoice[];
  trips: Trip[];
  canEdit: boolean;
  onNavigate: (module: PaletteModule) => void;
  onLaunchDriverTrip: (driverId: string) => void;
  onViewTrip?: (tripId: string) => void;
  onSelectAgent?: (agentId: string) => void;
  onNewManualTrip: () => void;
  onNewDriver: () => void;
  onNewAgent?: () => void;
}

interface PaletteItem {
  id: string;
  label: string;
  subtitle: string;
  group: string;
  icon: React.FC<{ className?: string }>;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  drivers,
  agents = [],
  clients = [],
  invoices = [],
  trips,
  canEdit,
  onNavigate,
  onLaunchDriverTrip,
  onViewTrip,
  onSelectAgent,
  onNewManualTrip,
  onNewDriver,
  onNewAgent,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEscapeKey(open, onClose);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    if (canEdit) {
      list.push(
        {
          id: 'act_manual',
          label: 'Novo Lançamento Manual de Viagem',
          subtitle: 'Abrir formulário rápido no Assistente',
          group: 'Ações Rápidas',
          icon: Plus,
          onSelect: () => {
            onNewManualTrip();
            onClose();
          },
        },
        {
          id: 'act_driver',
          label: 'Cadastrar Novo Motorista',
          subtitle: 'Adicionar motorista agregado e veículos',
          group: 'Ações Rápidas',
          icon: UserPlus,
          onSelect: () => {
            onNewDriver();
            onClose();
          },
        }
      );

      if (onNewAgent) {
        list.push({
          id: 'act_agent',
          label: 'Cadastrar Novo Agenciador',
          subtitle: 'Registrar agenciador com CPF, telefone e PIX',
          group: 'Ações Rápidas',
          icon: Briefcase,
          onSelect: () => {
            onNewAgent();
            onClose();
          },
        });
      }
    }

    const navDefs: Array<{
      id: PaletteModule;
      label: string;
      subtitle: string;
      icon: React.FC<{ className?: string }>;
    }> = [
      {
        id: 'assistente',
        label: 'Assistente IA',
        subtitle: 'Lançamento por voz, texto e simulador',
        icon: Bot,
      },
      {
        id: 'dashboard',
        label: 'Dashboard Financeiro',
        subtitle: 'KPIs, gráficos e margem',
        icon: BarChart3,
      },
      {
        id: 'viagens',
        label: 'Histórico de Viagens',
        subtitle: 'Consultar, corrigir ou cancelar viagens',
        icon: ClipboardList,
      },
      {
        id: 'pedagios',
        label: 'Controle de Pedágios',
        subtitle: 'Tag, praças e reembolsos',
        icon: Receipt,
      },
      {
        id: 'motoristas',
        label: 'Motoristas & Frota',
        subtitle: 'Cadastros, veículos e CPF protegido',
        icon: Users,
      },
      {
        id: 'agenciadores',
        label: 'Agenciadores e Comissões',
        subtitle: 'Cadastro (CPF/Tel), R$ 5 VAN/HR, R$ 10 VUC/MÉDIO e acertos',
        icon: Briefcase,
      },
      {
        id: 'pagamentos',
        label: 'Pagamentos aos Agregados',
        subtitle: 'Fechamento de saldo e PIX',
        icon: CreditCard,
      },
      {
        id: 'receber',
        label: 'Contas a Receber (Clientes)',
        subtitle: 'Faturamento, boletos e baixas',
        icon: Wallet,
      },
      {
        id: 'relatorios',
        label: 'Relatórios Excel e PDF',
        subtitle: 'Exportação gerencial completa',
        icon: FileSpreadsheet,
      },
      {
        id: 'admin',
        label: 'Administração e Tabelas',
        subtitle: 'Tabelas oficiais, clientes e auditoria',
        icon: Settings,
      },
    ];

    for (const n of navDefs) {
      list.push({
        id: `nav_${n.id}`,
        label: n.label,
        subtitle: n.subtitle,
        group: 'Módulos',
        icon: n.icon,
        onSelect: () => {
          onNavigate(n.id);
          onClose();
        },
      });
    }

    if (q) {
      for (const d of drivers) {
        if (
          d.name.toLowerCase().includes(q) ||
          d.defaultPlate.toLowerCase().includes(q) ||
          d.vehicles.some((v) => v.plate.toLowerCase().includes(q))
        ) {
          list.push({
            id: `drv_${d.id}`,
            label: `${d.name} · ${d.defaultVehicleCategory} (${d.defaultPlate})`,
            subtitle: canEdit
              ? 'Toque para lançar viagem para este motorista'
              : 'Ver em Motoristas',
            group: 'Motoristas',
            icon: Users,
            onSelect: () => {
              if (canEdit) onLaunchDriverTrip(d.id);
              else onNavigate('motoristas');
              onClose();
            },
          });
        }
      }

      for (const a of agents) {
        if (
          a.name.toLowerCase().includes(q) ||
          (a.cpfMasked ?? '').toLowerCase().includes(q) ||
          (a.phonePreview ?? '').toLowerCase().includes(q)
        ) {
          list.push({
            id: `agt_${a.id}`,
            label: a.name,
            subtitle: `${a.status === 'ativo' ? 'Ativo' : 'Inativo'} · Abrir fechamento de comissão`,
            group: 'Agenciadores',
            icon: Briefcase,
            onSelect: () => {
              if (onSelectAgent) onSelectAgent(a.id);
              else onNavigate('agenciadores');
              onClose();
            },
          });
        }
      }

      let matchedInvoices = 0;
      for (const inv of invoices) {
        if (matchedInvoices >= 8) break;
        if (
          inv.invoiceNumber.toLowerCase().includes(q) ||
          inv.clientName.toLowerCase().includes(q) ||
          inv.issueDate.includes(q)
        ) {
          matchedInvoices += 1;
          list.push({
            id: `inv_${inv.id}`,
            label: `${inv.invoiceNumber} — ${inv.clientName}`,
            subtitle: `Venc. ${inv.dueDate} · ${formatBRL(inv.totalBilled)} (${inv.status === 'recebida' ? 'Recebida' : inv.status === 'aberta' ? 'Em aberto' : 'Cancelada'})`,
            group: 'Faturas',
            icon: Wallet,
            onSelect: () => {
              onNavigate('receber');
              onClose();
            },
          });
        }
      }

      for (const c of clients) {
        if (
          c.name.toLowerCase().includes(q) ||
          (c.document ?? '').toLowerCase().includes(q) ||
          (c.contactName ?? '').toLowerCase().includes(q)
        ) {
          list.push({
            id: `cli_${c.id}`,
            label: c.name,
            subtitle: c.document
              ? `Doc. ${c.document} · Ver em A Receber`
              : 'Ver faturamento em A Receber',
            group: 'Clientes',
            icon: Wallet,
            onSelect: () => {
              onNavigate('receber');
              onClose();
            },
          });
        }
      }

      let matchedTrips = 0;
      for (const t of trips) {
        if (matchedTrips >= 10) break;
        if (
          t.tripNumber.toLowerCase().includes(q) ||
          t.driverName.toLowerCase().includes(q) ||
          t.vehiclePlate.toLowerCase().includes(q) ||
          (t.clientName ?? '').toLowerCase().includes(q) ||
          (t.agentName ?? '').toLowerCase().includes(q)
        ) {
          matchedTrips += 1;
          list.push({
            id: `trp_${t.id}`,
            label: `${t.tripNumber} — ${t.driverName} (${t.km} km)`,
            subtitle: `${t.tripDate} · Fat. ${formatBRL(t.clientBilling)} · Lucro ${formatBRL(t.netResult)}`,
            group: 'Viagens',
            icon: ClipboardList,
            onSelect: () => {
              if (onViewTrip) onViewTrip(t.id);
              else onNavigate('viagens');
              onClose();
            },
          });
        }
      }
    }

    if (!q) return list;
    return list.filter(
      (item) =>
        item.group === 'Motoristas' ||
        item.group === 'Agenciadores' ||
        item.group === 'Faturas' ||
        item.group === 'Clientes' ||
        item.group === 'Viagens' ||
        item.label.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q)
    );
  }, [
    query,
    drivers,
    agents,
    clients,
    invoices,
    trips,
    canEdit,
    onNavigate,
    onLaunchDriverTrip,
    onViewTrip,
    onSelectAgent,
    onNewManualTrip,
    onNewDriver,
    onNewAgent,
    onClose,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].onSelect();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 p-4 pt-16 backdrop-blur-sm sm:pt-24"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-[22px] border border-black/[0.08] bg-white/90 shadow-[0_24px_60px_-15px_rgba(0,0,0,0.28)] backdrop-blur-2xl backdrop-saturate-150 dark:border-white/[0.12] dark:bg-[#1C1C1E]/92"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 border-b border-black/[0.07] px-4 py-3.5 dark:border-white/[0.09]">
          <Search className="h-4.5 w-4.5 text-[#007AFF] dark:text-[#0A84FF]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Spotlight: módulo, motorista, agenciador, fatura ou viagem (ELN-...)..."
            className="w-full bg-transparent text-[15px] text-[#1D1D1F] placeholder:text-[#8E8E93] focus:outline-none dark:text-white"
          />
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-black/[0.06] text-[#636366] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:text-[#AEAEB2]"
            aria-label="Fechar busca"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2">
          {items.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#8E8E93]">
              Nenhum resultado para "{query}".
            </p>
          ) : (
            items.slice(0, 20).map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={item.onSelect}
                  className={`flex w-full items-center justify-between gap-3 rounded-[13px] px-3 py-2.5 text-left transition-colors ${
                    active
                      ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                      : 'text-[#1D1D1F] hover:bg-black/[0.04] dark:text-[#F5F5F7] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold">{item.label}</p>
                      <p
                        className={`truncate text-[11px] ${
                          active ? 'text-white/80' : 'text-[#636366] dark:text-[#AEAEB2]'
                        }`}
                      >
                        {item.group} · {item.subtitle}
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-65" />
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
