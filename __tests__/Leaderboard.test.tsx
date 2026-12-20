import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import LeaderboardPage from '../app/leaderboard/page';

vi.mock('@/context/WalletContext', () => ({
  useWallet: () => ({
    address: 'GABCDEF1234567890ABCDEF1234567890ABCDEF12',
    isConnected: true,
    connect: vi.fn(),
    disconnect: vi.fn(),
    networkMismatch: false,
    error: null,
    signTx: vi.fn(),
  }),
}));

vi.mock('@/utils/federation', () => ({
  resolveFederatedAddress: vi.fn(async (address: string) => address),
}));

const PAYER_ROWS = [
  {
    address: 'GABCDEF1234567890ABCDEF1234567890ABCDEF12',
    score: 820,
    invoices_paid: 34,
    invoices_defaulted: 1,
    total_volume: '120000000',
  },
  {
    address: 'GHIJKL9876543210GHIJKL9876543210GHIJKL98',
    score: 712,
    invoices_paid: 27,
    invoices_defaulted: 0,
    total_volume: '90000000',
  },
];

const FREELANCER_ROWS = [
  {
    address: 'GFREE1234567890FREE1234567890FREE1234567',
    score: 640,
    invoices_submitted: 18,
    invoices_funded: 15,
    total_earned: '45000000',
  },
];

const LP_ROWS = [
  {
    address: 'GLP1234567890LP1234567890LP1234567890LP1',
    score: 590,
    liquidity_provided: '250000000',
    fees_earned: '3000000',
    total_funded: 9,
  },
];

const capturedRequests: Array<{
  type: string | null;
  period: string | null;
  limit: string | null;
}> = [];

const mswServer = setupServer(
  http.get('/api/leaderboard', ({ request }) => {
    const url = new URL(request.url);
    const type = url.searchParams.get('type');
    const period = url.searchParams.get('period');
    const limit = url.searchParams.get('limit');
    capturedRequests.push({ type, period, limit });

    if (type === 'freelancer') return HttpResponse.json(FREELANCER_ROWS);
    if (type === 'lp') return HttpResponse.json(LP_ROWS);
    return HttpResponse.json(PAYER_ROWS);
  })
);

describe('Leaderboard page', () => {
  beforeAll(() => {
    mswServer.listen({ onUnhandledRequest: 'error' });
  });

  afterEach(() => {
    mswServer.resetHandlers();
    capturedRequests.length = 0;
  });

  afterAll(() => {
    mswServer.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      value: {
        href: 'https://example.com/leaderboard',
      },
      writable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      writable: true,
    });
  });

  it('renders payers leaderboard rows from /api/leaderboard and highlights connected wallet row', async () => {
    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByText('820')).toBeInTheDocument();
    });

    expect(screen.getByRole('heading', { name: 'Top Payers' })).toBeInTheDocument();
    expect(screen.getByText('34')).toBeInTheDocument();
    expect(screen.getByText('120 USDC')).toBeInTheDocument();

    const highlightedRow = screen.getByTestId('leaderboard-user-row');
    expect(highlightedRow).toBeInTheDocument();
    expect(highlightedRow).toHaveTextContent('Your wallet');
    expect(within(highlightedRow).getByText('820')).toBeInTheDocument();
    expect(within(highlightedRow).getByText('120 USDC')).toBeInTheDocument();

    expect(capturedRequests).toContainEqual({
      type: 'payer',
      period: 'all',
      limit: '50',
    });
  });

  it('renders freelancer and LP tabs from /api/leaderboard', async () => {
    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByText('820')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Freelancers' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Top Freelancers' })).toBeInTheDocument();
      expect(screen.getByText('640')).toBeInTheDocument();
    });
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('45 USDC')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'LPs' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Top Liquidity Providers' })).toBeInTheDocument();
      expect(screen.getByText('590')).toBeInTheDocument();
    });
    expect(screen.getByText('250 USDC')).toBeInTheDocument();
    expect(screen.getByText('3 USDC')).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument();

    expect(capturedRequests).toContainEqual({
      type: 'freelancer',
      period: 'all',
      limit: '50',
    });
    expect(capturedRequests).toContainEqual({
      type: 'lp',
      period: 'all',
      limit: '50',
    });
  });

  it('passes the selected period filter through to /api/leaderboard', async () => {
    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByText('820')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '30D' }));

    await waitFor(() => {
      expect(capturedRequests).toContainEqual({
        type: 'payer',
        period: '30d',
        limit: '50',
      });
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Freelancers' }));

    await waitFor(() => {
      expect(capturedRequests).toContainEqual({
        type: 'freelancer',
        period: '30d',
        limit: '50',
      });
    });
  });

  it('distinguishes 503 indexer unavailable state from an empty leaderboard', async () => {
    mswServer.use(
      http.get('/api/leaderboard', () =>
        HttpResponse.json(
          { error: 'Indexer temporarily unavailable', code: 'upstream' },
          { status: 503 }
        )
      )
    );

    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('indexer-notice-unavailable')).toBeInTheDocument();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/temporarily unavailable/i);
    expect(screen.queryByText(/no payers found/i)).not.toBeInTheDocument();

    // Recover after retry
    mswServer.use(http.get('/api/leaderboard', () => HttpResponse.json(PAYER_ROWS)));
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));

    await waitFor(() => {
      expect(screen.getByText('820')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('indexer-notice-unavailable')).not.toBeInTheDocument();
  });

  it('renders an empty state (not unavailable notice) when /api/leaderboard returns []', async () => {
    mswServer.use(http.get('/api/leaderboard', () => HttpResponse.json([])));

    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No payers found.')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('indexer-notice-unavailable')).not.toBeInTheDocument();
  });

  it('renders its content inside a <main> landmark', async () => {
    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Top Payers' })).toBeInTheDocument();
    });

    expect(screen.getByRole('main')).toBeInTheDocument();
  });

  it('copies the leaderboard URL when the share button is clicked', async () => {
    render(<LeaderboardPage />);

    await waitFor(() => {
      expect(screen.getByText('820')).toBeInTheDocument();
    });

    const shareButton = screen.getByRole('button', { name: /share leaderboard/i });
    fireEvent.click(shareButton);

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://example.com/leaderboard');
    });

    await waitFor(() => {
      expect(screen.getByText(/link copied/i)).toBeInTheDocument();
    });
  });
});
