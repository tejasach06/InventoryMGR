import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';

import { VmFormPage } from '../routes/VmFormPage';
import { makeVm, renderWithProviders } from './utils';
import { vms as vmsApi } from '../api/vms';
import { settings as settingsApi } from '../api/settings';

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock('next/navigation', () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: pushMock }),
  usePathname: () => '/vms/new',
}));

beforeEach(() => {
  pushMock.mockReset();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(settingsApi, 'getDropdownOptions').mockResolvedValue({
    cpu: [], datacenter: [], disk: [], cluster: [], os: [], os_by_family: { linux: [], windows: [] },
  });
  vi.spyOn(vmsApi, 'listVmOwners').mockResolvedValue([]);
  vi.spyOn(vmsApi, 'listVmSuggestions').mockResolvedValue({});
  vi.spyOn(vmsApi, 'listVmClusters').mockResolvedValue([]);
  vi.spyOn(vmsApi, 'listVmNodes').mockResolvedValue([]);
  vi.spyOn(vmsApi, 'listVmTags').mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('VmFormPage vm_type / decommission_date gating', () => {
  it('disables decommission date for a permanent VM and enables it for temporary', () => {
    renderWithProviders(<VmFormPage mode="create" />);

    expect(screen.getByLabelText('Decommission Date')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('VM Type'), { target: { value: 'temporary' } });
    expect(screen.getByLabelText('Decommission Date')).not.toBeDisabled();
  });

  it('clears decommission date when switching back to permanent', () => {
    renderWithProviders(<VmFormPage mode="create" />);

    fireEvent.change(screen.getByLabelText('VM Type'), { target: { value: 'temporary' } });
    fireEvent.change(screen.getByLabelText('Decommission Date'), { target: { value: '2026-12-31' } });
    expect(screen.getByLabelText('Decommission Date')).toHaveValue('2026-12-31');

    fireEvent.change(screen.getByLabelText('VM Type'), { target: { value: 'permanent' } });
    expect(screen.getByLabelText('Decommission Date')).toHaveValue('');
    expect(screen.getByLabelText('Decommission Date')).toBeDisabled();
  });

  it('rejects submitting a temporary VM without a decommission date', async () => {
    const create = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm({ id: 'vm-new' }));
    renderWithProviders(<VmFormPage mode="create" />);

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'temp-vm' } });
    fireEvent.change(screen.getByLabelText(/^Cluster/), { target: { value: 'cluster-a' } });
    fireEvent.change(screen.getByLabelText(/^Status/), { target: { value: 'running' } });
    fireEvent.change(screen.getByLabelText(/^Environment/), { target: { value: 'testing' } });
    fireEvent.change(screen.getByLabelText(/^CPU cores/), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(/^Memory GB/), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('VM Type'), { target: { value: 'temporary' } });
    fireEvent.submit(screen.getByLabelText(/^Name/).closest('form') as HTMLFormElement);

    expect(await screen.findByText('Decommission date is required for temporary VMs.')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });
});
