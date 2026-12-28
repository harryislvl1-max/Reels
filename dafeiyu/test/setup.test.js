// The guided setup of a test account inside the whole program, mistakes included.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fakeOfficial, fakeOllama, freePort, hasFlask, runMailbox, sleep, until } from "./fakes.js";

test("from nothing to the first answer, closed half way once", { skip: !hasFlask && "needs Python with Flask" }, async (t) => {
  const wechat = await fakeOfficial({ appId: "wx1234", secret: "abcd" }), ollama = await fakeOllama({ models: ["qwen3.5:9b", "qwen3.5:4b"] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fish-")), data = path.join(dir, "data"), port = await freePort(), address = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: dir, DAFEIYU_DATA: data, DAFEIYU_SETTINGS: path.join(dir, "settings.json"), DAFEIYU_WECHAT_API: wechat.url, DAFEIYU_MAILBOX: address, DAFEIYU_OLLAMA: ollama.url };
  let p, box; const running = [];
  t.after(async () => { running.forEach((x) => x.kill("SIGKILL")); wechat.close(); ollama.close(); await box?.close(); });
  const start = () => {
    p = spawn(process.execPath, [new URL("../wechat/main.js", import.meta.url).pathname], { env }); running.push(p);
    p.out = ""; p.stdout.on("data", (d) => (p.out += d)); p.stderr.on("data", (d) => (p.out += d)); p.ended = new Promise((r) => p.on("exit", r));
  };
  let read = 0; // each sees() looks only at what came after the last one
  const sees = async (text) => { await until(() => p.out.indexOf(text, read) >= 0).catch(() => assert.fail(`never saw "${text}" in:\n${p.out.slice(read)}`)); read = p.out.indexOf(text, read) + text.length; };
  const type = (text) => p.stdin.write(text + "\n");

  start();
  await sees("Type 1 or 2"); type("x"); await sees("Type 1 or 2"); type("2");
  await sees("Step 1 of 4"); await sees("sandbox?t=sandbox/login"); await sees("appID: "); type(" wx1234 "); await sees("appsecret: "); type("wrong"); await sees("does not know that pair");
  await sees("appID: "); type("wx1234"); await sees("appsecret: "); type("abcd"); await sees("Done.");
  await sees("Step 2 of 4"); await sees("Your username there: "); type("not a name"); await sees("Your username there: "); type("Harry01");
  await sees("https://www.pythonanywhere.com/user/harry01/webapps/"); await sees("web app is there");

  // closed here, started again: it goes on where it was, with the same secrets
  const secrets = fs.readFileSync(path.join(data, "flask_app.py"), "utf8"); p.kill("SIGKILL"); await p.ended; read = 0; start();
  await sees("Type 1 or 2"); type("2"); await sees("Step 1 of 4"); await sees("Done."); await sees("Step 2 of 4"); await sees("web app is there"); type("");
  assert.equal(fs.readFileSync(path.join(data, "flask_app.py"), "utf8"), secrets); assert.ok(!/__(TOKEN|KEY)__/.test(secrets));
  await sees("mysite/flask_app.py?edit"); await sees("after saving"); type(""); await sees("after reloading"); type("");
  await sees("does not answer"); await sees("check again"); box = await runMailbox(secrets.replace(/KEY = ".*"/, 'KEY = "older"'), port); type("");
  await sees("text of an earlier try"); await box.close(); box = await runMailbox('from flask import Flask\napp = Flask(__name__)\n', port); await sees("check again"); type("");
  await sees("not at http"); await box.close(); box = await runMailbox(secrets, port); await sees("check again"); type(""); await sees("The mailbox works");

  await sees("Step 3 of 4"); await sees(`URL    ${address}/wx`); await sees("Token  "); const token = p.out.slice(read).match(/^\w+/)[0];
  await sees("Then press Enter here. "); type(""); await sees("has not reached the mailbox yet"); assert.equal((await wechat.call(`${address}/wx`, "typo", undefined, { echostr: "9" })).status, 403);
  await sees("after trying again"); type(""); await sees("has not reached"); assert.equal(await (await wechat.call(`${address}/wx`, token, undefined, { echostr: "9" })).text(), "9"); await sees("after trying again"); type("");
  await sees("WeChat found the mailbox"); await sees("Step 4 of 4"); await wechat.follow(`${address}/wx`, token); await sees("It just said hello");
  assert.deepEqual(wechat.sent, [{ to: "oMe", text: "来了来了" }, { to: "oMe", text: "今天咋样" }]);
  assert.ok(!fs.existsSync(path.join(data, "setup.json"))); assert.equal(fs.statSync(path.join(data, "wechat-login.json")).mode & 0o077, 0);

  await sees("What should 大肥鱼 think with?"); type("1"); await sees("is awake");
  ollama.answers.push({ say: ["还行", "你呢"] }); await wechat.say(`${address}/wx`, token, "累死了"); await until(() => wechat.sent.length === 4, 20_000);
  assert.deepEqual(wechat.sent.slice(2).map((m) => m.text), ["还行", "你呢"]);
  assert.match(ollama.asked.at(-1).messages.map((m) => m.content).join("\n"), /来了来了[\s\S]*累死了/, "it knows what it said first");
  p.kill("SIGINT"); assert.equal(await p.ended, 0);

  await wechat.say(`${address}/wx`, token, "晚安"); read = 0; start(); await sees("is awake"); await until(() => wechat.sent.length === 5, 20_000); assert.ok(!/Step 1/.test(p.out));
  p.kill("SIGINT"); await p.ended;
});
