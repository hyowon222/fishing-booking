// lib/weather.ts — 출조 기록에 붙이는 하루 날씨 (Open-Meteo: 가입·키 없이 쓰는 공개 날씨 API)
//   바다타임은 하늘 상태만 주기 때문에 기온·바람·파고는 여기서 가져온다.
//   항구 좌표의 모델 값이라 실제 바다 위 관측과는 다를 수 있다. 못 가져오면 지어내지 않고 null.
import { logger } from "./logger";

// 항구 좌표(대략). 날씨 격자가 몇 km 단위라 소수 둘째 자리면 충분하다.
const PORT_COORDS: Readonly<Record<string, readonly [number, number]>> = {
  삼길포: [37.0, 126.45],
  대천항: [36.33, 126.5],
  신진도: [36.68, 126.13],
  오천항: [36.44, 126.52],
  마검포: [36.62, 126.29],
};

export type DayWeather = {
  sky: string | null;
  tempMin: number | null;
  tempMax: number | null;
  /** 그날 가장 센 바람·순간 바람 (m/s) */
  windMax: number | null;
  gustMax: number | null;
  /** 강수량 (mm) */
  rain: number | null;
  /** 가장 높은 파고 (m) */
  waveMax: number | null;
  /** 받을 때 아직 지나지 않은 날이면 true (예보값) */
  forecast: boolean;
};

export const FORECAST_DAYS = 15; // 오늘부터 이만큼 뒤까지만 예보가 있다
const RECENT_DAYS = 85; // 이보다 오래된 날은 과거 자료(archive) 주소를 쓴다
const TIMEOUT_MS = 8_000;

export const todayKst = (now = Date.now()): string => new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
export const daysFromToday = (date: string, now = Date.now()): number => Math.round((Date.parse(date) - Date.parse(todayKst(now))) / 86_400_000);

// WMO 날씨 코드 → 한국어
export function skyLabel(code: unknown): string | null {
  if (typeof code !== "number") return null;
  if (code === 0) return "맑음";
  if (code === 1) return "대체로 맑음";
  if (code === 2) return "구름 조금";
  if (code === 3) return "흐림";
  if (code === 45 || code === 48) return "안개";
  if (code >= 51 && code <= 57) return "이슬비";
  if (code >= 61 && code <= 67) return "비";
  if (code >= 71 && code <= 77) return "눈";
  if (code >= 80 && code <= 82) return "소나기";
  if (code === 85 || code === 86) return "소낙눈";
  if (code >= 95) return "천둥·번개";
  return null;
}

async function dailyOf(url: string): Promise<Record<string, unknown> | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Open-Meteo HTTP ${res.status}`);
  }
  const body = (await res.json()) as { daily?: Record<string, unknown> };
  return body.daily ?? null;
}
const first = (daily: Record<string, unknown> | null, key: string): number | null => {
  const list = daily?.[key];
  const v = Array.isArray(list) ? list[0] : null;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

export async function fetchDayWeather(port: string, date: string, now = Date.now()): Promise<DayWeather | null> {
  const coords = PORT_COORDS[port];
  const diff = daysFromToday(date, now);
  if (!coords || !Number.isFinite(diff) || diff > FORECAST_DAYS) return null;
  const [lat, lon] = coords;
  const where = `latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${date}&timezone=Asia%2FSeoul`;
  const base = diff < -RECENT_DAYS ? "https://archive-api.open-meteo.com/v1/archive" : "https://api.open-meteo.com/v1/forecast";
  const [air, sea] = await Promise.allSettled([
    dailyOf(`${base}?${where}&wind_speed_unit=ms&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max`),
    dailyOf(`https://marine-api.open-meteo.com/v1/marine?${where}&daily=wave_height_max`),
  ]);
  if (air.status === "rejected") {
    logger.warn({ err: air.reason }, `[weather] ${port} ${date} 조회 실패`);
    return null;
  }
  const out: DayWeather = {
    sky: skyLabel(first(air.value, "weather_code")),
    tempMin: first(air.value, "temperature_2m_min"),
    tempMax: first(air.value, "temperature_2m_max"),
    windMax: first(air.value, "wind_speed_10m_max"),
    gustMax: first(air.value, "wind_gusts_10m_max"),
    rain: first(air.value, "precipitation_sum"),
    waveMax: sea.status === "fulfilled" ? first(sea.value, "wave_height_max") : null,
    forecast: diff >= 0,
  };
  const empty = out.sky === null && out.tempMax === null && out.windMax === null;
  return empty ? null : out;
}
