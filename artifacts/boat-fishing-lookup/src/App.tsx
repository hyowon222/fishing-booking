import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ko } from 'date-fns/locale';
import type { DateRange } from 'react-day-picker';
import {
  Anchor,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  Compass,
  Fish,
  Info,
  LifeBuoy,
  MapPin,
  Menu,
  RefreshCw,
  Search,
  Ship,
  LogOut,
  Settings2,
  Users,
  SlidersHorizontal,
  Sparkles,
  Waves,
} from 'lucide-react';
import {
  getGetFishingFilterOptionsQueryKey,
  getSearchFishingSchedulesQueryKey,
  useGetFishingFilterOptions,
  useSearchFishingSchedules,
  type FishingFilterOptions,
  type FishingSchedule,
  type SearchFishingSchedulesParams,
  type UnavailableSource,
} from '@workspace/api-client-react';
import { ErrorBoundary } from '@/components/error-boundary';
import { SeatRadar } from '@/components/seat-radar';
import SourceManager from '@/components/source-manager';
import AutoBooking from '@/components/auto-booking';
import TideTable from '@/components/tide-table';
import AdminUsers from '@/components/admin-users';
import CatchInsights from '@/components/catch-insights';
import LoginPage from '@/components/login-page';
import { clearSaved } from '@/lib/saved-query';
import { AuthProvider, useAuth } from '@/lib/auth';
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { JumpCalendar } from '@/components/jump-calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAutoRetryWhilePending } from '@/hooks/use-auto-retry-pending';
import NotFound from '@/pages/not-found';
import { Route, Switch, useLocation, Router as WouterRouter } from 'wouter';

// 기본값(refetchOnWindowFocus 등)을 그대로 두면 탭에 포커스가 돌아올 때마다
// 조용히 모든 예약처를 다시 조회한다. "자리 찾기"를 직접 눌렀을 때만 조회되도록
// 자동 재조회를 모두 끈다.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
    },
  },
});

type Criteria = SearchFishingSchedulesParams;

const pad = (value: number) => String(value).padStart(2, '0');
const toInputDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const parseInputDate = (value: string) => new Date(`${value}T00:00:00`);
const today = new Date();
const initialCriteria: Criteria = {
  startDate: '',
  endDate: '',
};

const FILTER_STORE_KEY = 'badajari.filters.v1';
// 날짜는 매번 새로 고르게 하고, 항구·선박·물때·요일·마감 제외만 기억한다 (저장소를 못 쓰는 환경에서는 조용히 건너뜀).
function loadSavedFilters(): { criteria: Criteria; weekdays: number[]; onlyOpen: boolean } {
  const empty = { criteria: initialCriteria, weekdays: [] as number[], onlyOpen: false };
  try {
    const raw = JSON.parse(window.localStorage.getItem(FILTER_STORE_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return empty;
    const c = (raw.criteria ?? {}) as Partial<Criteria>;
    return {
      criteria: { ...initialCriteria, ...(c.region ? { region: c.region } : {}), ...(c.ship ? { ship: c.ship } : {}), ...(c.port ? { port: c.port } : {}), ...(c.tide ? { tide: c.tide } : {}) },
      weekdays: Array.isArray(raw.weekdays) ? raw.weekdays.filter((n: unknown) => typeof n === 'number') : [],
      onlyOpen: raw.onlyOpen === true,
    };
  } catch {
    return empty;
  }
}
function saveFilters(criteria: Criteria, weekdays: number[], onlyOpen: boolean) {
  try {
    const { region, ship, port, tide } = criteria;
    window.localStorage.setItem(FILTER_STORE_KEY, JSON.stringify({ criteria: { region, ship, port, tide }, weekdays, onlyOpen }));
  } catch {
    /* 저장 실패는 무시 */
  }
}

const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];
const FILTER_OPTIONS_POLL_INTERVAL_MS = 2_000;
// getDay()와 동일한 인덱스(0=일요일)로, 백엔드가 원문 사이트에서 파싱해 주는
// weekday 필드("일요일"~"토요일")와 그대로 비교하기 위한 매핑.
const WEEKDAY_FULL_LABELS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

const formatDate = (value: string) => {
  if (!value) return '';
  return new Intl.DateTimeFormat('ko-KR', { month: 'short', day: 'numeric' }).format(
    new Date(value.includes('T') ? value : `${value}T00:00:00`),
  );
};
const formatSearchedAt = (value?: string) =>
  value ? new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';

function FieldLabel({ children, icon: Icon }: { children: ReactNode; icon: typeof CalendarDays }) {
  return (
    <span className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.13em] text-muted-foreground">
      <Icon size={13} strokeWidth={2.2} />
      {children}
    </span>
  );
}

function MultiOption({
  value,
  label,
  checked,
  onChange,
  testId,
  disabled,
}: {
  value: string;
  label: string;
  checked: boolean;
  onChange: (value: string) => void;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={`group flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${
        disabled
          ? 'cursor-not-allowed opacity-50'
          : checked
            ? 'cursor-pointer bg-primary/10 text-primary'
            : 'cursor-pointer text-foreground hover:bg-muted'
      }`}
    >
      <input
        type="checkbox"
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={() => onChange(value)}
        className="peer sr-only"
        data-testid={testId}
      />
      <span
        aria-hidden="true"
        className={`flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors ${
          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-card group-hover:border-primary/50'
        }`}
      >
        {checked && <Check size={11} strokeWidth={3} />}
      </span>
      <span className="truncate">{label}</span>
    </label>
  );
}

// 폰에서는 평소에 한 줄(이름 + 지금 선택한 값)로 접어 두고, 눌러야 펼쳐진다. 넓은 화면에서는 늘 펼쳐져 있다.
function MobileSection({ label, summary, children }: { label: string; summary: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="max-sm:rounded-lg max-sm:border max-sm:border-input">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-3 text-left text-sm sm:hidden"
        aria-expanded={open}
        data-testid={`section-toggle-${label}`}
      >
        <span className="font-bold">{label}</span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={`max-w-[11rem] truncate ${summary === '전체' ? '' : 'font-semibold text-primary'}`}>{summary}</span>
          <ChevronDown size={15} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>
      <div className={`${open ? 'block' : 'hidden'} max-sm:px-3 max-sm:pb-3 sm:block`}>{children}</div>
    </div>
  );
}

