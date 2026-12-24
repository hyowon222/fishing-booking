// lib/trips.ts — 내 출조 기록. 날짜·항구·마릿수를 적으면 그날의 물때와 날씨를 같이 저장한다.
//   계정마다 따로 보이고(owner), 물때·날씨는 저장할 때의 값을 함께 남긴다.

import { pool } from "@workspace/db";
import { TIDE_PORTS, getTideMonth } from "./tide-table";
import { FORECAST_DAYS, daysFromToday, fetchDayWeather, type DayWeather } from "./weather";

export type TripTide = {
  mulddae: string | null;
  flowPercent: number | null;
  flowLabel: string | null;
  lunar: string | null;
  range: number | null;
  highs: Array<{ time: string; height: number | null }>;
  lows: Array<{ time: string; height: number | null }>;
  /** 바다타임의 하늘 상태 (오전/오후) */
  sky: { am: string; pm: string } | null;
};

export type TripInput = { date: string; port: string; vessel: string; species: string; count: number | null; memo: string };

export type Trip = TripInput & {
  id: number;
  tide: TripTide | null;
  weather: DayWeather | null;
  /** 물때·날씨를 다시 받아 볼 만한 상태 */
  needsRefresh: boolean;
};

export function validateTrip(b: any): { ok: true; value: TripInput } | { ok: false; error: string } {
  if (!b || typeof b !== "object") return { ok: false, error: "내용이 비었어요" };
  const date = typeof b.date === "string" ? b.date : "";
  const real = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(Date.parse(date)).toISOString().slice(0, 10) === date;
  const year = Number(date.slice(0, 4));
  if (!real || year < 2020 || year > 2035) return { ok: false, error: "출조 날짜를 입력하세요" };
  if (typeof b.port !== "string" || !TIDE_PORTS.includes(b.port)) return { ok: false, error: `항구는 ${TIDE_PORTS.join(", ")} 중에서 골라 주세요` };
  const count = b.count === null || b.count === undefined || b.count === "" ? null : Number(b.count);
  if (count !== null && (!Number.isInteger(count) || count < 0 || count > 100000)) return { ok: false, error: "마릿수는 0 이상의 숫자로 입력하세요" };
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  return { ok: true, value: { date, port: b.port, vessel: text(b.vessel, 40), species: text(b.species, 40), count, memo: text(b.memo, 300) } };
}

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  ready ??= pool
    .query(
      `CREATE TABLE IF NOT EXISTS fishing_trips (
         id serial PRIMARY KEY,
         owner text NOT NULL,
         trip_date date NOT NULL,
         port text NOT NULL,
         vessel text NOT NULL DEFAULT '',
         species text NOT NULL DEFAULT '',
         fish_count integer,
         memo text NOT NULL DEFAULT '',
         tide jsonb,
         weather jsonb,
         created_at timestamptz NOT NULL DEFAULT now()
       )`,
    )
    .then(() => undefined)
    .catch((err) => {
      ready = null;
      throw err;
    });
  return ready;
}

// date 는 시간대에 밀리지 않게 글자로 받는다
const COLUMNS = "id, to_char(trip_date, 'YYYY-MM-DD') AS date, port, vessel, species, fish_count, memo, tide, weather";

export function needsRefresh(t: { date: string; tide: TripTide | null; weather: DayWeather | null }, now = Date.now()): boolean {
  const diff = daysFromToday(t.date, now);
  if (!t.tide) return true;
  if (!t.weather) return diff <= FORECAST_DAYS;
  return t.weather.forecast && diff < 0; // 다녀온 뒤에는 예보값을 실제 값으로 바꾼다
}

function rowToTrip(r: any): Trip {
  const base = {
    id: r.id as number,
    date: r.date as string,
    port: r.port as string,
    vessel: r.vessel as string,
    species: r.species as string,
    count: r.fish_count as number | null,
    memo: r.memo as string,
    tide: (r.tide ?? null) as TripTide | null,
    weather: (r.weather ?? null) as DayWeather | null,
  };
  return { ...base, needsRefresh: needsRefresh(base) };
}

