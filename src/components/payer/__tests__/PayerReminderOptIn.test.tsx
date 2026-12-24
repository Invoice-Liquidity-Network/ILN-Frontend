import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PayerReminderOptIn from '../PayerReminderOptIn';

const walletState = { address: 'GADDR' as string | null, isConnected: true };
vi.mock('@/context/WalletContext', () => ({
  useWallet: () => walletState,
}));

const addToastMock = vi.fn();
vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

// The component reads only a masked preference through the reminders client (#1395).
const fetchPreferenceMock = vi.fn();
vi.mock('@/lib/reminders/client', () => ({
  fetchReminderPreference: (...args: unknown[]) => fetchPreferenceMock(...args),
}));

const fetchMock = vi.fn();

describe('PayerReminderOptIn', () => {
  beforeEach(() => {
    walletState.address = 'GADDR';
    walletState.isConnected = true;
    addToastMock.mockClear();
    fetchPreferenceMock.mockReset();
    fetchPreferenceMock.mockResolvedValue({ exists: false, enabled: false, maskedEmail: null });
    fetchMock.mockReset();
    (global as any).fetch = fetchMock;
  });

  it('renders nothing when the wallet is not connected', () => {
    walletState.isConnected = false;
    const { container } = render(<PayerReminderOptIn />);
    expect(container).toBeEmptyDOMElement();
    expect(fetchPreferenceMock).not.toHaveBeenCalled();
  });

  it('shows a loading skeleton while the preference loads', () => {
    fetchPreferenceMock.mockReturnValue(new Promise(() => {}));
    const { container } = render(<PayerReminderOptIn />);
    expect(container.querySelector('.animate-pulse')).toBeInTheDocument();
  });

  it('loads the preference for the connected address through the API client', async () => {
    fetchPreferenceMock.mockResolvedValue({ exists: false, enabled: false, maskedEmail: null });
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');
    expect(fetchPreferenceMock).toHaveBeenCalledWith('GADDR');
  });

  it('shows the masked destination and enabled state for a saved preference, not the raw email', async () => {
    fetchPreferenceMock.mockResolvedValue({
      exists: true,
      enabled: true,
      maskedEmail: 'm***@example.com',
    });
    render(<PayerReminderOptIn />);

    await waitFor(() => expect(screen.getByText('m***@example.com')).toBeInTheDocument());
    expect(screen.getByText('Reminders enabled')).toBeInTheDocument();
    // The email input stays empty: the full address is never loaded back into the browser.
    expect(screen.getByPlaceholderText('your@email.com')).toHaveValue('');
  });

  it('logs and stops loading when the preference fetch throws', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchPreferenceMock.mockRejectedValue(new Error('db down'));
    render(<PayerReminderOptIn />);

    await waitFor(() => expect(screen.getByPlaceholderText('your@email.com')).toBeInTheDocument());
    expect(consoleSpy).toHaveBeenCalledWith('Error loading preference:', expect.any(Error));
    consoleSpy.mockRestore();
  });

  it('toggles the enabled switch', async () => {
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');

    expect(screen.getByText('Reminders disabled')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '' }));
    expect(screen.getByText('Reminders enabled')).toBeInTheDocument();
  });

  it('disables the save button until an email is entered', async () => {
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');
    expect(screen.getByText('Save Preferences')).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('your@email.com'), {
      target: { value: 'me@example.com' },
    });
    expect(screen.getByText('Save Preferences')).not.toBeDisabled();
  });

  it('saves preferences and shows a success toast', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, saved: true, delivery: 'ok' }),
    });
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');

    fireEvent.change(screen.getByPlaceholderText('your@email.com'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.click(screen.getByText('Save Preferences'));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/reminders',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ address: 'GADDR', email: 'me@example.com', enabled: false }),
        })
      )
    );
    expect(addToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'success', title: 'Preferences saved' })
    );
  });

  it('shows a warning (saved but degraded) when delivery is degraded, not a failed-save error', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, saved: true, delivery: 'degraded' }),
    });
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');

    fireEvent.change(screen.getByPlaceholderText('your@email.com'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.click(screen.getByText('Save Preferences'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'warning',
          title: 'Preference saved, delivery temporarily degraded',
        })
      )
    );
    expect(addToastMock.mock.calls.some((call) => call[0]?.type === 'error')).toBe(false);
  });

  it('shows a warning (rate limited) on 429 instead of a failed-save error', async () => {
    fetchMock.mockResolvedValue({ status: 429, ok: false });
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');

    fireEvent.change(screen.getByPlaceholderText('your@email.com'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.click(screen.getByText('Save Preferences'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'warning', title: 'Too many attempts' })
      )
    );
    expect(addToastMock.mock.calls.some((call) => call[0]?.type === 'error')).toBe(false);
  });

  it('shows an error toast when saving fails', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');

    fireEvent.change(screen.getByPlaceholderText('your@email.com'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.click(screen.getByText('Save Preferences'));

    await waitFor(() =>
      expect(addToastMock).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'error', title: 'Save failed' })
      )
    );
  });

  it('does nothing on submit when there is no connected address', async () => {
    render(<PayerReminderOptIn />);
    await screen.findByPlaceholderText('your@email.com');
    walletState.address = null;

    fireEvent.change(screen.getByPlaceholderText('your@email.com'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.click(screen.getByText('Save Preferences'));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
