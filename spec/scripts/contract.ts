// Writes spec/vectors/contract.json: what the current gateway contract (GATEWAY_CONTRACT) covers.
// Run it after bumping GATEWAY_CONTRACT; spec/test/contract.test.ts fails until the two agree.
//   pnpm --filter @cloudmail/spec run contract
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { contractSurface, GATEWAY_CONTRACT } from "../src/front.ts";

const out = fileURLToPath(new URL("../vectors/contract.json", import.meta.url));
writeFileSync(out, `${JSON.stringify({ contract: GATEWAY_CONTRACT, ...contractSurface() }, null, 2)}\n`);
console.log(`wrote ${out} for contract ${GATEWAY_CONTRACT}`);
