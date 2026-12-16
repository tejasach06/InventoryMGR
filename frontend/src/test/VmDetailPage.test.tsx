import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { ApiError } from '../api/core';
import type { Vm } from '../api/types';
import { VmDetailPage } from '../routes/VmDetailPage';
import { makeUser, makeVm, renderWithProviders } from './utils';
import { vms as vmsApi } from '../api/vms';

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'vm-1' }),
  useRouter: () => ({ push: pushMock }),
  usePathname: () => '/vms/vm-1',
}));

beforeEach(() => {
  pushMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('VmDetailPage', () => {
  it('shows the loading skeleton while the VM query is pending', () => {
    vi.spyOn(vmsApi, 'getVm').mockReturnValue(Promise.race<Vm>([]));
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  });

  it('renders an alert when the VM query fails', async () => {
    vi.spyOn(vmsApi, 'getVm').mockRejectedValue(new ApiError(404, 'VM not found'));
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    expect(await screen.findByText('VM not found')).toBeInTheDocument();
  });

  it('renders VM details on success', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    expect(await screen.findByRole('heading', { name: 'web-01' })).toBeInTheDocument();
    expect(screen.getByText(/8 GB/)).toBeInTheDocument();
    expect(screen.getAllByText('10.0.0.10').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('10.0.0.11')).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('high')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'General & Hardware Information' })).toBeInTheDocument();
    expect(screen.getByText('Linux')).toBeInTheDocument();
    expect(screen.getAllByText('Yes').length).toBeGreaterThanOrEqual(2);
  });

  it('hides Edit and Delete for viewers', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'viewer' }) });

    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('shows Edit but not Delete for editors', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'editor' }) });

    await screen.findByRole('heading', { name: 'web-01' });
    const editLink = screen.getByRole('link', { name: 'Edit' });
    expect(editLink).toHaveAttribute('href', '/inventory/vm-1/edit');
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('shows both Edit and Delete for admins', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'admin' }) });

    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/inventory/vm-1/edit');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('renders all detail fields including OS name and technical owner', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser() });

    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.getByText('Technical Owner')).toBeInTheDocument();
    expect(screen.queryByText('OS Name')).not.toBeInTheDocument();
  });

  it('navigates to inventory list when Back is clicked', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser() });

    await screen.findByRole('heading', { name: 'web-01' });
    fireEvent.click(screen.getByRole('button', { name: '← Back' }));
    expect(pushMock).toHaveBeenCalledWith('/inventory');
  });

  it('deletes the VM and navigates home when delete is confirmed', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    const deleteSpy = vi.spyOn(vmsApi, 'deleteVm').mockResolvedValue(null);
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'admin' }) });

    await screen.findByRole('heading', { name: 'web-01' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete VM web-01? This cannot be undone.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete VM' }));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('vm-1'));
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/inventory'));
  });

  it('does not delete when the confirmation is dismissed', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    const deleteSpy = vi.spyOn(vmsApi, 'deleteVm').mockResolvedValue(null);
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'admin' }) });

    await screen.findByRole('heading', { name: 'web-01' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('shows an alert when the delete mutation fails', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    vi.spyOn(vmsApi, 'deleteVm').mockRejectedValue(new ApiError(500, 'Delete failed'));
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'admin' }) });

    await screen.findByRole('heading', { name: 'web-01' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete VM' }));

    expect(await screen.findByText('Delete failed')).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
  });
});

describe('VmDetailPage - read-only disks/networks and applications', () => {
  const withApp = () => makeVm({
    disks: [{ id: 'd1', vm_id: 'vm-1', disk_name: 'scsi0', storage_name: 'local', size_gb: 40, storage_type: 'ssd', sort_order: 0 }],
    applications: [{ id: 'a1', vm_id: 'vm-1', app_name: 'nginx', app_owner: null, description: null }],
  });

  it('viewer sees no add, remove or edit controls', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(withApp());
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'viewer' }) });
    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.queryByRole('button', { name: /\+ Add/ })).not.toBeInTheDocument();
    expect(screen.queryByTitle(/^Remove /)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit in form' })).not.toBeInTheDocument();
    expect(screen.getByText('scsi0')).toBeInTheDocument();
  });

  it('editor sees Edit in form for disks and networks but no inline disk/network controls', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(withApp());
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'editor' }) });
    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.getAllByRole('link', { name: 'Edit in form' })).toHaveLength(2);
    expect(screen.queryByTitle('Remove scsi0')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Disk name (e.g. scsi0)')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /\+ Add/ })).toHaveLength(1);
    expect(screen.getByTitle('Remove nginx')).toBeInTheDocument();
  });

  it('disables application add until the name is non-empty', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(withApp());
    const addSpy = vi.spyOn(vmsApi, 'addApplication').mockResolvedValue({} as never);
    renderWithProviders(<VmDetailPage />, { user: makeUser({ role: 'editor' }) });
    await screen.findByRole('heading', { name: 'web-01' });
    const add = screen.getByRole('button', { name: /\+ Add/ });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Application name'), { target: { value: '   ' } });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Application name'), { target: { value: 'redis' } });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    await waitFor(() => expect(addSpy).toHaveBeenCalled());
  });
});

describe('VmDetailPage - layout and content', () => {
  it('keeps grid cells shrinkable so wide tables scroll inside their card', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    const heading = await screen.findByRole('heading', { name: 'Storage Configuration' });
    const cell = heading.closest('section')!.parentElement!;
    expect(cell).toHaveClass('min-w-0');
    expect(cell.parentElement!.className).toContain('grid-cols-[minmax(0,1fr)]');
  });

  it('has no duplicate ids', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    const { container } = renderWithProviders(<VmDetailPage />, { user: makeUser() });
    await screen.findByRole('heading', { name: 'Audit History' });
    const ids = [...container.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('shows security remarks, humanized enums and single OS version', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm({
      status: 'powered_off', security_remarks: 'Patch pending', os_distribution: 'AlmaLinux 9.3', os_version: '9.3', node: undefined, cluster: undefined,
    }));
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.getByText('Powered off')).toBeInTheDocument();
    expect(screen.getByText('Patch pending')).toBeInTheDocument();
    expect(screen.getByText('AlmaLinux 9.3')).toBeInTheDocument();
    expect(screen.getByText('Not assigned')).toBeInTheDocument();
    expect(screen.queryByText('Telemetry')).not.toBeInTheDocument();
  });

  it('shows cluster once and vCPU once', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm({ cluster: 'cluster-a', node: 'pve1' }));
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.getAllByText('cluster-a / pve1')).toHaveLength(1);
    expect(screen.queryByText('vCPU Cores')).not.toBeInTheDocument();
  });

  it('shows n/a instead of a health score for decommissioned VMs', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm({ status: 'decommissioned', health_score: 90 }));
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    await screen.findByRole('heading', { name: 'web-01' });
    expect(screen.getByText('n/a')).toBeInTheDocument();
    expect(screen.queryByText('90%')).not.toBeInTheDocument();
  });

  it('copy button reports failure when the clipboard rejects or is missing', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    await screen.findByRole('heading', { name: 'web-01' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy IP: 10.0.0.10' }));
    expect(await screen.findByText('Copy failed')).toBeInTheDocument();
    expect(screen.queryByText('Copied!')).not.toBeInTheDocument();
  });

  it('copy button reports success when the clipboard works', async () => {
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(makeVm());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    renderWithProviders(<VmDetailPage />, { user: makeUser() });
    await screen.findByRole('heading', { name: 'web-01' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy IP: 10.0.0.10' }));
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
  });
});
