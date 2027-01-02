const word = (value: unknown) => (typeof value === 'string' && /^\w{1,40}$/.test(value) ? value : undefined);
const code = (e: unknown) => word((e as { code?: unknown } | null)?.code);

/** Postgres uses codes of five characters, such as 23514. */
export const isDatabaseError = (e: unknown) => /^[0-9A-Z]{5}$/.test(code(e) ?? '');

// Fixed texts of this code and its libraries. Only the matched part is logged, never the rest of a message.
const KNOWN = [
  /^(?:Graph|Exchange) \d{3}\b/,
  /^timeout exceeded when trying to connect/,
  /^Connection terminated(?: unexpectedly| due to connection timeout)?/,
  /^Query read timeout/,
  /^The operation was aborted(?: due to timeout)?/,
  /^fetch failed/,
  /^Incomplete (?:Graph (?:pagination|response|report(?: row)?|batch)|Defender response)$/,
  /^Invalid (?:Graph (?:endpoint|continuation|report columns|deletion flag|batch path)|report redirect)$/,
  /^(?:Graph retry deferred|Graph count unavailable|Failed to acquire Graph access token|Authentication service temporarily unavailable)$/,
];

/** File names and lines of up to three frames, nearest first, so that a shared helper does not hide its caller. The message is cut off first, because the stack repeats it. */
function origin({ stack = '', message }: Error) {
  const at = stack.indexOf(message);
  const frames = at < 0 ? '' : stack.slice(at + message.length);
  const found = [...frames.matchAll(/^\s+at (.*?)([\w.-]{1,60}\.[cm]?[jt]s):(\d+):\d+\)?$/gm)];
  // One line of the Graph client is enough. More would push out the collector that called it.
  const own = found
    .filter(([, path]) => !/node_modules|node:/.test(path))
    .filter(([, , file], i, all) => !/^graph\.[jt]s$/.test(file) || i === all.findIndex(([, , other]) => other === file));
  const places = (own.length ? own.slice(0, 3) : found.slice(0, 1)).map(([, , file, line]) => `${file}:${line}`);
  return places.length ? `at ${places.join(' < ')}` : undefined;
}

const summary = (e: Error) => [word(e.name) ?? 'Error', code(e), KNOWN.map((known) => known.exec(e.message)?.[0]).find(Boolean)];

/**
 * An error without its free text, which can hold names, tokens or addresses. A database error gives only
 * its name and code, because Postgres repeats the values of a row. Others add known texts, their cause
 * and where they started.
 */
export function safeError(e: unknown): string {
  if (!(e instanceof Error)) return 'Unknown error';
  if (isDatabaseError(e)) return [word(e.name) ?? 'Error', code(e)].join(' ');
  const cause = e.cause instanceof Error ? ['caused by', ...(isDatabaseError(e.cause) ? [code(e.cause)] : summary(e.cause))] : [];
  return [...summary(e), ...cause, origin(e)].filter(Boolean).join(' ');
}
