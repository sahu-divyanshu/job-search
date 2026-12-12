// Keeps jobs you have already applied to out of every job search, in both tools.
//
// Each tool already skips jobs in its own tracker. This closes the gap between them: a job applied to
// through one tool is written into the other tool's own "already seen" record, in the shape that tool
// writes itself, so its search never brings the job back:
// - career-ops: a finished line in data/pipeline.md. scan.mjs never re-adds a URL in that file, and it
//   also skips the same company + role there under any other link; /career-ops pipeline only reads open lines.
// - ai-job-search: an entry in job_scraper/seen_jobs.json with status "skipped". /scrape skips a URL or
//   company + title already in that file, and /rank never scores a "skipped" entry.
// Jobs from either tool that are still waiting for review are taken off that list the same way.
// Runs before every search and review, and whenever a tracker changes. Running it again changes nothing.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { SENT_RE } from "./applied-jobs.mjs";

const norm = (t) => (String(t ?? "").normalize("NFC").toLowerCase().match(/[\p{L}\p{N}\p{M}+#]/gu) || []).join("");
const firstUrl = (t) => (String(t || "").match(/https?:\/\/[^\s|)<>]+/) || [])[0] || "";
const OPS_DONE = "already applied, taken off this list by Job Search Control";

function mdRows(md) {
  const lines = String(md || "").split("\n").filter((l) => l.trim().startsWith("|"));
  if (lines.length < 2) return [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const head = cells(lines[0]).map((h) => h.toLowerCase());
  return lines.slice(2).map((l) => Object.fromEntries(cells(l).map((c, i) => [head[i], c])));
}

// Every job applied to (or further along) in either tool: { tool, company, role, url }.
export function appliedJobsList({ opsDir, aioDir, parseCsv }) {
  const out = [];
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
  for (const r of mdRows(read(path.join(opsDir, "data/applications.md")))) {
    if (!SENT_RE.test((r.status || "").replace(/\*/g, "").trim()) || !r.company) continue;
    let url = firstUrl(r.notes);
    const report = (r.report || "").match(/\]\(([^)]+)\)/)?.[1];
    if (!url && report) url = firstUrl((read(path.resolve(opsDir, "data", report)).match(/\*\*URL:\*\*.*$/m) || [""])[0]);
    out.push({ tool: "career-ops", company: r.company, role: r.role || "", url });
  }
  const csv = read(path.join(aioDir, "job_search_tracker.csv"));
  for (const r of csv ? parseCsv(csv) : []) {
    if (!SENT_RE.test((r.status || "").trim()) || !r.company) continue;
    out.push({ tool: "ai-job-search", company: r.company, role: r.role || "", url: firstUrl(r.source) });
  }
  return out;
}

export function syncAppliedExclusions({ opsDir, aioDir, parseCsv, normUrl, replaceIfUnchanged, sections }) {
  const applied = appliedJobsList({ opsDir, aioDir, parseCsv });
  const result = { applied: applied.length, ops: 0, aio: 0 };
  if (!applied.length) return result;
  const urls = new Set(applied.filter((a) => a.url).map((a) => normUrl(a.url)));
  const pairs = new Set(applied.map((a) => `${norm(a.company)}|${norm(a.role)}`));
  const isApplied = (url, company, role) => (url && urls.has(normUrl(url))) || (company && role && pairs.has(`${norm(company)}|${norm(role)}`));
  const today = new Date().toISOString().slice(0, 10);

  // ---- career-ops: data/pipeline.md ----
  const pipeFile = path.join(opsDir, "data/pipeline.md");
  let txt = null; try { txt = fs.readFileSync(pipeFile, "utf8"); } catch {}
  if (txt != null) {
    const lines = txt.split("\n");
    const moved = [];
    // Open lines for a job you applied to: finished, in the Processed section.
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].startsWith("- [ ] ")) continue;
      const cells = lines[i].slice(6).split(" | ").map((c) => c.trim());
      const at = cells.findIndex((c) => /^https?:\/\//i.test(c));
      if (at < 0 || !isApplied(cells[at], cells[at + 1], cells[at + 2])) continue;
      moved.unshift("- [x] " + lines[i].slice(6) + ` | note: ${OPS_DONE} ${today}`);
      lines.splice(i, 1);
    }
    // Jobs applied to through ai-job-search that career-ops has never listed: recorded as finished lines.
    const known = new Set(); for (const u of txt.match(/https?:\/\/[^\s|)]+/g) || []) known.add(normUrl(u));
    for (const a of applied) {
      if (a.tool !== "ai-job-search" || !a.url || known.has(normUrl(a.url))) continue;
      known.add(normUrl(a.url));
      moved.push(`- [x] ${a.url} | ${a.company.replace(/\|/g, "/")} | ${a.role.replace(/\|/g, "/")} | note: applied through ai-job-search, recorded by Job Search Control ${today}`);
    }
    if (moved.length) {
      let h = lines.findIndex((l) => sections.sectionKind(l) === "processed");
      if (h < 0) {
        const p = lines.findIndex((l) => sections.sectionKind(l) === "pending");
        while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
        lines.push("", p >= 0 ? sections.processedHeadingFor(lines[p]) : "## Processed");
        h = lines.length - 1;
      }
      lines.splice(h + 1, 0, ...moved);
      if (replaceIfUnchanged(pipeFile, txt, lines.join("\n"), "pipeline")) result.ops = moved.length;
    }
  }

  // ---- ai-job-search: job_scraper/seen_jobs.json ----
  const seenFile = path.join(aioDir, "job_scraper/seen_jobs.json");
  let stxt = null, doc = null;
  try { stxt = fs.readFileSync(seenFile, "utf8"); doc = JSON.parse(stxt); } catch {}
  if (!fs.existsSync(path.join(aioDir, "tools/job_key.py"))) return result;
  if (doc == null) { stxt = null; doc = { seen: {} }; } // no searches yet: start the file the way the tool does
  const seen = doc && typeof doc === "object" && "seen" in doc ? doc.seen : doc;
  if (!seen || typeof seen !== "object") return result;
  let changed = 0;
  // Postings it found or ranked that you have since applied to: "skipped", so /rank leaves them alone.
  for (const e of Object.values(seen)) {
    if (!e || typeof e !== "object" || e.status === "skipped" || e.status === "expired") continue;
    if (!isApplied(e.url, e.company, e.title)) continue;
    e.status_before_applied = e.status || "new"; e.status = "skipped"; e.applied = true; changed++;
  }
  // Jobs applied to through career-ops that it has never seen: added, so /scrape won't offer them.
  const seenUrls = new Set(), seenPairs = new Set();
  for (const e of Object.values(seen)) if (e && typeof e === "object") {
    if (e.url) seenUrls.add(normUrl(e.url));
    seenPairs.add(`${norm(e.company)}|${norm(e.title)}`);
  }
  for (const a of applied) {
    if (a.tool !== "career-ops" || !a.role) continue;
    if ((a.url && seenUrls.has(normUrl(a.url))) || seenPairs.has(`${norm(a.company)}|${norm(a.role)}`)) continue;
    const args = ["tools/job_key.py", "--company", a.company, "--title", a.role];
    if (a.url) args.push("--url", a.url);
    const k = spawnSync("python3", args, { cwd: aioDir, encoding: "utf8", timeout: 15000 });
    const key = (k.stdout || "").trim().split("\n").pop();
    if (k.status !== 0 || !key || seen[key]) continue;
    seen[key] = { title: a.role, company: a.company, url: a.url || null, location: null, first_seen: today, posted_date: null, deadline: null,
      fit: null, status: "skipped", applied: true, portal: "job-search-control", source: "applied through career-ops" };
    if (a.url) seenUrls.add(normUrl(a.url));
    seenPairs.add(`${norm(a.company)}|${norm(a.role)}`);
    changed++;
  }
  if (changed) {
    const out = JSON.stringify(doc, null, 2) + "\n";
    if (stxt == null) { fs.mkdirSync(path.dirname(seenFile), { recursive: true }); if (!fs.existsSync(seenFile)) { fs.writeFileSync(seenFile, out); result.aio = changed; } }
    else if (replaceIfUnchanged(seenFile, stxt, out, "seen_jobs")) result.aio = changed;
  }
  return result;
}
