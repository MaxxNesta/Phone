import { can } from "@/lib/auth-core";
import { asUser } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { reply, refuse, CORS, pair, peek, phoneFrom, type Phone } from "@/lib/staff-api";
import { recordPunch, askCorrection, askOvertime, askLeave, cancelOwn } from "@/lib/staff-core";
import { staff, attendanceDays, shopNow, lastPunch, corrections, overtime } from "@/lib/attendance";
import { balances, leaveRequests, leaveStatus, leaveSpan, workDaysOf, holidaySet } from "@/lib/leave";
import { approvalsFor } from "@/lib/approvals";
import { MAX_SESSION_MIN, STATUS_LABEL, FLAG_LABEL } from "@/lib/attendance-calc";
import { decideCorrection, decideOvertime } from "@/lib/attendance-actions";
import { decideLeave } from "@/lib/leave-actions";
import { monthRange } from "@/components/attendance-view";

/**
 * The staff phone app's API (2026-11-30). Every call but "pair" carries the
 * phone's key and acts as its employee only. Decisions (approve / reject)
 * run as the employee's login through the website's own actions, so the
 * same permission, branch and not-your-own rules apply.
 *
 *   POST peek      { code }                       → { company, name }  (checks a code, does not use it)
 *   POST pair      { code, name, platform }       → { key, company, employee }
 *   GET  me                                       → today, this month, leave left, counts
 *   POST punch     { kind, lat, lng, accuracy, mocked, at? }
 *   GET  days?month=YYYY-MM
 *   GET  leave                                    → types with what is left, my requests
 *   POST leave     { typeId, from, to, part, reason }
 *   POST overtime  { day, minutes, reason }
 *   POST fix       { day, inT, outT, reason }
 *   POST cancel    { what: FIX|OVERTIME|LEAVE, id }
 *   GET  requests                                 → my fixes, overtime and leave
 *   GET  approvals                                → what waits for me to decide
 *   POST decide    { kind: FIX|OVERTIME|LEAVE, id, decision: APPROVE|REJECT, note }
 *   GET  team                                     → today's board, for those who may see it
 */

type Ctx = { params: Promise<{ path: string[] }> };
const body = async (req: Request) => { try { return (await req.json()) as Record<string, unknown>; } catch { return {}; } };
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const ip = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
const by = (p: Phone) => p.user?.id ?? null;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET(req: Request, ctx: Ctx) {
  const route = (await ctx.params).path.join("/");
  const p = await phoneFrom(req);
  if (!p) return refuse("This phone is not connected. Scan a new code from HR.", 401);
  try {
    if (route === "me") return reply(await me(p));
    if (route === "days") {
      // A month (?month=YYYY-MM), or any span up to 62 days (?from=&to=): a week can cross two months.
      const q = new URL(req.url).searchParams;
      const month = /^\d{4}-\d{2}$/.test(q.get("month") ?? "") ? q.get("month")! : shopNow().today.slice(0, 7);
      let { from, to } = monthRange(month);
      const D = /^\d{4}-\d{2}-\d{2}$/;
      if (D.test(q.get("from") ?? "") && D.test(q.get("to") ?? "") && q.get("from")! <= q.get("to")!
          && (Date.parse(q.get("to")!) - Date.parse(q.get("from")!)) / 86_400_000 <= 62) { from = q.get("from")!; to = q.get("to")!; }
      const [row] = await staff(p.co, null, p.emp.id);
      if (!row) return reply({ month, days: [], summary: null });
      const { rows } = await attendanceDays(p.co, [row], from, to);
      return reply({ month, days: rows[0].days.map(dayOut), summary: rows[0].summary });
    }
    if (route === "leave") {
      const { today } = shopNow();
      const year = Number(today.slice(0, 4));
      const [{ byEmployee }, mine, workDays, hols] = await Promise.all([
        balances(p.co, [p.emp.id], year), leaveRequests(p.co, null, { employeeId: p.emp.id }),
        workDaysOf(p.co, p.emp.id), holidaySet(p.co, `${year}-01-01`, `${year + 1}-12-31`),
      ]);
      return reply({
        year, workDays, holidays: [...hols],
        types: (byEmployee.get(p.emp.id) ?? []).map((b) => ({ id: b.type.id, name: b.type.name, counts: b.type.counts, halfDays: b.type.half_days,
          paid: b.type.paid, entitled: b.entitled, taken: b.taken, waiting: b.waiting, left: b.left })),
        requests: mine.map((r) => ({ id: r.id, type: r.type_name, span: leaveSpan(r), from: r.start_date, to: r.end_date, part: r.part,
          days: Number(r.days), reason: r.reason, status: r.status, label: leaveStatus(r)[0], note: r.decision_note })),
      });
    }
    if (route === "requests") {
      const [fixes, ots] = await Promise.all([corrections(p.co, null, { employeeId: p.emp.id }), overtime(p.co, null, { employeeId: p.emp.id })]);
      return reply({
        fixes: fixes.map((c) => ({ id: c.id, day: c.day, in: c.in_at, out: c.out_at, reason: c.reason, status: c.status, by: c.decided_by, note: c.decision_note })),
        overtime: ots.map((o) => ({ id: o.id, day: o.day, minutes: o.minutes, reason: o.reason, status: o.status, by: o.decided_by, note: o.decision_note })),
      });
    }
    if (route === "approvals") {
      if (!p.user) return reply({ items: [] });
      return reply({ items: await asUser(p.user, async () => approvalsFor(p.user!, await seenLocations())) });
    }
    if (route === "team") {
      if (!p.user || !can(p.user, "hr.attendance.view")) return reply({ allowed: false, people: [] });
      return reply(await asUser(p.user, async () => {
        const people = await staff(p.co, await seenLocations());
        const { today } = shopNow();
        const { rows } = await attendanceDays(p.co, people, today, today);
        return { allowed: true, people: rows.filter((r) => r.days.length).map((r) => ({
          id: r.person.id, name: r.person.full_name, role: r.person.position ?? r.person.department, ...dayOut(r.days[0]) })) };
      }));
    }
    return refuse("Not found", 404);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e), 500);
  }
}

