import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import multer from "multer";
import {
  checkedUpload,
  contentMatchesExtension,
  IMAGE_EXTENSIONS,
  safeExtension,
  UploadRejectedError,
} from "./uploadSafety";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const HTML = Buffer.from("<html><script>alert(document.cookie)</script></html>");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.alloc(8)]);
const PDF = Buffer.from("%PDF-1.7\n%âãÏÓ\n");

test("safeExtension keeps an allowed extension, lowercased", () => {
  assert.equal(safeExtension("Photo.JPG", "image/jpeg", IMAGE_EXTENSIONS), ".jpg");
  assert.equal(safeExtension("scan.heic", "application/octet-stream", IMAGE_EXTENSIONS), ".heic");
});

test("safeExtension falls back to the mime type when the name has no allowed extension", () => {
  assert.equal(safeExtension("blob", "image/png", IMAGE_EXTENSIONS), ".png");
  assert.equal(safeExtension("evil.html", "image/png", IMAGE_EXTENSIONS), ".png");
});

test("safeExtension refuses names and mime types outside the list", () => {
  assert.equal(safeExtension("evil.html", "application/octet-stream", IMAGE_EXTENSIONS), null);
  assert.equal(safeExtension("evil.svg", "image/svg+xml", IMAGE_EXTENSIONS), null);
  assert.equal(safeExtension("run.php", "text/html", IMAGE_EXTENSIONS), null);
  assert.equal(safeExtension("clip.mp4", "video/mp4", IMAGE_EXTENSIONS), null);
});

test("contentMatchesExtension accepts real files and refuses disguised ones", () => {
  assert.equal(contentMatchesExtension(PNG, ".png"), true);
  assert.equal(contentMatchesExtension(JPEG, ".jpg"), true);
  assert.equal(contentMatchesExtension(JPEG, ".jpeg"), true);
  assert.equal(contentMatchesExtension(MP4, ".mp4"), true);
  assert.equal(contentMatchesExtension(MP4, ".heic"), true);
  assert.equal(contentMatchesExtension(PDF, ".pdf"), true);

  assert.equal(contentMatchesExtension(HTML, ".png"), false);
  assert.equal(contentMatchesExtension(HTML, ".jpg"), false);
  assert.equal(contentMatchesExtension(JPEG, ".png"), false);
  assert.equal(contentMatchesExtension(PNG, ".pdf"), false);
  assert.equal(contentMatchesExtension(Buffer.alloc(0), ".png"), false);
  assert.equal(contentMatchesExtension(PNG, ".html"), false);
});

async function withUploadServer(run: (url: string, dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-safety-"));
  const uploader = checkedUpload(multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, dir),
      filename: (_req, file, cb) => cb(null, `f_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${safeExtension(file.originalname, file.mimetype, IMAGE_EXTENSIONS) ?? ""}`),
    }),
    fileFilter: (_req, file, cb) => {
      if (safeExtension(file.originalname, file.mimetype, IMAGE_EXTENSIONS)) cb(null, true);
      else cb(new UploadRejectedError("Images only."));
    },
  }));
  const app = express();
  app.post("/one", uploader.single("file"), (req, res) => { res.json({ name: req.file?.filename }); });
  app.post("/many", uploader.array("files", 3), (req, res) => { res.json({ count: (req.files as unknown[]).length }); });
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err instanceof UploadRejectedError ? 400 : 500).json({ message: err.message });
  });
  const server = app.listen(0);
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, dir);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const formWith = (field: string, files: { bytes: Buffer; name: string; type: string }[]) => {
  const form = new FormData();
  for (const f of files) form.append(field, new Blob([new Uint8Array(f.bytes)], { type: f.type }), f.name);
  return form;
};

test("a real image uploads and is saved under a safe, lowercase extension", async () => {
  await withUploadServer(async (url, dir) => {
    const res = await fetch(`${url}/one`, { method: "POST", body: formWith("file", [{ bytes: PNG, name: "Logo.PNG", type: "image/png" }]) });
    assert.equal(res.status, 200);
    const { name } = await res.json() as { name: string };
    assert.match(name, /\.png$/);
    assert.deepEqual(fs.readdirSync(dir), [name]);
  });
});

test("an HTML file is refused whatever name or mime type it is sent with, and nothing stays on disk", async () => {
  await withUploadServer(async (url, dir) => {
    for (const [name, type] of [["evil.html", "application/octet-stream"], ["evil.png", "image/png"], ["evil", "image/jpeg"]]) {
      const res = await fetch(`${url}/one`, { method: "POST", body: formWith("file", [{ bytes: HTML, name, type }]) });
      assert.equal(res.status, 400, `${name} (${type})`);
    }
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});

test("one bad file in a batch removes the whole batch", async () => {
  await withUploadServer(async (url, dir) => {
    const res = await fetch(`${url}/many`, {
      method: "POST",
      body: formWith("files", [
        { bytes: JPEG, name: "a.jpg", type: "image/jpeg" },
        { bytes: HTML, name: "b.jpg", type: "image/jpeg" },
      ]),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});
