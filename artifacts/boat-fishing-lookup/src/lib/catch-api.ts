// 조황·출조 기록 API 호출
export async function call(path: string, init?: RequestInit) {
  const res = await fetch(`/api/catch${path}`, { ...init, headers: { 'content-type': 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `오류 (${res.status})`);
  return body;
}
