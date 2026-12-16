import { apiRequest } from './core';
import type { SetupStatus, User, UserRole } from './types';

export const auth = {
  setupStatus: () => apiRequest<SetupStatus>('/auth/setup'),
  setupAdmin: (email: string, password: string) =>
    apiRequest<{ user: User }>('/auth/setup', { method: 'POST', json: { email, password } }),
  login: (email: string, password: string, remember = false) =>
    apiRequest<{ user: User }>('/auth/login', { method: 'POST', json: { email, password, remember } }),
  logout: () => apiRequest<null>('/auth/logout', { method: 'POST' }),
  me: () => apiRequest<User>('/auth/me'),

  listUsers: () => apiRequest<User[]>('/users'),
  createUser: (payload: { email: string; password: string; role: UserRole; is_active: boolean }) =>
    apiRequest<User>('/users', { method: 'POST', json: payload }),
  updateUser: (id: string, payload: Partial<{ password: string; role: UserRole; is_active: boolean }>) =>
    apiRequest<User>(`/users/${encodeURIComponent(id)}`, { method: 'PATCH', json: payload }),
  deleteUser: (id: string) => apiRequest<null>(`/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
