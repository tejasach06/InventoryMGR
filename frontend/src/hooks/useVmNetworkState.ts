import { useRef, useState } from 'react';
import type { IpMapping, NetworkRole, Vm } from '../api/types';

export type IpRow = { rowId: string; ip: string; role: NetworkRole };

export interface DraftMapping {
  publicRowId: string;
  privateRowId: string;
  publicIp: string;
  privateIp: string;
}

export interface LoadedNetworkItem {
  ip_address: string;
  role: NetworkRole;
  sort_order: number;
}

export interface LoadedMappingItem {
  public_ip: string;
  private_ip: string;
}

export function isValidIpv4(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed) return false;
  const withoutCidr = trimmed.split('/')[0].trim();
  const parts = withoutCidr.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

export function deriveNetworkPrecondition(vm: Vm): string {
  if (vm.network_precondition) return vm.network_precondition;
  const nets = (vm.networks ?? [])
    .map((n) => `${n.ip_address.trim()}:${n.role}:${n.sort_order ?? 0}`)
    .join(';');
  const maps = (vm.ip_mappings ?? [])
    .map((m) => `${m.public_ip.trim()}>${m.private_ip.trim()}`)
    .sort()
    .join(';');
  return `derived:${nets}|${maps}`;
}

export function hasNetworkConfigChanged(
  currentNets: LoadedNetworkItem[],
  currentMaps: LoadedMappingItem[],
  initNets: LoadedNetworkItem[],
  initMaps: LoadedMappingItem[],
): boolean {
  if (currentNets.length !== initNets.length) return true;
  for (let i = 0; i < currentNets.length; i++) {
    if (currentNets[i].ip_address !== initNets[i].ip_address) return true;
    if (currentNets[i].role !== initNets[i].role) return true;
    if (currentNets[i].sort_order !== initNets[i].sort_order) return true;
  }
  if (currentMaps.length !== initMaps.length) return true;
  const currentSet = new Set(currentMaps.map((m) => `${m.public_ip}>${m.private_ip}`));
  for (const m of initMaps) {
    if (!currentSet.has(`${m.public_ip}>${m.private_ip}`)) return true;
  }
  return false;
}

export function parseIpPaste(text: string, createRowId: () => string): IpRow[] | null {
  const parts = text.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  return parts.map((ip) => ({ rowId: createRowId(), ip, role: 'private' as NetworkRole }));
}

