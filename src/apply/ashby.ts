import { runApplication, type AdapterSpec } from "./engine.js";
import type { ApplyInput, ApplyResult } from "./types.js";

/** Ashby (jobs.ashbyhq.com/<co>/<id>/application): _systemfield_name/_systemfield_email/_systemfield_resume, custom entries, Yes/No button groups. */
export const ashbySpec: AdapterSpec = {
  ats: "ashby",
  // Current Ashby builds render no <form>: the container holds the fields; the submit <button> has no type.
  formSelector: ".ashby-application-form-container, form, [class*=\"ashby-application-form\"]",
  submitSelector: "button.ashby-application-form-submit-button, button[type=submit]",
  confirmationSelector: "[class*=\"successMessage\"], [data-testid=\"application-success\"]",
  confirmationUrl: /success|submitted|thanks/i,
};

export function applyToAshby(input: ApplyInput, formUrl: string): Promise<ApplyResult> {
  return runApplication(ashbySpec, input, formUrl);
}
