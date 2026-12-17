import { mountChat } from "./chat.js";
const timezone = "Asia/Kolkata";
const dateKey = new Intl.DateTimeFormat("en-CA", {
  timeZone: timezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: timezone,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const fullDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: timezone,
  weekday: "long",
  day: "numeric",
  month: "long",
});
const shortDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: timezone,
  month: "short",
  day: "numeric",
});
const month = new Intl.DateTimeFormat("en-IN", {
  timeZone: timezone,
  month: "long",
  year: "numeric",
});
const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const routes = {
  chat: "Chat",
  calendar: "Calendar",
  review: "Review",
  connections: "Connections",
};
const sources = {
  google: "Google Calendar",
  invitation: "Invitations",
  email: "Email events",
  mess: "Mess meals",
};
const iconPaths = {
  chat: '<path d="M4 4h16v13H10l-6 4V4Zm4 5h8m-8 4h5"/>',
  calendar:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18m-13 5h3m4 0h2"/>',
  inbox:
    '<path d="M4 4h16l2 11v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-4L4 4Z"/><path d="M2 14h6l2 3h4l2-3h6"/>',
  link: '<path d="m10 13 4-4m-6 8-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m2 4a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-1 1"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18m-9-9a13 13 0 0 1 0 18 13 13 0 0 1 0-18Z"/>',
  sync: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.3 8a7.5 7.5 0 0 1 12-2L20 9M4 15l2.7 3a7.5 7.5 0 0 0 12-2"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
};
const main = document.querySelector("main");
const dialog = document.querySelector("dialog");
const notice = document.querySelector("#notice");
const sync = document.querySelector("#sync");
const navCount = document.querySelector("#nav-count");
const state = {
  route: "calendar",
  selected: dateKey.format(new Date()),
  view: "week",
  sources: new Set(Object.keys(sources)),
  accounts: [],
  review: [],
  reviewError: "",
  proposals: null,
  proposalError: "",
  todos: [],
  organizationMail: null,
  verification: null,
  verificationError: false,
  mailSort: [],
  organizationMailError: false,
  events: [],
  jobs: [],
  status: null,
  loaded: false,
  error: "",
  weekError: "",
  range: null,
  busy: new Set(),
};
let requestVersion = 0;
let noticeTimer;

function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== false && value != null)
      element.setAttribute(name, value === true ? "" : value);
  }
  element.append(
    ...children
      .flat(Infinity)
      .filter((child) => child != null && child !== false),
  );
  return element;
}

function icon(name) {
  const holder = document.createElement("span");
  holder.innerHTML =
    '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    iconPaths[name] +
    "</svg>";
  return holder.firstChild;
}

for (const placeholder of document.querySelectorAll("[data-icon]"))
  placeholder.replaceWith(icon(placeholder.dataset.icon));

function button(label, action, attributes = {}, prefix) {
  const result = h(
    "button",
    { type: "button", class: "button", ...attributes },
    prefix,
    label,
  );
  result.addEventListener("click", action);
  return result;
}

function showNotice(text) {
  clearTimeout(noticeTimer);
  notice.textContent = text;
  notice.hidden = false;
  noticeTimer = setTimeout(() => {
    notice.hidden = true;
    notice.textContent = "";
  }, 6500);
}

function localDay(day) {
  return new Date(day + "T00:00:00+05:30");
}

function shift(day, amount) {
  return dateKey.format(new Date(+localDay(day) + amount * 86400000));
}

function weekStart(day) {
  const weekday = new Date(day + "T12:00:00Z").getUTCDay();
  return shift(day, -((weekday + 6) % 7));
}

function format(formatter, value) {
  const date = new Date(value);
  return Number.isNaN(+date) ? "" : formatter.format(date);
}

function metadata(event) {
  try {
    return JSON.parse(event.metadata || "{}") || {};
  } catch {
    return {};
  }
}

function isAllDay(event) {
  return Boolean(metadata(event).allDay);
}

function eventName(event) {
  return event.source === "mess"
    ? event.title.replace(/^Mess /, "")
    : event.title || "Untitled event";
}

function eventTime(event) {
  return isAllDay(event)
    ? "All day"
    : format(clock, event.start) + "–" + format(clock, event.end);
}

function eventDate(event) {
  return format(shortDate, event.start) + " · " + eventTime(event);
}

