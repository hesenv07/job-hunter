import { runApplication, type AdapterSpec } from "./engine.js";
import type { ApplyInput, ApplyResult } from "./types.js";

/** Workable (apply.workable.com/<co>/j/<shortcode>/apply): firstname, lastname, email, phone, resume (data-ui), QA_<id> custom questions, gdpr checkbox. */
export const workableSpec: AdapterSpec = {
  ats: "workable",
  formSelector: "form[data-ui=\"application-form\"], form[data-ui=\"apply-form\"], form",
  submitSelector: "button[data-ui=\"apply-button\"], button[type=submit]",
  confirmationSelector: "[data-ui=\"application-confirmation\"], [data-ui=\"confirmation\"]",
  confirmationUrl: /confirmation|thank|success|submitted/i,
};

export function applyToWorkable(input: ApplyInput, formUrl: string): Promise<ApplyResult> {
  return runApplication(workableSpec, input, formUrl);
}
