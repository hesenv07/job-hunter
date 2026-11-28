import type { IncomingEmail } from "../../src/mail/imap.js";
import type { LlmClient, LlmRequest } from "../../src/llm/types.js";

/** Scripted LLM: handler decides per request; every request is recorded. Never talks to a network. */
export class FakeLlm implements LlmClient {
  readonly name = "fake";
  calls: LlmRequest[] = [];
  constructor(private handler: (req: LlmRequest, n: number) => unknown) {}
  async json<T>(req: LlmRequest): Promise<T> {
    this.calls.push(req);
    const out = this.handler(req, this.calls.length - 1);
    if (out instanceof Error) throw out;
    return out as T;
  }
}

export const mail = (o: Partial<IncomingEmail> = {}): IncomingEmail => ({
  messageId: "<m1@x>", inReplyTo: null, references: [], from: "jane@acme.example", fromDomain: "acme.example",
  subject: "Re: Backend Engineer", date: new Date(), text: "Hi, can we talk?", isBounce: false, ...o,
});

