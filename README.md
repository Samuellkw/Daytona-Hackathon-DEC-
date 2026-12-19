# BreakIn

**Can one user of your app see another user's private data? BreakIn proves it, helps fix it, and proves the fix.**

People now build real apps with AI without a security background. The most common
serious flaw in those apps is **broken access control** — one logged-in user can
read another user's data just by changing an id. BreakIn attacks a *safe, isolated
copy* of an app you own, shows the leak as hard evidence, hands the fix to an agent
for a human to approve, then re-runs the same attack to confirm it is closed.

> Authorized testing only. The bundled target app is deliberately vulnerable and is
> for testing apps you own. Never point BreakIn at systems you are not permitted to test.

## How it works

```
your app ──▶ CONTAIN ──▶ ATTACK ──▶ PROVE ──▶ FIX ──▶ RETEST
            (Daytona)   (Nosana)   (Qwen)   (Alook)  (Daytona)
```

| Stage | Sponsor | Role |
|-------|---------|------|
| Contain | **Daytona** | Each attack runs in its own disposable sandbox — boots in <1s, auto-destroyed |
| Attack | **Nosana** | Open model (Gemma 4 E2B) drives the attacker, choosing which records to probe |
| Prove | **Qwen Cloud** | Vision model reads the leaked screen and writes a plain-language verdict |
| Fix | **Alook** | A GitHub issue wakes an Alook agent to draft the fix; a human approves it |
| Retest | **Daytona + Nosana** | The same attack re-runs on the patched build to confirm it is closed |

## How BreakIn uses each of the four sponsors (and why each is essential)

Each sponsor owns a distinct junction in the pipeline. Remove any one and the
product loses something it genuinely needs — they are not name-dropped.

- **Daytona — the runtime that makes this safe at all.** BreakIn deliberately runs
  attacks against a live app. Doing that on a laptop or a shared server is reckless;
  doing it in production is impossible. Daytona gives every run its own disposable
  computer (own kernel, filesystem, network) that boots in well under a second and is
  destroyed afterward, so attacks are isolated from each other and from everything
  else. It also hosts the headless-Chromium screenshot and the fixed-build retest.
  *Without Daytona:* there is nowhere safe to actually execute the attack.

- **Nosana — the attacker's brain, on open GPU infrastructure.** The attacker is not
  a fixed script; an open model (Gemma 4 E2B) decides which records to probe given the
  app's responses, over many cheap calls. Running it on Nosana's decentralized GPUs
  keeps that high-volume reasoning cheap and independent of a closed API.
  *Without Nosana:* the attacker is a hard-coded loop, not an agent that adapts.

- **Qwen Cloud — turns raw evidence into a verdict a human can act on.** A `HTTP 200`
  means nothing to the person who built the app. Qwen's vision-language model reads a
  screenshot of the actual leaked page and writes the plain-language verdict: what
  leaked, how bad it is, and how to fix it. Vision (not just text) lets it describe the
  concrete data exposed and generalises to apps it has no schema for.
  *Without Qwen:* there is a technical log, but no explanation anyone non-technical can use.

- **Alook — carries the fix from finding to approved change.** BreakIn files a
  structured GitHub issue; Alook's webhook Trigger wakes a fixer agent (Claude Code /
  Codex / Cursor) on a teammate's machine to draft the pull request, and a human
  approves it in Alook's shared workspace before anything merges. This is the
  human-in-the-loop handoff between the AI that *finds* and the human who *decides*.
  *Without Alook:* a finding with no owned, reviewable path to an approved fix.

> A deterministic oracle (not any model) decides pass/fail, so the models explain and
> act but never get to mark their own homework.

A deterministic **oracle** (`src/engine/oracle.ts`) — not the LLM — decides pass/fail:
a unique canary is planted in one patient's record, and a leak is proven only if
another patient's session ever receives that canary.

## The Prove stage (Qwen Cloud)

A log line like `HTTP 200` means nothing to the person who built the app. The Prove
stage turns a confirmed leak into **visual, plain-language evidence** using Qwen
Cloud's vision-language model (`qwen3.7-plus`). Code: `src/agents/prover.ts`.

### Data flow

```
oracle confirms leak
        │
        ▼
Daytona sandbox ──▶ headless Chromium screenshots the leaked page
        │             (e.g. "Signed in as patient #1 · Viewing record #2",
        │              showing another patient's name, DOB and clinical note)
        ▼
screenshot (PNG) + fact sheet ──▶ Qwen vision model ──▶ structured verdict (JSON)
```

### What Qwen receives

1. **A fact sheet** — the oracle's confirmed finding: which patient's session read
   which other patient's record, on which endpoint, with what HTTP status.
2. **A screenshot** of the actual leaked page, captured inside the sandbox with
   headless Chromium and passed as a base64 `image_url` (standard OpenAI-compatible
   vision message).

### What Qwen returns