export function useVmNetworkState(createRowId: () => string) {
  const [ips, setIps] = useState<IpRow[]>(() => [{ rowId: createRowId(), ip: '', role: 'private' as NetworkRole }]);
  const [mappings, setMappings] = useState<DraftMapping[]>([]);
  const [unlinkingRow, setUnlinkingRow] = useState<IpRow | null>(null);
  const loadedPreconditionRef = useRef<string | undefined>(undefined);
  const initialNetworksRef = useRef<LoadedNetworkItem[]>([]);
  const initialMappingsRef = useRef<LoadedMappingItem[]>([]);

  function addIp() {
    setIps((rows) => [...rows, { rowId: createRowId(), ip: '', role: 'private' as NetworkRole }]);
  }

  function updateIp(i: number, patch: Partial<IpRow>) {
    const current = ips[i];
    if (!current) return;
    const roleChanged = patch.role !== undefined && patch.role !== current.role;
    const ipCleared = patch.ip !== undefined && !patch.ip.trim();
    // Editing an address keeps its mappings (submit drops any that are malformed); only a role change or an emptied address unlinks.
    if (roleChanged || ipCleared) {
      setMappings((prev) => prev.filter((m) => m.publicRowId !== current.rowId && m.privateRowId !== current.rowId));
    }
    setIps((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  function requestRemoveIp(i: number) {
    const row = ips[i];
    if (!row) return;
    const isLinked = mappings.some((m) => m.publicRowId === row.rowId || m.privateRowId === row.rowId);
    if (isLinked) {
      setUnlinkingRow(row);
    } else {
      setIps((rows) => rows.filter((_, idx) => idx !== i));
    }
  }

  function confirmRemoveLinkedIp() {
    if (!unlinkingRow) return;
    setIps((rows) => rows.filter((r) => r.rowId !== unlinkingRow.rowId));
    setMappings((prev) => prev.filter((m) => m.publicRowId !== unlinkingRow.rowId && m.privateRowId !== unlinkingRow.rowId));
    setUnlinkingRow(null);
  }

  function syncSavedNetwork(vm: Vm) {
    loadedPreconditionRef.current = vm.network_precondition ?? deriveNetworkPrecondition(vm);
    initialNetworksRef.current = (vm.networks ?? []).map((n, i) => ({
      ip_address: n.ip_address.trim(),
      role: n.role,
      sort_order: n.sort_order ?? i,
    }));
    initialMappingsRef.current = (vm.ip_mappings ?? []).map((m) => ({
      public_ip: m.public_ip.trim(),
      private_ip: m.private_ip.trim(),
    }));
  }

  function loadFromVm(vm: Vm): { loadedIps: IpRow[]; loadedMappings: DraftMapping[] } {
    const loadedIps = vm.networks.length > 0 ? vm.networks.map((n) => ({
      rowId: createRowId(),
      ip: n.ip_address,
      role: n.role,
    })) : [{ rowId: createRowId(), ip: '', role: 'private' as NetworkRole }];

    const loadedMappings: DraftMapping[] = [];
    if (vm.ip_mappings && vm.ip_mappings.length > 0) {
      for (const m of vm.ip_mappings) {
        const pub = loadedIps.find((r) => r.role === 'public' && r.ip === m.public_ip);
        const priv = loadedIps.find((r) => r.role === 'private' && r.ip === m.private_ip);
        if (pub && priv) {
          loadedMappings.push({
            publicRowId: pub.rowId,
            privateRowId: priv.rowId,
            publicIp: pub.ip,
            privateIp: priv.ip,
          });
        }
      }
    }

    setIps(loadedIps);
    setMappings(loadedMappings);
    syncSavedNetwork(vm);
    return { loadedIps, loadedMappings };
  }

  function buildNetworkPayload(mode: 'create' | 'edit'): Record<string, unknown> {
    const validMappings = mappings.filter((m) => {
      const pub = ips.find((r) => r.rowId === m.publicRowId && r.role === 'public' && isValidIpv4(r.ip));
      const priv = ips.find((r) => r.rowId === m.privateRowId && r.role === 'private' && isValidIpv4(r.ip));
      return Boolean(pub && priv);
    }).map((m) => {
      const pub = ips.find((r) => r.rowId === m.publicRowId)!;
      const priv = ips.find((r) => r.rowId === m.privateRowId)!;
      return {
        public_ip: pub.ip.trim(),
        private_ip: priv.ip.trim(),
      };
    });

    const seenPairs = new Set<string>();
    const dedupedMappings: IpMapping[] = [];
    for (const m of validMappings) {
      const key = `${m.public_ip}>${m.private_ip}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        dedupedMappings.push(m);
      }
    }

    const currentNetworks = ips
      .filter((r) => r.ip.trim())
      .map((r, i) => ({
        ip_address: r.ip.trim(),
        role: r.role,
        sort_order: i,
      }));

    if (mode === 'create') {
      return { networks: currentNetworks, ip_mappings: dedupedMappings };
    }

    const networkChanged = hasNetworkConfigChanged(
      currentNetworks,
      dedupedMappings,
      initialNetworksRef.current,
      initialMappingsRef.current,
    );
    if (!networkChanged) return {};

    return {
      networks: currentNetworks,
      ip_mappings: dedupedMappings,
      ...(loadedPreconditionRef.current ? { network_precondition: loadedPreconditionRef.current } : {}),
    };
  }

  return {
    ips,
    setIps,
    mappings,
    setMappings,
    unlinkingRow,
    setUnlinkingRow,
    addIp,
    updateIp,
    requestRemoveIp,
    confirmRemoveLinkedIp,
    loadFromVm,
    syncSavedNetwork,
    buildNetworkPayload,
  };
}
