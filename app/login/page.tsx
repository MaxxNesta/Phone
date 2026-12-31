import localFont from "next/font/local";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { currentUser, authRequired } from "@/lib/auth";
import { LoginForm } from "@/components/login-form";
import { LoginMoat } from "@/components/login-moat";

const outfit = localFont({ src: "../fonts/outfit-latin-wght-normal.woff2", weight: "100 900", variable: "--font-outfit", display: "swap" });

/**
 * Sign-in (2026-12-31, owner's pick 1F): a frosted glass form standing at the
 * water's edge of the Mandalay moat at sunset (components/login-moat.tsx).
 */
export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (!authRequired() || await currentUser()) redirect("/");
  const [co] = await sql`select name from company order by created_at limit 1`;
  if (!co) redirect("/setup");
  const [any] = await sql`select 1 as yes from app_user where password_hash is not null limit 1`;
  const { next } = await searchParams;
  const firstRun = !any;

  return (
    <div className={`moat ${outfit.variable}${firstRun ? " first" : ""}`}>
      <LoginMoat name={!firstRun} />
      <div className="moat-card">
        <div className="moat-head">
          <div className="moat-mark" aria-hidden="true">{String(co.name).trim().charAt(0).toUpperCase()}</div>
          <div>
            <h1>{firstRun ? "Create the administrator" : "Sign in"}</h1>
            <p>{firstRun ? `The first account for ${co.name}` : `to ${co.name}`}</p>
          </div>
        </div>
        <LoginForm firstRun={firstRun} next={next ?? "/"} />
        {!firstRun && <p className="moat-help">Forgot your password? Ask your administrator.</p>}
      </div>
    </div>
  );
}
