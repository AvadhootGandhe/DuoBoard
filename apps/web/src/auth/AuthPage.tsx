import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getUsername, useAuth } from "./AuthContext";
import { validateSignup } from "./authValidation";
import { isSupabaseConfigured, supabase } from "./supabase";
import { Logo } from "../components/Logo";

type AuthMode = "login" | "signup";

export default function AuthPage() {
  const navigate = useNavigate();
  const { user, loading, authError } = useAuth();
  const [mode, setMode] = useState<AuthMode>("signup");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const selectMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError("");
    setNotice("");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setNotice("");

    if (!supabase) {
      setError("Authentication is not configured. Add the Supabase URL and anon key to your environment.");
      return;
    }

    const normalizedEmail = email.trim();
    const normalizedUsername = username.trim();
    if (mode === "signup") {
      const validationError = validateSignup(normalizedUsername, password, confirmPassword);
      if (validationError) {
        setError(validationError);
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === "signup") {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            data: { username: normalizedUsername },
            emailRedirectTo: window.location.origin,
          },
        });
        if (signUpError) throw signUpError;
        if (data.session) {
          void navigate("/");
        } else {
          setNotice("If your account can be created, a confirmation link will be sent to your email.");
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        });
        if (signInError) {
          setError("Email or password is incorrect.");
        } else {
          void navigate("/");
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    if (!supabase) return;
    setError("");
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) setError(signOutError.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (loading) {
    return <main className="auth-page"><p role="status">Loading account…</p></main>;
  }

  return (
    <main className="auth-page">
      <header className="auth-header">
        <Link className="brand" to="/" aria-label="DuoBoard home"><Logo /><span>DuoBoard</span></Link>
        <Link className="auth-back-link" to="/">Back to boards</Link>
      </header>
      <section className="auth-card" aria-labelledby="auth-heading">
        {user ? (
          <>
            <div className="auth-eyebrow">YOUR DUOBOARD PROFILE</div>
            <h1 id="auth-heading">Welcome, {getUsername(user)}</h1>
            <p className="auth-description">Signed in as {user.email}.</p>
            <button className="auth-submit" type="button" onClick={() => void signOut()}>Sign out</button>
            <Link className="auth-secondary-link" to="/">Continue to DuoBoard</Link>
          </>
        ) : (
          <>
            <div className="auth-eyebrow">{mode === "signup" ? "A SPACE OF YOUR OWN" : "WELCOME BACK"}</div>
            <h1 id="auth-heading">{mode === "signup" ? "Create your profile" : "Sign in"}</h1>
            <p className="auth-description">
              {mode === "signup"
                ? "Make an account with just a username, email, and password."
                : "Sign in to your DuoBoard account."}
            </p>
            <div className="auth-tabs" aria-label="Account action">
              <button type="button" aria-pressed={mode === "signup"} onClick={() => selectMode("signup")}>Create account</button>
              <button type="button" aria-pressed={mode === "login"} onClick={() => selectMode("login")}>Sign in</button>
            </div>
            <form className="auth-form" onSubmit={(event) => void submit(event)}>
              {mode === "signup" && (
                <label>
                  Username
                  <input
                    autoComplete="username"
                    maxLength={24}
                    minLength={3}
                    name="username"
                    onChange={(event) => setUsername(event.target.value)}
                    pattern="[A-Za-z0-9_-]{3,24}"
                    required
                    value={username}
                  />
                </label>
              )}
              <label>
                Email
                <input
                  autoComplete="email"
                  name="email"
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  type="email"
                  value={email}
                />
              </label>
              <label>
                Password
                <input
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  minLength={mode === "signup" ? 8 : undefined}
                  name="password"
                  onChange={(event) => setPassword(event.target.value)}
                  required
                  type="password"
                  value={password}
                />
              </label>
              {mode === "signup" && (
                <label>
                  Confirm password
                  <input
                    autoComplete="new-password"
                    name="confirm-password"
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    required
                    type="password"
                    value={confirmPassword}
                  />
                </label>
              )}
              {!isSupabaseConfigured && (
                <p className="auth-setup-note" role="status">
                  Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> to enable accounts.
                </p>
              )}
              {authError && <p className="auth-error" role="alert">{authError}</p>}
              {error && <p className="auth-error" role="alert">{error}</p>}
              {notice && <p className="auth-notice" role="status">{notice}</p>}
              <button className="auth-submit" disabled={busy || !isSupabaseConfigured} type="submit">
                {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
              </button>
            </form>
            <p className="auth-privacy-note">Only your username and email are used for your profile.</p>
          </>
        )}
      </section>
    </main>
  );
}
