import { z } from 'zod';
import type { Vm, VmPayload } from '../api/types';

export const platforms = ['proxmox', 'vmware'] as const;
export const statuses = ['running', 'powered_off', 'decommissioned'] as const;
export const criticalities = ['low', 'medium', 'high', 'critical'] as const;
export const environments = ['production', 'development', 'testing', 'uat', 'dr', 'staging', 'sandbox'] as const;
export const vmTypes = ['permanent', 'temporary'] as const;

const optionalText = z.string().transform((v) => {
  const t = v.trim();
  return t.length === 0 ? null : t;
});

const requiredText = (label: string) =>
  z.string().transform((v) => v.trim()).pipe(z.string().min(1, `${label} is required.`));

const positiveInteger = (label: string) =>
  z.coerce.number().int(`${label} must be a whole number.`).min(1, `${label} must be at least 1.`);

const optionalDate = z.string().transform((v, ctx) => {
  const t = v.trim();
  if (t.length === 0) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Date must use YYYY-MM-DD.' });
    return z.NEVER;
  }
  return t;
});

// Mirrors backend `VIRTUAL_HOST_MAX_LEN` / `VIRTUAL_HOST_MAX_COUNT` in resource.rs.
export const VIRTUAL_HOST_MAX_LEN = 255;
export const VIRTUAL_HOST_MAX_COUNT = 100;
export const vmFormSchema = z.object({
  name: requiredText('Name'),
  virtual_hosts: z
    .array(z.string())
    .max(VIRTUAL_HOST_MAX_COUNT, `Use at most ${VIRTUAL_HOST_MAX_COUNT} virtual hosts.`)
    .default([])
    .transform((arr, ctx) => {
      const seen = new Set<string>();
      const deduped: string[] = [];
      for (const item of arr) {
        const trimmed = item.trim();
        if (trimmed.length === 0) continue;
        if ([...trimmed].length > VIRTUAL_HOST_MAX_LEN) {
          ctx.addIssue({ code: 'custom', message: `Each virtual host must be at most ${VIRTUAL_HOST_MAX_LEN} characters.` });
          return z.NEVER;
        }
        const lower = trimmed.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          deduped.push(trimmed);
        }
      }
      return deduped;
    }),
  platform: z.enum(platforms),
  datacenter: optionalText,
  cluster: requiredText('Cluster'),
  node: optionalText,
  external_id: optionalText,
  sr_id: optionalText,
  status: z.enum(statuses, { error: 'Select a status.' }),
  environment: z.enum(environments, { error: 'Select an environment.' }),
  criticality: z.enum(criticalities),
  vm_type: z.enum(vmTypes),
  cpu_cores: positiveInteger('CPU cores'),
  memory_mb: z.coerce.number().min(1, 'Memory must be at least 1 GB.').transform((gb) => Math.round(gb * 1024)),
  os_family: z.union([z.literal(''), z.enum(['linux', 'windows'])]).transform((v) => (v === '' ? null : v)),
  os_distribution: optionalText,
  os_version: optionalText,
  owner: optionalText,
  business_owner: optionalText,
  technical_owner: optionalText,
  pmp_enabled: z.boolean(),
  monitoring_enabled: z.boolean(),
  backup_enabled: z.boolean(),
  backup_location: optionalText,
  ha_enabled: z.boolean(),
  description: optionalText,
  tags: z.string().transform(splitList),
  last_patch_date: optionalDate,
  last_vuln_scan_date: optionalDate,
  security_remarks: optionalText,
  decommission_date: optionalDate,
  last_verified_at: optionalDate,
}).superRefine((data, ctx) => {
  if (data.vm_type === 'temporary' && !data.decommission_date) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Decommission date is required for temporary VMs.',
      path: ['decommission_date'],
    });
  }
});

