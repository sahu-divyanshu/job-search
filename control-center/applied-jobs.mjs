// Applied jobs folder: every tailored CV, copied as soon as a tool creates it, named so the folder reads as
// a log of where and when you applied:   applied-jobs/2026-12-10_Razorpay_Backend-Engineer_CV.pdf
//
// - Sources: career-ops' data/pdf-index.tsv (every CV generate-pdf.mjs or attach-pdf.mjs records) and
//   ai-job-search's job_search_tracker.csv (cv_file of every application /apply drafted).
// - Until the job is marked as sent, a re-tailored CV replaces the copy (and a better name, e.g. once the
//   job gets a tracker row, renames it). Once the tracker says it was sent (applied, interview, offer,
//   rejected…) the copy is frozen, so the folder keeps what was actually submitted.
// - Read-only towards both tools: it reads their records and copies PDFs; it never changes their files.
// - A copy you delete yourself is not recreated (applied-jobs/.copied.json remembers it).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Both tools' vocabularies (career-ops templates/states.yml incl. common aliases; ai-job-search /outcome).
export const SENT_RE = /^(applied|sent|responded|assessment|screening|online[ _]assessment|interview|offer|hired|accepted|rejected|no[ _]response|offer[ _]declined|withdrawn)$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const part = (s, max) => String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\([^)]*\)/g, " ").replace(/&/g, " and ")
  .replace(/[^A-Za-z0-9+]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
export const fileNameFor = (job) =>
  [DATE_RE.test(job.date || "") ? job.date.slice(0, 10) : "undated", part(job.company, 40) || "Company", part(job.role, 50), "CV"].filter(Boolean).join("_") + ".pdf";

const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const kebab = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const hashOf = (p) => crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");

// A CV path from a tool's own records, only if it is an existing PDF inside that tool's folder.
function pdfInside(dir, rel) {
  if (!rel) return null;
  let p = path.resolve(dir, String(rel).trim().replace(/\.tex$/i, ".pdf"));
  if (!p.toLowerCase().endsWith(".pdf")) return null;
  try { p = fs.realpathSync(p); } catch { return null; }
  return p.startsWith(fs.realpathSync(dir) + path.sep) ? p : null;
}

// ai-job-search: job_search_tracker.csv; cv_file names the tailored CV (cv/main_<company>_<role>.*).
function aioJobs(dir, parseCsv) {
  const txt = read(path.join(dir, "job_search_tracker.csv"));
  return (txt ? parseCsv(txt) : []).filter((r) => r.company || r.cv_file).map((r) => ({
    tool: "ai-job-search", date: r.date, company: r.company, role: r.role, sent: SENT_RE.test((r.status || "").trim()), cv: pdfInside(dir, r.cv_file),
  }));
}

// career-ops: each CV row of data/pdf-index.tsv (keyed by report number, or tracker:<#> for an attached CV),
// matched to its data/applications.md row (parsed with career-ops' own reader so the format can't drift).
// A one-off CV with no tracker row is named from its file name (cv-<candidate>-<company>-<date>.pdf).
let opsFind = null;
async function opsJobs(dir) {
  const trackerTxt = read(path.join(dir, "data", "applications.md"));
  let rows = [];
  if (trackerTxt) { opsFind ||= await import(pathToFileURL(path.join(dir, "find.mjs")).href); rows = opsFind.parseTrackerRows(trackerTxt); }
  const byKey = new Map();
  for (const r of rows) { if (r.reportNum) byKey.set(r.reportNum, r); byKey.set(`tracker:${r.trackerNum}`, r); }
  const me = kebab((read(path.join(dir, "config", "profile.yml")).match(/full_name:\s*["']?([^"'\n]+)/) || [])[1]);
  const fromFile = (f) => {
    const slug = path.basename(f, ".pdf").replace(/-\d{4}-\d{2}-\d{2}.*$/, "").replace(/^\d{3,}-/, "");
    const words = (me ? slug.replace(me, "-") : slug).split("-").filter((w) => w && w !== "cv");
    return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  };
  const jobs = [], withCv = new Set();
  for (const line of read(path.join(dir, "data", "pdf-index.tsv")).split("\n")) {
    const f = line.split("\t");
    if (line.startsWith("#") || !f[1]?.trim() || (f[5] || "").trim() === "cover" || /\.ats\.pdf$/i.test(f[1])) continue;
    const key = f[0].trim().replace(/^0+(?=\d)/, "");
    const row = key ? byKey.get(key) : null;
    if (row) withCv.add(row);
    jobs.push({ tool: "career-ops", date: row?.date || f[4], company: row?.company || fromFile(f[1]), role: row?.role || "",
      sent: !!row && SENT_RE.test(row.status || ""), tracked: !!row, cv: pdfInside(dir, f[1]) });
  }
  for (const r of rows) if (!withCv.has(r) && SENT_RE.test(r.status || "")) jobs.push({ tool: "career-ops", date: r.date, company: r.company, role: r.role, sent: true, cv: null });
  return jobs;
}

export async function syncAppliedJobs({ outDir, aioDir, opsDir, parseCsv }) {
  const jobs = [];
  if (fs.existsSync(aioDir)) jobs.push(...aioJobs(aioDir, parseCsv));
  if (fs.existsSync(opsDir)) jobs.push(...await opsJobs(opsDir).catch((e) => { console.error("applied-jobs (career-ops):", e.message); return []; }));
  // Sources that belong to a tracker row first, so a copy of the same CV attached to a row gets the row's name.
  jobs.sort((a, b) => (b.tracked ?? true) - (a.tracked ?? true));

  fs.mkdirSync(outDir, { recursive: true });
  const ledgerFile = path.join(outDir, ".copied.json");
  let ledger = {}; try { ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) || {}; } catch {}
  for (const k of Object.keys(ledger)) if (!ledger[k]?.hash) delete ledger[k]; // entries from the earlier format
  const missing = [];
  let changed = false;
  const taken = new Set(Object.values(ledger).map((e) => e.file));
  const freeName = (name) => { let n = name, i = 2; while (taken.has(n) || fs.existsSync(path.join(outDir, n))) n = name.replace(/\.pdf$/, `_${i++}.pdf`); return n; };

  for (const job of jobs) {
    if (!job.cv) { if (job.sent) missing.push({ tool: job.tool, company: job.company, role: job.role, date: job.date }); continue; }
    const st = fs.statSync(job.cv);
    const want = fileNameFor(job);
    let e = ledger[job.cv];
    if (!e) {
      const hash = hashOf(job.cv);
      // The same CV file content already copied from another path. Two cases:
      // - a one-off CV (no tracker row) and the copy of it attached to its job's row are one application:
      //   copy it once, under the tracked row's name;
      // - one CV sent to two companies is two applications, each tracked: each gets its own copy.
      const prevKey = Object.keys(ledger).find((k) => ledger[k].hash === hash && ledger[k].file && (job.tracked === false || !ledger[k].tracked));
      if (prevKey) {
        const prev = ledger[prevKey];
        ledger[job.cv] = { dup: true, hash };
        if (job.tracked !== false && !prev.frozen && !prev.deleted) { ledger[job.cv] = prev; ledger[prevKey] = { dup: true, hash }; e = prev; }
        changed = true;
        if (!e) continue;
      }
    }
    if (e) e.tracked = job.tracked !== false;
    if (!e) {
      const hash = hashOf(job.cv);
      const file = freeName(want);
      fs.copyFileSync(job.cv, path.join(outDir, file));
      taken.add(file);
      ledger[job.cv] = { file, hash, mtime: st.mtimeMs, tracked: job.tracked !== false, frozen: job.sent, at: new Date().toISOString() };
      changed = true;
      continue;
    }
    if (e.dup || e.deleted || e.frozen) continue; // frozen: it was sent, so the copy never changes again
    const dest = path.join(outDir, e.file);
    if (!fs.existsSync(dest)) { e.deleted = true; changed = true; continue; } // you deleted it: leave it gone
    if (st.mtimeMs !== e.mtime) { // re-tailored before you applied: refresh the copy
      const hash = hashOf(job.cv);
      if (hash !== e.hash) { fs.copyFileSync(job.cv, dest); e.hash = hash; e.updated = new Date().toISOString(); }
      e.mtime = st.mtimeMs; changed = true;
    }
    if (e.file.replace(/_\d+\.pdf$/, ".pdf") !== want) { // a better name, e.g. once the job has a tracker row
      taken.delete(e.file);
      const file = freeName(want);
      fs.renameSync(dest, path.join(outDir, file));
      taken.add(file); e.file = file; changed = true;
    }
    if (job.sent) { e.frozen = true; changed = true; }
  }
  if (changed) fs.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2));
  const files = fs.readdirSync(outDir).filter((f) => f.toLowerCase().endsWith(".pdf")).length;
  return { dir: outDir, files, missing };
}
