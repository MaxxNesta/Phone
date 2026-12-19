import { cookies } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import { currentUser, authRequired, previewAllowed, PREVIEW_ROLE_COOKIE } from "@/lib/auth";
import { previewRole } from "@/lib/preview-actions";
import { signOut } from "@/lib/auth-actions";
import { branchName } from "@/lib/hr-shell";
import { LanguageSwitcher, LanguageSegments } from "@/components/language-switcher";
import { SignOutButton } from "@/components/sign-out-button";
import { WelcomeIsland } from "@/components/welcome-island";
import { myBranch } from "@/lib/branch-scope";

/**
 * The right end of a top bar: the role preview (test sites), the language,
 * and you. Shared by the ERP's top bar and the HR area's; every lookup in it
 * is cached for the request, so drawing it twice costs nothing.
 */
export async function ShellUser({ compact }: { compact?: boolean }) {
  const user = await currentUser();
  if (!user) return null;
  const [sh, roleT, locale, mine] = await Promise.all([getTranslations("shell"), getTranslations("roles"), getLocale(), myBranch()]);
  // Which branch is on screen, always in view (owner, 2026-12-19); none set yet, no label.
  const branchLabel = !mine ? null : mine.all ? sh("allBranches") : (locale === "my" && mine.nameMy) || mine.name;
  const previewing = previewAllowed() && Boolean((await cookies()).get(PREVIEW_ROLE_COOKIE)?.value);
  const branch = previewing && user.branchId ? await branchName(user.branchId) : undefined;
  return (
    <>
      {previewing && (
        <form action={previewRole} className="preview-bar">
          <span>Viewing as <strong>{roleT(user.role)}</strong>{" · "}{user.branchId ? (branch ?? "one branch") : "all branches"}</span>
          <button type="submit" className="btn tiny">Stop</button>
        </form>
      )}
      {branchLabel && (
        <WelcomeIsland name={user.name} initials={user.initials} branch={branchLabel}
          summary={`${roleT(user.role)} · ${mine?.limited ? sh("welcomeOnly", { branch: branchLabel }) : branchLabel}`}
          greet={[sh("welcomeMorning"), sh("welcomeAfternoon"), sh("welcomeEvening")]} showAgain={sh("welcomeShowAgain")} />
      )}
      <LanguageSwitcher compact={compact} />
      <details className="usermenu">
        <summary aria-label={`${user.name}, ${roleT(user.role)}`}>{user.initials}</summary>
        <div className="usermenu-pop">
          <strong>{user.name}</strong>
          <span>{roleT(user.role)}{branchLabel ? ` · ${branchLabel}` : ""}</span>
          {/* Shown only in the phone sheet; the top bar's picker covers desktop. */}
          <LanguageSegments />
          {authRequired()
            ? <form action={signOut}><SignOutButton userId={user.id} /></form>
            : <span>{sh("signInOff")}</span>}
        </div>
      </details>
    </>
  );
}
