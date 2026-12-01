# Agent Skills Collection

Four reusable agent skills for document review and repetitive web data collection.

These skills follow the [Agent Skills specification](https://agentskills.io/specification) and are intended for use with the [skills CLI](https://github.com/vercel-labs/skills) and the [skills.sh](https://skills.sh) directory.

**Online showcase:** https://jimmychan2333.github.io/my-skills/

## Skills

| Skill | Display name | What it does |
|---|---|---|
| `office-data-assistant` | 办公数据助手 | Turn repetitive web login / data extraction / report download into reusable flow profiles, then run them with one command. |
| `req-audit` | 需求文档审查助手 | Audit PRDs and requirement specs, output issue lists, support re-review and rule ingestion. |
| `plan-audit` | 测评方案审核助手 | Audit evaluation plans (service / software), output issue lists, support rule and template ingestion. |
| `manuscript-audit` | 稿件审核助手 | Audit submitted manuscripts for compliance, language quality and data conflicts, and produce a revision report. |

## Install

Requires Node.js **22.20+** for the `skills` CLI.

```bash
# Install individual skills
npx skills add https://github.com/jimmyChan2333/my-skills --skill office-data-assistant
npx skills add https://github.com/jimmyChan2333/my-skills --skill req-audit
npx skills add https://github.com/jimmyChan2333/my-skills --skill plan-audit
npx skills add https://github.com/jimmyChan2333/my-skills --skill manuscript-audit
```

Install all four at once:

```bash
npx skills add https://github.com/jimmyChan2333/my-skills
```

## Runtime requirements

- **skills CLI**: Node.js >= 22.20 (for `npx skills add`).
- **Skill scripts**: Node.js >= 18.19 and Bash. On first run, npm dependencies are installed automatically by `install-deps.mjs`.
- No API keys or network model calls are required. The audit skills work offline; the office data skill uses local Playwright/Python tooling for browser flows.

## Validation

Validate a skill against the Agent Skills spec:

```bash
npx --yes skills-ref validate ./skills/office-data-assistant
```

Smoke-test installation in a temporary project with telemetry enabled (skills.sh uses anonymous install telemetry to discover and rank skills):

```bash
npx skills add https://github.com/jimmyChan2333/my-skills --skill req-audit -a claude-code
```

## Publishing notes

- skills.sh indexes **public GitHub repositories**. There is no web submission form; a skill is discovered after it is installed through the skills CLI with telemetry enabled (set `DISABLE_TELEMETRY=1` / `DO_NOT_TRACK=1` only if you do not want it listed).
- Rankings use anonymous, deduplicated install counts. Deduplication runs hourly; a new skill may take time to appear.
- Each indexed skill receives routine third-party security audits (Agent Trust Hub, Socket, Snyk). Results are shown on the skill page.
- `metadata.author` in every `SKILL.md` is set to `jimmyChan2333`.
- Optional: `skills.sh.json` at the repo root groups skills on the skills.sh repository page. It does not change CLI installation.
