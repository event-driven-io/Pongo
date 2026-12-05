---
name: docs-writer
description: Generate and maintain Pongo documentation in src/docs using package READMEs and source code. Use for requested documentation updates, audits, README sync, or VitePress build fixes.
---

# Documentation generation and maintenance

Maintain the requested documentation using the code as the source of truth. Keep the work within the requested area. Blog articles and GitHub issues can provide context when relevant to the request; verify their API claims against the current code.

## Sources

| Priority | Source                       | Location                                                    | What it provides                               |
| -------- | ---------------------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| 1        | Source code                  | `src/packages/*/src/**/*.ts`                                | Public exports, type definitions and behaviour |
| 2        | Package metadata and READMEs | `src/packages/*/package.json`, package READMEs, `README.md` | Installation, entry points and usage           |
| 3        | Blog articles                | `https://event-driven.io/en/`                               | Concepts and examples to verify against source |
| 4        | GitHub issues                | `https://github.com/event-driven-io/Pongo/issues`           | Reported problems and confirmed fixes          |
| 5        | Existing docs                | `src/docs/**/*.md`                                          | Structure, navigation and related explanations |

When source code and documentation conflict, source code wins. Read `AGENTS.md` before changing files.

## Documentation types

Read `.agents/skills/diataxis/SKILL.md` and the reference for the documentation type before writing.

| Type         | Purpose                                         | Tone                                   |
| ------------ | ----------------------------------------------- | -------------------------------------- |
| Tutorial     | Help a new user learn through a working example | Warm and guiding                       |
| How-to guide | Help a user complete a specific task            | Direct and practical                   |
| Reference    | Describe an API, its options and results        | Neutral and precise                    |
| Explanation  | Explain a concept and its tradeoffs             | Connected prose with concrete examples |

Keep the page within its type. Use the existing structure and sibling pages instead of creating empty documentation categories.

## Repository map

| Area                  | Source                                                                | Documentation to check                                                              |
| --------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Native document API   | `src/packages/pongo/src/core/`                                        | `README.md`, `src/docs/getting-started.md`                                          |
| MongoDB compatibility | `src/packages/pongo/src/mongo/`, `src/packages/pongo-shims/`          | Shim examples in `README.md` and `src/docs/getting-started.md`                      |
| Schema migrations     | `src/packages/pongo/src/core/`, `src/packages/dumbo/src/core/schema/` | `src/docs/schema-migrations.md`, migration section in `src/docs/getting-started.md` |
| Database drivers      | `src/packages/pongo/src/storage/`, `src/packages/dumbo/src/storage/`  | Driver setup in READMEs, docs and `samples/`                                        |
| Public imports        | Package `exports` in `package.json` and source entry points           | Every affected code example                                                         |

Pongo's native API and its MongoDB shim can have different result types. Verify which API a page uses. Check driver behaviour for PostgreSQL, SQLite and Cloudflare when making claims about all backends.

## Update workflow

1. Identify the requested page or area and the relevant code or README changes. Use `git diff` and `rg` to find affected exports and examples.
2. Read the implementation, public types and existing tests for each claim. Read package `exports` before choosing import paths. Use the highest public API that demonstrates the behaviour.
3. Choose the documentation type and read its Diataxis reference.
4. Update the requested pages. Keep useful existing material and add context where a README alone does not explain the task.
5. Check related pages using the repository map. Update cross-references affected by the change.
6. If adding or moving a page, update navigation in `src/docs/.vitepress/config.mts` and check its inbound links.
7. Run the relevant verification described below and report its result.

Do not invent an API, supported backend, package name, performance claim or fix version. If the source leaves a material question open, ask before writing a claim.

## Code examples

Examples must use public imports, include the required setup and show an observable result. Verify examples against real tests. Prefer existing tested examples to a second copy of the same behaviour.

For snippets embedded from source, use VitePress transclusion with a path relative to the page and an existing named region. Verify both the path and region before using them. Pongo currently has no `src/docs/snippets` test project; do not assume files added there are compiled or executed.

If a new example needs a test, place it in the appropriate existing package suite and follow `AGENTS.md` for test-first development and verification. Follow the repository rule on code comments; do not add region markers or other code comments without the user's approval.

Show the concept itself. A call to an unrelated helper does not explain the behaviour. Keep assertions and unrelated setup outside a displayed region when existing regions allow this.

## Prose and structure

Use simple, direct language. Explain what the caller gets and why it matters. Use concrete values and examples. Replace generic recommendations with the conditions that make them useful. Describe troubleshooting as the symptom, its cause and the specific fix.

Reference pages use neutral headings and tables for options and results. How-to guides use task headings and steps. Keep background explanations separate and link to them when needed.

Cut marketing claims, filler headings, slang and invented motivations. Do not copy a type implementation into a page when a short description and a link to the public source explain it better. Use British spelling, consistent with the VitePress language setting.

## README sync

When asked to sync a README change, read `.agents/skills/readme-writer/SKILL.md` if the README itself needs editing.

| README change                | Related documentation                                           |
| ---------------------------- | --------------------------------------------------------------- |
| Installation or quick start  | `src/docs/getting-started.md`                                   |
| Native API or shim behaviour | Relevant examples in `src/docs/getting-started.md`              |
| Migration options            | `src/docs/schema-migrations.md` and its getting-started summary |
| New documentation link       | Navigation in `src/docs/.vitepress/config.mts`                  |

Docs can provide more context than the README. Link related material and avoid repeating full API descriptions across several pages.

## Blog and issue research

When the request calls for blog research, read the relevant article on `https://event-driven.io/en/` and verify its examples against the current source. Use existing Pongo article links in the repository as a starting point; do not guess article URLs.

When asked to review issues, use read-only GitHub tools or `gh issue list` in this repository. Read the issue and maintainer responses before describing a workaround or fix. Link directly to the supporting issue. Include a fix version only when it is verified. Do not create a FAQ page or recurring maintenance task unless requested.

## VitePress

The current documentation contains `index.md`, `getting-started.md`, `schema-migrations.md`, `.vitepress/config.mts` and static files under `public/`. Extend this structure only when the requested content needs it.

Use the existing page format. A new page can declare its type with frontmatter:

```yaml
---
documentationType: how-to-guide
outline: deep
---
```

Internal page links can be root-relative without `.md`, such as `[Schema migrations](/schema-migrations)`. Check explicit anchors after changing headings. Every added navigation entry must point to an existing page.

## Page templates

For an API reference page:

- Define the concept and when a caller needs it.
- Describe the public options and results in tables.
- Show a tested usage example with its result.
- Describe errors and backend differences supported by source and tests.
- Link related documentation and public source where useful.

For a how-to guide:

- State the task and any prerequisites.
- Give the steps in the order the caller performs them.
- Show the result and explain how to check it.
- Describe relevant variations and errors.
- Link reference or explanation pages for details outside the task.

## Verification

Run commands from `src` and follow `AGENTS.md`.

- For documentation changes, check formatting of the changed files and run `npm run docs:build` to validate links and snippet references.
- If application code or tests changed, run `npm run build:ts`, the smallest relevant tests, `npm run test:unit` and `npm test` as required by `AGENTS.md`.
- Do not run a complete package build unless explicitly requested.

Before handing off, check that imports and claims match source, examples include their setup and result, links resolve, navigation includes new pages, and the page follows its documentation type. Report commands run, their results and any relevant checks skipped.
