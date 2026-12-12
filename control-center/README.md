# Job Search Control

One dashboard for both `ai-job-search` and `career-ops`.

```bash
node control-center/server.mjs   # run from the repo folder
open http://localhost:4600
```

Pages:
- **Overview**: what's running right now, a suggested next step, your progress (Search → Shortlist →
  Review → Apply → Interview) and charts.
- **career-ops**: start a job search, let AI review jobs, and browse or filter the jobs waiting for review.
- **ai-job-search**: let Claude find, rank and apply to jobs; see your shortlist.
- **Skip a job**: the Skip button (✕) on any job hides it from the shortlist, the job lists and the job picker. Skipped jobs are listed under each list with "Bring back". They are saved in `control-center/skipped.json`. A skipped job that ai-job-search knows (matched by its link, whichever tool you skipped it in) is also set to status `skipped` in `ai-job-search/job_scraper/seen_jobs.json`, so `/rank` never scores it, even with `--all`. "Bring back" restores its previous status. A skipped job in career-ops' list moves from Pending to Processed in `career-ops/data/pipeline.md` as `- [x] … | SKIP (skipped by candidate in the dashboard DATE)`, career-ops' own format for a declined job, so its pipeline review never picks it and its scanner never re-adds it. "Bring back" moves the original line back to the end of Pending. Before each change the dashboard keeps a backup of the file it changes in `control-center/backups/` (last 5 of each), and it never overwrites a file that changed while it was working; it retries a minute later.
- **Activity**: every run started here (click one to re-read it), plus scripts running in your terminals.

"Free" buttons run scripts on your machine. "Uses AI" buttons start a conversation with Claude that you
follow in the side panel and spend credits. When Claude asks something, the panel shows "Your turn":
type your answer (or tap a quick reply) and it carries on in the same conversation. Press **Finish**
when you're done; this also closes any browser Claude opened to fill a form. A finished conversation can
be picked up again from Activity by sending another message. Unanswered conversations close after an hour.
The sidebar setting controls what Claude may do without asking. Nothing ever opens Terminal.

Logs are saved in `logs/`, run history in `runs.jsonl`, and server output in `server.log`. The server
only accepts connections from this computer. Use `CC_PORT=4700` to change the port.

## How Claude tailors your CV

Your own rules for every tailored CV are kept in `profile/cv-rules.md`. You can edit them on **My profile → How Claude tailors your CV**.
- **Where they go:** the dashboard writes them into the user-owned rule file of each tool, as a marked block:
  - career-ops: `modes/_custom.md`, which its modes treat as overriding their defaults;
  - ai-job-search: `05-cv-templates.md`, just before its tailoring guidance, which `/apply` reads when it writes a CV.
- **Who follows them:** both tools, from the dashboard and in your terminal. Each file is backed up first.
- **One CV per posting:** every dashboard conversation that writes or picks a CV (review a job, review my job list, prepare an application, both form fillers) is also told to use a fresh CV made for that exact posting. It never reuses one tailored for another company; if no tailored CV exists and the conversation can't make one, it says so.
- **Skill gaps:** right after it makes a tailored CV, Claude lists up to 7 skills the posting clearly needs that your CV and profile don't show, most important first, each marked must-have or nice-to-have. It doesn't add them to the CV. It asks whether you want to learn them first or apply now, and won't start filling a form until you answer. Once you've learned one, tell Claude and it can go on your CV.

## Applied jobs folder

Every tailored CV is copied to `applied-jobs/`, next to `control-center/`, within a few seconds of a tool creating it.
- **Naming:** `<date>_<Company>_<Role>_CV.pdf`, e.g. `2026-12-10_Razorpay_Backend-Engineer_CV.pdf`. The date is the date in the application list. Once you apply, that's the date you applied.
- **Where CVs come from:**
  - career-ops: every CV in `data/pdf-index.tsv`, including one-off CVs with no tracker row (named from the file name);
  - ai-job-search: the `cv_file` of every row in `job_search_tracker.csv`.
- **Before you apply:** if the CV is re-tailored, the copy is updated. If the job later gets a tracker row, the copy is renamed to match it.
- **After you apply:** once the tracker says the application was sent (applied, interview, offer, rejected…), the copy is frozen. That happens when you tell Claude you submitted it, or through `/outcome` in ai-job-search. From then on the folder keeps what you actually sent, even if the tool regenerates the CV.
- **How it's watched:** the dashboard watches both tools' folders, with a once-a-minute check as a fallback. It only runs while the dashboard is running.
- **Your edits are kept:** a copy you delete isn't recreated, because `applied-jobs/.copied.json` remembers it. The same CV recorded twice (for example, attached to a tracker row) is copied once.
- **Missing CVs:** the Applications page shows the count, and lists applied jobs that have no tailored CV yet.

## Jobs you've applied to stay out of searches

