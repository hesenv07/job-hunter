import { runApplication, type AdapterSpec } from "./engine.js";
import type { ApplyInput, ApplyResult } from "./types.js";

/** Greenhouse (boards.greenhouse.io / job-boards.greenhouse.io): single-page form, ids first_name,last_name,email,phone,resume,cover_letter, custom question_<id> fields. */
export const greenhouseSpec: AdapterSpec = {
  ats: "greenhouse",
  formSelector: "#application-form, #application_form, form[action*=\"greenhouse\"], form",
  submitSelector: "#submit_app, button[type=submit], input[type=submit]",
  confirmationSelector: "#application_confirmation, .flash-success, [class*=confirmation]",
  confirmationUrl: /confirmation|thanks|thank-you/i,
  // job-boards.greenhouse.io parses the CV and re-renders the identity inputs: let that finish before filling.
  settleAfterUploadMs: 2000,
};

export function applyToGreenhouse(input: ApplyInput, formUrl: string): Promise<ApplyResult> {
  return runApplication(greenhouseSpec, input, formUrl);
}
