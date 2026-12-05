'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { Vm } from '../api/types';
import {
  Badge,
  Spinner,
  inputClass,
  monoClass,
  selectClass,
  tableBodyClass,
  tableCellClass,
  tableClass,
  tableHeadClass,
  tableRowClass,
  tableWrapClass,
} from './ui';
import { COLUMN_LABELS } from '../lib/columns';
import { SORTABLE_COLUMNS, humanize } from '../lib/inventoryFilters';
import { formatMemory } from '../lib/units';
import { cn } from '../lib/classNames';

export type EditableField = 'status' | 'environment' | 'criticality' | 'owner';
// Editing starts only from this pencil; a native button gives Enter/Space for free. Hidden until the
// cell is hovered or focused (or on touch), but always in the tab order.
function CellTrigger({ editable, label, editKey, onEdit, children }: { editable: boolean; label: string; editKey: string; onEdit: (width: number) => void; children: React.ReactNode }) {
  if (!editable) return <>{children}</>;
  return (
    <div className="flex items-center gap-1">
      {children}
      <button
        type="button"
        aria-label={label}
        data-edit-key={editKey}
        onClick={(e) => { onEdit((e.currentTarget.closest('td') as HTMLTableCellElement).offsetWidth); }}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--color-text-tertiary)] opacity-0 transition-opacity hover:text-[var(--color-text-primary)] focus-visible:opacity-100 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100 pointer-coarse:opacity-100"
      >
        <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M11 2.5l2.5 2.5L5.5 13H3v-2.5L11 2.5z" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}

const EDITABLE_FIELDS: readonly EditableField[] = ['status', 'environment', 'criticality', 'owner'];

function formatDate(iso?: string): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
}

