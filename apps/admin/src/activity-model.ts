// Pure logic for the shop Activity tab (docs/features/activity-log).
import { activityLabel } from "@invento/shared";
import { indiaDateTime } from "./format.ts";

export type ActivityItem = {
  id: string;
  createdAt: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  viaSupport: boolean;
  actor: { id: string; name: string };
};
export type ActivityPage = {
  items: ActivityItem[];
  nextCursor: string | null;
  actors?: { id: string; name: string }[];
};
export type ActivityFilters = { type: string; actorId: string };

/** "/activity?type=sale&cursor=…"; empty filters are left out. */
export function activityPath(filters: ActivityFilters, cursor?: string): string {
  const query = new URLSearchParams();
  if (filters.type) query.set("type", filters.type);
  if (filters.actorId) query.set("actorId", filters.actorId);
  if (cursor) query.set("cursor", cursor);
  const text = query.toString();
  return text ? `/activity?${text}` : "/activity";
}

/** One table row: when (India time), who, the action's label and its summary. */
export function activityRow(item: ActivityItem) {
  return {
    id: item.id,
    when: indiaDateTime(item.createdAt),
    who: item.viaSupport ? `${item.actor.name} (platform support)` : item.actor.name,
    action: activityLabel(item.action),
    summary: item.summary,
  };
}

/** Older lines appended below; a line already shown is not repeated. */
export function mergePages<T extends { id: string }>(shown: T[], next: T[]): T[] {
  const seen = new Set(shown.map((row) => row.id));
  return [...shown, ...next.filter((row) => !seen.has(row.id))];
}