export interface VmFormValues {
  name: string;
  virtual_hosts: string[];
  platform: 'proxmox' | 'vmware';
  datacenter: string;
  cluster: string;
  node: string;
  external_id: string;
  sr_id: string;
  status: Vm['status'] | '';
  environment: typeof environments[number] | '';
  criticality: typeof criticalities[number];
  vm_type: typeof vmTypes[number];
  cpu_cores: number | string;
  memory_mb: number | string;
  os_family: string;
  os_distribution: string;
  os_version: string;
  owner: string;
  business_owner: string;
  technical_owner: string;
  pmp_enabled: boolean;
  monitoring_enabled: boolean;
  backup_enabled: boolean;
  backup_location: string;
  ha_enabled: boolean;
  description: string;
  tags: string;
  last_patch_date: string;
  last_vuln_scan_date: string;
  security_remarks: string;
  decommission_date: string;
  last_verified_at: string;
}

export type VmFormErrors = Partial<Record<keyof VmFormValues, string>>;

export function splitList(value: string): string[] {
  return value.split(';').map((s) => s.trim()).filter((s) => s.length > 0);
}

export function emptyVmFormValues(): VmFormValues {
  return {
    name: '', virtual_hosts: [], platform: 'proxmox', datacenter: '', cluster: '',
    node: '', external_id: '', sr_id: '', status: '', environment: '',
    criticality: 'medium', vm_type: 'permanent', cpu_cores: '', memory_mb: '',
    os_family: '', os_distribution: '', os_version: '',
    owner: '', business_owner: '', technical_owner: '',
    pmp_enabled: false,
    monitoring_enabled: false, backup_enabled: false, backup_location: '', ha_enabled: false,
    description: '', tags: '', last_patch_date: '', last_vuln_scan_date: '',
    security_remarks: '', decommission_date: '', last_verified_at: '',
  };
}

export const createDefaultVmFormValues = emptyVmFormValues;

export function vmToFormValues(vm: Vm): VmFormValues {
  return {
    name: vm.name,
    virtual_hosts: vm.virtual_hosts ?? [],
    platform: vm.platform,
    datacenter: vm.datacenter ?? '',
    cluster: vm.cluster,
    node: vm.node ?? '',
    external_id: vm.external_id ?? '',
    sr_id: vm.sr_id ?? '',
    status: vm.status,
    environment: vm.environment,
    criticality: vm.criticality,
    vm_type: vm.vm_type,
    cpu_cores: vm.cpu_cores,
    memory_mb: vm.memory_mb / 1024,
    os_family: vm.os_family ?? '',
    os_distribution: vm.os_distribution ?? '',
    os_version: vm.os_version ?? '',
    owner: vm.owner ?? '',
    business_owner: vm.business_owner ?? '',
    technical_owner: vm.technical_owner ?? '',
    pmp_enabled: vm.pmp_enabled,
    monitoring_enabled: vm.monitoring_enabled,
    backup_enabled: vm.backup_enabled,
    backup_location: vm.backup_location ?? '',
    ha_enabled: vm.ha_enabled,
    description: vm.description ?? '',
    tags: vm.tags.join('; '),
    last_patch_date: vm.last_patch_date ?? '',
    last_vuln_scan_date: vm.last_vuln_scan_date ?? '',
    security_remarks: vm.security_remarks ?? '',
    decommission_date: vm.decommission_date ?? '',
    last_verified_at: vm.last_verified_at ?? '',
  };
}

export interface VmFormValidation {
  ok: boolean;
  data?: VmPayload;
  errors: VmFormErrors;
}

export function validateVmFormInput(values: VmFormValues): VmFormValidation {
  const parsed = vmFormSchema.safeParse(values);
  if (!parsed.success) return { ok: false, errors: collectErrors(parsed.error) };
  return { ok: true, data: parsed.data as unknown as VmPayload, errors: {} };
}

export function collectErrors(error: z.ZodError): VmFormErrors {
  const errors: VmFormErrors = {};
  for (const issue of error.issues) {
    const key = issue.path[0] as keyof VmFormValues | undefined;
    if (key && !errors[key]) errors[key] = issue.message;
  }
  return errors;
}
