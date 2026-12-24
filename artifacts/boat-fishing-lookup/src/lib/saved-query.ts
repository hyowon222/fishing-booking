// 마지막으로 받은 값을 이 기기에 남겨 두고 바로 보여 주는 조회.
//   화면을 다시 열면 저장해 둔 값이 먼저 뜨고, staleMs 보다 오래됐을 때만 뒤에서 새로 받는다.
import { useMemo } from 'react';
import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';

const PREFIX = 'badajari.saved.';
const KEEP_PER_GROUP = 4; // 조건을 바꿔 가며 본 결과는 묶음마다 몇 개만 남긴다

type Saved<T> = { at: number; data: T };

function read<T>(key: string): Saved<T> | undefined {
  try {
    const v = JSON.parse(window.localStorage.getItem(PREFIX + key) ?? 'null') as Saved<T> | null;
    return v && typeof v.at === 'number' ? v : undefined;
  } catch {
    return undefined;
  }
}

function keys(start: string): string[] {
  return Object.keys(window.localStorage).filter((k) => k.startsWith(PREFIX + start));
}

function write<T>(group: string, key: string, data: T) {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data }));
    const at = (k: string) => read(k.slice(PREFIX.length))?.at ?? 0;
    keys(group)
      .sort((a, b) => at(b) - at(a))
      .slice(KEEP_PER_GROUP)
      .forEach((k) => window.localStorage.removeItem(k));
  } catch {
    /* 저장 공간이 없거나 막혀 있으면 저장 없이 동작 */
  }
}

/** start 로 시작하는 저장본을 지운다. 비우면 전부 (로그아웃할 때) */
export function clearSaved(start = '') {
  try {
    keys(start).forEach((k) => window.localStorage.removeItem(k));
  } catch {
    /* 무시 */
  }
}

export function useSavedQuery<T>({ group, params, queryKey, queryFn, staleMs }: { group: string; params: string; queryKey: QueryKey; queryFn: () => Promise<T>; staleMs: number }) {
  const key = `${group}${params}`;
  const saved = useMemo(() => read<T>(key), [key]);
  return useQuery({
    queryKey,
    queryFn: async () => {
      const data = await queryFn();
      write(group, key, data);
      return data;
    },
    initialData: saved?.data,
    initialDataUpdatedAt: saved?.at,
    placeholderData: keepPreviousData,
    staleTime: staleMs,
    gcTime: Infinity,
    refetchOnMount: true,
    retry: 1,
  });
}
