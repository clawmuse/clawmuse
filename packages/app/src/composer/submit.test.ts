import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { describe, expect, it, vi } from "vitest";
import { createLocalFileAttachmentStore } from "@/attachments/local-file-attachment-store";
import {
  garbageCollectAttachments,
  persistAttachmentFromBytes,
  readAttachmentBytes,
} from "@/attachments/service";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import { createTestAttachmentFileSystem } from "@/attachments/test-attachment-file-system";
import type { UserComposerAttachment } from "@/attachments/types";
import { submitAgentInput, SubmitErrorShownByCaller } from "./submit";

function createDeferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

describe("submitAgentInput", () => {
  it("clears immediately without locking the composer and restores newly prepared files on failure", async () => {
    const send = createDeferredPromise<void>();
    const setIsProcessing = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const finished: string[] = [];
    const result = submitAgentInput({
      background: true,
      message: "with photo",
      attachments: ["existing"],
      preparedAttachments: () => finished,
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: vi.fn(),
      submitMessage: () => send.promise,
      getDraftRevision: () => 0,
      clearDraft: vi.fn(),
      setUserInput,
      setAttachments,
      setSendError: vi.fn(),
      setIsProcessing,
    });
    expect(setUserInput).toHaveBeenCalledWith("");
    expect(setAttachments).toHaveBeenCalledWith([]);
    expect(setIsProcessing).not.toHaveBeenCalled();
    finished.push("photo");
    send.reject(new Error("Failed to send"));
    expect(await result).toBe("failed");
    expect(setAttachments).toHaveBeenLastCalledWith(["existing", "photo"]);
    expect(setUserInput).toHaveBeenLastCalledWith("with photo");
    expect(setIsProcessing).not.toHaveBeenCalled();
  });

  it("explains an interrupted send and restores the draft", async () => {
    let draft = "hello";
    let sendError: string | null = null;
    const result = await submitAgentInput({
      message: draft,
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: async () => {
        throw new Error("Expected to send directly");
      },
      submitMessage: async () => {
        throw new DaemonConnectionError("Software caused connection abort");
      },
      getDraftRevision: () => 0,
      clearDraft: () => {
        draft = "";
      },
      setUserInput: (text) => {
        draft = text;
      },
      setAttachments: () => {},
      setSendError: (message) => {
        sendError = message;
      },
      setIsProcessing: () => {},
    });

    expect(result).toBe("failed");
    expect(draft).toBe("hello");
    expect(sendError).toBe(
      "Connection lost. ClawMuse could not confirm that your message was sent.",
    );
  });

  it("restores the draft without copying an error the caller already shows", async () => {
    let draft = "hello";
    let sendError: string | null = "Earlier send failure";
    const result = await submitAgentInput({
      message: draft,
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: vi.fn(),
      submitMessage: async () => {
        throw new SubmitErrorShownByCaller("Select a model");
      },
      getDraftRevision: () => 0,
      clearDraft: vi.fn(),
      setUserInput: (text) => {
        draft = text;
      },
      setAttachments: vi.fn(),
      setSendError: (message) => {
        sendError = message;
      },
      setIsProcessing: vi.fn(),
    });

    expect(result).toBe("failed");
    expect(draft).toBe("hello");
    expect(sendError).toBeNull();
  });

  it("clears the composer before an in-flight submit resolves", async () => {
    const deferred = createDeferredPromise<void>();
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      await deferred.promise;
    });
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    const submitPromise = submitAgentInput({
      message: "  hello world  ",
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage,
      submitMessage,
      getDraftRevision: () => 0,
      clearDraft,
      setUserInput,
      setAttachments,
      setSendError,
      setIsProcessing,
    });

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "hello world",
      attachments: [],
    });
    expect(setUserInput).toHaveBeenCalledWith("");
    expect(setAttachments).toHaveBeenCalledWith([]);
    expect(clearDraft).toHaveBeenCalledTimes(1);
    expect(clearDraft).toHaveBeenCalledWith("sent");
    expect(setSendError).toHaveBeenCalledWith(null);
    expect(setIsProcessing).toHaveBeenCalledWith(true);

    deferred.resolve();

    await expect(submitPromise).resolves.toBe("submitted");
    expect(clearDraft).toHaveBeenCalledTimes(1);
  });

  it("preserves attachments and text added while an earlier submit is still in flight", async () => {
    const deferred = createDeferredPromise<void>();
    let currentDraftText = "  first message  ";
    let currentDraftAttachments = [{ id: "img-1" }];
    let persistedDraft: { text: string; attachments: Array<{ id: string }>; lifecycle: string } = {
      text: currentDraftText,
      attachments: currentDraftAttachments,
      lifecycle: "active",
    };

    const submitPromise = submitAgentInput({
      message: currentDraftText,
      attachments: currentDraftAttachments,
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: vi.fn(),
      submitMessage: async () => {
        await deferred.promise;
      },
      getDraftRevision: () => 0,
      clearDraft: (lifecycle) => {
        persistedDraft = { text: "", attachments: [], lifecycle };
      },
      setUserInput: (text) => {
        currentDraftText = text;
        persistedDraft = {
          ...persistedDraft,
          text,
          lifecycle: text || persistedDraft.attachments.length > 0 ? "active" : "abandoned",
        };
      },
      setAttachments: (attachments) => {
        currentDraftAttachments = attachments;
        persistedDraft = {
          ...persistedDraft,
          attachments,
          lifecycle: persistedDraft.text || attachments.length > 0 ? "active" : "abandoned",
        };
      },
      setSendError: vi.fn(),
      setIsProcessing: vi.fn(),
    });

    // Second image finishes persisting while first image upload is still in flight
    currentDraftAttachments = [{ id: "img-2" }];
    persistedDraft = {
      text: "",
      attachments: [{ id: "img-2" }],
      lifecycle: "active",
    };

    deferred.resolve();
    await expect(submitPromise).resolves.toBe("submitted");

    expect(currentDraftAttachments).toEqual([{ id: "img-2" }]);
    expect(persistedDraft).toEqual({
      text: "",
      attachments: [{ id: "img-2" }],
      lifecycle: "active",
    });
  });

  it.each([
    { delivery: "send", outcome: "failed" },
    { delivery: "send", outcome: "submitted" },
    { delivery: "queue", outcome: "failed" },
    { delivery: "queue", outcome: "queued" },
  ] as const)(
    "preserves edits made while a $delivery is pending ($outcome)",
    async ({ delivery, outcome }) => {
      let revision = 0;
      let text = "first message";
      let attachments = ["first.txt"];
      const setUserInput = (next: string) => {
        text = next;
        revision++;
      };
      const setAttachments = (next: string[]) => {
        attachments = next;
        revision++;
      };
      const deferred = createDeferredPromise<void>();
      const result = submitAgentInput({
        message: text,
        attachments,
        isAgentRunning: delivery === "queue",
        canSubmit: true,
        queueMessage: () => deferred.promise,
        submitMessage: () => deferred.promise,
        clearDraft: () => {
          setUserInput("");
          setAttachments([]);
        },
        setUserInput,
        setAttachments,
        getDraftRevision: () => revision,
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });
      setUserInput("follow-up");
      setAttachments(["second.txt"]);
      if (outcome === "failed") deferred.reject(new Error("offline"));
      else deferred.resolve();
      expect(await result).toBe(outcome);
      expect(text).toBe("follow-up");
      expect(attachments).toEqual(["second.txt"]);
    },
  );

  it("preserves the composer before an in-flight submit resolves when requested", async () => {
    const deferred = createDeferredPromise<void>();
    const attachments = [{ id: "img-1" }];
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      await deferred.promise;
    });
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    const submitPromise = submitAgentInput({
      message: "  keep me  ",
      attachments,
      submitBehavior: "preserve-and-lock",
      isAgentRunning: false,
      canSubmit: true,
      queueMessage,
      submitMessage,
      getDraftRevision: () => 0,
      clearDraft,
      setUserInput,
      setAttachments,
      setSendError,
      setIsProcessing,
    });

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "keep me",
      attachments,
    });
    expect(setUserInput).not.toHaveBeenCalled();
    expect(setAttachments).not.toHaveBeenCalled();
    expect(setSendError).toHaveBeenCalledWith(null);
    expect(setIsProcessing).toHaveBeenCalledWith(true);
    expect(clearDraft).not.toHaveBeenCalled();

    deferred.resolve();

    await expect(submitPromise).resolves.toBe("submitted");
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  function queueingComposer(queueMessage: () => Promise<void>) {
    const composer = {
      text: "  queued message  ",
      attachments: [{ id: "img-1" }],
      error: null as string | null,
      draft: "active",
      isProcessing: false,
    };
    const sent: string[] = [];
    const submit = () =>
      submitAgentInput({
        message: composer.text,
        attachments: composer.attachments,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage,
        submitMessage: async ({ message }) => {
          sent.push(message);
        },
        getDraftRevision: () => 0,
        clearDraft: (lifecycle) => {
          composer.draft = lifecycle;
        },
        setUserInput: (text) => {
          composer.text = text;
        },
        setAttachments: (attachments) => {
          composer.attachments = attachments;
        },
        setSendError: (message) => {
          composer.error = message;
        },
        setIsProcessing: (isProcessing) => {
          composer.isProcessing = isProcessing;
        },
      });
    return { composer, sent, submit };
  }

  it("queues while the agent is running and stays busy until the host accepts", async () => {
    const accepted = createDeferredPromise<void>();
    const { composer, sent, submit } = queueingComposer(() => accepted.promise);

    const result = submit();

    expect(composer).toMatchObject({ text: "", attachments: [], isProcessing: true });
    accepted.resolve();
    await expect(result).resolves.toBe("queued");
    expect(composer).toMatchObject({ draft: "sent", isProcessing: false, error: null });
    expect(sent).toEqual([]);
  });

  it("restores the composer when the host does not accept a queued message", async () => {
    const { composer, submit } = queueingComposer(async () => {
      throw new Error("Host disconnected");
    });

    await expect(submit()).resolves.toBe("failed");

    expect(composer).toEqual({
      text: "queued message",
      attachments: [{ id: "img-1" }],
      error: "Host disconnected",
      draft: "active",
      isProcessing: false,
    });
  });

  it("restores the composer when submit fails", async () => {
    const submitError = new Error("No host selected");
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      throw submitError;
    });
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();
    const onSubmitError = vi.fn();
    const attachments = [{ id: "img-1" }];

    await expect(
      submitAgentInput({
        message: "  hello world  ",
        attachments,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage,
        submitMessage,
        getDraftRevision: () => 0,
        clearDraft,
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
        onSubmitError,
      }),
    ).resolves.toBe("failed");

    expect(onSubmitError).toHaveBeenCalledWith(submitError);
    expect(setUserInput).toHaveBeenNthCalledWith(1, "");
    expect(setUserInput).toHaveBeenNthCalledWith(2, "hello world");
    expect(setAttachments).toHaveBeenNthCalledWith(1, []);
    expect(setAttachments).toHaveBeenNthCalledWith(2, attachments);
    expect(setSendError).toHaveBeenNthCalledWith(1, null);
    expect(setSendError).toHaveBeenNthCalledWith(2, "No host selected");
    expect(setIsProcessing).toHaveBeenNthCalledWith(1, true);
    expect(setIsProcessing).toHaveBeenNthCalledWith(2, false);
    expect(clearDraft).toHaveBeenCalledTimes(1);
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  it("merges failed draft with attachments added while the submit was in flight when restoreDraftOnError is provided", async () => {
    const deferred = createDeferredPromise<void>();
    let currentText = "first";
    let currentAttachments = [{ id: "img-1" }];

    const submitPromise = submitAgentInput({
      message: currentText,
      attachments: currentAttachments,
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: vi.fn(),
      submitMessage: async () => {
        await deferred.promise;
        throw new Error("Upload rejected");
      },
      clearDraft: vi.fn(),
      setUserInput: (text) => {
        currentText = text;
      },
      setAttachments: (next) => {
        currentAttachments = next;
      },
      getDraftRevision: () => 0,
      restoreDraftOnError: (failed) => {
        currentText = currentText ? `${failed.message}\n${currentText}` : failed.message;
        currentAttachments = [...failed.attachments, ...currentAttachments];
      },
      setSendError: vi.fn(),
      setIsProcessing: vi.fn(),
    });

    currentText = "second";
    currentAttachments = [{ id: "img-2" }];

    deferred.reject(new Error("Upload rejected"));
    await expect(submitPromise).resolves.toBe("failed");

    expect(currentText).toBe("first\nsecond");
    expect(currentAttachments).toEqual([{ id: "img-1" }, { id: "img-2" }]);
  });

  it("restores a steered active-turn draft after an ambiguous immediate-send error", async () => {
    const error = new Error("connection lost after delivery");
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "  steer this turn  ",
        attachments: [{ id: "img-1" }],
        forceSend: true,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: vi.fn(),
        submitMessage: async () => {
          throw error;
        },
        getDraftRevision: () => 0,
        clearDraft: vi.fn(),
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("failed");

    expect(setUserInput).toHaveBeenNthCalledWith(1, "");
    expect(setUserInput).toHaveBeenNthCalledWith(2, "steer this turn");
    expect(setAttachments).toHaveBeenNthCalledWith(1, []);
    expect(setAttachments).toHaveBeenNthCalledWith(2, [{ id: "img-1" }]);
    expect(setSendError).toHaveBeenLastCalledWith("connection lost after delivery");
  });

  it("submits when empty submit is explicitly allowed", async () => {
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {});
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "   ",
        attachments: [],
        allowEmptySubmit: true,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage,
        submitMessage,
        getDraftRevision: () => 0,
        clearDraft,
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("submitted");

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "",
      attachments: [],
    });
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  it("keeps queued image files on disk when draft clearing schedules GC and restores them intact if queueing fails", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    const store = createLocalFileAttachmentStore({
      storageType: "native-file",
      baseDirectoryName: "attachments",
      fileSystem,
      resolvePreviewUrl: async (attachment) => attachment.storageKey,
    });
    __setAttachmentStoreForTests(store);

    try {
      const first = await persistAttachmentFromBytes({
        id: "queued-1",
        bytes: new Uint8Array([10, 20]),
        mimeType: "image/png",
      });
      const second = await persistAttachmentFromBytes({
        id: "queued-2",
        bytes: new Uint8Array([30, 40]),
        mimeType: "image/png",
      });

      let draftAttachments: UserComposerAttachment[] = [
        { kind: "image", metadata: first },
        { kind: "image", metadata: second },
      ];
      let revision = 0;
      const pendingGcs: Promise<void>[] = [];
      const runScheduledGc = async () => {
        await Promise.resolve();
        const referencedIds = new Set<string>();
        for (const entry of draftAttachments) {
          if (entry.kind === "image") {
            referencedIds.add(entry.metadata.id);
          }
        }
        await garbageCollectAttachments({ referencedIds });
      };
      const scheduleGc = () => {
        pendingGcs.push(runScheduledGc());
      };

      const result = await submitAgentInput<UserComposerAttachment>({
        message: "queued follow-up",
        attachments: draftAttachments,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: async ({ attachments }) => {
          // Yield to let the microtask GC triggered by setAttachments([]) run before reads.
          await Promise.all(pendingGcs);
          for (const attachment of attachments) {
            if (attachment.kind === "image") {
              await readAttachmentBytes(attachment.metadata);
            }
          }
          throw new Error("Host disconnected");
        },
        submitMessage: vi.fn(),
        getDraftRevision: () => revision,
        clearDraft: vi.fn(),
        setUserInput: vi.fn(),
        setAttachments: (next) => {
          draftAttachments = next;
          revision += 1;
          scheduleGc();
        },
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });

      await Promise.all(pendingGcs);

      expect(result).toBe("failed");
      expect(draftAttachments).toHaveLength(2);
      await expect(readAttachmentBytes(first)).resolves.toEqual(new Uint8Array([10, 20]));
      await expect(readAttachmentBytes(second)).resolves.toEqual(new Uint8Array([30, 40]));
    } finally {
      __setAttachmentStoreForTests(null);
    }
  });

  it("releases queued image holds after a successful queue submission so unreferenced files can be collected", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    const store = createLocalFileAttachmentStore({
      storageType: "native-file",
      baseDirectoryName: "attachments",
      fileSystem,
      resolvePreviewUrl: async (attachment) => attachment.storageKey,
    });
    __setAttachmentStoreForTests(store);

    try {
      const image = await persistAttachmentFromBytes({
        id: "queued-success",
        bytes: new Uint8Array([7, 8, 9]),
        mimeType: "image/png",
      });
      let draftAttachments: UserComposerAttachment[] = [{ kind: "image", metadata: image }];
      let revision = 0;

      const result = await submitAgentInput<UserComposerAttachment>({
        message: "queued ok",
        attachments: draftAttachments,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: async () => {
          await garbageCollectAttachments({ referencedIds: new Set() });
          await expect(readAttachmentBytes(image)).resolves.toEqual(new Uint8Array([7, 8, 9]));
        },
        submitMessage: vi.fn(),
        getDraftRevision: () => revision,
        clearDraft: vi.fn(),
        setUserInput: vi.fn(),
        setAttachments: (next) => {
          draftAttachments = next;
          revision += 1;
        },
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      });

      expect(result).toBe("queued");
      await garbageCollectAttachments({ referencedIds: new Set() });
      expect(fileSystem.files.size).toBe(0);
    } finally {
      __setAttachmentStoreForTests(null);
    }
  });
});
