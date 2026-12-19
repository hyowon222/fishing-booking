import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  LoaderCircle,
  Minus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Ship,
  Square,
  X,
} from "lucide-react";
import { DateMultiPicker } from "@/components/date-multi-picker";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// ───────────── 서버와 주고받는 모양 (바꾸지 않음) ─────────────
type BookingResult = {
  ship: { uid: string; name: string };
  species: string;
  people: number;
  seats: number[];
  seatNote: string;
  status: string;
  price: string;
  actionUrl: string;
  payload: string;
  unresolved: string[];
  dryRun?: boolean;
  deposit?: string;
  submit?: {
    state: "success" | "failed" | "unknown";
    message: string;
    reservationNo?: string;
  };
};
type JobStatus =
  | "waiting"
  | "polling"
  | "submitting"
  | "done"
  | "failed"
  | "stopped";
type Job = {
  id: string;
  createdAt: number;
  status: JobStatus;
  summary: string;
  log: string[];
  result?: BookingResult;
  error?: string;
};
type Site = {
  id: string;
  label: string;
  url: string;
  custom?: boolean;
  ships?: string[];
};

const MAX_ACTIVE = 12; // 서버가 동시에 허용하는 진행 작업 수
const BUILTIN_SITES: Site[] = [
  { id: "mscu", label: "삼길포 CU 만석낚시", url: "http://www.mscufishing.com" },
  {
    id: "daebak",
    label: "뉴항구호",
    url: "https://daebak.sunsang24.com",
    ships: ["뉴항구호"],
  },
];
const KNOWN_SHIPS = [
  "승주호",
  "헌터호",
  "골드피싱",
  "으리호",
  "블루오션",
  "바다호",
  "영스타호",
  "뚜기호",
  "유리호",
  "나대세호",
  "아산호",
  "박찬호",
  "히트호",
  "헤르메스호",
  "만석호",
];

// 브라우저 저장소 키 (예전 버전과 같은 이름을 그대로 써서 저장된 값이 이어진다)
const LS = {
  name: "autoBooking.name",
  phone: "autoBooking.phone",
  people: "autoBooking.people",
  sunsangId: "autoBooking.sunsangId",
  sites: "autoBooking.sites",
  hidden: "autoBooking.hiddenSites",
  shipList: "autoBooking.shipList",
  sel: "autoBooking.sel",
  lastSite: "autoBooking.site",
  legacyShips: "autoBooking.ships",
  legacyDirect: "autoBooking.directUrl",
  dismissed: "autoBooking.dismissedJobs",
};
const shipsKey = (id: string) => `autoBooking.ships.${id}`;
const LEGACY_DIRECT_ID = "legacy-direct";

