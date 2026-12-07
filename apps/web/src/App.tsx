import { useCallback, useEffect, useState } from 'react';
import type { PublicUser } from '@agent-hq/shared';
import { logout, me } from './api';
import { Dashboard } from './components/Dashboard';
import { LoginPage } from './components/LoginPage';
import { HqLiveContext, useHqLiveInstance } from './live/useHq';

/** Signed-in shell: owns the live WS connection for as long as the owner is signed in. */
function SignedIn({ user, onSignedOut }: { user: PublicUser; onSignedOut: () => void }) {
  const live = useHqLiveInstance(onSignedOut);
  const doLogout = useCallback(async () => {
    try {
      await logout();
    } finally {
      onSignedOut();
    }
  }, [onSignedOut]);
  return (
    <HqLiveContext.Provider value={live}>
      <Dashboard user={user} onLogout={() => void doLogout()} />
    </HqLiveContext.Provider>
  );
}

export function App() {
  const [user, setUser] = useState<PublicUser | null | undefined>(undefined);
  const [error, setError] = useState(false);

  useEffect(() => {
    me()
      .then((u) => setUser(u))
      .catch(() => {
        setError(true);
        setUser(null);
      });
  }, []);

  const signedOut = useCallback(() => setUser(null), []);

  if (user === undefined) return <div className="splash">Agent HQ…</div>;
  if (user === null || user.role !== 'owner') {
    return (
      <>
        {error && <p className="banner error">Can’t reach the hub. You can still try to sign in.</p>}
        <LoginPage
          onLoggedIn={(u) => {
            setError(false);
            setUser(u);
          }}
        />
      </>
    );
  }
  return <SignedIn user={user} onSignedOut={signedOut} />;
}
