// 년·월을 눌러서 바로 고를 수 있는 달력.
// ‹ › 화살표는 그대로 쓰고, 가운데 "2026년 12월"을 누르면 년·월 선택판이 열린다.
import { createContext, useContext, useState, type ComponentProps, type CSSProperties } from 'react';
import { ChevronDown } from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';

const OpenPicker = createContext<() => void>(() => {});

function CaptionButton({ children, className, ...rest }: ComponentProps<'span'>) {
  const open = useContext(OpenPicker);
  return (
    // 화살표 줄이 달력 위에 겹쳐 있어서 z-10 으로 올려야 눌린다
    <button type="button" onClick={open} className="relative z-10 flex h-(--cell-size) items-center gap-1 rounded-md border border-input px-3 hover:bg-muted" data-testid="button-month-picker">
      <span {...rest} className={className}>{children}</span>
      <ChevronDown size={14} className="text-muted-foreground" aria-hidden />
    </button>
  );
}

const cell = 'h-12 rounded-lg border text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-35';
const tone = (on: boolean) => (on ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background hover:bg-muted');

export function JumpCalendar({ defaultMonth, minMonth, ...props }: ComponentProps<typeof Calendar> & { minMonth?: Date }) {
  const [month, setMonth] = useState<Date>(() => defaultMonth ?? new Date());
  // null 이면 달력, 숫자면 그 해의 월을 고르는 중
  const [pickYear, setPickYear] = useState<number | null>(null);

  if (pickYear !== null) {
    const thisYear = new Date().getFullYear();
    const years = [...new Set([thisYear, thisYear + 1, thisYear + 2, month.getFullYear()])].sort();
    return (
      <div className="p-3 [--cell-size:2rem]" style={{ ...(props.style as CSSProperties | undefined), width: 'calc(var(--cell-size) * 7 + 1.5rem)' }} data-testid="month-picker">
        <p className="mb-2 text-center text-sm font-bold">년도와 월을 골라 주세요</p>
        <div className="grid grid-cols-3 gap-1.5">
          {years.map((y) => (
            <button key={y} type="button" onClick={() => setPickYear(y)} aria-pressed={y === pickYear} className={`${cell} ${tone(y === pickYear)}`} data-testid={`pick-year-${y}`}>
              {y}년
            </button>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-3 gap-1.5 border-t border-border pt-3">
          {Array.from({ length: 12 }, (_, m) => {
            const current = month.getFullYear() === pickYear && month.getMonth() === m;
            // 그 달의 마지막 날이 최소 날짜보다 앞이면 지난 달
            const past = !!minMonth && new Date(pickYear, m + 1, 0, 23, 59) < minMonth;
            return (
              <button
                key={m}
                type="button"
                disabled={past}
                aria-pressed={current}
                onClick={() => {
                  setMonth(new Date(pickYear, m, 1));
                  setPickYear(null);
                }}
                className={`${cell} ${tone(current)}`}
                data-testid={`pick-month-${m + 1}`}
              >
                {m + 1}월
              </button>
            );
          })}
        </div>
        <button type="button" onClick={() => setPickYear(null)} className="mt-3 h-10 w-full rounded-lg text-sm font-semibold text-muted-foreground hover:bg-muted" data-testid="pick-cancel">
          달력으로 돌아가기
        </button>
      </div>
    );
  }

  return (
    <OpenPicker.Provider value={() => setPickYear(month.getFullYear())}>
      <Calendar
        {...props}
        month={month}
        onMonthChange={setMonth}
        formatters={{ formatCaption: (d: Date) => `${d.getFullYear()}년 ${d.getMonth() + 1}월`, ...props.formatters }}
        components={{ CaptionLabel: CaptionButton, ...props.components }}
      />
    </OpenPicker.Provider>
  );
}
