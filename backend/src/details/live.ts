import type { DetailSection } from '@hub/shared';
import type { z } from 'zod';
import type { Graph } from '../graph';

export type Read = Omit<DetailSection, 'title' | 'state'>;

/** One Graph read with its own permission, so one missing grant affects one section. */
export interface LiveSection {
  title: string;
  permission: string;
  /** Appended to the path of the item. */
  path: string;
  /** Must pick named fields. Anything it does not return is dropped. */
  read: (body: unknown) => Read;
}

export interface LiveKind {
  /** Stored IDs are checked before they become part of a Graph path. */
  id: z.ZodType<string>;
  base: string;
  /** Shown when Graph returns 404. */
  gone: string;
  sections: LiveSection[];
}

const LIVE_TIMEOUT_MS = 15_000;

/** Live fields for one item. Never throws: a failed read becomes a note on its own section. */
export async function liveSections(
  g: Pick<Graph, 'batch'>, kind: LiveKind | undefined, id: string | undefined, timeoutMs = LIVE_TIMEOUT_MS,
): Promise<DetailSection[]> {
  const parsed = kind?.id.safeParse(id);
  if (!kind || !parsed?.success) return [];
  const { sections, gone } = kind;
  const failed = (title: string, note: string): DetailSection => ({ title, state: 'unavailable', note });

  const base = `${kind.base}/${encodeURIComponent(parsed.data)}`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const responses = await Promise.race([
      g.batch<unknown>(sections.map((s) => base + s.path)),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Live read timed out')), timeoutMs); }),
    ]);
    return sections.map(({ title, permission, read }, i): DetailSection => {
      const { status, body } = responses[i];
      if (status === 401 || status === 403) {
        return { title, state: 'permission', note: `Microsoft Graph denied access. This section needs ${permission} with admin consent.` };
      }
      if (status === 404) return failed(title, gone);
      if (status === 429) return failed(title, 'Microsoft Graph is busy. Try again in a few seconds.');
      if (status !== 200) return failed(title, 'Microsoft Graph did not return this section.');
      try {
        return { title, state: 'ready', ...read(body) };
      } catch {
        return failed(title, 'Microsoft Graph returned an unexpected response.');
      }
    });
  } catch {
    return sections.map((s) => failed(s.title, 'Could not reach Microsoft Graph. Stored details are still shown.'));
  } finally {
    clearTimeout(timer);
  }
}

/** Names from a Graph collection, with a note when the page or the names are incomplete. */
export function names(values: string[], count: number, more: boolean, max = 20): Read {
  const shown = values.filter(Boolean).sort((a, b) => a.localeCompare(b));
  const partial = more || shown.length > max || shown.length < count;
  return {
    values: shown.slice(0, max),
    ...(partial ? { note: `Showing ${Math.min(shown.length, max)} of ${count}${more ? ' or more' : ''}.` } : {}),
  };
}

export const hasMore = (body: unknown) => Boolean((body as Record<string, unknown> | null)?.['@odata.nextLink']);