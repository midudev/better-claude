# Commit

A Claude Code command: `/commit` asks what to do, then splits your changes into Conventional Commits, one per logical group, on the branch you are on. It runs on Haiku 5.5 (`claude-haiku-5-5`), whatever model the session uses.

```text
❯ /commit

  Commit: what to do with these changes?
  ❯ 1. Commit + push (Recommended)
    2. Commit only
    3. Commit on a new branch
```

| Choice | What it does |
| --- | --- |
| **Commit + push** (recommended) | Commits on the current branch, `main` included, and pushes it. |
| **Commit only** | Commits on the current branch and stops there. |
| **Commit on a new branch** | Creates a branch named after the changes (`feat/side-panel`), commits there and pushes it. |

- Reads the branch and file status together with `git status -sb`. The diff includes every changed line and one line of context on either side. In a repo with no commits yet it reads the staged diff.
- Never creates or switches branches unless you pick **Commit on a new branch**.
- Stages only each group's files (unstaging with `git reset` first if other files are already staged), never `.env*` or secrets, and commits as `type(scope): summary`: in the configured language (English by default), imperative, under 72 characters, with a body only when the why is not obvious.
- Keeps `Co-Authored-By`, Claude Code session links (`Claude-Session`) and any other Claude or Anthropic attribution out of the commits, unless you turn that off (see [Options](#options)).
- Pushes with `git push -u origin HEAD`. With no remote, or a failed push, it reports the error and stops.
- Runs without asking only the `git` commands it needs, in the form it needs them: reading the status, the diff and the log, `git add`, a plain `git reset`, `git commit`, `git switch -c` and `git push -u origin HEAD`. Any other, such as a forced push or `git reset --hard`, asks you first, so a diff that tries to give it orders gets nowhere. Where it cannot ask, as in `claude -p "/commit"`, it commits and pushes.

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
claude plugin validate .   # from this folder
claude --plugin-dir .      # try it from source
```

MIT © Miguel Ángel Durán (midudev)
