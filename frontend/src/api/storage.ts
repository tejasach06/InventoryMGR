import { apiRequest } from './core';
import type { ArrayPayload, Lun, NfsShare, StorageArray, StorageArrayListItem, StorageVolume } from './types';

export const storage = {
  listArrays: () => apiRequest<StorageArrayListItem[]>('/storage/arrays'),
  getArray: (id: string) => apiRequest<StorageArray>(`/storage/arrays/${encodeURIComponent(id)}`),
  createArray: (payload: ArrayPayload) =>
    apiRequest<StorageArray>('/storage/arrays', { method: 'POST', json: payload }),
  updateArray: (id: string, payload: Partial<ArrayPayload>) =>
    apiRequest<StorageArray>(`/storage/arrays/${encodeURIComponent(id)}`, { method: 'PATCH', json: payload }),
  deleteArray: (id: string) => apiRequest<null>(`/storage/arrays/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  addVolume: (arrayId: string, payload: Partial<Omit<StorageVolume, 'id' | 'array_id' | 'used_pct' | 'over_threshold' | 'luns' | 'shares'>> & { name: string }) =>
    apiRequest<StorageVolume>(`/storage/arrays/${encodeURIComponent(arrayId)}/volumes`, { method: 'POST', json: payload }),
  deleteVolume: (arrayId: string, volumeId: string) =>
    apiRequest<null>(`/storage/arrays/${encodeURIComponent(arrayId)}/volumes/${encodeURIComponent(volumeId)}`, { method: 'DELETE' }),

  addLun: (volumeId: string, payload: Partial<Omit<Lun, 'id' | 'volume_id'>> & { name: string }) =>
    apiRequest<Lun>(`/storage/volumes/${encodeURIComponent(volumeId)}/luns`, { method: 'POST', json: payload }),
  deleteLun: (volumeId: string, lunId: string) =>
    apiRequest<null>(`/storage/volumes/${encodeURIComponent(volumeId)}/luns/${encodeURIComponent(lunId)}`, { method: 'DELETE' }),

  addShare: (volumeId: string, payload: Partial<Omit<NfsShare, 'id' | 'volume_id'>> & { export_path: string }) =>
    apiRequest<NfsShare>(`/storage/volumes/${encodeURIComponent(volumeId)}/shares`, { method: 'POST', json: payload }),
  deleteShare: (volumeId: string, shareId: string) =>
    apiRequest<null>(`/storage/volumes/${encodeURIComponent(volumeId)}/shares/${encodeURIComponent(shareId)}`, { method: 'DELETE' }),
};