export async function POST(req: Request, ctx: Ctx) {
  const route = (await ctx.params).path.join("/");
  const b = await body(req);
  try {
    if (route === "peek") {
      const code = s(b.code);
      if (!code) return refuse("Enter or scan the code from HR.");
      return reply(await peek(code, ip(req)));
    }
    if (route === "pair") {
      const code = s(b.code);
      if (!code) return refuse("Enter or scan the code from HR.");
      const key = await pair(code, s(b.name) || "Phone", s(b.platform) || null, ip(req));
      const phone = await phoneFrom(new Request(req.url, { headers: { authorization: `Bearer ${key}` } }));
      return reply({ key, company: phone?.companyName, employee: phone ? { name: phone.emp.full_name, code: phone.emp.code } : null });
    }
    const p = await phoneFrom(req);
    if (!p) return refuse("This phone is not connected. Scan a new code from HR.", 401);
    if (route === "punch") {
      const kind = s(b.kind);
      if (kind !== "IN" && kind !== "OUT") return refuse("Clock in or clock out?");
      const r = await recordPunch(p.co, p.emp, kind, { lat: n(b.lat), lng: n(b.lng), accuracy: n(b.accuracy), mocked: b.mocked === true },
        by(p), "APP", s(b.at) || null);
      return reply({ ok: true, ...r });
    }
    if (route === "leave") {
      const part = (["AM", "PM"].includes(s(b.part)) ? s(b.part) : "FULL") as "FULL" | "AM" | "PM";
      const days = await askLeave(p.co, p.emp.id, { typeId: s(b.typeId), from: s(b.from), to: s(b.to), part, reason: s(b.reason) || null }, by(p));
      return reply({ ok: true, days });
    }
    if (route === "overtime") {
      await askOvertime(p.co, p.emp.id, { day: s(b.day), minutes: n(b.minutes) ?? 0, reason: s(b.reason) || null }, by(p));
      return reply({ ok: true });
    }
    if (route === "fix") {
      await askCorrection(p.co, p.emp.id, { day: s(b.day), inT: s(b.inT), outT: s(b.outT), reason: s(b.reason) }, by(p));
      return reply({ ok: true });
    }
    if (route === "cancel") {
      const what = s(b.what) as "FIX" | "OVERTIME" | "LEAVE";
      if (!["FIX", "OVERTIME", "LEAVE"].includes(what)) return refuse("Cancel what?");
      await cancelOwn(p.co, p.emp.id, what, s(b.id), by(p));
      return reply({ ok: true });
    }
    if (route === "decide") {
      if (!p.user) return refuse("Only someone with a login can approve. Ask HR to link yours.", 403);
      const kind = s(b.kind), approve = s(b.decision) === "APPROVE";
      const fd = new FormData();
      fd.set("id", s(b.id));
      if (s(b.note)) fd.set("note", s(b.note));
      const result = await asUser(p.user, async () => {
        if (kind === "LEAVE") { fd.set("decision", approve ? "APPROVE" : "REJECT"); return decideLeave(null, fd); }
        fd.set("decision", approve ? "APPROVED" : "REJECTED");
        if (kind === "FIX") return decideCorrection(null, fd);
        if (kind === "OVERTIME") return decideOvertime(null, fd);
        return { error: "Decide what?" };
      });
      return "error" in result ? refuse(result.error) : reply({ ok: true });
    }
    return refuse("Not found", 404);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
}

/** A day as the app shows it. */
function dayOut(d: { day: string; status: keyof typeof STATUS_LABEL; in: number | null; out: number | null; worked: number; late: number; over: number; flags: (keyof typeof FLAG_LABEL)[]; holiday: string | null; leave: string | null; scheduled: boolean }) {
  return { day: d.day, status: d.status, label: STATUS_LABEL[d.status], in: d.in, out: d.out, worked: d.worked, late: d.late, over: d.over,
    flags: d.flags.map((f) => FLAG_LABEL[f]), holiday: d.holiday, leave: d.leave, scheduled: d.scheduled };
}

/** The home screen: who, today, this month, leave left, what waits. */
async function me(p: Phone) {
  const now = shopNow();
  const { from, to } = monthRange(now.today.slice(0, 7));
  const [row] = await staff(p.co, null, p.emp.id);
  const [att, last, bal, [site], waiting, [mine]] = await Promise.all([
    row ? attendanceDays(p.co, [row], from, to) : Promise.resolve(null),
    lastPunch(p.emp.id),
    balances(p.co, [p.emp.id], Number(now.today.slice(0, 4))),
    sql`select geo_lat::float8 as lat, geo_lng::float8 as lng, geo_radius_m as radius from location where id = ${p.emp.branch_id}`,
    p.user ? asUser(p.user, async () => (await approvalsFor(p.user!, await seenLocations())).length) : Promise.resolve(0),
    sql`select (select count(*) from hr_attendance_correction where employee_id = ${p.emp.id} and status = 'PENDING')
             + (select count(*) from hr_overtime where employee_id = ${p.emp.id} and status = 'PENDING')
             + (select count(*) from hr_leave_request where employee_id = ${p.emp.id} and status in ('PENDING', 'MANAGER_APPROVED')) as n`,
  ]);
  const r = att?.rows[0];
  const isIn = !!last && last.kind === "IN" && last.hours_ago * 60 <= MAX_SESSION_MIN;
  return {
    company: p.companyName,
    employee: { name: p.emp.full_name, code: p.emp.code, branch: p.emp.branch, department: p.emp.department, position: p.emp.position,
      manager: p.emp.manager, clockIn: p.emp.clock_in, hasLogin: !!p.user },
    shift: r?.shift ? { name: r.shift.name, start: r.shift.start, end: r.shift.end, grace: r.shift.grace } : null,
    site: site?.lat != null ? { lat: site.lat, lng: site.lng, radius: site.radius } : null,
    now: { today: now.today, minutes: now.nowMin },
    isIn, since: isIn && last ? new Date(last.at).toISOString() : null,
    today: r ? dayOut(r.days.find((d) => d.day === now.today) ?? r.days[r.days.length - 1]) : null,
    week: r ? r.days.filter((d) => d.day <= now.today).slice(-7).reverse().map(dayOut) : [],
    month: r?.summary ?? null,
    leave: (bal.byEmployee.get(p.emp.id) ?? []).map((b) => ({ name: b.type.name, left: b.left, entitled: b.entitled, waiting: b.waiting })),
    waitingForMe: waiting,
    myPending: Number(mine?.n ?? 0),
    position: p.emp.position,
    canSeeTeam: !!p.user && can(p.user, "hr.attendance.view"),
  };
}
