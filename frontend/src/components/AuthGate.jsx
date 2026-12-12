import React, { useEffect, useState } from "react";
import logo from "../assets/claro-logo-sm.png";
import { authEnabled, endLocalSession, onSignedOut, signInWithGoogle, supabase } from "../auth";

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function SignIn({ error }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(error || "");

  async function start() {
    setBusy(true);
    setMessage("");
    const { error: err } = await signInWithGoogle();
    if (err) {
      setMessage(err.message || "Could not start Google sign-in.");
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <div className="signin-card">
        <span className="brand signin-brand"><img src={logo} alt="" />Claro</span>
        <h1>Answers from your own notes, with the page to prove it</h1>
        <p>Sign in to keep your documents, and everything Claro builds from them, private to your account and saved between visits.</p>
        <button className="btn btn-google" onClick={start} disabled={busy}>
          {busy ? <span className="spinner" /> : <GoogleMark />}
          Continue with Google
        </button>
        {message && <p className="signin-error" role="alert">{message}</p>}
        <small>Only your name, email address and profile picture are shared with Claro.</small>
      </div>
    </main>
  );
}

/** Shows the sign-in screen until there is a session, then renders the app for that user. */
export function AuthGate({ children }) {
  const [session, setSession] = useState(undefined);
  // A failed Google sign-in comes back with the reason in the URL.
  const [error, setError] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1) || window.location.search);
    return params.get("error_description") || "";
  });

  // The access token the server rejected; that session is treated as signed out.
  const [rejectedToken, setRejectedToken] = useState(null);

  useEffect(() => {
    if (!authEnabled) return undefined;
    if (/error_description=/.test(window.location.hash + window.location.search)) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    supabase.auth.getSession().then(({ data }) => setSession(data.session ?? null));
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next ?? null));
    // The server rejected the token: show sign-in at once, then forget the session.
    const stopListening = onSignedOut((token) => {
      setError("Your session ended. Sign in again.");
      setRejectedToken(token);
      endLocalSession();
    });
    return () => {
      data.subscription.unsubscribe();
      stopListening();
    };
  }, []);

  if (!authEnabled) return children(null);
  if (session === undefined) {
    return <div className="signin"><span className="spinner" aria-label="Loading" /></div>;
  }
  if (!session || session.access_token === rejectedToken) return <SignIn error={error} />;

  const meta = session.user.user_metadata || {};
  const user = {
    id: session.user.id,
    email: session.user.email,
    name: meta.full_name || meta.name || session.user.email,
    avatar: meta.avatar_url || meta.picture || null,
  };
  // Keyed by user, so switching accounts starts from a clean app state.
  return <React.Fragment key={user.id}>{children(user)}</React.Fragment>;
}
