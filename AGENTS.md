# Pongo

Pongo - Mongo but on Postgres or SQLite, with strong consistency benefits

## Repository structure

Repository is using npm workspaces and has four packages;

- `src/packages/dumbo`: relational database foundations (connection pooling, management, SQL querying, etc.).
- `src/packages/pongo`: MongoDB-compatible document database API.
- `src/packages/pongo-shims`: bundled third-party type declarations used by Pongo's compatibility shims.
- `src/packages/testing`: private helpers sharing one database container per test run. Prepared to move to its own repository.

Besides that:

- `src/docs`: documentation.
- `src/e2e`: end-to-end and bundle tests.
- `samples`: usage examples.

## Agent skills

Shared skills live in `.agents/skills/<name>/SKILL.md`. That file is the canonical body, so edit the skill there.

Codex and OpenCode read `.agents/skills/` directly. Claude Code does not, so `.claude/commands/<name>.md` holds a thin pointer that reads the skill file. OpenCode also gets a pointer in `.opencode/commands/<name>.md`, which exposes the skill as a `/name` slash command.

When adding a skill, write the body in `.agents/skills/` with `name` and `description` in the front matter, then add both pointer files.

See `.agents/README.md` for how skills and the change-check hooks work.

## Development

Run development commands from `src`.

- Use `npm run build:ts` for routine TypeScript validation.
- Do not run `npm run build` unless the user explicitly requests a complete package build.
- Use `npm run agent:check` to apply formatting and lint fixes, then type-check.
- Use `npm run docs:build` to build the documentation.
- Use `npm run version:set -- --pongo <version> --dumbo <version>` to bump versions, for example `--pongo 0.17.0-rc.4 --dumbo 0.13.0-rc.4`. Pass only the versions that change. It sets the package versions, the pins between packages and the Pongo shell version, then refreshes the lockfile. Do not edit versions by hand. If a new file has to carry a version, add it to `scripts/version/setVersion.ts`.

### Testing

Tests are implemented using Vitest. Run a specific test file with, for example:

```shell
npx vitest run packages/dumbo/src/core/taskProcessing/clock.unit.spec.ts
```

Use `-t` to run a specific test case:

```shell
npx vitest run packages/dumbo/src/core/taskProcessing/clock.unit.spec.ts -t "test name"
```

Available test suites:

- `npm run test:unit`: run the unit tests. These are fast and avoid external I/O.
- `npm run test:int`: run the integration tests. These use external I/O and may start Docker containers through Testcontainers.
- `npm run test:e2e`: run the end-to-end usage scenarios.
- `npm test`: run the unit, integration, and end-to-end test suites.

To find out why a test fails, hangs or runs slowly, look at its traces before guessing. Start the collector with `docker compose -f docker-compose.observability.yml up -d` from `src`, run the test with `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`, and query Tempo through Grafana at <http://localhost:3000> for the service `pongo-tests`. Each test has a `vitest.test.runner.run.test` span with its name in `vitest.test.name`. A step that hangs has no span, because spans are exported when they end.

## Verification

The completion hook runs `npm run agent:check` automatically.

For documentation or agent-configuration changes, validate only the changed files and configuration. Application test suites are not required.

While changing application code, identify and run the smallest relevant set of tests covering the affected behavior and applicable backends or variants. Before reporting a development phase as complete, also run `npm run test:unit`.

Before the final handoff of completed application-code work, run `npm test`. If a test run is interrupted, ask before running it again.

Report which verification commands were run, whether they passed, and why any relevant checks were skipped.

## Coding guide

- Use the module pattern with functions, closures, and object literals instead of classes.

## Working rules

- Use simple, direct, straightforward language (STE English). Keep explanations concise, example-based, and focused on the problem. Simplify without oversimplifying.
- If a requirement or intended behavior is unclear, ask instead of assuming.
- Do not monkey-patch globals, prototypes, or third-party modules. If a change appears to require monkey-patching, stop and ask first.
- Prefer simple, easily removable code over premature abstractions. Do not introduce a new abstraction unless explicitly requested.
- Do not use comments inside the code unless asked. Make the code self-explanatory instead.
- Use a test-first approach for behavior changes. Name tests after observable behavior from the usage perspective, not implementation details.
- Treat questions, design discussions, and requests for opinions as read-only. Wait for explicit approval before editing files or running mutating commands.
- Never reverse a decision already agreed to (a requirement, a behaviour, a test that guards it) unless that specific reversal is explicitly approved. Ask the user and explain the tradeoffs.
- Plan to use subagents, when available, for independent, non-sequential work that can usefully run in parallel, such as research, repository exploration, focused implementation, verification, and review. Keep user interaction, cross-cutting decisions, and final synthesis in the main context. Ask for that usage before sending them. Don't start subagents with inherit context. Give subagents sufficient context and require concrete, evidence-backed findings so important details are not lost.
- Do not commit, push, open or edit pull requests, create branches or tags, rebase, reset, or otherwise modify Git history unless the user explicitly asks or a skill being run says so.
- Never add co-author lines (such as `Co-Authored-By`) or "Generated with" footers to commits and pull requests.
- Write commit messages and pull request descriptions for the reader: why the change was made and what they get from it, in plain words. Add details only when the reader needs them. Leave out process notes, such as what was verified or which tests ran. Each sentence must make sense to a reader who did not see the work: say what a tool, name or term is before relying on it, and leave out detached remarks that do not connect to the rest. No overhype, filler or strawman. Title them in the past tense.
- Do not add manual line breaks inside Markdown paragraphs. Keep each paragraph on a single line and let the renderer or editor wrap it.
