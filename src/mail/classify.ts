import { z } from "zod";
import { BudgetExceededError, type LlmClient } from "../llm/types.js";
import { DATA_RULES, looksLikeInjection, untrusted } from "../llm/untrusted.js";
import type { ReplyClass } from "../types.js";
import type { IncomingEmail } from "./imap.js";

export type Classification = {
  cls: ReplyClass | "bounce";
  confidence: number;
  summary: string; // <= 200 chars, Azerbaijani
  optOut: boolean;
  needsFounder: boolean;
};

const REPLY_CLASSES = ["interview", "rejection", "auto_ack", "question", "other"] as const;

const LlmOut = z.object({
  cls: z.enum(REPLY_CLASSES),
  confidence: z.number().min(0).max(1),
  summary: z.string(),
  optOut: z.boolean(),
});

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["cls", "confidence", "summary", "optOut"],
  properties: {
    cls: { type: "string", enum: [...REPLY_CLASSES] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    summary: { type: "string", maxLength: 200 },
    optOut: { type: "boolean" },
  },
} as const;

const SYSTEM = `You classify ONE email received by a job seeker (replies to applications or cold outreach).
Classes: interview (invites to talk/interview/call/assessment/schedule), rejection (declines, position filled, not moving forward), auto_ack (automatic receipt confirmation, out-of-office, no-reply notice), question (a human asks the candidate something or requests info/documents), other (anything else human).
optOut = true only if the sender asks not to be contacted again / to be removed.
summary: one short sentence in Azerbaijani (max 200 chars) describing what the sender wants.
${DATA_RULES}
Return only JSON matching the schema.`;

/** Quoted history removed; "On ... wrote:" and ">" lines cut. */
export function stripQuoted(text: string): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .{5,200}wrote:\s*$/i.test(line) || /^\s*-{2,}\s*(Original Message|Forwarded)/i.test(line) || /^\s*From:\s.+@/i.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

const OPT_OUT_STRONG = /(remove me (from)?|take me off|do not (email|contact)( me)?|don'?t (email|contact)( me)?|stop (emailing|contacting|sending)|not interested,? (please )?(do not|don'?t) contact|never contact me)/i;
const OPT_OUT_WORD = /\bunsubscribe\b/i;
const BARE_NO = /^\s*(no|no thanks|no thank you|nope|please no)[\s.!]*$/i;

const AUTO_ACK = /(we (have )?received your (application|resume|cv)|thank you for (applying|your application|your interest)|thanks for applying|your application (has been|was) (received|submitted)|automatic(ally generated)? (reply|response|message)|auto[- ]?reply|out of office|this is an automated|do not reply to this (email|message)|no-?reply)/i;
const HUMAN_HINT = /(unfortunately|regret|not (be )?(moving|proceeding) forward|other candidates|will not be|we would like to (invite|schedule)|schedule|interview|availability|available for a call|next steps|move forward with)/i;
const REJECTION = /(unfortunately|we regret|not (be )?(moving|proceeding) (forward|further)|decided to (move|go) forward with (other|another)|move forward with other candidates|will not be proceeding|position has been filled|not a (good )?(match|fit) at this time|not (be )?selected)/i;
const INTERVIEW = /(calendly\.com|cal\.com\/|goodtime\.io|greenhouse\.io\/[^\s]*schedul|schedule (a|an|your) (call|interview|chat|meeting)|invite you to (an? )?interview|next steps?\b.{0,80}\b(call|interview))/i;
const NOREPLY_SENDER = /^(no-?reply|do-?not-?reply|donotreply|noreply|notifications?|mailer)[-_.+\w]*$/i;

export function isOptOutText(text: string): boolean {
  const body = stripQuoted(text);
  if (BARE_NO.test(body)) return true;
  if (OPT_OUT_STRONG.test(body)) return true;
  // "unsubscribe" in footers of legit mails is common; only count it near the top of the reply.
  return OPT_OUT_WORD.test(body.slice(0, 400));
}

export function preClassify(email: IncomingEmail): Classification | null {
  if (email.isBounce) {
    return { cls: "bounce", confidence: 1, summary: "Çatdırılma uğursuz oldu (bounce).", optOut: false, needsFounder: false };
  }
  if (isOptOutText(email.text)) {
    return { cls: "other", confidence: 0.95, summary: "Alıcı bir daha əlaqə saxlanmasını istəmir (opt-out).", optOut: true, needsFounder: false };
  }
  const head = `${email.subject}\n${stripQuoted(email.text).slice(0, 1500)}`;
  const rej = REJECTION.test(head);
  const inv = INTERVIEW.test(head);
  if (rej && !inv) {
    return { cls: "rejection", confidence: 0.9, summary: "Rədd cavabı.", optOut: false, needsFounder: false };
  }
  if (inv && !rej) {
    return { cls: "interview", confidence: 0.9, summary: "Müsahibə / zəng dəvəti.", optOut: false, needsFounder: true };
  }
  const noReply = NOREPLY_SENDER.test(email.from.split("@")[0] ?? "") && /(received your|has been received|was received|automated|thank you for|thanks for)/i.test(head);
  if (!rej && !inv && (noReply || AUTO_ACK.test(head)) && !HUMAN_HINT.test(head)) {
    return { cls: "auto_ack", confidence: 0.9, summary: "Avtomatik təsdiq: müraciət qəbul edildi.", optOut: false, needsFounder: false };
  }
  return null;
}

function fallbackSummary(cls: Classification["cls"]): string {
  switch (cls) {
    case "interview": return "Müsahibə / zəng dəvəti.";
    case "rejection": return "Rədd cavabı.";
    case "question": return "Namizədə sual və ya məlumat sorğusu.";
    case "auto_ack": return "Avtomatik təsdiq.";
    default: return "Digər cavab.";
  }
}

export async function classifyReply(llm: LlmClient, email: IncomingEmail): Promise<Classification> {
  const pre = preClassify(email);
  if (pre) return pre;
  const injection = looksLikeInjection(`${email.subject}\n${email.text}`);
  try {
    const raw = await llm.json<unknown>({
      system: SYSTEM,
      prompt: untrusted("email", `Subject: ${email.subject}\n\n${stripQuoted(email.text).slice(0, 1500)}`, 1800),
      schema: SCHEMA as unknown as Record<string, unknown>,
      tier: "fast",
      stage: "reply",
    });
    const r = LlmOut.parse(raw);
    return {
      cls: r.cls,
      confidence: r.confidence,
      summary: (r.summary.trim() || fallbackSummary(r.cls)).replace(/\s+/g, " ").slice(0, 200),
      optOut: r.optOut,
      needsFounder: r.cls === "interview" || r.cls === "question" || injection,
    };
  } catch (e) {
    if (e instanceof BudgetExceededError) {
      return { cls: "other", confidence: 0, summary: "AI limiti bitib, əl ilə baxın.", optOut: false, needsFounder: true };
    }
    // Unknown => never guess an action; flag for the founder.
    return { cls: "other", confidence: 0, summary: "Təsnif edilə bilmədi, əl ilə baxın.", optOut: false, needsFounder: true };
  }
}
