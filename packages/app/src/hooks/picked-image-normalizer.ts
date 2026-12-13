export type PickedImageSource = { kind: "file_uri"; uri: string } | { kind: "blob"; blob: Blob };

export interface PickedImageAttachmentInput {
  source: PickedImageSource;
  mimeType: string;
  fileName?: string | null;
}

export interface ExpoImagePickerAssetLike {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
  file?: File | null;
  /** Pixel size reported by the picker; 0 or missing when the system did not provide it. */
  width?: number | null;
  height?: number | null;
  /** File byte length reported by the picker, when available. */
  fileSize?: number | null;
}

/**
 * Longest edge, in pixels, matching the daemon's MAX_IMAGE_DIMENSION ceiling so
 * mobile images skip slow server-side WASM resampling and shrink relay upload traffic.
 */
export const MAX_PICKED_IMAGE_EDGE = 2000;
/**
 * Supported JPEG/PNG assets above this size are re-encoded as JPEG before upload so
 * large lossless screenshots stay fast over mobile uplinks and relays.
 */
export const MAX_PASSTHROUGH_IMAGE_BYTES = 1024 * 1024;
const JPEG_COMPRESS = 0.85;
const NORMALIZE_CONCURRENCY = 3;

export interface RenderPickedImageOptions {
  format: "jpeg" | "png";
  /** Quality for JPEG output, 0..1. */
  compress: number;
  /** Fit the longest edge to this size; null keeps the original size. */
  resize: { width: number } | { height: number } | null;
}

export type RenderPickedImage = (uri: string, options: RenderPickedImageOptions) => Promise<string>;
export type ReadPickedImageHeader = (uri: string) => Promise<Uint8Array | null>;
export type ReadPickedImageFileSize = (uri: string) => Promise<number | null>;

interface SupportedPickedImageFormat {
  mimeType: "image/jpeg" | "image/png";
  extension: "jpg" | "png";
  render: RenderPickedImageOptions["format"];
}

const JPEG_FORMAT: SupportedPickedImageFormat = {
  mimeType: "image/jpeg",
  extension: "jpg",
  render: "jpeg",
};

const PNG_FORMAT: SupportedPickedImageFormat = {
  mimeType: "image/png",
  extension: "png",
  render: "png",
};

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);

