'use client';

import type { Dispatch, SetStateAction } from 'react';
import type { NetworkRole } from '../../api/types';
import {
  RemoveButton, helpTextClass, inputClass, labelClass, secondaryButtonClass, selectClass,
} from '../ui';
import { cn } from '../../lib/classNames';
import {
  isValidIpv4,
  parseIpPaste,
  type DraftMapping,
  type IpRow,
} from '../../hooks/useVmNetworkState';

export function IpRows({
  ips,
  createRowId,
  onUpdate,
  onRequestRemove,
  onAdd,
  onPasteReplace,
}: {
  ips: IpRow[];
  createRowId: () => string;
  onUpdate: (i: number, patch: Partial<IpRow>) => void;
  onRequestRemove: (i: number) => void;
  onAdd: () => void;
  onPasteReplace: (rows: IpRow[]) => void;
}) {
  const gridClass = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_12rem_2.5rem] lg:items-end';
  return (
    <div>
      <p className={labelClass}>IP addresses</p>
      <p className={helpTextClass}>Paste a semicolon- or comma-separated list into the first address field to add several at once.</p>
      <div className="mt-3 space-y-3">
        <div className={cn(gridClass, 'hidden lg:grid')}>
          <span className={labelClass}>Address</span>
          <span className={labelClass}>Role</span>
          <span aria-hidden="true" />
        </div>
        {ips.map((r, i) => (
          <div key={r.rowId} className={gridClass}>
            <label className="flex flex-col gap-1">
              <span className={cn(labelClass, 'lg:hidden')}>IP Address {i + 1}</span>
              <input aria-label={`IP address ${i + 1}`} className={cn(inputClass, 'font-mono')} type="text" placeholder="e.g. 10.0.0.10" value={r.ip} onChange={(e) => onUpdate(i, { ip: e.target.value })}
                onPaste={i === 0 ? (e) => {
                  const parsed = parseIpPaste(e.clipboardData.getData('text'), createRowId);
                  const isPristine = ips.length === 1 && !ips[0].ip;
                  if (parsed && isPristine) { e.preventDefault(); onPasteReplace(parsed); }
                } : undefined} />
            </label>
            <label className="flex flex-col gap-1">
              <span className={cn(labelClass, 'lg:hidden')}>Role</span>
              <select aria-label={`IP role ${i + 1}`} className={selectClass} value={r.role} onChange={(e) => onUpdate(i, { role: e.target.value as NetworkRole })}>
                <option value="private">Private</option>
                <option value="public">Public</option>
                <option value="backup">Backup</option>
              </select>
            </label>
            {ips.length > 1 ? (
              <RemoveButton onClick={() => onRequestRemove(i)} label={`Remove IP address ${i + 1}`} />
            ) : (
              <div aria-hidden="true" />
            )}
          </div>
        ))}
      </div>
      <button type="button" className={`${secondaryButtonClass} mt-3`} onClick={onAdd}>
        + Add IP address
      </button>
    </div>
  );
}

export function IpMappingRows({
  ips,
  mappings,
  setMappings,
}: {
  ips: IpRow[];
  mappings: DraftMapping[];
  setMappings: Dispatch<SetStateAction<DraftMapping[]>>;
}) {
  const publicRows = ips.filter((r) => r.role === 'public');
  const privateRows = ips.filter((r) => r.role === 'private' && r.ip.trim());

  if (publicRows.length === 0) return null;

  return (
    <div className="mt-6 border-t border-[var(--color-border)] pt-4" data-testid="ip-mappings-section">
      <p className={labelClass}>Public-to-Private IP Mappings</p>
      <p className={helpTextClass}>
        Select private IP endpoints on this VM for each public address.
      </p>
      <div className="mt-3 space-y-4">
        {publicRows.map((pubRow) => {
          const pubIp = pubRow.ip.trim();
          const hasIp = Boolean(pubIp);
          const isPubValid = hasIp && isValidIpv4(pubIp);
          const pubMappings = mappings.filter((m) => m.publicRowId === pubRow.rowId);
          return (
            <div key={pubRow.rowId} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-3">
              <div className="flex items-center justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-secondary)]">Public IP:</span>
                  <span className={cn('text-sm font-medium', hasIp ? 'font-mono text-[var(--color-text-primary)]' : 'italic text-[var(--color-text-tertiary)]')}>
                    {hasIp ? pubIp : '(Enter public IP above)'}
                  </span>
                  {hasIp && !isPubValid && (
                    <span className="text-xs text-[var(--color-criticality-critical)]">
                      (Malformed address — correct in IP addresses above)
                    </span>
                  )}
                </div>
                {hasIp && pubMappings.length > 0 ? (
                  <button
                    type="button"
                    className="text-xs text-[var(--color-criticality-critical)] hover:underline"
                    onClick={() => setMappings((prev) => prev.filter((m) => m.publicRowId !== pubRow.rowId))}
                  >
                    Unlink all
                  </button>
                ) : null}
              </div>
              <div className="mt-2.5">
                <span className="text-xs text-[var(--color-text-tertiary)]">Target private endpoints:</span>
                {privateRows.length === 0 ? (
                  <p className="mt-1 text-xs text-[var(--color-text-tertiary)] italic">No private IP addresses configured on this VM. Add a private IP above to map endpoints.</p>
                ) : (
                  <div className="mt-1.5 flex flex-wrap gap-4">
                    {privateRows.map((privRow) => {
                      const isPrivValid = isValidIpv4(privRow.ip);
                      const isChecked = mappings.some(
                        (m) => m.publicRowId === pubRow.rowId && m.privateRowId === privRow.rowId
                      );
                      const canMap = isPubValid && isPrivValid;
                      return (
                        <label key={privRow.rowId} className={cn('flex items-center gap-2 py-1 text-sm', canMap ? 'cursor-pointer' : 'cursor-not-allowed opacity-60')}>
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-[var(--color-control-border)] text-[var(--color-accent)] focus:ring-[var(--color-accent)]"
                            checked={isChecked}
                            disabled={!canMap}
                            aria-label={`Map ${pubIp || 'public IP'} to ${privRow.ip}`}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setMappings((prev) => [
                                  ...prev,
                                  {
                                    publicRowId: pubRow.rowId,
                                    privateRowId: privRow.rowId,
                                    publicIp: pubRow.ip.trim(),
                                    privateIp: privRow.ip.trim(),
                                  },
                                ]);
                              } else {
                                setMappings((prev) =>
                                  prev.filter(
                                    (m) => !(m.publicRowId === pubRow.rowId && m.privateRowId === privRow.rowId)
                                  )
                                );
                              }
                            }}
                          />
                          <span className="font-mono text-[var(--color-text-primary)]">{privRow.ip}</span>
                          {!isPrivValid && (
                            <span className="text-xs text-[var(--color-criticality-critical)]">
                              (Malformed address — correct above)
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
