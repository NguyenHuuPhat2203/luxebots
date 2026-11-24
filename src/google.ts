/**
 * Google, as far as it has nothing to do with mail: where the Gmail and Calendar APIs live, and
 * what Google refusing looks like. The inbox builds its Gmail source on this module, as it does
 * Outlook's on `graph.ts`; this module never imports it.
 */

export const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
export const CALENDAR = "https://www.googleapis.com/calendar/v3";

/** Google refused, or answered with something that is not an answer. */
export class GoogleError extends Error {
  override name = "GoogleError";
  /** the HTTP status Google answered; 0 when it did not answer */
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}
