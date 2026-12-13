import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [session, udid] = process.argv.slice(2);
assert(session && udid, "Pass the fixture's iOS agent-device session and simulator UDID");

function ad(...args) {
  return execFileSync("agent-device", ["--session", session, "--udid", udid, ...args], {
    encoding: "utf8",
    timeout: 60_000,
  });
}

const { data } = JSON.parse(ad("snapshot", "--raw", "--json"));
const rect = data.nodes.find((node) => node.identifier === "markdown-formatting-quote")?.rect;
assert(
  rect?.width > 44 && rect.height > 44,
  "Open the default formatting fixture with the quote visible",
);

// A stale successful copy must not make a missed tap pass. The quote starts at the
// wrapper's origin, so this targets the header corner independently of the button frame.
execFileSync("xcrun", ["simctl", "pbcopy", udid], { input: "before quote copy" });
ad("press", String(Math.round(rect.x + rect.width - 2)), String(Math.round(rect.y + 2)));
const pasted = execFileSync("xcrun", ["simctl", "pbpaste", udid], { encoding: "utf8" });
assert.equal(pasted, "Quote **`MMMMiiii`**\n\n取数状态：`OK`");
console.log("PASS Tapping the quote's top trailing corner copies its Markdown body");
