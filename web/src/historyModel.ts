import type { HistoryEvent, HistoryResult } from "./api";

function eventIdentity(event: HistoryEvent): string {
  return `${event.action}\0${event.agentUploadId}\0${event.key}\0${event.occurredAt}`;
}

export function mergeHistoryResults(current: HistoryResult, next: HistoryResult): HistoryResult {
  const events = [...current.events];
  const known = new Set(events.map(eventIdentity));
  for (const event of next.events) {
    const identity = eventIdentity(event);
    if (!known.has(identity)) {
      known.add(identity);
      events.push(event);
    }
  }
  return { events, cursor: next.cursor };
}

export function historyEventIdentity(event: HistoryEvent): string {
  return eventIdentity(event);
}

export function formatHistoryTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
