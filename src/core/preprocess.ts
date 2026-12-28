import path from "node:path";
import sharp from "sharp";
import type { LayoutFamily } from "./schemas.js";

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB

export type SupportedMimeType = "image/png" | "image/jpeg";

export interface NormalizedBox {
  /** 0..1 fraction from left edge */
  left: number;
  /** 0..1 fraction from top edge */
  top: number;
  /** 0..1 fraction of total width */
  width: number;
  /** 0..1 fraction of total height */
  height: number;
}

export interface CropSpec {
  id: string;
  label: string;
  box: NormalizedBox;
}

export interface PreprocessedBillImage {
  billId: string;
  safeFilename: string;
  mimeType: SupportedMimeType;
  width: number;
  height: number;
  sizeBytes: number;
  /** Full-resolution auto-oriented image bytes (never downsampled!). */
  originalBytes: Buffer;
  /** Lazy/optional non-destructive contrast-enhanced copy for low-quality photos. */
  enhancedBytes: Buffer | null;
}

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageValidationError";
  }
}

/**
 * Validates PNG/JPEG by inspecting raw magic bytes (never trusts file extension alone).
 */
export function detectImageMimeType(bytes: Buffer): SupportedMimeType | null {
  if (bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  if (isPng) return "image/png";

  // JPEG: FF D8 FF
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (isJpeg) return "image/jpeg";

  return null;
}

/**
 * Sanitizes an uploaded filename against path traversal & control chars.
 */
export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName.replace(/\\/g, "/"));
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned || "bill.png";
}

export function deriveBillId(filename: string): string {
  const safe = sanitizeFilename(filename);
  return safe.replace(/\.(png|jpe?g)$/i, "") || "bill";
}

/**
 * Validates image safety (size, magic bytes, readable dimensions), applies EXIF
 * auto-rotation while preserving FULL resolution, and optionally creates a
 * non-destructive contrast-enhanced copy for physical photos.
 */
export async function preprocessBillImage(
  rawBytes: Buffer,
  filename: string,
  options?: { createEnhancedCopy?: boolean },
): Promise<PreprocessedBillImage> {
  if (rawBytes.length === 0) {
    throw new ImageValidationError("Uploaded image file is empty.");
  }
  if (rawBytes.length > MAX_IMAGE_BYTES) {
    throw new ImageValidationError(
      `Image exceeds maximum allowed size (${(MAX_IMAGE_BYTES / (1024 * 1024)).toFixed(0)} MB).`,
    );
  }

  const mimeType = detectImageMimeType(rawBytes);
  if (!mimeType) {
    throw new ImageValidationError(
      "Unsupported file format. Only valid PNG and JPEG bill images are accepted.",
    );
  }

  const safeFilename = sanitizeFilename(filename);
  const billId = deriveBillId(safeFilename);

  let rotatedBuffer: Buffer;
  let width: number;
  let height: number;
  try {
    const pipeline = sharp(rawBytes, { failOn: "error" }).rotate();
    const out =
      mimeType === "image/png"
        ? await pipeline.png().toBuffer({ resolveWithObject: true })
        : await pipeline.jpeg({ quality: 95 }).toBuffer({ resolveWithObject: true });
    rotatedBuffer = out.data;
    width = out.info.width;
    height = out.info.height;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "unknown decode error";
    throw new ImageValidationError(`Image could not be decoded (${msg}).`);
  }

  if (!width || !height || width < 100 || height < 100) {
    throw new ImageValidationError(
      `Image dimensions (${width}x${height}) are too small to read a bill reliably.`,
    );
  }

  const shouldEnhance = options?.createEnhancedCopy ?? (mimeType === "image/jpeg" || width < 1200);
  const enhancedBytes = shouldEnhance ? await enhanceNonDestructive(rotatedBuffer, mimeType) : null;

  return {
    billId,
    safeFilename,
    mimeType,
    width,
    height,
    sizeBytes: rawBytes.length,
    originalBytes: rotatedBuffer,
    enhancedBytes,
  };
}

/**
 * Gentle non-destructive contrast + sharpening copy (NO binary thresholding,
 * so faint digits, negative signs, and fold-crease characters are preserved!).
 */
