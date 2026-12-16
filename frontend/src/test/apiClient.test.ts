import { columnsFromList, exportParams } from '../lib/exportOptions';
import { emptyFilters } from '../lib/inventoryFilters';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { vms as vmsApi } from '../api/vms';
import { clusters as clustersApi } from '../api/clusters';
import { dashboard as dashboardApi } from '../api/dashboard';
import { backups as backupsApi } from '../api/backups';
import { imports as importsApi } from '../api/imports';
import { settings as settingsApi } from '../api/settings';
import { storage as storageApi } from '../api/storage';
import { auth as authApi } from '../api/auth';
import { ApiError, apiBlob, apiRequest, detailMessage } from '../api/core';
import type { VmPayload } from '../api/types';

interface FakeResponseInit {
  status: number;
  body?: string;
}

let fetchMock: Mock;

function fakeResponse({ status, body = '' }: FakeResponseInit): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

function lastFetchCall(): [string, RequestInit] {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  return call as [string, RequestInit];
}

function headerValue(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

beforeEach(() => {
  // jsdom keeps cookies between tests; clear the CSRF cookie explicitly.
  document.cookie = 'inventorymgr_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  fetchMock = vi.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('apiRequest', () => {
  it('reuses the bulk deletion body when retrying after session refresh', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 401 }))
      .mockResolvedValueOnce(fakeResponse({ status: 200 }))
      .mockResolvedValueOnce(fakeResponse({ status: 204 }));
    const body = { ids: ['v1', 'v2'], request_id: 'a2429f18-d871-44ae-86af-e8943329c036' };

    await expect(vmsApi.bulkDeleteVms(body)).resolves.toBeNull();
    const calls = fetchMock.mock.calls.filter(([url]) => url === '/api/vms/bulk-delete');
    expect(calls).toHaveLength(2);
    for (const [, init] of calls) {
      expect(init.method).toBe('POST');
      expect(init.body).toBe(JSON.stringify(body));
    }
  });

  it('issues a GET without a body, Content-Type, or CSRF header and includes credentials', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{"ok":true}' }));

    const result = await apiRequest<{ ok: boolean }>('/auth/me');

    expect(result).toEqual({ ok: true });
    const [url, init] = lastFetchCall();
    expect(url).toBe('/api/auth/me');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
    expect(headerValue(init, 'Content-Type')).toBeNull();
    expect(headerValue(init, 'X-CSRF-Token')).toBeNull();
  });

  it('adds a JSON Content-Type for a string body on a state-changing method', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));

    await apiRequest('/vms', { method: 'post', body: JSON.stringify({ name: 'x' }) });

    const [, init] = lastFetchCall();
    expect(init.method).toBe('POST');
    expect(headerValue(init, 'Content-Type')).toBe('application/json');
  });

  it('attaches the X-CSRF-Token header from the cookie on state-changing requests', async () => {
    document.cookie = 'inventorymgr_csrf=tok-123';
    fetchMock.mockResolvedValue(fakeResponse({ status: 204 }));

    await apiRequest('/vms/1', { method: 'DELETE' });

    const [, init] = lastFetchCall();
    expect(headerValue(init, 'X-CSRF-Token')).toBe('tok-123');
  });

  it('uses the runtime cookie name instead of another application’s default cookie', async () => {
    const meta = document.createElement('meta');
    meta.name = 'inventorymgr-csrf-cookie';
    meta.content = 'inventorymgr+csrf';
    document.head.append(meta);
    document.cookie = 'inventorymgr_csrf=wrong-application';
    document.cookie = 'inventorymgr+csrf=custom-token';
    fetchMock.mockResolvedValue(fakeResponse({ status: 204 }));
    try {
      await apiRequest('/vms/1', { method: 'DELETE' });
      expect(headerValue(lastFetchCall()[1], 'X-CSRF-Token')).toBe('custom-token');
    } finally {
      meta.remove();
      document.cookie = 'inventorymgr+csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    }
  });

  it('sends the CSRF header on the session refresh POST that follows a 401', async () => {
    document.cookie = 'inventorymgr_csrf=tok-refresh';
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 401 }))
      .mockResolvedValueOnce(fakeResponse({ status: 200 }))
      .mockResolvedValueOnce(fakeResponse({ status: 200, body: '{}' }));

    await apiRequest('/vms');

    const refresh = fetchMock.mock.calls.find(([url]) => url === '/api/auth/refresh');
    expect(refresh).toBeDefined();
    const init = refresh![1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(headerValue(init, 'X-CSRF-Token')).toBe('tok-refresh');
  });

  it('url-encodes a report or backup name containing / ? and #', () => {
    expect(dashboardApi.reportUrl('a/b?c#d')).toBe('/api/reports/a%2Fb%3Fc%23d?format=csv');
    expect(backupsApi.downloadUrl('a/b?c#d')).toBe('/api/backups/a%2Fb%3Fc%23d/download');
  });

  it('omits the CSRF header when no cookie is present', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));

    await apiRequest('/vms', { method: 'POST', body: '{}' });

    const [, init] = lastFetchCall();
    expect(headerValue(init, 'X-CSRF-Token')).toBeNull();
  });

  it('does not set Content-Type for a FormData body', async () => {
    document.cookie = 'inventorymgr_csrf=tok';
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));
    const body = new FormData();
    body.set('file', new File(['a,b'], 'in.csv', { type: 'text/csv' }));

    await apiRequest('/imports/preview', { method: 'POST', body });

    const [, init] = lastFetchCall();
    expect(headerValue(init, 'Content-Type')).toBeNull();
  });

  it('respects a caller-provided Content-Type header', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));

    await apiRequest('/vms', { method: 'POST', body: 'raw', headers: { 'Content-Type': 'text/plain' } });

    const [, init] = lastFetchCall();
    expect(headerValue(init, 'Content-Type')).toBe('text/plain');
  });

  it('returns null for a 204 response', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 204 }));
    expect(await apiRequest('/auth/logout', { method: 'POST' })).toBeNull();
  });

  it('returns null for an empty 200 body', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '' }));
    expect(await apiRequest('/auth/me')).toBeNull();
  });

  it('returns the raw text when the body is not valid JSON', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: 'plain text' }));
    expect(await apiRequest('/auth/me')).toBe('plain text');
  });

  it('throws ApiError with the extracted detail field on an error response', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 409, body: '{"detail":"VM identity already exists"}' }));

    await expect(apiRequest('/vms', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      detail: 'VM identity already exists',
    });
  });

  it('uses the whole payload as detail when there is no detail field', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 500, body: '"boom"' }));

    await expect(apiRequest('/vms')).rejects.toMatchObject({ status: 500, detail: 'boom' });
  });

  it('retries once after a 401 when the refresh succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 401, body: '{"detail":"expired"}' }))
      .mockResolvedValueOnce(fakeResponse({ status: 200, body: '{"user":{"email":"ed@example.com"}}' }))
      .mockResolvedValueOnce(fakeResponse({ status: 200, body: '{"id":"vm-1"}' }));

    const result = await apiRequest<{ id: string }>('/vms/1');

    expect(result).toEqual({ id: 'vm-1' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/auth/refresh');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST');
  });

  it('does not retry when the refresh fails', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 401, body: '{"detail":"expired"}' }))
      .mockResolvedValueOnce(fakeResponse({ status: 401, body: '{"detail":"invalid"}' }));

    await expect(apiRequest('/vms/1')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('issues a single refresh for concurrent 401s', async () => {
    const firstCalls: Record<string, boolean> = {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/refresh') {
        return fakeResponse({ status: 200, body: '{"ok":true}' });
      }
      if (!firstCalls[url]) {
        firstCalls[url] = true;
        return fakeResponse({ status: 401, body: '{"detail":"expired"}' });
      }
      return fakeResponse({ status: 200, body: `{"path":"${url}"}` });
    });

    const [res1, res2] = await Promise.all([
      apiRequest<{ path: string }>('/vms/1'),
      apiRequest<{ path: string }>('/clusters/1'),
    ]);

    expect(res1).toEqual({ path: '/api/vms/1' });
    expect(res2).toEqual({ path: '/api/clusters/1' });
    const refreshCalls = fetchMock.mock.calls.filter((c) => c[0] === '/api/auth/refresh');
    expect(refreshCalls).toHaveLength(1);
  });

  it('sends the CSRF cookie value read after the refresh', async () => {
    document.cookie = 'inventorymgr_csrf=old';
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 401, body: '{"detail":"expired"}' }))
      .mockImplementationOnce(async () => {
        document.cookie = 'inventorymgr_csrf=new';
        return fakeResponse({ status: 200, body: '{"ok":true}' });
      })
      .mockResolvedValueOnce(fakeResponse({ status: 200, body: '{"id":"vm-1"}' }));

    await apiRequest('/vms/1', { method: 'PATCH', body: JSON.stringify({ name: 'vm' }) });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const lastCallInit = fetchMock.mock.calls[2][1];
    expect(headerValue(lastCallInit, 'X-CSRF-Token')).toBe('new');
  });

  it('does not call /auth/refresh on 401 from /auth/login, /auth/setup, or /auth/refresh', async () => {
    for (const path of ['/auth/login', '/auth/setup', '/auth/refresh']) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(fakeResponse({ status: 401, body: '{"detail":"Invalid credentials"}' }));
      await expect(apiRequest(path, { method: 'POST', json: {} })).rejects.toMatchObject({ status: 401 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('aborts stalled response body reads when timeoutMs expires', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => Promise.resolve({
        ok: true,
        status: 200,
        text: () => new Promise<string>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
      } as unknown as Response));

      const pending = apiRequest('/vms', { timeoutMs: 25 });
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(30);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes json option and sets Content-Type', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));
    await apiRequest('/vms', { method: 'POST', json: { name: 'vm-1' } });
    const [, init] = lastFetchCall();
    expect(init.body).toBe('{"name":"vm-1"}');
    expect(headerValue(init, 'Content-Type')).toBe('application/json');
  });

  it('apiBlob retries after a 401 refresh and returns blob with Content-Disposition', async () => {
    const blob = new Blob(['id,name\n1,vm1'], { type: 'text/csv' });
    fetchMock
      .mockResolvedValueOnce(fakeResponse({ status: 401, body: '{"detail":"expired"}' }))
      .mockResolvedValueOnce(fakeResponse({ status: 200, body: '{"ok":true}' }))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Disposition': 'attachment; filename="vms.csv"' }),
        blob: async () => blob,
      } as unknown as Response);

    const res = await apiBlob('/vms/export?all=true');
    expect(res.contentDisposition).toBe('attachment; filename="vms.csv"');
    expect(res.blob).toBe(blob);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('url-encodes path parameters in API wrappers', async () => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));
    await vmsApi.getVm('a/b?c#d');
    expect(lastFetchCall()[0]).toBe('/api/vms/a%2Fb%3Fc%23d');
    await clustersApi.updateNode('c/1', 'n/2', { name: 'x' });
    expect(lastFetchCall()[0]).toBe('/api/clusters/c%2F1/nodes/n%2F2');
    await storageApi.deleteLun('v/1', 'l/2');
    expect(lastFetchCall()[0]).toBe('/api/storage/volumes/v%2F1/luns/l%2F2');
    await authApi.deleteUser('u/1');
    expect(lastFetchCall()[0]).toBe('/api/users/u%2F1');
    await importsApi.getImport('i/1');
    expect(lastFetchCall()[0]).toBe('/api/imports/i%2F1');
    await settingsApi.getColumnPreferences('p/1');
    expect(lastFetchCall()[0]).toBe('/api/user/preferences/p%2F1');
  });
});

