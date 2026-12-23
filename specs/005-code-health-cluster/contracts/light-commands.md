# Contract: Modules of a Light Command

Light commands: `--help`, `-h`, a usage error, `--mute`, `--unmute`, `--toggle-mute`, `--status`, `--watch` (each with `--json` where allowed), `--trick`, `--install-trick`.

They may load only these files of corgi-voice:

```text
package.json
src/main.ts
src/control/client.ts
src/control/server.ts
src/control/state.ts
src/trick/install.ts
src/trick/item.ts
src/trick/trick.ts
src/util/errors.ts
src/util/lines.ts
src/util/paths.ts
src/util/text.ts
src/voice/models.ts
```

`--setup` also loads `src/voice/setup.ts` and what it imports, but not `src/window.ts` or `src/ui/ui.ts`.

Dynamic imports exist only in `src/main.ts`, before the loaded mode starts.
