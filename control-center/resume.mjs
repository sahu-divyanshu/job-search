// Resume upload: keeps the candidate's current resume in control-center/profile/resume/ (personal data,
// gitignored) with a plain-text copy that Claude can read cheaply. No dependencies: the text of a .docx is
// read straight out of its zip; a PDF's with pdftotext when it is installed (otherwise Claude reads the PDF).
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const RESUME_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
};
export const RESUME_MAX = 10 * 1024 * 1024;

// The entries of a zip file whose names match `re`, as name → Buffer. Enough of the format for Word files.
function zipEntries(buf, re) {
  const out = new Map();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return out;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), local = buf.readUInt32LE(p + 42);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (!re.test(name) || local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, zlib.inflateRawSync(data, { maxOutputLength: 50e6 }));
  }
  return out;
}

// Plain text of a Word .docx: headers first (contact details often live there), then the body, then footers.
export function docxText(buf) {
  try {
    const parts = zipEntries(buf, /^word\/(document|header\d*|footer\d*)\.xml$/);
    if (!parts.has("word/document.xml")) return null;
    const rank = (n) => (/header/.test(n) ? 0 : /document/.test(n) ? 1 : 2);
    const ent = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    const toText = (xml) => xml
      .replace(/<w:tab\/>/g, "\t").replace(/<w:br\b[^>]*\/>|<\/w:p>/g, "\n").replace(/<[^>]+>/g, "")
      .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
        if (e[0] !== "#") return ent[e] ?? m;
        const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
      });
    return [...parts.keys()].sort((a, b) => rank(a) - rank(b)).map((n) => toText(parts.get(n).toString("utf8")))
      .join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  } catch { return null; }
}

const pdfText = (file) => new Promise((resolve) => {
  execFile("pdftotext", ["-layout", file, "-"], { maxBuffer: 2e7, timeout: 30000 }, (err, out) => resolve(err ? null : out));
});

export function createResumeStore({ dir, backups }) {
  const META = path.join(dir, "meta.json");
  const meta = () => {
    try { const m = JSON.parse(fs.readFileSync(META, "utf8")); return fs.existsSync(path.join(dir, m.file)) ? m : null; } catch { return null; }
  };

  async function save(buf, originalName) {
    const name = path.basename(String(originalName || "")).replace(/[^\w .()-]/g, "_").slice(-120) || "resume";
    const ext = (name.match(/\.(\w+)$/) || [])[1]?.toLowerCase();
    if (ext === "doc") throw new Error("Older Word files (.doc) can't be read. In Word, use File › Save As and pick .docx or PDF, then upload that.");
    if (!RESUME_TYPES[ext]) throw new Error("Upload a PDF, a Word file (.docx) or a text file");
    if (!buf.length) throw new Error("That file is empty");
    if (buf.length > RESUME_MAX) throw new Error("That file is over 10 MB");
    let text = null;
    if (ext === "pdf" && buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("That file isn't a readable PDF");
    if (ext === "docx") {
      if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error("That file isn't a readable Word .docx file");
      text = docxText(buf);
      if (text == null) throw new Error("Couldn't read that Word file. Try saving it as PDF and uploading that.");
    }
    if (ext === "txt" || ext === "md") {
      text = buf.toString("utf8");
      if (text.includes("\0")) throw new Error("That doesn't look like a text file");
    }

    // The previous resume moves to profile/backups (last 5 kept), so a replaced resume isn't lost.
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
      fs.mkdirSync(backups, { recursive: true });
      fs.renameSync(dir, path.join(backups, `resume-${new Date().toISOString().replace(/[:.]/g, "-")}`));
      for (const old of fs.readdirSync(backups).filter((f) => f.startsWith("resume-")).sort().slice(0, -5)) fs.rmSync(path.join(backups, old), { recursive: true, force: true });
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = `resume.${ext}`;
    fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
    if (ext === "pdf") text = await pdfText(path.join(dir, file));
    const words = text ? (text.match(/\S+/g) || []).length : 0;
    // A text copy only for PDF/Word, and only when it has real content (a scanned PDF has none: Claude reads the pages).
    const textFile = (ext === "pdf" || ext === "docx") && words >= 30 ? "resume.text.txt" : null;
    if (textFile) fs.writeFileSync(path.join(dir, textFile), text, { mode: 0o600 });
    const m = { name, file, textFile, ext, size: buf.length, words, uploadedAt: new Date().toISOString() };
    fs.writeFileSync(META, JSON.stringify(m, null, 2), { mode: 0o600 });
    return m;
  }

  return { meta, save, path: (f) => path.join(dir, f) };
}
