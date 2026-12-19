// routes/booking.ts — 자동 예약 API (테스트 모드)
// 마운트 예: router.use(bookingRouter)  →  /api/booking/...
//
// 보호: Secrets 에 BOOKING_ADMIN_KEY 를 넣으면, 모든 요청이 헤더 x-booking-key 를 보내야 합니다.
//       (화면에서 처음 한 번 입력하면 브라우저에 저장됩니다)

import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import { homeAgentStatus } from "../lib/home-agent";
import { Session, getJob, listJobs, loginSunsang24, normalizeBase, startJobs, stopJob, validateConfigs } from "../lib/booking";
import type { BookingConfig } from "../lib/booking";
import { detectSource, listConfiguredSources } from "../lib/fishing-source";

export const bookingRouter = Router();

function guard(req: Request, res: Response, next: NextFunction) {
  // 접근 권한은 로그인 검문(lib/auth.ts)에서 이미 확인했다 (예전 접근 키는 더 이상 쓰지 않는다)
  void req;
  void res;
  next();
}

// 이메일은 앞 두 글자만 보이게 가린다 (예: ab***@gmail.com)
const maskEmail = (s: string) => s.replace(/^(.{1,2})[^@]*(@.*)?$/, (_m, a: string, b?: string) => `${a}***${b ?? ""}`);

bookingRouter.get("/booking/status", guard, (_req, res) => {
  // 선상24 계정이 서버(환경변수)에 저장돼 있는지만 알려 준다. 아이디는 가려서, 비밀번호는 절대 내보내지 않는다.
  const sunId = (process.env.SUNSANG24_ID ?? "").trim();
  const sunPw = process.env.SUNSANG24_PASSWORD ?? "";
  const sunOk = Boolean(sunId && sunPw);
  res.json({
    mode: "test", // 실제 제출 여부는 작업을 만들 때 submit 값으로 정한다
    relay: Boolean(process.env.BOOKING_RELAY_URL && process.env.BOOKING_RELAY_TOKEN),
    home: homeAgentStatus(),
    keyRequired: false,
    sunsangEnvConfigured: sunOk,
    sunsangEnvId: sunOk ? maskEmail(sunId) : "",
  });
});

// 선상24 로그인 확인: 예약은 하지 않고 로그인만 해 본다. 이메일·비밀번호를 비우면 서버에 저장된 계정(SUNSANG24_ID / SUNSANG24_PASSWORD)을 쓴다.
bookingRouter.post("/booking/sunsang-login-test", guard, async (req, res) => {
  const rawId = typeof req.body?.id === "string" ? req.body.id.trim() : "";
  const rawPw = typeof req.body?.password === "string" ? req.body.password : "";
  const envId = (process.env.SUNSANG24_ID ?? "").trim();
  const envPw = process.env.SUNSANG24_PASSWORD ?? "";
  const id = rawId || (!rawPw ? envId : "");
  const pw = rawPw || (id && id === envId ? envPw : "");
  if (!id || !pw) {
    res.status(400).json({ ok: false, error: "이메일과 비밀번호를 입력해 주세요 (서버에 저장된 선상24 계정도 없어요)" });
    return;
  }
  try {
    const base = "https://app.sunsang24.com";
    const cfg = { baseUrl: base, sunsangLoginId: id, sunsangLoginPassword: pw } as BookingConfig;
    await loginSunsang24(new Session(base), cfg, () => {}, true);
    res.json({ ok: true });
  } catch (e: any) {
    // 오류 문구에는 비밀번호가 들어가지 않는다 (사이트가 준 안내 문구만)
    res.json({ ok: false, error: String(e?.message ?? e).slice(0, 200) });
  }
});

bookingRouter.get("/booking/jobs", guard, (_req, res) => {
  res.json({ jobs: listJobs() });
});

bookingRouter.get("/booking/jobs/:id", guard, (req, res) => {
  const job = getJob(String(req.params.id));
  if (!job) {
    res.status(404).json({ error: "작업을 찾을 수 없습니다" });
    return;
  }
  res.json({ job });
});

bookingRouter.post("/booking/jobs", guard, (req, res) => {
  try {
    const jobs = startJobs(validateConfigs(req.body));
    res.json({ jobs, job: jobs[0] });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? "요청이 올바르지 않습니다" });
  }
});

bookingRouter.post("/booking/jobs/:id/stop", guard, (req, res) => {
  res.json({ ok: stopJob(String(req.params.id)) });
});

