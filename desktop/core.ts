import { main } from "../src/cli.ts";
import { CORE_LISTENING, type CoreListening } from "./identity.ts";

process.parentPort.on("message", (): void => {
  const stopHandlerRan: boolean = process.emit("SIGTERM");
  if (!stopHandlerRan) process.exit(0);
});
let accessKey: string | null = null;
const exitCode: number = await main(process.argv.slice(2), (key: string): void => {
  accessKey = key;
});
if (exitCode !== 0) process.exit(exitCode);
const listening: CoreListening = { state: CORE_LISTENING, accessKey };
process.parentPort.postMessage(listening);
