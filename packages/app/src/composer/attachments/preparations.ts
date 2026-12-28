import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import type { UserComposerAttachment } from "@/attachments/types";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";

type Result = { attachments: UserComposerAttachment[] } | { error: unknown };
interface Batch {
  target: string;
  previews: UploadedFileAttachment[];
  result: Promise<Result>;
  claimed: boolean;
  releases: (() => void)[];
}

/** The draft owns a selection until Send takes it. Only the resolved files go on the wire. */
export interface PendingAttachments {
  previews: UploadedFileAttachment[];
  resolve(): Promise<UserComposerAttachment[]>;
  completed: UserComposerAttachment[];
  release(): void;
}

export class AttachmentPreparations {
  private batches: Batch[] = [];
  private listeners = new Set<() => void>();
  private nextId = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.batches;

  private publish(batches: Batch[]) {
    this.batches = batches;
    for (const listener of this.listeners) listener();
  }

  begin(target: string, files: { fileName: string; mimeType: string }[]) {
    let finish!: (result: Result) => void;
    const batch: Batch = {
      target,
      previews: files.map(({ fileName, mimeType }) => ({
        type: "uploaded_file",
        fileName,
        mimeType,
        id: String(++this.nextId),
        size: 0,
        path: "",
      })),
      claimed: false,
      releases: [],
      result: new Promise<Result>((resolve) => {
        finish = resolve;
      }),
    };
    this.publish([...this.batches, batch]);
    return (result: Result) => {
      if (batch.claimed && "attachments" in result) {
        for (const file of result.attachments) {
          if (file.kind === "image") {
            batch.releases.push(retainAttachmentForGarbageCollection(file.metadata.id));
          }
        }
      }
      finish(result);
      if (!batch.claimed) this.publish(this.batches.filter((item) => item !== batch));
      return batch.claimed;
    };
  }

  take(target: string): PendingAttachments | undefined {
    const selected = this.batches.filter((batch) => batch.target === target);
    if (!selected.length) return;
    for (const batch of selected) batch.claimed = true;
    this.publish(this.batches.filter((batch) => batch.target !== target));
    const completed: UserComposerAttachment[] = [];
    const results = Promise.all(selected.map((batch) => batch.result)).then((items) => {
      for (const item of items) {
        if ("attachments" in item) completed.push(...item.attachments);
      }
      return items;
    });
    return {
      previews: selected.flatMap((batch) => batch.previews),
      completed,
      async resolve() {
        for (const item of await results) {
          if ("error" in item) throw item.error;
        }
        return completed;
      },
      release() {
        void results.then(() =>
          selected.forEach((batch) => {
            for (const release of batch.releases.splice(0)) release();
          }),
        );
      },
    };
  }
}