const load = (k: string, d = "") => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const save = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 저장이 막힌 환경에서는 무시 */
  }
};
function readArr(key: string): unknown[] {
  try {
    const v = JSON.parse(load(key, "[]"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function readObj(key: string): Record<string, unknown> {
  try {
    const v = JSON.parse(load(key, "{}"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

// ───────────── 작은 도구들 ─────────────
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
// "2027-09-10" → "9/10(금)"
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${m}/${d}(${WEEK[new Date(y, m - 1, d).getDay()]})`;
}
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
// 입력한 주소를 "http(s)://도메인" 형태로 정리. 올바르지 않으면 빈 문자열
function normalizeSiteUrl(raw: string): string {
  let u = raw.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  try {
    const url = new URL(u);
    return url.hostname.includes(".") ? url.origin : "";
  } catch {
    return "";
  }
}
const digits = (s: string) => s.replace(/\D/g, "");
const validPhone = (s: string) => /^\d{10,11}$/.test(digits(s));
function formatPhone(s: string): string {
  const d = digits(s);
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return s;
}
const isSunsang = (url: string) => /sunsang24\.com/i.test(url);
const isActive = (j: Job) =>
  j.status === "waiting" || j.status === "polling" || j.status === "submitting";

// 서버가 만든 작업 요약("[실제 제출] 09/10 host · 배 > 배 · 3명")을 다시 읽는다
function parseSummary(s: string) {
  const m =
    /^(\[실제 제출\]\s*)?(\d{2})\/(\d{2})\s+(\S+)\s+·\s+(.*)\s+·\s+(\d+)명\s*$/.exec(
      s,
    );
  if (!m) return null;
  return {
    real: Boolean(m[1]),
    mm: m[2]!,
    dd: m[3]!,
    host: m[4]!,
    ships: m[5]!,
    people: Number(m[6]),
  };
}
// 요약에는 연도가 없으니, 작업을 만든 날 기준으로 다가오는 날짜로 본다
function inferIso(createdAt: number, mm: string, dd: string): string {
  const c = new Date(createdAt);
  let y = c.getFullYear();
  const today0 = new Date(y, c.getMonth(), c.getDate());
  if (new Date(y, Number(mm) - 1, Number(dd)) < today0) y += 1;
  return `${y}-${mm}-${dd}`;
}
function fmtStarted(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())} 시작`;
}

// 작업 카드에 "누구 이름으로 예약되는지" 보여 주기 위해, 제출 내용에서 예약자명과 번호(가운데는 가림)를 읽는다
function bookerFromPayload(p: string): string {
  try {
    const q = new URLSearchParams(p);
    // 더피싱은 BI_NAME/BI_TEL*, 선상24는 name/phone1~3 로 담겨 있다
    const name = (q.get("BI_NAME") ?? q.get("name") ?? "").trim();
    const t1 = q.get("BI_TEL1") ?? q.get("phone1") ?? "";
    const t3 = q.get("BI_TEL3") ?? q.get("phone3") ?? "";
    const phone = t1 || t3 ? `${t1}-****-${t3}` : "";
    return [name, phone].filter(Boolean).join(" · ");
  } catch {
    return "";
  }
}
function maskPayload(p: string) {
  // 화면 표시용: 이름·전화번호 값은 가림
  return p
    .replace(/(BI_NAME=)[^&]*/, "$1***")
    .replace(/(BI_TEL2=)[^&]*/, "$1****")
    .replace(/(BI_TEL3=)[^&]*/, "$1****")
    .replace(/((?:^|&)name=)[^&]*/, "$1***")
    .replace(/((?:^|&)phone2=)[^&]*/, "$1****")
    .replace(/((?:^|&)phone3=)[^&]*/, "$1****");
}

async function bookingApi(path: string, init?: RequestInit) {
  const res = await fetch(`/api/booking${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 401) throw new Error("로그인이 필요합니다");
  if (res.status === 403)
    throw new Error("권한이 없습니다. 관리자에게 문의하세요");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `오류 (${res.status})`);
  return body;
}

// ───────────── 저장된 값 불러오기 ─────────────
function persistSites(list: Site[]) {
  save(
    LS.sites,
    JSON.stringify(list.map(({ id, label, url }) => ({ id, label, url }))),
  );
}
function readSites(): Site[] {
  return readArr(LS.sites)
    .filter(
      (x): x is Record<string, unknown> =>
        !!x && typeof x === "object" && !!(x as Record<string, unknown>).url,
    )
    .filter((x) => x.id)
    .map((x) => ({
      id: String(x.id),
      label: String(x.label || x.url),
      url: String(x.url),
      custom: true,
    }));
}
// 예약처별로 마지막에 고른 배 (예전 버전은 하나만 저장했으므로 마지막으로 쓴 예약처에만 이어 준다)
function loadShips(id: string): string[] {
  try {
    const raw =
      load(shipsKey(id)) ||
      (load(LS.lastSite, "mscu") === id ? load(LS.legacyShips) : "");
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v)
      ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))]
      : [];
  } catch {
    return [];
  }
}
// 화면을 열 때 한 번만: 저장된 예약처·선택·배를 읽는다.
// 예전 "직접 URL 입력"에 적어 둔 주소는 예약처 목록으로 옮겨 준다.
function initState() {
  const hidden = readArr(LS.hidden).map(String);
  let sites = readSites();
  let directId = sites.some((x) => x.id === LEGACY_DIRECT_ID)
    ? LEGACY_DIRECT_ID
    : "";
  const legacy = normalizeSiteUrl(load(LS.legacyDirect));
  if (legacy) {
    const same = [...BUILTIN_SITES, ...sites].find((x) => x.url === legacy);
    if (same) {
      directId = same.id;
    } else {
      directId = LEGACY_DIRECT_ID;
      sites = [
        ...sites,
        { id: directId, label: hostOf(legacy), url: legacy, custom: true },
      ];
      persistSites(sites);
    }
    save(LS.legacyDirect, "");
  }
  const all = [...BUILTIN_SITES.filter((x) => !hidden.includes(x.id)), ...sites];
  let sel = readArr(LS.sel).map(String);
  if (!sel.length && load(LS.lastSite)) sel = [load(LS.lastSite)];
  sel = [...new Set(sel.map((id) => (id === "direct" ? directId : id)))].filter(
    (id) => all.some((x) => x.id === id),
  );
  const ships: Record<string, string[]> = {};
  for (const s of [...BUILTIN_SITES, ...sites]) ships[s.id] = loadShips(s.id);
  return { sites, hidden, sel, ships };
}
function initShipList(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(readObj(LS.shipList)))
    if (Array.isArray(v)) out[k] = v.map(String);
  return out;
}

// ───────────── 작업 상태를 쉬운 말로 ─────────────
type Tone = "ok" | "wait" | "info" | "bad" | "muted";
const BADGE: Record<Tone, string> = {
  ok: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  wait: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  info: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  bad: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  muted: "bg-muted text-muted-foreground",
};
const BOX: Record<Tone, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-100",
  wait: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100",
  info: "border-blue-300 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-100",
  bad: "border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/50 dark:text-red-100",
  muted: "border-border bg-muted text-muted-foreground",
};
type JobView = {
  tone: Tone;
  badge: string;
  headline: string;
  detail?: string;
  advice?: string;
};
const CHECK_ADVICE =
  "예약처 사이트의 예약 조회에서 직접 확인해 주세요. 접수됐다면 같은 예약을 다시 제출하지 마세요 (중복 예약).";
function describeJob(j: Job): JobView {
  const sub = j.result?.submit;
  const real = j.result?.dryRun === false || /^\[실제 제출\]/.test(j.summary);
  switch (j.status) {
    case "waiting":
      return {
        tone: "wait",
        badge: "오픈 대기 중",
        headline: "예약이 열릴 때까지 기다리고 있어요 (화면을 닫아도 계속돼요)",
      };
    case "polling":
      return {
        tone: "info",
        badge: "자리 찾는 중",
        headline: "열린 배를 계속 확인하고 있어요",
      };
    case "submitting":
      return {
        tone: "bad",
        badge: "접수 중",
        headline: "예약을 접수하는 중이에요. 잠시만 기다려 주세요",
      };
    case "stopped":
      return { tone: "muted", badge: "중지됨", headline: "중지한 작업이에요" };
    case "failed":
      if (sub)
        return {
          tone: "bad",
          badge: "예약 실패",
          headline: "예약이 접수되지 않았어요",
          detail: sub.message,
        };
      return {
        tone: "bad",
        badge: "실패",
        headline: j.error || "작업이 실패했어요",
      };
    default:
      if (sub?.state === "success")
        return {
          tone: "ok",
          badge: "예약 접수 완료",
          headline: "예약이 접수됐어요",
          detail: sub.message,
          advice:
            "예약처 사이트의 예약 조회에서 이름·전화번호로 확인할 수 있어요. 입금 기한은 예약처 안내를 꼭 확인하세요.",
        };
      if (sub?.state === "unknown")
        return {
          tone: "wait",
          badge: "결과 확인 필요",
          headline: "제출은 했는데 접수됐는지 확인하지 못했어요",
          detail: sub.message,
          advice: CHECK_ADVICE,
        };
      if (real)
        return {
          tone: "wait",
          badge: "결과 확인 필요",
          headline: "제출 결과를 받지 못했어요",
          advice: CHECK_ADVICE,
        };
      return {
        tone: "ok",
        badge: "테스트 성공",
        headline: "자리를 잡을 수 있는 걸 확인했어요 (제출은 안 했어요)",
      };
  }
}

// ───────────── 화면 조각 ─────────────
const inputCls =
  "h-11 w-full rounded-lg border border-input bg-background px-3 text-base outline-none transition placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-primary/15 sm:h-10 sm:text-sm";
const chipCls = (on: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-semibold transition ${
    on
      ? "border-primary bg-primary text-primary-foreground"
      : "border-input bg-background hover:bg-muted"
  }`;

// 번호가 붙은 단계 카드. 끝낸 단계는 초록 체크로 바뀐다
function Step({
  n,
  title,
  hint,
  done,
  tag,
  right,
  children,
  testId,
}: {
  n: number;
  title: string;
  hint?: string;
  done?: boolean;
  tag?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      className="rounded-2xl border bg-card p-4 shadow-sm"
      data-testid={testId}
    >
      <div className="mb-3 flex items-start gap-2.5">
        <span
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
            done
              ? "bg-emerald-600 text-white"
              : "bg-primary text-primary-foreground"
          }`}
        >
          {done ? <Check size={14} strokeWidth={3} /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-[15px] font-bold leading-6">
            {title}
            {tag && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                {tag}
              </span>
            )}
          </h2>
          {hint && (
            <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
          )}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

// 둘 이상 중 하나를 고르는 조각 버튼
function Seg<T extends string>({
  value,
  onChange,
  options,
  testId,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { v: T; label: string }[];
  testId?: string;
}) {
  return (
    <div
      className="grid gap-0.5 rounded-lg bg-muted p-0.5 text-sm font-semibold"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="group"
      data-testid={testId}
    >
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          aria-pressed={value === o.v}
          onClick={() => onChange(o.v)}
          className={`h-10 rounded-md px-3 transition sm:h-9 ${
            value === o.v
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// 배 고르기: 누른 순서가 우선순위. 아무것도 안 고르면 "열린 배 아무거나"
function ShipPicker({
  site,
  chips,
  picked,
  loading,
  note,
  showTitle,
  onToggle,
  onAdd,
  onRefresh,
}: {
  site: Site;
  chips: string[];
  picked: string[];
  loading: boolean;
  note: string;
  showTitle: boolean;
  onToggle: (name: string) => void;
  onAdd: (name: string) => void;
  onRefresh: () => void;
}) {
  const [draft, setDraft] = useState("");
  const all = [...chips, ...picked.filter((p) => !chips.includes(p))];
  const add = () => {
    const v = draft.trim();
    if (!v) return;
    onAdd(v);
    setDraft("");
  };
  return (
    <div className="space-y-2" data-testid={`ships-${site.id}`}>
      {showTitle && (
        <div className="text-xs font-bold text-muted-foreground">
          {site.label}
        </div>
      )}
      {all.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {all.map((n) => {
            const idx = picked.indexOf(n);
            const on = idx >= 0;
            return (
              <button
                key={n}
                type="button"
                aria-pressed={on}
                onClick={() => onToggle(n)}
                className={chipCls(on)}
              >
                {on && (
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-primary-foreground text-[10px] font-bold text-primary">
                    {idx + 1}
                  </span>
                )}
                {n}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex gap-2">
        <input
          className={inputCls}
          placeholder="배 이름 직접 입력"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          onClick={add}
          disabled={!draft.trim()}
          className="shrink-0 rounded-lg border px-3.5 text-sm font-semibold disabled:opacity-40"
        >
          추가
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {loading ? (
          <span className="flex items-center gap-1">
            <LoaderCircle size={12} className="animate-spin" />배 목록 불러오는
            중…
          </span>
        ) : (
          <button
            type="button"
            onClick={onRefresh}
            className="flex items-center gap-1 underline"
          >
            <RefreshCw size={11} />
            배 목록 새로고침
          </button>
        )}
        {note && <span className="text-amber-700 dark:text-amber-300">{note}</span>}
      </div>
    </div>
  );
}

type LoginTest = { state: "idle" | "busy" | "ok" | "fail"; msg: string };

// 선상24 로그인 칸. 서버에 계정이 저장돼 있으면 입력 없이 그걸 쓴다
function SunsangCard({
  envOk,
  envId,
  useOwn,
  onUseOwn,
  id,
  onId,
  pw,
  onPw,
  test,
  onTest,
}: {
  envOk: boolean;
  envId: string;
  useOwn: boolean;
  onUseOwn: (v: boolean) => void;
  id: string;
  onId: (v: string) => void;
  pw: string;
  onPw: (v: string) => void;
  test: LoginTest;
  onTest: () => void;
}) {
  const testBtn = (
    <button
      type="button"
      onClick={onTest}
      disabled={test.state === "busy"}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-semibold disabled:opacity-60"
      data-testid="button-sunsang-test"
    >
      {test.state === "busy" ? (
        <LoaderCircle size={14} className="animate-spin" />
      ) : (
        <Check size={14} />
      )}
      로그인 테스트
    </button>
  );
  return (
    <div
      className="mt-3 space-y-2.5 rounded-xl border border-dashed bg-muted/40 p-3"
      data-testid="card-sunsang-login"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-bold">선상24 로그인</div>
        <span className="text-[11px] text-muted-foreground">
          로그인이 필요한 선사만
        </span>
      </div>
      {envOk && !useOwn ? (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            <Check size={14} className="text-emerald-600" />
            서버에 저장된 계정으로 로그인해요
            {envId && (
              <span className="font-mono text-xs text-muted-foreground">
                ({envId})
              </span>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {testBtn}
            <button
              type="button"
              onClick={() => onUseOwn(true)}
              className="text-xs text-muted-foreground underline"
            >
              다른 계정 쓰기
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            type="email"
            inputMode="email"
            className={inputCls}
            placeholder="선상24 이메일 (아이디)"
            value={id}
            onChange={(e) => onId(e.target.value)}
            autoComplete="username"
          />
          <input
            type="password"
            className={inputCls}
            placeholder="비밀번호"
            value={pw}
            onChange={(e) => onPw(e.target.value)}
            autoComplete="current-password"
          />
          <div className="flex flex-wrap items-center gap-3">
            {testBtn}
            {envOk && (
              <button
                type="button"
                onClick={() => onUseOwn(false)}
                className="text-xs text-muted-foreground underline"
              >
                서버 계정으로 돌아가기
              </button>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            이 앱은 비밀번호를 저장하지 않아요 (이메일만 기억해요). 카카오로
            가입했다면 선상24에서 이메일 로그인 비밀번호를 먼저 설정해 주세요.
            매번 입력하기 번거로우면 서버 환경변수 SUNSANG24_ID /
            SUNSANG24_PASSWORD 에 넣어 두면 돼요.
          </p>
        </div>
      )}
      {test.state !== "idle" && test.state !== "busy" && (
        <p
          className={`rounded-lg border px-2.5 py-1.5 text-xs ${
            test.state === "ok" ? BOX.ok : BOX.bad
          }`}
          data-testid="text-sunsang-test"
        >
          {test.state === "ok" ? "로그인에 성공했어요 (예약은 하지 않았어요)" : `로그인 실패: ${test.msg}`}
        </p>
      )}
    </div>
  );
}

// 진행 현황의 작업 카드 하나
function JobCard({
  job,
  sites,
  onStop,
}: {
  job: Job;
  sites: Site[];
  onStop: (j: Job) => void;
}) {
  const [open, setOpen] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const view = describeJob(job);
  const p = parseSummary(job.summary);
  const site = p ? sites.find((s) => hostOf(s.url) === p.host) : undefined;
  const title = p
    ? `${fmtDate(inferIso(job.createdAt, p.mm, p.dd))} · ${site?.label ?? p.host}`
    : job.summary;
  const r = job.result;
  const sub = r?.submit;
  const real = p ? p.real : r?.dryRun === false;
  const canStop = job.status === "waiting" || job.status === "polling";
  const lastLog = job.log.length ? job.log[job.log.length - 1] : "";
  const booker = r ? bookerFromPayload(r.payload) : "";
  const showDeposit = Boolean(r?.deposit) && sub?.state !== "failed";
  return (
    <div
      className="space-y-2.5 rounded-2xl border bg-card p-3.5 shadow-sm"
      data-testid={`job-${job.id}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${BADGE[view.tone]}`}
            >
              {view.badge}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                real
                  ? "bg-red-600 text-white"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              {real ? "실제" : "테스트"}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {fmtStarted(job.createdAt)}
            </span>
          </div>
          <p className="mt-1.5 break-words text-[15px] font-bold leading-6">
            {title}
          </p>
          {p && (
            <p className="break-words text-xs text-muted-foreground">
              {p.ships} · {p.people}명
            </p>
          )}
        </div>
        {canStop && (
          <button
            type="button"
            onClick={() => onStop(job)}
            className="flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold"
            data-testid={`button-stop-${job.id}`}
          >
            <Square size={11} />
            중지
          </button>
        )}
      </div>

      <div className={`space-y-1 rounded-xl border p-2.5 text-sm ${BOX[view.tone]}`}>
        <p className="break-words font-semibold">{view.headline}</p>
        {sub?.reservationNo && <p>예약번호 {sub.reservationNo}</p>}
        {view.detail && <p className="break-words text-xs">{view.detail}</p>}
        {showDeposit && (
          <p className="break-words text-xs">입금 안내(예상): {r?.deposit}</p>
        )}
        {view.advice && <p className="text-xs">{view.advice}</p>}
        {(job.status === "waiting" || job.status === "polling") && lastLog && (
          <p className="break-words text-xs opacity-80">{lastLog}</p>
        )}
      </div>

      {r && (
        <div className="space-y-0.5 rounded-xl bg-muted p-2.5 text-xs leading-5">
          <p>
            <b>{r.ship.name}</b> · {r.species} · {r.people}명 · {r.price}
          </p>
          <p>
            좌석: {r.seats.length ? `${r.seats.join(", ")}번` : "선택 안 함"} (
            {r.seatNote})
          </p>
          {booker && (
            <p data-testid={`text-booker-${job.id}`}>
              예약자: <b>{booker}</b>
            </p>
          )}
          {r.unresolved.length > 0 && (
            <p className="text-amber-800 dark:text-amber-300">
              확인 필요: {r.unresolved.join(", ")}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 text-xs font-semibold text-muted-foreground"
        aria-expanded={open}
      >
        <ChevronDown
          size={14}
          className={`transition ${open ? "rotate-180" : ""}`}
        />
        자세히 · 진행 기록 {job.log.length}줄
      </button>
      {open && (
        <div className="space-y-2">
          {r && (
            <div>
              <button
                type="button"
                className="text-xs underline"
                onClick={() => setShowPayload((v) => !v)}
              >
                {r.dryRun === false ? "제출한 내용" : "제출될 내용"}{" "}
                {showPayload ? "숨기기" : "보기"}
              </button>
              {showPayload && (
                <p className="mt-1 break-all rounded bg-muted p-2 font-mono text-[10px]">
                  {maskPayload(r.payload)}
                </p>
              )}
            </div>
          )}
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]">
            {job.log.join("\n")}
          </pre>
        </div>
      )}
    </div>
  );
}

// ───────────── 화면 본체 ─────────────
type Target = {
  site: Site;
  days: string[];
  ships: string[];
  bookers: Record<string, { name: string; phone: string }>;
};
type ShipNote = { kind: "empty" | "error"; text: string };

export default function AutoBooking({ onBack }: { onBack: () => void }) {
  const [init] = useState(initState);

  // 서버 상태
  const [relayOk, setRelayOk] = useState<boolean | null>(null);
  const [home, setHome] = useState<boolean | null>(null); // 집 PC 중계: null = 사용 안 함
  const [envOk, setEnvOk] = useState(false); // 서버에 선상24 계정이 저장돼 있는지
  const [envId, setEnvId] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);

  // 화면 상태
  const [tab, setTab] = useState<"new" | "jobs">("new");
  const [notice, setNotice] = useState<{ tone: Tone; text: string } | null>(
    null,
  );
  const [editSites, setEditSites] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newName, setNewName] = useState("");
  const [addErr, setAddErr] = useState("");
  const [advOpen, setAdvOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>(() =>
    readArr(LS.dismissed).map(String),
  );

  // 예약처
  const [mySites, setMySites] = useState<Site[]>(init.sites);
  const [hidden, setHidden] = useState<string[]>(init.hidden);
  const [sel, setSel] = useState<string[]>(init.sel);
  const [shipsSel, setShipsSel] = useState<Record<string, string[]>>(init.ships);
  const [shipList, setShipList] =
    useState<Record<string, string[]>>(initShipList);
  const [shipLoading, setShipLoading] = useState<Record<string, boolean>>({});
  const [shipNote, setShipNote] = useState<Record<string, ShipNote>>({});

  // 날짜·사람
  const [dates, setDates] = useState<string[]>([]);
  const [siteDates, setSiteDates] = useState<Record<string, string[]>>({}); // 예약처만 다른 날짜 (고급)
  const [stopOthers, setStopOthers] = useState(false);
  const [people, setPeople] = useState(() => {
    const n = Number(load(LS.people));
    return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 2;
  });
  const [name, setName] = useState(() => load(LS.name));
  const [phone, setPhone] = useState(() => load(LS.phone));
  const [dateBooker, setDateBooker] = useState<
    Record<string, { name: string; phone: string }>
  >({}); // 날짜마다 다른 예약자 (고급)

  // 시작 방식
  const [startMode, setStartMode] = useState<"now" | "at">("now");
  const [openAt, setOpenAt] = useState("");
  const [realMode, setRealMode] = useState(false); // 열 때마다 항상 테스트로 시작
  const [seatMode, setSeatMode] = useState<"auto" | "none">("auto");
  const [preferred, setPreferred] = useState("");
  const [sternSide, setSternSide] = useState<"right" | "left">("right");

  // 선상24 로그인
  const [sunsangId, setSunsangId] = useState(() => load(LS.sunsangId));
  const [sunsangPw, setSunsangPw] = useState("");
  const [useOwn, setUseOwn] = useState(false);
  const [loginTest, setLoginTest] = useState<LoginTest>({
    state: "idle",
    msg: "",
  });

  // ── 서버에서 상태·작업 목록 가져오기 ──
  const refresh = useCallback(async () => {
    try {
      const s = await bookingApi("/status");
      setRelayOk(s.relay);
      setHome(s.home?.enabled ? Boolean(s.home.online) : null);
      setEnvOk(Boolean(s.sunsangEnvConfigured));
      setEnvId(typeof s.sunsangEnvId === "string" ? s.sunsangEnvId : "");
      const j = await bookingApi("/jobs");
      setJobs(Array.isArray(j.jobs) ? j.jobs : []);
    } catch {
      /* 오류 문구는 요청을 보낸 곳에서만 표시 */
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 2500);
    return () => clearInterval(t);
  }, [refresh]);

  // ── 예약처 ──
  const allSites = [
    ...BUILTIN_SITES.filter((x) => !hidden.includes(x.id)),
    ...mySites,
  ];
  const selSites = allSites.filter((x) => sel.includes(x.id));
  const hasSunsang = selSites.some((x) => isSunsang(x.url));
  const setSelSaved = (next: string[]) => {
    setSel(next);
    save(LS.sel, JSON.stringify(next));
  };
  const toggleSite = (id: string) =>
    setSelSaved(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const closeAdd = () => {
    setAdding(false);
    setNewUrl("");
    setNewName("");
    setAddErr("");
  };
  function addSite() {
    const url = normalizeSiteUrl(newUrl);
    if (!url)
      return setAddErr("주소를 확인해 주세요 (예: http://xxx.thefishing.kr)");
    const same = [...BUILTIN_SITES, ...mySites].find((x) => x.url === url);
    if (same) {
      // 이미 있는 주소면 새로 만들지 않고 그 예약처를 고른다
      if (hidden.includes(same.id)) {
        const nh = hidden.filter((x) => x !== same.id);
        setHidden(nh);
        save(LS.hidden, JSON.stringify(nh));
      }
      if (!sel.includes(same.id)) setSelSaved([...sel, same.id]);
      return closeAdd();
    }
    const site: Site = {
      id: `u${Date.now()}`,
      label: newName.trim() || hostOf(url),
      url,
      custom: true,
    };
    const next = [...mySites, site];
    setMySites(next);
    persistSites(next);
    setSelSaved([...sel, site.id]);
    closeAdd();
  }
  function removeSite(x: Site) {
    if (!window.confirm(`'${x.label}' 예약처를 목록에서 지울까요?`)) return;
    if (x.custom) {
      const next = mySites.filter((y) => y.id !== x.id);
      setMySites(next);
      persistSites(next);
    } else {
      const nh = [...new Set([...hidden, x.id])];
      setHidden(nh);
      save(LS.hidden, JSON.stringify(nh));
    }
    setSelSaved(sel.filter((id) => id !== x.id));
  }

  // ── 배 ──
  const fetchShips = useCallback(async (url: string) => {
    if (!url) return;
    setShipLoading((m) => ({ ...m, [url]: true }));
    setShipNote((m) => {
      const { [url]: _drop, ...rest } = m;
      return rest;
    });
    try {
      const r = await bookingApi("/ships", {
        method: "POST",
        body: JSON.stringify({ url }),
      });
      const names: string[] = Array.isArray(r.ships) ? r.ships.map(String) : [];
      if (names.length) {
        setShipList((m) => {
          const next = { ...m, [url]: names };
          save(LS.shipList, JSON.stringify(next));
          return next;
        });
      } else {
        setShipNote((m) => ({
          ...m,
          [url]: {
            kind: "empty",
            text: "이 예약처에서 배 목록을 찾지 못했어요. 배 이름은 직접 입력하세요.",
          },
        }));
      }
    } catch (e) {
      setShipNote((m) => ({
        ...m,
        [url]: {
          kind: "error",
          text: `배 목록을 불러오지 못했어요: ${e instanceof Error ? e.message : String(e)}`,
        },
      }));
    } finally {
      setShipLoading((m) => ({ ...m, [url]: false }));
    }
  }, []);
  // 고른 예약처의 배 목록은 처음 한 번 자동으로 가져온다
  const triedShips = useRef(new Set<string>());
  const selUrls = selSites.map((x) => x.url).join("|");
  useEffect(() => {
    for (const u of selUrls.split("|").filter(Boolean)) {
      if (triedShips.current.has(u)) continue;
      triedShips.current.add(u);
      void fetchShips(u);
    }
  }, [selUrls, fetchShips]);
  const chipShips = (s: Site): string[] =>
    shipList[s.url]?.length
      ? shipList[s.url]!
      : s.id === "mscu"
        ? KNOWN_SHIPS
        : (s.ships ?? []);
  const shipsOf = (s: Site) => shipsSel[s.id] ?? [];
  const setShipsOf = (s: Site, v: string[]) =>
    setShipsSel((m) => ({ ...m, [s.id]: v }));
  const toggleShip = (s: Site, n: string) =>
    setShipsOf(
      s,
      shipsOf(s).includes(n) ? shipsOf(s).filter((x) => x !== n) : [...shipsOf(s), n],
    );
  const addShip = (s: Site, n: string) => {
    if (!shipsOf(s).includes(n)) setShipsOf(s, [...shipsOf(s), n]);
  };

  // ── 날짜·예약자 ──
  const datesOf = (s: Site): string[] => [...(siteDates[s.id] ?? dates)].sort();
  const allDates = [...new Set(selSites.flatMap(datesOf))].sort();
  const bookerFor = (d: string) => ({
    name: dateBooker[d]?.name.trim() || name.trim(),
    phone: dateBooker[d]?.phone.trim() || phone.trim(),
  });
  const targets: Target[] = selSites.map((site) => {
    const days = datesOf(site);
    const bookers: Target["bookers"] = {};
    for (const d of days) bookers[d.replace(/-/g, "")] = bookerFor(d);
    return { site, days, ships: shipsOf(site), bookers };
  });
  const jobCount = targets.reduce((a, t) => a + t.days.length, 0);
  const activeJobs = jobs.filter(isActive);
  const openAtIso = openAt ? `${openAt.slice(0, 16)}:00+09:00` : "";
  const openAtPast =
    startMode === "at" && openAtIso
      ? new Date(openAtIso).getTime() < Date.now()
      : false;

  // ── 시작 전에 빠진 것 찾기 (버튼을 막고 이유를 보여 준다) ──
  const problems: string[] = [];
  if (!selSites.length) {
    problems.push("예약처를 골라 주세요");
  } else {
    const noDate = selSites.filter((s) => datesOf(s).length === 0);
    if (noDate.length)
      problems.push(
        selSites.length > 1 && noDate.length < selSites.length
          ? `${noDate[0]!.label}: 날짜를 골라 주세요`
          : "출조 날짜를 골라 주세요",
      );
  }
  if (!name.trim()) problems.push("예약자 이름을 입력해 주세요");
  else if (!validPhone(phone))
    problems.push("휴대폰 번호를 확인해 주세요 (숫자 10~11자리)");
  for (const d of allDates) {
    const o = dateBooker[d];
    if (o?.phone.trim() && !validPhone(o.phone))
      problems.push(`${fmtDate(d)} 예약자 휴대폰 번호를 확인해 주세요`);
  }
  if (startMode === "at" && !openAt) problems.push("오픈 시각을 입력해 주세요");
  if (hasSunsang && (!envOk || useOwn) && sunsangPw && !sunsangId.trim())
    problems.push("선상24 이메일(아이디)을 입력해 주세요");
  if (jobCount > 0 && activeJobs.length + jobCount > MAX_ACTIVE)
    problems.push(
      `동시에 ${MAX_ACTIVE}개까지만 진행할 수 있어요 (진행 중 ${activeJobs.length}개 + 새 작업 ${jobCount}개)`,
    );

  // 실제 모드일 때: 같은 예약처·날짜로 이미 접수했거나 진행 중인 작업이 있는지
  const dupes: string[] = [];
  if (realMode) {
    for (const t of targets)
      for (const d of t.days) {
        const mmdd = d.slice(5).replace("-", "/");
        const hit = jobs.find((j) => {
          const p = parseSummary(j.summary);
          if (!p || !p.real || p.host !== hostOf(t.site.url)) return false;
          if (`${p.mm}/${p.dd}` !== mmdd) return false;
          if (isActive(j)) return true;
          const st = j.result?.submit?.state;
          return j.status === "done" && (st === "success" || st === "unknown");
        });
        if (hit) {
          const st = hit.result?.submit?.state;
          dupes.push(
            `${fmtDate(d)} ${t.site.label} — ${
              isActive(hit) ? "진행 중" : st === "success" ? "접수됨" : "결과 확인 필요"
            }`,
          );
        }
      }
  }

  // ── 시작 ──
  function onStartClick() {
    setError("");
    if (problems.length) return setError(problems[0]!);
    if (realMode) setConfirmOpen(true);
    else void launch();
  }
  async function launch() {
    setError("");
    if (problems.length) return setError(problems[0]!);
    setBusy(true);
    save(LS.name, name.trim());
    save(LS.phone, phone.trim());
    save(LS.people, String(people));
    if (hasSunsang && sunsangId.trim() && (!envOk || useOwn))
      save(LS.sunsangId, sunsangId.trim());
    save(LS.sel, JSON.stringify(sel));
    if (sel[0]) save(LS.lastSite, sel[0]);
    for (const t of targets) save(shipsKey(t.site.id), JSON.stringify(t.ships));
    const seats = preferred
      .split(/[,\s]+/)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    const own = !envOk || useOwn;
    let started = 0;
    const failed: string[] = [];
    // 예약처마다 요청을 하나씩 보낸다 (한 곳이 실패해도 나머지는 계속 시작)
    for (const t of targets) {
      const first = t.bookers[t.days[0]!.replace(/-/g, "")]!;
      try {
        await bookingApi("/jobs", {
          method: "POST",
          body: JSON.stringify({
            baseUrl: t.site.url,
            dates: t.days.map((d) => d.replace(/-/g, "")),
            stopOthersOnSuccess: stopOthers && t.days.length > 1,
            ships: t.ships.map((n) => ({ name: n })),
            people,
            seatMode,
            preferredSeats: seats,
            sternSide,
            name: first.name,
            phone: first.phone,
            bookers: t.bookers,
            openAt: startMode === "at" && openAtIso ? openAtIso : undefined, // 한국 시간 기준
            submit: realMode, // true 일 때만 실제로 제출
            ...(isSunsang(t.site.url)
              ? {
                  sunsangLoginId: own ? sunsangId.trim() || undefined : undefined,
                  sunsangLoginPassword: own ? sunsangPw || undefined : undefined,
                }
              : {}),
          }),
        });
        started += t.days.length;
      } catch (e) {
        failed.push(
          `${t.site.label}: ${e instanceof Error ? e.message : "시작하지 못했습니다"}`,
        );
      }
    }
    await refresh();
    setBusy(false);
    if (started) {
      setNotice(
        failed.length
          ? {
              tone: "wait",
              text: `작업 ${started}개를 시작했어요. 다만 ${failed.join(" / ")}`,
            }
          : {
              tone: "ok",
              text: `작업 ${started}개를 시작했어요. 아래에서 진행 상황을 볼 수 있어요.`,
            },
      );
      setTab("jobs");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      setError(failed.join(" / ") || "시작하지 못했어요");
    }
  }

  async function stop(j: Job) {
    const real = parseSummary(j.summary)?.real ?? j.result?.dryRun === false;
    if (real && !window.confirm("이 작업을 중지할까요? 예약이 열려도 접수하지 않아요."))
      return;
    try {
      await bookingApi(`/jobs/${j.id}/stop`, { method: "POST" });
      await refresh();
    } catch (e) {
      setNotice({
        tone: "bad",
        text: e instanceof Error ? e.message : "중지하지 못했습니다",
      });
    }
  }

  async function testLogin() {
    const own = !envOk || useOwn;
    if (own && (!sunsangId.trim() || !sunsangPw)) {
      setLoginTest({ state: "fail", msg: "이메일과 비밀번호를 모두 입력해 주세요" });
      return;
    }
    setLoginTest({ state: "busy", msg: "" });
    try {
      const r = await bookingApi("/sunsang-login-test", {
        method: "POST",
        body: JSON.stringify(
          own ? { id: sunsangId.trim(), password: sunsangPw } : {},
        ),
      });
      setLoginTest(
        r.ok
          ? { state: "ok", msg: "" }
          : { state: "fail", msg: String(r.error || "로그인하지 못했어요") },
      );
    } catch (e) {
      setLoginTest({
        state: "fail",
        msg: e instanceof Error ? e.message : "로그인 테스트를 하지 못했어요",
      });
    }
  }

  // 끝난 작업 목록 정리 (이 기기 화면에서만 숨긴다)
  const visibleJobs = jobs
    .filter((j) => !dismissed.includes(j.id))
    .sort((a, b) => b.createdAt - a.createdAt);
  const runningList = visibleJobs.filter(isActive);
  const finishedList = visibleJobs.filter((j) => !isActive(j));
  function clearFinished() {
    const next = [
      ...new Set([...dismissed, ...finishedList.map((j) => j.id)]),
    ].filter((id) => jobs.some((j) => j.id === id));
    setDismissed(next);
    save(LS.dismissed, JSON.stringify(next));
  }
  const goTab = (t: "new" | "jobs") => {
    setTab(t);
    if (t === "new") setNotice(null);
  };

  // 날짜별 예약자 칸 수정 / 하단 막대의 한 줄 요약
  const setDateBookerField = (d: string, key: "name" | "phone", v: string) =>
    setDateBooker((m) => {
      const cur = m[d] ?? { name: "", phone: "" };
      return { ...m, [d]: { ...cur, [key]: v } };
    });
  const startText =
    startMode === "at" && openAt
      ? `${openAt.slice(5, 10).replace("-", "/")} ${openAt.slice(11, 16)} 오픈`
      : "지금 바로";
  const summaryText = `${
    selSites.length === 1 ? selSites[0]!.label : `예약처 ${selSites.length}곳`
  } · 날짜 ${allDates.length}개 · ${people}명 · ${startText}${
    jobCount > 1 ? ` · 작업 ${jobCount}개` : ""
  }`;

  return (
    <main
      className={tab === "new" ? "pb-52 sm:pb-12" : "pb-28 sm:pb-12"}
      data-testid="page-auto-booking"
    >
      <section className="mx-auto max-w-2xl px-4 pb-4 pt-5 sm:px-6 sm:pt-8">
        <button
          type="button"
          onClick={onBack}
          className="mb-3 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
          data-testid="button-booking-back"
        >
          <ArrowLeft size={15} /> 돌아가기
        </button>
        <div className="flex items-center gap-2">
          <Ship size={20} className="text-primary" />
          <h1 className="font-serif text-2xl font-bold tracking-tight">
            자동 예약
          </h1>
        </div>
        <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
          예약이 열리면 빈 배를 찾아 대신 신청해 드려요. 처음에는 <b>테스트</b>로
          먼저 해 보세요.
        </p>

        {(home !== null || relayOk === false) && (
          <div className="mt-3 space-y-1.5" data-testid="text-home-status">
            {home === true && (
              <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                집 PC 연결됨 · 더피싱 같은 막힌 사이트도 예약할 수 있어요
              </p>
            )}
            {home === false && (
              <p className={`rounded-lg border p-2.5 text-xs ${BOX.wait}`}>
                집 PC가 꺼져 있어요. 더피싱 같은 막힌 사이트는 집 PC를 켜야
                예약돼요. (start.bat 실행)
              </p>
            )}
            {relayOk === false && (
              <p className={`rounded-lg border p-2.5 text-xs ${BOX.wait}`}>
                닷홈 중계기 설정(BOOKING_RELAY_URL, BOOKING_RELAY_TOKEN)이 없어
                서버가 직접 요청해요. 해외 서버에서는 막힐 수 있어요.
              </p>
            )}
          </div>
        )}

        <div
          className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 text-sm font-semibold"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "new"}
            onClick={() => goTab("new")}
            className={`h-10 rounded-lg transition ${tab === "new" ? "bg-background shadow-sm" : "text-muted-foreground"}`}
            data-testid="tab-booking-new"
          >
            새 예약
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "jobs"}
            onClick={() => goTab("jobs")}
            className={`flex h-10 items-center justify-center gap-1.5 rounded-lg transition ${tab === "jobs" ? "bg-background shadow-sm" : "text-muted-foreground"}`}
            data-testid="tab-booking-jobs"
          >
            진행 현황
            {activeJobs.length > 0 ? (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
                {activeJobs.length}
              </span>
            ) : visibleJobs.length > 0 ? (
              <span className="text-xs font-medium">({visibleJobs.length})</span>
            ) : null}
          </button>
        </div>

        {tab === "new" ? (
          <div className="mt-4 space-y-3" data-testid="panel-booking-new">
            {activeJobs.length > 0 && (
              <button
                type="button"
                onClick={() => goTab("jobs")}
                className={`w-full rounded-xl border p-3 text-left text-sm ${BOX.info}`}
                data-testid="banner-active-jobs"
              >
                진행 중인 작업이 <b>{activeJobs.length}개</b> 있어요 · 눌러서
                현황 보기
              </button>
            )}

            {/* ① 예약처 */}
            <Step
              n={1}
              title="어디서 예약할까요?"
              hint="여러 곳을 고르면 곳마다 따로 진행해요"
              done={selSites.length > 0}
              testId="step-sites"
              right={
                <button
                  type="button"
                  onClick={() => setEditSites((v) => !v)}
                  className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-muted-foreground hover:bg-muted"
                  data-testid="button-edit-sites"
                >
                  <Pencil size={12} />
                  {editSites ? "완료" : "편집"}
                </button>
              }
            >
              <div className="flex flex-wrap gap-2">
                {allSites.map((x) => {
                  const on = sel.includes(x.id);
                  return (
                    <span key={x.id} className="inline-flex items-stretch">
                      <button
                        type="button"
                        aria-pressed={on}
                        disabled={editSites}
                        onClick={() => toggleSite(x.id)}
                        className={`${chipCls(on)} ${editSites ? "rounded-r-none" : ""}`}
                        data-testid={`chip-site-${x.id}`}
                      >
                        {on && <Check size={14} strokeWidth={3} />}
                        {x.label}
                      </button>
                      {editSites && (
                        <button
                          type="button"
                          onClick={() => removeSite(x)}
                          aria-label={`${x.label} 지우기`}
                          className="flex items-center rounded-r-full border border-l-0 border-input bg-background px-2.5 text-red-600"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </span>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="inline-flex items-center gap-1 rounded-full border border-dashed border-input px-3.5 py-2 text-sm font-semibold text-muted-foreground hover:bg-muted"
                  data-testid="button-add-site"
                >
                  <Plus size={14} />
                  주소로 추가
                </button>
              </div>
              {editSites && hidden.length > 0 && (
                <button
                  type="button"
                  className="mt-2 block text-xs text-muted-foreground underline"
                  onClick={() => {
                    setHidden([]);
                    save(LS.hidden, "[]");
                  }}
                >
                  지운 기본 예약처 되돌리기 ({hidden.length})
                </button>
              )}
              {adding && (
                <div
                  className="mt-3 space-y-2 rounded-xl border bg-muted/40 p-3"
                  data-testid="form-add-site"
                >
                  <div className="text-sm font-bold">예약처 주소로 추가</div>
                  <input
                    className={inputCls}
                    inputMode="url"
                    autoFocus
                    placeholder="주소 (예: http://xxx.thefishing.kr)"
                    value={newUrl}
                    onChange={(e) => {
                      setNewUrl(e.target.value);
                      setAddErr("");
                    }}
                    data-testid="input-site-url"
                  />
                  <input
                    className={inputCls}
                    placeholder="이름 (선택 · 비우면 주소로 표시)"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                  {addErr && <p className="text-xs text-red-600">{addErr}</p>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={addSite}
                      className="h-10 flex-1 rounded-lg bg-primary text-sm font-bold text-primary-foreground"
                      data-testid="button-site-add-confirm"
                    >
                      추가하고 선택
                    </button>
                    <button
                      type="button"
                      onClick={closeAdd}
                      className="h-10 rounded-lg border px-4 text-sm font-semibold"
                    >
                      취소
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    더피싱(…thefishing.kr)·선상24(…sunsang24.com)·미스쿠낚시
                    주소를 넣으면 돼요. 이 기기 브라우저에 저장돼요.
                  </p>
                </div>
              )}
              {selSites.length > 1 && (
                <p className="mt-3 rounded-lg bg-muted p-2.5 text-xs leading-5 text-muted-foreground">
                  {selSites.length}곳을 동시에 진행해요. 같은 날짜가 두 곳에서
                  모두 잡히면 둘 다 접수될 수 있어요.
                </p>
              )}
              {hasSunsang && (
                <SunsangCard
                  envOk={envOk}
                  envId={envId}
                  useOwn={useOwn}
                  onUseOwn={setUseOwn}
                  id={sunsangId}
                  onId={setSunsangId}
                  pw={sunsangPw}
                  onPw={setSunsangPw}
                  test={loginTest}
                  onTest={() => void testLogin()}
                />
              )}
            </Step>

            {/* ② 날짜 */}
            <Step
              n={2}
              title="언제 가세요?"
              hint="여러 날짜를 고르면 날짜마다 따로 진행해요 (최대 10개)"
              done={
                selSites.length > 0 &&
                selSites.every((s) => datesOf(s).length > 0)
              }
              testId="step-dates"
            >
              <DateMultiPicker
                value={dates}
                onChange={setDates}
                title="출조 날짜"
                testId="button-booking-dates"
              />
              {dates.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {dates.map((d) => (
                    <span
                      key={d}
                      className="flex items-center gap-1 rounded-full bg-muted py-1 pl-3 pr-1.5 text-sm font-semibold"
                    >
                      {fmtDate(d)}
                      <button
                        type="button"
                        onClick={() =>
                          setDates((x) => x.filter((v) => v !== d))
                        }
                        aria-label={`${fmtDate(d)} 빼기`}
                        className="rounded-full p-1 text-muted-foreground hover:bg-background"
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {selSites.some((s) => datesOf(s).length > 1) && (
                <label className="mt-3 flex items-start gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4"
                    checked={stopOthers}
                    onChange={(e) => setStopOthers(e.target.checked)}
                    data-testid="check-stop-others"
                  />
                  <span>
                    한 날짜가 잡히면 나머지 날짜는 자동으로 멈추기
                    <span className="block text-xs text-muted-foreground">
                      여러 날짜 중 하루만 가면 될 때 켜세요
                      {selSites.length > 1
                        ? " (예약처마다 따로 적용돼요)"
                        : ""}
                    </span>
                  </span>
                </label>
              )}
            </Step>

            {/* ③ 인원·예약자 */}
            <Step
              n={3}
              title="누가 몇 명 가세요?"
              done={Boolean(name.trim()) && validPhone(phone)}
              testId="step-booker"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-semibold">인원</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPeople((n) => Math.max(1, n - 1))}
                    disabled={people <= 1}
                    aria-label="한 명 줄이기"
                    className="flex h-11 w-11 items-center justify-center rounded-full border bg-background disabled:opacity-40"
                    data-testid="button-people-minus"
                  >
                    <Minus size={16} />
                  </button>
                  <span
                    className="w-14 text-center text-lg font-bold tabular-nums"
                    data-testid="text-people"
                  >
                    {people}명
                  </span>
                  <button
                    type="button"
                    onClick={() => setPeople((n) => Math.min(20, n + 1))}
                    disabled={people >= 20}
                    aria-label="한 명 늘리기"
                    className="flex h-11 w-11 items-center justify-center rounded-full border bg-background disabled:opacity-40"
                    data-testid="button-people-plus"
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="ab-name"
                    className="mb-1 block text-xs font-semibold text-muted-foreground"
                  >
                    예약자 이름
                  </label>
                  <input
                    id="ab-name"
                    className={inputCls}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    data-testid="input-booker-name"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ab-phone"
                    className="mb-1 block text-xs font-semibold text-muted-foreground"
                  >
                    휴대폰 번호
                  </label>
                  <input
                    id="ab-phone"
                    className={inputCls}
                    inputMode="tel"
                    placeholder="010-1234-5678"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    onBlur={() => {
                      setPhone((p) => formatPhone(p.trim()));
                      setPhoneTouched(true);
                    }}
                    autoComplete="tel"
                    data-testid="input-booker-phone"
                  />
                </div>
              </div>
              {phoneTouched && phone.trim() && !validPhone(phone) && (
                <p className="mt-1.5 text-xs text-red-600">
                  휴대폰 번호는 숫자 10~11자리로 입력해 주세요
                </p>
              )}
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                이름·번호는 이 기기 브라우저에만 저장돼요.
                {allDates.length > 1
                  ? " 날짜마다 다른 사람으로 예약하려면 아래 고급 설정에서 바꾸세요."
                  : ""}
              </p>
            </Step>

            {/* ④ 배 */}
            <Step
              n={4}
              title="원하는 배가 있나요?"
              tag="선택"
              hint="누른 순서대로 우선순위예요. 안 고르면 열린 배 중 아무거나 잡아요"
              testId="step-ships"
            >
              {selSites.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  먼저 위에서 예약처를 골라 주세요
                </p>
              ) : (
                <div className="space-y-4">
                  {selSites.map((s) => {
                    const chips = chipShips(s);
                    const n = shipNote[s.url];
                    return (
                      <ShipPicker
                        key={s.id}
                        site={s}
                        chips={chips}
                        picked={shipsOf(s)}
                        loading={Boolean(shipLoading[s.url])}
                        note={
                          n && !(n.kind === "empty" && chips.length) ? n.text : ""
                        }
                        showTitle={selSites.length > 1}
                        onToggle={(x) => toggleShip(s, x)}
                        onAdd={(x) => addShip(s, x)}
                        onRefresh={() => void fetchShips(s.url)}
                      />
                    );
                  })}
                </div>
              )}
              <p className="mt-2.5 text-xs leading-5 text-muted-foreground">
                낚시 종류는 쭈꾸미 → 갑오징어(쭈갑) → 낙지 순으로 자동으로
                골라요.
              </p>
            </Step>

            {/* ⑤ 시작 시각 */}
            <Step n={5} title="언제부터 시도할까요?" done testId="step-start">
              <Seg<"now" | "at">
                value={startMode}
                onChange={setStartMode}
                options={[
                  { v: "now", label: "지금 바로" },
                  { v: "at", label: "오픈 시각에 맞춰" },
                ]}
                testId="seg-start-mode"
              />
              {startMode === "now" ? (
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  지금부터 열린 배를 찾기 시작해요 (최대 10분). 예약이 아직 안
                  열렸다면 오픈 시각을 지정하세요.
                </p>
              ) : (
                <div className="mt-3 space-y-1.5">
                  <label
                    htmlFor="ab-open"
                    className="block text-xs font-semibold text-muted-foreground"
                  >
                    예약이 열리는 시각 (한국 시간)
                  </label>
                  <input
                    id="ab-open"
                    type="datetime-local"
                    className={inputCls}
                    value={openAt}
                    onChange={(e) => setOpenAt(e.target.value)}
                    data-testid="input-open-at"
                  />
                  {openAtPast ? (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      이미 지난 시각이에요. 이대로면 지금 바로 시작해요.
                    </p>
                  ) : (
                    <p className="text-xs leading-5 text-muted-foreground">
                      오픈 직전까지 기다렸다가, 열리면 바로 자리를 찾아요.
                    </p>
                  )}
                </div>
              )}
            </Step>

            {/* 고급 설정 */}
            <section
              className="rounded-2xl border bg-card shadow-sm"
              data-testid="section-advanced"
            >
              <button
                type="button"
                onClick={() => setAdvOpen((v) => !v)}
                aria-expanded={advOpen}
                className="flex w-full items-center justify-between gap-2 p-4 text-left"
                data-testid="button-advanced"
              >
                <span>
                  <span className="block text-[15px] font-bold">고급 설정</span>
                  <span className="block text-xs text-muted-foreground">
                    좌석 · 날짜별 예약자 · 예약처별 날짜 (보통은 안 건드려도 돼요)
                  </span>
                </span>
                <ChevronDown
                  size={18}
                  className={`shrink-0 text-muted-foreground transition ${advOpen ? "rotate-180" : ""}`}
                />
              </button>
              {advOpen && (
                <div className="space-y-5 border-t p-4">
                  <div className="space-y-2">
                    <div className="text-sm font-bold">좌석</div>
                    <Seg<"auto" | "none">
                      value={seatMode}
                      onChange={setSeatMode}
                      options={[
                        { v: "auto", label: "자동으로 고르기" },
                        { v: "none", label: "고르지 않기" },
                      ]}
                      testId="seg-seat-mode"
                    />
                    <p className="text-xs leading-5 text-muted-foreground">
                      {seatMode === "auto"
                        ? "자리를 고를 수 있는 배면 선미(뒤쪽)부터 붙어 앉는 자리로 잡아요. 자리 선택이 없는 배는 그냥 넘어가요."
                        : "좌석을 고르지 않고 제출해요. 자리 선택이 필수인 배에서는 실패할 수 있어요."}
                    </p>
                    {seatMode === "auto" && (
                      <>
                        <input
                          className={inputCls}
                          placeholder="원하는 좌석 번호 (선택, 예: 10, 11)"
                          value={preferred}
                          onChange={(e) => setPreferred(e.target.value)}
                          data-testid="input-preferred-seats"
                        />
                        <div className="space-y-1.5">
                          <span className="block text-xs text-muted-foreground">
                            선미에서 같은 줄에 자리가 여럿이면 어느 쪽부터 잡을까요?
                          </span>
                          <Seg<"right" | "left">
                            value={sternSide}
                            onChange={setSternSide}
                            options={[
                              { v: "right", label: "오른쪽 먼저" },
                              { v: "left", label: "왼쪽 먼저" },
                            ]}
                            testId="seg-stern-side"
                          />
                        </div>
                      </>
                    )}
                  </div>

                  {allDates.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-sm font-bold">
                        날짜마다 다른 예약자
                      </div>
                      <p className="text-xs leading-5 text-muted-foreground">
                        비워 두면 위의 예약자로 예약해요. 일행이 날짜별로 다를
                        때만 채우세요.
                      </p>
                      {allDates.map((d) => {
                        const o = dateBooker[d] ?? { name: "", phone: "" };
                        return (
                          <div
                            key={d}
                            className="space-y-1.5 rounded-lg border p-2.5"
                          >
                            <div className="text-sm font-semibold">
                              {fmtDate(d)}
                            </div>
                            <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
                              <input
                                className={inputCls}
                                placeholder={name.trim() || "예약자 이름"}
                                value={o.name}
                                onChange={(e) =>
                                  setDateBookerField(d, "name", e.target.value)
                                }
                                autoComplete="off"
                              />
                              <input
                                className={inputCls}
                                inputMode="tel"
                                placeholder={phone.trim() || "휴대폰 번호"}
                                value={o.phone}
                                onChange={(e) =>
                                  setDateBookerField(d, "phone", e.target.value)
                                }
                                onBlur={() =>
                                  setDateBookerField(
                                    d,
                                    "phone",
                                    formatPhone(o.phone.trim()),
                                  )
                                }
                                autoComplete="off"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {selSites.length > 1 && (
                    <div className="space-y-2">
                      <div className="text-sm font-bold">
                        예약처마다 다른 날짜
                      </div>
                      <p className="text-xs leading-5 text-muted-foreground">
                        기본은 위에서 고른 날짜를 모든 예약처에 써요. 어떤 곳만
                        날짜가 다를 때 켜세요.
                      </p>
                      {selSites.map((s) => {
                        const own = siteDates[s.id];
                        return (
                          <div
                            key={s.id}
                            className="space-y-2 rounded-lg border p-2.5"
                          >
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                className="h-4 w-4"
                                checked={own !== undefined}
                                onChange={(e) =>
                                  setSiteDates((m) => {
                                    const n = { ...m };
                                    if (e.target.checked) n[s.id] = [...dates];
                                    else delete n[s.id];
                                    return n;
                                  })
                                }
                              />
                              <span>
                                <b>{s.label}</b>만 다른 날짜 쓰기
                              </span>
                            </label>
                            {own !== undefined && (
                              <>
                                <DateMultiPicker
                                  value={own}
                                  onChange={(v) =>
                                    setSiteDates((m) => ({ ...m, [s.id]: v }))
                                  }
                                  title={`${s.label} 출조 날짜`}
                                  testId={`button-site-dates-${s.id}`}
                                />
                                {own.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {own.map((d) => (
                                      <span
                                        key={d}
                                        className="flex items-center gap-1 rounded-full bg-muted py-1 pl-3 pr-1.5 text-sm font-semibold"
                                      >
                                        {fmtDate(d)}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setSiteDates((m) => ({
                                              ...m,
                                              [s.id]: (m[s.id] ?? []).filter(
                                                (v) => v !== d,
                                              ),
                                            }))
                                          }
                                          aria-label={`${fmtDate(d)} 빼기`}
                                          className="rounded-full p-1 text-muted-foreground hover:bg-background"
                                        >
                                          <X size={13} />
                                        </button>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="mt-4 space-y-4" data-testid="panel-booking-jobs">
            {notice && (
              <div
                className={`rounded-xl border p-3 text-sm ${BOX[notice.tone]}`}
                data-testid="notice-booking"
              >
                {notice.text}
              </div>
            )}
            {visibleJobs.length === 0 ? (
              <div className="rounded-2xl border border-dashed p-8 text-center">
                <p className="text-sm font-semibold">아직 시작한 작업이 없어요</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  새 예약을 시작하면 여기에 진행 상황이 보여요
                </p>
                <button
                  type="button"
                  onClick={() => goTab("new")}
                  className="mt-3 h-10 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground"
                >
                  새 예약 만들기
                </button>
              </div>
            ) : (
              <>
                {runningList.length > 0 && (
                  <div className="space-y-3">
                    <h2 className="text-sm font-bold">
                      진행 중 ({runningList.length})
                    </h2>
                    {runningList.map((j) => (
                      <JobCard
                        key={j.id}
                        job={j}
                        sites={[...BUILTIN_SITES, ...mySites]}
                        onStop={(x) => void stop(x)}
                      />
                    ))}
                  </div>
                )}
                {finishedList.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold">
                        끝난 작업 ({finishedList.length})
                      </h2>
                      <button
                        type="button"
                        onClick={clearFinished}
                        className="text-xs text-muted-foreground underline"
                        data-testid="button-clear-finished"
                      >
                        목록 지우기
                      </button>
                    </div>
                    {finishedList.map((j) => (
                      <JobCard
                        key={j.id}
                        job={j}
                        sites={[...BUILTIN_SITES, ...mySites]}
                        onStop={(x) => void stop(x)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === "new" && (
          <div
            className="fixed inset-x-0 bottom-[calc(3.25rem+env(safe-area-inset-bottom))] z-30 border-t border-border bg-card/95 backdrop-blur sm:sticky sm:inset-x-auto sm:bottom-0 sm:mt-4 sm:rounded-2xl sm:border sm:shadow-lg"
            data-testid="booking-action-bar"
          >
            <div className="mx-auto max-w-2xl space-y-2 px-4 py-2.5 sm:px-3">
              {error ? (
                <p
                  className={`max-h-24 overflow-auto rounded-lg border px-2.5 py-1.5 text-xs ${BOX.bad}`}
                  role="alert"
                  data-testid="text-booking-error"
                >
                  {error}
                </p>
              ) : problems.length > 0 ? (
                <p
                  className="text-xs font-semibold text-amber-700 dark:text-amber-300"
                  data-testid="text-booking-problem"
                >
                  {problems[0]}
                </p>
              ) : (
                <p
                  className="line-clamp-2 text-xs text-muted-foreground"
                  data-testid="text-booking-summary"
                >
                  {summaryText} ·{" "}
                  <span
                    className={realMode ? "font-bold text-red-600" : ""}
                  >
                    {realMode ? "잡히면 바로 접수" : "제출은 안 해요"}
                  </span>
                </p>
              )}
              <div className="flex items-center gap-2">
                <div
                  className="grid shrink-0 grid-cols-2 gap-0.5 rounded-xl bg-muted p-0.5 text-sm font-semibold"
                  role="group"
                  aria-label="진행 방식"
                >
                  <button
                    type="button"
                    aria-pressed={!realMode}
                    onClick={() => setRealMode(false)}
                    className={`h-10 rounded-[10px] px-3 transition ${!realMode ? "bg-background shadow-sm" : "text-muted-foreground"}`}
                    data-testid="button-mode-test"
                  >
                    테스트
                  </button>
                  <button
                    type="button"
                    aria-pressed={realMode}
                    onClick={() => setRealMode(true)}
                    className={`h-10 rounded-[10px] px-3 transition ${realMode ? "bg-red-600 text-white shadow-sm" : "text-muted-foreground"}`}
                    data-testid="button-mode-real"
                  >
                    실제
                  </button>
                </div>
                <button
                  type="button"
                  onClick={onStartClick}
                  disabled={busy || problems.length > 0}
                  className={`flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-bold transition disabled:opacity-50 ${realMode ? "bg-red-600 text-white" : "bg-primary text-primary-foreground"}`}
                  data-testid="button-booking-start"
                >
                  {busy ? (
                    <LoaderCircle size={16} className="animate-spin" />
                  ) : (
                    <Play size={16} />
                  )}
                  {realMode ? "실제 예약 시작" : "테스트 시작"}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent
          className="max-h-[85vh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl"
          data-testid="dialog-confirm-real"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>실제로 예약을 접수할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              자리를 잡으면 확인 없이 바로 접수돼요. 접수된 예약은 예약처의
              입금·취소 규정이 적용되고, 취소는 예약처에서 직접 해야 해요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3 text-sm">
            {targets.map((t) => (
              <div key={t.site.id} className="space-y-1 rounded-xl border p-3">
                <div className="font-bold">{t.site.label}</div>
                {t.days.map((d) => {
                  const b = t.bookers[d.replace(/-/g, "")];
                  return (
                    <div key={d} className="text-xs">
                      {fmtDate(d)} · {b?.name} {b?.phone}
                    </div>
                  );
                })}
                <div className="text-xs text-muted-foreground">
                  배: {t.ships.length ? t.ships.join(" > ") : "열린 배 아무거나"}
                </div>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              {people}명 ·{" "}
              {startMode === "at" && openAt
                ? `${openAt.replace("T", " ")} 부터`
                : "지금 바로 시작"}
              {targets.length > 1
                ? ` · 예약처 ${targets.length}곳이 각각 따로 접수돼요`
                : ""}
            </p>
            {dupes.length > 0 && (
              <div
                className={`space-y-1 rounded-xl border p-3 text-xs ${BOX.wait}`}
                data-testid="box-duplicate-warning"
              >
                <p className="font-bold">
                  같은 예약처·날짜로 이미 접수했거나 진행 중인 작업이 있어요
                </p>
                {dupes.map((x) => (
                  <p key={x}>· {x}</p>
                ))}
                <p>또 제출하면 중복 예약될 수 있어요.</p>
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              서버가 다시 시작되면(배포 직후 등) 대기 중인 작업이 사라져요. 오픈
              전에는 배포하지 마세요.
            </p>
          </div>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-white hover:bg-red-700"
              onClick={() => void launch()}
              data-testid="button-confirm-real"
            >
              {dupes.length ? "그래도 시작" : "실제 예약 시작"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
