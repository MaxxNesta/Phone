import Image from "next/image";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { currentUser, authRequired } from "@/lib/auth";
import { LoginForm } from "@/components/login-form";
import { MtkLogo } from "@/components/mtk-logo";
import moat from "../../public/login/mandalay-moat-dusk.jpg";

/**
 * Sign-in (2026-12-09, owner's pick "Dusk in a lacquer frame"): the real
 * Mandalay palace moat at dusk, the red corner tower doubled in the water, in
 * a thin gold frame with the Myanmar greeting; beside it (above it on a phone)
 * an ivory form with the MTK monogram and a black lacquer button. The photo is
 * Michael Gunther's, CC BY-SA 4.0, credited on the picture as the licence asks;
 * next/image serves it small (AVIF/WebP) with a blurred placeholder.
 */
export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (!authRequired() || await currentUser()) redirect("/");
  const [co] = await sql`select name from company order by created_at limit 1`;
  if (!co) redirect("/setup");
  const [any] = await sql`select 1 as yes from app_user where password_hash is not null limit 1`;
  const { next } = await searchParams;
  const firstRun = !any;

  return (
    <div className="login-split lacquer">
      <div className="login-art">
        <Image src={moat} alt="The Mandalay palace moat at dusk, a red corner tower reflected in the water"
          fill priority placeholder="blur" sizes="(max-width: 760px) 100vw, 52vw" style={{ objectFit: "cover", objectPosition: "35% 50%" }} />
        <div className="login-frame" aria-hidden="true" />
        <p className="login-art-cap"><span lang="my" className="mm">မင်္ဂလာပါ</span></p>
        <a className="login-credit" href="https://commons.wikimedia.org/wiki/File:Mandalay_Palace_0108.jpg" target="_blank" rel="noreferrer">
          Photo: Michael Gunther, CC BY-SA 4.0</a>
      </div>
      <div className="login-side">
        <div className="login-wrap">
          {/* One codebase serves every shop: MTK's own monogram for MTK, the initial tile for anyone else. */}
          {/^MTK/i.test(String(co.name).trim())
            ? <div className="login-logo"><MtkLogo size={56} title={String(co.name)} /></div>
            : <div className="login-mark" aria-hidden="true">{String(co.name).trim().charAt(0).toUpperCase()}</div>}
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
