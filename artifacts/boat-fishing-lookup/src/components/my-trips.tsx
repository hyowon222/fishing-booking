// 내 출조 기록: 날짜·항구·마릿수를 적으면 그날의 물때와 날씨가 같이 저장된다.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { call } from '@/lib/catch-api';
import { clearSaved, useSavedQuery } from '@/lib/saved-query';

type TideEvent = { time: string; height: number | null };
type Trip = {
  id: number;
  date: string;
  port: string;
  vessel: string;
  species: string;
  count: number | null;
  memo: string;
  tide: {
    mulddae: string | null;
    flowPercent: number | null;
    flowLabel: string | null;
    lunar: string | null;
    range: number | null;
    highs: TideEvent[];
    lows: TideEvent[];
    sky: { am: string; pm: string } | null;
  } | null;
  weather: {
    sky: string | null;
    tempMin: number | null;
    tempMax: number | null;
    windMax: number | null;
    gustMax: number | null;
    rain: number | null;
    waveMax: number | null;
    forecast: boolean;
  } | null;
  needsRefresh: boolean;
};

const PORTS = ['삼길포', '대천항', '신진도', '오천항', '마검포'];
const PORT_KEY = 'badajari.trip.port.v1';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const input = 'h-11 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/15';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateLabel = (date: string) => {
  const d = new Date(`${date}T00:00:00`);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()} (${WEEKDAYS[d.getDay()]})`;
};
function lastPort(): string {
  try {
    const p = window.localStorage.getItem(PORT_KEY);
    return p && PORTS.includes(p) ? p : PORTS[0]!;
  } catch {
    return PORTS[0]!;
  }
}
const blank = () => ({ date: iso(new Date()), port: lastPort(), count: '', species: '', vessel: '', memo: '' });

function TideLines({ tide }: { tide: Trip['tide'] }) {
  if (!tide) return <p className="text-muted-foreground">물때 자료를 아직 못 불러왔어요</p>;
  const parts = [
    tide.mulddae ? `물때 ${tide.mulddae}` : null,
    tide.flowLabel ? `조류 ${tide.flowLabel}` : null,
    tide.range !== null ? `고저차 ${tide.range}cm` : null,
    tide.lunar ? `음력 ${tide.lunar}` : null,
  ].filter(Boolean);
  const times = (list: TideEvent[]) => list.map((e) => `${e.time}${e.height === null ? '' : `(${e.height})`}`).join(', ');
  return (
    <>
      <p className="font-semibold">{parts.join(' · ') || '물때 값 없음'}</p>
      {tide.highs.length > 0 && <p className="text-muted-foreground">만조 {times(tide.highs)}</p>}
      {tide.lows.length > 0 && <p className="text-muted-foreground">간조 {times(tide.lows)}</p>}
    </>
  );
}

function WeatherLines({ trip }: { trip: Trip }) {
  const w = trip.weather;
  const sea = trip.tide?.sky;
  const sky = sea ? (sea.am === sea.pm ? sea.am : `${sea.am}→${sea.pm}`) : (w?.sky ?? null);
  const parts = [
    sky,
    w && w.tempMin !== null && w.tempMax !== null ? `${Math.round(w.tempMin)}~${Math.round(w.tempMax)}°C` : null,
    w && w.windMax !== null ? `바람 ${w.windMax}m/s${w.gustMax !== null ? ` (순간 ${w.gustMax})` : ''}` : null,
    w && w.waveMax !== null ? `파고 ${w.waveMax}m` : null,
    w && w.rain !== null && w.rain > 0 ? `비 ${w.rain}mm` : null,
  ].filter(Boolean);
  const daysLeft = Math.round((Date.parse(trip.date) - Date.parse(iso(new Date()))) / 86_400_000);
  return (
    <>
      <p>
        날씨 {parts.length ? parts.join(' · ') : '없음'}
        {w?.forecast ? <span className="ml-1 rounded bg-muted px-1 text-[10px] font-bold text-muted-foreground">예보</span> : null}
      </p>
      {!w && <p className="text-[11px] text-muted-foreground">{daysLeft > 15 ? '기온·바람·파고는 출조 15일 전부터 기록돼요.' : '기온·바람·파고를 아직 못 불러왔어요.'}</p>}
    </>
  );
}

export default function MyTrips() {
  const { user } = useAuth();
  const name = user?.username ?? '';
  const queryClient = useQueryClient();
  const queryKey = ['trips', name];
  const query = useSavedQuery<{ trips: Trip[] }>({ group: `trips.${name}`, params: '', queryKey, queryFn: () => call('/trips'), staleMs: 6 * 60 * 60 * 1000 });
  const trips = query.data?.trips ?? [];
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const tried = useRef(new Set<number>());

  const reload = async () => {
    clearSaved(`trips.${name}`);
    await queryClient.invalidateQueries({ queryKey });
  };
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  // 물때·날씨가 비어 있거나 예보값인 기록은 화면을 열 때 뒤에서 한 번씩 다시 받아 본다 (6건씩)
  useEffect(() => {
    const todo = trips.filter((t) => t.needsRefresh && !tried.current.has(t.id)).slice(0, 6);
    if (!todo.length) return;
    todo.forEach((t) => tried.current.add(t.id));
    void (async () => {
      for (const t of todo) await call(`/trips/${t.id}/refresh`, { method: 'POST' }).catch(() => undefined);
      await reload();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data]);

  const stopEditing = () => {
    setEditing(null);
    setForm(blank());
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const body = JSON.stringify({ ...form, count: form.count === '' ? null : Number(form.count) });
      await call(editing === null ? '/trips' : `/trips/${editing}`, { method: editing === null ? 'POST' : 'PATCH', body });
      try {
        window.localStorage.setItem(PORT_KEY, form.port);
      } catch {
        /* 무시 */
      }
      setNotice(editing === null ? '기록했어요. 아래에서 물때·날씨를 확인해 보세요' : '고쳤어요');
      stopEditing();
      await reload();
    } catch (err) {
      fail(err);
    } finally {
      setSaving(false);
    }
  };
  const edit = (t: Trip) => {
    setEditing(t.id);
    setNotice('');
    setForm({ date: t.date, port: t.port, count: t.count === null ? '' : String(t.count), species: t.species, vessel: t.vessel, memo: t.memo });
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const remove = async (t: Trip) => {
    if (!window.confirm(`${dateLabel(t.date)} ${t.port} 기록을 삭제할까요?`)) return;
    try {
      await call(`/trips/${t.id}`, { method: 'DELETE' });
      if (editing === t.id) stopEditing();
      await reload();
    } catch (err) {
      fail(err);
    }
  };
  const refresh = async (t: Trip) => {
    setBusyId(t.id);
    setError('');
    try {
      await call(`/trips/${t.id}/refresh`, { method: 'POST' });
      await reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusyId(null);
    }
  };

  const today = iso(new Date());
  const counted = trips.filter((t) => t.count !== null && t.date <= today);
  const total = counted.reduce((a, t) => a + (t.count ?? 0), 0);
  const best = counted.reduce<Trip | null>((a, t) => (!a || (t.count ?? 0) > (a.count ?? 0) ? t : a), null);
  const loadError = query.error instanceof Error ? query.error.message : '';

  return (
    <div className="space-y-3" data-testid="my-trips">
      <form ref={formRef} onSubmit={submit} className="scroll-mt-3 space-y-2 rounded-xl border border-border bg-card p-3">
        <div className="text-sm font-bold">{editing === null ? '출조 기록하기' : '기록 고치기'}</div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-muted-foreground">출조 날짜<input type="date" required className={`${input} mt-1`} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} data-testid="trip-date" /></label>
          <label className="text-xs text-muted-foreground">항구
            <select className={`${input} mt-1`} value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} data-testid="trip-port">
              {PORTS.map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">마릿수<input className={`${input} mt-1`} inputMode="numeric" placeholder="다녀와서 적어도 돼요" value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value.replace(/\D/g, '') })} data-testid="trip-count" /></label>
          <label className="text-xs text-muted-foreground">어종<input className={`${input} mt-1`} placeholder="예: 쭈꾸미" value={form.species} onChange={(e) => setForm({ ...form, species: e.target.value })} data-testid="trip-species" /></label>
        </div>
        <input className={input} placeholder="배 이름 (선택)" value={form.vessel} onChange={(e) => setForm({ ...form, vessel: e.target.value })} aria-label="배 이름" />
        <input className={input} placeholder="메모 (선택)" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} aria-label="메모" />
        <div className="flex gap-2">
          <button type="submit" disabled={saving} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-lg bg-primary text-sm font-bold text-primary-foreground disabled:opacity-60" data-testid="trip-save">
            {saving && <LoaderCircle size={15} className="animate-spin" />}
            {saving ? '물때·날씨 확인 중…' : editing === null ? '기록하기' : '고친 내용 저장'}
          </button>
          {editing !== null && <button type="button" onClick={stopEditing} className="h-12 rounded-lg border border-input px-4 text-sm font-semibold" data-testid="trip-cancel">취소</button>}
        </div>
        {notice && <p className="text-xs text-primary" data-testid="trip-notice">{notice}</p>}
      </form>

      {(error || loadError) && <p className="text-sm text-destructive" role="alert">{error || loadError}</p>}

      {counted.length > 0 && (
        <div className="grid grid-cols-3 gap-2" data-testid="trip-summary">
          <div className="rounded-xl border border-border bg-card p-3"><div className="text-xs text-muted-foreground">총 마릿수</div><div className="text-lg font-bold">{total}</div></div>
          <div className="rounded-xl border border-border bg-card p-3"><div className="text-xs text-muted-foreground">회당 평균</div><div className="text-lg font-bold">{Math.round(total / counted.length)}</div></div>
          <div className="rounded-xl border border-border bg-card p-3"><div className="text-xs text-muted-foreground">최고{best?.tide?.mulddae ? ` · ${best.tide.mulddae}` : ''}</div><div className="text-lg font-bold text-primary">{best?.count}</div></div>
        </div>
      )}

      {query.isPending && !query.isError && <p className="p-4 text-center text-sm text-muted-foreground">불러오는 중이에요…</p>}
      {query.data && trips.length === 0 && <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">아직 기록이 없어요. 위에서 출조 날짜를 기록해 보세요.</p>}

      {trips.map((t) => (
        <div key={t.id} className="rounded-xl border border-border bg-card p-3" data-testid={`trip-${t.date}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-base font-bold">{dateLabel(t.date)}</div>
              <div className="truncate text-sm text-muted-foreground">{[t.port, t.vessel, t.species].filter(Boolean).join(' · ')}</div>
            </div>
            <div className="shrink-0 text-lg font-bold text-primary">{t.count === null ? (t.date > today ? '예정' : '—') : `${t.count}마리`}</div>
          </div>
          <div className="mt-2 space-y-0.5 border-t border-border pt-2 text-xs leading-5">
            <TideLines tide={t.tide} />
            <WeatherLines trip={t} />
            {t.memo && <p className="whitespace-pre-wrap break-words pt-1 text-foreground/90">“{t.memo}”</p>}
          </div>
          <div className="mt-2 flex items-center justify-end gap-2">
            {t.needsRefresh && (
              <button type="button" onClick={() => void refresh(t)} disabled={busyId === t.id} className="mr-auto flex items-center gap-1 rounded-lg border border-input px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50">
                <RefreshCw size={13} className={busyId === t.id ? 'animate-spin' : undefined} /> 다시 불러오기
              </button>
            )}
            <button type="button" onClick={() => edit(t)} className="flex items-center gap-1 rounded-lg border border-input px-2.5 py-1.5 text-xs font-semibold" data-testid={`trip-edit-${t.date}`}><Pencil size={13} /> {t.count === null ? '마릿수 적기' : '고치기'}</button>
            <button type="button" onClick={() => void remove(t)} className="rounded-lg border p-1.5 text-destructive" aria-label="삭제" data-testid={`trip-delete-${t.date}`}><Trash2 size={14} /></button>
          </div>
        </div>
      ))}
      <p className="text-[11px] leading-5 text-muted-foreground">물때·하늘 상태는 바다타임, 기온·바람·파고는 Open-Meteo의 항구 좌표 값(모델 추정)이라 실제 바다 상황과 다를 수 있어요. 이 기록은 내 계정에서만 보여요.</p>
    </div>
  );
}
