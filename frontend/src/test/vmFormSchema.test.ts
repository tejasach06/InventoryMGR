import { describe, expect, it } from 'vitest';
import { createDefaultVmFormValues, validateVmFormInput, vmFormSchema } from '../lib/vmForm';

// Defaults start blank (environment, CPU cores, memory) so a new VM needs explicit choices.
const validBase = () => ({ ...createDefaultVmFormValues(), environment: 'production' as const, cpu_cores: '2', memory_mb: '4' });

describe('vmFormSchema', () => {
  it.each(['', 'unknown', null, undefined])('rejects unwritable status %s', (status) => {
    const parsed = vmFormSchema.safeParse({
      ...validBase(), name: 'vm', cluster: 'cluster', status,
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues).toContainEqual(
      expect.objectContaining({ path: ['status'], message: 'Select a status.' }),
    );
  });

  it.each(['running', 'powered_off', 'decommissioned'] as const)('accepts status %s', (status) => {
    const parsed = validateVmFormInput({
      ...validBase(), name: 'vm', cluster: 'cluster', status,
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.data?.status).toBe(status);
  });

  it('normalizes valid form values into the API payload shape', () => {
    const parsed = validateVmFormInput({
      ...validBase(),
      name: '  pve-app-01  ',
      platform: 'proxmox',
      cluster: ' pve-cluster-a ',
      status: 'running',
      cpu_cores: '4',
      memory_mb: '8',
      external_id: ' ',
      tags: 'web; critical ;',
      ha_enabled: true,
      backup_enabled: true,
      os_family: 'linux',
      criticality: 'high',
      last_verified_at: '2026-06-13',
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.data).toMatchObject({
      name: 'pve-app-01',
      cluster: 'pve-cluster-a',
      external_id: null,
      cpu_cores: 4,
      memory_mb: 8192,
      tags: ['web', 'critical'],
      ha_enabled: true,
      backup_enabled: true,
      os_family: 'linux',
      last_verified_at: '2026-06-13',
    });
  });

  it('maps an empty os_family to null and keeps a selected family', () => {
    const base = {
      ...validBase(),
      name: 'osfam',
      cluster: 'c1',
      status: 'running' as const,
      cpu_cores: '2',
      memory_mb: '4',
      criticality: 'medium' as const,
    };

    const blank = validateVmFormInput({ ...base, os_family: '' });
    expect(blank.ok).toBe(true);
    expect(blank.data?.os_family).toBeNull();

    const linux = validateVmFormInput({ ...base, os_family: 'linux' });
    expect(linux.ok).toBe(true);
    expect(linux.data?.os_family).toBe('linux');
  });

  it('parses semicolon-separated tags and trims the SR-ID', () => {
    const parsed = validateVmFormInput({
      ...validBase(),
      name: 'tag-vm',
      cluster: 'c1',
      status: 'running',
      cpu_cores: '4',
      memory_mb: '8',
      tags: 'db; prod; legacy ',
      sr_id: ' SR-2048 ',
      criticality: 'high',
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.data).toMatchObject({ tags: ['db', 'prod', 'legacy'], sr_id: 'SR-2048' });
  });

  it('reports actionable validation errors for blank required fields, negative numbers, and bad dates', () => {
    const parsed = validateVmFormInput({
      ...createDefaultVmFormValues(),
      name: '   ',
      cluster: '',
      cpu_cores: '-1',
      memory_mb: 'not-a-number',
      last_verified_at: '06/13/2026',
    });

    expect(parsed.ok).toBe(false);
    expect(parsed.errors).toMatchObject({
      name: 'Name is required.',
      cluster: 'Cluster is required.',
      cpu_cores: 'CPU cores must be at least 1.',
      last_verified_at: 'Date must use YYYY-MM-DD.',
    });
    expect(parsed.errors.memory_mb).toBeTruthy();
  });

  it('requires an explicit environment and at least 1 CPU core and 1 GB of memory', () => {
    const blank = validateVmFormInput({ ...createDefaultVmFormValues(), name: 'vm', cluster: 'c', status: 'running' });
    expect(blank.errors).toMatchObject({
      environment: 'Select an environment.',
      cpu_cores: 'CPU cores must be at least 1.',
      memory_mb: 'Memory must be at least 1 GB.',
    });
    expect(validateVmFormInput({ ...validBase(), name: 'vm', cluster: 'c', status: 'running', cpu_cores: '0', memory_mb: '0' }).ok).toBe(false);
    expect(validateVmFormInput({ ...validBase(), name: 'vm', cluster: 'c', status: 'running' }).ok).toBe(true);
  });

  it('carries technical_owner into the payload and trims blanks to null', () => {
    const base = { ...validBase(), name: 'vm', cluster: 'c', status: 'running' as const };
    expect(validateVmFormInput({ ...base, technical_owner: ' sam ' }).data?.technical_owner).toBe('sam');
    expect(validateVmFormInput({ ...base, technical_owner: ' ' }).data?.technical_owner).toBeNull();
  });

  it('normalizes, trims, deduplicates, and drops blanks for virtual_hosts', () => {
    const parsed = validateVmFormInput({
      ...validBase(),
      name: 'vh-vm',
      cluster: 'c1',
      status: 'running',
      cpu_cores: 2,
      memory_mb: 4,
      virtual_hosts: ['  app.example.com  ', '  ', 'APP.EXAMPLE.COM', 'Internal Portal', 'internal portal', 'billing.local'],
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.data?.virtual_hosts).toEqual(['app.example.com', 'Internal Portal', 'billing.local']);
  });
});