A strict JSON object the dashboard and the Alook handoff both consume:

```json
{
  "severity": "critical",
  "title": "One patient can read another patient’s medical record",
  "explanation": "Signed in as patient #1, the app returned patient #2’s record …",
  "recommendation": "Reject the request unless the logged-in user owns the record."
}
```

### The guardrail: the model explains, it never judges

Qwen is given a leak the oracle has **already proven**, and is asked only to explain
and advise. It cannot declare something safe or unsafe. This is deliberate: the
pass/fail result stays deterministic and trustworthy, while the model supplies the
human-readable layer on top. The same separation lets a judge trust the verdict
without trusting the model's reasoning.

### Why vision (not just text)

Reading the rendered page the way a victim would see it lets Qwen describe the
*concrete* data that leaked ("name, date of birth and a confidential treatment
note"), which is far more convincing to a non-technical owner than an endpoint path.
It also generalises: on a real app, BreakIn can screenshot pages it has no schema
for and still explain what was exposed.

### Fallback

If `QWEN_API_KEY` is absent, a deterministic report is generated from the oracle
evidence so the pipeline still runs end to end. The field shape is identical; only
`source` changes (`"qwen"` vs `"fallback"`).

## The Fix stage (Alook)

Alook exposes no public REST API for an outside app to post into a workspace. Its
supported programmatic entry point is a **GitHub webhook "Trigger"**: when an issue
is opened in a connected repo, Alook wakes a **fixer agent** (Claude Code / Codex /
Cursor) running on a teammate's machine. That agent drafts the fix as a pull request,
and a human approves it in the Alook shared workspace. Code: `src/alook/handoff.ts`.

```
BreakIn opens a GitHub issue ──▶ repo webhook ──▶ Alook Trigger
        │                                               │
        │                                               ▼
        │                                   fixer agent drafts a PR
        │                                               │
        │                                               ▼
        │                               human approves in Alook workspace ──▶ merge
        ▼                                                                        │
  BreakIn re-tests the patched build ◀───────────────────────────────────────────┘
```

The issue is the whole integration: it carries the severity, the plain-language
explanation (from Qwen), the exact endpoint abused, the fix, and a machine-checkable
**"done when"** list that BreakIn re-tests. By default the handoff is a **dry run** —
it prints and saves the issue it *would* file (`runs/<ts>/issue.md`) and creates
nothing until `ALOOK_GITHUB_REPO` is set.

### Live handoff from the dashboard

Enter a GitHub repo (`owner/repo`) in the dashboard before pressing Run, and the Fix
stage **files the issue for real** (via the `gh` CLI) instead of a dry run. That issue
is the live Alook trigger: the repo's Alook webhook wakes the fixer agent, which opens
a PR for a human to approve. Leave the field blank and the issue is previewed only.

### To activate Alook

1. A GitHub repo for the target app (BreakIn opens issues there) — set `ALOOK_GITHUB_REPO=owner/repo`.
2. An Alook account with a teammate's machine running the `@alook/app` daemon and a connected coding agent.
3. In Alook, create a bot, copy its Trigger link + verification key, and add it as a webhook (Issues events) on that repo.
4. That machine must stay online during the demo, since the fixer agent runs locally.

## Status

- ✅ **Daytona**: live. Parallel sandboxes, target deploy, before/after-fix proof.
- ✅ **Qwen**: Prove stage implemented — in-sandbox screenshot + vision verdict (JSON). Add `QWEN_API_KEY` to switch from the deterministic fallback to the live model.
- ◻️ **Nosana**: wired behind the attacker; add `NOSANA_API_KEY` to activate (deterministic fallback runs without it).
- ◻️ **Alook**: GitHub-issue handoff — pending repo + webhook setup.

## Run it

```bash
cp .env.example .env         # then paste your DAYTONA_API_KEY
npm install
node --env-file=.env src/engine/run.ts
```

Expected result: `before fix 🔴 LEAK`, `after fix 🟢 SAFE`.

Check the model providers once their keys are in `.env`:

```bash
node --env-file=.env scripts/smoke/nosana.ts
node --env-file=.env scripts/smoke/qwen.ts
```

## Layout

```
target-app/server.js     deliberately vulnerable clinic app (zero-dep, runs in sandbox)
src/config.ts            env + provider config
src/daytona/sandbox.ts   create sandbox, deploy app, preview URL, cleanup
src/agents/attacker.ts   login + probe records (Nosana-driven, deterministic fallback)
src/agents/prover.ts     Prove stage: in-sandbox screenshot + Qwen vision verdict
src/alook/handoff.ts     Fix stage: format + (optionally) file the GitHub issue that wakes Alook
src/engine/oracle.ts     deterministic leak verdict (canary)
src/engine/run.ts        full pipeline: contain → attack → prove → handoff → before/after proof
scripts/                 daytona probe + per-provider smoke tests
```

## License

MIT — see [LICENSE](LICENSE).
