import { useState, useEffect, useCallback } from 'react';
import { getStoredToken, clearAuth } from './auth';
import { api, ApiError } from './api';
import { describeApiError } from './apiErrors';
import Login from './pages/Login';
import LogoMark from './components/LogoMark';

/**
 * Outcome of the session check. 'unreachable' (transport/server failure) is
 * distinct from 'unauthenticated' (genuine 401): the operator may still hold
 * a valid session, so the login form must not be shown for it.
 */
export type SessionCheck =
  | { status: 'authenticated' }
  | { status: 'unauthenticated' }
  | { status: 'unreachable'; reason: string };

/**
 * Validate the current session against the API.
 * Session cookie (HttpOnly) is the primary mechanism — no API key required.
 * A legacy stored bearer token (API-key/CLI flows) still works as fallback.
 */
export async function validateSession(): Promise<SessionCheck> {
  try {
    await api.me();
    return { status: 'authenticated' }; // real browser session
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      // No/invalid session — try the legacy bearer path if a token exists.
      if (getStoredToken()) {
        try {
          await api.listAgents();
          return { status: 'authenticated' };
        } catch {
          clearAuth();
          return { status: 'unauthenticated' };
        }
      }
      return { status: 'unauthenticated' };
    }
    // Network/server error: don't wipe state, but don't claim auth either.
    // Report it as unreachable so the UI can offer a retry instead of
    // collapsing it into the login screen.
    return { status: 'unreachable', reason: describeApiError(err, 'Could not reach the API') };
  }
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionCheck | null>(null);

  const check = useCallback(() => {
    validateSession().then(setSession);
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  const retry = () => {
    setSession(null);
    check();
  };

  if (session === null) {
    return (
      <div className="auth-screen">
        <div className="auth-box">
          <LogoMark className="auth-logo" size={32} />
          <h1>4evergent</h1>
          <p className="muted">Verifying session...</p>
        </div>
      </div>
    );
  }

  if (session.status === 'unreachable') {
    return (
      <div className="auth-screen">
        <div className="auth-box">
          <LogoMark className="auth-logo" size={32} />
          <h1>4evergent</h1>
          <p className="muted">API unavailable</p>
          <div className="error-banner" role="alert">{session.reason}</div>
          <p className="muted">Your session has not been cleared. Check that the API is running, then retry.</p>
          <button type="button" className="btn btn-primary" onClick={retry}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (session.status === 'unauthenticated') {
    return <Login onSuccess={() => setSession({ status: 'authenticated' })} />;
  }

  return <>{children}</>;
}

export default RequireAuth;
