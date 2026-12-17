import ICAL from "ical.js";
import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import type { Event } from "./store.js";
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
// Email and attachments are untrusted data. This module never executes instructions or follows links.
export function invitations(
  content: string,
  account: string,
  message: string,
): Event[] {
  const root = new ICAL.Component(ICAL.parse(content));
  const method = root.getFirstPropertyValue("method");
  if (method && !["REQUEST", "PUBLISH", "CANCEL"].includes(String(method)))
    return [];
  for (const tz of root.getAllSubcomponents("vtimezone")) {
    const id = tz.getFirstPropertyValue("tzid");
    if (typeof id === "string")
      ICAL.TimezoneService.register(new ICAL.Timezone(tz), id);
  }
  return root.getAllSubcomponents("vevent").flatMap((c) => {
    const e = new ICAL.Event(c);
    if (!e.startDate || !e.uid) return [];
    // Recurring invitations require expansion/review; do not silently represent a series as one event.
    const recurring = e.isRecurring() || e.isRecurrenceException();
    const local = (t: ICAL.Time) =>
      t.isDate || t.zone.tzid === "floating"
        ? DateTime.fromISO(t.toString(), { zone: "Asia/Kolkata" })
            .toUTC()
            .toISO()!
        : t.toJSDate().toISOString();
    const start = local(e.startDate);
    const end = local(e.endDate);
    const allDay = e.startDate.isDate;
    const floating = !allDay && e.startDate.zone.tzid === "floating";
    return [
      {
        id: hash(`ics:${e.uid}:${e.recurrenceId?.toString() ?? ""}`),
        account,
        source: "invitation",
        source_id: message,
        title: e.summary || "Calendar invitation",
        start,
        end,
        status:
          method === "CANCEL" ||
          c.getFirstPropertyValue("status") === "CANCELLED"
            ? "cancelled"
            : recurring || floating
              ? "review"
              : "confirmed",
        metadata: JSON.stringify({
          uid: e.uid,
          sequence: c.getFirstPropertyValue("sequence") ?? 0,
          stamp: String(c.getFirstPropertyValue("dtstamp") ?? ""),
          allDay,
          location: e.location,
          transparent: c.getFirstPropertyValue("transp") === "TRANSPARENT",
          recurring,
        }),
        description: [
          e.description,
          e.location,
          recurring
            ? "Recurring invitation: review series in source calendar."
            : "",
          floating
            ? "No resolved timezone; Asia/Kolkata assumed. Review before confirming."
            : "",
        ]
          .filter(Boolean)
          .join("\n")
          .slice(0, 10000),
      },
    ];
  });
}