function FilterColumn({
  title,
  values,
  selected,
  onToggle,
  onSelectAll,
  emptyText,
  testPrefix,
  disabled,
  disabledHint,
  layout = 'list',
}: {
  title: string;
  values: string[];
  selected: string[];
  onToggle: (value: string) => void;
  onSelectAll: () => void;
  emptyText: string;
  testPrefix: string;
  disabled?: boolean;
  disabledHint?: string;
  layout?: 'list' | 'grid' | 'grid2';
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className={`text-xs font-bold ${disabled ? 'text-muted-foreground' : 'text-foreground'}`}>{title}</span>
        <button
          type="button"
          onClick={disabled ? undefined : onSelectAll}
          disabled={disabled}
          className={`rounded px-1.5 py-0.5 text-[10px] font-bold transition ${
            disabled
              ? 'cursor-not-allowed text-muted-foreground/50'
              : selected.length === 0
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          전체
        </button>
      </div>
      <div
        className={`max-h-40 overflow-y-auto pr-1 ${disabled ? 'opacity-70' : ''} ${
          layout === 'grid' ? 'grid grid-cols-2 gap-x-1 gap-y-0.5 sm:grid-cols-3' : layout === 'grid2' ? 'grid grid-cols-2 gap-x-4 gap-y-0.5' : 'space-y-0.5'
        }`}
      >
        {values?.length ? (
          values?.map((value) => (
            <MultiOption
              key={value}
              value={value}
              label={value}
              checked={selected.includes(value)}
              onChange={onToggle}
              testId={`checkbox-${testPrefix}-${value}`}
              disabled={disabled}
            />
          ))
        ) : (
          <p className="py-2 text-xs text-muted-foreground">{disabled && disabledHint ? disabledHint : emptyText}</p>
        )}
      </div>
    </div>
  );
}

function SearchForm({
  criteria,
  setCriteria,
  options,
  isOptionsLoading,
  isOptionsRefreshing,
  onSubmit,
  onReset,
  isFetching,
  weekdays,
  setWeekdays,
  onForceRefresh,
  isRefreshingAll,
}: {
  criteria: Criteria;
  setCriteria: (next: Criteria) => void;
  options?: FishingFilterOptions;
  isOptionsLoading: boolean;
  isOptionsRefreshing: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
  isFetching: boolean;
  weekdays: number[];
  setWeekdays: (next: number[]) => void;
  onForceRefresh: () => void;
  isRefreshingAll: boolean;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [dateError, setDateError] = useState('');
  const [rangeOpen, setRangeOpen] = useState(false);
  const isMobile = useIsMobile();
  const [pendingRange, setPendingRange] = useState<DateRange | undefined>(
    criteria.startDate && criteria.endDate
      ? { from: parseInputDate(criteria.startDate), to: parseInputDate(criteria.endDate) }
      : undefined,
  );
  const selectedRegions = criteria.region ?? [];
  const selectedShips = criteria.ship ?? [];
  const portSelected = Boolean(criteria.port);
  const regionSelected = selectedRegions.length > 0;
  const shipSelected = selectedShips.length > 0;
  // 항구를 선택하면 지역이, 지역을 선택하면 항구가 잠깁니다. 선박을 하나라도
  // 선택하면 두 조건 모두 잠겨서 지금 보고 있는 선박 기준을 벗어나지 않게 합니다.
  const portDisabled = regionSelected || shipSelected;
  const regionDisabled = shipSelected;
  const resolveShips = (port: string | undefined, regions: string[]) => {
    const portShips = port ? options?.shipsByPort?.[port] ?? [] : options?.ships ?? [];
    if (!regions.length) return portShips;
    const regionShips = new Set(regions.flatMap((region) => options?.shipsByRegion?.[region] ?? []));
    return portShips.filter((ship) => regionShips.has(ship));
  };
  const availableShips = resolveShips(criteria.port, selectedRegions);
  const updateList = (key: 'region' | 'ship', value: string) => {
    const current = criteria[key] ?? [];
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    if (key === 'region') {
      // 지역을 선택하면 항구 조건은 비활성화되므로 값도 함께 비워 둡니다.
      const ships = resolveShips(undefined, next);
      setCriteria({ ...criteria, region: next, port: undefined, ship: (criteria.ship ?? []).filter((ship) => ships.includes(ship)) });
      return;
    }
    setCriteria({ ...criteria, ship: next });
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!criteria.startDate || !criteria.endDate) {
      setDateError('출항 기간을 선택해 주세요.');
      return;
    }
    if (criteria.startDate > criteria.endDate) {
      setDateError('출항 시작일은 종료일보다 빠르거나 같아야 합니다.');
      return;
    }
    setDateError('');
    setMobileOpen(false);
    onSubmit(event);
  };
  const toggleWeekday = (day: number) => {
    setWeekdays(weekdays.includes(day) ? weekdays.filter((item) => item !== day) : [...weekdays, day].sort());
  };
  const clearAll = () => {
    setDateError('');
    setPendingRange(undefined);
    setWeekdays([]);
    onReset();
  };
  const openRangePicker = (open: boolean) => {
    if (open) {
      // 열 때마다 이전에 확정한 기간을 그대로 보여주되, 아직 아무 기간도
      // 고르지 않았다면(기본값 없음) 빈 상태로 열어서 직접 시작일부터 고르게 한다.
      setPendingRange(
        criteria.startDate && criteria.endDate
          ? { from: parseInputDate(criteria.startDate), to: parseInputDate(criteria.endDate) }
          : undefined,
      );
    }
    setRangeOpen(open);
  };
  const confirmRange = () => {
    if (!pendingRange?.from) return;
    const from = pendingRange.from;
    const to = pendingRange.to ?? from;
    setCriteria({ ...criteria, startDate: toInputDate(from), endDate: toInputDate(to) });
    setRangeOpen(false);
  };

  return (
    <section className="relative z-10 mx-auto max-w-[1440px] px-4 pb-5 sm:px-6 lg:px-8">
      <form onSubmit={submit} className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_14px_45px_hsl(214_42%_18%_/_0.08)]">
        <div className="flex items-center justify-between border-b border-border bg-muted/35 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-primary" />
            <h2 className="text-sm font-bold tracking-tight">검색 조건</h2>
            <span className="hidden rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary sm:inline">OPEN SEAT RADAR</span>
          </div>
          <div className="flex items-center gap-3">
            {isOptionsRefreshing && (
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground" role="status" aria-live="polite">
                <RefreshCw size={12} className="animate-spin text-primary" />
                선박 목록 업데이트 중
              </span>
            )}
            <button
              type="button"
              onClick={() => setMobileOpen((open) => !open)}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground sm:hidden"
              data-testid="button-toggle-filters"
            >
              {mobileOpen ? '접기' : '필터 열기'}
              <ChevronDown className={`transition-transform ${mobileOpen ? 'rotate-180' : ''}`} size={15} />
            </button>
          </div>
        </div>

        <div className={`${mobileOpen ? 'block' : 'hidden'} space-y-3 p-4 sm:block sm:space-y-5 sm:p-5`}>
          <div className="grid gap-3 sm:gap-4 sm:grid-cols-2 lg:grid-cols-[0.9fr_1.1fr_2.2fr]">
            <div>
              <FieldLabel icon={CalendarDays}>출항 기간</FieldLabel>
              {(() => {
                const dateButton = (
                  <button
                    type="button"
                    onClick={isMobile ? () => openRangePicker(true) : undefined}
                    className="flex h-11 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/15 sm:h-10"
                    data-testid="button-date-range"
                  >
                    <span className="truncate">
                      {criteria.startDate && criteria.endDate ? (
                        `${formatDate(criteria.startDate)} — ${formatDate(criteria.endDate)}`
                      ) : (
                        <span className="text-muted-foreground">출항 기간을 선택해 주세요</span>
                      )}
                    </span>
                    <CalendarDays size={15} className="shrink-0 text-muted-foreground" />
                  </button>
                );
                const summary = pendingRange?.from
                  ? `${formatDate(toInputDate(pendingRange.from))} — ${formatDate(toInputDate(pendingRange.to ?? pendingRange.from))}`
                  : '날짜를 선택하세요';
                const confirmBar = (
                  <div className="flex items-center justify-between gap-2 border-t border-border p-3">
                    <p className="text-xs text-muted-foreground sm:text-xs">{summary}</p>
                    <button
                      type="button"
                      onClick={confirmRange}
                      disabled={!pendingRange?.from}
                      className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground transition disabled:cursor-not-allowed disabled:opacity-50 sm:px-3 sm:py-1.5 sm:text-xs"
                      data-testid="button-confirm-date-range"
                    >
                      확인
                    </button>
                  </div>
                );
                if (isMobile) {
                  // 폰에서는 작은 말풍선 대신 아래에서 올라오는 시트로 크게 보여 준다
                  return (
                    <>
                      {dateButton}
                      <Sheet open={rangeOpen} onOpenChange={(open) => { if (!open) setRangeOpen(false); }}>
                        <SheetContent side="bottom" className="rounded-t-2xl px-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-testid="sheet-date-range">
                          <SheetHeader className="px-4 text-left">
                            <SheetTitle>출항 기간</SheetTitle>
                          </SheetHeader>
                          <p className="px-4 pt-1 text-xs text-muted-foreground">시작일과 종료일을 차례로 눌러요. 하루만이면 같은 날을 두 번 눌러요.</p>
                          <div className="flex justify-center py-2">
                            <JumpCalendar
                              mode="range"
                              locale={ko}
                              selected={pendingRange}
                              onSelect={setPendingRange}
                              defaultMonth={pendingRange?.from ?? today}
                              minMonth={today}
                              numberOfMonths={1}
                              style={{ '--cell-size': '2.75rem' } as React.CSSProperties}
                            />
                          </div>
                          {confirmBar}
                        </SheetContent>
                      </Sheet>
                    </>
                  );
                }
                return (
                  <Popover open={rangeOpen} onOpenChange={openRangePicker}>
                    <PopoverTrigger asChild>{dateButton}</PopoverTrigger>
                    <PopoverContent align="start" className="w-auto p-0">
                      <JumpCalendar
                        mode="range"
                        locale={ko}
                        selected={pendingRange}
                        onSelect={setPendingRange}
                        defaultMonth={pendingRange?.from ?? today}
                        minMonth={today}
                        numberOfMonths={1}
                      />
                      {confirmBar}
                    </PopoverContent>
                  </Popover>
                );
              })()}
              <p className="mt-1.5 text-[11px] text-muted-foreground">하루만 이용하시려면 같은 날짜를 두 번 선택한 뒤 확인을 눌러주세요.</p>
              {dateError && <p className="mt-1.5 flex items-center gap-1 text-xs text-destructive"><CircleAlert size={12} />{dateError}</p>}
            </div>
            <MobileSection label="출항 항구" summary={selectedRegions.length ? selectedRegions.join(', ') : '전체'}>
            <FilterColumn
              title="출항 항구"
              values={options?.regions ?? []}
               selected={selectedRegions}
              onToggle={(value) => updateList('region', value)}
               onSelectAll={() => setCriteria({ ...criteria, region: [], ship: (criteria.ship ?? []).filter((ship) => resolveShips(criteria.port, []).includes(ship)) })}
              emptyText={isOptionsLoading ? '목록 불러오는 중' : '사용 가능한 출항 항구 없음'}
              testPrefix="region"
              disabled={regionDisabled}
              disabledHint={'선박 선택을 해제하면 다시 고를 수 있어요.'}
              layout="grid"
            />
            </MobileSection>
            <MobileSection label="선박" summary={(criteria.ship ?? []).length ? `${(criteria.ship ?? []).length}척 선택` : '전체'}>
            <FilterColumn
              title="선박"
               values={availableShips}
              selected={criteria.ship ?? []}
              onToggle={(value) => updateList('ship', value)}
               onSelectAll={() => setCriteria({ ...criteria, ship: [] })}
              emptyText={isOptionsLoading ? '목록 불러오는 중' : '사용 가능한 선박 없음'}
              testPrefix="ship"
              layout="grid2"
            />
            </MobileSection>
          </div>

          <div className="sm:border-t sm:border-border sm:pt-4">
          <MobileSection label="요일" summary={weekdays.length ? weekdays.map((d) => WEEKDAY_LABELS[d]).join('') : '전체'}>
            <div className="hidden sm:block"><FieldLabel icon={CalendarDays}>요일</FieldLabel></div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setWeekdays([])}
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                  weekdays.length === 0 ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background hover:border-primary/50'
                }`}
                data-testid="button-weekday-all"
              >전체</button>
              {WEEKDAY_LABELS.map((label, day) => (
                <button
                  type="button"
                  key={label}
                  onClick={() => toggleWeekday(day)}
                  className={`h-8 w-8 rounded-full border text-xs font-bold transition ${
                    weekdays.includes(day)
                      ? 'border-primary bg-primary text-primary-foreground'
                      : day === 0
                        ? 'border-input bg-background text-destructive hover:border-primary/50'
                        : day === 6
                          ? 'border-input bg-background text-[hsl(210_70%_45%)] hover:border-primary/50'
                          : 'border-input bg-background hover:border-primary/50'
                  }`}
                  data-testid={`button-weekday-${day}`}
                >{label}</button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">기간을 넓게 잡고 특정 요일만 골라 잔여석을 확인할 수 있어요.</p>
          </MobileSection>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-4 sm:border-t sm:border-border sm:pt-4">
            <div className="min-w-0 flex-1">
              <MobileSection label="물때" summary={criteria.tide ?? '전체'}>
              <div className="hidden sm:block"><FieldLabel icon={Waves}>물때</FieldLabel></div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCriteria({ ...criteria, tide: undefined })}
                  className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                    !criteria.tide ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background hover:border-primary/50'
                  }`}
                  data-testid="button-tide-all"
                >전체</button>
                {(options?.tides ?? [])?.map((tide) => (
                  <button
                    type="button"
                    key={tide}
                    onClick={() => setCriteria({ ...criteria, tide: criteria.tide === tide ? undefined : tide })}
                    className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                      criteria.tide === tide ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background hover:border-primary/50'
                    }`}
                    data-testid={`button-tide-${tide}`}
                  >{tide}</button>
                ))}
                {isOptionsLoading && <span className="text-xs text-muted-foreground">물때 목록을 불러오는 중입니다.</span>}
              </div>
              </MobileSection>
            </div>
            <div className="grid shrink-0 grid-cols-2 gap-2 sm:flex">
              <button
                type="button"
                onClick={onForceRefresh}
                disabled={isRefreshingAll || isOptionsRefreshing}
                title="예약처 전체를 스캔하여 새로 추가된 선박과 항구 목록을 찾아 업데이트합니다"
                className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-input px-3 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-70 sm:h-10 sm:px-4 sm:text-sm"
                data-testid="button-force-refresh"
              >
                <RefreshCw size={14} className={isRefreshingAll || isOptionsRefreshing ? 'animate-spin' : undefined} />
                {isRefreshingAll || isOptionsRefreshing ? '신규 선박 찾는 중...' : '신규 선박 찾기'}
              </button>
              <button type="button" onClick={clearAll} className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-input px-3 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground sm:h-10 sm:px-4 sm:text-sm" data-testid="button-reset-filters">
                <RefreshCw size={14} /> 초기화
              </button>
              <button type="submit" className="order-first col-span-2 flex h-12 items-center justify-center gap-2 rounded-lg bg-primary px-5 text-base font-bold sm:order-none sm:col-span-1 sm:h-10 sm:text-sm text-primary-foreground shadow-sm transition hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 disabled:cursor-wait disabled:opacity-70" disabled={isFetching} data-testid="button-search-schedules">
                {isFetching ? <RefreshCw size={15} className="animate-spin" /> : <Search size={15} />}
                {isFetching ? '찾는 중' : '자리 찾기'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </section>
  );
}

