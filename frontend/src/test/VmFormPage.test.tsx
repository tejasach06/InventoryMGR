import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VmFormPage } from '../routes/VmFormPage';
import { vms as vmsApi } from '../api/vms';
import { ApiError } from '../api/core';
import type { Vm } from '../api/types';
import { makeVm, renderWithProviders } from './utils';
import { settings as settingsApi } from '../api/settings';

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'vm-1' }),
  useRouter: () => ({ push: pushMock }),
  usePathname: () => '/vms/vm-1/edit',
}));

function fillRequiredCreateFields() {
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'test-vm' } });
  fireEvent.change(screen.getByLabelText(/^Cluster/), { target: { value: 'cluster-x' } });
  fireEvent.change(screen.getByLabelText(/^Status/), { target: { value: 'running' } });
  fireEvent.change(screen.getByLabelText(/^Environment/), { target: { value: 'production' } });
  fireEvent.change(screen.getByLabelText(/^CPU cores/), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText(/^Memory GB/), { target: { value: '4' } });
  fireEvent.change(screen.getByLabelText('Disk 1 size'), { target: { value: '50' } });
}

beforeEach(() => {
  pushMock.mockClear();
  // jsdom does not implement scrollIntoView, which the submit handler calls on the first invalid field.
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(settingsApi, 'getDropdownOptions').mockResolvedValue({ cpu: [], datacenter: [], disk: [], cluster: [], os: [], os_by_family: { linux: [], windows: [] } });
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

describe('VmFormPage', () => {
  it('renders the create heading and required fields in create mode', async () => {
    renderWithProviders(<VmFormPage mode="create" />);

    expect(await screen.findByRole('heading', { name: 'New VM' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Cluster/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Memory GB/)).toBeInTheDocument();
    expect(screen.getByLabelText('Disk 1 size')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save VM' })).toBeInTheDocument();
    const status = screen.getByLabelText(/^Status/);
    expect(status).toHaveValue('');
    expect(within(status).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Select a status', 'running', 'powered_off', 'decommissioned',
    ]);
    expect(within(status).getByRole('option', { name: 'Select a status' })).toBeDisabled();
  });

  it('shows validation errors and does not submit when required fields are blank', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    expect(await screen.findByText('Name is required.')).toBeInTheDocument();
    expect(screen.getByText('Cluster is required.')).toBeInTheDocument();
    expect(screen.getByText('Select a status.')).toBeInTheDocument();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('creates a VM and navigates on success, applying the GB to MB transform', async () => {
    const createSpy = vi
      .spyOn(vmsApi, 'createVm')
      .mockResolvedValue(makeVm({ id: 'vm-99', name: 'test-vm' }));
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    const payload = createSpy.mock.calls[0][0];
    expect(payload.name).toBe('test-vm');
    expect(payload.memory_mb).toBe(4096);
    expect(payload.status).toBe('running');
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/inventory/vm-99'));
  });

  it('lists Linux, Windows, Undefined in order and creates an unset family after clearing Linux', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    const family = screen.getByLabelText('OS family');
    expect(within(family).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Linux', 'Windows', 'Undefined',
    ]);
    expect(family).toHaveValue('');
    expect(family).toHaveDisplayValue('Undefined');

    fillRequiredCreateFields();
    fireEvent.change(family, { target: { value: 'linux' } });
    expect(family).toHaveDisplayValue('Linux');
    fireEvent.change(family, { target: { value: '' } });
    expect(family).toHaveDisplayValue('Undefined');
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0].os_family).toBeNull();
  });

  it('defaults an IP row to the private role and submits the chosen role', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm({ id: 'vm-55' }));
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();
    const role = screen.getByLabelText('IP role 1');
    expect(role).toHaveValue('private');

    fireEvent.change(screen.getByLabelText('IP address 1'), { target: { value: '203.0.113.4' } });
    fireEvent.change(role, { target: { value: 'public' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0].networks?.[0]).toMatchObject({
      ip_address: '203.0.113.4',
      role: 'public',
    });
  });

  it('sends backup_enabled true when the backup checkbox is toggled on', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm({ id: 'vm-77' }));
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();
    const backup = screen.getByLabelText('Backup enabled');
    expect(backup).not.toBeChecked();
    fireEvent.click(backup);
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0].backup_enabled).toBe(true);
  });

  it('shows backup_location field only when backup is enabled', async () => {
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    // Field should not be present when backup is off
    expect(screen.queryByLabelText('Backup Location')).not.toBeInTheDocument();

    // Toggle backup on
    fireEvent.click(screen.getByLabelText('Backup enabled'));
    expect(screen.getByLabelText('Backup Location')).toBeInTheDocument();

    // Toggle backup off
    fireEvent.click(screen.getByLabelText('Backup enabled'));
    expect(screen.queryByLabelText('Backup Location')).not.toBeInTheDocument();
  });

  it('keeps the backup_location value when backup is toggled off and on, but does not submit it while off', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm({ id: 'vm-66' }));
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fireEvent.click(screen.getByLabelText('Backup enabled'));
    fireEvent.change(screen.getByLabelText('Backup Location'), { target: { value: 'NAS-01 /backups' } });

    fireEvent.click(screen.getByLabelText('Backup enabled'));
    expect(screen.queryByLabelText('Backup Location')).not.toBeInTheDocument();

    // Saving with backup off must not send the hidden location
    fillRequiredCreateFields();
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0].backup_location).toBeNull();

    // Re-checking restores what was typed
    fireEvent.click(screen.getByLabelText('Backup enabled'));
    expect(screen.getByLabelText('Backup Location')).toHaveValue('NAS-01 /backups');
  });

  it('submits backup_location when backup is enabled with a location', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm({ id: 'vm-88' }));
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();
    fireEvent.click(screen.getByLabelText('Backup enabled'));
    fireEvent.change(screen.getByLabelText('Backup Location'), { target: { value: 'Veeam Cloud Connect' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0].backup_location).toBe('Veeam Cloud Connect');
  });

  it('requires replacing a legacy unknown status before saving an edit', async () => {
    const vm = makeVm({ status: 'unknown' });
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(vm);
    const updateSpy = vi.spyOn(vmsApi, 'updateVm').mockResolvedValue(vm);
    renderWithProviders(<VmFormPage mode="edit" />);

    const status = await screen.findByLabelText(/^Status/);
    await waitFor(() => expect(status).toHaveValue('unknown'));
    expect(status).toHaveDisplayValue('Unknown (select a status)');
    expect(within(status).getByRole('option', { name: 'Unknown (select a status)' })).toBeDisabled();
    expect(within(status).getAllByRole('option').filter((option) => !option.hasAttribute('disabled'))
      .map((option) => option.getAttribute('value'))).toEqual(['running', 'powered_off', 'decommissioned']);
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    expect(await screen.findByText('Select a status.')).toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.change(status, { target: { value: 'powered_off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy.mock.calls[0][1].status).toBe('powered_off');
  });

  it.each([
    ['linux', 'Linux'],
    ['windows', 'Windows'],
    [null, 'Undefined'],
  ] as const)('pre-populates OS family %s and clears it via updateVm', async (osFamily, label) => {
    const vm = makeVm({ id: 'vm-1', name: 'web-01', os_family: osFamily });
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(vm);
    const updateSpy = vi.spyOn(vmsApi, 'updateVm').mockResolvedValue(vm);
    renderWithProviders(<VmFormPage mode="edit" />);

    const nameInput = await screen.findByLabelText(/^Name/);
    await waitFor(() => expect(nameInput).toHaveValue('web-01'));

    const family = screen.getByLabelText('OS family');
    expect(family).toHaveValue(osFamily ?? '');
    expect(family).toHaveDisplayValue(label);
    fireEvent.change(family, { target: { value: '' } });
    expect(family).toHaveDisplayValue('Undefined');

    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy.mock.calls[0][0]).toBe('vm-1');
    expect(updateSpy.mock.calls[0][1].name).toBe('web-01');
    expect(updateSpy.mock.calls[0][1].memory_mb).toBe(8192);
    expect(updateSpy.mock.calls[0][1].os_family).toBeNull();
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/inventory/vm-1'));
  });

  it('pre-populates backup_location in edit mode when backup is enabled with a location', async () => {
    const vm = makeVm({ id: 'vm-2', name: 'db-01', backup_enabled: true, backup_location: 'NAS-02 /db-backups' });
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(vm);
    vi.spyOn(vmsApi, 'updateVm').mockResolvedValue(vm);
    renderWithProviders(<VmFormPage mode="edit" />);

    // Wait for form to load
    await screen.findByRole('heading', { name: /Edit/ });

    // Backup checkbox should be checked and location field visible with saved value
    expect(screen.getByLabelText('Backup enabled')).toBeChecked();
    expect(screen.getByLabelText('Backup Location')).toHaveValue('NAS-02 /db-backups');
  });

  it('does not show backup_location in edit mode when backup is disabled', async () => {
    const vm = makeVm({ id: 'vm-3', name: 'app-01', backup_enabled: false, backup_location: null });
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(vm);
    vi.spyOn(vmsApi, 'updateVm').mockResolvedValue(vm);
    renderWithProviders(<VmFormPage mode="edit" />);

    await screen.findByRole('heading', { name: /Edit/ });

    expect(screen.getByLabelText('Backup enabled')).not.toBeChecked();
    expect(screen.queryByLabelText('Backup Location')).not.toBeInTheDocument();
  });

  it('shows the loading skeleton while the VM query is pending in edit mode', async () => {
    vi.spyOn(vmsApi, 'getVm').mockReturnValue(new Promise<Vm>(() => {}));
    renderWithProviders(<VmFormPage mode="edit" />);

    const skeleton = await screen.findByRole('status', { name: /loading/i });
    expect(skeleton).toHaveAttribute('aria-label', 'Loading form');
    expect(screen.queryByRole('button', { name: 'Save VM' })).not.toBeInTheDocument();
  });

  it('shows an Alert when the create mutation is rejected', async () => {
    vi.spyOn(vmsApi, 'createVm').mockRejectedValue(new ApiError(400, 'Name already exists'));
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Name already exists');
  });

  it.each([
    { count: 1, value: 'x'.repeat(256), message: 'Each virtual host must be at most 255 characters.' },
    { count: 101, value: '', message: 'Use at most 100 virtual hosts.' },
  ])('shows virtual host errors and allows saving after correction ($count rows)', async ({ count, value, message }) => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });
    fillRequiredCreateFields();
    const addHost = screen.getByRole('button', { name: '+ Add virtual host' });
    for (let i = 0; i < count; i++) {
      fireEvent.click(addHost);
    }
    const host = screen.getByLabelText('Virtual host 1');
    fireEvent.change(host, { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    // Focus lands on the error summary; its link moves focus to the field.
    const summary = screen.getByRole('alert', { name: /before saving/ });
    await waitFor(() => expect(summary).toHaveFocus());
    fireEvent.click(within(summary).getByRole('link', { name: /Virtual hosts/ }));
    expect(host).toHaveFocus();
    expect(host).toHaveAttribute('aria-invalid', 'true');
    expect(host).toHaveAccessibleDescription(message);
    expect(createSpy).not.toHaveBeenCalled();

    if (count > 100) {
      fireEvent.click(screen.getByRole('button', { name: 'Remove virtual host 101' }));
    }
    fireEvent.change(host, { target: { value: 'valid.example.com' } });
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ virtual_hosts: ['valid.example.com'] }));
  });

  it('allows adding, updating, and removing virtual hosts and submits them', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();

    fireEvent.click(screen.getByRole('button', { name: '+ Add virtual host' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add virtual host' }));

    const host1 = screen.getByLabelText('Virtual host 1');
    const host2 = screen.getByLabelText('Virtual host 2');
    fireEvent.change(host1, { target: { value: 'app.example.com' } });
    fireEvent.change(host2, { target: { value: 'temp.example.com' } });

    fireEvent.click(screen.getByRole('button', { name: 'Remove virtual host 2' }));
    expect(screen.queryByLabelText('Virtual host 2')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    await waitFor(() => expect(createSpy).toHaveBeenCalled());
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        virtual_hosts: ['app.example.com'],
      }),
    );
  });
});