function SortIcon({ direction }: { direction: 'asc' | 'desc' | null }) {
  return (
    <svg className={cn('h-3 w-3 transition-opacity', direction ? 'opacity-100 text-[var(--color-accent)]' : 'opacity-30')} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
      {direction === 'desc' ? (
        <path d="M3 4.5L6 8l3-3.5" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <path d="M3 7.5L6 4l3 3.5" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

export function VmTable({
  vms,
  columns,
  selectedIds,
  onToggle,
  onToggleAll,
  sortKey,
  sortDir,
  onSort,
  canEdit = false,
  onUpdateCell,
  density = 'comfortable',
}: {
  vms: Vm[];
  columns: { key: string }[];
  selectedIds: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[]) => void;
  sortKey: string | null;
  sortDir: 'asc' | 'desc';
  onSort: (key: string) => void;
  canEdit?: boolean;
  onUpdateCell?: (vmId: string, field: EditableField, value: string) => Promise<void>;
  density?: 'comfortable' | 'compact';
}) {
  const [editingCell, setEditingCell] = useState<{ vmId: string; field: string } | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editWidth, setEditWidth] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const startEdit = (vmId: string, field: EditableField, initialVal: string, width: number) => {
    if (!canEdit) return;
    setEditingCell({ vmId, field });
    setEditValue(initialVal ?? '');
    setEditWidth(width);
  };

  const cancelEdit = () => {
    // The pencil unmounts while editing, so focus would fall to <body>. Hand it back once it remounts,
    // found by vmId:field so VMs that share a name cannot collide.
    const key = editingCell ? `${editingCell.vmId}:${editingCell.field}` : null;
    setEditingCell(null);
    setEditValue('');
    setEditWidth(null);
    if (key) {
      requestAnimationFrame(() => {
        Array.from(document.querySelectorAll<HTMLElement>('button[data-edit-key]')).find((b) => b.dataset.editKey === key)?.focus();
      });
    }
  };

  const commitEdit = async () => {
    if (!editingCell || !onUpdateCell) return;
    try {
      setIsSaving(true);
      await onUpdateCell(editingCell.vmId, editingCell.field as EditableField, editValue);
    } catch {
      // handled by parent toast/alert
    } finally {
      setIsSaving(false);
      setEditingCell(null);
      setEditWidth(null);
    }
  };
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = selectedIds.size > 0 && selectedIds.size < vms.length;
  }, [selectedIds, vms.length]);

  // sticky + overflow-x:auto pins the header to the wrapper, not the viewport. So clip (no scroll
  // container, header sticks to the viewport) while the table fits, and scroll only when it overflows.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [columns, vms.length]);

  const compact = density === 'compact';
  const cellPad = compact ? { paddingBlock: '0.25rem' } : undefined;
  const hasStatusColumn = columns.some((c) => c.key === 'status');
  const hasNameColumn = columns.some((c) => c.key === 'name');

  return (
    // Wide state: the wrapper must scroll sideways, which makes it the sticky container. Cap its height to the
    // viewport so the header sticks inside it and the horizontal scrollbar stays on screen, not 3000px down.
    <div ref={wrapRef} className={tableWrapClass} style={overflows ? { overflow: 'auto', maxHeight: 'calc(100vh - 14rem)' } : { overflowX: 'clip' }}>
      <table className={tableClass} style={{ '--row-height': compact ? '2.125rem' : 'var(--row-height-comfortable)' } as React.CSSProperties}>
        <caption className="sr-only">Virtual machines</caption>
        {/* --app-header-h is the sticky mobile header height (Layout.tsx), 0 on desktop where the sidebar has no top bar */}
        <thead className={tableHeadClass} style={{ top: overflows ? 0 : 'var(--table-sticky-top, var(--app-header-h, 0px))' }}>
          <tr>
            <th scope="col" className="px-4 py-3 w-10" style={cellPad}>
              <label className="inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center p-1 -m-1">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  className="h-4 w-4 rounded border-[var(--color-border)] text-[var(--color-accent)] focus:ring-[var(--color-accent)]"
                  checked={selectedIds.size === vms.length && vms.length > 0}
                  onChange={() => onToggleAll(vms.map((v) => v.id))}
                  aria-label="Select all"
                />
              </label>
            </th>
            {columns.map((col) => {
              const sortable = SORTABLE_COLUMNS.has(col.key);
              const active = sortKey === col.key || (col.key === 'health_score' && sortKey === 'health') || (col.key === 'health' && sortKey === 'health_score');
              const ariaSort = sortable ? (active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined;
              return (
                <th key={col.key} scope="col" className="px-4 py-3" aria-sort={ariaSort} style={cellPad}>
                  {sortable ? (
                    <button
                      type="button"
                      onClick={() => onSort(col.key)}
                      className="inline-flex items-center gap-1 font-medium uppercase tracking-[0.08em] text-[0.7rem] hover:text-[var(--color-text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] rounded"
                    >
                      {COLUMN_LABELS[col.key as keyof typeof COLUMN_LABELS] || col.key}
                      <SortIcon direction={active ? sortDir : null} />
                    </button>
                  ) : (
                    <span className="font-medium">{COLUMN_LABELS[col.key as keyof typeof COLUMN_LABELS] || col.key}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className={tableBodyClass}>
          {vms.map((vm) => {
            const isSelected = selectedIds.has(vm.id);

            return (
              <tr
                key={vm.id}
                className={cn(tableRowClass, 'h-[var(--row-height)]', isSelected && 'bg-[var(--color-accent)]/10')}
              >
                <td className="py-3 pl-3 pr-4" style={cellPad}>
                  <div className="inline-flex items-center gap-2">
                    <label className="inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center p-1 -m-1">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-[var(--color-border)] text-[var(--color-accent)] focus:ring-[var(--color-accent)]"
                        checked={isSelected}
                        onChange={() => onToggle(vm.id)}
                        aria-label={`Select ${vm.name}`}
                      />
                    </label>
                    {!hasStatusColumn && !hasNameColumn && (
                      <Badge value={vm.status} type="status" />
                    )}
                  </div>
                </td>
                {columns.map((col) => {
                  const isEditing = editingCell?.vmId === vm.id && editingCell?.field === col.key;
                  const isEditable = canEdit && EDITABLE_FIELDS.includes(col.key as EditableField);
                  return (
                    <td
                      key={col.key}
                      data-testid={`cell-${col.key}`}
                      className={cn(
                        tableCellClass,
                        col.key === 'name' && 'font-medium',
                        isEditable && !isEditing && 'group/cell'
                      )}
                      style={isEditing ? { ...cellPad, width: editWidth ?? undefined } : cellPad}
                    >
                      {isEditing ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          {col.key === 'status' && (
                            <select
                              autoFocus
                              className={cn(selectClass, 'px-2 py-1')}
                              value={editValue}
                              disabled={isSaving}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') cancelEdit(); }}
                              onBlur={commitEdit}
                            >
                              {['running', 'powered_off', 'decommissioned'].map((opt) => (
                                <option key={opt} value={opt}>{humanize(opt)}</option>
                              ))}
                            </select>
                          )}
                          {col.key === 'environment' && (
                            <select
                              autoFocus
                              className={cn(selectClass, 'px-2 py-1')}
                              value={editValue}
                              disabled={isSaving}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') cancelEdit(); }}
                              onBlur={commitEdit}
                            >
                              {['production', 'development', 'testing', 'uat', 'dr', 'staging', 'sandbox'].map((opt) => (
                                <option key={opt} value={opt}>{humanize(opt)}</option>
                              ))}
                            </select>
                          )}
                          {col.key === 'criticality' && (
                            <select
                              autoFocus
                              className={cn(selectClass, 'px-2 py-1')}
                              value={editValue}
                              disabled={isSaving}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') cancelEdit(); }}
                              onBlur={commitEdit}
                            >
                              {['critical', 'high', 'medium', 'low'].map((opt) => (
                                <option key={opt} value={opt}>{humanize(opt)}</option>
                              ))}
                            </select>
                          )}
                          {col.key === 'owner' && (
                            <input
                              autoFocus
                              type="text"
                              className={cn(inputClass, 'px-2 py-1')}
                              value={editValue}
                              disabled={isSaving}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') cancelEdit(); }}
                              onBlur={commitEdit}
                            />
                          )}
                          {isSaving ? <Spinner /> : null}
                        </div>
                      ) : (
                        <CellTrigger
                          editable={isEditable}
                          label={`Edit ${COLUMN_LABELS[col.key as keyof typeof COLUMN_LABELS] || col.key} for ${vm.name}`}
                          editKey={`${vm.id}:${col.key}`}
                          onEdit={(width) => startEdit(vm.id, col.key as EditableField, String(vm[col.key as EditableField] ?? ''), width)}
                        >
                          {col.key === 'name' && (
                            <div className="inline-flex items-center gap-2">
                              <Link href={`/inventory/${vm.id}`} className={cn(monoClass, "font-medium text-[var(--color-text-primary)] transition-colors hover:text-[var(--color-accent-text)]")}>
                                {vm.name}
                              </Link>
                              {!hasStatusColumn && <Badge value={vm.status} type="status" />}
                            </div>
                          )}
                          {col.key === 'platform' && <Badge value={vm.platform} type="platform" />}
                          {col.key === 'cluster' && <span className={cn(monoClass, "truncate max-w-[180px]")}>{vm.cluster}</span>}
                          {col.key === 'node' && <span className={cn(monoClass, "truncate max-w-[180px]")}>{vm.node}</span>}
                          {col.key === 'status' && <Badge value={vm.status} type="status" />}
                          {col.key === 'environment' && <Badge value={vm.environment} type="environment" />}
                          {col.key === 'criticality' && <Badge value={vm.criticality} type="criticality" />}
                          {col.key === 'os_family' && <Badge value={vm.os_family ?? 'unknown'} type="os_family" />}
                          {col.key === 'owner' && <span className="truncate max-w-xs">{vm.owner ?? ''}</span>}
                          {col.key === 'monitoring_enabled' && <span>{vm.monitoring_enabled ? 'Enabled' : 'Disabled'}</span>}
                          {col.key === 'pmp_enabled' && <span>{vm.pmp_enabled ? 'Enabled' : 'Disabled'}</span>}
                          {col.key === 'backup_enabled' && <span>{vm.backup_enabled ? 'Enabled' : 'Disabled'}</span>}
                          {col.key === 'ha_enabled' && <span>{vm.ha_enabled ? 'Enabled' : 'Disabled'}</span>}
                          {col.key === 'vm_type' && <span className="capitalize">{vm.vm_type}</span>}
                          {col.key === 'datacenter' && <span className="truncate max-w-[180px]">{vm.datacenter ?? '—'}</span>}
                          {col.key === 'business_owner' && <span className="truncate max-w-xs">{vm.business_owner ?? '—'}</span>}
                          {col.key === 'technical_owner' && <span className="truncate max-w-xs">{vm.technical_owner ?? '—'}</span>}
                          {col.key === 'updated_at' && <span className={monoClass}>{formatDate(vm.updated_at)}</span>}
                          {col.key === 'created_at' && <span className={monoClass}>{formatDate(vm.created_at)}</span>}
                          {(col.key === 'health' || col.key === 'health_score') && <span className={monoClass}>{vm.health_score}</span>}
                          {col.key === 'cpu_cores' && <span className={monoClass}>{vm.cpu_cores} vCPU</span>}
                          {col.key === 'memory_mb' && <span className={monoClass}>{formatMemory(vm.memory_mb)}</span>}
                          {col.key === 'virtual_hosts' && (
                            <span className="flex flex-wrap gap-1 max-w-xs">
                              {(vm.virtual_hosts ?? []).map((host) => (
                                <span key={host} className={cn(monoClass, "truncate max-w-full rounded border border-[var(--color-border)] px-1.5 py-0.5 text-xs")} title={host}>{host}</span>
                              ))}
                            </span>
                          )}
                          {col.key === 'private_ip' && <span className={monoClass}>{vm.networks?.find((n) => n.role === 'private')?.ip_address ?? '—'}</span>}
                          {col.key === 'public_ip' && <span className={monoClass}>{vm.networks?.find((n) => n.role === 'public')?.ip_address ?? '—'}</span>}
                          {col.key === 'backup_ip' && <span className={monoClass}>{vm.networks?.find((n) => n.role === 'backup')?.ip_address ?? '—'}</span>}
                          {col.key === 'tags' && Boolean(vm.tags?.length) && (
                            <span className="inline-flex items-center gap-1 flex-wrap">
                              {vm.tags.slice(0, 3).map((t) => (
                                <span key={t} className="inline-flex items-center rounded bg-[var(--color-surface-tertiary)] px-1.5 py-0.5 text-xs text-[var(--color-text-tertiary)]">{t}</span>
                              ))}
                              {vm.tags.length > 3 && <span className="text-xs text-[var(--color-text-tertiary)]">+{vm.tags.length - 3}</span>}
                            </span>
                          )}
                        </CellTrigger>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
