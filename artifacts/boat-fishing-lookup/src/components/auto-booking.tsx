import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Download, LoaderCircle, Play, Plus, Square, X } from "lucide-react";
import { DateMultiPicker } from "./date-multi-picker";
import bookingSource from "../lib/booking.ts?raw";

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

type Job = {
  id: string;
  createdAt: number;
  status: "waiting" | "polling" | "submitting" | "done" | "failed" | "stopped";
  summary: string;
  log: string[];
  result?: BookingResult;
  error?: string;
};

type Site = {
  id: string;
  label: string;
  url: string;
  hint: string;
  seat: boolean;
  ships?: string[];
  custom?: boolean;
};

const BUILTIN_SITES: Site[] = [
  {
    id: "mscu",
    label: "삼길포 CU 만석낚시",
    url: "http://www.mscufishing.com",
    hint: "자리 지정 선사 · 배 이름으로 선택",
    seat: true,
  },
  {
    id: "daebak",
    label: "뉴항구호",
    url: "https://daebak.sunsang24.com",
    hint: "자리 지정 선사 (선상24)",
    seat: true,
    ships: ["뉴항구호"],
  },
];

const LS_SITES = "autoBooking.sites";
const LS_HIDDEN = "autoBooking.hiddenSites";
const LS_SHIPLIST = "autoBooking.shipList";
const LS = {
  name: "autoBooking.name",
  phone: "autoBooking.phone",
  ships: "autoBooking.ships",
  sunsangId: "autoBooking.sunsangId",
};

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
    /* ignore */
  }
};

function loadSites(): Site[] {
  try {
    const v = JSON.parse(load(LS_SITES, "[]"));
    return Array.isArray(v)
      ? v
          .filter((x) => x && x.id && x.url)
          .map((x) => ({
            id: String(x.id),
            label: String(x.label || x.url),
            url: String(x.url),
            hint: x.seat ? "자리 지정 선사" : "자리 지정 없는 선사",
            seat: !!x.seat,
            custom: true,
          }))
      : [];
  } catch {
    return [];
  }
}