function extensionFromPath(path: string | null | undefined): string | null {
  const match = path?.match(/\.([a-z0-9]+)(?:[?#].*)?$/i);
  return match?.[1]?.toLowerCase() ?? null;
}

function supportedFormatForExtension(extension: string | null): SupportedPickedImageFormat | null {
  if (extension === "jpg" || extension === "jpeg") {
    return JPEG_FORMAT;
  }
  if (extension === "png") {
    return PNG_FORMAT;
  }
  return null;
}

function supportedFormatForMimeType(
  mimeType: string | null | undefined,
): SupportedPickedImageFormat | null {
  const normalizedMimeType = mimeType?.split(";")[0]?.trim().toLowerCase();
  if (normalizedMimeType === "image/jpeg" || normalizedMimeType === "image/jpg") {
    return JPEG_FORMAT;
  }
  if (normalizedMimeType === "image/png") {
    return PNG_FORMAT;
  }
  return null;
}

function detectHeaderFormat(header: Uint8Array): SupportedPickedImageFormat | null {
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return PNG_FORMAT;
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return JPEG_FORMAT;
  }
  return null;
}

function isHeifHeader(header: Uint8Array | null): boolean {
  if (!header || header.length < 12) {
    return false;
  }
  if (
    header[4] !== 0x66 || // f
    header[5] !== 0x74 || // t
    header[6] !== 0x79 || // y
    header[7] !== 0x70 // p
  ) {
    return false;
  }
  const brand = String.fromCharCode(header[8]!, header[9]!, header[10]!, header[11]!).toLowerCase();
  return HEIF_BRANDS.has(brand);
}

function pickedAssetSupportedFormat(
  asset: ExpoImagePickerAssetLike,
  header: Uint8Array | null,
): SupportedPickedImageFormat | null {
  // Trust the container signature over picker metadata when readable (Android
  // RawImageExporter and iOS slow-path fallback can write raw HEIC/AVIF bytes to .jpeg/.jpg).
  if (header && header.length >= 4) {
    return detectHeaderFormat(header);
  }

  const uriExtension = extensionFromPath(asset.uri);
  const uriFormat = supportedFormatForExtension(uriExtension);
  if (uriExtension && !uriFormat) {
    return null;
  }

  const explicitMime = asset.mimeType?.trim();
  if (explicitMime) {
    return supportedFormatForMimeType(explicitMime);
  }

  const fileNameExtension = extensionFromPath(asset.fileName);
  if (fileNameExtension) {
    return supportedFormatForExtension(fileNameExtension);
  }

  return uriFormat;
}

function isHeifAsset(asset: ExpoImagePickerAssetLike, header: Uint8Array | null): boolean {
  if (isHeifHeader(header)) {
    return true;
  }
  const mimeType = asset.mimeType?.split(";")[0]?.trim().toLowerCase();
  if (mimeType === "image/heic" || mimeType === "image/heif") {
    return true;
  }
  return [asset.uri, asset.fileName].some((path) => {
    const extension = extensionFromPath(path);
    return extension === "heic" || extension === "heif";
  });
}

/**
 * Camera photos (HEIC on iPhone) have no transparency, so JPEG keeps them small.
 * Other unsupported formats may carry alpha and become lossless PNG.
 */
function convertedFormat(
  asset: ExpoImagePickerAssetLike,
  header: Uint8Array | null,
): SupportedPickedImageFormat {
  return isHeifAsset(asset, header) ? JPEG_FORMAT : PNG_FORMAT;
}

interface ImageDimensions {
  width: number;
  height: number;
}

function readPngHeaderDimensions(header: Uint8Array | null): ImageDimensions | null {
  if (
    !header ||
    header.length < 24 ||
    detectHeaderFormat(header) !== PNG_FORMAT ||
    header[12] !== 0x49 || // I
    header[13] !== 0x48 || // H
    header[14] !== 0x44 || // D
    header[15] !== 0x52 // R
  ) {
    return null;
  }
  const width =
    ((header[16]! << 24) | (header[17]! << 16) | (header[18]! << 8) | header[19]!) >>> 0;
  const height =
    ((header[20]! << 24) | (header[21]! << 16) | (header[22]! << 8) | header[23]!) >>> 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

function resolveAssetDimensions(
  asset: ExpoImagePickerAssetLike,
  header: Uint8Array | null,
): ImageDimensions | null {
  const width = asset.width ?? 0;
  const height = asset.height ?? 0;
  if (width > 0 && height > 0) {
    return { width, height };
  }
  return readPngHeaderDimensions(header);
}

function resizeToFit(dimensions: ImageDimensions | null): RenderPickedImageOptions["resize"] {
  if (!dimensions || Math.max(dimensions.width, dimensions.height) <= MAX_PICKED_IMAGE_EDGE) {
    return null;
  }
  return dimensions.width >= dimensions.height
    ? { width: MAX_PICKED_IMAGE_EDGE }
    : { height: MAX_PICKED_IMAGE_EDGE };
}

function replaceFileExtension(
  fileName: string | null | undefined,
  extension: SupportedPickedImageFormat["extension"],
): string | null {
  if (!fileName) {
    return null;
  }

  return fileName.replace(/\.[^./\\]+$/, "") + `.${extension}`;
}

async function resolveAssetFileSize(
  asset: ExpoImagePickerAssetLike,
  readFileSize?: ReadPickedImageFileSize,
): Promise<number | null> {
  if (typeof asset.fileSize === "number" && Number.isFinite(asset.fileSize) && asset.fileSize > 0) {
    return asset.fileSize;
  }
  if (!readFileSize) {
    return null;
  }
  const size = await readFileSize(asset.uri);
  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : null;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = Array.from<R>({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const current = nextIndex;
        nextIndex += 1;
        results[current] = await worker(items[current]!);
      }
    }),
  );

  return results;
}

export async function normalizePickedImageAssetsWith(
  assets: readonly ExpoImagePickerAssetLike[],
  render: RenderPickedImage,
  readHeader?: ReadPickedImageHeader,
  readFileSize?: ReadPickedImageFileSize,
): Promise<PickedImageAttachmentInput[]> {
  return await mapWithConcurrency(assets, NORMALIZE_CONCURRENCY, async (asset) => {
    const header = readHeader ? await readHeader(asset.uri) : null;
    const supportedFormat = pickedAssetSupportedFormat(asset, header);
    const resize = resizeToFit(resolveAssetDimensions(asset, header));

    if (supportedFormat) {
      const fileSize = resize ? null : await resolveAssetFileSize(asset, readFileSize);
      const isOverByteBudget = fileSize !== null && fileSize > MAX_PASSTHROUGH_IMAGE_BYTES;
      if (!resize && !isOverByteBudget) {
        return {
          source: { kind: "file_uri", uri: asset.uri },
          mimeType: supportedFormat.mimeType,
          fileName: replaceFileExtension(asset.fileName, supportedFormat.extension),
        };
      }

      const renderedUri = await render(asset.uri, {
        format: JPEG_FORMAT.render,
        compress: JPEG_COMPRESS,
        resize,
      });

      return {
        source: { kind: "file_uri", uri: renderedUri },
        mimeType: JPEG_FORMAT.mimeType,
        fileName: replaceFileExtension(asset.fileName, JPEG_FORMAT.extension),
      };
    }

    const outputFormat = convertedFormat(asset, header);
    const renderedUri = await render(asset.uri, {
      format: outputFormat.render,
      compress: JPEG_COMPRESS,
      resize,
    });

    return {
      source: { kind: "file_uri", uri: renderedUri },
      mimeType: outputFormat.mimeType,
      fileName: replaceFileExtension(asset.fileName, outputFormat.extension),
    };
  });
}