async function api(path, options = {}) {
  const response = await fetch("/api/" + path, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const message =
      response.status === 404
        ? "This item is no longer available."
        : payload?.error ||
          "The backend returned HTTP " + response.status + ".";
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response.json();
}

function selectWeek(day) {
  const changed = weekStart(day) !== weekStart(state.selected);
  state.selected = day;
  if (changed) {
    state.events = [];
    state.range = null;
    state.weekError = "";
    void refresh();
  }
  render();
}

async function refresh({ quiet = false } = {}) {
  const version = ++requestVersion;
  const start = weekStart(state.selected);
  const query = new URLSearchParams({
    from: localDay(start).toISOString(),
    to: localDay(shift(start, 7)).toISOString(),
  });
  const jobs = [
    "events?" + query,
    "review",
    "accounts",
    "jobs",
    "status",
    "proposals",
    "todos",
    "organization-mail",
    "mail-sorter",
  ];
  if (state.route === "review") jobs.push("verification");
  if (state.route === "connections") jobs.push("activity");
  state.error = "";
  const pending = jobs.map(async (path, index) => {
    try {
      const result = await api(path);
      if (version !== requestVersion) return;
      if (path === "activity") state.activity = result;
      else if (index === 0) {
        state.events = result.events;
        state.range = start;
        state.weekError = "";
      } else if (index === 1) {
        state.review = result;
        state.reviewError = "";
      } else if (index === 2) state.accounts = result;
      else if (index === 3) state.jobs = result;
      else if (index === 4) state.status = result;
      else if (index === 5) {
        state.proposals = result;
        state.proposalError = "";
      } else if (index === 6) state.todos = result;
      else if (index === 8) state.mailSort = result;
      else if (index === 9) {
        if (state.route === "review") state.verification = result;
        state.verificationError = false;
      } else {
        state.organizationMail = result;
        state.organizationMailError = false;
      }
    } catch {
      if (version !== requestVersion) return;
      if (path === "activity") state.activity = null;
      else if (index === 0)
        state.weekError = "The calendar could not load. Try again.";
      else if (index === 1)
        state.reviewError = "Suggestions could not load. Try again.";
      else if (index === 5)
        state.proposalError = "Proposals could not load. Try again.";
      else if (index === 7) state.organizationMailError = true;
      else if (index === 9) {
        state.verification = null;
        state.verificationError = true;
      } else state.error = "Some dashboard data could not refresh. Try again.";
    } finally {
      if (version === requestVersion) {
        state.loaded = true;
        if (
          !quiet ||
          (!dialog.open &&
            (document.activeElement === main ||
              !main.contains(document.activeElement)))
        )
          render();
        else updateNavigation();
      }
    }
  });
  await Promise.all(pending);
}

function updateNavigation() {
  document.querySelector("#top-title").textContent = routes[state.route];
  sync.disabled = state.busy.has("sync");
  for (const link of document.querySelectorAll("[data-route]")) {
    if (link.dataset.route === state.route)
      link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const count =
    calendarReview().length +
    (state.proposals || []).filter(canReviewProposal).length;
  navCount.hidden = !count;
  navCount.textContent = count || "";
}

function pageHead(title, description, trailing) {
  return h(
    "header",
    { class: "page-head" },
    h("div", {}, h("h1", {}, title), h("p", {}, description)),
    trailing,
  );
}

function render() {
  updateNavigation();
  if (state.route === "chat") {
    if (!main.querySelector(".chat")) mountChat(main, h, button);
    return;
  }
  const focused =
    main.contains(document.activeElement) &&
    document.activeElement.dataset.focus;
  const page =
    state.route === "calendar"
      ? calendar()
      : state.route === "review"
        ? reviewPage()
        : connections();
  const error = state.error
    ? h(
        "div",
        { class: "inline-error", role: "status" },
        state.error,
        " ",
        button("Retry", () => void refresh()),
      )
    : null;
  main.replaceChildren(...[error, page].filter(Boolean));
  if (focused)
    main
      .querySelector('[data-focus="' + CSS.escape(focused) + '"]')
      ?.focus({ preventScroll: true });
  focusReviewLink();
}

function calendar() {
  const today = dateKey.format(new Date());
  const first = weekStart(state.selected);
  const week = days.map((_, index) => shift(first, index));
  const last = week.at(-1);
  const rangeLabel =
    format(shortDate, localDay(first)) +
    " – " +
    format(shortDate, localDay(last));
  const shown = state.events
    .filter(
      (item) => item.status !== "review" && state.sources.has(item.source),
    )
    .sort(
      (a, b) =>
        Number(isAllDay(b)) - Number(isAllDay(a)) ||
        Date.parse(a.start) - Date.parse(b.start),
    );
  const buckets = new Map(
    week.map((day) => [
      day,
      shown.filter(
        (item) =>
          new Date(item.start) < localDay(shift(day, 1)) &&
          new Date(item.end) > localDay(day),
      ),
    ]),
  );
  const move = (amount) => selectWeek(shift(state.selected, amount));
  const arrow = (direction, label, amount) =>
    button(
      "",
      () => move(amount),
      {
        class: "icon-button",
        title: label,
        "aria-label": label,
        "data-focus": direction,
      },
      icon(direction),
    );
  const tools = h(
    "div",
    { class: "calendar-tools" },
    h(
      "div",
      { class: "week-controls" },
      arrow("left", "Previous week", -7),
      arrow("right", "Next week", 7),
      button("Today", () => selectWeek(today), { "data-focus": "today" }),
    ),
    h("h2", { class: "range-title", "aria-live": "polite" }, rangeLabel),
    h(
      "div",
      { class: "view-tools" },
      h(
        "div",
        { class: "segmented", "aria-label": "Calendar layout", role: "group" },
        ["week", "agenda"].map((view) =>
          button(
            view === "week" ? "Week" : "Agenda",
            () => {
              state.view = view;
              render();
            },
            { "aria-pressed": String(state.view === view), "data-focus": view },
          ),
        ),
      ),
    ),
  );
  const legend = h(
    "div",
    { class: "legend", role: "group", "aria-label": "Event sources" },
    Object.entries(sources).map(([key, label]) =>
      button(
        label,
        () => {
          if (state.sources.has(key)) state.sources.delete(key);
          else state.sources.add(key);
          render();
        },
        {
          class: "source-" + key,
          "aria-pressed": String(state.sources.has(key)),
          "data-focus": key,
        },
        h("i", { class: "swatch" }),
      ),
    ),
  );
  const header = h(
    "div",
    { class: "week-header", role: "group", "aria-label": "Days of the week" },
    h("span", { class: "axis-label" }, "IST"),
    week.map((day, index) => {
      const control = button("", () => selectWeek(day), {
        class: day === state.selected ? "selected" : "",
        "aria-current": day === today ? "date" : null,
        "aria-pressed": String(day === state.selected),
        "aria-label": format(fullDate, localDay(day)),
        "data-focus": day,
      });
      control.append(
        h("span", {}, days[index]),
        h("span", {}, String(Number(day.slice(-2)))),
      );
      return control;
    }),
  );
  const reading = state.range !== first;
  const calendarBody = state.weekError
    ? h(
        "p",
        { class: "empty", role: "status" },
        state.weekError,
        " ",
        button("Retry", () => void refresh()),
      )
    : reading
      ? h("p", { class: "empty", role: "status" }, "Loading this week…")
      : [
          allDay(week, buckets),
          timeline(week, buckets),
          agenda(buckets.get(state.selected)),
        ];
  const sheet = h(
    "section",
    {
      class: "calendar-sheet",
      "data-view": state.view,
      "aria-label": "Weekly calendar",
    },
    tools,
    legend,
    header,
    calendarBody,
  );
  return h(
    "div",
    {},
    pageHead(
      first === weekStart(today) ? "This week" : "Your calendar",
      format(month, localDay(state.selected)),
      h(
        "span",
        { class: "eyedate" },
        icon("calendar"),
        "Today · " + format(fullDate, localDay(today)),
      ),
    ),
    h(
      "div",
      { class: "dashboard-grid" },
      sheet,
      h(
        "aside",
        { class: "side-rail", "aria-label": "Calendar overview" },
        reviewPreview(),
        servicePreview(),
      ),
    ),
  );
}

function itemButton(event, timed = false) {
  return button(
    "",
    () => openEvent(event),
    {
      class: "event-chip source-" + event.source + (timed ? " timed" : ""),
      "aria-label": eventName(event) + ", " + eventTime(event),
    },
    [
      h("strong", {}, eventName(event)),
      h("small", {}, eventTime(event)),
      timed &&
        h(
          "small",
          { class: "event-source" },
          sources[event.source] || "Calendar",
        ),
    ],
  );
}

function allDay(week, buckets) {
  if (!week.some((day) => buckets.get(day).some(isAllDay))) return null;
  return h(
    "div",
    { class: "all-day-grid" },
    h("span", { class: "axis-label" }, "All day"),
    week.map((day) =>
      h(
        "div",
        { class: "day-cell" + (day === state.selected ? " selected" : "") },
        buckets
          .get(day)
          .filter(isAllDay)
          .map((event) => itemButton(event)),
      ),
    ),
  );
}

function timeOffset(value, day) {
  return (new Date(value) - localDay(day)) / 3600000;
}

function timeline(week, buckets) {
  const columns = week.map((day) =>
    buckets
      .get(day)
      .filter((event) => !isAllDay(event))
      .map((event) => ({
        event,
        start: Math.max(0, timeOffset(event.start, day)),
        end: Math.min(24, timeOffset(event.end, day)),
      }))
      .sort((a, b) => a.start - b.start || b.end - a.end),
  );
  const intervals = columns.flat();
  const first = Math.min(
    7,
    ...intervals.map((event) => Math.floor(event.start)),
  );
  const last = Math.max(
    22,
    ...intervals.map((event) =>
      Math.ceil(Math.max(event.end, event.start + 0.9)),
    ),
  );
  const labels = h(
    "div",
    { class: "time-axis", "aria-hidden": "true" },
    Array.from({ length: last - first }, (_, index) => {
      const label = h(
        "span",
        { class: "time-label" },
        String((first + index) % 24).padStart(2, "0") + ":00",
      );
      label.style.setProperty("--index", index);
      return label;
    }),
  );
  const grid = h(
    "div",
    { class: "timeline-grid", "aria-label": "Timed events" },
    labels,
    columns.map((column, index) => {
      const groups = [];
      for (const interval of column) {
        const displayEnd = Math.max(interval.end, interval.start + 0.92);
        let group = groups.at(-1);
        if (!group || interval.start >= group.end) {
          group = { end: 0, slots: [], items: [] };
          groups.push(group);
        }
        const free = group.slots.findIndex((end) => end <= interval.start);
        const slot = free === -1 ? group.slots.length : free;
        group.slots[slot] = displayEnd;
        group.end = Math.max(group.end, displayEnd);
        group.items.push({ ...interval, slot });
      }
      return h(
        "div",
        {
          class:
            "time-column" + (week[index] === state.selected ? " selected" : ""),
          role: "group",
          "aria-label": format(fullDate, localDay(week[index])),
        },
        groups.flatMap((group) =>
          group.items.map((item) => {
            const chip = itemButton(item.event, true);
            chip.style.setProperty("--start", item.start - first);
            chip.style.setProperty("--duration", item.end - item.start);
            chip.style.setProperty("--slot", item.slot);
            chip.style.setProperty("--slots", group.slots.length);
            return chip;
          }),
        ),
      );
    }),
  );
  grid.style.setProperty("--hours", last - first);
  return grid;
}

function agenda(events) {
  return h(
    "div",
    { class: "agenda" },
    h(
      "h3",
      { class: "agenda-title" },
      format(fullDate, localDay(state.selected)),
    ),
    events.length
      ? events.map((event) =>
          button(
            "",
            () => openEvent(event),
            { class: "agenda-row source-" + event.source },
            [
              h("time", {}, eventTime(event)),
              h("i", { class: "swatch" }),
              h(
                "span",
                {},
                h("strong", {}, eventName(event)),
                h("small", {}, sources[event.source]),
              ),
            ],
          ),
        )
      : h("p", { class: "empty" }, "No events for the selected sources."),
  );
}

function reviewPreview() {
  const count = state.review.length;
  return h(
    "section",
    { class: "side-section" },
    h(
      "div",
      { class: "side-title" },
      h("h2", {}, "Needs review"),
      state.loaded && h("span", { class: "count" }, count),
    ),
    state.reviewError
      ? h(
          "p",
          { class: "inline-error", role: "status" },
          state.reviewError,
          " ",
          button("Retry", () => void refresh()),
        )
      : count
        ? h(
            "ul",
            { class: "preview-list" },
            state.review.slice(0, 3).map((event) =>
              h(
                "li",
                {},
                button(
                  "",
                  () => openEvent(event, true),
                  { class: "preview-item" },
                  [
                    h(
                      "span",
                      { class: "preview-icon" },
                      icon(event.source === "email" ? "mail" : "calendar"),
                    ),
                    h(
                      "span",
                      {},
                      h("strong", {}, eventName(event)),
                      h("small", {}, eventDate(event)),
                    ),
                  ],
                ),
              ),
            ),
          )
        : h(
            "p",
            { class: "quiet" },
            state.loaded ? "You’re caught up." : "Loading suggestions…",
          ),
    h("a", { class: "text-link", href: "#review" }, "Open review queue"),
  );
}

function statusBadge(text, tone = "") {
  return h(
    "span",
    { class: "status-state " + tone },
    h("i", { class: "dot" }),
    text,
  );
}

function extractorStatus() {
  switch (state.status?.extractor.status) {
    case "ready":
      return statusBadge("Ready");
    case "model-missing":
      return statusBadge("No chat models installed", "warning");
    case "disabled":
      return statusBadge("Disabled", "neutral");
    case "unavailable":
    case "ollama-unavailable":
      return statusBadge("Unavailable", "warning");
    default:
      return statusBadge("Unknown", "neutral");
  }
}

function servicePreview() {
  const connected = state.accounts.filter(
    (account) => account.connected,
  ).length;
  return h(
    "section",
    { class: "side-section" },
    h("div", { class: "side-title" }, h("h2", {}, "Connections")),
    h(
      "ul",
      { class: "status-list" },
      h(
        "li",
        {},
        "Mail accounts",
        state.accounts.length
          ? statusBadge(
              connected + " of " + state.accounts.length,
              connected === state.accounts.length ? "" : "warning",
            )
          : statusBadge("Unknown", "neutral"),
      ),
      h("li", {}, "Ollama", extractorStatus()),
    ),
    h("a", { class: "text-link", href: "#connections" }, "View integrations"),
  );
}

function openEvent(event, fromReview = false) {
  const close = button(
    "",
    () => dialog.close(),
    {
      class: "icon-button",
      "aria-label": "Close event details",
      autofocus: true,
    },
    icon("close"),
  );
  const description = metadata(event).evidence || event.description;
  const meals = [...(event.items || []), ...(event.common || [])];
  dialog.replaceChildren(
    h(
      "div",
      { class: "dialog-head" },
      h("h2", { id: "detail-title" }, eventName(event)),
      close,
    ),
    h(
      "p",
      { class: "dialog-meta" },
      eventDate(event) + " · " + (sources[event.source] || "Calendar"),
    ),
    event.account ? h("p", { class: "dialog-meta" }, event.account) : "",
    meals.length
      ? h(
          "div",
          { class: "dialog-body" },
          h(
            "ul",
            {},
            meals.map((item) => h("li", {}, item)),
          ),
        )
      : h("p", { class: "dialog-body" }, description || ""),
    fromReview
      ? h(
          "a",
          {
            class: "text-link dialog-link",
            href: "#review/" + encodeURIComponent(event.id),
          },
          "Review suggestion",
        )
      : "",
  );
  dialog
    .querySelector(".dialog-link")
    ?.addEventListener("click", () => dialog.close());
  dialog.showModal();
}

function calendarReview() {
  const mirrored = new Set(
    (state.proposals || []).map((item) => item.legacy_event_id),
  );
  return state.review.filter((item) => !mirrored.has(item.id));
}

function canReviewProposal(item) {
  return ["review", "edited", "failed"].includes(item.status);
}

function proposalFields(proposal) {
  const labels = {
    title: "Title",
    start: "Starts",
    end: "Ends",
    all_day: "All day",
    location: "Location",
    due_at: "Due",
    priority: "Priority",
    project_tag: "Project",
    target_event_id: "Calendar event ID",
    todo_id: "Task ID",
    root: "Folder",
    relative_path: "File path",
    source_attachment: "Attachment ID",
    markdown_content: "Notes",
    repo: "Repository",
    branch: "Branch",
    summary: "Summary",
    to: "To",
    subject: "Subject",
    body_markdown: "Draft",
  };
  return Object.entries(proposal.payload)
    .filter(([field]) => labels[field])
    .map(([field, value]) => [field, labels[field], value]);
}

function editProposalForm(proposal) {
  const controls = proposalFields(proposal).map(([field, label, value]) => {
    const attrs = { id: proposal.proposal_id + "-" + field, name: field };
    let input;
    if (typeof value === "boolean") {
      input = h("input", { ...attrs, type: "checkbox", checked: value });
    } else if (
      ["body_markdown", "markdown_content", "summary"].includes(field)
    ) {
      input = h("textarea", { ...attrs, rows: 4 }, value ?? "");
    } else {
      input = h("input", {
        ...attrs,
        type: field === "to" ? "email" : "text",
        value: value ?? "",
      });
    }
    return { field, value, input, label: h("label", { for: attrs.id }, label) };
  });
  const form = h(
    "form",
    { class: "proposal-editor" },
    controls.map(({ label, input }) => h("div", {}, label, input)),
    h("button", { class: "button primary", type: "submit" }, "Save edit"),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const optional = [
      "location",
      "due_at",
      "project_tag",
      "source_attachment",
      "markdown_content",
    ];
    const payload = Object.fromEntries(
      controls.map(({ field, value, input }) => [
        field,
        typeof value === "boolean"
          ? input.checked
          : optional.includes(field) && !input.value.trim()
            ? null
            : input.value,
      ]),
    );
    void reviewProposal(proposal, "edit", payload);
  });
  return h("details", {}, h("summary", {}, "Edit details"), form);
}

function proposalPanel() {
  const labels = {
    CREATE: "Create",
    UPDATE: "Update event",
    CANCEL: "Cancel event",
    COMPLETE: "Complete task",
    UPDATE_TASK: "Update task",
    REOPEN: "Reopen task",
    SAVE_FILE: "Save file",
    CREATE_ISSUE: "Create issue",
    STAGE_COMMIT: "Commit staged changes",
    DRAFT_REPLY: "Create reply draft",
  };
  const domainNames = {
    calendar: "Calendar",
    todo: "Task",
    local_file: "Local file",
    github: "GitHub",
    reply: "Reply",
  };
  const list = state.proposals || [];
  return h(
    "section",
    { class: "full-panel proposal-panel", "aria-label": "Action proposals" },
    h(
      "div",
      { class: "panel-head" },
      h("h2", {}, "Action proposals"),
      state.proposals &&
        h("span", { class: "count" }, list.filter(canReviewProposal).length),
    ),
    state.proposalError
      ? h(
          "p",
          { class: "inline-error", role: "status" },
          state.proposalError,
          " ",
          button("Retry", () => void refresh()),
        )
      : list.length
        ? h(
            "ul",
            { class: "review-list" },
            list.map((item) => {
              const editable = canReviewProposal(item);
              const payload = item.payload;
              const title =
                payload.title ||
                payload.subject ||
                payload.relative_path ||
                payload.summary ||
                labels[item.action_type];
              const action =
                item.action_type === "CREATE"
                  ? "Create " + (item.domain === "todo" ? "task" : "event")
                  : labels[item.action_type];
              return h(
                "li",
                {
                  class: "review-row",
                  id: "review-" + (item.legacy_event_id || item.proposal_id),
                  tabindex: "-1",
                },
                h("h3", {}, title),
                h(
                  "p",
                  {},
                  action +
                    " · " +
                    domainNames[item.domain] +
                    " · " +
                    item.account_email,
                ),
                payload.start &&
                  h(
                    "p",
                    {},
                    format(fullDate, payload.start) +
                      " · " +
                      (payload.all_day ? "All day" : eventTime(payload)),
                  ),
                item.risk_tier === "high" &&
                  h(
                    "p",
                    {},
                    "High risk. Check the evidence and destination before approving.",
                  ),
                item.checks?.conflicts?.length > 0 &&
                  h(
                    "p",
                    {},
                    "This overlaps " +
                      item.checks.conflicts.length +
                      " calendar " +
                      (item.checks.conflicts.length === 1
                        ? "event."
                        : "events."),
                  ),
                item.execution_error &&
                  h("p", { class: "inline-error" }, item.execution_error),
                item.status === "approved" &&
                  h("p", { role: "status" }, "Approved and queued."),
                item.status === "executing" &&
                  h("p", { role: "status" }, "Applying the approved action."),
                item.checks?.target_title &&
                  h("p", {}, "Target · " + item.checks.target_title),
                item.status === "edited" &&
                  h("p", {}, "Edits saved. Approval is pending."),
                h(
                  "details",
                  {},
                  h("summary", {}, "Proposed action and email evidence"),
                  h(
                    "dl",
                    { class: "proposal-fields" },
                    proposalFields(item).flatMap(([, label, value]) =>
                      value == null
                        ? []
                        : [
                            h("dt", {}, label),
                            h(
                              "dd",
                              {},
                              typeof value === "boolean"
                                ? value
                                  ? "Yes"
                                  : "No"
                                : String(value),
                            ),
                          ],
                    ),
                  ),
                  h("p", { class: "evidence" }, item.evidence_quote),
                ),
                editable && editProposalForm(item),
                editable &&
                  h(
                    "div",
                    { class: "actions" },
                    button(
                      "Approve",
                      () => void reviewProposal(item, "approve"),
                      { class: "button primary" },
                    ),
                    button(
                      "Dismiss",
                      () => void reviewProposal(item, "dismiss"),
                    ),
                  ),
              );
            }),
          )
        : h(
            "p",
            { class: "empty" },
            state.proposals
              ? "No action proposals to review."
              : "Loading action proposals…",
          ),
  );
}

function todoPanel() {
  if (!state.todos.length) return null;
  return h(
    "section",
    { class: "full-panel proposal-panel", "aria-label": "Tasks" },
    h("div", { class: "panel-head" }, h("h2", {}, "Tasks")),
    h(
      "ul",
      { class: "review-list" },
      state.todos.map((task) =>
        h(
          "li",
          { class: "review-row" },
          h("h3", {}, task.title),
          h(
            "p",
            {},
            task.status === "open" ? "Open" : "Completed",
            task.due_at
              ? " · Due " +
                  format(fullDate, task.due_at) +
                  " at " +
                  format(clock, task.due_at)
              : "",
          ),
        ),
      ),
    ),
  );
}

async function reviewProposal(proposal, decision, payload) {
  const id = proposal.proposal_id;
  if (state.busy.has(id)) return;
  state.busy.add(id);
  const rowId = "review-" + (proposal.legacy_event_id || id);
  const controls = [
    ...(document.getElementById(rowId)?.querySelectorAll("button") || []),
  ];
  controls.forEach((control) => {
    control.disabled = true;
  });
  try {
    const saved = await api("proposals/" + encodeURIComponent(id), {
      method: "PATCH",
      body: JSON.stringify({ decision, ...(payload ? { payload } : {}) }),
    });
    state.proposals = state.proposals
      .map((item) => (item.proposal_id === id ? saved : item))
      .filter((item) => item.status !== "dismissed");
    if (saved.legacy_event_id && decision === "dismiss")
      state.review = state.review.filter(
        (item) => item.id !== saved.legacy_event_id,
      );
    if (decision === "dismiss" && location.hash.startsWith("#review/"))
      history.replaceState(null, "", "#review");
    showNotice(
      {
        approve: "Proposal approved and queued.",
        edit: "Edit saved. Approval is still pending.",
        dismiss: "Proposal dismissed.",
      }[decision],
    );
    render();
    (document.getElementById(rowId) || main).focus({ preventScroll: true });
    void refresh({ quiet: true });
  } catch (error) {
    showNotice(error.message || "The decision could not be saved.");
  } finally {
    state.busy.delete(id);
    controls.forEach((control) => {
      control.disabled = false;
    });
  }
}

function organizationMailPanels() {
  const data = state.organizationMail;
  const panel = (title, contents) =>
    h(
      "section",
      { class: "full-panel proposal-panel", "aria-label": title },
      h("div", { class: "panel-head" }, h("h2", {}, title)),
      contents,
    );
  const list = (items, empty, renderRow) =>
    items.length
      ? h("ul", { class: "review-list" }, items.map(renderRow))
      : h("p", { class: "empty" }, empty);
  if (state.organizationMailError)
    return panel(
      "Organization mail",
      h(
        "p",
        { class: "inline-error", role: "status" },
        "Organization mail could not load. ",
        button("Retry", () => void refresh()),
      ),
    );
  if (!data)
    return panel(
      "Organization mail",
      h("p", { class: "empty" }, "Loading organization mail…"),
    );
  const organizations = Map.groupBy(
    [...data.account_actions, ...data.unassigned],
    (row) => row.organization,
  );
  const today = dateKey.format(new Date());
  return [
    panel(
      "OTPs and verification",
      state.verificationError
        ? h(
            "p",
            { class: "inline-error" },
            "Verification mail could not load. ",
            button("Retry", () => void refresh()),
          )
        : list(
            state.verification?.filter(
              (row) => dateKey.format(new Date(row.received_at)) === today,
            ) || [],
            state.verification
              ? "No verification mail today."
              : "Loading today’s verification mail…",
            (row) =>
              h(
                "li",
                { class: "review-row" },
                h("h3", {}, row.organization),
                h(
                  "p",
                  {},
                  format(fullDate, row.received_at) +
                    " · " +
                    format(clock, row.received_at),
                ),
                row.code &&
                  h(
                    "div",
                    { class: "verification-actions" },
                    h("strong", { class: "verification-code" }, row.code),
                    button("Copy code", async () => {
                      try {
                        await navigator.clipboard.writeText(row.code);
                        showNotice("Code copied.");
                      } catch {
                        showNotice(
                          "Could not copy the code. Select it to copy manually.",
                        );
                      }
                    }),
                  ),
                row.link &&
                  h(
                    "a",
                    {
                      class: "text-link",
                      href: row.link,
                      target: "_blank",
                      rel: "noopener noreferrer",
                    },
                    "Open confirmation link",
                  ),
                !row.code &&
                  !row.link &&
                  h("p", {}, "No code or confirmation link available yet."),
              ),
          ),
    ),
    panel(
      "Account actions",
      list(
        [...organizations],
        "No account actions flagged.",
        ([organization, rows]) =>
          h(
            "li",
            { class: "review-row" },
            h("h3", {}, organization),
            h(
              "ul",
              { class: "review-list" },
              rows.map((row) =>
                h(
                  "li",
                  {},
                  h(
                    "p",
                    {},
                    (row.account_identifier || "Account unspecified") +
                      " · " +
                      row.count +
                      (row.count === 1 ? " email" : " emails"),
                  ),
                ),
              ),
            ),
          ),
      ),
    ),
  ];
}

function reviewPage() {
  const suggestions = calendarReview();
  const sorting = state.busy.has("mail-sorter");
  return h(
    "div",
    {},
    pageHead(
      "Review queue",
      "Check email evidence and approve the actions you want the assistant to take.",
    ),
    proposalPanel(),
    h(
      "section",
      { class: "full-panel" },
      h(
        "div",
        { class: "panel-head" },
        h("h2", {}, "Mail sorter"),
        h(
          "div",
          { class: "mail-sort-actions" },
          h("span", { class: "count" }, state.mailSort.length),
          state.mailSort.length > 0 &&
            button("Remove all", () => void removeAllSortedMail(), {
              disabled: sorting,
              "data-focus": "mail-sort-remove-all",
            }),
        ),
      ),
      state.mailSort.length
        ? state.mailSort.map((mail) =>
            h(
              "div",
              { class: "connection-row" },
              h(
                "div",
                {},
                h("strong", {}, mail.subject || "(No subject)"),
                h("p", {}, mail.sender + " → " + mail.account_email),
                h("p", {}, mail.excerpt),
                mail.status === "needs_access" &&
                  h(
                    "p",
                    {},
                    "Update mailbox permissions in Connections, then retry.",
                  ),
              ),
              ...["Keep", "Trash"].map((label) =>
                button(
                  label,
                  async () => {
                    try {
                      await api("mail-sorter/" + encodeURIComponent(mail.id), {
                        method: "POST",
                        body: JSON.stringify({ decision: label.toLowerCase() }),
                      });
                      await refresh();
                    } catch (error) {
                      showNotice(error.message);
                    }
                  },
                  { disabled: sorting },
                ),
              ),
            ),
          )
        : h("p", { class: "empty" }, "No mail awaiting a sorting decision."),
    ),
    organizationMailPanels(),
    h(
      "section",
      { class: "full-panel", "aria-label": "Suggestions" },
      h(
        "div",
        { class: "panel-head" },
        h("h2", {}, "Calendar invitations and earlier suggestions"),
        h("span", { class: "count" }, suggestions.length),
      ),
      state.reviewError
        ? h(
            "p",
            { class: "inline-error", role: "status" },
            state.reviewError,
            " ",
            button("Retry", () => void refresh()),
          )
        : suggestions.length
          ? h(
              "ul",
              { class: "review-list" },
              suggestions.map((event) => {
                const info = metadata(event);
                const evidence = info.evidence || event.description;
                const busy = state.busy.has(event.id);
                const row = h(
                  "li",
                  {
                    class: "review-row",
                    id: "review-" + event.id,
                    tabindex: "-1",
                  },
                  h("h3", {}, eventName(event)),
                  h(
                    "p",
                    {},
                    eventDate(event) +
                      " · " +
                      (event.source === "email"
                        ? "Ollama suggestion"
                        : "Invitation"),
                  ),
                  event.account && h("p", {}, event.account),
                  evidence &&
                    h(
                      "details",
                      {},
                      h(
                        "summary",
                        {},
                        info.evidence
                          ? "Show email evidence"
                          : "Show description",
                      ),
                      h("p", { class: "evidence" }, evidence),
                    ),
                  info.recurring &&
                    h(
                      "p",
                      {},
                      "Manage this recurring invitation in the source calendar.",
                    ),
                  h(
                    "div",
                    { class: "actions" },
                    !info.recurring &&
                      button("Confirm", () => void decide(event, "confirmed"), {
                        class: "button primary",
                        disabled: busy,
                      }),
                    button("Dismiss", () => void decide(event, "dismissed"), {
                      disabled: busy,
                    }),
                  ),
                );
                return row;
              }),
            )
          : h(
              "p",
              { class: "empty" },
              state.loaded
                ? "No suggestions to review."
                : "Loading suggestions…",
            ),
    ),
    todoPanel(),
  );
}

async function removeAllSortedMail() {
  if (state.busy.has("mail-sorter")) return;
  const ids = state.mailSort.map(({ id }) => id);
  if (
    !ids.length ||
    !window.confirm(
      `Move ${ids.length} ${ids.length === 1 ? "message" : "messages"} from Mail sorter to Trash?`,
    )
  )
    return;
  state.busy.add("mail-sorter");
  render();
  try {
    const { queued } = await api("mail-sorter", {
      method: "POST",
      body: JSON.stringify({ ids }),
    });
    showNotice(
      queued
        ? `Queued ${queued} ${queued === 1 ? "message" : "messages"} for Trash.`
        : "These messages have already been reviewed.",
    );
    await refresh();
  } catch (error) {
    showNotice(error.message || "Could not queue these messages for Trash.");
  } finally {
    state.busy.delete("mail-sorter");
    render();
  }
}

async function decide(event, status) {
  if (state.busy.has(event.id)) return;
  state.busy.add(event.id);
  document
    .getElementById("review-" + event.id)
    ?.querySelectorAll("button")
    .forEach((control) => {
      control.disabled = true;
    });
  try {
    await api("events/" + encodeURIComponent(event.id), {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    state.review = state.review.filter((item) => item.id !== event.id);
    const saved = state.events.find((item) => item.id === event.id);
    if (saved) saved.status = status;
    if (status === "dismissed")
      state.events = state.events.filter((item) => item.id !== event.id);
    if (location.hash.startsWith("#review/"))
      history.replaceState(null, "", "#review");
    showNotice(
      status === "confirmed"
        ? "Event confirmed. Google Calendar publishing is queued."
        : "Suggestion dismissed.",
    );
    void refresh({ quiet: true });
  } catch (error) {
    showNotice(error.message || "The decision could not be saved.");
  } finally {
    state.busy.delete(event.id);
    render();
    if (state.route === "review")
      (document.getElementById("review-" + event.id) || main).focus();
  }
}

const jobNames = {
  "sort-trash": "Move mail to Trash",
  "agent-mail": "Mail analysis",
  gmail: "Gmail sync",
  microsoft: "Outlook sync",
  calendar: "Calendar sync",
  publish: "Calendar publishing",
  "rescan-text": "Mail rescan",
};
function ollamaModelSelector() {
  const extractor = state.status?.extractor;
  const models = extractor?.models || [];
  const preferred = extractor?.preferredModel || "";
  if (!models.length) return null;
  const busy = state.busy.has("ollama-model");
  const select = h(
    "select",
    {
      id: "ollama-model",
      "data-focus": "ollama-model",
      disabled: busy,
      "aria-describedby": "ollama-active-model",
    },
    h("option", { value: "" }, "Automatic"),
    preferred &&
      !models.includes(preferred) &&
      h(
        "option",
        { value: preferred, disabled: true },
        preferred + " (unavailable)",
      ),
    models.map((model) => h("option", { value: model }, model)),
  );
  select.value = preferred;
  select.addEventListener("change", async () => {
    state.busy.add("ollama-model");
    try {
      select.disabled = true;
      await api("ollama/model", {
        method: "PUT",
        body: JSON.stringify({ model: select.value || null }),
      });
      await refresh();
      showNotice("Ollama model updated.");
    } catch (error) {
      showNotice(error.message || "Could not update the Ollama model.");
    } finally {
      state.busy.delete("ollama-model");
      render();
    }
  });
  return h(
    "div",
    { class: "ollama-model-field" },
    h("label", { for: "ollama-model" }, "Chat model"),
    select,
    h("p", { id: "ollama-active-model" }, "Active: " + extractor.model),
  );
}

function connections() {
  const activeJobs = state.jobs.filter((job) => !job.reconnectRequired);
  const failures = activeJobs.filter((job) => job.last_error);
  const pausedJobs = state.jobs.length - activeJobs.length;
  const activity = [
    activeJobs.length - failures.length + " queued or processing",
    failures.length + " retrying",
  ];
  if (pausedJobs) activity.push(pausedJobs + " paused for reconnect");
  return h(
    "div",
    {},
    pageHead("Connections", "Manage your mailboxes and check local sync."),
    h(
      "div",
      { class: "connections-layout" },
      h(
        "section",
        { class: "full-panel" },
        h(
          "div",
          { class: "panel-head" },
          h("h2", {}, "Mail accounts"),
          h("span", { class: "count" }, state.accounts.length),
        ),
        state.accounts.length
          ? state.accounts.map((item) => {
              const action = item.reconnectRequired
                ? "Reconnect"
                : item.gmailPermissionsUpdateRequired ||
                    item.mailPermissionsUpdateRequired
                  ? "Update permissions"
                  : "Connect";
              return h(
                "div",
                { class: "connection-row" },
                h(
                  "div",
                  {},
                  h("strong", {}, item.email),
                  h(
                    "p",
                    {},
                    item.provider === "google" ? "Google" : "Microsoft Outlook",
                  ),
                  item.reconnectRequired &&
                    h("p", {}, "Sync is paused until you sign in again."),
                ),
                item.connected &&
                  !item.gmailPermissionsUpdateRequired &&
                  !item.mailPermissionsUpdateRequired
                  ? statusBadge("Connected")
                  : button(action, () => void connectAccount(item), {
                      "aria-label": action + " " + item.email,
                      "data-focus": "connect:" + item.email,
                    }),
              );
            })
          : h(
              "p",
              { class: "empty" },
              state.loaded ? "Account list unavailable." : "Loading accounts…",
            ),
      ),
      h(
        "div",
        { class: "connection-stack" },
        h(
          "section",
          { class: "full-panel" },
          h("div", { class: "panel-head" }, h("h2", {}, "Local services")),
          h(
            "div",
            { class: "connection-row" },
            h("div", {}, h("strong", {}, "Ollama"), ollamaModelSelector()),
            extractorStatus(),
          ),
          h(
            "div",
            { class: "connection-row" },
            h(
              "div",
              {},
              h("strong", {}, "Calendar and mail polling"),
              state.status &&
                h(
                  "p",
                  {},
                  "Every " + state.status.pollIntervalSeconds + " seconds",
                ),
            ),
            state.status
              ? statusBadge("Running")
              : statusBadge("Unknown", "neutral"),
          ),
          h(
            "div",
            { class: "connection-row" },
            h(
              "div",
              {},
              h("strong", {}, "Recent mail"),
              h("p", {}, "Rebuild the queue of unreviewed email suggestions."),
            ),
            button(
              "Rescan",
              () => {
                if (
                  window.confirm(
                    "Rescan recent mail? Pending email suggestions will be rebuilt. Your saved decisions will be kept.",
                  )
                )
                  void queue("rescan-text", "Rescan queued.");
              },
              {
                disabled:
                  state.busy.has("rescan-text") ||
                  state.status?.extractor.status !== "ready",
                "data-focus": "rescan",
              },
            ),
          ),
        ),
        h(
          "section",
          { class: "full-panel" },
          h(
            "div",
            { class: "panel-head" },
            h("h2", {}, "Sync activity"),
            h("span", { class: "count" }, state.jobs.length),
          ),
          h(
            "div",
            { class: "connection-row" },
            h(
              "p",
              {},
              state.loaded ? activity.join(" · ") : "Loading sync activity…",
            ),
          ),
          state.activity &&
            h(
              "details",
              { class: "pipeline-activity" },
              h("summary", {}, "Chat and mail activity"),
              state.activity.inference.map((row) =>
                h(
                  "p",
                  {},
                  row.lane +
                    " · " +
                    row.calls +
                    " calls · " +
                    row.meanMs +
                    " ms average · " +
                    row.failures +
                    " failed",
                ),
              ),
              state.activity.documents.map((row) =>
                h("p", {}, row.count + " documents · " + row.status),
              ),
              state.activity.stages.map((row) =>
                h(
                  "p",
                  {},
                  [
                    row.origin,
                    row.reason || row.stage,
                    row.status,
                    "Attempt " + row.attempts,
                    row.elapsed != null ? row.elapsed + " ms" : "Running",
                  ].join(" · "),
                ),
              ),
            ),
          failures.map((job) =>
            h(
              "div",
              { class: "connection-row" },
              h(
                "div",
                {},
                h("strong", {}, jobNames[job.kind] || job.kind),
                h("p", {}, job.email),
                h("p", {}, job.last_error),
              ),
              statusBadge("Retrying", "warning"),
            ),
          ),
        ),
      ),
    ),
  );
}

async function connectAccount(item) {
  const tab = window.open("about:blank", "_blank");
  if (!tab) {
    showNotice("Allow pop-ups to connect this account.");
    return;
  }
  tab.opener = null;
  try {
    const { url } = await api(
      "accounts/" + encodeURIComponent(item.email) + "/connect",
      { method: "POST" },
    );
    const destination = new URL(url);
    if (
      ![
        "https://accounts.google.com",
        "https://login.microsoftonline.com",
      ].includes(destination.origin)
    )
      throw new Error("The sign-in address was rejected.");
    tab.location.replace(destination.href);
    showNotice("Finish sign-in in the other tab, then return here.");
  } catch (error) {
    tab.close();
    showNotice(error.message || "Could not open account sign-in.");
  }
}

async function queue(path, message) {
  if (state.busy.has(path)) return;
  state.busy.add(path);
  render();
  try {
    await api(path, { method: "POST" });
    showNotice(message);
    await refresh();
  } catch (error) {
    showNotice(error.message || "Could not queue the action.");
  } finally {
    state.busy.delete(path);
    render();
  }
}

function focusReviewLink() {
  const prefix = "#review/";
  if (!location.hash.startsWith(prefix)) return;
  try {
    const item = document.getElementById(
      "review-" + decodeURIComponent(location.hash.slice(prefix.length)),
    );
    item?.focus();
  } catch {
    /* Ignore malformed fragments. */
  }
}

function routeChange() {
  const requested = location.hash.slice(1).split("/")[0];
  state.route = Object.hasOwn(routes, requested) ? requested : "calendar";
  if (state.route !== "review") state.verification = null;
  render();
  if (!location.hash.includes("/")) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
}

document.querySelector(".skip").addEventListener("click", (event) => {
  event.preventDefault();
  main.focus();
});
sync.addEventListener("click", () => void queue("sync", "Sync queued."));
window.addEventListener("hashchange", () => {
  routeChange();
  if (["review", "connections"].includes(state.route))
    void refresh({ quiet: true });
});
setInterval(() => {
  if (!document.hidden) void refresh({ quiet: true });
}, 60000);
window.addEventListener("focus", () => {
  if (state.route === "connections") void refresh({ quiet: true });
});
routeChange();
void refresh();
