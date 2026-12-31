"use client";

import { useActionState, useEffect, useState } from "react";
import { tillForget } from "@/lib/till-store";
import { Eye, EyeOff } from "lucide-react";
import { signIn, createFirstAdmin } from "@/lib/auth-actions";
import { useNotice } from "@/components/toast";

export function LoginForm({ firstRun, next }: { firstRun: boolean; next: string }) {
  const [state, action, pending] = useActionState(firstRun ? createFirstAdmin : signIn, null);
  useNotice(state);
  // Signed out or timed out: the till's offline copy of the shop goes with the session.
  useEffect(() => { void tillForget(); }, []);
  // Typing a password on a phone keyboard blind is where most failed sign-ins
  // come from; showing it is the person's choice and never the default.
  const [reveal, setReveal] = useState(false);
  const [caps, setCaps] = useState(false);
  const seeCaps = (e: React.KeyboardEvent) => setCaps(e.getModifierState("CapsLock"));

  return (
    <form action={action} className="form login-form">
      {firstRun && (
        <p className="page-sub">
          Nobody can sign in yet. This account runs the company; your provider
          creates everyone else’s.
        </p>
      )}
      {state && "error" in state && <div className="alert" role="alert">{state.error}</div>}
      <input type="hidden" name="next" value={next} />
      {firstRun && (
        <div className="field">
          <label htmlFor="setup_code">Setup code</label>
          <input id="setup_code" name="setup_code" required autoComplete="off" spellCheck={false} />
          <span className="hint">The SETUP_TOKEN set for this deployment. Without it, nobody can claim the first account.</span>
        </div>
      )}
      {firstRun && (
        <div className="field">
          <label htmlFor="name">Your name</label>
          <input id="name" name="name" required autoComplete="name" />
        </div>
      )}
      <div className="field">
        <label htmlFor="email">Sign-in name</label>
        <input id="email" name="email" type="text" required autoComplete="username" autoFocus
          placeholder="cashier1 or name@company.com" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <div className="login-password">
          <input id="password" name="password" type={reveal ? "text" : "password"} required
            minLength={firstRun ? 8 : undefined}
            autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onKeyDown={seeCaps} onKeyUp={seeCaps} onBlur={() => setCaps(false)}
            autoComplete={firstRun ? "new-password" : "current-password"} />
          <button type="button" className="login-reveal" onClick={() => setReveal(!reveal)}
            aria-label={reveal ? "Hide password" : "Show password"} aria-pressed={reveal}>
            {/* The icon shows the state: crossed out while hidden, open while shown. */}
            {reveal ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
          </button>
        </div>
        {firstRun && <span className="hint">At least 8 characters</span>}
        <span className="hint" role="status">{caps ? "Caps Lock is on." : ""}</span>
      </div>
      <button className="btn login-submit" disabled={pending}>
        {pending
          ? (firstRun ? "Creating account…" : "Signing in…")
          : (firstRun ? "Create administrator" : "Sign in")}
      </button>
    </form>
  );
}
