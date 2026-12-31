"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { setUserPassword } from "@/lib/auth-actions";
import { useNotice } from "@/components/toast";

/** A new password for someone who can already sign in; nothing else about them changes. */
export function PasswordForm({ id, name, self }: { id: string; name: string; self: boolean }) {
  const [state, action, pending] = useActionState(setUserPassword, null);
  useNotice(state);
  const [reveal, setReveal] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state || !("ok" in state)) return;
    formRef.current?.reset();
    setReveal(false);
    formRef.current?.closest("details")?.removeAttribute("open");
  }, [state]);
  return (
    <form ref={formRef} className="form"
      onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => action(fd)); }}>
      {state && "error" in state && <div className="alert" role="alert">{state.error}</div>}
      <input type="hidden" name="id" value={id} />
      {self && (
        <div className="field">
          <label htmlFor={`cp-${id}`}>Your current password</label>
          <input id={`cp-${id}`} name="current" type="password" required autoComplete="current-password" />
        </div>
      )}
      <div className="field">
        <label htmlFor={`np-${id}`}>New password for {name}</label>
        <div className="login-password">
          <input id={`np-${id}`} name="password" type={reveal ? "text" : "password"} minLength={8} maxLength={256} required
            autoComplete="new-password" autoCapitalize="none" spellCheck={false} aria-describedby={`nh-${id}`} />
          <button type="button" className="login-reveal" onClick={() => setReveal(!reveal)}
            aria-label={reveal ? "Hide password" : "Show password"} aria-pressed={reveal}>
            {reveal ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
          </button>
        </div>
        <span className="hint" id={`nh-${id}`}>
          At least 8 characters. {self ? "You stay signed in here and are signed out on every other device." : "They are signed out everywhere, then sign in with this one."}
        </span>
      </div>
      <button className="btn" disabled={pending}>{pending ? "Saving…" : "Save password"}</button>
    </form>
  );
}
