import { getDomain } from "tldts";
import { createRequire } from "node:module";
import type { ParsedMail } from "mailparser";
const { convert } = createRequire(import.meta.url)("html-to-text") as {
  convert(
    html: string,
    options: {
      wordwrap: false;
      selectors: { selector: string; options: { ignoreHref: true } }[];
    },
  ): string;
};

export function organizationEmailText(html: string) {
  return convert(html.slice(0, 60_000), {
    wordwrap: false,
    selectors: [{ selector: "a", options: { ignoreHref: true } }],
  });
}

const personalProviders = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
]);
const role =
  /(?:^|[+._\s-])(?:no[._\s-]?reply|do[._\s-]?not[._\s-]?reply|notification[s]?|mailer|bounce[s]?|postmaster|support|team|security|account[s]?|billing|service[s]?|marketing|updates?|newsletter[s]?|admin|helpdesk|info|alerts?|automated)(?:$|[+._\s-])/i;
export type SenderKind = "individual" | "organization" | "unknown";
const otpWords =
  /\b(?:otp|one[- ]time (?:pass(?:word|code)?|code|pin)|(?:security|verification|recovery|backup|confirmation|authentication|sign[- ]?in|login|sudo) (?:codes?|passcodes?|pins?)|(?:confirmation|verification|activation) link|(?:confirm|verify|activate) (?:your )?(?:email(?: address)?|account|identity|sign[- ]?in))\b/i;
const otpSubject =
  /\b(?:otp|one[- ]time (?:code|password|passcode|pin)|(?:verification|recovery|backup|confirmation|sign[- ]?in|login|authentication|sudo) (?:codes?|passcodes?|pins?))\b/i;
const secret =
  /\b\d{4,10}\b|\b[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3}\b|\b(?:code|pin|passcode)\s*(?:is|:)\s*[A-Za-z0-9-]{4,24}\b/i;
const promo =
  /\b(?:unsubscribe|sponsored|promotional offer|limited[- ]time offer|promo code|special offer|exclusive offer|buy now|book (?:a|your) demo|sales pitch|thought leadership|discount code)\b/i;

function personWords(name: string) {
  return (
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/\p{L}+/gu) || []
  );
}

export function classifySender(mail: ParsedMail) {
  const from = mail.from?.value[0];
  const address = from?.address?.trim().toLowerCase() || "";
  const senderName = (from?.name || "").trim().slice(0, 200);
  const [local = "", host = ""] = address.split("@");
  const organization = getDomain(host, { allowPrivateDomains: true }) || "";
  const automated =
    [
      "list-id",
      "list-unsubscribe",
      "list-post",
      "feedback-id",
      "x-autoreply",
      "x-autorespond",
    ].some((key) => mail.headers.has(key)) ||
    !["", "no"].includes(
      String(mail.headers.get("auto-submitted") || "")
        .toLowerCase()
        .trim(),
    ) ||
    /^(?:bulk|list|junk)$/i.test(
      String(mail.headers.get("precedence") || "").trim(),
    );
  const words = personWords(senderName);
  const mailboxName = personWords(local.split("+")[0]).join("");
  const nameMatches = words.some(
    (word) => word.length >= 2 && mailboxName.includes(word),
  );
  const named =
    words.length >= 2 &&
    words.length <= 5 &&
    nameMatches &&
    !role.test(senderName) &&
    !role.test(local) &&
    !/\b(?:inc|ltd|llc|corp|company|foundation|university|office|department|group)\b/i.test(
      senderName,
    );
  const kind: SenderKind =
    automated || role.test(local) || role.test(senderName)
      ? "organization"
      : named && mail.from?.value.length === 1
        ? "individual"
        : organization && !personalProviders.has(organization)
          ? "organization"
          : "unknown";
  return { senderName, senderKind: kind, organization };
}