Each tool already skips jobs in its own tracker. The dashboard also makes each tool skip jobs you applied to through the other one (`applied-sync.mjs`).
- **Which jobs:** every tracker row in either tool whose status says the application was sent (applied, interview, offer, rejected…).
- **career-ops:** the job is recorded as a finished line in `data/pipeline.md`, with the note "applied through ai-job-search". `scan.mjs` never re-adds a link that's in that file, and it also skips the same company and role under another link. If the job is still waiting for review, it's taken off that list.
- **ai-job-search:** the job is added to `job_scraper/seen_jobs.json` with status `skipped` and `"applied": true`. `/scrape` skips a link or company and title already in that file, and `/rank` never scores a skipped job.
- **When it runs:** before Find new jobs, Find jobs + AI summary, Let AI review my job list, Find jobs for me and Rank the jobs found, and whenever a tracker changes. Running it again changes nothing.
- **Claude is told too:** those AI conversations get the list of jobs you've applied to and are told never to suggest them again.
- **Backups:** the dashboard keeps the last 5 versions of each file it changes in `control-center/backups/`.

## My profile

**Start from your resume.** Upload your current resume (PDF, Word .docx or text, up to 10 MB) on the My profile page.
- **Storage:** it is kept in `profile/resume/` with a plain-text copy for Claude to read. The text of a .docx is read from its zip, and a PDF's with `pdftotext`. A scanned PDF has no text, so Claude reads its pages instead. A replaced resume moves to `profile/backups/resume-*`, and the last 5 are kept.
- **Building:** **Build my profile from it** starts a conversation (`profile-from-cv`, AI) in the repo folder, so Claude can reach both tools. It follows `prompts/profile-from-cv.md`:
  - it shows what it read and asks once for what a resume doesn't say (target roles, locations, salary, work authorisation, notice period, deal-breakers);
  - it runs career-ops' onboarding (`modes/_onboarding.md`) and ai-job-search's `/setup` Path B with those answers.
- **Safeguards:**
  - Before it starts, the dashboard copies every profile file of both tools to `profile/backups/<time>-before-resume-import/`.
  - After each of Claude's turns, it re-applies the blocks below, so a rewritten file never loses what you added here.
  - It is blocked until at least one tool is downloaded. If one tool is missing, only the other gets the profile.

The **My profile** page keeps one list of things you add (skills, projects, certifications, achievements
at a job, other facts) in `profile/facts.json`, and writes them into both tools:

| Added | career-ops | ai-job-search |
|---|---|---|
| Skill | `cv.md` › Skills | `01-candidate-profile.md` › Technical Skills, `CLAUDE.md` › Technical Skills |
| Project | `cv.md` › Projects | `01-candidate-profile.md` › Independent Projects |
| Certification | `cv.md` › Certifications | `01-candidate-profile.md` and `CLAUDE.md` › Certifications |
| Achievement at a job | `cv.md`, under that employer | `01-candidate-profile.md`, under that employer |
| Other info | `modes/_profile.md` | `01-candidate-profile.md` › Additional facts |

Your existing text is never edited. Additions live between `<!-- job-search-control:… -->` markers and
only those blocks are rewritten; anything Claude writes inside a block is replaced on the next save.
Each file is backed up to `profile/backups/` before it changes. Removing an item removes only its block.
The "Skills only one tool knows" panel lists skills in one tool's profile that the other doesn't have.

Facts you tell Claude in a dashboard chat are captured too: each conversation is told to tag new facts
the candidate states (`[[profile-fact]] {…}`), and the server saves them here and syncs them. The chat
shows "Saved to your profile" with an Undo button; duplicates and things already in both profiles are
skipped. Conversations in your own terminal aren't captured — add those facts on the My profile page.

## AI usage and cost controls

- **AI usage** page: estimated cost per task and per session, read locally from Claude Code's session files
  (`~/.claude/projects/…`) for both tools, including Terminal sessions. API-price estimates; on a plan,
  read them as relative usage.
- **AI model** (sidebar): *Smart* runs find jobs, rank, review job list, scan, upskill and both form fillers
  on Sonnet 5.5, and keeps your Claude Code default (Opus) for single-job reviews and CV & letter.
  *Always Opus* / *Always Sonnet* override it. Rank and scan run at medium effort.
- Form fillers run in lean mode: no screenshots (one small one only if a field can't be checked
  otherwise), no reading CV sources or old transcripts, long files searched rather than read whole.
- These apply to dashboard runs only; Terminal sessions use your Claude Code settings.

## Your best CV

**My profile → Your best CV** builds a general 2-page CV for ai-job-search's template and lets you download
it as `<Name>_CV.pdf`. To keep it cheap (`cv-build.mjs`): the dashboard gathers the profile (including
dashboard additions), the master CV, the CV rules and writing style into one message; Claude replies once
with the LaTeX — no tools, no connectors, short system prompt; the dashboard compiles with lualatex and
checks for free: exactly 2 pages, page 2 at least half full, ATS text with email/phone, ASCII date ranges.
A failed check gets at most two short fix-up replies. Measured: one step, ~20 s, $0.12 on Sonnet
(~$0.25 on Opus) versus ~$1.21 for a multi-step session. Output: `cv/main_best.tex/.pdf` (previous kept
as `main_best.prev.*`); a failed build never replaces the last good PDF. The master CV and per-job CVs
are never changed.
