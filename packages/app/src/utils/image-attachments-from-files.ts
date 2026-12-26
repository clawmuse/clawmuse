import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import type { AttachmentMetadata } from "@/attachments/types";
import { deleteAttachments, persistAttachmentFromBlob } from "@/attachments/service";
import { resolveRasterImageMimeType } from "@/attachments/file-types";

export type ImageAttachmentFromFile = AttachmentMetadata;

export interface ClipboardImageFile {
  file: File;
  mimeType: string;
}

/**
 * The raster images among pasted files, with the MIME type each is attached as. A file with no
 * MIME type is judged by its name, the same rule `isRasterImageFile` applies to the rest.
 */
export function collectImageFiles(files: readonly File[]): ClipboardImageFile[] {
  return files.flatMap((file) => {
    const mimeType = resolveRasterImageMimeType({ mimeType: file.type, path: file.name });
    return mimeType ? [{ file, mimeType }] : [];
  });
}

export async function filesToImageAttachments(
  files: readonly ClipboardImageFile[],
): Promise<ImageAttachmentFromFile[]> {
  const saved: ImageAttachmentFromFile[] = [];
  const releases: Array<() => void> = [];
  try {
    return await Promise.all(
      files.map(async ({ file, mimeType }) => {
        const attachment = await persistAttachmentFromBlob({
          blob: file,
          mimeType,
          fileName: file.name,
        });
        releases.push(retainAttachmentForGarbageCollection(attachment.id));
        saved.push(attachment);
        return attachment;
      }),
    );
  } catch (error) {
    for (const release of releases) release();
    releases.length = 0;
    await deleteAttachments(saved);
    throw error;
  } finally {
    for (const release of releases) release();
  }
}
