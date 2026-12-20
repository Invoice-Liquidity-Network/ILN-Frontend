import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQuery } from '@tanstack/react-query';

describe('MaintenanceModeBanner', () => {
  beforeEach(() => {
    vi.resetModules();
    window.sessionStorage.clear();
    vi.mocked(useQuery).mockReturnValue({
      data: { state: 'active', paused: false },
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders prominently when maintenance mode is enabled', async () => {
    vi.stubEnv('NEXT_PUBLIC_MAINTENANCE_MODE', 'true');
    const { default: MaintenanceModeBanner } = await import('../MaintenanceModeBanner');

    render(<MaintenanceModeBanner />);

    expect(screen.getByRole('alert')).toHaveTextContent('Protocol maintenance in progress');
    expect(screen.getByText(/do not submit or sign new transactions/i)).toBeInTheDocument();
  });

  it('does not affect page content when maintenance mode is disabled and protocol is active', async () => {
    vi.stubEnv('NEXT_PUBLIC_MAINTENANCE_MODE', 'false');
    const { default: MaintenanceModeBanner } = await import('../MaintenanceModeBanner');

    render(
      <>
        <MaintenanceModeBanner />
        <main>Invoice dashboard</main>
      </>
    );

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Invoice dashboard')).toBeInTheDocument();
  });

  it('persists a dismissal for the remainder of the browser session', async () => {
    vi.stubEnv('NEXT_PUBLIC_MAINTENANCE_MODE', 'true');
    const { default: MaintenanceModeBanner } = await import('../MaintenanceModeBanner');
    const { unmount } = render(<MaintenanceModeBanner />);

    fireEvent.click(screen.getByRole('button', { name: /dismiss maintenance notice/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    unmount();
    render(<MaintenanceModeBanner />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders the paused maintenance banner when on-chain status is paused', async () => {
    vi.stubEnv('NEXT_PUBLIC_MAINTENANCE_MODE', 'false');
    vi.mocked(useQuery).mockReturnValue({
      data: { state: 'paused', paused: true, reason: 'Contract migration' },
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    const { default: MaintenanceModeBanner } = await import('../MaintenanceModeBanner');
    render(<MaintenanceModeBanner />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('data-protocol-state', 'paused');
    expect(alert).toHaveTextContent('Protocol maintenance in progress');
    expect(alert).toHaveTextContent('Reason: Contract migration');
  });

  it('renders a distinct neutral banner when protocol status is unknown', async () => {
    vi.stubEnv('NEXT_PUBLIC_MAINTENANCE_MODE', 'false');
    vi.mocked(useQuery).mockReturnValue({
      data: { state: 'unknown', paused: false, error: 'RPC unavailable' },
      isLoading: false,
      isError: false,
      error: null,
      dataUpdatedAt: Date.now(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useQuery>);

    const { default: MaintenanceModeBanner } = await import('../MaintenanceModeBanner');
    render(<MaintenanceModeBanner />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const banner = screen.getByRole('status');
    expect(banner).toHaveAttribute('data-protocol-state', 'unknown');
    expect(banner).toHaveTextContent(
      "Can't confirm protocol status — actions temporarily disabled"
    );
    expect(banner).not.toHaveTextContent('Protocol maintenance in progress');
  });
});
