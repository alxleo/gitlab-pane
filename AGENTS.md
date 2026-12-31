# Working on gitlab-pane

A Claude Code mod in TypeScript: a GitLab pane beside the session. It is there to reduce the attention needed to keep work moving across 8–10 MRs and several Claude sessions, so good work on it lets a developer stop attending to more while their work progresses ([purpose](PRODUCT_BRIEF.md#purpose)).

[README.md](README.md) says what it does, [DESIGN.md](DESIGN.md) what each colour means, [CONTRIBUTING.md](CONTRIBUTING.md) how to set up, which script checks what, and how releases work. The `claude-code` module the mod imports comes from the engine at runtime, not npm; npm only brings the pinned Claude Code the checks run (below).

Before proposing or changing UX, visuals, workflows, notifications or Claude delegation, or what the pane shows, how it behaves or what Claude is handed, read [PRODUCT_BRIEF.md](PRODUCT_BRIEF.md). It is the authoritative product intent and redesign handoff: the brief, not the current code, says what the pane is meant to become. Do not infer the desired experience from the current implementation or old Penpot explorations.

[DESIGN.md](DESIGN.md) describes the existing implementation, not the target redesign. When it conflicts with the product brief, the brief governs design direction.

Before showing any screen, check it against the brief's [acceptance gate](PRODUCT_BRIEF.md#acceptance-gate-before-presenting-a-screen). What to bring with it, when to research and how to take a correction are in its [current handoff](PRODUCT_BRIEF.md#current-handoff-and-next-authorised-step). The screen to continue from, and the directions not to resume, are under its [failed directions](PRODUCT_BRIEF.md#failed-directions--do-not-resume-them).

The redesign is currently paused at the brief. Do not resume Penpot edits or implement the redesign merely because this file exists. Follow the user's current task; how design work goes on once authorised is in the brief's [current handoff](PRODUCT_BRIEF.md#current-handoff-and-next-authorised-step).

## No debt

- Dead code is an error (`npm run knip`): delete it. A path knip cannot see goes in `knip.jsonc` with its reason, never ignored per export.
- Whoever adds a rule fixes every violation in the same change. No allowlists, ratchets or "to be split" lists. No disable comments: `oxlint-disable`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error` and `@ts-nocheck` are errors. A wrong rule changes in `oxlint.config.ts`, with its reason beside it.
- Do not hide a violation in another form (a cast in a helper, state in a const object). If the rule is in the way, the code is.
- Change an existing test before adding one: a changed behaviour edits the test that names it. A bug fix starts with a test that fails for it. Fix the code, not the test; never weaken an assertion to go green.

## Layers

| Rule | Detail |
| --- | --- |
| The core is pure code on plain data | The files in `include` of `tsconfig.core.json`: the one list (`tools/core.ts` reads it for the linter and `tools/check_core.ts`). `claude-code` is not importable there. A new file joins by being listed, and a `.ts` file in `hooks/` that imports nothing of the engine, no package and no module that does must be (`local/core-imports`). |
| Imports | `claude plugin validate` type-checks `hooks/`, `types/` and `tests/` with the engine's own compiler options, which refuse a `.ts` import path. So files there, and `specs/`, import without extensions; a core file imports core files and `../types`. `tools/` and `chatgpt/` import by `.ts` path, and Node runs them with `--import ./tools/resolve_ts.ts`, which finds the core's extensionless imports. `hooks/` and `types/` import nothing from the `tools/`, `chatgpt/`, `tests/` or `specs/` folders. |
| New logic | On plain data goes in the core, with a test on plain data. Engine-facing files stay thin: `pane.tsx`, `card.tsx`, `poll.ts`, `choices.ts`, `data.ts`, `inbox.ts`, `replies.ts`, `register.tsx`. |
| `chatgpt/` | The ChatGPT plugin ([chatgpt/README.md](chatgpt/README.md)): a stdio MCP server and an MCP App panel on the core's rows and moves. It imports core files by `.ts` path and nothing of the engine; logic it needs on plain data goes in the core. Its made-up GitLab answers through `tests/gitlab_fake.ts`. |
| `fromGitLab` (`markdown.ts`) | Turns text into GitLab's Markdown to draw; only `mr-card.ts` imports it (`local/only-importers`). Anything else gets such text from `cleanBody`. |
| GitLab requests and tokens | In `hooks/`, only `graphql.ts` calls `$.http` or `tokenFor`: it sends a write once and takes the token out of an error's words. Other requests do not go through it: avatars are fetched with `curl` (`side-reads.ts`, no token), and Jira goes through `acli`. |
| Module state | None: no module `let` or mutated `const` (a reload starts it over, a second session shares it, a test cannot reset it). State lives in atoms. `in-flight.ts` alone holds promises and callbacks; it needs nothing of the engine, so it is in the core and its spec runs on plain Node. Core logic stays off it: what it serialises is engine work. |
| Size | No file in `hooks/` over 400 lines. |
| Conditions | No `if (text)` or `if (count)` anywhere: say `!== ''`, `> 0`, `!== null` (`''` and `0` are values). |

## Types

- No `x as T` (`as const` is fine). The only assertions: `decodeGraphql` in `decode.ts` (GitLab checked the answer against the schema the types came from), and the private `brand` in `markdown.ts`, `model-text.ts` and `svg.ts`.
- Narrow with a type guard. An annotated `x is T` must test `x` in its body (`typeof`, `in`, `instanceof`, `Array.isArray`, or a call of another guard); a null check is left unannotated for the compiler to infer. An overload implementation returns no more than its signatures.
- No `any`, no `!`. No `JSON.parse`: use `parseJson` (`JSON.parse` answers `any`, a cast in disguise).
- Each question to GitLab is one `ask-*.ts` module: its documents (static strings), request, cost (`COMPLEXITY`) and the reading of its answer. Shared fragments live in `mr-fragments.ts` and `inbox-fragments.ts`; `documentOf` appends the ones a document spreads. `gitlab-operations.ts` adds the modules up; `gitlab-features.ts` learns what an old host lacks. `hooks/gitlab.generated.ts` is made from the documents and `tools/gitlab_schema.snapshot.json` by `npm run schema -- types`. Never edit it; a stale one fails `npm run check`. `schema -- snapshot` refreshes the snapshot from gitlab.com.
- `types/index.d.ts` stays one self-contained file (`claude plugin validate --strict`): domain types cannot move out, and every atom key is declared there.
- The engine's declarations are not committed: `npm run setup` unpacks them into git-ignored `.claude-plugin/types/`. `tsconfig.core.json` has none, which keeps the core off the engine.
- The Claude Code the checks run is pinned once, as a devDependency in `package.json`; `npm ci` installs it and every script, git hook and tool runs that one (`tools/pins.ts`), never the `claude` on PATH. `CLAUDE_CODE_STABLE` in `check.yml` is apart: the stable channel's version, which follows npm's `stable` tag.

## What the engine enforces

| Constraint | Consequence |
| --- | --- |
| A hook's matcher is read from literals and consts in `register.tsx` only | `PANE` lives there, beside `PANE_ID` in `panes.ts`; `tests/register.test.ts` keeps them equal. |
| An atom is read and written only in the file that declares it (`claude plugin validate` fails otherwise) | Go through that file's functions: `data.ts`, `choices.ts`, `panes.ts`, `failures.ts`, `inbox.ts`, `job-failures.ts`, `replies.ts`, `jira-mover.ts`, `writes.ts` (every write to GitLab: what was confirmed, sent, and how it ended). |
| `$` goes in no object, and is passed on only into function declarations (`function quietly($, …)`), not arrow consts | The draw kit (`kit.tsx`) holds no `$`; `buildCard($, kit, …)` takes both. |
| A render hook may not write an atom | What it records (`health` in `register.tsx`, `drawn` in `in-flight.ts`) cannot be one. |
| The desktop draws nothing for a tree past 100,000 characters | `DRAWING_BUDGET` in `drawing.ts` is 85,000. Measure with `measure`; drop rows rather than overshoot. |
| The engine draws nothing when any text or label holds a control character other than a tab or a line end | `cleanDrawing` (`controls.ts`) makes each a space in the finished drawing, in the pane's render hook, so nothing that draws a part of it has to. |
| Atoms and settings are keyed by plugin id | The id is `gitlab-pane`; renaming it loses installs' settings and store. |
| The desktop draws a Button's `label`, not its children | A symbol (↻, 🔔, ☆) is a Button's `label`, alone. The pictures draw the children, so only `npm run shot` sees this. |
| Atoms outlive a reload, and other sessions may run an older version | New code meets cards old code kept or shared: a field the code dereferences is checked in `isCard` (`snapshot.ts`), which kept and shared cards pass. |

## Traps

Each of these was a bug here.

| Trap | Instead |
| --- | --- |
| A regex that searches from each opener for its closer reads to the end of the text for every opener that has none, so a description written to be slow could freeze polling for minutes. | Read paired markers in GitLab's text with `closers.ts`, or with a scan that reads the text once. |
| `slice` on text the pane shows or the model reads can leave half a flag or an emoji, and a count of characters does not bound the length, as one character can carry any number of marks. | Cut such text to fit with `cut` or `shorten` (`graphemes.ts`). `foreign` already shortens what it hands the model. |
| The engine cuts an answer past 4 MiB. `ask` says so when what is left does not parse; `askRest` hands back what it got. | An `askRest` read of plain text, such as a job's log, checks `mayBeCut` (`graphql.ts`). |
| A pass over many keys that is timed as a whole, and counts only the answered ones, asks for all of them again at every read while one never answers. | Such a pass records every key asked, answered or not, and lets `isPassDue` (`snapshot.ts`) say when the next one is. |

## Words the model reads

- Wakes and `watch_mr` answers never carry other people's words (comments, descriptions, titles): only who, what and where.
- Text from GitLab reaches the model only through `foreign` in `model-text.ts`: whoever can open an MR writes that text.

## Toolchain

- Node only: every tool, check and hook is TypeScript run by Node (`node --import ./tools/resolve_ts.ts tools/<name>.ts` or an `npm run` script). No bash, no Python. A new tool is a `tools/*.ts` file under the same lint. The only shell is a workflow's `run:` lines.
- One `package.json` and one `package-lock.json`; the published tree leaves both out. Git hooks are written by `simple-git-hooks` from `package.json`; no script lives in the repository.
- gitleaks, actionlint and zizmor are not Node tools: CI runs them; `npm run scan` runs those installed.
- Formatting is Biome's (`biome.jsonc`, formatter only): never hand-format, run `npm run format`. oxlint sets no formatting rule; keep it that way, so the two cannot disagree. A tool that generates a file formats its output through `tools/format.ts`.
- On editing a core file in Claude Code, `.claude/settings.json` runs the core's `tsc`, `oxlint` and `biome format`: read what it says.
- `npm run rig` runs the mod itself against the real GitLab: whatever a press, or the mod by itself, would do in a session, it does there. `npm test` runs on fakes.

## Before you commit

- Run `npm run check` and `npm test`; CI runs both and more ([where each check runs](CONTRIBUTING.md#where-each-check-runs)), and has gone red when a branch skipped one.
- Messages are conventional (`feat:`, `fix(jira):`, `docs:` …); commitlint checks them. Do not edit `CHANGELOG.md`: it holds the history up to 0.4.4, and later notes are on GitHub Releases.
- Author and committer must be GitHub noreply addresses, so that no personal address is published (CI fails any other). Set git's `author.*` and `committer.*` apart, not `user.*`, so a rebase keeps both right. For Claude in an agent container, `author.*` is the human's noreply identity and `committer.*` is `Claude <noreply@anthropic.com>`.

## Tests

- Pure logic: `specs/<module>.spec.ts` (Vitest and fast-check, plain Node), named after the core module it tests. Not under `tests/`: validate type-checks that folder with no packages. `tests/*.test.ts` (`claude plugin test`) is only for wiring, drawing, wakes end to end, the budgets and the scenes. Shared data: `tests/fixtures.ts`. A dev tool's own tests sit beside it as `tools/<tool>.spec.ts` (Vitest, checked by `tools/tsconfig.json`); the local lint rules are tested there with oxlint's `RuleTester`.
- A test name is a sentence saying what happens: `a pipeline that failed twice shows its latest failure`.
- `specs/reconcile.spec.ts` is the model of a pure test; `tests/watch.test.ts` is the engine smoke test. Property tests use a fixed seed (`specs/setup.ts`); fast-check prints the seed and path of a counterexample.
- While working, run the smallest check that can fail. Both full checks still come [before a commit](#before-you-commit).

| You changed | Run |
| --- | --- |
| A core module | `node_modules/.bin/vitest run specs/<file>.spec.ts`, on the spec that imports it: the one with its name, where there is one. A module no spec imports is tested through the module that uses it. |
| A dev tool | `node_modules/.bin/vitest run tools/<tool>.spec.ts` where it has one; otherwise the tool's own `npm run` script, but never `rig`, `preview` or `shot`, which reach the real GitLab or the desktop app. A tool with neither has `npm run types` and the full checks. |
| Wiring, drawing or wakes | `node_modules/.bin/claude plugin test .`, then `npm run screens -- scenes`. CI also holds the pictures to the drawing ([CONTRIBUTING.md](CONTRIBUTING.md#screenshots)). |
| A GraphQL document | `npm run schema -- types`, then `npm run schema -- types --check`, `npm run types` and the spec. A field the snapshot does not hold needs `npm run schema -- snapshot` first, which reads gitlab.com. |
| A table that is held to the code (README, DESIGN, CONTRIBUTING's scripts) | `npm run docs -- write`, then `npm run docs -- check` and `node_modules/.bin/claude plugin test .` |
| A script or setting in `package.json` or the plugin's manifest | `npm run docs -- check`, then `npm run validate` |
| A new runtime file | `npm run release-tree -- check`, then `npm run lint`, which wants a core file listed in `tsconfig.core.json`. |
| A workflow | `npm run scan`, which skips a scanner that is not installed, then `node_modules/.bin/vitest run tools/markdown_ci.spec.ts tools/gitlab_schema.spec.ts`, which hold the workflows' triggers and paths. |
| The ChatGPT plugin's moves | `node --import ./tools/resolve_ts.ts chatgpt/move-check.ts` |

## Pull requests

Before one opens:
- **Shared capabilities first.** Ask what the change builds that another feature needs or already has: a write sent once and tracked, a reader with a lease, a decoder. That part becomes one module with its own tests, and each feature declares only its own part. A large diff is the warning sign; a module copied privately into a feature is the failure.
- **Every guard has a test that fails without it.** Break each new guard or rule, check a test goes red, then restore it. Reviews kept finding guards no test held.
- **An independent adversarial review** by a separate agent ([below](#review)), its findings fixed.
- **A drawing change is seen in the desktop app** (below) before the merge. The pictures cannot show what only the desktop draws differently.

A pull request's description is written for someone who has not seen the work, in the order they need it ([#89](https://github.com/alxleo/gitlab-pane/pull/89) is the model):

1. **What changes for the person**, in a sentence or two, then `Closes #N`.
2. **A `Was | Is` table**, one row per change someone using the pane would notice, in their words, not the code's. Include what the change fixes in passing and what behaves differently that someone may have relied on.
3. **The recommendation and what was rejected**, each rejection with its evidence (a picture, a measurement, a failing case), not a list of options.
4. **Pictures, when the drawing changes:** a `Before | After | Delta` table, one row per scene, from `npm run screens -- render --out <dir> --delta-against origin/main` ([CONTRIBUTING.md](CONTRIBUTING.md#screenshots)), drawn with the pinned Claude Code. The delta picture is what a reviewer reads first: the change outlined, the rest faded. When the README scenes do not show the case the issue names (eight repos, a narrow pane), add it to the scene for this comparison only, render it too, and say so under the table.
   - Put the pictures on the `pr-screens` branch in a folder named for the change, and link them by that branch's commit SHA. A link to `main` shows the new picture once this merges, and one to the pull request's branch breaks when the branch is deleted.
5. **Review:** a `Heading | The reviewer's answer | What was done` table, one row per heading of the [review](#review). The reviewer's answer is in its own words, shortened only by cutting, and with any person's name, MR title, address or token cut out. A row where it found nothing stays one line. A finding left unfixed says why, with its evidence. A change that skips the review says `Review: none, documentation only`.

No names of people, no mention of who or what wrote the change, no branch names in links. The title is the squash commit on main: conventional, at most 100 characters.

## Review

A separate agent reviews every pull request before it opens, however it opens (`gh pr create`, the GitHub connector, `gh api`). Nobody asks for it: whoever opens the pull request has it run. A description without its Review part is not ready.

Only two changes skip it: one whose every file is Markdown, and a Renovate update that `renovate.json` lets merge by itself. Changes to AGENTS.md, `.claude/CLAUDE.md`, PRODUCT_BRIEF.md and DESIGN.md never skip it, because agents act on them. Neither does README.md, whose tables `npm run docs -- check` holds to the code. A test, tool, workflow or configuration counts as code.

1. Commit the finished change, with `npm run check` and `npm test` passing, so the reviewer reads what will ship.
2. Start a separate agent for the review. Reading your own change again does not count. An implementer that may not start agents hands the branch back to whoever asked, who runs the review before the pull request opens.
3. Brief it with these, and nothing on why you think the change is safe:
   - the person's or the issue's words as written, not your summary;
   - `git diff origin/main...HEAD`, after `git fetch`. It needs three dots: with two, commits that reached main after the branch was cut show as if this change undid them;
   - the `Was | Is` table;
   - this section, [PRODUCT_BRIEF.md](PRODUCT_BRIEF.md) and [DESIGN.md](DESIGN.md).
4. It reads, and runs only `npm run check` and `npm test`, which use fakes. To see a guard's test go red, it breaks the guard in a worktree of its own, after `npm ci` and `npm run setup` there. It never runs `npm run rig`, `npm run preview` or `npm run shot`: they reach the real GitLab or the person's desktop app.
5. It answers every heading below, either with a finding (the file and line, and the input or step that goes wrong) or with "nothing" and the command it ran or the line it traced. If a heading is left out, or "nothing" has no evidence, the review is not done.
6. Fix each real finding. A finding about behaviour gets a test that fails without the fix. Reject a finding only with evidence.
7. Any fix that changes behaviour is reviewed the same way, covering the fix and the code it touches, and the Review part is updated. That holds before the pull request opens and after it, whether the fix came from CI, from a request, or from a rebase that resolved conflicts.

| Heading | What the reviewer asks |
| --- | --- |
| The person using the pane | What would they notice that the `Was \| Is` table does not say? Does the screen pass the brief's acceptance gate? Are colours and symbols used as [DESIGN.md](DESIGN.md) says, in the light and the dark theme, and does a symbol sit where convention puts it? Does it still work on a phone, which may have no text field? Does it touch something the preview cannot show ([CONTRIBUTING.md](CONTRIBUTING.md#checking-the-pane-in-the-desktop-app): a Button's children, a drawing past 100,000 characters, typing across redraws, hover)? Name the line. |
| Correctness | Which input gives a wrong answer: an older GitLab (the plain variants), a card an older version kept, a write pressed twice or never confirmed, a read that fails half way, two sessions at once, an empty list, a deleted MR? |
| Lists and limits | Which lists must change along with this, and did they? `tsconfig.core.json`'s core list, `release-tree/files`, `knip.jsonc`, the paths in `.github/workflows/canary.yml`, the Claude Code pin in `package.json` (no tool runs the `claude` on PATH), `tests/docs.generated.ts` (`npm run docs -- check`), the atom keys in `types/index.d.ts`, and `PANE` with `PANE_ID`. How often does it ask GitLab, at what cost, and on whose critical path? What do huge text, hostile text or a control character do to it? |
| Complexity | What can a contributor now forget, and what must they now remember that they did not before? Does each new module, type, setting or option earn what it costs to keep? Is the diff larger than the behaviour it changes? |
| Coherence | Does the pane already do this somewhere else, in another way? Look for: machinery copied rather than shared; a word or name that means something else elsewhere; a rule broken here but kept everywhere else; a choice that only makes sense inside this diff; and the same thing shown in Mine, the Inbox and an MR's page with a different word, symbol or colour than [DESIGN.md](DESIGN.md) gives it. |
| Tests | Does each new guard have a test that fails without it? Does each test check what its name says? Was any assertion weakened, or a test changed to fit the code? |
| What Claude reads | Does text from GitLab reach the model other than through `foreign`? Does a wake or a `watch_mr` answer carry someone else's words? |

## Checking the pane in the desktop app

`npm run shot` (CONTRIBUTING says when to use it instead of the rig) is expected to behave like this, and anything else is a bug to report:
- It runs only when the person says the pane is showing. A run that clicks, scrolls or moves the pointer needs the Claude window in front, so ask before one. Without the window in front, it refuses and names the app that is.
- `capture` writes the pane alone, its header at the top. When the window was behind another, the JSON says the pointer was not parked.
- `press` lands on the button whose words it was given. The pane's title then names the new view ("GitLab · Inbox").
- The pointer ends where it started, and focus stays where the person left it.
- The session's name in the window's header can read with a trailing "V" or "v". That still counts as the same session; a name with a different letter or digit does not.
- Pictures go where `-o` says, outside the checkout, because they show real MR titles and people. Show them to the person before deleting them. The tool deletes its own whole-window frames when it exits.
