/**
 * AddressBook component tests
 *
 * Covers:
 *  - #862  edit-save-rerender regression (edit → save → new value displayed)
 *  - #863  address-format and duplicate-entry validation on add and save
 *  - #864  save-failure handling: error toast shown, edit form stays open
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AddressBookPage from '../AddressBook';
import type { AddressBookResult } from '@/hooks/useAddressBook';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

const addToastMock = vi.fn();
vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

const VALID_ADDRESS_ALICE = 'GALICEALICEALICEALICEALICEALICEALICEALICEALICEALICEALICE12';
const VALID_ADDRESS_BOB = 'GBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOBBOB1234';
const VALID_ADDRESS_CAROL = 'GCAROLCAROLCAROLCAROLCAROLCAROLCAROLCAROLCAROLCAROLCARO12';

type Entry = { id: string; address: string; nickname: string };

const { mockState } = vi.hoisted(() => ({
  mockState: {
    addressBook: [] as Entry[],
    status: 'ready' as 'idle' | 'loading' | 'ready' | 'unavailable',
    recovery: null as string | null,
    dismissRecovery: vi.fn(),
    addAddress: vi.fn(),
    updateAddress: vi.fn(),
    deleteAddress: vi.fn(),
    searchAddresses: vi.fn(),
  },
}));

vi.mock('@/hooks/useAddressBook', () => ({
  __esModule: true,
  default: () => mockState,
}));

describe('AddressBookPage', () => {
  beforeEach(() => {
    addToastMock.mockClear();
    mockState.addressBook = [
      { id: '1', address: VALID_ADDRESS_ALICE, nickname: 'Alice' },
      { id: '2', address: VALID_ADDRESS_BOB, nickname: 'Bob' },
    ];
    mockState.status = 'ready';
    mockState.recovery = null;
    mockState.dismissRecovery.mockReset();
    mockState.addAddress.mockReset();
    mockState.addAddress.mockReturnValue({ ok: true } satisfies AddressBookResult);
    mockState.updateAddress.mockReset();
    mockState.updateAddress.mockResolvedValue({ ok: true } satisfies AddressBookResult);
    mockState.deleteAddress.mockReset();
    mockState.deleteAddress.mockResolvedValue(undefined);
    mockState.searchAddresses.mockReset();
    mockState.searchAddresses.mockImplementation((query: string) => {
      if (!query) return mockState.addressBook;
      const lower = query.toLowerCase();
      return mockState.addressBook.filter(
        (entry) =>
          entry.nickname.toLowerCase().includes(lower) ||
          entry.address.toLowerCase().includes(lower)
      );
    });
  });

  // ── Rendering ───────────────────────────────────────────────────────────────

  it('renders each address book entry with its truncated address', () => {
    render(<AddressBookPage />);
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('GALICE...CE12')).toBeInTheDocument();
  });

  it('shows an empty state when there are no matching addresses', () => {
    mockState.addressBook = [];
    render(<AddressBookPage />);
    expect(screen.getByText('addressBook.noAddresses')).toBeInTheDocument();
  });

  // ── Add validation (#863) ────────────────────────────────────────────────────

  it('shows missingFields error when adding without both fields', async () => {
    mockState.addAddress.mockReturnValue({ ok: false, error: 'MISSING_FIELDS' });
    render(<AddressBookPage />);
    fireEvent.click(screen.getByText('addressBook.addAddress'));
    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.missingFields',
      })
    );
    expect(mockState.addAddress).toHaveBeenCalledWith('', '');
  });

  it('shows invalidAddress error when address format is wrong', async () => {
    mockState.addAddress.mockReturnValue({ ok: false, error: 'INVALID_ADDRESS' });
    render(<AddressBookPage />);
    fireEvent.change(screen.getByPlaceholderText('addressBook.stellarAddressPlaceholder'), {
      target: { value: 'NOT-A-STELLAR-ADDRESS' },
    });
    fireEvent.change(screen.getByPlaceholderText('addressBook.nicknamePlaceholder'), {
      target: { value: 'Bad Addr' },
    });
    fireEvent.click(screen.getByText('addressBook.addAddress'));
    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.invalidAddress',
      })
    );
  });

  it('shows duplicateAddress error when address already exists', async () => {
    mockState.addAddress.mockReturnValue({ ok: false, error: 'DUPLICATE_ADDRESS' });
    render(<AddressBookPage />);
    fireEvent.change(screen.getByPlaceholderText('addressBook.stellarAddressPlaceholder'), {
      target: { value: VALID_ADDRESS_ALICE },
    });
    fireEvent.change(screen.getByPlaceholderText('addressBook.nicknamePlaceholder'), {
      target: { value: 'Duplicate' },
    });
    fireEvent.click(screen.getByText('addressBook.addAddress'));
    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.duplicateAddress',
      })
    );
  });

  it('adds a new address and clears the form on success', async () => {
    render(<AddressBookPage />);
    fireEvent.change(screen.getByPlaceholderText('addressBook.stellarAddressPlaceholder'), {
      target: { value: VALID_ADDRESS_CAROL },
    });
    fireEvent.change(screen.getByPlaceholderText('addressBook.nicknamePlaceholder'), {
      target: { value: 'Carol' },
    });
    fireEvent.click(screen.getByText('addressBook.addAddress'));

    await waitFor(() =>
      expect(mockState.addAddress).toHaveBeenCalledWith(VALID_ADDRESS_CAROL, 'Carol')
    );
    expect(addToastMock).toHaveBeenCalledWith({
      type: 'success',
      title: 'addressBook.success.added',
    });
    expect(screen.getByPlaceholderText('addressBook.stellarAddressPlaceholder')).toHaveValue('');
    expect(screen.getByPlaceholderText('addressBook.nicknamePlaceholder')).toHaveValue('');
  });

  // ── Edit ─────────────────────────────────────────────────────────────────────

  it('opens the edit form with the selected entry values', () => {
    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);

    expect(screen.getByLabelText('addressBook.editAddressLabel')).toHaveValue(VALID_ADDRESS_ALICE);
    expect(screen.getByLabelText('addressBook.editNicknameLabel')).toHaveValue('Alice');
  });

  it('saves the edited values and shows a success toast', async () => {
    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);

    fireEvent.change(screen.getByLabelText('addressBook.editAddressLabel'), {
      target: { value: VALID_ADDRESS_CAROL },
    });
    fireEvent.change(screen.getByLabelText('addressBook.editNicknameLabel'), {
      target: { value: 'Alice Renamed' },
    });

    fireEvent.click(screen.getByText('addressBook.save'));

    await waitFor(() =>
      expect(mockState.updateAddress).toHaveBeenCalledWith('1', {
        address: VALID_ADDRESS_CAROL,
        nickname: 'Alice Renamed',
      })
    );
    expect(addToastMock).toHaveBeenCalledWith({
      type: 'success',
      title: 'addressBook.success.updated',
    });
    await waitFor(() => expect(screen.queryByText('addressBook.save')).not.toBeInTheDocument());
  });

  it('edit-save-rerender: re-render shows the new nickname after save', async () => {
    const { rerender } = render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);
    fireEvent.change(screen.getByLabelText('addressBook.editNicknameLabel'), {
      target: { value: 'Alice Updated' },
    });

    mockState.addressBook = [
      { id: '1', address: VALID_ADDRESS_ALICE, nickname: 'Alice Updated' },
      { id: '2', address: VALID_ADDRESS_BOB, nickname: 'Bob' },
    ];

    fireEvent.click(screen.getByText('addressBook.save'));
    await waitFor(() => expect(screen.queryByText('addressBook.save')).not.toBeInTheDocument());

    rerender(<AddressBookPage />);

    expect(screen.getByText('Alice Updated')).toBeInTheDocument();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
  });

  it('cancel leaves the entry unchanged', () => {
    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);
    fireEvent.change(screen.getByLabelText('addressBook.editNicknameLabel'), {
      target: { value: 'Should Not Persist' },
    });
    fireEvent.click(screen.getByText('addressBook.cancel'));

    expect(screen.queryByText('addressBook.save')).not.toBeInTheDocument();
    expect(mockState.updateAddress).not.toHaveBeenCalled();
  });

  // ── Save-failure rollback (#864) ─────────────────────────────────────────────

  it('shows saveFailed error and keeps the edit form open when update persistence fails', async () => {
    mockState.updateAddress.mockResolvedValue({ ok: false, error: 'PERSIST_FAILED' });

    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);
    fireEvent.click(screen.getByText('addressBook.save'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.saveFailed',
      })
    );
    expect(screen.getByText('addressBook.save')).toBeInTheDocument();
    expect(addToastMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('shows saveFailed error and keeps add form values when add persistence fails', async () => {
    mockState.addAddress.mockReturnValue({ ok: false, error: 'PERSIST_FAILED' });

    render(<AddressBookPage />);
    fireEvent.change(screen.getByPlaceholderText('addressBook.stellarAddressPlaceholder'), {
      target: { value: VALID_ADDRESS_CAROL },
    });
    fireEvent.change(screen.getByPlaceholderText('addressBook.nicknamePlaceholder'), {
      target: { value: 'Carol' },
    });
    fireEvent.click(screen.getByText('addressBook.addAddress'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.saveFailed',
      })
    );
    expect(screen.getByPlaceholderText('addressBook.stellarAddressPlaceholder')).toHaveValue(
      VALID_ADDRESS_CAROL
    );
    expect(screen.getByPlaceholderText('addressBook.nicknamePlaceholder')).toHaveValue('Carol');
  });

  it('shows invalidAddress error when saving an edit with a bad format', async () => {
    mockState.updateAddress.mockResolvedValue({ ok: false, error: 'INVALID_ADDRESS' });

    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);
    fireEvent.change(screen.getByLabelText('addressBook.editAddressLabel'), {
      target: { value: 'BADFORMAT' },
    });
    fireEvent.click(screen.getByText('addressBook.save'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.invalidAddress',
      })
    );
    expect(screen.getByText('addressBook.save')).toBeInTheDocument();
  });

  it('shows duplicateAddress error when saving an edit that collides with another entry', async () => {
    mockState.updateAddress.mockResolvedValue({ ok: false, error: 'DUPLICATE_ADDRESS' });

    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.edit')[0]);
    fireEvent.change(screen.getByLabelText('addressBook.editAddressLabel'), {
      target: { value: VALID_ADDRESS_BOB },
    });
    fireEvent.click(screen.getByText('addressBook.save'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith({
        type: 'error',
        title: 'addressBook.errors.duplicateAddress',
      })
    );
    expect(screen.getByText('addressBook.save')).toBeInTheDocument();
  });

  // ── Delete ───────────────────────────────────────────────────────────────────

  it('deletes an address', async () => {
    render(<AddressBookPage />);
    fireEvent.click(screen.getAllByTitle('addressBook.delete')[0]);
    await waitFor(() => expect(mockState.deleteAddress).toHaveBeenCalledWith('1'));
    expect(addToastMock).toHaveBeenCalledWith({
      type: 'success',
      title: 'addressBook.success.deleted',
    });
  });

  // ── Search ───────────────────────────────────────────────────────────────────

  it('updates the search query and shows a filtered count when it differs from the full list', () => {
    render(<AddressBookPage />);
    fireEvent.change(screen.getByPlaceholderText('addressBook.searchPlaceholder'), {
      target: { value: 'Alice' },
    });
    expect(mockState.searchAddresses).toHaveBeenCalledWith('Alice');
    expect(screen.getByText(/1 addressBook\.shownOf/)).toBeInTheDocument();
  });

  // ── Storage state ────────────────────────────────────────────────────────────

  it('displays an unavailable alert when address book storage is unavailable', () => {
    mockState.status = 'unavailable';
    render(<AddressBookPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('addressBook.errors.storageUnavailable');
  });

  it('shows a dismissible recovery notice when stored data was rejected', () => {
    mockState.recovery = 'TAMPERED';
    render(<AddressBookPage />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('addressBook.recovery.title');
    expect(alert).toHaveTextContent('addressBook.recovery.TAMPERED');

    fireEvent.click(screen.getByRole('button', { name: 'addressBook.recovery.dismiss' }));
    expect(mockState.dismissRecovery).toHaveBeenCalled();
  });
});
