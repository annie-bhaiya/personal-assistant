import { parse } from "chrono-node";
import { DateTime } from "luxon";
import { z } from "zod";
import { servings, zone } from "./meals.js";
import { mealNames, type Action } from "./chat-registry.js";
import type { Args } from "./chat-reads.js";

// This stage cannot propose writes, look up records, or emit a factual answer.
// The subject is a hint, never an ID or a source of new search terms.
export const lookupSchema = z.strictObject({
  intent: z.enum(["other", "dining", "schedule", "occasion"]),
  subject: z.string().max(350),
  meal: z.enum(["", ...mealNames]),
});
export const lookupInstructions = `Select the intent of a user request. Return JSON.
- other: any instruction to create, edit, send, delete or take action; also general knowledge, advice, recipes, explanations, web, email, tasks, multiple requests, and anything unrelated.
- dining: which foods the campus kitchen serves at a meal, menu, dining times.
- schedule: the user's daily/weekly agenda or availability of events for a period.
- occasion: asks for the time, date, place or existence of a specific calendar event or activity, even without saying calendar. Copy the full event name as subject.
Use a short literal subject copied from the request or leave empty.
Examples:
Who invented pizza? => other
Give me a pasta recipe for tonight => other
Set up drinks with my friends => other
Read the invitation email => other
Where is the Lantern meetup? => occasion
When does the robotics contest start? => occasion
Is anything planned on Thursday? => schedule
What can I eat at the canteen? => dining
What's in the morning meal? => dining
Reschedule my interview => other
What is a workshop? => other
`;

type Intent = z.infer<typeof lookupSchema>;
export type PreviousLookup = { action: string; args: Args };
const words = (s: string): string[] =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
// Remove question framing, keeping unknown words even if the model omitted them.
const boilerplate = new Set(
  (
    "a an and the for of on at in to about with by from my our i we me you can could would do does did will be is are was were have has any there it its this that s " +
    "please tell show check see get look up find give list know want need pull out what which when where how " +
    "time date day times dates place location venue start starts starting begin begins end ends happen happening happens scheduled upcoming next last previous past held taking " +
    "calendar schedule agenda plans planned events event anything going got kick off"
  ).split(" "),
);
const keywords = (s: string) => words(s).filter((w) => !boilerplate.has(w));

// A verb can itself be part of a title. Only strip it if the model independently
// identified the rest of the name and every other word is accounted for.
function eventQuery(terms: string[], subject: string) {
  const hint = keywords(subject).join(" ");
  const name = terms.filter(
    (t) => !["attend", "meet", "join", "attending", "participate"].includes(t),
  );
  if (name.length && hint === name.join(" ")) return hint;
  return terms.join(" ");
}

// The general planner retains multi-step requests, scoped/filtered queries,
// other sources, and transformations even if they mention an event or meal.
export function lookupCandidate(text: string) {
  return (
    text.length <= 350 &&
    !/[\n@;]|https?:|\b(?:and then|then|also|instead|except|exclude|before|after|between|conflicts?|available slots?|free time|google|outlook|gmail|mailbox|email|mail|inbox|web|documents?|tasks?|todos?|remind|create|add|book|move|change|reschedule|cancel|delete|edit|remove|save|draft|write|send|translate|rewrite|summarize|explain|define|suggest|recommend|recipes?|ideas|advice|hypothetical|should|make|prepare|cooked|ingredients|nutrition|calories)\b/i.test(
      text,
    )
  );
}

function timeScope(text: string, now: DateTime) {
  const today = now.setZone(zone).startOf("day");
  const ref = { instant: now.toJSDate(), timezone: today.offset };
  const parts = parse(text, ref, { forwardDate: true });
  const part = parts[0];
  const hour =
    part &&
    (part.start.isCertain("hour") ||
      part.start.tags().has("parser/ENCasualTimeParser") ||
      part.start.tags().has("casualReference/tonight"))
      ? part.start.get("hour")
      : null;
  let from = today,
    to = today.plus({ days: 1 });
  const period = text.match(
    /\b(this|next|last|previous)\s+(week|month|weekend)\b/i,
  );
  if (period) {
    const unit = period[2].toLowerCase() === "month" ? "month" : "week";
    from = today.startOf(unit).plus({
      [unit]:
        ({ this: 0, next: 1 } as Record<string, number>)[
          period[1].toLowerCase()
        ] ?? -1,
    });
    to = from.plus({ [unit]: 1 });
    if (period[2].toLowerCase() === "weekend") from = from.plus({ days: 5 });
  } else if (part) {
    from = DateTime.fromJSDate(part.start.date(), { zone }).startOf("day");
    to = part.end
      ? DateTime.fromJSDate(part.end.date(), { zone })
          .startOf("day")
          .plus({ days: 1 })
      : from.plus({ days: 1 });
  }
  const anchor = period?.[0] || part?.text;
  return {
    from,
    to,
    anchor,
    hour,
    remaining: anchor ? text.replace(anchor, " ") : text,
    complex: parts.length > 1,
  };
}

