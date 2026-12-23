# Quickstart Validation: Code-Health Cluster

1. `bun install --frozen-lockfile` once in a fresh worktree, then `bun run check` and `bun test`: all pass.
2. Light commands: `bun test tests/main.test.ts -t "loads only"` lists the modules of each ([contracts/light-commands.md](contracts/light-commands.md)).
3. Deliveries: `bun test tests/corgi/link.test.ts` covers the outcomes in [contracts/delivery.md](contracts/delivery.md).
4. Line splitter: `bun test tests/util/lines.test.ts`.
5. `bun run bench:toggle`: p95 under 200 ms, p50 not above the one before.
6. By hand, after a merge and a restart of the window: dictate into a pane, press `m`, run `corgi-voice --status`. Run `corgi tricks reload` and click the sidebar icon.

## Results

`bun run bench:toggle` (T019), 2026-12-22, Apple M5, Bun 1.4.5, load average about 19 from other work, three runs of 20 each, alternating. "Before" is the main checkout at `c83b0bf`, "after" this branch with all four changes:

| Run | Before p50 | Before p95 | After p50 | After p95 |
|-----|------------|------------|-----------|-----------|
| 1 | 37 ms | 49 ms | 25 ms | 32 ms |
| 2 | 43 ms | 53 ms | 32 ms | 50 ms |
| 3 | 47 ms | 79 ms | 35 ms | 46 ms |

Best of three: p50 37 ms before, 25 ms after; p95 49 ms before, 32 ms after. SC-003 holds: p95 is under 200 ms and p50 not higher than before. The load makes both slower than the 21 to 22 ms the spec names from a quieter machine.

After the fixes from the code review, same day, final code, three alternating pairs while other work kept the machine at a load average of about 130:

| Pair | Before p50 | After p50 | Before p95 | After p95 |
|------|-----------|-----------|-----------|-----------|
| 1 | 207 ms | 152 ms | 603 ms | 538 ms |
| 2 | 214 ms | 107 ms | 604 ms | 610 ms |
| 3 | 123 ms | 54 ms | 482 ms | 213 ms |

These only compare old and new under the same load. They say nothing about the 200 ms budget, which both versions miss at that load.

On a quiet machine (load average 5), 2026-12-23, final code, three alternating pairs:

| Pair | Before p50 | After p50 | Before p95 | After p95 |
|------|-----------|-----------|-----------|-----------|
| 1 | 20 ms | 16 ms | 25 ms | 17 ms |
| 2 | 21 ms | 14 ms | 27 ms | 16 ms |
| 3 | 24 ms | 16 ms | 39 ms | 23 ms |

Best p50: 20 ms before, 14 ms after. SC-003 holds.
