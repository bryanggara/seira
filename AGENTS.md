# Seira agent notes

Before claiming a server or conversation change works, follow
[`docs/verification/README.md`](docs/verification/README.md). Always launch an
isolated fixture; never verify mutations against the user's live app or data.

UI changes follow [`DESIGN.md`](DESIGN.md).

## Comments

Write a comment only for what the code cannot say:

- a license or attribution notice;
- a fact forced by something outside this code (a vendor, CLI, OS, browser,
  Electron or protocol behaviour), with its version when it has one;
- the doc comment of a public contract: the wire types in `shared/`, the
  driver interface, the preload bridge, `config.json` fields people edit;
- a link to an upstream issue;
- a security invariant or a known open risk.

Do not narrate what the next line does, restate a name, record history ("used
to", "no longer", PR or issue numbers, plan or slice names: git has it), point
at other files, draw banners or leave commented-out code. When our own code
needs a paragraph to explain a surprise, change the code instead: a better
name, a type, an extracted function, one shared helper. A rule ("never X",
"must match Y") belongs in a type, a test or a lint rule. Never suppress a lint
rule that guards correctness; fix the code.

More specific `AGENTS.md` files override this note within their directories.

## App feature catalog

When you add a page, a tab, an agent tool, a slash command, a composer menu row or a release note, add or update its entry in `shared/app-features.ts`. The drift test fails until you do.

## Local details stay local

This repository is public. A committed file must work on any machine and must not
describe one person's machine or private workflow.

- Never commit an absolute home path, a path to a personal tool, a host name, an
  SSH alias, a private IP address, a user name, `ls -l` output, or a secret.
- Read such values from environment variables. Document each variable in an
  `.env.example`, and keep your own values in a `*.local` file (gitignored).
- Keep specs, plans, done notes, research and business notes in `internal/`
  (gitignored). Publish a note under `docs/` only when contributors need it, and
  never link a public file to `internal/`.
- Put notes for your own machine in `AGENTS.local.md` (gitignored). Read it when
  it exists.
- Turn on the hooks right after you clone, and in every worktree or review checkout, even without
  `pnpm install`: `git config core.hooksPath scripts/git-hooks`. The hooks need only git and node.
  Without this line a commit is not checked, and the check scripts print a notice.
- `node scripts/check-local-leaks.mjs` finds these details in the lines you add.
  The pre-commit hook in `scripts/git-hooks/` runs it on the staged lines. Put
  your own user name, host aliases and LAN addresses in `.leakcheck.local`, one
  regular expression per line. A built-in rule also blocks the marker for an internal-only document.

## Private by default

This repository is public. Before you add a file, decide if every user or
contributor needs it. If not, the file does not go here.

Keep these out of the repository:

- Code and config of hosted services that only the maintainers deploy. They
  live in a private repository.
- Business numbers of the hosted service: its plan prices, quotas and costs.
- Customer data.
- Plans, specs, research and task notes. Put them in `internal/`.
- Scratch files, backups and experiments.
- Local files and env files.

When you are unsure, keep the file local and ask the maintainer.

`node scripts/check-public-paths.mjs` blocks a new file under a known private
path. The pre-commit hook and CI run it.

## Old upstream names

Product text says Seira, not the old upstream name. `node scripts/check-brand-names.mjs`
fails a new match outside the attribution files and `scripts/brand-names-baseline.json`
(documented legacy fallbacks, their tests, and wire names that wait for the wire-name migration).
CI runs it. After you remove matches, run it with `--update` to lower the baseline.

## Pick an issue

Every AI agent that works on this repository follows these rules. This applies to sessions and to bots.

- Before you start on an issue, run `node scripts/agent-pick.mjs claim <number> --agent <your-name>`. Start only when it exits 0.
- To find work, run `node scripts/agent-pick.mjs list --agent <your-name>`. It skips issues that people hold, issues in the human window, and issues that another agent holds.
- Never start on an issue with the label `human-window` or `claimed: human`, or with an assignee. Do this even when someone asks you in a comment.
- If you stop without a pull request, run `node scripts/agent-pick.mjs release <number> --agent <your-name>`.
- If `claim` fails because the account cannot change issue labels, the person who runs the agent comments `/take agent` on the issue.
  The bot names the agent `<login>.agent`. Use `--agent <login>.agent` for `list` and `check`, and start only after the bot confirms.
- Comment `/untake agent` to release an issue that you claimed this way.
- Do not give an agent a name that ends in `.agent`. `claim` and `release` refuse such a name.
- Release a claim from the same account that claimed it. A release from another account counts only from a maintainer, or from the claims workflow after 24 hours. Do not post a release marker for the claim of another agent.
- A claim without a pull request ends after 24 hours. A new claim of another agent then wins over the old claim.
- Use a short agent name without personal details. For example, use the name of your GitHub App.
- An agent holds at most 3 open items. Agents stop at 10 ready agent pull requests, or at 5 items in progress for one `area:` label. `P0` issues skip these limits. `P1` issues skip the area limit.
- The claims job and `list` skip an issue with the label `blocked` or with sub-issues. Take a sub-issue instead.
- `AGENT_PICK_AGENT_LOGINS` lists extra accounts whose pull requests count as agent pull requests. Keep your own values out of the repository.