export function resolveLookup(
  text: string,
  intent: Intent,
  now: DateTime,
  previous?: PreviousLookup,
) {
  const { from, to, anchor, hour, remaining, complex } = timeScope(text, now);
  if (complex) return;
  const terms = keywords(remaining);
  const tokens = words(text);
  const meals = mealNames.filter((m) => tokens.includes(m));
  if (meals.length > 1) return;
  const follow = previous && /\b(about|and|how)\b/i.test(text);
  const action = (action: Action, args: Args) => ({
    mode: "tools" as const,
    steps: [{ action, args, dependsOn: [] as number[], ordinal: undefined }],
    text: undefined,
  });
  const oneDay = to.diff(from, "days").days === 1;
  const dateFollowup = follow && anchor && !terms.length;
  const onlyMeal =
    meals.length === 1 && terms.length === 1 && terms[0] === meals[0];
  if (follow && previous.action === "menu.show" && oneDay) {
    if (dateFollowup)
      return action("menu.show", { ...previous.args, date: from.toISODate() });
    if (onlyMeal && !anchor)
      return action("menu.show", { ...previous.args, meal: meals[0] });
  }
  // Use explicit meal names from the registry. Small models sometimes fill
  // a meal field even on unrelated requests, so never use it without context.
  const diningContext =
    /\b(food|meal|mess|canteen|menu|dining|served|serving|eat|supper|brunch|cook(?:ing)?)\b/i.test(
      text,
    );
  const sourceMentioned = /\b(mess|canteen|menu|dining)\b/i.test(text);
  if (
    (intent.intent === "dining" && (meals.length || diningContext)) ||
    (onlyMeal &&
      (intent.intent === "occasion" || intent.intent === "schedule")) ||
    (intent.intent === "other" &&
      sourceMentioned &&
      (meals.length || hour !== null))
  ) {
    const distance = ([, , h, m]: (typeof servings)[number]) =>
      Math.abs((hour ?? 0) * 60 - (h * 60 + m + 60));
    const nearest =
      hour === null
        ? undefined
        : servings.reduce((a, b) => (distance(a) <= distance(b) ? a : b));
    const meal =
      meals[0] ||
      nearest?.[1].toLowerCase() ||
      (/\b(supper|brunch)\b/i.test(text) ? intent.meal : "");
    const weekly =
      /\b(weekly|week)\b/i.test(text) && (!anchor || /week/i.test(anchor));
    if (!weekly && !oneDay) return;
    return action("menu.show", {
      ...(!weekly ? { date: from.toISODate() } : {}),
      ...(meal ? { meal } : {}),
    });
  }
  if (intent.intent === "other" && !dateFollowup) return;
  const range = { from: from.toISO(), to: to.toISO() };
  if (dateFollowup && previous.action === "calendar.find")
    return action("calendar.find", { ...previous.args, range });
  if (!terms.length && anchor && !meals.length)
    return action("calendar.agenda", { range });
  if (intent.intent !== "occasion" && intent.intent !== "schedule") return;
  if (!terms.length)
    return intent.intent === "schedule"
      ? action("calendar.agenda", { range })
      : undefined;
  // Never replace a distinctive word with the model's shortened subject.
  // Drop surrounding question words, retaining all original name tokens.
  const query = eventQuery(terms, intent.subject);

  const past = /\b(was|were|did|previous|past|last)\b/i.test(text);
  const next = !anchor && /\bnext\b/i.test(text);
  if (!anchor) {
    if (past) range.from = from.minus({ days: 30 }).toISO();
    else {
      if (next) range.from = now.setZone(zone).toISO();
      range.to = from.plus({ days: 90 }).toISO();
    }
  }
  return action("calendar.find", {
    query,
    range,
    ...(past ? { order: "latest" } : next ? { order: "earliest" } : {}),
  });
}

