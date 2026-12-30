import { type Attachment, asImageType } from "../../core/domain.ts";
import { OperatingSystemError } from "../../std/compat.ts";
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "../images.ts";

const BYTES_PER_MEGABYTE = 1024 * 1024;

export interface AttachedFile {
  readonly mediaType: string | undefined;
  readonly url: string | undefined;
  readonly sizeBytes: number | undefined;
}

export interface ImageDownloadOptions {
  readonly guest: boolean;
  readonly oversize: "skip" | "refuse";
  readonly download: (url: string) => Promise<Uint8Array>;
}

function oversizeError(): OperatingSystemError {
  return new OperatingSystemError(
    `an image of ${MAX_IMAGE_BYTES / BYTES_PER_MEGABYTE} MB at most, please`,
  );
}

async function downloadImage(
  file: AttachedFile,
  options: ImageDownloadOptions,
): Promise<Attachment | null> {
  const mediaType: Attachment["mediaType"] | null = asImageType(file.mediaType);
  if (mediaType === null || !file.url) return null;
  if ((file.sizeBytes ?? 0) > MAX_IMAGE_BYTES) {
    if (options.oversize === "skip") return null;
    throw oversizeError();
  }
  const bytes: Uint8Array = await options.download(file.url);
  if (options.oversize === "refuse" && bytes.byteLength > MAX_IMAGE_BYTES) throw oversizeError();
  return { mediaType, data: Buffer.from(bytes).toString("base64") };
}

export async function downloadImages(
  files: readonly AttachedFile[],
  options: ImageDownloadOptions,
): Promise<Attachment[]> {
  const images: Attachment[] = [];
  const maxImages: number = options.guest ? MAX_ATTACHMENTS : Number.POSITIVE_INFINITY;
  for (const file of files) {
    if (images.length >= maxImages) break;
    const image: Attachment | null = await downloadImage(file, options);
    if (image !== null) images.push(image);
  }
  return images;
}
