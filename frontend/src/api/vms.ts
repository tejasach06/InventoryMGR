import { API_PREFIX, apiBlob, apiRequest } from './core';
import type { Application, AuditLogEntry, BulkPatch, BulkResult, DueVm, DuplicateIp, ExportPreview, Vm, VmList, VmPayload } from './types';

export const vms = {
  listVms: (params: URLSearchParams) => apiRequest<VmList>(`/vms?${params.toString()}`),
  getVm: (id: string) => apiRequest<Vm>(`/vms/${encodeURIComponent(id)}`),
  createVm: (payload: VmPayload) => apiRequest<Vm>('/vms', { method: 'POST', json: payload }),
  updateVm: (id: string, payload: Partial<VmPayload>) =>
    apiRequest<Vm>(`/vms/${encodeURIComponent(id)}`, { method: 'PATCH', json: payload }),
  deleteVm: (id: string) => apiRequest<null>(`/vms/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkDeleteVms: (body: { ids: string[]; request_id?: string; version?: string }) =>
    apiRequest<null>('/vms/bulk-delete', { method: 'POST', json: body }),
  cloneVm: (id: string) => apiRequest<Vm>(`/vms/${encodeURIComponent(id)}/clone`, { method: 'POST' }),
  bulkUpdateVms: (body: { ids?: string[]; filters?: Record<string, unknown>; patch: BulkPatch }) =>
    apiRequest<BulkResult>('/vms/bulk', {
      method: 'POST',
      json: body,
    }),
  exportUrl: (params: URLSearchParams) => `${API_PREFIX}/vms/export?${params.toString()}`,
  exportBlob: (params: URLSearchParams) => apiBlob(`/vms/export?${params.toString()}`),
  exportPreview: (params: URLSearchParams) =>
    apiRequest<ExportPreview>(`/vms/export?${params.toString()}`),
  listVmOwners: () => apiRequest<string[]>('/vms/owners'),
  listVmClusters: () => apiRequest<string[]>('/vms/clusters'),
  listVmNodes: () => apiRequest<string[]>('/vms/nodes'),
  listVmApplications: () => apiRequest<string[]>('/vms/applications'),
  listVmTags: () => apiRequest<string[]>('/vms/tags'),
  listVmOsDistributions: () => apiRequest<string[]>('/vms/os-distributions'),
  listVmSuggestions: () => apiRequest<Record<string, string[]>>('/vms/suggestions'),

  addApplication: (vmId: string, payload: Omit<Application, 'id' | 'vm_id'>) =>
    apiRequest<Application>(`/vms/${encodeURIComponent(vmId)}/applications`, { method: 'POST', json: payload }),
  deleteApplication: (vmId: string, appId: string) =>
    apiRequest<null>(`/vms/${encodeURIComponent(vmId)}/applications/${encodeURIComponent(appId)}`, { method: 'DELETE' }),

  getAuditLog: (vmId: string, limit = 50) =>
    apiRequest<AuditLogEntry[]>(`/vms/${encodeURIComponent(vmId)}/audit?limit=${limit}`),

  decommissionNotifications: () => apiRequest<DueVm[]>('/notifications/decommissions'),
  ackDecommissions: (vmIds?: string[]) =>
    apiRequest<null>('/notifications/decommissions/ack', {
      method: 'POST',
      json: { vm_ids: vmIds ?? null },
    }),
  duplicateIpNotifications: () => apiRequest<DuplicateIp[]>('/notifications/duplicate-ips'),
};
