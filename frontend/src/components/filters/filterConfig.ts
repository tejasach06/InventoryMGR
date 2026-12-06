import { vms as vmsApi } from '../../api/vms';
import type { Filters, FilterName } from '../../lib/inventoryFilters';

export type AdvancedFilterName = Exclude<FilterName, 'q'>;
export type DynamicFilterName = 'owner' | 'cluster' | 'node' | 'tag' | 'application' | 'os_distribution';
export type CoreFilterName = 'status' | 'platform' | 'criticality';

type AdvancedFieldConfig =
  | { kind: 'multiSelect'; options: readonly string[]; labels?: Record<string, string> }
  | { kind: 'dynamicMultiSelect'; labels?: Record<string, string> };

export const advancedFilterConfig: Record<AdvancedFilterName, AdvancedFieldConfig> = {
  status: { kind: 'multiSelect', options: ['running', 'powered_off', 'decommissioned', 'unknown'] as const },
  platform: { kind: 'multiSelect', options: ['proxmox', 'vmware'] as const },
  criticality: { kind: 'multiSelect', options: ['critical', 'high', 'medium', 'low'] as const },
  environment: { kind: 'multiSelect', options: ['production', 'staging', 'uat', 'testing', 'development', 'dr', 'sandbox'] as const },
  cluster: { kind: 'dynamicMultiSelect' },
  node: { kind: 'dynamicMultiSelect' },
  os_family: { kind: 'multiSelect', options: ['linux', 'windows', 'undefined'] as const, labels: { undefined: 'Undefined' } },
  os_distribution: { kind: 'dynamicMultiSelect' },
  owner: { kind: 'dynamicMultiSelect' },
  application: { kind: 'dynamicMultiSelect' },
  tag: { kind: 'dynamicMultiSelect' },
  monitoring_enabled: { kind: 'multiSelect', options: ['true', 'false'] as const, labels: { true: 'Enabled', false: 'Disabled' } },
  pmp_enabled: { kind: 'multiSelect', options: ['true', 'false'] as const, labels: { true: 'Enabled', false: 'Disabled' } },
  ip_role: { kind: 'multiSelect', options: ['private', 'public', 'backup'] as const },
  health: { kind: 'multiSelect', options: ['healthy', 'warning', 'critical', 'unknown'] as const },
  shutdown_stale: { kind: 'multiSelect', options: ['true', 'false'] as const, labels: { true: 'Over 90 days', false: 'Under 90 days' } },
  decommission_overdue: { kind: 'multiSelect', options: ['true', 'false'] as const, labels: { true: 'Overdue', false: 'Not overdue' } },
  missing_ip: { kind: 'multiSelect', options: ['true', 'false'] as const, labels: { true: 'Missing', false: 'Present' } },
  duplicate_ip: { kind: 'multiSelect', options: ['true', 'false'] as const, labels: { true: 'Duplicate', false: 'Unique' } },
};

export const advancedFilterLabels: Record<AdvancedFilterName, string> = {
  status: 'Status',
  platform: 'Platform',
  criticality: 'Criticality',
  environment: 'Environment',
  cluster: 'Cluster',
  node: 'Node',
  os_family: 'OS Family',
  os_distribution: 'OS distribution',
  owner: 'Owner',
  application: 'Application',
  tag: 'Tag',
  monitoring_enabled: 'Monitoring',
  pmp_enabled: 'PMP',
  ip_role: 'IP Role',
  health: 'Health',
  shutdown_stale: 'Stale Shutdown',
  decommission_overdue: 'Decommission',
  missing_ip: 'IP Address',
  duplicate_ip: 'Duplicate IP',
};

// Every non-search filter now lives in the drawer, so the groups must cover
// the core three as well — nothing is rendered inline in the card any more.
export const filterGroups: { label: string; filters: AdvancedFilterName[] }[] = [
  { label: 'Core', filters: ['status', 'platform', 'criticality'] },
  { label: 'Infrastructure', filters: ['cluster', 'node', 'ip_role'] },
  { label: 'State', filters: ['health', 'shutdown_stale', 'decommission_overdue', 'missing_ip', 'duplicate_ip'] },
  { label: 'Ownership & Environment', filters: ['environment', 'owner', 'os_family', 'os_distribution', 'application', 'tag'] },
  { label: 'Features', filters: ['monitoring_enabled', 'pmp_enabled'] },
];

export const coreFilters = ['status', 'platform', 'criticality'] as const;

export const coreFilterTypes: Record<CoreFilterName, 'status' | 'criticality' | 'platform'> = {
  status: 'status',
  platform: 'platform',
  criticality: 'criticality',
};

export const dynamicFilterNames = ['owner', 'cluster', 'node', 'tag', 'application', 'os_distribution'] as const;

export const dynamicFetchers: Record<DynamicFilterName, () => Promise<string[]>> = {
  owner: vmsApi.listVmOwners,
  cluster: vmsApi.listVmClusters,
  node: vmsApi.listVmNodes,
  tag: vmsApi.listVmTags,
  application: vmsApi.listVmApplications,
  os_distribution: vmsApi.listVmOsDistributions,
};

export const emptyFilterState: Filters = {
  q: [],
  platform: [],
  status: [],
  criticality: [],
  cluster: [],
  environment: [],
  monitoring_enabled: [],
  node: [],
  os_family: [],
  os_distribution: [],
  owner: [],
  pmp_enabled: [],
  tag: [],
  application: [],
  ip_role: [],
  health: [],
  shutdown_stale: [],
  decommission_overdue: [],
  missing_ip: [],
  duplicate_ip: [],
};

const chipTypeOverrides: Partial<Record<AdvancedFilterName, 'environment' | 'platform' | 'os_family' | 'criticality'>> = {
  criticality: 'criticality',
  platform: 'platform',
  environment: 'environment',
  os_family: 'os_family',
};

export function activeFilterCount(filters: Filters): number {
  return (Object.keys(filters) as FilterName[])
    .filter((name) => name !== 'q')
    .reduce((total, name) => total + filters[name].length, 0);
}

/** Semantic colour family a chip should use; anything unmapped falls back to status. */
export function chipTypeFor(
  name: AdvancedFilterName,
): 'status' | 'criticality' | 'environment' | 'platform' | 'os_family' {
  return chipTypeOverrides[name] ?? 'status';
}
