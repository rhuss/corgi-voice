//! Runs corgi-voice's `main` as a terminal start in a process of its own,
//! then writes which of corgi-voice's own files were loaded for it (this one
//! left out), relative to the repository, as a JSON list to the file
//! `CV_TEST_LOADED` names.
import { writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { main } from "../../src/main";

const root = resolve(import.meta.dir, "../.."),
  code = await main(process.argv.slice(2), { terminal: true }),
  loaded = Object.keys(require.cache).filter(f => f.startsWith(root + "/") && f !== import.meta.path);
writeFileSync(process.env.CV_TEST_LOADED!, JSON.stringify(loaded.map(f => relative(root, f)).sort()));
process.exit(code);
