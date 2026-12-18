// Write the published JSON Schemas (spec/instance.schema.json). A test fails when they drift.
import { writeFileSync } from "node:fs";
import { instanceJsonSchema } from "../src/instance.ts";

writeFileSync(new URL("../instance.schema.json", import.meta.url), `${JSON.stringify(instanceJsonSchema(), null, 2)}\n`);