export async function enhanceNonDestructive(
  bytes: Buffer,
  mimeType: SupportedMimeType,
): Promise<Buffer> {
  const pipe = sharp(bytes)
    .normalise()
    .sharpen({ sigma: 0.8, m1: 0.5, m2: 1.0 });

  return mimeType === "image/png"
    ? pipe.png().toBuffer()
    : pipe.jpeg({ quality: 95 }).toBuffer();
}

/**
 * Crops a normalized [0..1] bounding box from a bill image at full resolution.
 */
export async function cropNormalizedRegion(
  bytes: Buffer,
  mimeType: SupportedMimeType,
  box: NormalizedBox,
): Promise<Buffer> {
  const meta = await sharp(bytes).metadata();
  const imgW = meta.width ?? 0;
  const imgH = meta.height ?? 0;
  if (imgW <= 0 || imgH <= 0) {
    throw new ImageValidationError("Cannot crop image with unknown dimensions.");
  }

  const left = Math.max(0, Math.min(imgW - 1, Math.floor(box.left * imgW)));
  const top = Math.max(0, Math.min(imgH - 1, Math.floor(box.top * imgH)));
  const width = Math.max(1, Math.min(imgW - left, Math.ceil(box.width * imgW)));
  const height = Math.max(1, Math.min(imgH - top, Math.ceil(box.height * imgH)));

  const pipe = sharp(bytes).extract({ left, top, width, height });
  return mimeType === "image/png"
    ? pipe.png().toBuffer()
    : pipe.jpeg({ quality: 95 }).toBuffer();
}

/**
 * Layout-family focused crop regions for Pass-2 zoomed vision verification.
 */
export function getFocusCropsForLayout(layout: LayoutFamily): CropSpec[] {
  switch (layout) {
    case "KE_CARD":
      return [
        {
          id: "ke_summary_cards",
          label: "KE Header & Summary Cards",
          box: { left: 0.0, top: 0.0, width: 1.0, height: 0.30 },
        },
        {
          id: "ke_usage_and_history",
          label: "KE Meter Usage, 13-Month Chart & Payment History",
          box: { left: 0.0, top: 0.29, width: 0.50, height: 0.36 },
        },
        {
          id: "ke_bill_calculation",
          label: "KE Bill Calculation Table",
          box: { left: 0.50, top: 0.29, width: 0.50, height: 0.42 },
        },
      ];
    case "DISCO_NEW_BILINGUAL":
      return [
        {
          id: "disco_header_payable",
          label: "Header, Meter Info & Payable Box",
          box: { left: 0.0, top: 0.06, width: 1.0, height: 0.28 },
        },
        {
          id: "disco_charges_urdu",
          label: "Bill Charges Breakdown & Urdu FPA/Subsidy Notes",
          box: { left: 0.0, top: 0.32, width: 0.72, height: 0.28 },
        },
        {
          id: "disco_history",
          label: "12-Month Bill History",
          box: { left: 0.0, top: 0.58, width: 0.72, height: 0.19 },
        },
      ];
    case "DISCO_PAPER_SUMMARY":
      return [
        {
          id: "paper_header_meter",
          label: "Header, Meter Info & Payable Box",
          box: { left: 0.0, top: 0.10, width: 1.0, height: 0.42 },
        },
        {
          id: "paper_charges",
          label: "Bill Charges Breakdown",
          box: { left: 0.0, top: 0.50, width: 0.76, height: 0.22 },
        },
        {
          id: "paper_history",
          label: "12-Month Bill History",
          box: { left: 0.0, top: 0.76, width: 0.78, height: 0.24 },
        },
      ];
    case "LESCO_CLASSIC_WEB":
      return [
        {
          id: "web_header_meter",
          label: "Header, Meter Readings & FPA Line",
          box: { left: 0.0, top: 0.06, width: 1.0, height: 0.36 },
        },
        {
          id: "web_history",
          label: "12-Month Bill History",
          box: { left: 0.48, top: 0.20, width: 0.52, height: 0.24 },
        },
        {
          id: "web_three_col_charges",
          label: "3-Column Itemized LESCO/Govt/Total Charges",
          box: { left: 0.0, top: 0.42, width: 1.0, height: 0.34 },
        },
      ];
    default:
      return [
        {
          id: "full_top",
          label: "Top Half",
          box: { left: 0.0, top: 0.0, width: 1.0, height: 0.55 },
        },
        {
          id: "full_bottom",
          label: "Bottom Half",
          box: { left: 0.0, top: 0.45, width: 1.0, height: 0.55 },
        },
      ];
  }
}