describe('VmFormPage validation, summary and unsaved changes', () => {
  it('starts Environment empty and requires a choice', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    const env = screen.getByLabelText(/^Environment/);
    expect(env).toHaveValue('');
    expect(env).toHaveAttribute('aria-required', 'true');

    fillRequiredCreateFields();
    fireEvent.change(env, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    expect(await screen.findByText('Select an environment.')).toBeInTheDocument();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('validates a field on blur and clears the error once it is fixed', async () => {
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    const memory = screen.getByLabelText(/^Memory GB/);
    expect(memory).toHaveAttribute('aria-required', 'true');
    fireEvent.change(memory, { target: { value: '0' } });
    expect(screen.queryByText('Memory must be at least 1 GB.')).not.toBeInTheDocument();
    fireEvent.blur(memory);
    expect(await screen.findByText('Memory must be at least 1 GB.')).toBeInTheDocument();
    expect(memory).toHaveAttribute('aria-invalid', 'true');
    expect(memory.getAttribute('aria-describedby')).toBe('memory_mb-error');

    fireEvent.change(memory, { target: { value: '2' } });
    fireEvent.blur(memory);
    await waitFor(() => expect(screen.queryByText('Memory must be at least 1 GB.')).not.toBeInTheDocument());
  });

  it('shows a focused error summary with links to the invalid fields on a failed submit', async () => {
    vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    const summary = await screen.findByRole('alert', { name: /Fix \d+ problems? before saving/ });
    await waitFor(() => expect(summary).toHaveFocus());
    const link = within(summary).getByRole('link', { name: /Name is required/ });
    fireEvent.click(link);
    expect(screen.getByLabelText(/^Name/)).toHaveFocus();
  });

  it('blocks save on a disk without a size and keeps the row', async () => {
    const createSpy = vi.spyOn(vmsApi, 'createVm').mockResolvedValue(makeVm());
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    fillRequiredCreateFields();
    fireEvent.click(screen.getByRole('button', { name: '+ Add another disk' }));
    fireEvent.change(screen.getByLabelText('Disk 2 name'), { target: { value: 'data' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));

    expect((await screen.findAllByText('Disk 2 needs a size')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Disk 2 size')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Disk 2 name')).toHaveValue('data');
    expect(createSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Disk 2 size'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0].disks).toHaveLength(2);
  });

  it('edits and submits technical_owner', async () => {
    const vm = makeVm({ id: 'vm-1', technical_owner: 'sam' });
    vi.spyOn(vmsApi, 'getVm').mockResolvedValue(vm);
    const updateSpy = vi.spyOn(vmsApi, 'updateVm').mockResolvedValue(vm);
    renderWithProviders(<VmFormPage mode="edit" />);
    await screen.findByRole('heading', { name: `Edit ${vm.name}` });

    const tech = screen.getByLabelText('Technical Owner');
    expect(tech).toHaveValue('sam');
    fireEvent.change(tech, { target: { value: 'robin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save VM' }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy.mock.calls[0][1].technical_owner).toBe('robin');
  });

  it('shows Unsaved changes when dirty and confirms discard through the dialog on Cancel', async () => {
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });

    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'x' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    expect(pushMock).toHaveBeenCalledWith('/inventory/vm-1');
  });

  it('uses the shared labels', async () => {
    renderWithProviders(<VmFormPage mode="create" />);
    await screen.findByRole('heading', { name: 'New VM' });
    expect(screen.getByLabelText('VM ID')).toBeInTheDocument();
    expect(screen.getByLabelText(/^CPU cores/)).toBeInTheDocument();
    expect(screen.getByLabelText('Last Patch Date')).toHaveAttribute('placeholder', 'yyyy-mm-dd');
  });
});
