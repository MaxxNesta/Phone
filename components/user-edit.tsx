"use client";

import { useRef, useState, useTransition } from "react";
import { Eye, EyeOff, Lock, X } from "lucide-react";
import { saveUser, setUserPassword } from "@/lib/auth-actions";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { notify } from "@/components/toast";

export type Person = {
  id: string; name: string; initials: string; email: string; role: string; is_active: boolean; has_password: boolean;
  branch_id: string | null; sees_all_branches: boolean;
};

/** One window for everything the shop may change about a person. The role and the seat are the provider's. */
export function UserEdit({ user, branches, self, lastSeen }: { user: Person; branches: { id: string; name: string }[]; self: boolean; lastSeen: string }) {
  const box = useRef<HTMLDialogElement>(null);
  const start = { name: user.name, email: user.email, branch: user.branch_id ?? "", sees: user.sees_all_branches, active: user.is_active, changing: false, pw: "", current: "" };
  const [v, setV] = useState(start);
  const [error, setError] = useState("");
  const [show, setShow] = useState(false);
  const [busy, run] = useTransition();
  const set = (o: Partial<typeof start>) => setV((x) => ({ ...x, ...o }));
  const open = () => { setV(start); setError(""); setShow(false); box.current?.showModal(); };
  const close = () => box.current?.close();

  const across = ["ADMIN", "MANAGER"].includes(user.role);
  const places = branches.length > 1;
  const typing = v.changing || !user.has_password;
  const changed = [
    v.name !== start.name && "name", v.email !== start.email && "sign-in name", v.branch !== start.branch && "branch",
    v.sees !== start.sees && "what they can look at", v.active !== start.active && "signing in",
  ].filter(Boolean) as string[];
  const pw = typing && v.pw ? v.pw : "";
  const all = pw ? [...changed, "password"] : changed;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      setError("");
      const fd = new FormData();
      const put = (o: Record<string, string>) => { for (const [k, x] of Object.entries(o)) fd.set(k, x); };
      if (changed.length || !user.has_password) {
        put({ id: user.id, name: v.name, email: v.email, branch_id: places ? v.branch : v.branch || (branches[0]?.id ?? "") });
        if (v.sees) fd.set("sees_all_branches", "on");
        if (v.active) fd.set("is_active", "on");
        if (!user.has_password) fd.set("password", pw);
        const r = await saveUser(null, fd);
        if (r && "error" in r) return setError(r.error);
      }
      if (pw && user.has_password) {
        const p = new FormData();
        p.set("id", user.id); p.set("password", pw); p.set("current", v.current);
        const r = await setUserPassword(null, p);
        if (r && "error" in r) return setError(changed.length ? `The rest is saved, but not the password. ${r.error}` : r.error);
      }
      close();
      notify("success", `Saved: ${all.join(", ")}`);
    });
  };

  return (
    <>
      <button type="button" className="btn" onClick={open}>Edit</button>
      <dialog ref={box} className="pe" aria-labelledby={`pe-${user.id}`}>
        <form onSubmit={save}>
          <header>
            <span className="ppl-avatar lg" aria-hidden="true">{user.initials}</span>
            <div><h2 id={`pe-${user.id}`}>{user.name}</h2><span className="pe-note">{lastSeen}</span></div>
            <button type="button" className="pe-x" aria-label="Close" onClick={close}><X size={18} aria-hidden="true" /></button>
          </header>
          <div className="pe-body">
            {error && <div className="alert" role="alert">{error}</div>}
            <section className="pe-row">
              <h3>Person</h3>
              <div className="pe-two">
                <div className="field"><label htmlFor={`pn-${user.id}`}>Name</label>
                  <input id={`pn-${user.id}`} type="text" required value={v.name} onChange={(e) => set({ name: e.target.value })} /></div>
                <div className="field"><label htmlFor={`pm-${user.id}`}>Sign-in name</label>
                  <input id={`pm-${user.id}`} type="text" required autoCapitalize="none" autoCorrect="off" spellCheck={false} value={v.email} onChange={(e) => set({ email: e.target.value })} />
                  <span className="pe-note">Like cashier1, or an email. Big or small letters are the same.</span></div>
              </div>
            </section>
            <section className="pe-row">
              <h3>Role</h3>
              <div><span><span className="pe-role"><Lock size={16} aria-hidden="true" />{ROLE_LABEL[user.role as Role] ?? user.role}</span>
                <span className="pe-note">Set by your provider. Ask them if this person needs another role.</span></span></div>
            </section>
            {places && (
              <section className="pe-row">
                <h3 id={`pb-${user.id}`}>Works at</h3>
                <div>
                  <div className="pe-picks" role="radiogroup" aria-labelledby={`pb-${user.id}`}>
                    {[...(across ? [{ id: "", name: "All branches" }] : []), ...branches].map((b) => (
                      <label key={b.id} className="pe-pick"><input type="radio" name="branch" required checked={v.branch === b.id} onChange={() => set({ branch: b.id })} />{b.name}</label>
                    ))}
                  </div>
                  {v.branch && (
                    <label className="pe-switch"><input type="checkbox" name="sees" checked={v.sees} onChange={(e) => set({ sees: e.target.checked })} />
                      <span>Can also look at the other branch{branches.length > 2 ? "es" : ""}<span className="pe-note">Documents and reports only. They still work at {branches.find((b) => b.id === v.branch)?.name}.</span></span></label>
                  )}
                </div>
              </section>
            )}
            <section className="pe-row">
              <h3>Signing in</h3>
              <div>
                <div className="pe-sign">
                  <label className="pe-switch"><input type="checkbox" name="active" disabled={self} checked={v.active} onChange={(e) => set({ active: e.target.checked })} />
                    <span>{v.active ? "Can sign in" : "Cannot sign in"}<span className="pe-note">{self ? "This is you." : v.active ? "Turn this off when someone leaves." : "They are signed out everywhere. What they sold and posted stays."}</span></span></label>
                  {!typing && <button type="button" className="btn ghost" onClick={() => set({ changing: true })}>Change password</button>}
                </div>
                {typing && (
                  <div className="pe-pw">
                    {self && user.has_password && (
                      <div className="field"><label htmlFor={`pc-${user.id}`}>Your current password</label>
                        <input id={`pc-${user.id}`} type="password" required={!!pw} autoComplete="current-password" value={v.current} onChange={(e) => set({ current: e.target.value })} /></div>
                    )}
                    <div className="field"><label htmlFor={`pp-${user.id}`}>{user.has_password ? "New password" : "First password"}</label>
                      <div className="login-password">
                        <input id={`pp-${user.id}`} type={show ? "text" : "password"} minLength={8} maxLength={256} autoComplete="new-password" autoCapitalize="none" spellCheck={false}
                          value={v.pw} onChange={(e) => set({ pw: e.target.value })} />
                        <button type="button" className="login-reveal" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}>
                          {show ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
                        </button>
                      </div>
                      <span className="pe-note" aria-live="polite">
                        {pw && pw.length < 8 ? `At least 8 characters. ${8 - pw.length} more to go.`
                          : !user.has_password ? "At least 8 characters. Without one they cannot sign in."
                          : `At least 8 characters. ${self ? "You stay signed in here and are signed out on every other device." : "They are signed out everywhere, then sign in with this one."}`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
          <footer>
            <span className="pe-note" role="status">{all.length ? `Not saved yet: ${all.join(", ")}` : "Nothing changed"}</span>
            <button type="button" className="btn ghost" onClick={close}>Cancel</button>
            <button type="submit" className="btn" disabled={busy || !all.length}>{busy ? "Saving…" : "Save changes"}</button>
          </footer>
        </form>
      </dialog>
    </>
  );
}
