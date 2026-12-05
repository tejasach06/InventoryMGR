'use client';

import { canEditInventory } from '../lib/permissions';
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { vms as vmsApi } from '../api/vms';
import { detailMessage } from '../api/core';
import type { Vm } from '../api/types';
import {
  Alert, Badge, ConfirmDialog, InlineEmptyState, PageHeader, PageTransition, SectionCard, SectionNav, Skeleton, Spinner, ProgressBar,
  cardClass, dangerButtonClass, inputClass, labelClass, monoClass, secondaryButtonClass,
  tableBodyClass, tableCellClass, tableClass, tableHeadClass, tableRowClass, tableWrapClass,
} from '../components/ui';
import { cn } from '../lib/classNames';
import { useCurrentUser } from '../components/AuthContext';
import { formatMemory } from '../lib/units';
import { humanize } from '../lib/inventoryFilters';

const dtClass = 'text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-text-secondary)]';
const rowClass = 'grid grid-cols-[minmax(0,1fr)] items-start gap-5 scroll-mt-[calc(var(--app-header-h)+4rem)] lg:grid-cols-2';
const sentence = (v: string) => { const t = humanize(v); return t.charAt(0).toUpperCase() + t.slice(1); };

/* Grid items need min-w-0 so wide tables scroll inside their card instead of widening the page. */
function Cell({ children }: { children: ReactNode }) {
  return <div className="min-w-0">{children}</div>;
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    setTimeout(() => setState('idle'), 2000);
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void copy();
      }}
      aria-label={`${label}: ${text}`}
      title={`${label}: ${text}`}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-tertiary)] hover:text-[var(--color-text-primary)] transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]"
    >
      {state === 'copied' ? (
        <>
          <svg className="h-3 w-3 text-[var(--color-status-running)]" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M2.5 6L5 8.5L9.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="text-[var(--color-status-running)] font-semibold">Copied!</span>
        </>
      ) : state === 'failed' ? (
        <span className="text-[var(--color-criticality-critical)] font-semibold">Copy failed</span>
      ) : (
        <>
          <svg className="h-3 w-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="4" y="4" width="6.5" height="6.5" rx="1" />
            <path d="M2.5 8V2.5A1 1 0 0 1 3.5 1.5H8" strokeLinecap="round" />
          </svg>
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
function RemoveRowButton({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="p-1 text-[var(--color-text-tertiary)] hover:bg-[var(--color-criticality-critical-bg)] hover:text-[var(--color-criticality-critical)] rounded transition-colors"
      title={title}
    >
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M3 4h10M6 4V2.5h4V4M5 4v9a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1V4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}


function Field({
  label,
  value,
  mono = false,
  badgeType,
  copyable = false,
  hint,
}: {
  label: string;
  value: string | number | boolean | null | undefined;
  mono?: boolean;
  badgeType?: 'status' | 'criticality' | 'environment' | 'platform' | 'os_family';
  copyable?: boolean;
  hint?: string;
}) {
  const display = value === null || value === undefined || value === ''
    ? '—' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
  const empty = display === '—';
  return (
    <div className="py-2">
      <dt className={dtClass}>
        {hint ? <span title={hint} className="cursor-help underline decoration-dotted underline-offset-4">{label}</span> : label}
      </dt>
      <dd className={`mt-1 flex items-center gap-2 break-words ${mono && !empty ? monoClass : ''} ${empty ? 'text-[var(--color-text-tertiary)]' : 'text-[var(--color-text-primary)]'}`}>
        {badgeType && !empty ? <Badge value={String(value)} type={badgeType} size="md" /> : <span className="min-w-0 break-words">{display}</span>}
        {copyable && !empty && typeof value === 'string' && <CopyButton text={value} />}
      </dd>
    </div>
  );
}


function HealthScore({ score }: { score: number }) {
  const colorVar = score >= 75 ? 'var(--color-status-running)' : score >= 50 ? 'var(--color-criticality-medium)' : 'var(--color-criticality-critical)';
  return (
    <div className="flex items-center gap-3">
      <div className="flex-1">
        <ProgressBar value={score} label="Health score" colorVar={colorVar} />
      </div>
      <span className="w-10 text-right text-sm font-semibold tabular-nums text-[var(--color-text-secondary)]">{score}%</span>
    </div>
  );
}

function AddRowForm({ fields, required, onSubmit, pending }: {
  fields: Array<{ name: string; label: string }>;
  required: string[];
  onSubmit: (values: Record<string, string>) => void;
  pending: boolean;
}) {
  const blank = () => Object.fromEntries(fields.map((f) => [f.name, '']));
  const [values, setValues] = useState<Record<string, string>>(blank);
  const missing = required.some((n) => !values[n].trim());
  function submit() {
    onSubmit(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()])));
    setValues(blank());
  }
  return (
    <div className="mt-3 border-t border-[var(--color-border)] pt-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={f.name} className="flex flex-col gap-1">
            <span className={labelClass}>{f.label}</span>
            <input value={values[f.name]}
              onChange={(e) => setValues((c) => ({ ...c, [f.name]: e.target.value }))}
              placeholder={f.label}
              className={inputClass} />
          </label>
        ))}
      </div>
      <button type="button" onClick={submit} disabled={pending || missing}
        className={`${secondaryButtonClass} mt-3`}>
        {pending ? <Spinner /> : null}+ Add
      </button>
    </div>
  );
}

