/** The core inside the desktop app: `luxebots` itself, told to stop by a message, as Windows has no signal for it. */
import { main } from "../src/cli.ts";

process.parentPort.on("message", () => {
  if (!process.emit("SIGTERM")) process.exit(0); // nothing started yet: nothing to stop
});
const code = await main(process.argv.slice(2));
if (code !== 0) process.exit(code);
process.parentPort.postMessage("listening");