// 예약처 주소로 배 목록을 알려 준다: 예약처 관리에 이미 등록된 배가 있으면 그것을, 없으면 사이트를 직접 조회해서 찾는다
bookingRouter.post("/booking/ships", guard, async (req, res) => {
  try {
    const base = normalizeBase(req.body?.url);
    const root = (h: string) => h.replace(/^www\./, "").toLowerCase();
    const host = root(new URL(base).hostname);
    let registered: Awaited<ReturnType<typeof listConfiguredSources>> = [];
    try {
      registered = (await listConfiguredSources()).filter((src) => {
        try {
          return root(new URL(src.sourceUrl).hostname) === host;
        } catch {
          return false;
        }
      });
    } catch {
      /* 등록된 예약처를 읽지 못하면 사이트를 직접 조회한다 */
    }
    const names = [...new Set(registered.flatMap((src) => src.vessels.map((v) => v.name)))];
    let platform = "unknown";
    // 선상24: 달력 페이지에 올라온 배를 전부 읽는다 (자리가 없거나 마감인 배도 목록에는 넣는다)
    if (/sunsang24\.com$/i.test(new URL(base).hostname)) {
      platform = "sunsang24";
      const strip = (t: string) => t.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
      const now = new Date();
      for (let k = 0; k < 2; k++) {
        const d = new Date(now.getFullYear(), now.getMonth() + k, 1);
        const month = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
        try {
          const page = await new Session(base).request("GET", `/ship/schedule_fleet/${month}`);
          const marks = [...page.text.matchAll(/<[a-z]+[^>]*class=["'][^"']*\bship_unit\b(?!_)[^"']*["'][^>]*>/g)];
          marks.forEach((m, i) => {
            const chunk = page.text.slice(m.index! + m[0].length, i + 1 < marks.length ? marks[i + 1].index! : page.text.length).slice(0, 4000);
            const name = strip(/class=["']title["'][^>]*>([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? "");
            if (name && name.length <= 30 && !names.includes(name)) names.push(name);
          });
        } catch {
          /* 이 달을 못 읽어도 다른 달·등록된 배로 계속한다 */
        }
      }
    }
    if (names.length) {
      res.json({ ships: names, via: "registered", platform });
      return;
    }
    const found = await detectSource(base);
    res.json({ ships: found?.vessels ?? [], via: "detected", platform: found?.platform ?? "unknown" });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? "배 목록을 불러오지 못했습니다" });
  }
});

// 진단: 선상24 예약처의 달력 페이지에서 배가 어떻게 보이는지 보여 준다 (브라우저 주소창에서 열어 본다)
//   /api/booking/ship-debug?url=https://daebak.sunsang24.com&month=202611
bookingRouter.get("/booking/ship-debug", guard, async (req, res) => {
  try {
    const base = normalizeBase(req.query.url);
    const now = new Date();
    const month = typeof req.query.month === "string" && /^\d{6}$/.test(req.query.month) ? req.query.month : `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
    const sess = new Session(base);
    const r = await sess.request("GET", `/ship/schedule_fleet/${month}`);
    const html = r.text;
    const strip = (t: string) => t.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const days = [...html.matchAll(/id=["']d(\d{4}-\d{2}-\d{2})["']/g)].map((m) => m[1]);
    const marks = [...html.matchAll(/<[a-z]+[^>]*class=["'][^"']*\bship_unit\b[^"']*["'][^>]*>/g)];
    const units = marks.map((m, i) => {
      const chunk = html.slice(m.index! + m[0].length, i + 1 < marks.length ? marks[i + 1].index! : html.length).slice(0, 4000);
      return {
        tag: m[0].slice(0, 160),
        title: strip(/class=["']title["'][^>]*>([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? ""),
        remain: strip(/class=["'][^"']*\bremain\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? "").slice(0, 60),
        status: /data-status_code=["']([A-Z]+)["']/.exec(chunk)?.[1] ?? "",
        scheduleNo: /data-schedule_no=["'](\d+)["']/.exec(chunk)?.[1] ?? "",
      };
    });
    const byTitle: Record<string, number> = {};
    for (const u of units) byTitle[u.title || "(제목없음)"] = (byTitle[u.title || "(제목없음)"] ?? 0) + 1;
    const allTitles = [...new Set([...html.matchAll(/class=["']title["'][^>]*>([\s\S]*?)<\/div>/g)].map((m) => strip(m[1]!)))].slice(0, 60);
    const shipNos = [...new Set([...html.matchAll(/ship_no[_=:"' ]+(\d+)/g)].map((m) => m[1]))].slice(0, 40);
    const names = [...new Set([...html.matchAll(/(뉴항구[^<"'\s]{0,6}|레전드[^<"'\s]{0,6})/g)].map((m) => m[1]))].slice(0, 40);
    res.json({ url: r.url, status: r.status, htmlLength: html.length, pageTitle: strip(/<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? ""), dayCount: days.length, unitCount: units.length, unitsPerTitle: byTitle, allTitlesOnPage: allTitles, shipNosOnPage: shipNos, nameMentions: names, sampleUnits: units.slice(0, 6) });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
});

// 진단: 예약처 사이트에서 조황(조과) 게시판이 어디 있고 어떻게 생겼는지 찾아 본다
//   /api/booking/catch-debug?url=https://daebak.sunsang24.com
bookingRouter.get("/booking/catch-debug", guard, async (req, res) => {
  try {
    const base = normalizeBase(req.query.url);
    const strip = (t: string) => t.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const home = await new Session(base).request("GET", "/");
    const links = [...home.text.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => ({ href: m[1]!, text: strip(m[2]!).slice(0, 40) }))
      .filter((l) => /조황|조과|포토|후기|갤러리|catch|report|photo|gallery|bbs|board/i.test(`${l.text} ${l.href}`));
    const uniq = [...new Map(links.map((l) => [l.href, l])).values()].slice(0, 25);
    const tried: any[] = [];
    for (const l of uniq.filter((x) => /조황|조과|catch|report/i.test(`${x.text} ${x.href}`)).slice(0, 3)) {
      try {
        const u = new URL(l.href, base);
        const page = await new Session(base).request("GET", u.pathname + u.search);
        tried.push({ href: l.href, text: l.text, status: page.status, length: page.text.length, title: strip(/<title>([\s\S]*?)<\/title>/i.exec(page.text)?.[1] ?? ""), sample: strip(page.text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "")).slice(0, 700) });
      } catch (e: any) {
        tried.push({ href: l.href, error: e?.message ?? String(e) });
      }
    }
    res.json({ homeStatus: home.status, homeLength: home.text.length, candidateLinks: uniq, openedPages: tried });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
});

export default bookingRouter;