describe('ApiError', () => {
  it('uses a string detail as the message', () => {
    expect(new ApiError(400, 'bad input').message).toBe('bad input');
  });

  it('falls back to a status message for non-string detail', () => {
    expect(new ApiError(500, { detail: 'x' }).message).toBe('Request failed with status 500');
  });
});

describe('detailMessage', () => {
  it('returns the string detail of an ApiError', () => {
    expect(detailMessage(new ApiError(400, 'nope'))).toBe('nope');
  });

  it('joins an array of FastAPI field errors by their msg', () => {
    const error = new ApiError(422, [{ msg: 'field a invalid' }, { msg: 'field b invalid' }]);
    expect(detailMessage(error)).toBe('field a invalid; field b invalid');
  });

  it('joins an array of plain string details', () => {
    expect(detailMessage(new ApiError(422, ['x', 'y']))).toBe('x; y');
  });

  it('falls back for array items without a msg field', () => {
    expect(detailMessage(new ApiError(422, [{ loc: ['body'] }]))).toBe('Request validation failed');
  });

  it('returns the message of a generic Error', () => {
    expect(detailMessage(new Error('network down'))).toBe('network down');
  });

  it('returns a default message for non-Error values', () => {
    expect(detailMessage('weird')).toBe('Unexpected error');
  });
});

