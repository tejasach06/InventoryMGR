import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';

import type { DashboardStats, StorageArrayListItem, VmList } from '../api/types';
import { DashboardPage } from '../routes/DashboardPage';
import { renderWithProviders } from './utils';
import { vms as vmsApi } from '../api/vms';
import { dashboard as dashboardApi } from '../api/dashboard';
import { storage as storageApi } from '../api/storage';

const stats: DashboardStats = {
  total: 0, linux: 0, windows: 0, production: 0, development: 0,
  test_uat: 0, powered_off: 0, without_monitoring: 0, without_applications: 0,
  shutdown_stale: [], decommission_overdue: [], missing_ip: [], duplicate_ip: [],
};
const emptyVms: VmList = { items: [], total: 0, limit: 200, offset: 0 };

function array(over: boolean, id: string): StorageArrayListItem {
  return {
    id, name: id, vendor: 'synology', datacenter: null, total_capacity_gb: 100,
    used_capacity_gb: over ? 90 : 10, used_pct: over ? 90 : 10, over_threshold: over,
    volume_count: 0, lun_count: 0, share_count: 0,
  };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('DashboardPage', () => {
  it('shows a storage-alerts tile with the over-threshold count linking to /storage', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(stats);
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([array(true, 'a1'), array(false, 'a2')]);
    renderWithProviders(<DashboardPage />);

    const tile = await screen.findByText('Storage alerts');
    const link = tile.closest('a');
    expect(link).toHaveAttribute('href', '/storage');
    expect(link).toHaveTextContent('1');
  });

  it('renders alerts section with populated alert lists and correct view-all links', async () => {
    const statsWithAlerts: DashboardStats = {
      ...stats,
      shutdown_stale: [{ id: 'vm-1', name: 'stale-vm-1', environment: 'production', days: 95 }],
      decommission_overdue: [{ id: 'vm-2', name: 'overdue-vm-2', environment: 'development', days: 10 }],
      missing_ip: [{ id: 'vm-3', name: 'noip-vm-3', environment: 'testing', days: 0 }],
      duplicate_ip: [{ id: 'vm-4', name: 'dupip-vm-4', environment: 'production', days: 0, detail: '10.2.2.2' }],
    };
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(statsWithAlerts);
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);

    expect(await screen.findByText('VM Alerts')).toBeInTheDocument();
    expect(screen.getByText('4 active')).toBeInTheDocument();

    expect(screen.getByText('Powered off > 90 days')).toBeInTheDocument();
    expect(screen.getByText('Past decommission date')).toBeInTheDocument();
    expect(screen.getByText('No IP address')).toBeInTheDocument();
    expect(screen.getByText('Duplicate IP address')).toBeInTheDocument();

    expect(screen.getByText('stale-vm-1')).toBeInTheDocument();
    expect(screen.getByText('95d shutdown')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View stale shutdowns' })).toHaveAttribute('href', '/inventory?shutdown_stale=true');

    expect(screen.getByText('overdue-vm-2')).toBeInTheDocument();
    expect(screen.getByText('10d overdue')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View overdue VMs' })).toHaveAttribute('href', '/inventory?decommission_overdue=true');

    expect(screen.getByText('noip-vm-3')).toBeInTheDocument();
    expect(screen.getByText('no IP')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View VMs without IPs' })).toHaveAttribute('href', '/inventory?missing_ip=true');

    expect(screen.getByText('dupip-vm-4')).toBeInTheDocument();
    expect(screen.getByText('10.2.2.2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View VMs with duplicate IPs' })).toHaveAttribute('href', '/inventory?duplicate_ip=true');
  });

  it('url-encodes server-derived environment keys containing / ? and # in filter links', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({ ...stats, total: 3, by_environment: { 'a/b?c#d': 3 } });
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    const { container } = renderWithProviders(<DashboardPage />);

    await screen.findByText('VM Alerts');
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/inventory?environment=a%2Fb%3Fc%23d');
  });

  it('renders overflow +N more line when group exceeds 5 rows', async () => {
    const manyShutdowns = Array.from({ length: 7 }, (_, i) => ({
      id: `vm-stale-${i}`, name: `stale-vm-${i}`, environment: 'production' as const, days: 100 + i,
    }));
    const statsWithOverflow: DashboardStats = {
      ...stats,
      shutdown_stale: manyShutdowns,
    };
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(statsWithOverflow);
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);

    expect(await screen.findByText('VM Alerts')).toBeInTheDocument();
    expect(screen.getByText('7 active')).toBeInTheDocument();
    expect(screen.getByText('+2 more')).toBeInTheDocument();
    expect(screen.getByText('stale-vm-0')).toBeInTheDocument();
    expect(screen.getByText('stale-vm-4')).toBeInTheDocument();
    expect(screen.queryByText('stale-vm-5')).not.toBeInTheDocument();
  });

  it.each<Record<string, number>>([{}, { unknown: 0 }])('shows reported power states without Unknown for %j', async (unknown) => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...stats, total: 861,
      by_status: { running: 729, powered_off: 95, decommissioned: 37, ...unknown },
    });
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);

    const section = (await screen.findByRole('heading', { name: 'Power state' })).closest('section')!;
    expect(within(section).getByText('Running').closest('li')).toHaveTextContent(/Running\s*729/);
    expect(within(section).getByText('Powered off').closest('li')).toHaveTextContent(/Powered off\s*95/);
    expect(within(section).getByText('Decommissioned').closest('li')).toHaveTextContent(/Decommissioned\s*37/);
    const donut = within(section).getByRole('img', { name: 'Power state distribution' });
    expect(donut.querySelector('text')).toHaveTextContent('861');
    expect(donut.querySelector('circle[stroke="var(--color-status-decommissioned)"]')).toBeInTheDocument();
    expect(within(section).queryByText('Other')).not.toBeInTheDocument();
    expect(within(section).queryByText('Unknown')).not.toBeInTheDocument();
    expect(donut.querySelector('circle[stroke="var(--color-status-unknown)"]')).not.toBeInTheDocument();
  });

  it('shows only the reported Unknown count and color', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...stats, total: 900,
      by_status: { running: 729, powered_off: 95, decommissioned: 37, unknown: 5 },
    });
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);

    const section = (await screen.findByRole('heading', { name: 'Power state' })).closest('section')!;
    expect(within(section).getByText('Unknown').closest('li')).toHaveTextContent(/Unknown\s*5/);
    expect(within(section).getByRole('img').querySelector('circle[stroke="var(--color-status-unknown)"]')).toBeInTheDocument();
    expect(within(section).queryByText('Other')).not.toBeInTheDocument();
  });

  it('keeps zero Running and Powered off legend entries without Unknown slices', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(stats);
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);

    const section = (await screen.findByRole('heading', { name: 'Power state' })).closest('section')!;
    expect(within(section).getByText('Running').closest('li')).toHaveTextContent(/Running\s*0/);
    expect(within(section).getByText('Powered off').closest('li')).toHaveTextContent(/Powered off\s*0/);
    expect(within(section).queryByText('Unknown')).not.toBeInTheDocument();
    expect(within(section).getByRole('img').querySelectorAll('circle[stroke="var(--color-status-unknown)"]')).toHaveLength(0);
  });

  it('says all clear and operational only when VMs exist and no alerts are active', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({ ...stats, total: 10, by_status: { running: 8, decommissioned: 2 } });
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);
    expect(await screen.findByText('Fleet operational')).toBeInTheDocument();
    expect(screen.getByText('All clear')).toBeInTheDocument();
    expect(screen.getByText('8 live VMs · 2 decommissioned')).toBeInTheDocument();
  });

  it('shows a no-data state with an import link instead of all clear on an empty fleet', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(stats);
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);
    expect(await screen.findByText('No VMs tracked yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Import VMs/ })).toHaveAttribute('href', '/imports/new');
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
    expect(screen.queryByText('Fleet operational')).not.toBeInTheDocument();
  });

  it('raises the banner to risk for critical VM alerts even when storage is fine', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...stats, total: 5,
      duplicate_ip: [{ id: 'vm-4', name: 'dupip-vm-4', environment: 'production', days: 0, detail: '10.2.2.2' }],
    });
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([array(false, 'a1')]);
    renderWithProviders(<DashboardPage />);
    expect(await screen.findByText('1 critical VM alert')).toBeInTheDocument();
    expect(screen.queryByText('Fleet operational')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Review VM alerts/ })).toHaveAttribute('href', '#vm-alerts');
  });

  it('shows Unknown health and no zeroed tiles when the stats request fails', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockRejectedValue(new Error('boom'));
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Failed to refresh metrics/);
    expect(screen.getByText('Fleet data unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Total VMs')).not.toBeInTheDocument();
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
  });

  it('collapses empty alert groups into one line and links +N more to the filtered list', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, name: `stale-${i}`, environment: 'production' as const, days: 100 + i }));
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({ ...stats, total: 7, shutdown_stale: many });
    vi.spyOn(vmsApi, 'listVms').mockResolvedValue(emptyVms);
    vi.spyOn(storageApi, 'listArrays').mockResolvedValue([]);
    renderWithProviders(<DashboardPage />);
    expect(await screen.findByText(/No issues: Past decommission date · No IP address · Duplicate IP address/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '+2 more' })).toHaveAttribute('href', '/inventory?shutdown_stale=true');
  });
});
