import { runApplication, type AdapterSpec } from "./engine.js";
import type { ApplyInput, ApplyResult } from "./types.js";

/** Lever (jobs.lever.co/<co>/<id>/apply): name, email, phone, org, urls[...], resume, comments, cards[...] custom questions. hCaptcha is a blocker. */
export const leverSpec: AdapterSpec = {
  ats: "lever",
  formSelector: "#application-form, form.application-form, form[action*=\"/apply\"], form",
  submitSelector: "#btn-submit, button[type=submit]",
  confirmationSelector: ".application-confirmation, [data-qa=\"application-confirmation\"]",
  confirmationUrl: /thanks|confirmation/i,
  settleAfterUploadMs: 1500, // Lever parses the resume and prefills fields shortly after upload
};

export function applyToLever(input: ApplyInput, formUrl: string): Promise<ApplyResult> {
  return runApplication(leverSpec, input, formUrl);
}
