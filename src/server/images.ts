/** What a human may attach to a message: how many images and PDFs, and how large each is. */

/** Images one message carries, PDFs among them. */
export const MAX_ATTACHMENTS = 4;

/** An image larger than this (bytes) is not downloaded or sent to the model. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** A PDF larger than this (bytes) is not taken: four of them, as base64, still fit in one request to the model. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
