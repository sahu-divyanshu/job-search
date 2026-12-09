// Applied jobs folder: a copy of the tailored CV sent with every application, named so the folder reads as
// a log of where and when you applied:   applied-jobs/2026-12-10_Razorpay_Backend-Engineer_CV.pdf
//
// - A job counts once its tracker status says the application was sent (applied, interview, offer,
//   rejected…), in either tool. Drafted, evaluated, discarded and skipped jobs don't.
// - The CV is copied the first time the job is seen as sent and never overwritten afterwards, so the
//   folder keeps what was actually submitted even if the tool later regenerates that CV.
// - Read-only towards both tools: it reads their trackers and copies PDFs; it never changes their files.
// - A copy you delete or rename yourself is not recreated (applied-jobs/.copied.json remembers it).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Both tools' vocabularies (career-ops templates/states.yml incl. common aliases; ai-job-search /outcome).
const SENT_RE = /^(applied|sent|responded|assessment|screening|online[ _]assessment|interview|offer|hired|accepted|rejected|no[ _]response|offer[ _]declined|withdrawn)$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const part = (s, max) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ")
  .replace(/[^A-Za-z0-9+]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
export const fileNameFor = (job) =>
  `${DATE_RE.test(job.date || "") ? job.date.slice(0, 10) : "undated"}_${part(job.company, 40) || "Company"}_${part(job.role, 50) || "Role"}_CV.pdf`;

// A CV path from a tool's own records, only if it is a PDF inside that tool's folder.
function pdfInside(dir, rel) {
  if (!rel) return null;
  let p = path.resolve(dir, String(rel).trim().replace(/\.tex$/i, ".pdf"));
  if (!p.toLowerCase().endsWith(".pdf")) return null;
  try { p = fs.realpathSync(p); } catch { return null; }
  const root = fs.realpathSync(dir);
  return p.startsWith(root + path.sep) ? p : null;
}

// ai-job-search: job_search_tracker.csv, whose cv_file column names the tailored CV (cv/main_<company>_<role>.*).
function aioJobs(dir, parseCsv) {
  const txt = (() => { try { return fs.readFileSync(path.join(dir, "job_search_tracker.csv"), "utf8"); } catch { return ""; } })();
  return (txt ? parseCsv(txt) : []).filter((r) => SENT_RE.test((r.status || "").trim())).map((r) => ({
    tool: "ai-job-search", date: r.date, company: r.company, role: r.role, status: r.status, cv: pdfInside(dir, r.cv_file),
  }));
}

// career-ops: data/applications.md, with each row's CV in data/pdf-index.tsv (keyed by report number, or
// tracker:<#> for a CV attached by hand). Parsed with career-ops' own readers so the formats can't drift.
let opsFind = null;
async function opsJobs(dir) {
  const tracker = path.join(dir, "data", "applications.md");
  if (!fs.existsSync(tracker)) return [];
  opsFind ||= await import(pathToFileURL(path.join(dir, "find.mjs")).href);
  const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
  const index = new Map();
  for (const line of read(path.join(dir, "data", "pdf-index.tsv")).split("\n")) {
    const f = line.split("\t");
    if (line.startsWith("#") || !f[0]?.trim() || !f[1] || (f[5] || "").trim() === "cover") continue;
    index.set(f[0].trim().replace(/^0+(?=\d)/, ""), f[1].trim());
  }
  return opsFind.parseTrackerRows(read(tracker)).filter((r) => SENT_RE.test(r.status || "")).map((r) => ({
    tool: "career-ops", date: r.date, company: r.company, role: r.role, status: r.status,
    cv: pdfInside(dir, index.get(r.reportNum ?? "") || index.get(`tracker:${r.trackerNum}`)),
  }));
}

export async function syncAppliedJobs({ outDir, aioDir, opsDir, parseCsv }) {
  const jobs = [];
  if (fs.existsSync(aioDir)) jobs.push(...aioJobs(aioDir, parseCsv));
  if (fs.existsSync(opsDir)) jobs.push(...await opsJobs(opsDir).catch((e) => { console.error("applied-jobs (career-ops):", e.message); return []; }));
  fs.mkdirSync(outDir, { recursive: true });
  const ledgerFile = path.join(outDir, ".copied.json");
  let ledger = {}; try { ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) || {}; } catch {}
  const missing = [];
  let changed = false;
  for (const job of jobs) {
    const name = fileNameFor(job);
    const key = `${job.tool}|${name}`;
    if (ledger[key]) continue; // copied before (kept, renamed or deleted by you)
    if (!job.cv) { missing.push({ tool: job.tool, company: job.company, role: job.role, date: job.date }); continue; }
    const dest = path.join(outDir, name);
    if (!fs.existsSync(dest)) fs.copyFileSync(job.cv, dest, fs.constants.COPYFILE_EXCL);
    ledger[key] = { file: name, from: job.cv, at: new Date().toISOString() };
    changed = true;
  }
  if (changed) fs.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2));
  const files = fs.readdirSync(outDir).filter((f) => f.toLowerCase().endsWith(".pdf")).length;
  return { dir: outDir, files, missing };
}
