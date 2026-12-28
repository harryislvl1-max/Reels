import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Bot, LoggedOut } from "../wechat/bot.js";
import { openStore } from "../wechat/store.js";
import { TestAccount, openMailbox, readMail } from "../wechat/testaccount.js";
import { parseReply } from "../brain.js";
import { fakeOfficial, freePort, hasFlask, runMailbox, sleep, until } from "./fakes.js";

const CODE = fs.readFileSync(new URL("../wechat/mailbox.py", import.meta.url), "utf8");
const TOKEN = "word123", KEY = "key456";
const code = CODE.replace("__TOKEN__", TOKEN).replace("__KEY__", KEY);
const options = { skip: !hasFlask && "needs Python with Flask" };

async function setup(t, { answers = [], account: more = {}, ...rest } = {}) {
  const wechat = await fakeOfficial(), box = await runMailbox(code, await freePort());
  const address = `${box.url}/wx`;
  const store = openStore(fs.mkdtempSync(path.join(os.tmpdir(), "fish-")));
  const account = { type: "test", appId: "wx1", secret: "s1", mailbox: box.url, key: KEY, userId: "oMe", remindedAt: Date.now(), ...more };
  const lines = [], saved = [];
  const think = async () => ({ reply: parseReply(answers.shift() ?? { say: ["嗯"] }), cost: 0 });
  const link = new TestAccount(account, { api: wechat.url, pace: 0.02, save: (a) => saved.push({ ...a }) });
  const bot = new Bot({ link, think, store, settings: () => ({}), owner: "oMe", say: (l) => lines.push(l), pace: 0.02, ...rest });
  const stop = new AbortController();
  const done = bot.run(stop.signal).then(() => "stopped", (e) => e);
  t.after(async () => { stop.abort(); await done; wechat.close(); await box.close(); });
  return { wechat, box, address, store, lines, saved, done, say: (text) => wechat.say(address, TOKEN, text), texts: () => wechat.sent.map((m) => m.text) };
}

test("the mailbox lets in WeChat and the PC, and nobody else", options, async (t) => {
  const wechat = await fakeOfficial(), port = await freePort(); let box = await runMailbox(code, port);
  t.after(async () => { wechat.close(); await box.close(); });
  const at = `${box.url}/wx`, mine = { mailbox: box.url, key: KEY };
  assert.equal((await openMailbox(mine)).checked, 0);
  const hello = await wechat.call(at, TOKEN, undefined, { echostr: "5837" }); assert.equal(await hello.text(), "5837");
  assert.ok((await openMailbox(mine)).checked > Date.now() - 5000);
  for (const bad of [await wechat.call(at, "wrong", undefined, { echostr: "1" }), await wechat.call(at, "wrong", "<xml/>"), await fetch(at), await wechat.call(at, TOKEN, "<xml/>", { signature: "é" })]) assert.equal(bad.status, 403);
  await assert.rejects(openMailbox({ ...mine, key: "nope" }), (e) => e.status === 403);
  await Promise.all(Array.from({ length: 60 }, (_, i) => wechat.call(at, TOKEN, `<xml><Content>第${i}</Content></xml>`)));
  const first = (await openMailbox(mine)).mail; assert.equal(first.length, 50); assert.ok(first[0].xml.includes("第"));
  assert.equal(new Set(first.map((m) => m.n)).size, 50); assert.deepEqual(first.map((m) => m.n), first.map((m) => m.n).sort((a, b) => a - b));
  await box.close(); box = await runMailbox(code, port, box.dir); // PythonAnywhere restarts things
  assert.equal((await openMailbox(mine)).mail.length, 50, "nothing is lost before the PC has it");
  const rest = (await openMailbox(mine, first.at(-1).n)).mail; assert.equal(rest.length, 10);
  assert.equal((await openMailbox(mine, rest.at(-1).n)).mail.length, 0); assert.equal((await openMailbox(mine)).mail.length, 0, "and gone afterwards");
});

test("messages of every kind are readable", () => {
  const xml = (type, inner) => `<xml><FromUserName><![CDATA[o1]]></FromUserName><CreateTime>1766900000</CreateTime><MsgType><![CDATA[${type}]]></MsgType>${inner}<MsgId>7</MsgId></xml>`;
  const says = (type, inner) => readMail(xml(type, inner)).text;
  assert.deepEqual(readMail(xml("text", "<Content><![CDATA[<b>1 < 2 & 3</b>\n[捂脸]]]></Content>")), { id: "7", from: "o1", at: 1766900000000, text: "<b>1 < 2 & 3</b>\n[捂脸]" });
  assert.equal(says("image", "<PicUrl><![CDATA[http://x]]></PicUrl>"), "[图片]");
  assert.equal(says("voice", "<Recognition><![CDATA[到家了]]></Recognition>"), "[语音] 到家了"); assert.equal(says("voice", ""), "[语音]");
  assert.equal(says("location", "<Label><![CDATA[食堂]]></Label>"), "[位置] 食堂"); assert.equal(says("link", "<Title><![CDATA[好笑]]></Title>"), "[链接] 好笑");
  assert.equal(says("text", "<Content><![CDATA[【收到不支持的消息类型，暂无法显示】]]></Content>"), "[表情包]");
  assert.equal(says("event", "<Event><![CDATA[unsubscribe]]></Event>"), "");
});

