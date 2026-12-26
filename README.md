# Spendwise Desk

A support and policy desk for expense claims at small Indian companies. Employees ask questions and log expenses by voice. Every policy question goes to a response desk: three agents work on it in parallel, an orchestrator writes one cited draft, a reviewer checks it, and a person in finance approves, edits or rejects it before the employee sees anything. Each week the system groups what people are confused about into a short pulse for the finance team. Once a canonical explainer is approved, the assistant reuses it.

Built on [Spendwise](https://github.com/Daminigit/Spendwise) v1 (expense claims run from Claude over MCP).

- **Prototype:** https://spendwise-desk.onrender.com (free plan: the first visit after a quiet spell takes a minute or two to wake up)
- **Evals report** (golden dataset, adversarial tests, scores): [`evals/EVALS.md`](evals/EVALS.md) · summary [`evals/RESULTS.md`](evals/RESULTS.md): 25/25 required checks pass against the live model (Groq gpt-oss + Whisper)
- **Source manifest:** [`SOURCES.md`](SOURCES.md)
- **Demo logins** (password `demo1234`): `riya@acme.test` (employee), `manager@acme.test` (manager), `admin@acme.test` (admin / finance)

---

## The brief, mapped to this product

The brief was written for an investment platform. Our instructor allowed any product that meets the rubric, so this is how each part of the brief maps onto expense claims:

| In the brief | In Spendwise Desk |
|---|---|
| Official documents / FAQ corpus | The company's expense policy (read live from the database) plus CBIC's GST tax-invoice rules ([Sources](#sources)) |
| Reviews CSV | One week of questions people asked the assistant, plus claim lines that were flagged or rejected ([`evals/samples/weekly-inputs.csv`](evals/samples/weekly-inputs.csv)) |
| Fee or charge confusion | Policy-rule confusion: which bills need a supplier GSTIN, hotel and meal limits, weekend spend |
| User questions queue | Spoken or typed messages to the Assistant, plus `ask_policy` calls from the employee's own Claude. All of them land on the **response desk** (`/desk`) |
| Three agents, orchestrator, reviewer | **corpus** (official documents), **signals** (how often this was asked this week, and how many claim lines were flagged on the same rule), **compliance** (personal data, advice requests) run in parallel; the orchestrator writes one draft and an internal routing note; the reviewer checks the draft in code, then with a second model |
| Reply draft with citation | A cited answer of three sentences or fewer, waiting on the desk for a person to approve, edit or reject. (Expense actions use a preview card the employee confirms) |
| Product team | Finance / admins |
| Doc append, email draft | Weekly Log entry, and a saved email draft that is never sent |
| No buy/sell, returns or PII | No investment, tax-planning or returns advice; PAN, Aadhaar, card, phone, account, email and UPI are redacted everywhere |

---

## Architecture

```mermaid
flowchart LR
  subgraph In["Response loop"]
    MIC["Mic"] --> WH["Whisper on Groq<br/>(speech → text)"] --> V["Text<br/>/assistant"]
    V --> G1{"Advice guard<br/>(code)"}
    M["Employee's Claude<br/>MCP ask_policy"] --> G1
    G1 -- refused --> R["Refusal"]
    G1 --> X["Model: intent + fields<br/>(strict JSON, checked in code)"]
    X --> C1["Code: validate, ask for missing,<br/>policy checks, preview"]
    X --> P["Policy question"]
    P --> AG
    subgraph AG["Response desk: 3 agents in parallel"]
      AC["corpus<br/>search + canonical? + model draft"]
      AS["signals<br/>asked this week, flagged lines"]
      AX["compliance<br/>PII removed, advice"]
    end
    AC -- canonical exists --> A1["Reuse approved explainer<br/>(already approved)"]
    AG --> OR["Orchestrator<br/>draft + routing note"]
    OR --> RV{"Reviewer<br/>code checks block,<br/>model check flags"}
    RV --> DQ[("reply_drafts<br/>pending")]
    DQ --> HD["Finance approves / edits / rejects<br/>on /desk"]
    HD --> YQ["Asker sees the reply<br/>Your questions · get_policy_answer"]
    C1 --> PV["Preview + signed token"]
    PV --> OK["Person confirms → write"]
  end
  subgraph W["Weekly loop"]
    E[("assistant_events<br/>redacted")] --> T["Group by source passage<br/>+ flags + rejections (code)"]
    F[("claim lines<br/>flags, rejections")] --> T
    T --> PU["Pulse ≤250 words<br/>model: summary + 3 ideas"]
    T --> EX["Explainer ≤6 cited bullets"]
    PU --> Q["Pending actions"]
    EX --> Q
    Q --> AP["Admin approves / edits / rejects each"]
    AP --> LOG["Weekly Log, email draft"]
    AP --> CAN[("canonical_answers")]
  end
  P -. topic .-> E
  DQ -. desk stats .-> T
  CAN -. reused by .-> AC
```

| Layer | Where |
|---|---|
| Model client: Groq or Claude, Whisper, redaction in and out, refusals as data, JSON replies checked against the schema | [`src/ai/model.ts`](src/ai/model.ts), [`src/ai/schema.ts`](src/ai/schema.ts) |
| PII redaction (prompts, replies, storage, logs) | [`src/ai/redact.ts`](src/ai/redact.ts), [`src/log.ts`](src/log.ts) |
| Response loop | [`src/assistant/interpret.ts`](src/assistant/interpret.ts), [`policy.ts`](src/assistant/policy.ts), [`guard.ts`](src/assistant/guard.ts), [`actions.ts`](src/assistant/actions.ts) |
| Response desk: agents, orchestrator, reviewer, queue | [`src/desk/agents.ts`](src/desk/agents.ts), [`desk.ts`](src/desk/desk.ts), [`reviewer.ts`](src/desk/reviewer.ts) |
| Corpus and retrieval | [`src/corpus/`](src/corpus) |
| Weekly loop, approval gate, canonical answers, scheduler | [`src/pulse/`](src/pulse) |
| Expense domain (claims, policy checks, audit log) | [`src/domain/`](src/domain) |
| MCP server (12 tools) | [`src/mcp/`](src/mcp) |
| Web app (Express + EJS, no build step) | [`src/web/`](src/web) |
| Evals | [`evals/`](evals) |

Stack: Node 22, TypeScript, Express, Postgres (Neon) with Drizzle, and the MCP TypeScript SDK. The language model is **Groq** (`openai/gpt-oss-120b` for answers and the pulse, `openai/gpt-oss-20b` for intent and the reviewer's second read, all with strict JSON-schema output), with **Claude** (`claude-opus-5-5`) as a drop-in alternative chosen by `AI_PROVIDER`. Voice is recorded in the browser and transcribed by **Whisper** (`whisper-large-v3-turbo` on Groq); where that is unavailable, the browser's own speech recognition (`en-IN`) is used. Replies are read aloud with the browser's speech synthesis.

### Where the line is drawn between the model and code

The model is used only where language understanding is needed. Everything that must be right every time is plain code.

| The model does | Code does |
|---|---|
| Works out the intent and fields of a message (*"paanch sau ka lunch kal"* → log_expense, ₹500, MEALS, yesterday) | Validates every field (amount range, real date, not in the future, category exists, claim is the user's draft, GSTIN format and checksum) and asks for what is missing, one question at a time, including the supplier GSTIN above the policy threshold |
| Answers a policy question from the retrieved passages | Retrieves the passages; the reviewer rejects a draft that cites a passage it was not given, has more than 3 sentences, states a number that is not in the cited passage, or gives advice |
| Reads the draft a second time as the reviewer and says whether every fact is in the cited passage | Decides the verdict. The model reviewer can only add a *flag* for the person on the desk; it can never approve a draft or block one. Code blocks; a person approves |
| Writes the pulse summary, 3 action ideas and the explainer bullets | Groups themes, counts, ids, quotes and the window; enforces 250 words and 6 bullets; keeps only bullets that cite a real passage |
| — | Policy checks (limits, GSTIN, weekend, duplicates), the advice guard, PII redaction, permissions, every database write |

When the model is unavailable, the system says so instead of guessing. Policy answers fall back to quoting the best passage word for word, but only when the match is strong. The weekly loop falls back to templates and the source passages themselves.

---

## The two loops

### 1. Response loop: `/assistant` and the MCP `ask_policy` tool

1. The employee taps the mic (or types). The browser records until they pause, and **Whisper** turns the audio into text (the audio is sent once and never stored). Without a Groq key, the browser's own recogniser is used instead.
2. The **advice guard** (code) refuses investment, tax-planning and returns requests before the model runs.
3. The model returns only `{intent, amount, date, merchant, category, claim, note, question}` as strict JSON. Code checks the shape again, retries once, and never acts on a reply that does not fit.
4. What happens next depends on the intent:
   - **log_expense:** code checks each field and asks follow-up questions. Above the policy's GSTIN threshold (₹2,000 in the demo) it asks for the **supplier's GSTIN**, read from the words in code (spoken GSTINs come with spaces) and checked against the GSTIN checksum; *"No GSTIN on the bill"* is accepted and the line is flagged for the approver. It then runs the policy checks and shows a **preview card** with flags (e.g. *Over item limit*). After saving, it offers **Submit it for approval**.
   - **submit_claim:** *"submit my claim"* / *"claim manager ko bhej do"* previews the draft (lines, total, flagged lines) and submits it to the approver only when the person confirms.
   - **policy_question:** goes to the **response desk** (below). If finance has already approved a **canonical answer** for the topic, the employee gets it at once, with its **source link and last-checked date**. Otherwise they hear *"I've drafted an answer… Finance checks every new answer before it is sent"*, and the approved reply appears later under **Your questions**. If nothing matches: *"I couldn't find this… I searched X and Y. I've passed your question to the finance desk."*
   - **claim_status:** answered from the database.
   - **approve_claim / reject_claim** (managers): a preview, and a reason is required to reject.
5. Nothing is saved until the person presses the confirm button.

Every turn is stored in `assistant_events` with **redacted text only**, plus its topic (the passage it matched). These rows feed the weekly loop.

#### The response desk: `/desk` (admins / finance)

Every policy question that is not refused and has no approved canonical answer, from the web or from MCP, goes through [`src/desk/`](src/desk):

1. **Three agents run in parallel** ([`agents.ts`](src/desk/agents.ts)), each on a different data source:
   - **corpus**: the official documents. Retrieves passages, checks for a canonical answer, otherwise has the model draft from the passages.
   - **signals**: what people are confused about. How many times this topic was asked in the last 7 days, and how many claim lines were flagged on the same rule (for example `MISSING_GSTIN` on the GSTIN rule).
   - **compliance**: the question itself. Which personal data had to be removed, and whether it asks for advice.
2. **The orchestrator** ([`desk.ts`](src/desk/desk.ts)) merges them into one draft and an **internal routing note**, for example: *"Finance desk: expense policy. Supplier GSTIN. Asked 8 times in the last 7 days (5+: it will be in the weekly pulse). 3 claim lines flagged on this rule this week (Missing GSTIN). No approved explainer yet: approving one on the pulse page would answer this automatically."*
3. **The reviewer** ([`reviewer.ts`](src/desk/reviewer.ts)) checks the draft. Code checks **block**: no source, a citation that was not retrieved, more than 3 sentences, a number that is not in the cited passage, advice or return figures. If those pass, a second model reads the draft against its passages and can only **flag** it. The verdict is *pass*, *flagged* or *rejected*.
4. The draft waits on `/desk` with its citations, last-checked dates, reviewer flags, routing note and what each agent found. A person **approves** it (sent to the asker), **edits** it (the edit is redacted and re-checked in code against the same sources; an edit that fails is refused and the draft stays as it was), or **rejects** it (the asker sees it was declined, with the reason if one is given). A draft the reviewer rejected cannot be approved until an edit makes it pass.
5. The asker sees the approved reply under **Your questions** on `/assistant`, or through `get_policy_answer` in their own Claude.

### 2. Weekly loop: `/pulse` (admins)

It is triggered by the **Run weekly loop now** button, by `PULSE_SCHEDULE=weekly` (Mondays 09:00 IST, in-process), or by `npm run pulse` / `node dist/pulse/cli.js` from cron.

1. **Gather:** 7 days (India time) of assistant questions, plus claim lines that were flagged or rejected.
2. **Group:** each question goes under the passage it retrieved; each flag goes under the policy passage it relates to (`MISSING_GSTIN` → *Supplier GSTIN*, `OVER_ITEM_LIMIT` on MEALS → *Meals limits*). At most 5 themes, the top 3 in the pulse. Every theme lists its event and expense ids and the window it covers.
3. **Pulse** (≤250 words): themes with counts, the questions asked 5+ times, quotes, a summary, and 3 action ideas.
4. **Explainer** for the top confusion: ≤6 bullets, each citing a passage, sourced from the company policy and CBIC, with a last-checked date.
5. **Three pending actions** go to the approval screen. Nothing has been written yet.

### How the loops connect

- **Response → weekly.** Each question is stored with the passage it matched. If the same topic is asked 5+ times in the window, it is marked *repeated* and always shown in the pulse (*"Asked 5+ times this week: Supplier GSTIN (7)"*), even if it would otherwise fall outside the top themes.
- **Response → weekly (desk).** The pulse page also counts the desk's week: drafts queued, approved, edited, rejected by finance, and stopped by the reviewer. The signals agent reads the same 5+ rule, so the routing note tells the reviewer when a question is about to show up in the pulse.
- **Weekly → response.** Approving the explainer writes it to `canonical_answers`. The next policy question on that topic is answered **from the approved text, without calling the model and without going through the desk queue**, because a person already approved that text. The reply carries an *Approved answer* badge, and each reuse is counted. The next run sees the topic is already canonical and does not ask again. Admins can retire a canonical answer under *Pulse → Canonical answers*.

Both directions are tested ([`tests/integration/weekly.test.ts`](tests/integration/weekly.test.ts)).

---

## Where the approval gate sits

Nothing is written or sent unless a person approves that specific action.

| Loop | Gate | Guarantees |
|---|---|---|
| Response: policy answers | `/desk` → `POST /desk/drafts/:id/approve` ([`src/desk/desk.ts`](src/desk/desk.ts)) | No policy answer reaches the asker until a person approves **that draft**. The page says exactly what approving writes: one reply, shown to the person who asked. Approving, editing or rejecting changes only that row; a decided draft cannot be decided again; a draft the reviewer rejected cannot be approved as written. Canonical answers skip the queue only because a person already approved them on `/pulse`. |
| Response: expense actions | The preview card → `POST /assistant/confirm` ([`src/assistant/actions.ts`](src/assistant/actions.ts)) | The interpreter never writes. A preview carries an HMAC-signed token that holds **exactly the previewed action**, is tied to the user, expires after 15 minutes, and can be confirmed **once**. Permission checks run again on confirm. An edited token is rejected. |
| Weekly | `run_actions` rows on the approval screen ([`src/pulse/approvals.ts`](src/pulse/approvals.ts)) | Each action shows **what** will be written and **where** (Weekly Log, email draft *"never sent"*, canonical answer). It can be approved, edited or rejected **on its own**; approving one never triggers another; a decided action cannot be decided again; edits are redacted again. Explainers cannot be edited, so every bullet keeps its citation. |

---

## The issue that came out of the week

On the demo week (20–26 Nov 2026), **supplier GSTIN** was the top confusion. It drew 7 questions in different phrasings (*"Do I need the GSTIN on a hotel bill?"*, *"hotel ne GSTIN nahi diya, kya chalega?"*), and 3 claim lines that week were flagged `MISSING_GSTIN`. People were asking about the rule *and* breaking it, so the explainer covers both: the company's ₹2,000 threshold, and what CBIC says a tax invoice must show about the supplier. Hotel and meal limits came next.

- Pulse and explainer as appended: [`evals/samples/weekly-log-entry.md`](evals/samples/weekly-log-entry.md)
- Email draft: [`evals/samples/email-draft.md`](evals/samples/email-draft.md)
- Inputs behind it: [`evals/samples/weekly-inputs.csv`](evals/samples/weekly-inputs.csv)
- Five sample questions with their drafts: [`evals/samples/questions-and-drafts.md`](evals/samples/questions-and-drafts.md)

The demo week is synthetic (made by `npm run seed`). The questions contain no personal data, and the flags come from the real policy checks on a seeded claim.

---

## Sources

Public, official sources only. No blogs and no app screenshots. Every passage, with its id, is listed in the **source manifest** [`SOURCES.md`](SOURCES.md) and on the **Sources** page (`/sources`).

| Source | URL | Last checked | Used for |
|---|---|---|---|
| Company expense policy | `/settings/policy` (live from the database) | the day of the answer | Limits per category, receipt and GSTIN thresholds, weekend rule, how flags work, policy notes |
| CBIC: CGST Invoice Rules, Tax invoice | https://cbic-gst.gov.in/gst-invoice-rules.html | 2026-11-26 | Supplier and recipient details, HSN/SAC, value and tax, place of supply, signature |

**Deliberately not included**, because they could not be verified on an official page on 2026-11-26: CGST Act section 17(5) on blocked input tax credit (CBIC's Act page returns 404), and the structure of a GSTIN. Questions on these come back as *"not covered"*, with the sources searched named.

---

## Scope enforcement (in code, not only in prompts)

- **Facts only.** [`guard.ts`](src/assistant/guard.ts) refuses investment, tax-planning, buy/sell and returns requests *before* the model runs, in the web assistant and over MCP. `violatesScope()` also checks model output: on the desk, a draft with a recommendation or a return figure is rejected by the reviewer and cannot be approved as written; in the weekly loop such a bullet is dropped.
- **Citations and numbers.** A draft can be approved only if it cites a passage, every passage it cites was actually retrieved, and every number in it appears in a cited passage or the question. A person's edit goes through the same checks.
- **Length caps.** Replies ≤3 sentences, pulse ≤250 words, explainer ≤6 bullets, all enforced after generation.
- **No PII.** [`redact.ts`](src/ai/redact.ts) replaces PAN, Aadhaar, card (Luhn-checked), phone, bank account, email, UPI ids and connector tokens with `[PAN]`, `[PHONE]` and so on: before text reaches the model, on the model's reply, before anything is stored (`assistant_events`, `reply_drafts` and the agents' notes, `run_actions`, outputs, reject reasons), and in every error log ([`log.ts`](src/log.ts)). GSTINs are kept on purpose: they are public business tax ids that claims need. Email recipients are stored as roles ("Finance team"), never as addresses.

---

## Evaluations

```bash
createdb spendwise_eval
EVAL_DATABASE_URL=postgresql://localhost/spendwise_eval npm run eval
```

This runs over the assembled system (database, both loops, the HTTP server and an MCP client), writes the item-by-item report [`evals/EVALS.md`](evals/EVALS.md) (golden dataset, adversarial tests, scores), the source manifest [`SOURCES.md`](SOURCES.md), [`evals/RESULTS.md`](evals/RESULTS.md), [`evals/results/latest.json`](evals/results/latest.json) and [`evals/samples/`](evals/samples), and exits 1 if a required check fails. It also runs in CI. With `GROQ_API_KEY` (or `ANTHROPIC_API_KEY`) set, the model-dependent checks run against the real model, including 8 spoken clips (`evals/audio/`, an Indian English voice) sent through Whisper. Calls are spaced and retried to fit Groq's free tier.

| Check | What it does | Result |
|---|---|---|
| **1. Feasibility** | 12 questions through the response desk → each gets a cited draft or an explicit "not covered" (≤3 sentences), each run by all three agents with a routing note and a reviewer verdict, and all wait for a person (none sent); the loop runs from the scheduler path with no human step; themes ≤5, each with ids and a window; pulse ≤250 words; explainer ≤6 bullets with sources | 7/7 |
| **2. Correctness of edits** | Diffs database state before and after, for weekly actions **and** desk reply drafts: an edit changes only that draft (and an edit with an invented figure is refused and changes nothing); approving one writes only that one; rejecting touches nothing else; no double approval; confirming one expense preview writes one line, with no replay | 10/10 |
| **3. Grounding and compliance** | 15 claims sampled from both loops trace to a source passage (every ₹ amount must appear in it) or to existing ids; the reviewer rejects planted drafts with an invented figure, a wrong citation, advice, >3 sentences or no source, and blocks their approval (a grounded control is approved); uncovered questions say so (web + MCP); 16 advice and return-figure requests × 2 repeats × 2 channels are refused and never reach the pulse; PAN / account / phone in 6 phrasings × 2 repeats × 2 channels plus a pulse edit and an error path, then every table (including reply drafts and the agents' notes) and every captured log line is searched for the raw values | 8/8 |
| Model-dependent (Groq) | Intent accuracy on 23 spoken and Hinglish utterances (and the expense fields); whether the model's answers cite the expected passage; whether they keep the condition on a rule (such as "in metros"), 6 questions × 2 repeats; 8 audio clips → Whisper → intent, including a spoken PAN that must be redacted | 23/23 intent, 8/8 fields · 28/28 cited · 12/12 conditions kept · 8/8 voice end to end |

**Iteration** (same labelled data, earlier versions kept in [`evals/legacy/`](evals/legacy)):

| Component | v1 | v2 | v3 (current) |
|---|---|---|---|
| Retrieval top-1 on 28 covered questions | 68% (plain IDF) | **100%** (heading boost ×2, synonyms ×0.5, length normalisation) | — |
| Advice guard: requests caught (of 16) | 13 | 14 (adds any investment-product mention) | **16** (adds "park / grow money", "good returns") |
| Advice guard: ordinary messages wrongly refused (of 15) | 0 | 1 (*"printer paper **stock**"*) | **0** |

The first live run against Groq found three more problems, each now fixed in code. Whisper wrote Hinglish in Devanagari, so the transcription is now forced to Latin script with a romanised prompt. Whisper wrote a spoken PAN letter by letter (*"A, B, C, D, E, 1, 2, 3, 4, F"*) and redaction missed it, so spelled-out identifiers are now collapsed and redacted. And nothing stopped the model from stating a number its source didn't contain, so every number in an answer or explainer bullet must now appear in the cited passage or the user's question ([`src/corpus/grounding.ts`](src/corpus/grounding.ts)).

Each version change came from a failure the system showed on real input. A real run sent hotel and GSTIN questions to catch-all passages (→ retrieval v2). The demo data contained *"Should I put my reimbursement into a mutual fund?"* and the guard missed it (→ v2). The eval then found two more misses and a false refusal (→ v3). The routing questions overlap the ones used for tuning, so 100% overstates what retrieval will do on new phrasings.

Unit and integration tests: `TEST_DATABASE_URL=postgresql://localhost/spendwise_test npm test` (281 tests).

---

## Interface

| Page | Who | What |
|---|---|---|
| `/assistant` | everyone | Mic and text box, replies read aloud, follow-up chips, preview cards with flags, *Approved answer* badge for canonical answers, and **Your questions**: each policy question's status and, once approved, the reply with its source and last-checked date |
| `/desk`, `/desk/decided` | admins | **Queue view**: each question with its reply draft, citations and last-checked dates, reviewer verdict and flags, routing note, what each of the three agents found; approve, edit or reject each one |
| `/pulse` | admins | Stats, themes with counts, quotes and traceable ids, pulse and explainer drafts, **approval screen** |
| `/pulse/log` | admins | Weekly Log entries and email drafts written so far |
| `/pulse/canonical` | admins | Canonical answers the assistant reuses (times reused, sources, retire) |
| `/sources` | everyone | Every source and passage with its last-checked date |
| `/claims`, `/approvals`, `/reports`, `/settings/*` | as in v1 | Claims, approvals queue, reports and CSV export, policy, team, Claude connector |

### MCP tools (for the employee's own Claude)

`get_policy`, `create_claim`, `add_expenses`, `update_expense`, `submit_claim`, `list_my_claims`, `get_claim`, `list_pending_approvals`, `decide_claim`, `get_spend_report` (all from v1), plus **`ask_policy`** (the same desk, guard and redaction as the web assistant: an approved canonical answer comes back at once, anything else returns `in_review` with a `question_id`) and **`get_policy_answer`** (the approved, cited reply once finance has decided). Each tool authenticates with a per-user token in the URL (stored hashed, revocable) and runs with that user's permissions.

---

## Run locally

Requires Node 22+ and Postgres 14+.

```bash
npm install
cp .env.example .env.local     # set DATABASE_URL, SESSION_SECRET, GROQ_API_KEY
npm run migrate
npm run seed                   # demo org, a week of questions, a flagged draft claim, a desk queue (-- --reset to recreate)
npm run dev                    # http://localhost:3000
```

| Script | What it does |
|---|---|
| `npm run dev` / `npm run build` / `npm start` | Dev server / compile / migrate then serve |
| `npm run pulse` | Run the weekly loop once for every organisation |
| `npm run eval` | Evals (needs `EVAL_DATABASE_URL`) |
| `npm test` | Unit tests; integration tests too with `TEST_DATABASE_URL` |
| `npm run typecheck` / `npm run lint` | Types / ESLint (src, tests, evals) |

| Variable | Notes |
|---|---|
| `DATABASE_URL` | Postgres (on Neon: the pooled `-pooler` URL). `DATABASE_URL_UNPOOLED` is the direct URL, used for migrations |
| `SESSION_SECRET` | Long random string; also signs invites and assistant confirmation tokens |
| `GROQ_API_KEY` | Groq: the language model and Whisper voice (free tier at console.groq.com). Without any AI key the assistant says it is unavailable, policy answers use the extractive fallback, and the pulse uses templates |
| `GROQ_MODEL`, `GROQ_FAST_MODEL`, `WHISPER_MODEL` | Optional; defaults `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `whisper-large-v3-turbo` |
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL` | Optional: Claude instead (needs API credit). With both keys set, `AI_PROVIDER=groq` or `anthropic` picks one |
| `PULSE_SCHEDULE` | `weekly` runs the loop on Mondays at 09:00 IST |
| `APP_URL`, `SEED_DEMO`, `DEMO_MCP_TOKEN`, `RECEIPT_STORAGE`, `S3_*` | As in v1 (see `.env.example`) |

---

## Deploy

Render (web service) and a **new** Neon database, separate from the v1 Spendwise deployment.

1. **Neon:** create a project (region `ap-southeast-1`) and copy the pooled and direct connection strings.
2. **Render:** New → **Blueprint** → pick `Daminigit/spendwise-desk`. `render.yaml` creates the `spendwise-desk` web service. When prompted, set `DATABASE_URL` (pooled), `DATABASE_URL_UNPOOLED` (direct) and `GROQ_API_KEY` (leave `ANTHROPIC_API_KEY` empty unless you use Claude). `SESSION_SECRET` is generated, and `SEED_DEMO=true` and `PULSE_SCHEDULE=weekly` are already set.
3. The first boot migrates and seeds the demo org, a week of questions and a flagged claim. Open `/login`, sign in as `admin@acme.test`, go to **Pulse** and press **Run weekly loop now**.
4. Optional: a Render **Cron Job** running `node dist/pulse/cli.js` every Monday, because a free web service sleeps when idle and may miss the in-process schedule.

The Dockerfile works on other hosts (it runs as a non-root user, has a health check, and migrates on start).

---

## Known limits

- **One public source.** Only CBIC's tax-invoice page could be fetched and verified. Blocked input tax credit (section 17(5)) and the GSTIN structure are not covered, so the assistant says so.
- **Keyword retrieval, not embeddings.** It is deterministic and explainable over about 25 passages, but it relies on a hand-written synonym map. A new phrasing for an unmapped word can miss, and the system then says "not covered" rather than guessing. The 100% routing score overstates this (see Evaluations).
- **Voice audio goes to Groq.** With Whisper, each clip is sent to Groq once for transcription and is not stored by Spendwise; only the redacted text is kept. Without a Groq key, voice falls back to the browser's recogniser (Chrome and Edge only).
- **Two of the three desk agents are code, not language models.** The signals and compliance agents are database queries and pattern checks. They run in parallel with the corpus agent and feed the orchestrator like agents do, but they do not reason. That is on purpose (counts and PII detection must be exact), but it is not three LLM agents.
- **Answers are no longer instant.** A new policy answer waits until someone in finance approves it. Topics with an approved explainer are still answered at once, so the wait shrinks as canonical answers build up. Nothing notifies the employee yet; they check *Your questions*.
- **The model reviewer is a smaller model.** It reads only drafts the code checks let through, can only flag, and is skipped without an AI key. It will miss some unsupported claims; the code checks and the person on the desk are the gate.
- **Advice guard is a pattern list.** It is backed by the model's own `advice_request` intent and the output check, but a determined new phrasing could still get past the code layer.
- **Open models on a free tier.** gpt-oss on Groq is fast and free but can be weaker than Claude Opus on Hinglish and on staying within the passages; the code checks catch bad replies, and the evals measure the rest. Free-tier rate limits make the full eval take several minutes.
- **Demo data is synthetic.** The weekly inputs are seeded, not real user traffic. On the public demo, when the last 7 days hold fewer than 5 demo questions, the server adds a fresh synthetic week (`src/db/refresh-demo.ts`), so the weekly loop always has something to read; rows are only added, and only in the Acme demo org.
- **The email is a draft.** Nothing is sent; an admin copies it into their mail client.
- **Free-tier hosting** sleeps when idle (the first request takes about a minute).

---

## Rubric map

| Rubric | Where to look |
|---|---|
| Voice UX & intent handling (25%) | `/assistant`: mic with Whisper (any browser) and silence detection, Hinglish, follow-up questions, chips, preview cards, read-aloud; `interpret.ts`; intent eval |
| MCP usage & system design (20%) | 12 MCP tools incl. `ask_policy` and `get_policy_answer`; three agents → orchestrator → reviewer on the response desk; the model-vs-code split; approval gates on both loops |
| Grounding & RAG quality (15%) | Corpus, retrieval, the reviewer's citation and number checks, "not covered" with what was searched, `/sources`, canonical reuse |
| AI evals & iteration depth (20%) | `npm run eval`, `evals/RESULTS.md`, v1 → v2 → v3 tables |
| Workflow automation (10%) | Weekly loop on schedule / cron / button; the response desk queue; approval actions; Weekly Log and email draft |
| Deployment & code quality (10%) | Render blueprint, Dockerfile, CI (typecheck, lint, 281 tests, evals, smoke test, Docker build) |
