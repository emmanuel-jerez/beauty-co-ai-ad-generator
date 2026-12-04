import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  handleStop,
  needsAgentValidation,
  parseChangedPaths,
  REMEDIATION,
} from "../../scripts/agent-guidance/stop-validation.mjs";

export { handleStop, needsAgentValidation, parseChangedPaths };

function main() {
  let result;
  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    result = handleStop(input);
  } catch {
    result = { continue: false, reason: REMEDIATION };
  }
  if (!result.continue) {
    process.stdout.write(
      `${JSON.stringify({ decision: "block", reason: result.reason })}\n`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
