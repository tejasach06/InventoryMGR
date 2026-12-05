'use client';

import Link from 'next/link';
import type { Vm } from '../api/types';
import { Badge, cardClass, monoClass } from './ui';
import { cn } from '../lib/classNames';
import { formatDisks, formatMemory } from '../lib/units';

// Not .eyebrow-label: that unlayered rule pins 11px and beats Tailwind's layered text-xs.
const cardMetricLabel = 'text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]';

export function VmCard({ vm, selected = false, onToggle }: { vm: Vm; selected?: boolean; onToggle?: (id: string) => void }) {
  return (
    <div className="relative">
    {onToggle ? (
      // Sibling of the card link, not inside it: a checkbox in an anchor would navigate. 44px hit area.
      <label className="absolute left-0 top-0 z-10 flex h-11 w-11 cursor-pointer items-center justify-center">
        <input type="checkbox" checked={selected} onChange={() => onToggle(vm.id)} aria-label={`Select ${vm.name} (card view)`} className="h-4 w-4 accent-[var(--color-accent)]" />
      </label>
    ) : null}
    <Link
      href={`/inventory/${vm.id}`}
      className={cn(
        cardClass,
        onToggle && 'pl-11',
        selected && 'border-[var(--color-accent)]/60 bg-[var(--color-surface-secondary)]',
        'block h-full p-4 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[var(--shadow-raised)] hover:border-[var(--color-accent)]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]'
      )}
    >
      {/* Primary row: name + status */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className={cn(monoClass, "truncate font-semibold text-[var(--color-text-primary)]")}>{vm.name}</h3>
          <p className={cn('mt-0.5 text-xs text-[var(--color-text-tertiary)]', monoClass)}>{vm.platform} · {vm.cluster}</p>
        </div>
        <Badge value={vm.status} type="status" size="sm" />
      </div>

      {/* Metric row: cpu / ram / storage, bento-tile mini-grid */}
      <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-lg bg-[var(--color-surface-secondary)] p-2">
        <div className="text-center">
          <p className={cn(monoClass, 'text-sm font-semibold text-[var(--color-text-primary)]')}>{vm.cpu_cores}</p>
          <p className={cardMetricLabel}>vCPU</p>
        </div>
        <div className="text-center border-x border-[var(--color-border)]">
          <p className={cn(monoClass, 'text-sm font-semibold text-[var(--color-text-primary)]')}>{formatMemory(vm.memory_mb)}</p>
          <p className={cardMetricLabel}>Memory</p>
        </div>
        <div className="text-center">
          <p className={cn(monoClass, 'text-sm font-semibold text-[var(--color-text-primary)]')}>{vm.disks?.length ? formatDisks(vm.disks.map((d) => d.size_gb)) : '—'}</p>
          <p className={cardMetricLabel}>Storage</p>
        </div>
      </div>

      {/* Badge cluster */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Badge value={vm.criticality} type="criticality" size="sm" />
        {vm.environment && <Badge value={vm.environment} type="environment" size="sm" />}
        {vm.os_family && <Badge value={vm.os_family} type="os_family" size="sm" />}
        {vm.owner && <span className="inline-flex items-center rounded-md bg-[var(--color-surface-tertiary)] px-2 py-1 text-xs font-medium text-[var(--color-text-secondary)]">{vm.owner}</span>}
        {vm.tags && vm.tags.length > 0 && (
          <span className="inline-flex items-center rounded-md bg-[var(--color-surface-tertiary)] px-2 py-1 text-xs text-[var(--color-text-tertiary)]">
            {vm.tags.slice(0, 2).join(', ')}{vm.tags.length > 2 && ` +${vm.tags.length - 2}`}
          </span>
        )}
      </div>
    </Link>
    </div>
  );
}