// 바다타임(badatime.com)에서 가져온 실측 조류 세기(%). 백엔드가 항구+날짜로
// badatime을 조회해 채워주며, 매핑 안 된 항구이거나 조회 실패 시 null이다.
function TideStrength({ percent }: { percent: number | null }) {
  if (percent === null) return null;
  // 세기가 강해질수록 primary(teal) → accent(amber) 색조로 자연스럽게 이어지도록 보간.
  const hue = 174 + ((37 - 174) * percent) / 100;
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={`조류 세기 ${percent}% (바다타임 기준)`}
      data-testid="indicator-tide-strength"
    >
      <span className="h-1.5 w-8 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full" style={{ width: `${percent}%`, backgroundColor: `hsl(${hue.toFixed(0)} 70% 45%)` }} />
      </span>
      <span className="text-xs font-semibold text-muted-foreground">{percent}%</span>
    </span>
  );
}

function ScheduleRow({ schedule }: { schedule: FishingSchedule }) {
  const seatState = schedule.remainingSeats === null ? '확인 필요' : schedule.remainingSeats === 0 ? '마감' : `${schedule.remainingSeats}석`;
  const seatClass = schedule.remainingSeats === null ? 'bg-muted text-muted-foreground' : schedule.remainingSeats === 0 ? 'bg-destructive/10 text-destructive' : schedule.remainingSeats <= 3 ? 'bg-accent/20 text-[#966516]' : 'bg-primary/10 text-primary';
  return (
    <div className="group grid gap-2 border-b border-border px-4 py-4 transition-colors last:border-0 hover:bg-muted/35 md:grid-cols-[1.1fr_.9fr_1fr_1.1fr_.85fr_1fr_110px] md:items-center md:gap-4 md:px-5 max-md:gap-1.5 max-md:py-3" data-testid={`row-schedule-${schedule.id}`}>
      <div className="flex items-start justify-between md:block">
        <div>
          <p className="text-sm font-bold">{formatDate(schedule.departureDate)} <span className="font-medium text-muted-foreground">{schedule.weekday}</span></p>
          <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><MapPin size={12} />{schedule.port}</p>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold md:hidden ${seatClass}`}>{seatState}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 md:contents">
      <div className="flex items-center gap-2 text-sm"><span>{schedule.region}</span></div>
      <div className="flex items-center gap-2 text-sm"><span className="font-semibold">{schedule.vessel}</span></div>
      <div className="flex min-w-0 items-center gap-2 text-sm">{schedule.operatorUrl ? <a href={schedule.operatorUrl} target="_blank" rel="noreferrer" className="truncate font-medium hover:text-primary hover:underline">{schedule.operator}</a> : <span className="truncate">{schedule.operator}</span>}</div>
      <div className="flex items-center gap-2 text-sm"><span className="rounded-md bg-secondary px-2 py-1 text-xs font-semibold text-secondary-foreground">{schedule.genre}</span></div>
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <div className="flex items-center gap-2"><span className="text-xs text-muted-foreground md:hidden">물때</span><span>{schedule.tide}</span><TideStrength percent={schedule.tideStrengthPercent} /></div>
        {schedule.tideRange ? <p className="text-[11px] leading-tight text-muted-foreground" title="낚시 시간(06~18시)의 간조·만조와 높이 차이 (바다타임 기준)" data-testid="text-tide-range">{schedule.tideRange}</p> : null}
      </div>
      <div className="flex items-center justify-between gap-2 pt-2 md:justify-end md:pt-0">
        <span className={`hidden rounded-full px-2.5 py-1 text-xs font-bold md:inline-flex ${seatClass}`}>{seatState}</span>
        {schedule.bookingUrl && schedule.remainingSeats !== 0 ? (
          <a href={schedule.bookingUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 rounded-lg bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground transition hover:opacity-90 md:rounded-none md:bg-transparent md:p-0 md:text-xs md:text-primary md:opacity-0 md:group-hover:translate-x-0.5 md:group-hover:opacity-100 md:hover:underline" data-testid={`link-book-${schedule.id}`}>
            예약 <ArrowUpRight size={13} />
          </a>
        ) : <span className="text-[11px] text-muted-foreground md:hidden">{schedule.source}</span>}
      </div>
    </div>
  );
}

// 일정 조회가 통째로 실패했을 때 서버가 함께 알려 준 "직접 열어 볼 수 있는" 예약처 목록(502 본문의 unavailable).
// 서버가 예전 버전이거나 다른 종류의 오류면 비어 있다. 모양이 이상한 항목은 건너뛴다.
function readUnavailableSources(error: unknown): UnavailableSource[] {
  if (!error || typeof error !== "object") return [];
  const data = (error as { data?: unknown }).data;
  const list = data && typeof data === "object" ? (data as { unavailable?: unknown }).unavailable : undefined;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is UnavailableSource =>
      !!item && typeof item === "object" && typeof (item as UnavailableSource).name === "string",
  );
}

// 끝내 불러오지 못한 예약처를 "직접 열기" 링크로 보여 준다. 주소가 이상해 링크를 못 만드는 예약처는 이름만 보여 준다.
function UnavailableSourceLinks({ sources, centered = false }: { sources: UnavailableSource[]; centered?: boolean }) {
  if (!sources.length) return null;
  return (
    <div className="mt-3" data-testid="unavailable-sources">
      <p className="text-xs font-semibold">불러오지 못한 예약처는 직접 열어서 확인해 보세요</p>
      <ul className={`mt-2 flex flex-wrap gap-2 ${centered ? 'justify-center' : ''}`}>
        {sources.map((source) => (
          <li key={`${source.name}|${source.url ?? ''}`}>
            {source.url ? (
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full border border-input bg-card px-3 py-1.5 text-xs font-semibold text-primary hover:bg-muted"
                data-testid={`link-open-source-${source.name}`}
              >
                {source.name} <ArrowUpRight size={12} />
              </a>
            ) : (
              <span className="inline-flex rounded-full border border-dashed border-input px-3 py-1.5 text-xs text-muted-foreground">{source.name}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// 검색 요청이 실패했을 때 오류 카드에 덧붙일 원인 한 줄. 우리 서버가 직접 답한 오류(JSON)와, 서버가 아예
// 응답하지 못한 경우(켜지는 중·재시작·네트워크 문제)를 구분해서 알려 준다. 스크린샷만으로 원인을 가리기 위한 용도.
function describeSearchError(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const { status, data } = error as { status?: unknown; data?: unknown };
  const body = data && typeof data === "object" ? (data as { error?: unknown; detail?: unknown }) : null;
  const message = typeof body?.error === "string" ? body.error : "";
  if (typeof status === "number") {
    if (typeof body?.detail === "string" && body.detail) return body.detail;
    if (status >= 400 && status < 500 && message) return message;
    if (message) return `서버 오류 (HTTP ${status}). 원인은 서버 로그에서 확인할 수 있어요.`;
    return `서버가 응답하지 못했어요 (HTTP ${status}). 서버가 켜지는 중이거나 다시 시작되는 중일 수 있어요.`;
  }
  return "서버에 연결하지 못했어요. 인터넷 연결이나 서버 상태를 확인해 주세요.";
}

// 경고는 한 줄로 요약하고, 눌러야 자세한 내용과 직접 열기 링크를 보여 준다.
function WarningBanner({ warning, sources }: { warning: string | null; sources: UnavailableSource[] }) {
  const [open, setOpen] = useState(false);
  const summary = sources.length ? `예약처 ${sources.length}곳은 아직 못 불러왔어요` : '일부 예약처가 아직 불러와지는 중이에요';
  return (
    <div className="border-b border-accent/30 bg-accent/10 px-4 py-2.5 text-sm text-[#765019]" data-testid="warning-banner">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between gap-2 text-left font-semibold">
        <span className="flex items-center gap-2"><Info size={15} className="shrink-0" />{summary}</span>
        <span className="flex items-center gap-1 text-xs">{open ? '접기' : '자세히'}<ChevronDown size={14} className={open ? 'rotate-180' : ''} /></span>
      </button>
      {open && (
        <div className="mt-2 text-xs leading-5">
          {warning ? <p>{warning}</p> : null}
          <UnavailableSourceLinks sources={sources} />
        </div>
      )}
    </div>
  );
}

function ScheduleResults({
  data,
  isLoading,
  isError,
  error,
  hasSearched,
  onRetry,
}: {
  data?: { items: FishingSchedule[]; total: number; searchedAt: string; source: string; cachedUntil: string | null; warning: string | null; unavailableSources?: UnavailableSource[] };
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  hasSearched: boolean;
  onRetry: () => void;
}) {
  if (!hasSearched) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card px-6 py-20 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Search size={25} /></div>
        <h3 className="font-bold">검색 조건을 설정해 주세요</h3>
        <p className="mt-1 max-w-sm text-sm leading-6 text-muted-foreground">기간과 출항 항구·선박 조건을 정한 뒤 '자리 찾기'를 누르면 출항 일정을 조회합니다.</p>
      </div>
    );
  }
  if (isLoading) return <SeatRadar />;
  if (isError) {
    const reason = describeSearchError(error);
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-destructive/25 bg-card px-6 py-16 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive"><CircleAlert size={22} /></div>
        <h3 className="font-bold">일정을 불러오지 못했습니다</h3>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">예약처 연결이 잠시 불안정합니다. 같은 조건으로 다시 시도해 주세요.</p>
        {reason && <p className="mt-3 max-w-md rounded-lg bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground" data-testid="text-search-error-detail">원인: {reason}</p>}
        <UnavailableSourceLinks sources={readUnavailableSources(error)} centered />
        <button onClick={onRetry} className="mt-5 flex items-center gap-2 rounded-lg border border-input px-4 py-2 text-sm font-semibold hover:bg-muted" data-testid="button-retry-search"><RefreshCw size={14} /> 다시 시도</button>
      </div>
    );
  }
  if (!data?.items?.length) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card px-6 py-20 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Compass size={25} /></div>
        <h3 className="font-bold">조건에 맞는 배가 없습니다</h3>
        <p className="mt-1 max-w-sm text-sm leading-6 text-muted-foreground">기간을 넓히거나 출항 항구·선박 필터를 하나씩 해제하면 더 많은 출항을 확인할 수 있습니다.</p>
        {/* 일부 예약처를 못 불러왔거나 응답이 늦은 경우, 결과가 0건이어도 그 이유를 같이 보여 준다 */}
        {data?.warning && <div className="mt-5 flex max-w-md items-start gap-2 rounded-lg border border-accent/30 bg-accent/10 px-4 py-3 text-left text-xs leading-5 text-[#765019]" data-testid="text-empty-warning"><Info size={15} className="mt-0.5 shrink-0" />{data.warning}</div>}
        <UnavailableSourceLinks sources={data?.unavailableSources ?? []} centered />
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_8px_30px_hsl(214_42%_18%_/_0.04)]">
      {(data.warning || !!data.unavailableSources?.length) && <WarningBanner warning={data.warning} sources={data.unavailableSources ?? []} />}
      <div className="hidden grid-cols-[1.1fr_.9fr_1fr_1.1fr_.85fr_1fr_110px] gap-4 border-b border-border bg-muted/40 px-5 py-3 text-[10px] font-bold uppercase tracking-[0.13em] text-muted-foreground md:grid">
        <span>출항일</span><span>지역</span><span>선박</span><span>운영사</span><span>장르</span><span>물때</span><span className="text-right">잔여</span>
      </div>
      {data.items?.map((schedule) => <ScheduleRow schedule={schedule} key={schedule.id} />)}
    </div>
  );
}

function Home() {
  const [saved] = useState(loadSavedFilters);
  const [criteria, setCriteria] = useState<Criteria>(saved.criteria);
  const [appliedParams, setAppliedParams] = useState<Criteria>(initialCriteria);
  const [onlyOpen, setOnlyOpen] = useState(saved.onlyOpen);
  const [weekdays, setWeekdays] = useState<number[]>(saved.weekdays);
  const [appliedWeekdays, setAppliedWeekdays] = useState<number[]>([]);
  const [showSourceManager, setShowSourceManager] = useState(false);
  const [showAutoBooking, setShowAutoBooking] = useState(false);
  const [showTide, setShowTide] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showCatch, setShowCatch] = useState(false);
  const [noPerm, setNoPerm] = useState(false);
  const { user, logout } = useAuth();
  const canBook = Boolean(user?.canBook);
  const [isRefreshingAll, setIsRefreshingAll] = useState(false);
  // 사이트 진입 시 자동으로 일정을 조회하지 않고, "자리 찾기"를 눌렀을 때만 조회합니다.
  const [hasSearched, setHasSearched] = useState(false);
  const optionsQuery = useGetFishingFilterOptions({
    query: {
      queryKey: getGetFishingFilterOptionsQueryKey(),
      refetchInterval: (query) => query.state.data?.refreshing ? FILTER_OPTIONS_POLL_INTERVAL_MS : false,
      refetchIntervalInBackground: false,
    },
  });
  const searchQuery = useSearchFishingSchedules(appliedParams, {
    query: { queryKey: getSearchFishingSchedulesQueryKey(appliedParams), retry: 1, enabled: hasSearched },
  });
  const options = optionsQuery.data;
  // 요일 필터는 서버에 보내지 않고, 이미 받아온 기간 전체 결과에서 화면에
  // 표시하기 직전에만 걸러낸다 (기간을 넓게 잡고 특정 요일만 보고 싶을 때 사용).
  // item.departureDate를 브라우저에서 다시 Date로 파싱해 getDay()를 구하면
  // 브라우저 시간대/파싱 방식에 따라 어긋날 수 있으므로, 백엔드가 원문 사이트에서
  // 직접 읽어온 정확한 요일 텍스트(item.weekday, 예: "토요일")로 비교한다.
  const data = useMemo(() => {
    const raw = searchQuery.data;
    if (!raw || (appliedWeekdays.length === 0 && !onlyOpen)) return raw;
    const selectedLabels = new Set(appliedWeekdays.map((day) => WEEKDAY_FULL_LABELS[day]));
    const items = raw.items.filter((item) => (appliedWeekdays.length === 0 || selectedLabels.has(item.weekday)) && (!onlyOpen || item.remainingSeats !== 0));
    return { ...raw, items, total: items.length };
  }, [searchQuery.data, appliedWeekdays, onlyOpen]);
  const activeFilterCount =
    (criteria.region?.length ?? 0) + (criteria.ship?.length ?? 0) + (criteria.port ? 1 : 0) + (criteria.tide ? 1 : 0) + (weekdays.length ? 1 : 0);
  const rangeLabel = useMemo(
    () => (appliedParams.startDate && appliedParams.endDate ? `${formatDate(appliedParams.startDate)} — ${formatDate(appliedParams.endDate)}` : '기간 미선택'),
    [appliedParams.endDate, appliedParams.startDate],
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextParams = { ...criteria };
    // 조건이 이전과 완전히 똑같으면 쿼리 키가 안 바뀌어서 React Query가 "이미
    // 있는 결과"로 판단해 자동으로 다시 조회하지 않는다. 이 경우엔 직접 강제
    // 새로고침해서 "자리 찾기"를 다시 눌렀을 때 항상 반응하도록 한다.
    const unchanged = hasSearched && JSON.stringify(nextParams) === JSON.stringify(appliedParams);
    setAppliedParams(nextParams);
    setAppliedWeekdays(weekdays);
    saveFilters(criteria, weekdays, onlyOpen);
    setHasSearched(true);
    window.setTimeout(() => document.getElementById('section-results')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
    if (unchanged) {
      searchQuery.refetch();
    }
  };
  // 검색이 성공적으로 끝날 때마다 선박/물때 필터 목록도 함께 새로고침한다.
  // 백엔드가 방금 검색된 결과의 선박 정보를 필터 목록에 반영해두므로, 검색
  // 직후 다시 물어봐야 화면의 "선박" 목록에도 그 결과가 나타난다.
  useEffect(() => {
    if (hasSearched && searchQuery.isSuccess) {
      optionsQuery.refetch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery.dataUpdatedAt]);
  // 응답이 늦은 예약처가 있어 일부만 먼저 받았다면, 잠시 뒤 자동으로 다시 조회해 나머지를 채운다.
  // 다시 조회하는 동안에는 이미 받은 결과가 그대로 보이고, 버튼은 "찾는 중"으로 바뀐다.
  useAutoRetryWhilePending({
    enabled: hasSearched,
    isFetching: searchQuery.isFetching,
    warning: searchQuery.data?.warning,
    dataUpdatedAt: searchQuery.dataUpdatedAt,
    // "자리 찾기"를 누를 때마다(같은 조건이어도) appliedParams가 새 객체로 바뀐다.
    resetKey: appliedParams,
    refetch: searchQuery.refetch,
  });
  const reset = () => {
    setCriteria(initialCriteria);
    setAppliedParams(initialCriteria);
    setOnlyOpen(false);
    saveFilters(initialCriteria, [], false);
    setWeekdays([]);
    setAppliedWeekdays([]);
    setHasSearched(false);
  };
  // 서버의 캐시(20분 유지)를 비우고, 모든 예약처를 처음부터 다시 스크래핑하도록 강제한다.
  const forceRefreshAll = async () => {
    setIsRefreshingAll(true);
    try {
      await fetch('/api/fishing/cache/refresh', { method: 'POST' });
      await Promise.all([optionsQuery.refetch(), hasSearched ? searchQuery.refetch() : Promise.resolve()]);
    } finally {
      setIsRefreshingAll(false);
    }
  };

  return (
    <div className="noise-layer app-shell min-h-[100dvh] overflow-x-clip text-foreground">
      <header className="border-b border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="mx-auto flex h-[72px] max-w-[1440px] items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground shadow-[0_8px_22px_hsl(166_66%_47%_/_0.2)]">
              <Anchor size={20} strokeWidth={2.3} />
              <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-sidebar bg-accent" />
            </div>
            <div>
              <div className="flex items-center gap-2"><span className="font-serif text-lg font-bold tracking-tight">바다자리</span><span className="rounded-sm border border-sidebar-border px-1.5 py-0.5 text-[9px] font-bold tracking-[0.14em] text-sidebar-primary">DESK</span></div>
              <p className="hidden text-[10px] tracking-[0.16em] text-sidebar-foreground/55 sm:block">COASTAL SEAT INTELLIGENCE</p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs text-sidebar-foreground/65">
            <div className="hidden items-center gap-2 md:flex"><span className="h-1.5 w-1.5 rounded-full bg-sidebar-primary" />실시간 예약처 연결됨</div>
            <div className="hidden h-8 w-px bg-sidebar-border sm:block" />
            <button type="button" onClick={() => (canBook ? (setShowAdmin(false), setShowCatch(false), setShowSourceManager(true)) : setNoPerm(true))} className="hidden items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sidebar-accent sm:flex" data-testid="button-manage-sources"><Settings2 size={15} />예약처 관리</button>
            <button type="button" onClick={() => (canBook ? (setShowAdmin(false), setShowCatch(false), setShowAutoBooking(true)) : setNoPerm(true))} className="hidden items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sidebar-accent sm:flex" data-testid="button-auto-booking">자동 예약</button>
            <button type="button" onClick={() => { setShowAdmin(false); setShowCatch(false); setShowTide(true); }} className="hidden items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sidebar-accent sm:flex" data-testid="button-tide"><Waves size={15} />물때 정보</button>
            <button type="button" onClick={() => { setShowAdmin(false); setShowTide(false); setShowCatch(true); }} className="hidden items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sidebar-accent sm:flex" data-testid="button-catch"><Fish size={15} />조황</button>
            {user?.isAdmin && <button type="button" onClick={() => setShowAdmin(true)} className="hidden items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sidebar-accent sm:flex" data-testid="button-admin-users"><Users size={15} />계정 관리</button>}
            <div className="hidden h-8 w-px bg-sidebar-border sm:block" />
            <button type="button" onClick={() => void logout()} className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 hover:bg-sidebar-accent" data-testid="button-logout" aria-label="로그아웃"><span className="max-w-[6rem] truncate">{user?.username}</span><LogOut size={15} /></button>
          </div>
        </div>
      </header>

      {showCatch ? (
        <CatchInsights onBack={() => setShowCatch(false)} />
      ) : showAdmin && user?.isAdmin ? (
        <AdminUsers onBack={() => setShowAdmin(false)} />
      ) : showTide ? (
        <TideTable onBack={() => setShowTide(false)} />
      ) : showAutoBooking && canBook ? (
        <AutoBooking onBack={() => setShowAutoBooking(false)} />
      ) : showSourceManager && canBook ? (
        <SourceManager onBack={() => setShowSourceManager(false)} />
      ) : (
      <main className="pb-12">
        <section className="mx-auto max-w-[1440px] px-4 pb-4 pt-5 sm:px-6 sm:pb-7 sm:pt-10 lg:px-8">
          <div className="flex flex-col justify-between gap-3 md:flex-row md:items-end md:gap-5">
            <div className="screen-reveal">
              <div className="mb-3 hidden items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-primary sm:flex"><span className="h-px w-6 bg-primary" />Open seat radar</div>
              <h1 className="max-w-2xl font-serif text-[clamp(1.6rem,4.5vw,3.8rem)] font-bold leading-[1.02] tracking-[-0.045em]">이번 출항,<br /><span className="text-primary">탈 수 있는 자리</span>부터.</h1>
              <p className="mt-4 hidden max-w-xl text-sm leading-6 text-muted-foreground sm:block sm:text-base">흩어진 예약처를 한 번에 살펴보고, 실제로 예약할 가치가 있는 출항만 빠르게 비교하세요.</p>
            </div>
            <div className="screen-reveal-delay flex items-center gap-2 text-xs md:gap-3 md:pb-1">
              <div className="rounded-xl border border-border bg-card px-3 py-2 md:px-4 md:py-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.13em] text-muted-foreground">Last checked</p>
                <p className="mono mt-1 text-sm font-medium">{formatSearchedAt(data?.searchedAt)}</p>
              </div>
              <div className="rounded-xl border border-border bg-card px-3 py-2 md:px-4 md:py-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.13em] text-muted-foreground">Source</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold"><span className="h-1.5 w-1.5 rounded-full bg-primary" />{data?.source ?? '연결 대기'}</p>
              </div>
            </div>
          </div>
        </section>

        <SearchForm criteria={criteria} setCriteria={setCriteria} options={options} isOptionsLoading={optionsQuery.isLoading} isOptionsRefreshing={options?.refreshing ?? false} onSubmit={submit} onReset={reset} isFetching={searchQuery.isFetching} weekdays={weekdays} setWeekdays={setWeekdays} onForceRefresh={forceRefreshAll} isRefreshingAll={isRefreshingAll} />

        <section id="section-results" className="mx-auto max-w-[1440px] scroll-mt-3 px-4 pt-2 sm:px-6 lg:px-8">
          <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-serif text-xl font-bold tracking-tight">출항 일정</h2>
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary" data-testid="text-result-count">{!hasSearched || searchQuery.isLoading ? '—' : `${data?.total ?? 0}건`}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground"><CalendarDays size={12} className="mr-1 inline" />{rangeLabel} · {activeFilterCount ? `필터 ${activeFilterCount}개 적용` : '전체 조건'} </p>
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <label className="flex cursor-pointer items-center gap-2 rounded-full border border-input bg-card px-3 py-1.5 text-sm font-semibold text-foreground" data-testid="toggle-only-open">
                <input type="checkbox" className="h-4 w-4 accent-[hsl(174_58%_32%)]" checked={onlyOpen} onChange={(e) => { setOnlyOpen(e.target.checked); saveFilters(criteria, weekdays, e.target.checked); }} />
                마감 제외
              </label>
              <span className="hidden items-center gap-1.5 sm:flex"><Sparkles size={13} className="text-accent-foreground" /> 출항일 기준 정렬</span>
              {data?.cachedUntil && <span className="hidden items-center gap-1.5 sm:flex"><RefreshCw size={12} /> {formatSearchedAt(data.cachedUntil)}까지 캐시</span>}
            </div>
          </div>
          <ScheduleResults data={data} isLoading={hasSearched && searchQuery.isLoading} isError={hasSearched && searchQuery.isError} error={searchQuery.error} hasSearched={hasSearched} onRetry={() => searchQuery.refetch()} />
        </section>
      </main>
      )}
      <nav className="fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden" style={{ gridTemplateColumns: `repeat(${user?.isAdmin ? 6 : 5}, minmax(0, 1fr))` }} aria-label="메뉴" data-testid="tab-bar">
        {(() => {
          const none = !showTide && !showAutoBooking && !showSourceManager && !showAdmin && !showCatch;
          const only = (set: 'tide' | 'auto' | 'src' | 'admin' | 'catch' | 'none') => {
            setShowCatch(set === 'catch');
            setShowTide(set === 'tide');
            setShowAutoBooking(set === 'auto');
            setShowSourceManager(set === 'src');
            setShowAdmin(set === 'admin');
          };
          const tabs: Array<readonly [string, typeof Search, boolean, () => void, string]> = [
            ['조회', Search, none, () => only('none'), 'tab-search'],
            ['자동 예약', Ship, showAutoBooking && canBook, () => (canBook ? only('auto') : setNoPerm(true)), 'button-mobile-auto-booking'],
            ['물때', Waves, showTide, () => only('tide'), 'button-mobile-tide'],
            ['조황', Fish, showCatch, () => only('catch'), 'button-mobile-catch'],
            ['예약처', Settings2, showSourceManager && canBook, () => (canBook ? only('src') : setNoPerm(true)), 'button-mobile-menu'],
          ];
          if (user?.isAdmin) tabs.push(['계정', Users, showAdmin, () => only('admin'), 'button-mobile-admin']);
          return tabs.map(([label, Icon, active, go, id]) => (
            <button key={id} type="button" onClick={go} className={`flex flex-col items-center gap-0.5 py-2 text-xs font-semibold ${active ? 'text-primary' : 'text-muted-foreground'}`} data-testid={id} aria-current={active ? 'page' : undefined}>
              <Icon size={20} />{label}
            </button>
          ));
        })()}
      </nav>
      <AlertDialog open={noPerm} onOpenChange={setNoPerm}>
        <AlertDialogContent data-testid="dialog-no-permission">
          <AlertDialogHeader>
            <AlertDialogTitle>권한이 없습니다</AlertDialogTitle>
            <AlertDialogDescription>권한이 없습니다. 관리자에게 문의하세요.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction data-testid="button-no-permission-ok">확인</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div className="h-16 sm:hidden" aria-hidden />
      <footer className="border-t border-border bg-card/60">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-2 px-4 py-5 text-[11px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p className="flex items-center gap-1.5"><Fish size={13} />바다자리 · 출항 정보는 각 운영사 예약처를 기준으로 합니다.</p>
          <p className="flex items-center gap-1.5"><Ship size={13} />마지막 확인 시각을 꼭 확인하세요.</p>
        </div>
      </footer>
    </div>
  );
}

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

const clearQueryCache = () => {
  queryClient.clear();
  clearSaved(); // 다른 계정이 같은 폰에서 로그인해도 이전 기록이 보이지 않게
};

function Gate() {
  const { user } = useAuth();
  return user ? <Router /> : <LoginPage />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <AuthProvider loading={<div className="min-h-screen bg-background" />} onLoggedOut={clearQueryCache}>
            <Gate />
          </AuthProvider>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