test("a chat, with four bubbles at most and typing in between", options, async (t) => {
  const s = await setup(t, { answers: [{ say: ["一", "二", "三", "四", "五"] }] });
  await s.say("在吗"); await until(() => s.texts().length === 4);
  assert.deepEqual(s.texts(), ["一", "二", "三", "四 五"]);
  assert.ok(s.wechat.raw[0].includes("一"), "characters go out as they are");
  await until(() => s.wechat.typing.at(-1) === "CancelTyping"); assert.equal(s.wechat.typing[0], "Typing"); assert.equal(s.wechat.tokens, 1);
});

test("WeChat repeating itself is heard once", options, async (t) => {
  const s = await setup(t); s.wechat.allowed = 5;
  const again = s.wechat.xml("text", "<Content><![CDATA[在吗]]></Content>"); for (let i = 0; i < 3; i++) await s.wechat.call(s.address, TOKEN, again);
  await until(() => s.texts().length === 1); await sleep(200);
  assert.deepEqual(s.store.log.map((m) => m.text), ["在吗", "嗯"]);
});

test("an expired token is replaced, a dropped connection tried again, nothing sent twice", options, async (t) => {
  const s = await setup(t, { answers: [{ say: ["一"] }, { say: ["二"] }] });
  await s.say("a"); await until(() => s.texts().length === 1); s.wechat.tokens = 7; // made invalid elsewhere
  s.wechat.replies.push("cut"); await s.say("b"); await until(() => s.texts().length === 2); await sleep(150);
  assert.deepEqual(s.texts(), ["一", "二"]);
});

test("over the limit it stops, and goes on with your next message", options, async (t) => {
  const s = await setup(t, { answers: [{ say: ["一", "二", "三"] }, { say: ["好"] }] });
  await s.wechat.call(s.address, TOKEN, s.wechat.xml("text", "<Content><![CDATA[a]]></Content>")); s.wechat.allowed = 1;
  await until(() => s.lines.some((l) => /45047/.test(l))); assert.deepEqual(s.texts(), ["一"]);
  await s.say("b"); await until(() => s.texts().length === 2); assert.deepEqual(s.texts(), ["一", "好"]);
});

test("what you wrote while the mailbox was out of reach arrives later", options, async (t) => {
  const wechat = await fakeOfficial(), port = await freePort(); let box = await runMailbox(code, port); const dir = box.dir;
  await wechat.say(`${box.url}/wx`, TOKEN, "晚安"); await box.close();
  const store = openStore(fs.mkdtempSync(path.join(os.tmpdir(), "fish-"))), lines = [];
  const link = new TestAccount({ appId: "wx1", secret: "s1", mailbox: box.url, key: KEY, remindedAt: Date.now() }, { api: wechat.url, pace: 0.01 });
  const bot = new Bot({ link, think: async () => ({ reply: parseReply({ say: ["早"] }), cost: 0 }), store, settings: () => ({}), owner: "oMe", say: (l) => lines.push(l), pace: 0.01 });
  const stop = new AbortController(), done = bot.run(stop.signal); t.after(async () => { stop.abort(); await done; wechat.close(); await box.close(); });
  await until(() => lines.some((l) => /Cannot reach WeChat/.test(l))); box = await runMailbox(code, port, dir);
  await until(() => wechat.sent.length === 1); assert.equal(wechat.sent[0].text, "早"); assert.ok(lines.includes("WeChat is back."));
});

test("a changed appsecret asks for a new setup", options, async (t) => {
  const s = await setup(t); s.wechat.secret = "changed"; await s.say("a");
  assert.ok((await s.done) instanceof LoggedOut);
});

test("once a month it reminds you of the click on PythonAnywhere", options, async (t) => {
  const s = await setup(t, { account: { remindedAt: Date.now() - 25 * 864e5 } });
  await s.say("a"); await until(() => s.texts().length === 2); assert.match(s.texts()[1], /Run until 1 month from today/);
  assert.ok(s.saved[0].remindedAt > Date.now() - 5000); await s.say("b"); await until(() => s.texts().length === 3); await sleep(150); assert.equal(s.texts().length, 3);
});