// Match against the actual titles after mailbox, status, date and source
// filtering. Compound names can span words or punctuation in either direction.
export function matchEvents<T extends { title: string }>(
  events: T[],
  query: string,
) {
  const terms = words(query);
  if (!terms.length) return [];
  const compact = terms.join("");
  const ranked = events.map((e) => {
    const title = words(e.title);
    const joined = title.join("");
    const exact = joined === compact;
    const contains = (needle: string) =>
      title.some((_, i) => {
        let value = "";
        for (let j = i; j < title.length; j++) {
          value += title[j];
          if (value === needle) return true;
          if (!needle.startsWith(value)) break;
        }
        return false;
      });
    const match = contains(compact);
    // A query can also split a compound written as one word in the title.
    // Track every prefix covered by complete title words, never substrings.
    const covered = new Set([0]);
    for (let i = 0; i < terms.length && !match; i++) {
      if (!covered.has(i)) continue;
      let phrase = "";
      for (let j = i; j < terms.length; j++) {
        phrase += terms[j];
        if (contains(phrase)) covered.add(j + 1);
      }
    }
    const all = covered.has(terms.length);
    return { event: e, rank: exact ? 3 : match ? 2 : all ? 1 : 0 };
  });
  const best = ranked.reduce((n, r) => Math.max(n, r.rank), 0);
  return best ? ranked.filter((r) => r.rank === best).map((r) => r.event) : [];
}

const local = (iso: string) => DateTime.fromISO(iso, { zone }).setLocale("en");
function occurrence(event: Args) {
  const start = local(event.start),
    end = local(event.end);
  const last = end.minus({ milliseconds: 1 });
  const day =
    start.toFormat("ccc, d LLL yyyy") +
    (event.allDay && !start.hasSame(last, "day")
      ? " through " + last.toFormat("ccc, d LLL yyyy")
      : "");
  const time = event.allDay
    ? "all day"
    : start.toFormat("h:mm a") +
      "–" +
      end.toFormat(start.hasSame(end, "day") ? "h:mm a" : "d LLL, h:mm a") +
      " IST";
  const status = event.status === "confirmed" ? "" : " (pending review)";
  return (
    event.title +
    status +
    " — " +
    day +
    ", " +
    time +
    (event.location ? " · " + event.location : "")
  );
}
function dateScope(range: Args) {
  const first = local(range.from).toFormat("d LLL yyyy");
  const last = local(range.to)
    .minus({ milliseconds: 1 })
    .toFormat("d LLL yyyy");
  return first === last ? "on " + first : "from " + first + " through " + last;
}
export function lookupAnswer(action: Action, args: Args, data: Args) {
  if (action === "verification.today") {
    const count = data.filter((notice: Args) => notice.hasCode).length;
    return count
      ? `I found ${count} verification email${count === 1 ? "" : "s"} with a code today.`
      : "I found no verification codes in today\u2019s synced email.";
  }
  if (action === "menu.show" && args.date) {
    const day = local(args.date).toFormat("cccc, d LLL");
    return data.meals
      .map(
        (m: Args) =>
          m.meal[0].toUpperCase() +
          m.meal.slice(1) +
          " on " +
          day +
          " (" +
          m.startLocal +
          "–" +
          m.endLocal +
          " IST) includes " +
          m.items.join(", ") +
          ".",
      )
      .join("\n\n");
  }
  if (action === "calendar.agenda" && args.source !== "meal") {
    const events: Args[] = data.events.filter((e: Args) => e.source !== "meal");
    if (!events.length)
      return (
        "I found no events besides meals in the synced calendar " +
        dateScope(args.range) +
        "."
      );
    return (
      events.slice(0, 5).map(occurrence).join("\n") +
      (events.length > 5
        ? "\nAnd " + (events.length - 5) + " more calendar entries."
        : "")
    );
  }
  if (action === "calendar.find" && (args.query || args.titleContains)) {
    const events: Args[] = data.events;
    if (!events.length) {
      return (
        "I couldn’t find " +
        (args.query || args.titleContains || "a matching event") +
        " in the synced calendar " +
        dateScope(args.range) +
        "."
      );
    }
    if (events.length === 1) return occurrence(events[0]);
    if (args.order === "earliest" && events[0].start !== events[1].start)
      return "The earliest match is " + occurrence(events[0]) + ".";
    return (
      "I found " +
      events.length +
      " matching calendar entries. Which one did you mean?\n" +
      events.slice(0, 5).map(occurrence).join("\n")
    );
  }
}