function loadHidden(): string[] {
  try {
    const v = JSON.parse(load(LS_HIDDEN, "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function loadShipList(): Record<string, string[]> {
  try {
    const v = JSON.parse(load(LS_SHIPLIST, "{}"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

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

const STATUS_LABEL: Record<Job["status"], string> = {
  waiting: "오픈 대기",
  polling: "배 찾는 중",
  submitting: "제출 중",
  done: "입력 준비 완료",
  failed: "실패",
  stopped: "중지됨",
};

const STATUS_STYLE: Record<Job["status"], string> = {
  waiting: "bg-amber-100 text-amber-800",
  polling: "bg-blue-100 text-blue-800",
  submitting: "bg-red-100 text-red-800",
  done: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
  stopped: "bg-muted text-muted-foreground",
};

function statusInfo(j: Job): { label: string; style: string } {
  const st = j.result?.submit?.state;
  if (j.status === "done" && st === "success")
    return { label: "예약 접수됨", style: "bg-emerald-100 text-emerald-800" };
  if (j.status === "done" && st === "unknown")
    return {
      label: "제출함 · 확인 필요",
      style: "bg-amber-100 text-amber-800",
    };
  return { label: STATUS_LABEL[j.status], style: STATUS_STYLE[j.status] };
}

type SiteCfg = {
  ships: string[];
  seatMode: "auto" | "none";
  preferred: string;
  same: boolean;
  name: string;
  phone: string;
  sameDates: boolean;
  dates: string[];
};

const shipsKey = (id: string) => `autoBooking.ships.${id}`;
const bookerKey = (id: string) => `autoBooking.booker.${id}`;

function defaultSiteCfg(s: Site): SiteCfg {
  let ships: string[] = [""];
  try {
    const raw =
      load(shipsKey(s.id)) ||
      (load("autoBooking.site", "mscu") === s.id ? load(LS.ships) : "");
    const v = JSON.parse(raw || "[]");
    if (Array.isArray(v) && v.length) ships = v.map(String);
  } catch {
    /* ignore */
  }
  let b = { same: true, name: "", phone: "" };
  try {
    const v = JSON.parse(load(bookerKey(s.id), "null"));
    if (v && typeof v === "object")
      b = {
        same: v.same !== false,
        name: String(v.name ?? ""),
        phone: String(v.phone ?? ""),
      };
  } catch {
    /* ignore */
  }
  return {
    ships,
    seatMode: s.seat ? "auto" : "none",
    preferred: "",
    sameDates: true,
    dates: [],
    ...b,
  };
}

function bookerFromPayload(p: string): string {
  try {
    const q = new URLSearchParams(p);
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
  return p
    .replace(/(BI_NAME=)[^&]*/, "$1***")
    .replace(/(BI_TEL2=)[^&]*/, "$1****")
    .replace(/(BI_TEL3=)[^&]*/, "$1****")
    .replace(/((?:^|&)name=)[^&]*/, "$1***")
    .replace(/((?:^|&)phone2=)[^&]*/, "$1****")
    .replace(/((?:^|&)phone3=)[^&]*/, "$1****");
}

export default function AutoBooking() {
  const [relayOk, setRelayOk] = useState<boolean | null>(null);
  const [sel, setSel] = useState<string[]>(() => {
    try {
      const v = JSON.parse(load("autoBooking.sel", "[]"));
      if (Array.isArray(v) && v.length) return v.map(String);
    } catch {
      /* ignore */
    }
    return [load("autoBooking.site", "mscu")];
  });
  const [mySites, setMySites] = useState<Site[]>(loadSites);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newSeat, setNewSeat] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [directUrl, setDirectUrl] = useState(() => load("autoBooking.directUrl"));
  const DIRECT: Site = {
    id: "direct",
    label: "직접 URL 입력",
    url: directUrl.trim(),
    hint: "더피싱·선상24 주소를 바로 입력해서 예약 (저장 안 해도 돼요)",
    seat: false,
  };
  const [hidden, setHidden] = useState<string[]>(loadHidden);
  const [shipList, setShipList] = useState<Record<string, string[]>>(loadShipList);
  const [shipLoading, setShipLoading] = useState<Record<string, boolean>>({});
  const [shipNote, setShipNote] = useState<Record<string, string>>({});
  const allSites = [
    ...BUILTIN_SITES.filter((x) => !hidden.includes(x.id)),
    ...mySites,
  ];
  const siteOf = (id: string): Site | undefined =>
    id === "direct" ? DIRECT : allSites.find((x) => x.id === id);
  const selSites = sel.map(siteOf).filter((x): x is Site => !!x);
  const toggleSite = (id: string) => {
    const next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    setSel(next);
    save("autoBooking.sel", JSON.stringify(next));
  };
  const [cfgMap, setCfgMap] = useState<Record<string, SiteCfg>>({});
  const cfgOf = (s: Site): SiteCfg => cfgMap[s.id] ?? defaultSiteCfg(s);
  const setCfg = (s: Site, v: Partial<SiteCfg>) =>
    setCfgMap((m) => ({
      ...m,
      [s.id]: { ...(m[s.id] ?? defaultSiteCfg(s)), ...v },
    }));
  const [dates, setDates] = useState<string[]>([]);
  const [stopOthers, setStopOthers] = useState(false);
  const [people, setPeople] = useState(2);
  const [sternSide, setSternSide] = useState<"right" | "left">("right");
  const [name, setName] = useState(() => load(LS.name));
  const [phone, setPhone] = useState(() => load(LS.phone));
  const [openAt, setOpenAt] = useState("");
  const [realMode, setRealMode] = useState(false);
  const [realOk, setRealOk] = useState(false);
  const [pendingRealConfirm, setPendingRealConfirm] = useState(false);
  const [bookerMap, setBookerMap] = useState<
    Record<string, { same: boolean; name: string; phone: string }>
  >({});
  const bookerOf = (s: Site, d: string) =>
    bookerMap[`${s.id}|${d}`] ?? { same: true, name: "", phone: "" };
  const setBooker = (
    s: Site,
    d: string,
    v: Partial<{ same: boolean; name: string; phone: string }>,
  ) =>
    setBookerMap((m) => ({
      ...m,
      [`${s.id}|${d}`]: { ...bookerOf(s, d), ...v },
    }));
  const datesOf = (s: Site): string[] =>
    [...(cfgOf(s).sameDates ? dates : cfgOf(s).dates)].sort();
  const allDates = [...new Set(selSites.flatMap(datesOf))].sort();
  const effectiveBookers = (s: Site) => {
    const base = { name: name.trim(), phone };
    const out: Record<string, { name: string; phone: string }> = {};
    datesOf(s).forEach((d) => {
      const b = bookerOf(s, d);
      out[d.replace(/-/g, "")] = b.same
        ? base
        : { name: b.name.trim(), phone: b.phone };
    });
    return out;
  };

  const [jobs, setJobs] = useState<Job[]>([]);
  const [home, setHome] = useState<boolean | null>(null);
  const [sunsangEnvConfigured, setSunsangEnvConfigured] = useState(false);
  const [sunsangId, setSunsangId] = useState(() => load(LS.sunsangId));
  const [sunsangPw, setSunsangPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showPayload, setShowPayload] = useState<Record<string, boolean>>({});
  const [copiedSource, setCopiedSource] = useState(false);

  const hasSunsang = selSites.some((x) => /sunsang24\.com/i.test(x.url));

  const downloadBookingFile = () => {
    const blob = new Blob([bookingSource], { type: "text/typescript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "booking.ts";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadAutoBookingFile = async () => {
    try {
      const res = await fetch("/api/booking/download/auto-booking.tsx");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const blob = new Blob([text], { type: "text/typescript;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "auto-booking.tsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("auto-booking.tsx 파일 다운로드에 실패했습니다.");
    }
  };

  const copyBookingSource = async () => {
    try {
      await navigator.clipboard.writeText(bookingSource);
      setCopiedSource(true);
      setTimeout(() => setCopiedSource(false), 2000);
    } catch {
      setError("클립보드 복사에 실패했습니다. 다운로드 버튼을 이용해 주세요.");
    }
  };

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(`/api/booking${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `오류 (${res.status})`);
    return body;
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await api("/status");
      setRelayOk(s.relay);
      setHome(s.home?.enabled ? Boolean(s.home.online) : null);
      setSunsangEnvConfigured(Boolean(s.sunsangEnvConfigured));
      const j = await api("/jobs");
      setJobs(j.jobs);
    } catch {
      /* ignore */
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 2500);
    return () => clearInterval(t);
  }, [refresh]);

  const fetchShips = useCallback(
    async (url: string) => {
      if (!url) return;
      setShipLoading((m) => ({ ...m, [url]: true }));
      setShipNote((m) => ({ ...m, [url]: "" }));
      try {
        const r = await api("/ships", {
          method: "POST",
          body: JSON.stringify({ url }),
        });
        const names: string[] = Array.isArray(r.ships)
          ? r.ships.map(String)
          : [];
        if (names.length) {
          setShipList((m) => {
            const next = { ...m, [url]: names };
            save(LS_SHIPLIST, JSON.stringify(next));
            return next;
          });
        } else {
          setShipNote((m) => ({
            ...m,
            [url]: "이 예약처에서 배 목록을 찾지 못했어요. 배 이름은 직접 입력하세요.",
          }));
        }
      } catch (e) {
        setShipNote((m) => ({
          ...m,
          [url]: `배 목록을 불러오지 못했어요: ${e instanceof Error ? e.message : String(e)}`,
        }));
      } finally {
        setShipLoading((m) => ({ ...m, [url]: false }));
      }
    },
    [api],
  );

  const triedShips = useRef(new Set<string>());
  const selUrls = selSites
    .filter((x) => x.id !== "direct")
    .map((x) => x.url)
    .filter(Boolean)
    .join("|");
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

  const setShip = (s: Site, i: number, v: string) =>
    setCfg(s, { ships: cfgOf(s).ships.map((x, k) => (k === i ? v : x)) });
  const addShip = (s: Site, v = "") => {
    const cur = cfgOf(s).ships;
    setCfg(s, {
      ships:
        cur.includes(v) && v
          ? cur
          : cur.length === 1 && !cur[0]
            ? [v]
            : [...cur, v],
    });
  };

  function validateTargets() {
    setError("");
    if (!selSites.length) {
      setError("예약처를 한 곳 이상 선택하세요");
      return null;
    }
    for (const s of selSites) {
      if (!datesOf(s).length) {
        setError(`${s.label}: 출조 날짜를 한 개 이상 추가하세요`);
        return null;
      }
    }
    const targets: {
      site: Site;
      cfg: SiteCfg;
      list: string[];
      days: string[];
      bookers: Record<string, { name: string; phone: string }>;
    }[] = [];
    for (const site of selSites) {
      if (!site.url) {
        setError(`${site.label}: 예약처 주소를 입력하세요`);
        return null;
      }
      const cfg = cfgOf(site);
      const bookers = effectiveBookers(site);
      for (const [d, b] of Object.entries(bookers)) {
        if (!b.name) {
          setError(`${site.label} ${d.slice(4, 6)}/${d.slice(6)} 예약자명을 입력하세요`);
          return null;
        }
        if (!b.phone.trim()) {
          setError(`${site.label} ${d.slice(4, 6)}/${d.slice(6)} 휴대폰 번호를 입력하세요`);
          return null;
        }
      }
      targets.push({
        site,
        cfg,
        list: cfg.ships.map((x) => x.trim()).filter(Boolean),
        days: datesOf(site),
        bookers,
      });
    }
    const running = jobs.filter((j) =>
      ["waiting", "polling", "submitting"].includes(j.status),
    ).length;
    const newJobs = targets.reduce((a, t) => a + t.days.length, 0);
    if (running + newJobs > 12) {
      setError(
        `동시에 진행할 수 있는 작업은 12개까지예요. (새 작업 ${newJobs}개, 현재 진행 중 ${running}개)`,
      );
      return null;
    }
    return targets;
  }

  async function executeStart(skipConfirm = false) {
    const targets = validateTargets();
    if (!targets) return;
    if (selSites.some((x) => x.id === "direct"))
      save("autoBooking.directUrl", directUrl);
    save(LS.name, name);
    save(LS.phone, phone);
    if (sunsangId.trim()) save(LS.sunsangId, sunsangId.trim());
    save("autoBooking.sel", JSON.stringify(sel));
    save("autoBooking.site", sel[0]);
    for (const t of targets) {
      save(shipsKey(t.site.id), JSON.stringify(t.list));
    }
    if (realMode && !skipConfirm) {
      if (!realOk) {
        setError("실제 제출을 시작하려면 아래 확인란에 체크해 주세요");
        return;
      }
      setPendingRealConfirm(true);
      return;
    }
    setPendingRealConfirm(false);
    setBusy(true);
    const failed: string[] = [];
    let started = 0;
    for (const t of targets) {
      const first = t.bookers[t.days[0].replace(/-/g, "")];
      const isSunsangSite = /sunsang24\.com/i.test(t.site.url);
      try {
        await api("/jobs", {
          method: "POST",
          body: JSON.stringify({
            baseUrl: t.site.url,
            dates: t.days.map((d) => d.replace(/-/g, "")),
            stopOthersOnSuccess: stopOthers && t.days.length > 1,
            ships: t.list.map((n) => ({ name: n })),
            people,
            seatMode: t.cfg.seatMode,
            preferredSeats: t.cfg.preferred
              .split(/[,\s]+/)
              .map(Number)
              .filter((n) => Number.isInteger(n) && n > 0),
            sternSide,
            name: first.name,
            phone: first.phone,
            bookers: t.bookers,
            openAt: openAt ? `${openAt}:00+09:00` : undefined,
            submit: realMode,
            ...(isSunsangSite
              ? {
                  sunsangLoginId: sunsangId.trim() || undefined,
                  sunsangLoginPassword: sunsangPw || undefined,
                }
              : {}),
          }),
        });
        started++;
      } catch (e) {
        failed.push(
          `${t.site.label}: ${e instanceof Error ? e.message : "시작하지 못했습니다"}`,
        );
      }
    }
    if (failed.length)
      setError(
        `${started ? `${started}곳은 시작했고, ` : ""}${failed.length}곳은 시작하지 못했어요 — ${failed.join(" / ")}`,
      );
    if (started) setRealOk(false);
    await refresh();
    setBusy(false);
  }

  async function stop(id: string) {
    try {
      await api(`/jobs/${id}/stop`, { method: "POST" });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "중지하지 못했습니다");
    }
  }

  const input = "h-10 w-full rounded-lg border border-input bg-card px-3 text-sm";
  const label = "mb-1 block text-xs font-medium text-muted-foreground";

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-semibold">선상낚시 자동 예약</h1>
          {realMode ? (
            <span className="rounded-md bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
              실제 제출 모드
            </span>
          ) : (
            <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
              테스트 모드 · 제출 안 함
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => void copyBookingSource()}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
          >
            {copiedSource ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
            {copiedSource ? "복사됨" : "코드 복사"}
          </button>
          <button
            type="button"
            onClick={downloadBookingFile}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-accent"
          >
            <Download size={14} />
            booking.ts
          </button>
          <button
            type="button"
            onClick={() => void downloadAutoBookingFile()}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-accent"
          >
            <Download size={14} />
            auto-booking.tsx
          </button>
        </div>
      </div>

      {home !== null && (
        <p
          className={`rounded-lg border p-3 text-xs ${home ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}
          data-testid="text-home-status"
        >
          {home
            ? "집 PC 연결됨 · 더피싱 같은 막힌 사이트도 예약할 수 있어요."
            : "집 PC가 꺼져 있어요. 더피싱 같은 막힌 사이트는 집 PC를 켜야 예약돼요. (start.bat 실행)"}
        </p>
      )}

      {relayOk === false && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          중계기 설정이 없어 서버에서 직접 요청합니다. 해외 서버 IP가 차단된 예약처는 중계기를 연결해 주세요.
        </p>
      )}

      <section className="space-y-4 rounded-xl border border-border bg-card p-4 shadow-sm">
        <div>
          <label className={label}>
            예약처 (여러 곳을 골라 동시에 진행할 수 있어요)
          </label>
          <div className="space-y-1.5">
            {[...allSites, DIRECT].map((x) => {
              const on = sel.includes(x.id);
              return (
                <div
                  key={x.id}
                  className={`rounded-lg border p-2.5 ${on ? "border-primary bg-primary/5" : "border-border"}`}
                >
                  <div className="flex items-start gap-2">
                    <label className="flex min-w-0 flex-1 items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={on}
                        onChange={() => toggleSite(x.id)}
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">{x.label}</span>
                        <span className="block break-all text-[11px] text-muted-foreground">
                          {x.hint}
                          {x.url ? ` · ${x.url}` : ""}
                        </span>
                      </span>
                    </label>
                    {x.id !== "direct" &&
                      (confirmDeleteId === x.id ? (
                        <div className="flex shrink-0 items-center gap-1 text-[11px]">
                          <button
                            type="button"
                            className="font-semibold text-red-600 underline"
                            onClick={() => {
                              if (x.custom) {
                                const next = mySites.filter((y) => y.id !== x.id);
                                setMySites(next);
                                save(LS_SITES, JSON.stringify(next));
                              } else {
                                const nextHidden = [...new Set([...hidden, x.id])];
                                setHidden(nextHidden);
                                save(LS_HIDDEN, JSON.stringify(nextHidden));
                              }
                              const nextSel = sel.filter((id) => id !== x.id);
                              setSel(nextSel);
                              save("autoBooking.sel", JSON.stringify(nextSel));
                              setConfirmDeleteId(null);
                            }}
                          >
                            확인
                          </button>
                          <button
                            type="button"
                            className="text-muted-foreground underline"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            취소
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="shrink-0 text-[11px] text-red-600 underline"
                          onClick={() => setConfirmDeleteId(x.id)}
                        >
                          삭제
                        </button>
                      ))}
                  </div>
                  {x.id === "direct" && on && (
                    <div className="mt-2 space-y-2">
                      <input
                        className={input}
                        placeholder="예약처 주소 (예: http://spdman7.thefishing.kr 또는 https://xxx.sunsang24.com)"
                        value={directUrl}
                        onChange={(e) => {
                          setDirectUrl(e.target.value);
                          save("autoBooking.directUrl", e.target.value);
                        }}
                      />
                      <button
                        type="button"
                        className="text-[11px] underline"
                        onClick={() => {
                          setNewUrl(directUrl);
                          setNewSeat(cfgOf(DIRECT).seatMode === "auto");
                          setAdding(true);
                        }}
                      >
                        이 주소를 예약처 목록에 저장
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {hidden.length > 0 && (
            <button
              type="button"
              className="mt-2 block text-[11px] text-muted-foreground underline"
              onClick={() => {
                setHidden([]);
                save(LS_HIDDEN, "[]");
              }}
            >
              삭제한 기본 예약처 되돌리기 ({hidden.length})
            </button>
          )}
          <button
            type="button"
            className="mt-2 flex items-center gap-1 text-xs underline"
            onClick={() => setAdding(true)}
          >
            <Plus size={12} />
            예약처 추가
          </button>
          {adding && (
            <div className="mt-2 space-y-2 rounded-lg border p-3">
              <input
                className={input}
                placeholder="예약처 이름 (예: 씨빙이호)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                className={input}
                placeholder="주소 (예: http://spdman7.thefishing.kr 또는 https://xxx.sunsang24.com)"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
              />
              <select
                className={input}
                value={newSeat ? "seat" : "free"}
                onChange={(e) => setNewSeat(e.target.value === "seat")}
              >
                <option value="free">자리 지정 없는 선사</option>
                <option value="seat">자리 지정 선사</option>
              </select>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="flex-1 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground"
                  onClick={() => {
                    let url = newUrl.trim();
                    if (!url) return setError("예약처 주소를 입력하세요");
                    if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
                    try {
                      url = new URL(url).origin;
                    } catch {
                      return setError("예약처 주소가 올바르지 않습니다");
                    }
                    const id = `u${Date.now()}`;
                    const next = [
                      ...mySites,
                      {
                        id,
                        label: newName.trim() || new URL(url).hostname,
                        url,
                        hint: newSeat ? "자리 지정 선사" : "자리 지정 없는 선사",
                        seat: newSeat,
                        custom: true,
                      },
                    ];
                    setMySites(next);
                    save(LS_SITES, JSON.stringify(next));
                    const nextSel = [...sel.filter((v) => v !== "direct"), id];
                    setSel(nextSel);
                    save("autoBooking.sel", JSON.stringify(nextSel));
                    setAdding(false);
                    setNewName("");
                    setNewUrl("");
                    setError("");
                  }}
                >
                  추가
                </button>
                <button
                  type="button"
                  className="rounded-lg border px-3 py-2 text-sm"
                  onClick={() => setAdding(false)}
                >
                  취소
                </button>
              </div>
            </div>
          )}
        </div>

        <div>
          <label className={label}>
            {selSites.length > 1 ? "공통 출조 날짜" : "출조 날짜"} (최대 10개)
          </label>
          <DateMultiPicker
            value={dates}
            onChange={setDates}
            title="출조 날짜"
            testId="button-booking-dates"
          />
          {dates.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {dates.map((d) => (
                <span
                  key={d}
                  className="flex items-center gap-1 rounded-md bg-muted px-2.5 py-1 text-xs"
                >
                  {d.slice(5).replace("-", "/")}
                  <button
                    type="button"
                    onClick={() => setDates((x) => x.filter((v) => v !== d))}
                    aria-label="날짜 삭제"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {selSites.some((s) => datesOf(s).length > 1) && (
            <label className="mt-2 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={stopOthers}
                onChange={(e) => setStopOthers(e.target.checked)}
              />
              한 날짜가 준비되면 나머지 날짜는 중지
            </label>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label}>인원 (모든 예약처 공통)</label>
            <select
              className={input}
              value={people}
              onChange={(e) => setPeople(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}명
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>선미 같은 줄이면 (자리 지정 선사)</label>
            <select
              className={input}
              value={sternSide}
              onChange={(e) => setSternSide(e.target.value as "right" | "left")}
            >
              <option value="right">오른쪽 먼저</option>
              <option value="left">왼쪽 먼저</option>
            </select>
          </div>
        </div>

        <div>
          <label className={label}>낚시 종류</label>
          <p className="rounded-lg bg-muted px-3 py-2 text-sm leading-6">
            쭈꾸미 · 갑오징어 · 쭈갑 · 낙지 · 낚지 · 왕낚지
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label}>
              {selSites.length > 1 ? "공통 예약자명" : "예약자명"}
            </label>
            <input
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
            />
          </div>
          <div>
            <label className={label}>
              {selSites.length > 1 ? "공통 휴대폰 번호" : "휴대폰 번호"}
            </label>
            <input
              className={input}
              inputMode="tel"
              placeholder="010-1234-5678"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              autoComplete="tel"
            />
          </div>
        </div>

        {hasSunsang && (
          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
            <div className="text-xs font-semibold">
              선상24 로그인 정보 (로그인이 필요한 선사용)
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className={label}>선상24 이메일</label>
                <input
                  type="email"
                  className={input}
                  placeholder="example@email.com"
                  value={sunsangId}
                  onChange={(e) => setSunsangId(e.target.value)}
                  autoComplete="username"
                />
              </div>
              <div>
                <label className={label}>선상24 비밀번호</label>
                <input
                  type="password"
                  className={input}
                  placeholder={sunsangEnvConfigured ? "비워두면 서버 설정 사용" : "비밀번호 입력"}
                  value={sunsangPw}
                  onChange={(e) => setSunsangPw(e.target.value)}
                  autoComplete="current-password"
                />
              </div>
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {sunsangEnvConfigured
                ? "서버 환경변수(SUNSANG24_ID / SUNSANG24_PASSWORD)가 설정되어 있어 비워 두면 자동으로 로그인합니다."
                : "로그인이 필수인 선상24 선사만 입력하면 됩니다. 카카오 간편로그인 전용 계정은 이메일 로그인 비밀번호 설정이 필요하며, 비밀번호는 브라우저에 저장되지 않습니다."}
            </p>
          </div>
        )}

        {selSites.map((x, idx) => {
          const c = cfgOf(x);
          return (
            <div
              key={x.id}
              className="space-y-3 rounded-lg border-2 border-primary/30 p-3"
            >
              <div className="text-sm font-semibold">
                {selSites.length > 1 ? `${idx + 1}. ` : ""}
                {x.label} 설정
              </div>

              {selSites.length > 1 && (
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={c.sameDates}
                      onChange={(e) =>
                        setCfg(x, {
                          sameDates: e.target.checked,
                          ...(!e.target.checked && c.dates.length === 0
                            ? { dates: [...dates] }
                            : {}),
                        })
                      }
                    />
                    공통 날짜 사용
                  </label>
                  {!c.sameDates && (
                    <div>
                      <label className={label}>이 예약처 출조 날짜</label>
                      <DateMultiPicker
                        value={c.dates}
                        onChange={(v) => setCfg(x, { dates: v })}
                        title={`${x.label} 출조 날짜`}
                      />
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className={label}>
                  배 (위에 있을수록 우선, 비워두면 열린 배 아무거나)
                </label>
                <div className="space-y-2">
                  {c.ships.map((sh, i) => (
                    <div key={i} className="flex gap-2">
                      <span className="flex h-10 w-6 items-center justify-center text-xs text-muted-foreground">
                        {i + 1}
                      </span>
                      <input
                        className={input}
                        placeholder="배 이름 (예: 씨빙이호)"
                        value={sh}
                        onChange={(e) => setShip(x, i, e.target.value)}
                      />
                      {c.ships.length > 1 && (
                        <button
                          type="button"
                          className="rounded-lg border px-2"
                          onClick={() =>
                            setCfg(x, {
                              ships: c.ships.filter((_, k) => k !== i),
                            })
                          }
                          aria-label="삭제"
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {chipShips(x).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => addShip(x, k)}
                      className="rounded-md border px-2.5 py-1 text-xs hover:bg-accent"
                    >
                      {k}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCfg(x, { ships: [...c.ships, ""] })}
                    className="flex items-center gap-1 rounded-md border border-dashed px-2.5 py-1 text-xs"
                  >
                    <Plus size={12} />
                    직접 추가
                  </button>
                </div>
                {x.url && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    {shipLoading[x.url] ? (
                      <span className="flex items-center gap-1">
                        <LoaderCircle size={11} className="animate-spin" />배
                        목록 불러오는 중…
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="underline"
                        onClick={() => void fetchShips(x.url)}
                      >
                        배 목록 새로고침
                      </button>
                    )}
                    {shipNote[x.url] && (
                      <span className="text-amber-700">{shipNote[x.url]}</span>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className={label}>좌석</label>
                <select
                  className={input}
                  value={c.seatMode}
                  onChange={(e) =>
                    setCfg(x, { seatMode: e.target.value as "auto" | "none" })
                  }
                >
                  <option value="auto">자리 지정 선사 (지정·선미 우선)</option>
                  <option value="none">자리 지정 없는 선사</option>
                </select>
                {c.seatMode === "auto" && (
                  <input
                    className={`${input} mt-2`}
                    placeholder="원하는 좌석 번호 (선택, 예: 10, 11)"
                    value={c.preferred}
                    onChange={(e) => setCfg(x, { preferred: e.target.value })}
                  />
                )}
              </div>

              {(selSites.length > 1 || datesOf(x).length > 1) &&
                datesOf(x).length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">
                      날짜별 예약자
                    </div>
                    {datesOf(x).map((d) => {
                      const b = bookerOf(x, d);
                      return (
                        <div key={d} className="space-y-2 rounded border p-2">
                          <label className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={b.same}
                              onChange={(e) =>
                                setBooker(x, d, { same: e.target.checked })
                              }
                            />
                            <b>{d.slice(5).replace("-", "/")}</b> 공통 예약자
                          </label>
                          {!b.same && (
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                className={input}
                                placeholder="예약자명"
                                value={b.name}
                                onChange={(e) =>
                                  setBooker(x, d, { name: e.target.value })
                                }
                              />
                              <input
                                className={input}
                                inputMode="tel"
                                placeholder="010-1234-5678"
                                value={b.phone}
                                onChange={(e) =>
                                  setBooker(x, d, { phone: e.target.value })
                                }
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
            </div>
          );
        })}

        <div>
          <label className={label}>
            오픈 시각 (한국 시간, 비워두면 지금 바로 시작)
          </label>
          <input
            type="datetime-local"
            className={input}
            value={openAt}
            onChange={(e) => setOpenAt(e.target.value)}
          />
        </div>

        {error && (
          <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm">
            <button
              type="button"
              onClick={() => {
                setRealMode(false);
                setRealOk(false);
                setPendingRealConfirm(false);
              }}
              className={`h-9 rounded-md ${!realMode ? "bg-card font-medium shadow-sm" : "text-muted-foreground"}`}
            >
              테스트 실행
            </button>
            <button
              type="button"
              onClick={() => setRealMode(true)}
              className={`h-9 rounded-md ${realMode ? "bg-red-600 font-medium text-white shadow-sm" : "text-muted-foreground"}`}
            >
              실제 제출
            </button>
          </div>
          {realMode && (
            <div className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900">
              <p className="font-medium">실제로 예약이 접수됩니다.</p>
              <p>
                더피싱 2단계(예약확인) 및 3단계(popup.step2.action.php → popup.step3.php 예약완료)를 모두 자동으로 진행하여 실제 예약을 확정합니다.
              </p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={realOk}
                  onChange={(e) => {
                    setRealOk(e.target.checked);
                    setPendingRealConfirm(false);
                  }}
                />
                <span>
                  예약처·날짜·인원·예약자 정보를 확인했고, 실제로 제출하는 데 동의합니다.
                </span>
              </label>
            </div>
          )}
        </div>

        {pendingRealConfirm ? (
          <div className="space-y-2 rounded-lg border border-red-400 bg-red-50 p-3 text-xs text-red-900">
            <p className="font-semibold">
              정말 실제 예약을 시작할까요? 자리가 잡히면 즉시 최종 확정까지 제출됩니다.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void executeStart(true)}
                className="flex-1 rounded-lg bg-red-600 py-2 font-semibold text-white"
              >
                확인, 실제 예약 시작
              </button>
              <button
                type="button"
                onClick={() => setPendingRealConfirm(false)}
                className="rounded-lg border bg-card px-4 py-2 text-foreground"
              >
                취소
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void executeStart(false)}
            disabled={busy || (realMode && !realOk)}
            className={`flex h-11 w-full items-center justify-center gap-2 rounded-lg text-sm font-medium disabled:opacity-60 ${realMode ? "bg-red-600 text-white" : "bg-primary text-primary-foreground"}`}
          >
            {busy ? (
              <LoaderCircle size={16} className="animate-spin" />
            ) : (
              <Play size={16} />
            )}
            {realMode
              ? "실제 예약 시작 (자리를 잡으면 바로 제출)"
              : "테스트 실행 (제출은 하지 않아요)"}
          </button>
        )}
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-sm">
        <h2 className="text-sm font-semibold">작업 현황</h2>
        {jobs.length === 0 && (
          <p className="text-xs text-muted-foreground">
            아직 실행한 작업이 없습니다.
          </p>
        )}
        {jobs.map((j) => {
          const active = j.status === "waiting" || j.status === "polling";
          const info = statusInfo(j);
          const sub = j.result?.submit;
          return (
            <div key={j.id} className="space-y-2 rounded-xl border p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span
                    className={`rounded-md px-2 py-0.5 text-xs font-medium ${info.style}`}
                  >
                    {info.label}
                  </span>
                  <p className="mt-1 break-words text-sm">{j.summary}</p>
                </div>
                {active && (
                  <button
                    type="button"
                    onClick={() => void stop(j.id)}
                    className="flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs"
                  >
                    <Square size={12} />
                    중지
                  </button>
                )}
              </div>
              {j.error && !sub && (
                <p className="text-xs text-red-700">{j.error}</p>
              )}
              {sub && (
                <div
                  className={`space-y-1 rounded-lg border p-2.5 text-xs ${
                    sub.state === "success"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                      : sub.state === "failed"
                        ? "border-red-300 bg-red-50 text-red-900"
                        : "border-amber-300 bg-amber-50 text-amber-900"
                  }`}
                >
                  <p className="font-medium">
                    {sub.state === "success"
                      ? "예약이 접수됐어요"
                      : sub.state === "failed"
                        ? "예약이 접수되지 않았어요"
                        : "제출은 했는데 결과를 확인하지 못했어요"}
                  </p>
                  {sub.reservationNo && <p>예약번호 {sub.reservationNo}</p>}
                  <p className="break-words">{sub.message}</p>
                  {j.result?.deposit && sub.state !== "failed" && (
                    <p className="break-words">
                      입금 안내(예상): {j.result.deposit}
                    </p>
                  )}
                </div>
              )}
              {j.result && (
                <div className="space-y-1 rounded-lg bg-muted p-2.5 text-xs">
                  <p>
                    <b>{j.result.ship.name}</b> · {j.result.species} ·{" "}
                    {j.result.people}명 · {j.result.price}
                  </p>
                  <p>
                    좌석:{" "}
                    {j.result.seats.length
                      ? j.result.seats.join(", ") + "번"
                      : "선택 안 함"}{" "}
                    ({j.result.seatNote})
                  </p>
                  {bookerFromPayload(j.result.payload) && (
                    <p>
                      예약자: <b>{bookerFromPayload(j.result.payload)}</b>
                    </p>
                  )}
                  <button
                    type="button"
                    className="underline"
                    onClick={() =>
                      setShowPayload((p) => ({ ...p, [j.id]: !p[j.id] }))
                    }
                  >
                    {j.result.dryRun === false ? "제출한 내용" : "제출될 내용"}{" "}
                    {showPayload[j.id] ? "숨기기" : "보기"}
                  </button>
                  {showPayload[j.id] && (
                    <p className="break-all font-mono text-[10px]">
                      {maskPayload(j.result.payload)}
                    </p>
                  )}
                </div>
              )}
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  진행 기록 ({j.log.length})
                </summary>
                <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px]">
                  {j.log.join("\n")}
                </pre>
              </details>
            </div>
          );
        })}
      </section>
    </div>
  );
}
