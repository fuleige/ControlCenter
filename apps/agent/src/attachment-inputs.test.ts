import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AttachmentDescriptor } from "@controller-center/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { cleanupAttachmentCache, prepareAttachmentInputs } from "./attachment-inputs.js";

const content = "attachment regression fixture";
const attachment: AttachmentDescriptor = {
  id: "fixture-id",
  name: "项目记录.txt",
  mediaType: "text/plain",
  size: Buffer.byteLength(content),
  sha256: createHash("sha256").update(content).digest("hex"),
  downloadToken: "test-token",
};
const directories: string[] = [];

function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "controller-center-attachment-input-"));
  directories.push(directory);
  return { directory, filePath: path.join(directory, `${attachment.id}-${attachment.name}`) };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

it("gives the model a readable path for a document and keeps native image and audio inputs", async () => {
  const { directory, filePath } = fixture();
  const picture = { ...attachment, id: "photo-id", name: "photo.png", mediaType: "image/png" };
  const audio = { ...attachment, id: "audio-id", name: "audio.wav", mediaType: "audio/wav" };
  const download = vi.fn(async () => new Response(content));
  const inputs = await prepareAttachmentInputs(directory, download, [attachment, picture, audio]);
  expect(inputs).toEqual([
    { type: "localImage", path: path.join(directory, "photo-id-photo.png") },
    { type: "localAudio", path: path.join(directory, "audio-id-audio.wav") },
    { type: "text", text: expect.stringContaining(`${JSON.stringify(attachment.name)} → ${JSON.stringify(filePath)}`), text_elements: [] },
  ]);
  expect(readFileSync(filePath, "utf8")).toBe(content);
});

it("restores a removed cache file on follow-up and reuses it while it is valid", async () => {
  const { directory, filePath } = fixture();
  const download = vi.fn(async () => new Response(content));
  await prepareAttachmentInputs(directory, download, [attachment]);
  unlinkSync(filePath);
  const recovered = await prepareAttachmentInputs(directory, download, [], [attachment]);
  expect(recovered).toMatchObject([{ type: "text", text: expect.stringContaining(JSON.stringify(filePath)) }]);
  expect(readFileSync(filePath, "utf8")).toBe(content);
  expect(await prepareAttachmentInputs(directory, download, [], [attachment])).toEqual(recovered);
  expect(download).toHaveBeenCalledTimes(2);
});

it("reports an unavailable prior file while still rejecting failure to retrieve a new attachment", async () => {
  const { directory, filePath } = fixture();
  const download = vi.fn(async () => new Response(null, { status: 404 }));
  const prior = await prepareAttachmentInputs(directory, download, [], [attachment]);
  expect(prior).toMatchObject([{ type: "text", text: expect.stringContaining(`本轮暂时无法取回的历史附件：${JSON.stringify(attachment.name)}`) }]);
  expect(JSON.stringify(prior)).not.toContain(filePath);
  await expect(prepareAttachmentInputs(directory, download, [attachment])).rejects.toThrow("无法下载附件 项目记录.txt (404)");
});

it("cleans cached files based on their modification time and the configured retention days", () => {
  const { directory } = fixture();
  const now = Date.now();
  const files = [2, 29, 31].map((ageInDays) => {
    const file = path.join(directory, `attachment-${ageInDays}.txt`);
    writeFileSync(file, content);
    utimesSync(file, new Date(now), new Date(now - ageInDays * 24 * 60 * 60 * 1000));
    return file;
  });

  cleanupAttachmentCache(directory, 30);
  expect(files.map((file) => existsSync(file))).toEqual([true, true, false]);
  cleanupAttachmentCache(directory, 7);
  expect(files.map((file) => existsSync(file))).toEqual([true, false, false]);
});
