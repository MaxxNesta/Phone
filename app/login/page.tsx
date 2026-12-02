import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { currentUser, authRequired } from "@/lib/auth";
import { LoginForm } from "@/components/login-form";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (!authRequired() || await currentUser()) redirect("/");
  const [co] = await sql`select name from company order by created_at limit 1`;
  if (!co) redirect("/setup");
  const [any] = await sql`select 1 as yes from app_user where password_hash is not null limit 1`;
  const { next } = await searchParams;
  const firstRun = !any;

  // The screen says what it is for, and where: a title, the company it opens,
  // and — the one question a locked-out person has — how to get back in.
  // Beside it (above it on a phone), the Mandalay palace moat at night: one
  // static drawing, public/login-moat.svg, cached after the first visit.
  return (
    <div className="login-split">
      <div className="login-art">
        <img src="/login-moat.svg" alt="" />
        <p className="login-art-cap">
          <span lang="my" className="mm">မင်္ဂလာပါ</span>
          <span>The palace moat, Mandalay Hill behind</span>
        </p>
      </div>
      <div className="login-side">
        <div className="login-wrap">
          <div className="login-mark" aria-hidden="true">{String(co.name).trim().charAt(0).toUpperCase()}</div>
          <h1 className="login-title">{firstRun ? "Create the administrator" : "Sign in"}</h1>
          <p className="login-sub">{firstRun ? `The first account for ${co.name}` : `to ${co.name}`}</p>
          <div className="login-card">
            <LoginForm firstRun={firstRun} next={next ?? "/"} />
          </div>
          {!firstRun && (
            <p className="login-help">
              Forgot your password? An administrator can reset it in Settings&nbsp;→&nbsp;Users.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
