import type { OwnedSubscription } from "@getpaseo/client";

/** A fake subscription runs its teardown at most once. */
export function releasable(
  teardown: () => void = () => {},
): Pick<OwnedSubscription<unknown>, "release"> {
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      teardown();
    },
  };
}
