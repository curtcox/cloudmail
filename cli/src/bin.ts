#!/usr/bin/env -S node --experimental-strip-types --no-warnings
import { main } from "./cli.ts";

process.exitCode = await main(process.argv.slice(2), { env: process.env, stdout: (s) => process.stdout.write(s), stderr: (s) => process.stderr.write(s), stdin: process.stdin });