export function hasVerificationSecret(
  subject: string,
  body: string,
  html = "",
) {
  const visible = html
    .slice(0, 60000)
    .replace(
      /<!--[\s\S]*?-->|<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,
      " ",
    )
    .replace(/<[^>]+>/g, " ");
  const text = [subject, body, visible].join("\n");
  const link =
    /\b(?:confirmation|verification|activation|confirm|verify|activate|sign[- ]?in)\b[^.]{0,100}https?:\/\//i.test(
      body,
    ) ||
    /<a\b[^>]*href\s*=\s*["']https?:\/\/[^>]*>\s*(?:<[^>]+>\s*)*(?:confirm|verify|activate|sign in)\b/i.test(
      html.slice(0, 60000),
    );
  return (
    (otpSubject.test(subject) || otpWords.test(text)) &&
    (secret.test(text) ||
      link ||
      Boolean(verificationDetails(subject, body, html).link))
  );
}

export function verificationDetails(
  subject: string,
  body: string,
  html: string,
) {
  html = html
    .slice(0, 60000)
    .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote\s*>/gi, "")
    .replace(/<[^>]+class\s*=\s*["'][^"']*\bgmail_quote\b[\s\S]*$/i, "");
  const text = [subject, body || organizationEmailText(html)]
    .join("\n")
    .replace(/https?:\/\/[^\s<>"']+/gi, "");
  const codes = [
    ...text.matchAll(/\b([A-Z0-9]{4,10}(?:-[A-Z0-9]{3,8}){0,2})\b/g),
  ]
    .map((match) => match[1])
    .filter((value) => /\d/.test(value) && !/^(?:19|20)\d\d$/.test(value));
  const labeled = text.match(
    /\b(?:code|otp|pin|passcode)\s*(?:is\b\s*|[:=]\s*|\n\s*)([A-Z0-9]{4,10}(?:-[A-Z0-9]{3,8}){0,2})\b/i,
  )?.[1];
  const uniqueCodes = [...new Set(codes)];
  const code =
    labeled && /\d/.test(labeled)
      ? labeled
      : uniqueCodes.length === 1
        ? uniqueCodes[0]
        : null;

  const action =
    /\b(?:confirm(?:ation)?|verify|verification|activate|activation|sign[ -]?in|log[ -]?in)\b/i;
  const anchors = [
    ...html.matchAll(
      /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi,
    ),
  ];
  const rawLinks = anchors
    .filter((anchor) => action.test(organizationEmailText(anchor[4])))
    .map((anchor) => anchor[1] || anchor[2] || anchor[3]);
  if (
    !rawLinks.length &&
    /\b(?:confirmation|verification|activation) link\b/i.test(subject)
  )
    rawLinks.push(
      ...anchors
        .filter((anchor) =>
          /^(?:click here|continue|open link)$/i.test(
            organizationEmailText(anchor[4]).trim(),
          ),
        )
        .map((anchor) => anchor[1] || anchor[2] || anchor[3]),
    );
  if (!rawLinks.length && action.test(subject + "\n" + body))
    rawLinks.push(
      ...(body.match(/https:\/\/[^\s<>"']+/gi) ?? []).map((url) =>
        url.replace(/[.,)>]+$/, ""),
      ),
    );
  const links = new Set(
    rawLinks.flatMap((raw) => {
      try {
        const url = new URL(raw.replace(/&amp;|&#38;|&#x26;/gi, "&"));
        return url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          url.href.length <= 4096
          ? [url.href]
          : [];
      } catch {
        return [];
      }
    }),
  );
  return { code, link: links.size === 1 ? [...links][0] : null };
}

export function replyEligible(mail: {
  senderName: string;
  senderKind: SenderKind;
  sender: string;
  replyTo: string;
  subject: string;
  body: string;
}) {
  return (
    mail.senderKind === "individual" &&
    !!mail.senderName &&
    mail.sender === mail.replyTo &&
    !promo.test(mail.subject + "\n" + mail.body) &&
    !hasVerificationSecret(mail.subject, mail.body)
  );
}

export function hasAccountAction(subject: string, body: string) {
  const text = subject + "\n" + body;
  return (
    /\b(?:account|profile|permissions?|privacy|policy|policies|terms|security|password|access|verification|compliance|suspension|suspended|two[- ]factor|2fa|appeal)\b/i.test(
      text,
    ) &&
    /\b(?:action required|required action|must|need to|please|update|review|verify|confirm|enable|accept|reset|secure|restore|appeal|complete|re[- ]?authenticate|respond|before|by)\b/i.test(
      text,
    )
  );
}