describe('api client methods', () => {
  beforeEach(() => {
    fetchMock.mockResolvedValue(fakeResponse({ status: 200, body: '{}' }));
  });

  it('builds the expected request for each endpoint helper', async () => {
    const cases: Array<{ run: () => Promise<unknown>; url: string; method: string }> = [
      { run: () => authApi.setupStatus(), url: '/api/auth/setup', method: 'GET' },
      { run: () => authApi.setupAdmin('a@b.c', 'pw'), url: '/api/auth/setup', method: 'POST' },
      { run: () => authApi.login('a@b.c', 'pw'), url: '/api/auth/login', method: 'POST' },
      { run: () => authApi.logout(), url: '/api/auth/logout', method: 'POST' },
      { run: () => authApi.me(), url: '/api/auth/me', method: 'GET' },
      { run: () => authApi.listUsers(), url: '/api/users', method: 'GET' },
      { run: () => authApi.createUser({ email: 'a@b.c', password: 'pw', role: 'viewer', is_active: true }), url: '/api/users', method: 'POST' },
      { run: () => authApi.updateUser('u1', { role: 'admin' }), url: '/api/users/u1', method: 'PATCH' },
      { run: () => vmsApi.getVm('v1'), url: '/api/vms/v1', method: 'GET' },
      { run: () => vmsApi.deleteVm('v1'), url: '/api/vms/v1', method: 'DELETE' },
      { run: () => importsApi.getImport('i1'), url: '/api/imports/i1', method: 'GET' },
      { run: () => importsApi.commitImport('i1'), url: '/api/imports/i1/commit', method: 'POST' },
      { run: () => vmsApi.listVmOwners(), url: '/api/vms/owners', method: 'GET' },
      { run: () => settingsApi.getDropdownOptions(), url: '/api/settings/options', method: 'GET' },
      { run: () => settingsApi.getColumnPreferences('inventory'), url: '/api/user/preferences/inventory', method: 'GET' },
      { run: () => settingsApi.updateColumnPreferences('inventory', [{ key: 'name', visible: true, order: 0 }]), url: '/api/user/preferences/inventory', method: 'PUT' },
      { run: () => settingsApi.getAccent(), url: '/api/user/accent', method: 'GET' },
      { run: () => settingsApi.setAccent('blue'), url: '/api/user/accent', method: 'PUT' },
      { run: () => settingsApi.getAppSettings(), url: '/api/settings/app', method: 'GET' },
      { run: () => settingsApi.updateAppSettings({ decommission_notify_days: 30 }), url: '/api/settings/app', method: 'PATCH' },
      { run: () => settingsApi.getLdapConfig(), url: '/api/settings/ldap', method: 'GET' },
      { run: () => settingsApi.updateLdapConfig({ enabled: true, server_uri: 'ldap://example', start_tls: false, verify_tls: true, bind_dn: null, user_base_dn: 'dc=example', user_filter: '(uid={username})', email_attribute: 'mail', group_attribute: 'memberOf', admin_group_dn: null, editor_group_dn: null, viewer_group_dn: null, default_role: 'viewer' }), url: '/api/settings/ldap', method: 'PUT' },
      { run: () => settingsApi.testLdapConnection({ username: 'u', password: 'p' }), url: '/api/settings/ldap/test', method: 'POST' },
      { run: () => clustersApi.listClusters(), url: '/api/clusters', method: 'GET' },
      { run: () => clustersApi.getCluster('c1'), url: '/api/clusters/c1', method: 'GET' },
      { run: () => clustersApi.createCluster({ name: 'c1', description: 'cluster' }), url: '/api/clusters', method: 'POST' },
      { run: () => clustersApi.updateCluster('c1', { name: 'c2' }), url: '/api/clusters/c1', method: 'PATCH' },
      { run: () => clustersApi.deleteCluster('c1'), url: '/api/clusters/c1', method: 'DELETE' },
      { run: () => clustersApi.addNode('c1', { name: 'n1' }), url: '/api/clusters/c1/nodes', method: 'POST' },
      { run: () => clustersApi.updateNode('c1', 'n1', { name: 'n2' }), url: '/api/clusters/c1/nodes/n1', method: 'PATCH' },
      { run: () => clustersApi.deleteNode('c1', 'n1'), url: '/api/clusters/c1/nodes/n1', method: 'DELETE' },
      { run: () => dashboardApi.getDashboard(), url: '/api/dashboard', method: 'GET' },
      { run: () => dashboardApi.getReportSummary(), url: '/api/reports/summary', method: 'GET' },
      { run: () => vmsApi.cloneVm('v1'), url: '/api/vms/v1/clone', method: 'POST' },
      { run: () => vmsApi.bulkUpdateVms({ ids: ['v1'], patch: { environment: 'production' } }), url: '/api/vms/bulk', method: 'POST' },
      { run: () => vmsApi.listVmClusters(), url: '/api/vms/clusters', method: 'GET' },
      { run: () => vmsApi.listVmNodes(), url: '/api/vms/nodes', method: 'GET' },
      { run: () => vmsApi.listVmApplications(), url: '/api/vms/applications', method: 'GET' },
      { run: () => vmsApi.listVmTags(), url: '/api/vms/tags', method: 'GET' },
      { run: () => vmsApi.listDisks('v1'), url: '/api/vms/v1/disks', method: 'GET' },
      { run: () => vmsApi.addDisk('v1', { disk_name: 'disk1', size_gb: 10, storage_name: null, storage_type: null, sort_order: 0 }), url: '/api/vms/v1/disks', method: 'POST' },
      { run: () => vmsApi.deleteDisk('v1', 'd1'), url: '/api/vms/v1/disks/d1', method: 'DELETE' },
      { run: () => vmsApi.listNetworks('v1'), url: '/api/vms/v1/networks', method: 'GET' },
      { run: () => vmsApi.addNetwork('v1', { ip_address: '10.0.0.1', role: 'private', sort_order: 0 }), url: '/api/vms/v1/networks', method: 'POST' },
      { run: () => vmsApi.deleteNetwork('v1', 'n1'), url: '/api/vms/v1/networks/n1', method: 'DELETE' },
      { run: () => vmsApi.listApplications('v1'), url: '/api/vms/v1/applications', method: 'GET' },
      { run: () => vmsApi.addApplication('v1', { app_name: 'app', app_owner: null, description: null }), url: '/api/vms/v1/applications', method: 'POST' },
      { run: () => vmsApi.deleteApplication('v1', 'a1'), url: '/api/vms/v1/applications/a1', method: 'DELETE' },
      { run: () => vmsApi.getAuditLog('v1'), url: '/api/vms/v1/audit?limit=50', method: 'GET' },
      { run: () => vmsApi.decommissionNotifications(), url: '/api/notifications/decommissions', method: 'GET' },
    ];

    for (const tc of cases) {
      await tc.run();
      const [url, init] = lastFetchCall();
      expect(url).toBe(tc.url);
      expect((init.method ?? 'GET').toUpperCase()).toBe(tc.method);
    }
  });

  it('serializes list params and preview file uploads', async () => {
    await vmsApi.listVms(new URLSearchParams({ limit: '50', q: 'web' }));
    expect(lastFetchCall()[0]).toBe('/api/vms?limit=50&q=web');

    const payload: VmPayload = {
      name: 'x',
      virtual_hosts: [],
      description: null,
      platform: 'proxmox',
      datacenter: null,
      cluster: 'c1',
      node: null,
      external_id: null,
      sr_id: null,
      status: 'running',
      environment: 'production',
      cpu_cores: 2,
      memory_mb: 2048,
      os_family: null,
      os_distribution: null,
      os_version: null,
      owner: null,
      business_owner: null,
      pmp_enabled: false,
      monitoring_enabled: false,
      backup_enabled: false,
      backup_location: null,
      ha_enabled: false,
      criticality: 'low',
      tags: [],
      last_patch_date: null,
      last_vuln_scan_date: null,
      security_remarks: null,
      decommission_date: null,
      last_verified_at: null,
        vm_type: 'permanent',
      technical_owner: null,
      disks: [],
      networks: [],
    };
    await vmsApi.createVm(payload);
    expect(lastFetchCall()[0]).toBe('/api/vms');

    await vmsApi.updateVm('v1', { name: 'y' });
    expect(lastFetchCall()).toEqual(['/api/vms/v1', expect.objectContaining({ method: 'PATCH' })]);

    await importsApi.previewImport(new File(['a'], 'in.csv', { type: 'text/csv' }));
    const [url, init] = lastFetchCall();
    expect(url).toBe('/api/imports/preview');
    expect(init.body).toBeInstanceOf(FormData);
  });

  it('ackDecommissions posts null vm_ids when omitted', async () => {
    await vmsApi.ackDecommissions();
    const [url, init] = lastFetchCall();
    expect(url).toBe('/api/notifications/decommissions/ack');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ vm_ids: null }));
  });
  it('builds export params per scope, columns, format and disk layout', () => {
    const filters = { ...emptyFilters(), q: ['test'] };
    const base = { ids: ['id1', 'id2'], filters, columns: ['name', 'disks'], format: 'csv' as const, diskLayout: 'joined' as const };
    expect(exportParams({ ...base, scope: 'filtered' }).toString()).toBe('q=test&columns=name%2Cdisks');
    expect(exportParams({ ...base, scope: 'selected', format: 'xlsx' }).toString()).toBe('ids=id1&ids=id2&columns=name%2Cdisks&format=xlsx');
    expect(exportParams({ ...base, scope: 'all', diskLayout: 'rows' }).toString()).toBe('all=true&columns=name%2Cdisks&disk_layout=rows');
    expect(vmsApi.exportUrl(new URLSearchParams({ all: 'true' }))).toBe('/api/vms/export?all=true');
    expect(dashboardApi.reportUrl('linux')).toBe('/api/reports/linux?format=csv');
  });
  it('maps list columns to export columns in list order', () => {
    const prefs = [
      { key: 'cpu_cores', visible: true, order: 1 },
      { key: 'memory_mb', visible: true, order: 1.5 },
      { key: 'name', visible: true, order: 0 },
      { key: 'virtual_hosts', visible: false, order: 2 },
    ];
    expect(columnsFromList(prefs)).toEqual(['name', 'cpu_cores', 'memory_mb']);
  });
});
