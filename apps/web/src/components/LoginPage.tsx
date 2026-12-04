import { useRef, useState, type FormEvent } from 'react';
import type { PublicUser } from '@agent-hq/shared';
import { HttpError, login } from '../api';

interface Props {
  onLoggedIn: (user: PublicUser) => void;
}

/**
 * Two-step UI, ONE request: step 1 collects username + password locally, step 2 asks for the
 * 6-digit code and sends all three together (the hub never checks the password on its own).
 */
export function LoginPage({ onLoggedIn }: Props) {
  const [step, setStep] = useState<'password' | 'code'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  function next(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setError(null);
    setStep('code');
    setTimeout(() => codeRef.current?.focus(), 0);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(totp)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = await login({ username: username.trim(), password, totp });
      setPassword('');
      onLoggedIn(user);
    } catch (err) {
      setTotp('');
      if (err instanceof HttpError && err.status === 429) setError('Too many attempts. Wait a minute and try again.');
      else if (err instanceof HttpError && err.status === 401) setError('That didn’t work. Check your username, password and code.');
      else setError('Can’t reach Agent HQ right now. Try again in a moment.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <div className="login-card">
        <h1>
          Agent <span>HQ</span>
        </h1>
        {step === 'password' ? (
          <form onSubmit={next} aria-label="Sign in" noValidate>
            <label>
              Username
              <input
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
                required
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="primary">
              Next
            </button>
          </form>
        ) : (
          <form onSubmit={submit} aria-label="Authenticator code" noValidate>
            <p className="muted">
              Signing in as <strong>{username.trim()}</strong>
            </p>
            <label>
              6-digit code
              <input
                ref={codeRef}
                name="totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                className="code"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                required
              />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setStep('password');
                setTotp('');
                setError(null);
              }}
            >
              Back
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
