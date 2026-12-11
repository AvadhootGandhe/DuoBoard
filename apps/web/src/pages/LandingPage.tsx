import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getUsername, useAuth } from "../auth/AuthContext";
import { supabase } from "../auth/supabase";
import { apiEndpoint } from "../api/endpoints";
import { Logo } from "../components/Logo";
import { LandingIllustration } from "./LandingIllustration";
import { persistRoomToken } from "../board/useLocalBoard";

export default function LandingPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [roomId, setRoomId] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  const createBoard = async () => {
    if (creating) return;
    setCreating(true);
    setError("");
    try {
      const response = await fetch(apiEndpoint("/api/rooms"), { method: "POST" });
      const body: unknown = await response.json();
      if (!response.ok) {
        const code = body && typeof body === "object" && "code" in body ? String(body.code) : `HTTP ${response.status}`;
        throw new Error(`Could not create a board (${code}).`);
      }
      if (!body || typeof body !== "object" || !("roomId" in body) || !("token" in body) ||
          typeof body.roomId !== "string" || typeof body.token !== "string" ||
          !/^[A-Za-z0-9_-]{22}$/.test(body.roomId) || body.token.length < 32) {
        throw new Error("The server returned an invalid room invitation.");
      }
      persistRoomToken(body.roomId, body.token);
      void navigate(`/b/${body.roomId}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setCreating(false);
    }
  };

  const joinBoard = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = roomId.trim();
    if (!/^[A-Za-z0-9_-]{22}$/.test(normalized)) {
      setError("Enter a valid 22-character board code.");
      return;
    }
    void navigate(`/b/${normalized}`);
  };

  const signOut = async () => {
    if (!supabase) return;
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) setError(signOutError.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <main className="landing">
      <header className="landing-header">
        <a className="brand" href="/" aria-label="DuoBoard home"><Logo /><span>DuoBoard</span></a>
        <div className="landing-account">
          <span className="local-badge"><span /> Free, no account needed</span>
          {user ? (
            <div className="account-actions">
              <Link className="account-name" to="/auth">{getUsername(user)}</Link>
              <button className="account-button" onClick={() => void signOut()} type="button">Sign out</button>
            </div>
          ) : (
            <Link className="account-button" to="/auth">Sign in / Sign up</Link>
          )}
        </div>
      </header>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> A little space to think together</div>
          <h1>Good ideas are<br /><span>better together.</span></h1>
          <p className="hero-description">A shared whiteboard for sketches, plans, and the ideas that are easier to explain with a line or two.</p>
          <button className="primary-button create-button" onClick={() => void createBoard()} disabled={creating}>
            <span className="plus-icon" aria-hidden="true">+</span> {creating ? "Creating board…" : "Create a new board"} <span className="button-arrow" aria-hidden="true">↗</span>
          </button>
          <div className="join-divider"><span /> or join a board <span /></div>
          <form className="join-form" onSubmit={joinBoard}>
            <label className="visually-hidden" htmlFor="room-code">Board code</label>
            <input id="room-code" value={roomId} onChange={(event) => { setRoomId(event.target.value); setError(""); }} placeholder="Paste a board code" autoComplete="off" />
            <button type="submit" className="join-button">Join <span aria-hidden="true">→</span></button>
          </form>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="privacy-note"><span aria-hidden="true">⌁</span> Your board opens right here in your browser.</div>
        </div>
        <LandingIllustration />
      </section>
      <footer className="landing-footer">
        <span>MADE FOR THE MOMENTS WHEN WORDS AREN'T ENOUGH</span>
        <span><i /> A calm place to make a mess</span>
      </footer>
    </main>
  );
}
