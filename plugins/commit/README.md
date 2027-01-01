# Commit

A Claude Code command: `/commit` asks what to do, then splits your changes into Conventional Commits, one per logical group, on the branch you are on. It runs on Haiku 5.5 (`claude-haiku-5-5`), whatever model the session uses.

```text
❯ /commit

  Commit: what to do with these changes?
  ❯ 1. Commit + push (Recommended)
    2. Commit only
    3. Commit on a new branch

  Issues: close any of these with the commit?
  ❯ [ ] #40 Commit: Ask for closing any gh issues
    [ ] None
```

| Choice | What it does |
| --- | --- |
| **Commit + push** (recommended) | Commits on the current branch, `main` included, and pushes it. |
| **Commit only** | Commits on the current branch and stops there. |
| **Commit on a new branch** | Creates a branch named after the changes (`feat/side-panel`), commits there and pushes it. |

- Lists the branch and individual files with `git status`. The diff includes one line of context and excludes `.env*` files and directories at any depth, even when tracked or staged. Git's external diff and text conversion helpers are disabled. In a repo with no commits yet it reads the staged diff.
- The model still sees filenames, recent commit subjects and changes to other tracked or staged files. Keep secrets out of those inputs.
- Never creates or switches branches unless you pick **Commit on a new branch**.
- Stages only each group's files (unstaging with `git reset` first if other files are already staged), never `.env*` or secrets.
- Commit messages normally use `type(scope): summary` in the configured language (English by default). The scope is optional. Headers use the imperative and stay under 72 characters, with a body only when the reason is unclear. Performance improvements use `perf` and CI changes use `ci`.
- A revert uses `revert: <original header>` and the body `This reverts commit <full hash>.` The command reads the full hashes and subjects of the last ten commits. For an older commit, provide its full hash and header.
- Reads the repository's open issues with `gh issue list`. When some look related to your changes, it asks a second question (multi-select, up to 3 issues, or none) and adds `Closes #N` to the commit that resolves each one picked, so GitHub closes them once the commit reaches the default branch. Without `gh`, a login or a GitHub remote, it skips this silently. In a fork checkout, `gh` lists the base repository's issues (where a pull request would close them); if `origin`'s push URL points to a different repository and the current branch is the base repository's default branch, where a direct push would resolve `Closes #N` in the fork instead, it skips the issue offer.
- Keeps `Co-Authored-By`, Claude Code session links (`Claude-Session`) and any other Claude or Anthropic attribution out of the commits, unless you turn that off (see [Options](#options)).
- Pushes with `git push -u origin HEAD`. With no remote, or a failed push, it reports the error and stops.
- The command pre-approves reading the status, diff and log, reading the issue repository with `gh repo view` and the `origin` push URL with `git remote get-url --push origin`, listing open issues with `gh issue list`, staging literal filenames with `git --literal-pathspecs add --`, a plain `git reset`, `git commit -m`, `git switch -c` and `git push -u origin HEAD`. Where it cannot ask, as in `claude -p "/commit"`, it commits and pushes, and closes no issues.

## Install

```text
/plugin marketplace add midudev/better-claude
/plugin install commit@better-claude
```

## Options

Claude Code shows them once, when you install the plugin, and keeps them in your settings: `/commit` never asks about them. Change them later in `/config`, or under `pluginConfigs` in `settings.json`.

| Option | Default | What it does |
| --- | --- | --- |
| `language` | `English` | Language of the commit messages. `repo` follows the one the recent commits use. |
| `removeAttribution` | `true` | Keeps Claude's attribution out of the commits. `false` adds the one Claude Code is set to add (its `attribution` setting, `Co-Authored-By` by default), unless your `CLAUDE.md` forbids it. |

```json
{
  "pluginConfigs": {
    "commit@better-claude": { "options": { "removeAttribution": false } }
  }
}
```

## How it works

One command file ([`commands/commit.md`](commands/commit.md)): its frontmatter picks the model and the allowed tools, and its `` !`git …` `` lines put the branch, the status and the diff in the prompt.

## Development

```bash
bun test ./test           # Git fixtures, from this folder
claude plugin validate .   # from this folder
claude --plugin-dir .      # try it from source
```

MIT © Miguel Ángel Durán (midudev)
