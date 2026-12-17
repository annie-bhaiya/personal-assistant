import { request } from "node:https";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { Parser } from "htmlparser2";
import { db } from "./store.js";
import { digest } from "./harness.js";
import { passages } from "./rag.js";
import type { Args } from "./chat-reads.js";
import { ProposalError } from "./policy.js";

export function publicUrl(raw: string, domains?: string[]) {
  const u = new URL(raw);
  if (
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    !u.hostname.includes(".") ||
    ipaddr.isValid(u.hostname) ||
    (domains?.length &&
      !domains.some((d) => u.hostname === d || u.hostname.endsWith("." + d)))
  )
    throw Error("Disallowed public URL");
  u.hash = "";
  return u;
}
export function publicAddress(ip: string) {
  const address = ipaddr.parse(ip);
  return (
    address.range() === "unicast" &&
    (address.kind() === "ipv4" ||
      address.match(ipaddr.parse("2000::") as any, 3))
  );
}
// Pin the DNS answer through TLS connection establishment. Never forward a
// search credential on redirects, or send browser cookies to a publisher.
async function page(
  url: URL,
  signal: AbortSignal,
  key?: string,
  domains?: string[],
  depth = 0,
): Promise<{ url: string; body: string }> {
  const records = await lookup(url.hostname, { all: true });
  if (!records.length || !records.every((r) => publicAddress(r.address)))
    throw Error("Blocked destination");
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        signal,
        agent: false,
        family: records[0].family,
        lookup: (_host, _opts, cb) =>
          cb(null, records[0].address, records[0].family),
        headers: key
          ? { "X-Subscription-Token": key, Accept: "application/json" }
          : { Accept: "text/html" },
      },
      (response) => {
        const status = response.statusCode || 0;
        if (status !== 200) {
          response.destroy();
          if (
            !key &&
            depth < 3 &&
            [301, 302, 303, 307, 308].includes(status) &&
            response.headers.location
          ) {
            try {
              resolve(
                page(
                  publicUrl(
                    new URL(response.headers.location, url).href,
                    domains,
                  ),
                  signal,
                  undefined,
                  domains,
                  depth + 1,
                ),
              );
            } catch (e) {
              reject(e);
            }
          } else
            reject(Error(status === 429 ? "Rate limited" : "Page unavailable"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (b: Buffer) => {
          size += b.length;
          if (size > 1500000) response.destroy(Error("Page too large"));
          else chunks.push(b);
        });
        response.on("end", () =>
          resolve({
            url: url.href,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}
export function article(html: string) {
  let skip = 0,
    title = "",
    text = "",
    date = "",
    inTitle = false;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (
        skip ||
        [
          "nav",
          "script",
          "style",
          "footer",
          "noscript",
          "svg",
          "iframe",
          "template",
        ].includes(name) ||
        attrs.hidden !== undefined ||
        attrs["aria-hidden"] === "true" ||
        /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style || "")
      ) {
        skip++;
        return;
      }
      if (name === "title") inTitle = true;
      if (
        name === "meta" &&
        ["article:published_time", "date"].includes(
          attrs.property || attrs.name,
        )
      )
        date = attrs.content?.slice(0, 10);
      if (/^(p|h\d|tr|li|br)$/.test(name)) text += "\n\n";
    },
    onclosetag(name) {
      if (skip) skip--;
      else if (name === "title") inTitle = false;
    },
    ontext(value) {
      if (!skip) {
        if (inTitle) title += value;
        else text += value.replace(/\s+/g, " ") + " ";
      }
    },
  });
  parser.end(html);
  return {
    title: title.trim().slice(0, 200),
    text: text.trim().slice(0, 100000),
    date,
  };
}
export function publicTerms(q: string) {
  return !/@|https?:|\b(?:otp|password|token|secret|verification|my|our|private|mailbox|internal|confidential)\b|\b\d{5,}\b/i.test(
    q,
  );
}
export async function webEvidence(
  a: Args,
  signal: AbortSignal,
  fetchPage: typeof page = page,
) {
  const key = process.env.BRAVE_SEARCH_KEY;
  if (!publicTerms(a.query))
    throw new ProposalError("Provide only public search terms");
  const limitations: string[] = [],
    scope: string[] = [],
    ranked: Args[] = [];
  const budget = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  if (!key) limitations.push("Configure BRAVE_SEARCH_KEY for public research.");
  else
    try {
      const search = new URL("https://api.search.brave.com/res/v1/web/search");
      search.searchParams.set("q", a.query);
      search.searchParams.set("count", "10");
      const result = JSON.parse((await fetchPage(search, budget, key)).body);
      const seen = new Set<string>();
      for (const entry of (result.web?.results || []).slice(0, 10)) {
        if (seen.size >= 5 || budget.aborted) break;
        try {
          const url = publicUrl(entry.url, a.domains);
          if (seen.has(url.href)) continue;
          seen.add(url.href);
          const cached = db
            .prepare("SELECT * FROM public_pages WHERE url=? AND observed>?")
            .get(url.href, Date.now() - 3600000);
          let data;
          if (
            cached &&
            !a.publishedAfter &&
            !/today|latest|current/i.test(a.query)
          )
            data = JSON.parse(String(cached.article));
          else {
            const fetched = await fetchPage(url, budget, undefined, a.domains);
            data = {
              ...article(fetched.body),
              url: fetched.url,
              observedAt: new Date().toISOString(),
            };
            db.prepare("INSERT OR REPLACE INTO public_pages VALUES(?,?,?)").run(
              data.url,
              Date.now(),
              JSON.stringify(data),
            );
            db.exec(
              "DELETE FROM public_pages WHERE url IN(SELECT url FROM public_pages ORDER BY observed DESC LIMIT -1 OFFSET 100)",
            );
          }
          if (!data.text || scope.includes(data.url)) continue;
          scope.push(data.url);
          if (a.publishedAfter && (!data.date || data.date <= a.publishedAfter))
            continue;
          for (const span of passages(data.text)) {
            const score = (
              a.query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
            ).filter((w: string) => span.text.toLowerCase().includes(w)).length;
            if (score && !ranked.some((t) => t.excerpt === span.text))
              ranked.push({
                score,
                id: "web:" + digest([data.url, span.text]),
                kind: "web",
                title: data.title,
                excerpt: span.text,
                observedAt: data.observedAt,
                locator: {
                  url: data.url,
                  publisher: new URL(data.url).hostname,
                  publicationDate: data.date,
                },
              });
          }
        } catch {
          limitations.push("A result could not be inspected.");
        }
      }
    } catch (e) {
      limitations.push(
        e instanceof Error && e.message === "Rate limited"
          ? "Public search rate limited."
          : "Public search unavailable.",
      );
    }
  return {
    scope,
    examined: scope.length,
    limitations,
    citations: ranked.sort((a, b) => b.score - a.score).slice(0, 8),
    mode: "lexical",
  };
}
