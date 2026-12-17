import "./chat.css";

const key = "pa-chat";
const label = (name) =>
  name
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (v) => v.toUpperCase());
const date = (value) =>
  new Date(value).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
const primary = { class: "button chat-primary" };
export function mountChat(main, h, button) {
  const session =
    sessionStorage.getItem(key + "-session") || crypto.randomUUID();
  sessionStorage.setItem(key + "-session", session);
  let conversation = sessionStorage.getItem(key) || undefined,
    boundary = Number(sessionStorage.getItem(key + "-mark")) || undefined;
  let accounts = [],
    registry = [],
    messages = [],
    threads = [],
    more = false,
    busy = false,
    controller,
    active,
    version = 0;
  const pane = h("aside", {
    class: "chat-history",
    "aria-label": "Conversations",
  });
  const feed = h("section", {
    class: "chat-feed",
    "aria-label": "Conversation",
    tabindex: "0",
  });
  const status = h("div", { class: "chat-status", role: "status" });
  const input = h("textarea", {
    rows: "2",
    placeholder: "Ask a question or choose a tool",
    "aria-label": "Message",
    maxlength: 8000,
  });
  const send = button("Send", () => (busy ? stop() : submit()), primary);
  const source = h(
    "select",
    { "aria-label": "Source" },
    ["Auto", "Web", "Documents"].map((v) => h("option", {}, v)),
  );
  const picker = h(
    "select",
    { "aria-label": "Choose a tool" },
    h("option", { value: "" }, "Tools"),
  );
  const fields = h("div", { class: "chat-fields" });
  function showHistory(visible) {
    pane.classList.toggle("drawer-open", visible && narrow());
    pane.classList.toggle("collapsed", !visible && !narrow());
  }
  const toggle = button("History", () => {
    const visible = !pane.getClientRects().length;
    showHistory(visible);
    if (!visible) toggle.focus();
    else pane.querySelector("button")?.focus();
  });
  const shell = h(
    "div",
    { class: "chat" },
    pane,
    h(
      "div",
      { class: "chat-main" },
      h(
        "header",
        {},
        toggle,
        button("New chat", () => openThread()),
      ),
      feed,
      h(
        "div",
        { class: "chat-bottom" },
        fields,
        status,
        h(
          "div",
          { class: "chat-composer" },
          input,
          h("div", { class: "chat-controls" }, picker, source, send),
        ),
      ),
    ),
  );
  main.replaceChildren(shell);
  const narrow = () => matchMedia("(max-width: 950px)").matches;
  const scrollKey = () => key + "-scroll-" + (conversation || "new");
  feed.onscroll = () =>
    sessionStorage.setItem(scrollKey(), String(feed.scrollTop));
  shell.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (fields.childElementCount) {
        fields.replaceChildren();
        input.focus();
      } else {
        showHistory(false);
        toggle.focus();
      }
    }
  });
  async function api(path = "", body, signal) {
    const res = await fetch("/api/chat" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        "X-Chat-Session": session,
      },
      cache: "no-store",
      body: body && JSON.stringify(body),
      signal: signal || AbortSignal.timeout(150000),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "Request failed. Try again.");
    return data;
  }
  function fail(e) {
    status.textContent = e.name === "AbortError" ? "Stopped." : e.message;
  }
  function select(id, mark) {
    conversation = id;
    boundary = mark;
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
    sessionStorage.setItem(key + "-mark", String(mark));
  }
  async function load(mode = "restore") {
    const n = ++version;
    const params = new URLSearchParams();
    if (conversation) params.set("conversation", conversation);
    else if (boundary != null) params.set("boundary", boundary);
    if (mode === "older") params.set("before", messages[0].seq);
    const data = await api("?" + params);
    if (n !== version || !shell.isConnected) return;
    const oldHeight = feed.scrollHeight,
      oldScroll = feed.scrollTop,
      restore = sessionStorage.getItem(scrollKey());
    if (!registry.length) {
      accounts = data.accounts;
      registry = data.registry;
      for (const t of registry)
        picker.append(
          h(
            "option",
            { value: t.action, disabled: t.disabled },
            label(t.tool) +
              " · " +
              t.description +
              (t.disabled ? " (setup required)" : ""),
          ),
        );
    }
    threads = data.conversations;
    more = data.more;
    select(conversation, data.boundary);
    messages =
      mode === "older" ? [...data.messages, ...messages] : data.messages;
    render();
    feed.scrollTop =
      mode === "older"
        ? oldScroll + feed.scrollHeight - oldHeight
        : mode === "restore" && restore != null
          ? Number(restore)
          : feed.scrollHeight;
    if (mode !== "older") {
      const focus =
        messages.at(-1)?.body.results?.at(-1)?.state === "clarify"
          ? feed.querySelector(
              "article:last-child form :is(input,select,textarea)",
            )
          : null;
      (focus || input).focus({ preventScroll: true });
      if (focus) focus.scrollIntoView({ block: "nearest" });
    }
  }
  async function openThread(id) {
    if (busy) return;
    if (narrow()) showHistory(false);
    fields.replaceChildren();
    status.textContent = "";
    select(id, undefined);
    messages = [];
    input.value = "";
    feed.replaceChildren();
    try {
      await load("new");
    } catch (e) {
      fail(e);
    }
  }
  function prose(text) {
    const lines = text.split("\n");
    return h(
      "div",
      { class: "chat-prose" },
      lines.map((line) => {
        const title = line.match(/^#{1,4} (.*)/);
        const raw = title ? title[1] : line.replace(/^[-*] /, "• ");
        return h(
          title ? "h3" : "p",
          {},
          raw
            .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
            .map((v) =>
              v.startsWith("**")
                ? h("strong", {}, v.slice(2, -2))
                : v.startsWith("`")
                  ? h("code", {}, v.slice(1, -1))
                  : v,
            ),
        );
      }),
    );
  }
  function resultsView(action, data) {
    if (action === "menu.show")
      return h(
        "div",
        {},
        data.meals.map((m, i) => [
          i === 0 || data.meals[i - 1].weekday !== m.weekday
            ? h("h3", {}, m.weekday)
            : null,
          h(
            "p",
            {},
            h(
              "strong",
              {},
              label(m.meal) + " · " + m.startLocal + " – " + m.endLocal,
            ),
          ),
          h("p", {}, m.items.join(", ")),
        ]),
      );
    if (data.events)
      return h(
        "div",
        {},
        display({ range: data.range, coverage: data.coverage }),
        data.events.map((e) =>
          h(
            "div",
            { class: "chat-item" },
            h("strong", {}, e.title),
            h("p", {}, date(e.start) + " – " + date(e.end)),
            h(
              "span",
              { class: "chat-meta" },
              [e.source, e.status, e.account, e.location]
                .filter(Boolean)
                .join(" · "),
            ),
            h(
              "div",
              {},
              button("Details", () =>
                startTool("calendar.detail", { eventId: e.id }),
              ),
            ),
          ),
        ),
      );
    if (action === "todo.list" && data.length)
      return h(
        "div",
        {},
        data.map((t) =>
          h(
            "div",
            { class: "chat-item" },
            h("strong", {}, t.title),
            h(
              "p",
              { class: "chat-meta" },
              [
                t.status,
                t.priority,
                t.project_tag,
                t.account,
                t.due_at && date(t.due_at),
              ]
                .filter(Boolean)
                .join(" · "),
            ),
            button(t.status === "open" ? "Complete…" : "Reopen…", () =>
              startTool(t.status === "open" ? "todo.complete" : "todo.reopen", {
                account: t.account,
                todo_id: t.id,
              }),
            ),
          ),
        ),
      );
    return display(data);
  }
  function display(value) {
    if (value == null) return "—";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (typeof value !== "object")
      return typeof value === "string" &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:/.test(value) &&
        Number.isFinite(Date.parse(value))
        ? date(value)
        : String(value);
    if (Array.isArray(value)) {
      if (!value.length) return h("span", { class: "chat-meta" }, "No items");
      if (value.every((v) => typeof v === "string")) return value.join(", ");
      return value.map((v) => h("div", { class: "chat-item" }, display(v)));
    }
    return h(
      "dl",
      {},
      Object.entries(value)
        .filter(
          ([k, v]) =>
            ![
              "id",
              "turnId",
              "snapshotId",
              "messageId",
              "draftId",
              "token",
              "hashes",
              "source_revision",
              "target_version",
              "version",
              "nextCursor",
              "private",
            ].includes(k) &&
            v != null &&
            v !== "" &&
            (!Array.isArray(v) || v.length),
        )
        .map(([k, v]) => [h("dt", {}, label(k)), h("dd", {}, display(v))]),
    );
  }
  function startTool(action, args = {}) {
    const meta = registry.find((t) => t.action === action);
    picker.value = "";
    source.value = "Auto";
    if (!meta) return;
    if (meta.disabled) {
      status.textContent = "Set up this capability on the backend first.";
      return;
    }
    run("", { action, args, text: input.value.trim() || meta.description });
  }
  function control(k, prop, choices, current) {
    if (prop.anyOf) prop = prop.anyOf[0];
    const type = prop.type || prop.anyOf?.[0]?.type;
    if (!choices && ["account", "accounts"].includes(k))
      choices = accounts.map((id) => ({ id, label: id }));
    const options =
      choices ||
      prop.enum?.map((id) => ({ id, label: id })) ||
      (type === "boolean"
        ? [
            { id: "true", label: "Yes" },
            { id: "false", label: "No" },
          ]
        : null);
    let el;
    if (options) {
      el = h(
        "select",
        { multiple: type === "array" },
        type !== "array" && h("option", { value: "" }, "Choose…"),
        options.map((o) =>
          h("option", { value: o.id === "" ? "__auto" : o.id }, o.label),
        ),
      );
    } else if (type === "object") {
      const group = h("fieldset", {}, h("legend", {}, label(k)));
      if (prop.properties) {
        const controls = Object.entries(prop.properties).map(([name, p]) =>
          control(name, p, null, current?.[name]),
        );
        group.append(...controls.map((c) => c.node));
        return { node: group, get: () => values(controls), k };
      }
      el = h("textarea", { placeholder: '{"title":"New title"}', rows: 3 });
    } else if (/body|markdown|summary|evidence|note/i.test(k))
      el = h("textarea", { rows: 3 });
    else
      el = h("input", {
        type:
          prop.format === "date-time"
            ? "datetime-local"
            : prop.format === "date"
              ? "date"
              : type === "integer"
                ? "number"
                : prop.format === "email"
                  ? "email"
                  : prop.pattern?.includes("[0-5]")
                    ? "time"
                    : "text",
        placeholder:
          type === "array"
            ? "Separate with commas"
            : prop.pattern?.includes("[0-5]")
              ? "HH:mm"
              : "",
      });
    if (current != null) {
      if (prop.format === "date-time" && Number.isFinite(Date.parse(current)))
        el.value = new Date(Date.parse(current) + 19800000)
          .toISOString()
          .slice(0, 16);
      else if (options && Array.isArray(current)) {
        for (const o of el.options)
          o.selected = current.some(
            (v) => (typeof v === "string" ? v : JSON.stringify(v)) === o.value,
          );
      } else
        el.value = Array.isArray(current)
          ? current.join(", ")
          : String(current);
    }
    el.setAttribute("aria-label", label(k));
    return {
      node: h("label", {}, label(k), el),
      k,
      get() {
        const v = el.value.trim();
        if (v === "__auto") return null;
        if (!v) return undefined;
        if (type === "array")
          return options
            ? [...el.selectedOptions].map((o) =>
                prop.items?.type === "object" ? JSON.parse(o.value) : o.value,
              )
            : prop.items?.type === "object"
              ? JSON.parse(v)
              : v.split(",").map((s) => s.trim());
        if (type === "object") return JSON.parse(v);
        if (type === "boolean") return v === "true";
        if (type === "integer") return Number(v);
        if (prop.format === "date-time")
          return v + (v.length === 16 ? ":00" : "") + "+05:30";
        return v;
      },
    };
  }
  function values(controls) {
    return Object.fromEntries(
      controls
        .map((c) => [c.k, c.get()])
        .filter(
          ([, v]) =>
            v !== undefined &&
            (!(v && typeof v === "object") || Object.keys(v).length),
        ),
    );
  }
  function form(meta, data, turn) {
    const props = meta.inputs.properties,
      required = data.fields || [];
    const initial = data.args || {};
    const inputs = [],
      optional = h(
        "details",
        {},
        h("summary", {}, "Options and resolved fields"),
      );
    const node = h(
      "form",
      { class: "chat-form" },
      h("strong", {}, meta.description),
      data.message && h("p", {}, data.message),
    );
    for (const [k, p] of Object.entries(props)) {
      if (
        meta.inputs.required?.includes(k) &&
        !required.includes(k) &&
        !(k in initial)
      )
        continue;
      if (
        [
          "cursor",
          "snapshotId",
          "id",
          "eventId",
          "noticeId",
          "messageId",
          "threadId",
          "draftId",
          "target_event_id",
          "todo_id",
          "turnId",
          "source_attachment",
        ].includes(k) &&
        !data.choices?.[k]
      )
        continue;
      const c = control(k, p, data.choices?.[k], initial[k]);
      inputs.push(c);
      (required.includes(k) ? node : optional).append(c.node);
    }
    if (optional.childElementCount > 1) node.append(optional);
    node.append(
      h(
        "div",
        { class: "chat-controls" },
        h(
          "button",
          { type: "submit", class: "button chat-primary" },
          meta.write ? "Preview" : "Run",
        ),
        button("Cancel", () => {
          if (turn) run("/cancel", { turn, conversation });
          else fields.replaceChildren();
          input.focus();
        }),
      ),
    );
    node.onsubmit = (e) => {
      e.preventDefault();
      try {
        const args = values(inputs);
        if (turn) run("/resolve", { conversation, turn, args });
        else
          run("", {
            action: meta.action,
            args,
            text: input.value.trim() || meta.description,
          });
      } catch (e) {
        status.textContent = "Check the field format and try again.";
      }
    };
    if (!turn)
      queueMicrotask(() =>
        node.querySelector("input,select,textarea")?.focus(),
      );
    return node;
  }
  async function privateAction(action, id, box) {
    const list = await (
      await fetch("/api/verification", { cache: "no-store" })
    ).json();
    const n = list.find((v) => v.noticeId === id);
    if (!n) throw Error("Notice expired");
    if (action === "verification.show") {
      box.replaceChildren(
        h(
          "p",
          {},
          n.organization,
          " · ",
          n.code || "No code",
          n.link ? " · " + new URL(n.link).hostname : "",
        ),
      );
      return;
    }
    if (action === "verification.copy" && n.code) {
      await navigator.clipboard.writeText(n.code);
      status.textContent = "Code copied.";
      return;
    }
    if (
      action === "verification.open" &&
      n.link &&
      new URL(n.link).protocol === "https:"
    ) {
      location.assign(n.link);
      return;
    }
    throw Error("Private field unavailable");
  }
  function resultCard(r, m) {
    const { action, state, data, args } = r;
    const meta = registry.find((t) => t.action === action);
    const box = h(
      "section",
      { class: "chat-card" },
      h(
        "div",
        { class: "chat-meta" },
        label(action.split(".")[0]),
        " · ",
        meta?.description,
        " · ",
        state === "result"
          ? meta?.write
            ? "Receipt"
            : "Read"
          : state === "preview"
            ? "Pending approval"
            : label(state),
      ),
    );
    if (state === "clarify" && !m.inherited) {
      box.append(form(meta, data, m.turn));
      return box;
    }
    if (state === "expired" || (m.inherited && state === "clarify")) {
      box.append(
        "This interaction is no longer active.",
        button("Start again", () => startTool(action, args)),
      );
      return box;
    }
    if (state === "preview" && !m.inherited) {
      const verb =
        meta.interaction === "prepare"
          ? "Save proposal"
          : {
              "mail.sendDraft": "Send email",
              "review.approve": "Approve and queue",
              "sorter.trashAll": "Trash " + data.summary.count + " messages",
              "connections.authorize": "Connect mailbox",
              "verification.copy": "Copy code",
              "verification.open": "Open link",
            }[action] || label(action.split(".")[1]);
      box.append(
        display(data.summary),
        h("small", {}, "Expires " + date(data.expiresAt)),
        h(
          "div",
          { class: "chat-controls" },
          button(
            verb,
            () =>
              run(
                "/confirm",
                { conversation, turn: m.turn, token: data.token },
                r,
              ),
            primary,
          ),
          button("Cancel", () =>
            run("/cancel", { conversation, turn: m.turn }),
          ),
        ),
      );
    } else if (state === "error") {
      box.append(
        h("p", {}, data.message),
        !meta.write && button("Retry", () => startTool(action, args)),
      );
    } else if (
      action.startsWith("verification.") &&
      action !== "verification.today"
    ) {
      const privateBox = h("div", {}),
        id = data.noticeId || args?.noticeId;
      box.append(
        "Private verification result",
        privateBox,
        button("Reveal", () =>
          privateAction("verification.show", id, privateBox).catch(fail),
        ),
        button("Copy…", () => startTool("verification.copy", { noticeId: id })),
        button("Open link…", () =>
          startTool("verification.open", { noticeId: id }),
        ),
      );
    } else if (action === "verification.today") {
      for (const n of data)
        box.append(
          h(
            "div",
            { class: "chat-item" },
            h("p", {}, n.organization + " · " + date(n.receivedAt)),
            h(
              "p",
              { class: "chat-meta" },
              [n.hasCode && "Code", n.hostname].filter(Boolean).join(" · "),
            ),
            button("Private controls", () =>
              startTool("verification.show", { noticeId: n.noticeId }),
            ),
          ),
        );
      if (!data.length) box.append("No notices today.");
    } else if (action === "chat.help")
      box.append(
        ...data.map((t) => button(t.description, () => startTool(t.action))),
      );
    else if (data.citations && data.coverage) {
      box.append(
        h("p", {}, label(data.outcome)),
        data.answer || "",
        ...data.citations.map((c, i) => {
          const details = h(
            "details",
            {},
            h(
              "summary",
              {},
              "[" +
                (i + 1) +
                "] " +
                c.title +
                (c.locator.page ? " · Page " + c.locator.page : ""),
            ),
            h("p", {}, c.excerpt),
            display(c.locator),
          );
          if (c.kind === "web" && c.locator.url.startsWith("https://"))
            details.append(
              h(
                "a",
                { href: c.locator.url, target: "_blank", rel: "noreferrer" },
                "Open publisher",
              ),
            );
          if (c.kind === "document")
            details.ontoggle = async () => {
              if (details.open)
                try {
                  await api("/source/" + encodeURIComponent(c.id));
                } catch {
                  details.replaceChildren("Source unavailable");
                }
            };
          return details;
        }),
        display(data.coverage),
      );
    } else {
      if (
        (data.events && !data.events.length) ||
        (data.items && !data.items.length) ||
        (data.slots && !data.slots.length)
      )
        box.append(
          h(
            "p",
            {},
            action === "mail.find"
              ? "No matches in indexed mail."
              : "No matches in this scope.",
          ),
        );
      box.append(resultsView(action, data));
      if (
        meta.dialog === "None" &&
        !meta.write &&
        Object.keys(meta.inputs.properties).length
      )
        box.append(
          button("Filter", () =>
            fields.replaceChildren(
              form(
                meta,
                { args, fields: Object.keys(meta.inputs.properties) },
                null,
              ),
            ),
          ),
        );
      if (data.proposal?.id || (data.id && data.domain))
        box.append(
          button("Check status", () =>
            startTool("review.detail", { id: data.proposal?.id || data.id }),
          ),
        );
      if (action === "mail.find" || action === "mail.thread")
        for (const item of data.items || data.messages)
          box.append(
            button("Inspect " + (item.subject || item.sender), () =>
              startTool("mail.source", {
                account: args.account,
                messageId: item.messageId,
              }),
            ),
          );
      if (data.nextCursor)
        box.append(
          button("Next page", () =>
            startTool(action, { ...args, cursor: data.nextCursor }),
          ),
        );
      if (data.snapshotId && data.items.length)
        box.append(
          button("Trash displayed…", () =>
            startTool("sorter.trashAll", { snapshotId: data.snapshotId }),
          ),
        );
      if (data.draftId && data.bodyText)
        box.append(
          button("Review send…", () =>
            startTool("mail.sendDraft", {
              account: data.account,
              draftId: data.draftId,
            }),
          ),
        );
      if (!m.inherited && data.id && ["review", "edited"].includes(data.status))
        box.append(
          button("Review approval…", () =>
            startTool("review.approve", { id: data.id }),
          ),
        );
    }
    return box;
  }
  function render() {
    pane.replaceChildren(button("+ New chat", () => openThread(), primary));
    let day = "";
    for (const t of threads) {
      const d = date(t.created).split(",")[0];
      if (day !== d) pane.append(h("h3", {}, d));
      day = d;
      pane.append(
        button(t.title, () => openThread(t.id), {
          "aria-current": t.id === conversation ? "page" : null,
        }),
      );
    }
    feed.replaceChildren();
    if (more)
      feed.append(
        button("Load earlier messages", () => load("older").catch(fail)),
      );
    if (messages.some((m) => m.inherited))
      feed.append(
        button("Jump to earlier messages", () => {
          feed.scrollTop = 0;
          feed.focus();
        }),
      );
    if (!messages.length)
      feed.append(
        h(
          "div",
          { class: "chat-empty" },
          h("h1", {}, "Ask a question or choose a tool."),
          h(
            "div",
            { class: "chat-controls" },
            [
              ["menu.show", "Weekly menu"],
              ["todo.list", "My tasks"],
              ["calendar.agenda", "My schedule"],
            ].map(([id, name]) => button(name, () => run("", { action: id }))),
          ),
        ),
      );
    let last,
      divider = false;
    const divide = () =>
      h(
        "div",
        { class: "chat-divider" },
        "New chat · " +
          date(
            threads.find((t) => t.id === conversation)?.created || Date.now(),
          ),
      );
    for (const m of messages) {
      if (m.inherited && last !== m.conversation)
        feed.append(button("↗ " + m.title, () => openThread(m.conversation)));
      if (!m.inherited && !divider && last && last !== conversation) {
        feed.append(divide());
        divider = true;
      }
      last = m.conversation;
      const b = m.body;
      const line = h(
        "article",
        {
          class: "chat-" + m.role,
          "aria-label": m.role === "owner" ? "You" : "Assistant",
        },
        b.text && (m.role === "owner" ? h("p", {}, b.text) : prose(b.text)),
        b.question && h("p", {}, b.question),
        b.message && h("p", {}, b.message),
      );
      for (const choice of b.choices || [])
        line.append(
          button(choice, () => {
            input.value = choice;
            input.focus();
          }),
        );
      for (const r of b.results || []) {
        const card = resultCard(r, m);
        const source = {
          "menu.show": "View mess menu",
          "calendar.find": "View synced calendar details",
          "calendar.agenda": "View schedule including meals",
        }[r.action];
        if (
          source &&
          b.text &&
          b.results.length === 1 &&
          r.state === "result" &&
          !(r.action === "calendar.find" && r.data.events.length > 1)
        ) {
          line.append(h("details", {}, h("summary", {}, source), card));
        } else line.append(card);
      }
      feed.append(line);
    }
    if (messages.at(-1)?.inherited) feed.append(divide());
  }
  async function run(path, payload, preview) {
    if (busy) return;
    busy = true;
    status.textContent = "Working…";
    send.textContent = "Stop";
    controller = new AbortController();
    active = payload.turn || crypto.randomUUID();
    try {
      const data = await api(
        path,
        path ? payload : { ...payload, turn: active, conversation, boundary },
        AbortSignal.any([controller.signal, AbortSignal.timeout(155000)]),
      );
      if (!shell.isConnected) return;
      if (data.conversation) select(data.conversation, boundary);
      const last = data.results?.at(-1);
      status.textContent = "";
      if (data.mode !== "error" && last?.state !== "error") {
        input.value = "";
        fields.replaceChildren();
      }
      await load("latest");
      if (preview && last?.state === "result") {
        if (preview.action === "connections.authorize") {
          const r = await fetch(
            "/api/accounts/" +
              encodeURIComponent(preview.args.account) +
              "/connect",
            { method: "POST" },
          );
          if (!r.ok) throw Error("OAuth unavailable. Check Connections.");
          location.assign((await r.json()).url);
        } else if (preview.action.startsWith("verification."))
          await privateAction(preview.action, preview.args.noticeId, status);
      }
      if (last?.action === "chat.navigate" && last.state === "result")
        location.hash = last.data.hash;
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
      send.textContent = "Send";
      active = null;
    }
  }
  function stop() {
    controller?.abort();
    if (conversation && active)
      api("/cancel", { conversation, turn: active })
        .then(() => load("latest"))
        .catch(fail);
  }
  function submit() {
    const text = input.value.trim();
    if (!text) return;
    const action =
      source.value === "Web"
        ? "search.web"
        : source.value === "Documents"
          ? "search.documents"
          : undefined;
    run("", { text, action, args: action ? { query: text } : undefined });
  }
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  picker.onchange = () => startTool(picker.value);
  load().catch((e) => {
    fail(e);
    feed.append(button("Retry", () => openThread()));
  });
}