function EditInFormLink({ vmId }: { vmId: string }) {
  return (
    <div className="mt-3 border-t border-[var(--color-border)] pt-3">
      <Link
        href={`/inventory/${vmId}/edit`}
        className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--color-accent)] hover:bg-[var(--color-surface-tertiary)] hover:underline transition-colors"
      >
        Edit in form
      </Link>
    </div>
  );
}

function DisksPanel({ vm, canEdit }: { vm: Vm; canEdit: boolean }) {
  return (
    <div>
      {vm.disks.length === 0 ? <InlineEmptyState title="No disks configured" body="Disks are managed in the VM form." /> : (
        <div className={tableWrapClass}>
          <table className={tableClass}>
            <thead className={tableHeadClass}>
              <tr>
                <th scope="col" className="px-4 py-3">Name</th>
                <th scope="col" className="px-4 py-3">Storage</th>
                <th scope="col" className="px-4 py-3">Size (GB)</th>
                <th scope="col" className="px-4 py-3">Type</th>
              </tr>
            </thead>
            <tbody className={tableBodyClass}>
              {vm.disks.map((d) => (
                <tr key={d.id} className={tableRowClass}>
                  <td className={cn(tableCellClass, 'font-mono text-[var(--color-text-primary)]')}>{d.disk_name}</td>
                  <td className={cn(tableCellClass, 'text-[var(--color-text-secondary)]')}>{d.storage_name ?? '—'}</td>
                  <td className={cn(tableCellClass, 'tabular-nums text-[var(--color-text-primary)]')}>{d.size_gb}</td>
                  <td className={cn(tableCellClass, 'text-[var(--color-text-secondary)]')}>{d.storage_type ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canEdit && <EditInFormLink vmId={vm.id} />}
    </div>
  );
}

function NetworksPanel({ vm, canEdit }: { vm: Vm; canEdit: boolean }) {
  return (
    <div>
      {vm.networks.length === 0 ? <InlineEmptyState title="No network entries configured" body="IP addresses are managed in the VM form." /> : (
        <div className={tableWrapClass}>
          <table className={tableClass}>
            <thead className={tableHeadClass}>
              <tr>
                <th scope="col" className="px-4 py-3">IP Address</th>
                <th scope="col" className="px-4 py-3">Role</th>
              </tr>
            </thead>
            <tbody className={tableBodyClass}>
              {vm.networks.map((n) => {
                const targets = n.role === 'public'
                  ? (vm.ip_mappings ?? []).filter((m) => m.public_ip === n.ip_address).map((m) => m.private_ip)
                  : [];
                const sources = n.role === 'private'
                  ? (vm.ip_mappings ?? []).filter((m) => m.private_ip === n.ip_address).map((m) => m.public_ip)
                  : [];

                return (
                  <tr key={n.id} className={tableRowClass}>
                    <td className={cn(tableCellClass, 'font-mono text-[var(--color-text-primary)]')}>
                      <div className="flex items-center gap-1.5">
                        <span>{n.ip_address}</span>
                        <CopyButton text={n.ip_address} />
                      </div>
                      {targets.length > 0 ? (
                        <div className="mt-1 text-xs font-sans text-[var(--color-text-secondary)]">
                          <span className="font-semibold text-[var(--color-text-secondary)] mr-1">Mapped to:</span>
                          <span className="font-mono text-[var(--color-text-primary)]">{targets.join(', ')}</span>
                        </div>
                      ) : null}
                      {sources.length > 0 ? (
                        <div className="mt-1 text-xs font-sans text-[var(--color-text-secondary)]">
                          <span className="font-semibold text-[var(--color-text-secondary)] mr-1">Mapped from:</span>
                          <span className="font-mono text-[var(--color-text-primary)]">{sources.join(', ')}</span>
                        </div>
                      ) : null}
                    </td>
                    <td className={cn(tableCellClass, 'capitalize text-[var(--color-text-secondary)]')}>{n.role}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {canEdit && <EditInFormLink vmId={vm.id} />}
    </div>
  );
}

function ApplicationsPanel({ vm, canEdit }: { vm: Vm; canEdit: boolean }) {
  const qc = useQueryClient();
  const [deleteAppId, setDeleteAppId] = useState<string | null>(null);
  const addMut = useMutation({
    mutationFn: (v: Record<string, string>) => vmsApi.addApplication(vm.id, {
      app_name: v.app_name, app_owner: null, description: v.description || null,
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vm', vm.id] }),
  });
  const delMut = useMutation({
    mutationFn: (id: string) => vmsApi.deleteApplication(vm.id, id),
    onSuccess: () => {
      setDeleteAppId(null);
      qc.invalidateQueries({ queryKey: ['vm', vm.id] });
    },
  });
  const appToDelete = vm.applications.find((a) => a.id === deleteAppId);

  return (
    <div>
      {delMut.isError && <Alert>{detailMessage(delMut.error)}</Alert>}
      <ConfirmDialog
        open={Boolean(deleteAppId)}
        title="Remove Application"
        confirmLabel="Remove Application"
        tone="danger"
        body={`Are you sure you want to remove ${appToDelete?.app_name ?? 'this application'} from ${vm.name}?`}
        pending={delMut.isPending}
        onConfirm={() => deleteAppId && delMut.mutate(deleteAppId)}
        onCancel={() => setDeleteAppId(null)}
      />
      {vm.applications.length === 0 ? (
        <InlineEmptyState title="No applications linked" body={canEdit ? 'Add an application below to track what runs on this VM.' : 'No applications are recorded for this VM.'} />
      ) : (
        <ul className="space-y-1">
          {vm.applications.map((a) => (
            <li key={a.id} className="flex items-center justify-between rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-3 py-2">
              <div className="min-w-0">
                <span className="font-medium text-[var(--color-text-primary)]">{a.app_name}</span>
                {a.description && <p className="mt-0.5 text-xs text-[var(--color-text-secondary)]">{a.description}</p>}
              </div>
              {canEdit && <RemoveRowButton onClick={() => setDeleteAppId(a.id)} title={`Remove ${a.app_name}`} />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <AddRowForm fields={[
          { name: 'app_name', label: 'Application name' },
          { name: 'description', label: 'Description' },
        ]} required={['app_name']} onSubmit={(v) => addMut.mutate(v)} pending={addMut.isPending} />
      )}
      {addMut.isError && <Alert>{detailMessage(addMut.error)}</Alert>}
    </div>
  );
}


function AuditPanel({ vmId }: { vmId: string }) {
  const auditQ = useQuery({ queryKey: ['audit', vmId], queryFn: () => vmsApi.getAuditLog(vmId) });
  if (auditQ.isLoading) return <Skeleton className="h-24" />;
  if (!auditQ.data?.length) return <InlineEmptyState title="No changes recorded yet" body="Audit entries appear here as this VM's fields are edited." />;
  return (
    <div className={tableWrapClass}>
      <table className={tableClass}>
        <thead className={tableHeadClass}>
          <tr>
            <th scope="col" className="px-4 py-3">Date</th>
            <th scope="col" className="px-4 py-3">User</th>
            <th scope="col" className="px-4 py-3">Field</th>
            <th scope="col" className="px-4 py-3">Old</th>
            <th scope="col" className="px-4 py-3">New</th>
          </tr>
        </thead>
        <tbody className={tableBodyClass}>
          {auditQ.data.map((e) => (
            <tr key={e.id} className={tableRowClass}>
              <td className={cn(tableCellClass, 'whitespace-nowrap tabular-nums text-[var(--color-text-secondary)]')}>{new Date(e.changed_at).toLocaleString()}</td>
              <td className={cn(tableCellClass, 'text-[var(--color-text-primary)]')}>{e.user?.email ?? '—'}</td>
              <td className={cn(tableCellClass, 'font-mono text-[var(--color-text-primary)]')}>{e.field_name}</td>
              <td className={cn(tableCellClass, 'min-w-[10rem] max-w-md whitespace-normal break-words text-[var(--color-text-secondary)]')}>{e.old_value ?? '—'}</td>
              <td className={cn(tableCellClass, 'min-w-[10rem] max-w-md whitespace-normal break-words text-[var(--color-text-primary)]')}>{e.new_value ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function VmDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const router = useRouter();
  const qc = useQueryClient();

  const vmQ = useQuery({ queryKey: ['vm', id], queryFn: () => vmsApi.getVm(id) });
  const vm = vmQ.data;

  const cloneMut = useMutation({
    mutationFn: () => vmsApi.cloneVm(id),
    onSuccess: (cloned) => { qc.setQueryData(['vm', cloned.id], cloned); router.push(`/inventory/${cloned.id}`); },
  });
  const deleteMut = useMutation({
    mutationFn: () => vmsApi.deleteVm(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['vms'] }); router.push('/inventory'); },
  });
  const user = useCurrentUser();
  const canEdit = canEditInventory(user.role);
  const canDelete = user.role === 'admin';
  const [confirmClone, setConfirmClone] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (vmQ.isLoading) return (
    <PageTransition>
      <div className="space-y-5" role="status" aria-label="Loading">
        <div className="flex items-center gap-3"><Skeleton className="h-7 w-48" /><Skeleton className="h-5 w-16" /></div>
        {[1, 2, 3, 4].map((s) => (
          <div key={s} className={cardClass + ' space-y-3'}>
            <Skeleton className="h-4 w-32" />
            <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((f) => <div key={f}><Skeleton className="mb-2 h-3 w-20" /><Skeleton className="h-4 w-32" /></div>)}
            </div>
          </div>
        ))}
      </div>
    </PageTransition>
  );
  if (vmQ.isError) return <PageTransition><Alert>{detailMessage(vmQ.error)}</Alert></PageTransition>;
  if (!vm) return null;

  const totalStorageGb = vm.disks?.reduce((acc, d) => acc + (d.size_gb || 0), 0) ?? 0;
  const primaryIp = vm.networks?.find((n) => n.role === 'private')?.ip_address ?? vm.networks?.[0]?.ip_address;
  const location = [vm.cluster, vm.node].filter(Boolean).join(' / ') || 'Not assigned';
  // Distribution names often already carry the version ("AlmaLinux 9.3").
  const osName = [vm.os_distribution, vm.os_version && !vm.os_distribution?.includes(vm.os_version) ? vm.os_version : null]
    .filter(Boolean).join(' ') || null;
  const healthApplies = vm.status !== 'decommissioned';

  return (
    <PageTransition>
      <section className="mx-auto w-full max-w-5xl space-y-5 2xl:max-w-6xl">
        <PageHeader
          title={vm.name}
          context="Virtual machine"
          description="Configuration, ownership, health, and audited changes."
          actions={
            <>
              <button className={secondaryButtonClass} onClick={() => router.push('/inventory')}>← Back</button>
              {canEdit && <Link className={secondaryButtonClass} href={`/inventory/${id}/edit`}>Edit</Link>}
              {canEdit && (
                <button className={secondaryButtonClass} onClick={() => setConfirmClone(true)} disabled={cloneMut.isPending}>
                  {cloneMut.isPending && <Spinner />} Clone
                </button>
              )}
              {canDelete && (
                <button className={dangerButtonClass} onClick={() => setConfirmDelete(true)} disabled={deleteMut.isPending}>
                  {deleteMut.isPending && <Spinner />} Delete
                </button>
              )}
            </>
          }
        />

        {(cloneMut.isError || deleteMut.isError) && <Alert>{detailMessage(cloneMut.error ?? deleteMut.error)}</Alert>}

        <ConfirmDialog open={confirmClone} title="Clone VM" confirmLabel="Clone VM" tone="primary"
          body={`Create a copy of "${vm.name}" with matching hardware, network, and OS parameters? You will be taken to the new record upon creation.`}
          pending={cloneMut.isPending}
          onConfirm={() => cloneMut.mutate()}
          onCancel={() => setConfirmClone(false)} />

        <ConfirmDialog open={confirmDelete} title="Delete VM" confirmLabel="Delete VM" tone="danger"
          body={`Delete VM ${vm.name}? This cannot be undone.`}
          pending={deleteMut.isPending}
          onConfirm={() => deleteMut.mutate()}
          onCancel={() => setConfirmDelete(false)} />

        {/* Nav entries follow reading order; each id starts its own row so the active-section logic is unambiguous. */}
        <SectionNav titles={['Overview', 'Details', 'Storage & Network', 'Operations', 'Audit History']} />

        <section id="overview" className="scroll-mt-[calc(var(--app-header-h)+4rem)] rounded-xl border border-[var(--color-border)]/70 bg-[var(--color-surface)] p-5 shadow-[var(--shadow-raised)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--color-border)] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge value={sentence(vm.status)} type="status" size="md" />
              <Badge value={vm.platform} type="platform" size="md" />
              <Badge value={vm.environment} type="environment" size="md" />
              <Badge value={vm.criticality} type="criticality" size="md" />
              {vm.os_family && <Badge value={sentence(vm.os_family)} type="os_family" size="md" />}
            </div>
            <div className="flex items-center gap-3 w-full sm:w-auto">
              <span
                title="Record completeness: description, owner, applications, network, disks, monitoring and decommission date. It is not live health."
                className={`${dtClass} cursor-help underline decoration-dotted underline-offset-4`}
              >Health score</span>
              <div className="flex-1 sm:w-48">
                {healthApplies ? <HealthScore score={vm.health_score} /> : (
                  <span className="text-sm text-[var(--color-text-tertiary)]" title="Not scored for decommissioned VMs">n/a</span>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 rounded-lg bg-[var(--color-surface-secondary)] p-3">
              <p className={dtClass}>Primary IP</p>
              <div className="mt-1 flex items-center justify-between gap-1">
                <span className={`${monoClass} text-sm font-semibold text-[var(--color-text-primary)]`}>{primaryIp ?? '—'}</span>
                {primaryIp && <CopyButton text={primaryIp} label="Copy IP" />}
              </div>
            </div>
            <div className="min-w-0 rounded-lg bg-[var(--color-surface-secondary)] p-3">
              <p className={dtClass}>Virtual hosts</p>
              <div className="mt-1 flex items-start justify-between gap-1">
                <span className="flex flex-wrap gap-1 min-w-0">
                  {vm.virtual_hosts && vm.virtual_hosts.length > 0 ? vm.virtual_hosts.map((host) => (
                    <span key={host} className={`${monoClass} text-sm font-semibold text-[var(--color-text-primary)] truncate rounded border border-[var(--color-border)] px-1.5 py-0.5`} title={host}>{host}</span>
                  )) : <span className={`${monoClass} text-sm text-[var(--color-text-primary)]`}>—</span>}
                </span>
                {vm.virtual_hosts && vm.virtual_hosts.length > 0 && <CopyButton text={vm.virtual_hosts.join('\n')} label="Copy virtual hosts" />}
              </div>
            </div>
            <div className="min-w-0 rounded-lg bg-[var(--color-surface-secondary)] p-3">
              <p className={dtClass}>vCPU, Memory & Storage</p>
              <p className={`${monoClass} mt-1 text-sm font-semibold text-[var(--color-text-primary)]`}>
                {vm.cpu_cores} vCPU · {vm.memory_mb ? formatMemory(vm.memory_mb) : '—'}{totalStorageGb ? ` · ${totalStorageGb} GB` : ''}
              </p>
            </div>
            <div className="min-w-0 rounded-lg bg-[var(--color-surface-secondary)] p-3">
              <p className={dtClass}>Cluster / Node</p>
              <p className={`${monoClass} mt-1 text-sm font-semibold text-[var(--color-text-primary)] truncate`} title={location}>{location}</p>
            </div>
          </div>
        </section>

        <div id="details" className={rowClass}>
          <Cell>
            <SectionCard title="General & Hardware Information">
              <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                <Field label="Hostname" value={vm.name} copyable />
                <Field label="VM ID" value={vm.external_id} mono copyable />
                <Field label="SR-ID" value={vm.sr_id} mono copyable hint="Service request reference recorded for this VM." />
                <Field label="Datacenter" value={vm.datacenter} />
                <Field label="Operating system" value={osName} />
                <Field label="Tags" value={vm.tags.join(', ') || null} />
                {vm.description && (
                  <div className="sm:col-span-2 py-2">
                    <dt className={dtClass}>Description</dt>
                    <dd className="mt-1 text-sm text-[var(--color-text-primary)]">{vm.description}</dd>
                  </div>
                )}
              </dl>
            </SectionCard>
          </Cell>
          <Cell>
            <SectionCard title="Ownership & Governance">
              <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                <Field label="Owner" value={vm.owner} />
                <Field label="Business Owner" value={vm.business_owner} />
                <Field label="Technical Owner" value={vm.technical_owner} />
                <Field label="VM Type" value={vm.vm_type ? sentence(vm.vm_type) : null} />
              </dl>
            </SectionCard>
          </Cell>
        </div>

        <div id="storage-network" className={rowClass}>
          <Cell>
            <SectionCard title="Storage Configuration">
              <DisksPanel vm={vm} canEdit={canEdit} />
            </SectionCard>
          </Cell>
          <Cell>
            <SectionCard title="Network Configuration">
              <NetworksPanel vm={vm} canEdit={canEdit} />
            </SectionCard>
          </Cell>
        </div>

        <div id="operations" className={rowClass}>
          <Cell>
            <SectionCard title="Applications">
              <ApplicationsPanel vm={vm} canEdit={canEdit} />
            </SectionCard>
          </Cell>
          <Cell>
            <SectionCard title="Operational Controls & Security">
              <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                <Field label="Monitoring Enabled" value={vm.monitoring_enabled} />
                <Field label="Backup Enabled" value={vm.backup_enabled} />
                <Field label="Backup Location" value={vm.backup_location} />
                <Field label="HA Enabled" value={vm.ha_enabled} />
                <Field label="PMP Access" value={vm.pmp_enabled} hint="Whether PMP remote access is enabled for this VM." />
                <Field label="Last Verified" value={vm.last_verified_at} />
                <Field label="Decommission Date" value={vm.decommission_date} />
                <Field label="Last Patch Date" value={vm.last_patch_date} />
                <Field label="Last Vuln Scan" value={vm.last_vuln_scan_date} />
                {vm.security_remarks && (
                  <div className="sm:col-span-2 py-2">
                    <dt className={dtClass}>Security remarks</dt>
                    <dd className="mt-1 whitespace-pre-wrap break-words text-sm text-[var(--color-text-primary)]">{vm.security_remarks}</dd>
                  </div>
                )}
              </dl>
            </SectionCard>
          </Cell>
        </div>

        <SectionCard title="Audit History">
          <AuditPanel vmId={vm.id} />
        </SectionCard>
      </section>
    </PageTransition>
  );
}
