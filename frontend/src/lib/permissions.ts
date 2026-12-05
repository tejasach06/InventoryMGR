import type { UserRole } from '../api/types';

export function canEditInventory(role: UserRole): boolean {
  return role === 'editor' || role === 'admin';
}

// Server rule: cluster and storage-array DELETE are Admin-only.
export function canDeleteInfrastructure(role: UserRole): boolean {
  return role === 'admin';
}
