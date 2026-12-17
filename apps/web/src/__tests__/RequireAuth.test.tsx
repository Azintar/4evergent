import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { test, expect, describe, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { ApiError } from '../api';

const { mockGetStoredToken, mockClearAuth, mockApiMe, mockApiListAgents } = vi.hoisted(() => ({
  mockGetStoredToken: vi.fn(),
  mockClearAuth: vi.fn(),
  mockApiMe: vi.fn(),
  mockApiListAgents: vi.fn(),
}));

vi.mock('../auth', () => ({
  getStoredToken: mockGetStoredToken,
  clearAuth: mockClearAuth,
}));

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      me: mockApiMe,
      listAgents: mockApiListAgents,
    },
  };
});

vi.mock('../pages/Login', () => ({
  default: ({ onSuccess }: { onSuccess: () => void }) => (
    <div data-testid="login-page">
      <span>Login Screen</span>
      <button onClick={onSuccess}>Simulate Login</button>
    </div>
  ),
}));

import { RequireAuth, validateSession } from '../RequireAuth';

function renderAuth() {
  return render(
    <RequireAuth>
      <div data-testid="dashboard">Dashboard Content</div>
    </RequireAuth>
  );
}

describe('validateSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('returns authenticated when api.me() succeeds (cookie session)', async () => {
    mockApiMe.mockResolvedValue({ id: 'user-1' });

    const result = await validateSession();

    expect(result).toEqual({ status: 'authenticated' });
    expect(mockApiMe).toHaveBeenCalledTimes(1);
    expect(mockGetStoredToken).not.toHaveBeenCalled();
    expect(mockClearAuth).not.toHaveBeenCalled();
  });

  test('falls back to stored bearer token when api.me() returns 401', async () => {
    mockApiMe.mockRejectedValue(new ApiError(401, 'Unauthorized'));
    mockGetStoredToken.mockReturnValue('legacy-token');
    mockApiListAgents.mockResolvedValue({ agents: [] });

    const result = await validateSession();

    expect(result).toEqual({ status: 'authenticated' });
    expect(mockApiListAgents).toHaveBeenCalledTimes(1);
    expect(mockClearAuth).not.toHaveBeenCalled();
  });

  test('clears auth and returns unauthenticated when stored token validation fails', async () => {
    mockApiMe.mockRejectedValue(new ApiError(401, 'Unauthorized'));
    mockGetStoredToken.mockReturnValue('bad-token');
    mockApiListAgents.mockRejectedValue(new Error('Invalid token'));

    const result = await validateSession();

    expect(result).toEqual({ status: 'unauthenticated' });
    expect(mockClearAuth).toHaveBeenCalledTimes(1);
  });

  test('returns unauthenticated without clearing auth when 401 and no stored token exists', async () => {
    mockApiMe.mockRejectedValue(new ApiError(401, 'Unauthorized'));
    mockGetStoredToken.mockReturnValue(null);

    const result = await validateSession();

    expect(result).toEqual({ status: 'unauthenticated' });
    expect(mockClearAuth).not.toHaveBeenCalled();
  });

  // #340: transport/server failures are 'unreachable', not unauthenticated,
  // and must never clear credentials.
  test('returns unreachable with the reason on server or network error', async () => {
    mockApiMe.mockRejectedValue(new ApiError(500, 'Server Error'));

    const result500 = await validateSession();
    expect(result500).toEqual({ status: 'unreachable', reason: 'Server Error' });
    expect(mockClearAuth).not.toHaveBeenCalled();

    mockApiMe.mockRejectedValue(new TypeError('Failed to fetch'));
    const resultNetwork = await validateSession();
    expect(resultNetwork).toEqual({ status: 'unreachable', reason: 'Failed to fetch' });
    expect(mockClearAuth).not.toHaveBeenCalled();
  });
});

describe('RequireAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('shows verifying state while session check is in flight', () => {
    mockApiMe.mockReturnValue(new Promise(() => {})); // pending forever

    renderAuth();

    expect(screen.getByText('4evergent')).toBeInTheDocument();
    expect(screen.getByText('Verifying session...')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
  });

  test('renders children when session is valid', async () => {
    mockApiMe.mockResolvedValue({ id: 'user-1' });

    renderAuth();

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });
    expect(screen.queryByText('Verifying session...')).not.toBeInTheDocument();
  });

  test('renders Login component when unauthenticated', async () => {
    mockApiMe.mockRejectedValue(new ApiError(401, 'Unauthorized'));
    mockGetStoredToken.mockReturnValue(null);

    renderAuth();

    await waitFor(() => {
      expect(screen.getByTestId('login-page')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
  });

  test('renders children after successful login callback', async () => {
    mockApiMe.mockRejectedValue(new ApiError(401, 'Unauthorized'));
    mockGetStoredToken.mockReturnValue(null);

    renderAuth();

    await waitFor(() => {
      expect(screen.getByTestId('login-page')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Simulate Login' }));

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
  });

  // #340: a transport/server failure must show an unavailable state with a
  // Retry button, never the login form.
  test('shows API unavailable with retry on network error, not the login form', async () => {
    mockApiMe.mockRejectedValue(new TypeError('Failed to fetch'));

    renderAuth();

    await waitFor(() => {
      expect(screen.getByText('API unavailable')).toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
    expect(mockClearAuth).not.toHaveBeenCalled();
  });

  test('shows API unavailable on 500, not the login form', async () => {
    mockApiMe.mockRejectedValue(new ApiError(500, 'Server Error'));

    renderAuth();

    await waitFor(() => {
      expect(screen.getByText('API unavailable')).toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Server Error');
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(mockClearAuth).not.toHaveBeenCalled();
  });

  test('retry from the unavailable state enters the app when the API recovers', async () => {
    mockApiMe
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ id: 'user-1' });

    renderAuth();

    const retryButton = await screen.findByRole('button', { name: 'Retry' });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });
    expect(mockApiMe).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('API unavailable')).not.toBeInTheDocument();
  });
});