async function snapshot(port: string, date: string): Promise<{ tide: TripTide | null; weather: DayWeather | null }> {
  const [month, weather] = await Promise.all([
    getTideMonth(port, Number(date.slice(0, 4)), Number(date.slice(5, 7))),
    fetchDayWeather(port, date),
  ]);
  const day = month.days.find((d) => d.date === date);
  const tide: TripTide | null = day
    ? {
        mulddae: day.mulddae,
        flowPercent: day.flowPercent,
        flowLabel: day.flowLabel,
        lunar: day.lunar,
        range: day.range,
        highs: day.highs.map((e) => ({ time: e.time, height: e.height })),
        lows: day.lows.map((e) => ({ time: e.time, height: e.height })),
        sky: day.weather,
      }
    : null;
  return { tide, weather };
}

const json = (v: unknown) => (v === null ? null : JSON.stringify(v));

export async function listTrips(owner: string): Promise<Trip[]> {
  await ensureTable();
  const r = await pool.query(`SELECT ${COLUMNS} FROM fishing_trips WHERE owner = $1 ORDER BY trip_date DESC, id DESC LIMIT 500`, [owner]);
  return r.rows.map(rowToTrip);
}

async function findTrip(owner: string, id: number): Promise<Trip | null> {
  await ensureTable();
  const r = await pool.query(`SELECT ${COLUMNS} FROM fishing_trips WHERE owner = $1 AND id = $2`, [owner, id]);
  return r.rows[0] ? rowToTrip(r.rows[0]) : null;
}

export async function addTrip(owner: string, v: TripInput): Promise<Trip> {
  await ensureTable();
  const s = await snapshot(v.port, v.date);
  const r = await pool.query(
    `INSERT INTO fishing_trips (owner, trip_date, port, vessel, species, fish_count, memo, tide, weather)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${COLUMNS}`,
    [owner, v.date, v.port, v.vessel, v.species, v.count, v.memo, json(s.tide), json(s.weather)],
  );
  return rowToTrip(r.rows[0]);
}

async function save(owner: string, id: number, v: TripInput, tide: TripTide | null, weather: DayWeather | null): Promise<Trip | null> {
  const r = await pool.query(
    `UPDATE fishing_trips SET trip_date = $3, port = $4, vessel = $5, species = $6, fish_count = $7, memo = $8, tide = $9, weather = $10
     WHERE owner = $1 AND id = $2 RETURNING ${COLUMNS}`,
    [owner, id, v.date, v.port, v.vessel, v.species, v.count, v.memo, json(tide), json(weather)],
  );
  return r.rows[0] ? rowToTrip(r.rows[0]) : null;
}

export async function updateTrip(owner: string, id: number, v: TripInput): Promise<Trip | null> {
  const old = await findTrip(owner, id);
  if (!old) return null;
  // 날짜·항구가 그대로면 저장해 둔 물때·날씨를 지키고, 바뀌면 새로 받는다
  const same = old.date === v.date && old.port === v.port;
  const s = same ? { tide: old.tide, weather: old.weather } : await snapshot(v.port, v.date);
  return save(owner, id, v, s.tide, s.weather);
}

export async function refreshTrip(owner: string, id: number): Promise<Trip | null> {
  const old = await findTrip(owner, id);
  if (!old) return null;
  const s = await snapshot(old.port, old.date);
  // 이번에 못 받은 값은 전에 저장한 것을 그대로 둔다
  return save(owner, id, old, s.tide ?? old.tide, s.weather ?? old.weather);
}

export async function deleteTrip(owner: string, id: number): Promise<boolean> {
  await ensureTable();
  const r = await pool.query("DELETE FROM fishing_trips WHERE owner = $1 AND id = $2", [owner, id]);
  return (r.rowCount ?? 0) > 0;
}
