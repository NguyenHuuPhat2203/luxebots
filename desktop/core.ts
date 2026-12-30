import { main } from "../src/cli.ts";
import { CORE_LISTENING } from "./identity.ts";

process.parentPort.on("message", (): void => {
  const stopHandlerRan: boolean = process.emit("SIGTERM");
  if (!stopHandlerRan) process.exit(0);
});
const exitCode: number = await main(process.argv.slice(2));
if (exitCode !== 0) process.exit(exitCode);
process.parentPort.postMessage(CORE_LISTENING);
