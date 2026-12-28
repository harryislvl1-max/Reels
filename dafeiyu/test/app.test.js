// The whole program, from the first start to the second.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fakeClaude, fakeOllama, fakeWeChat, until } from "./fakes.js";

test("the free brain, from choosing it to the first answer", async (t) => {
  const wechat = await fakeWeChat(), free = await fakeOllama();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fish-")), settings = path.join(dir, "settings.json");
  fs.writeFileSync(settings, '{"model": "", "dailyBudget": 3}');
  const port = Number(new URL(free.url).port); free.close(); // installed, but not started yet
  const p = spawn(process.execPath, [new URL("../wechat/main.js", import.meta.url).pathname], { env: { PATH: process.env.PATH, HOME: dir, DAFEIYU_DATA: path.join(dir, "data"), DAFEIYU_SETTINGS: settings, DAFEIYU_WECHAT: wechat.url, DAFEIYU_OLLAMA: free.url } });
  p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d));
  let ollama; t.after(() => { p.kill("SIGKILL"); wechat.close(); ollama?.close(); });
  const sees = (text) => until(() => p.out.includes(text)).catch(() => assert.fail(`never saw "${text}" in:\n${p.out}`));

  await sees("Type 1 or 2"); p.stdin.write("1\n"); await sees("Scan this with WeChat");
  wechat.qr.push({ status: "confirmed", bot_token: "tok", ilink_bot_id: "bot", baseurl: wechat.url, ilink_user_id: "owner@im.wechat" });
  await sees("What should 大肥鱼 think with?"); await sees("Type 1, 2 or 3"); p.stdin.write("9\n"); await until(() => p.out.split("Type 1, 2 or 3").length === 3);
  p.stdin.write("1\n"); await sees("Press Enter when Ollama is running"); p.stdin.write("\n"); await sees("not answering yet");
  ollama = await fakeOllama({ port }); p.stdin.write("\n"); await sees("Downloaded."); await sees("is awake");
  const { model, dailyBudget } = JSON.parse(fs.readFileSync(settings, "utf8")); assert.match(model, /^qwen3\.5:/); assert.equal(dailyBudget, 3);
  ollama.answers.push({ say: ["咋了"] }); wechat.write("今天好累啊"); await until(() => wechat.sent.length === 1);
  assert.equal(wechat.sent[0].text, "咋了"); await sees("1 sent. Today: 1 answers.");
  assert.ok(!/key/i.test(p.out.split("Type 1, 2 or 3").at(-1)), "never asks for a key");
});

test("key, scan, PIN, chat, stop, start again", async (t) => {
  const wechat = await fakeWeChat(), claude = await fakeClaude();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fish-"));
  const env = { PATH: process.env.PATH, HOME: dir, DAFEIYU_DATA: path.join(dir, "data"), DAFEIYU_SETTINGS: path.join(dir, "settings.json"), DAFEIYU_WECHAT: wechat.url, ANTHROPIC_BASE_URL: claude.url };
  const running = [];
  t.after(() => { running.forEach((p) => p.kill("SIGKILL")); wechat.close(); claude.close(); });
  const start = () => {
    const p = spawn(process.execPath, [new URL("../wechat/main.js", import.meta.url).pathname], { env });
    p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d));
    p.ended = new Promise((r) => p.on("exit", r)); running.push(p);
    return p;
  };
  const p = start();
  const sees = (text) => until(() => p.out.includes(text)).catch(() => assert.fail(`never saw "${text}" in:\n${p.out}`));

  await sees("Type 1 or 2"); p.stdin.write("1\n");
  await sees("Scan this with WeChat");
  assert.match(fs.readFileSync(path.join(dir, "data", "scan-me.html"), "utf8"), /<svg/);
  wechat.qr.push({ status: "expired" });
  await until(() => wechat.codes === 2);
  wechat.qr.push({ status: "scaned" }, { status: "need_verifycode" });
  await sees("Number shown on your phone"); p.stdin.write("12\n");
  await until(() => wechat.pins.includes("12"));
  wechat.qr.push({ status: "need_verifycode" }); await sees("did not match"); p.stdin.write("34\n");
  await until(() => wechat.pins.includes("34"));
  wechat.qr.push({ status: "confirmed", bot_token: "tok", ilink_bot_id: "bot", baseurl: wechat.url, ilink_user_id: "owner@im.wechat" });
  await sees("Type 1, 2 or 3"); p.stdin.write("3\n");
  await sees("needs a Claude API key"); await sees("Claude API key: ");
  p.stdin.write("sk-wrong\n"); await sees("did not accept");
  p.stdin.write("sk-good\n"); await sees("is awake");

  claude.answers.push({ say: ["咋了"] });
  wechat.write("今天好累啊");
  await until(() => wechat.sent.length === 1);
  assert.equal(wechat.sent[0].text, "咋了");
  assert.equal(wechat.requests.findLast((r) => r.path === "sendmessage").headers.authorization, "Bearer tok");
  await sees("1 sent. Today: 1 answers, about 0.9 US cents.");
  assert.ok(!p.out.includes("今天好累啊") && !p.out.includes("sk-good\n\n"), "the window does not show the chat");

  p.kill("SIGINT");
  assert.equal(await p.ended, 0);
  assert.ok(wechat.requests.some((r) => r.path === "msg/notifystop"));
  if (process.platform !== "win32") {
    for (const f of fs.readdirSync(path.join(dir, "data"))) if (f !== "scan-me.html") assert.equal(fs.statSync(path.join(dir, "data", f)).mode & 0o077, 0, `${f} is private`);
  }

  wechat.write("晚安");
  const again = start();
  await until(() => wechat.sent.length === 2).catch(() => assert.fail(again.out));
  assert.equal(wechat.codes, 2, "no second scan");
  assert.match(claude.requests.at(-1).body.messages.at(-1).content.at?.(-1).text ?? claude.requests.at(-1).body.messages.at(-1).content, /晚安/);
  again.kill("SIGTERM"); assert.equal(await again.ended, 0);
});
