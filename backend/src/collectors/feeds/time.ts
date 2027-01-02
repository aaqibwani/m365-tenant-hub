/** Milliseconds, or NaN. Rejects Graph placeholder dates and loose strings. */
export function timeOf(value: unknown): number {
  const match = typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i.exec(value) : null;
  if (!match) return Number.NaN;
  const t = Date.parse(match[1] ? match[0] : `${match[0]}Z`);
  return t > Date.UTC(2000, 0, 1) ? t : Number.NaN;
}

export const isoSeconds = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** ISO 8601 durations used on call records (for example PT0.03S, PT1.5S, PT2M). */
export function jitterMs(value: unknown): number {
  if (typeof value !== 'string' || !/^PT(?=\d)(?:\d+M)?(?:\d+(?:\.\d+)?S)?$/.test(value)) return Number.NaN;
  const m = /(\d+)M/.exec(value);
  const s = /(\d+(?:\.\d+)?)S/.exec(value);
  return (m ? Number(m[1]) * 60_000 : 0) + (s ? Number(s[1]) * 1000 : 0);
}

export const median = (values: number[]) => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};