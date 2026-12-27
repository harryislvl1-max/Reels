import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Bot, LoggedOut } from "../wechat/bot.js";
import { ClaudeTrouble } from "../wechat/claude.js";
import { ILink } from "../wechat/ilink.js";
import { openStore, readText } from "../wechat/store.js";
import { parseReply, toTurns } from "../brain.js";
import { OWNER, fakeWeChat, sleep, until } from "./fakes.js";

/** A running bot on a fake WeChat, 50 times faster than a person. */
async function setup(t, { answers = [], prepare, ...options } = {}) {
  const wechat = options.wechat ?? (await fakeWeChat());
  const dir = options.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "fish-"));
  const store = openStore(dir);
  prepare?.(store, wechat);
  const asked = [];
  const lines = [];
  const think = async ({ log, notes, signal }) => {
    asked.push({ turns: toTurns(log), notes });
    const a = answers.shift() ?? { say: ["嗯"] };
    if (a.ms) await sleep(a.ms);
    signal.throwIfAborted();
    if (a instanceof Error) throw a;
    return { reply: a.stopped ? null : parseReply(a), cost: a.cost ?? 0.01, stopped: a.stopped };
  };
  const bot = new Bot({ link: new ILink({ baseUrl: wechat.url, token: "secret" }), think, store, settings: () => ({}), owner: OWNER, say: (l) => lines.push(l), pace: 0.02, ...options });
  const stop = new AbortController();
  const done = bot.run(stop.signal).then(() => "stopped", (e) => e);
  const end = async () => (stop.abort(), await done);
  t.after(async () => { await end(); wechat.close(); });
  return { wechat, dir, store, bot, asked, lines, end, done, texts: () => wechat.sent.map((m) => m.text) };
}

test("several messages get one answer, bubble by bubble", async (t) => {
  const s = await setup(t, { answers: [{ say: ["咋了", "又加班？"], remember: ["对方老加班"] }] });
  s.wechat.write("今天"); await sleep(20); s.wechat.write("好累啊");
  await until(() => s.texts().length === 2);
  assert.deepEqual(s.texts(), ["咋了", "又加班？"]);
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0].turns.at(-1).content, /今天\n好累啊$/);
  assert.ok(s.wechat.sent.every((m) => m.to === OWNER && m.token === "ctx-2"), "uses the latest token");
  await until(() => s.wechat.typing.at(-1) === 2);
  assert.equal(s.wechat.typing[0], 1);
  assert.deepEqual(s.store.state.notes, ["对方老加班"]);
  assert.deepEqual(openStore(s.dir).log.map((m) => m.text), ["今天", "好累啊", "咋了", "又加班？"]);
});

test("a message delivered twice counts once, ids that only differ in the last digit are two", async (t) => {
  const s = await setup(t);
  s.wechat.write("一"); s.wechat.write("二"); s.wechat.inbox.push(s.wechat.inbox[0]);
  await until(() => s.asked.length);
  assert.match(s.asked[0].turns[0].content, /\]\n一\n二$/);
});

test("strangers and its own messages are ignored", async (t) => {
  const s = await setup(t);
  s.wechat.write("嗨", { from_user_id: "stranger" }); s.wechat.write("我", { message_type: 2 });
  await sleep(200);
  assert.equal(s.asked.length, 0);
});

test("photos, voice and quotes are readable", async (t) => {
  const s = await setup(t);
  s.wechat.write("", { item_list: [{ type: 2, image_item: {} }] });
  s.wechat.write("", { item_list: [{ type: 3, voice_item: { text: "到家了" } }] });
  s.wechat.write("", { item_list: [{ type: 1, text_item: { text: "就这个" }, ref_msg: { message_item: { type: 1, text_item: { text: "火锅" } } } }] });
  await until(() => s.asked.length);
  assert.match(s.asked[0].turns[0].content, /\[图片\]\n\[语音\] 到家了\n（回复“火锅”）就这个$/);
});

test("interrupted half way, it drops the rest and answers the new message", async (t) => {
  const s = await setup(t, { answers: [{ say: ["第一", "第二第二第二第二第二第二", "第三"], later: { minutes: 90, say: "人呢" } }, { say: ["好"] }] });
  s.wechat.write("在吗"); await until(() => s.texts().length === 1); s.wechat.write("等下");
  await until(() => s.texts().includes("好"));
  assert.deepEqual(s.texts(), ["第一", "好"]);
  assert.equal(s.asked[1].turns.at(-2).content, '{"say":["第一"]}');
  assert.equal(s.store.state.plan, null);
});

test("a bubble already on its way stays in order", async (t) => {
  const s = await setup(t, { answers: [{ say: ["慢"] }, { say: ["好"] }] });
  s.wechat.replies.push(400);
  s.wechat.write("一"); await until(() => s.wechat.requests.some((r) => r.path === "sendmessage")); s.wechat.write("二");
  await until(() => s.store.log.length === 4);
  assert.deepEqual(s.store.log.map((m) => m.text), ["一", "慢", "二", "好"]);
  assert.equal(s.asked[1].turns.at(-2).content, '{"say":["慢"]}', "it knows what it just said");
  assert.ok(s.asked.every((a) => a.turns.at(-1).role === "user"), "always ends on the person");
  assert.deepEqual(openStore(s.dir).log.map((m) => m.text), ["一", "慢", "二", "好"]);
});

test("a dropped connection is retried without sending twice", async (t) => {
  const s = await setup(t, { answers: [{ say: ["在"] }] });
  s.wechat.replies.push("cut", "cut"); s.wechat.write("在吗");
  await until(() => s.texts().length === 1);
  const ids = s.wechat.requests.filter((r) => r.path === "sendmessage").map((r) => r.body.msg.client_id);
  assert.equal(ids.length, 3); assert.equal(new Set(ids).size, 1);
});

test("told to slow down, it sends the rest as one message", async (t) => {
  const s = await setup(t, { answers: [{ say: ["一", "二", "三"] }], pace: 0.002 });
  s.wechat.replies.push(0, { ret: -2, errmsg: "rate limited" }); s.wechat.write("在吗");
  await until(() => s.texts().length === 2);
  assert.deepEqual(s.texts(), ["一", "二\n三"]);
});

test("if WeChat never lets up, it gives up", async (t) => {
  const s = await setup(t, { answers: [{ say: ["一"] }], pace: 0.0005 });
  s.wechat.replies.push(...Array(50).fill({ ret: -2, errmsg: "rate limited" })); s.wechat.write("在吗");
  await until(() => s.lines.some((l) => /Gave up/.test(l)));
  assert.ok(s.wechat.requests.filter((r) => r.path === "sendmessage").length < 10);
});

test("an expired conversation loses the answer but not the bot", async (t) => {
  const s = await setup(t, { answers: [{ say: ["一", "二"] }, { say: ["好了"] }] });
  s.wechat.replies.push({ ret: -2, errmsg: "prepare failed" }); s.wechat.write("在吗");
  await until(() => s.lines.some((l) => /did not take/.test(l)));
  s.wechat.write("喂"); await until(() => s.texts().length === 1);
  assert.deepEqual(s.texts(), ["好了"]);
});

test("a login that has ended asks for a new scan, a hiccup does not", async (t) => {
  const s = await setup(t, { pace: 0.001 });
  s.wechat.updates.push({ ret: -14 }, { ret: 0 }, { errcode: -14 }); s.wechat.write("在吗");
  await until(() => s.texts().length === 1);
  s.wechat.updates.push({ ret: -14 }, { ret: -14 }, { ret: -14 });
  assert.ok((await s.done) instanceof LoggedOut);
});

test("after a restart it answers what was left and reads nothing twice", async (t) => {
  const a = await setup(t, { answers: [{ say: ["好"] }] });
  a.wechat.write("一"); await until(() => a.texts().length === 1);
  a.bot.think = () => new Promise(() => {}); a.wechat.write("二"); await until(() => a.store.log.length === 3); await sleep(80); await a.end();
  a.wechat.write("三");
  const b = await setup(t, { wechat: a.wechat, dir: a.dir, answers: [{ say: ["来了"] }] });
  await until(() => b.store.log.length === 5);
  assert.equal(b.asked.length, 1);
  assert.deepEqual(b.store.log.map((m) => m.text), ["一", "好", "二", "三", "来了"]);
});

test("follow-ups go out once, unless the person wrote or it is too late", async (t) => {
  const planned = (heard, due) => (store) => {
    store.append({ who: "me", text: "去考试了", at: Date.now() - heard }); store.append({ who: "fish", text: "加油", at: Date.now() - heard + 1 });
    Object.assign(store.state, { person: OWNER, heardAt: Date.now() - heard, plan: { at: Date.now() + due, say: "考得咋样" } });
  };
  const HOUR = 3600e3;
  const s = await setup(t, { prepare: planned(2 * HOUR, 250) });
  await until(() => s.texts().length === 1); await sleep(150);
  assert.deepEqual(s.texts(), ["考得咋样"]); assert.equal(s.store.log.at(-1).later, true);
  const wrote = await setup(t, { prepare: planned(2 * HOUR, 300) }); wrote.wechat.write("回来了"); await sleep(600);
  assert.deepEqual(wrote.texts(), ["嗯"]);
  const old = await setup(t, { prepare: planned(23.8 * HOUR, 50) }); const stale = await setup(t, { prepare: planned(9 * HOUR, -4 * HOUR) }); await sleep(400);
  assert.deepEqual([...old.texts(), ...stale.texts()], []);
});

test("a reply that crosses the last bubble cancels the follow-up", async (t) => {
  const s = await setup(t, { answers: [{ say: ["加油"], later: { minutes: 90, say: "人呢" } }, { ms: 300, say: ["好"] }] });
  s.wechat.replies.push(300); s.wechat.write("去考试了");
  await until(() => s.wechat.requests.some((r) => r.path === "sendmessage")); s.wechat.write("到了");
  await until(() => s.asked.length === 2);
  assert.deepEqual(s.texts(), ["加油"]); assert.equal(s.store.state.plan, null);
});

test("a follow-up that comes due while the PC sleeps is dropped", async (t) => {
  const s = await setup(t, { prepare: (store) => {
    store.append({ who: "me", text: "去考试了", at: Date.now() - 9e6 }); store.append({ who: "fish", text: "加油", at: Date.now() - 9e6 + 1 });
    Object.assign(store.state, { person: OWNER, heardAt: Date.now() - 9e6, plan: { at: Date.now() + 200, say: "考得咋样" } });
  } });
  await sleep(50);
  const real = Date.now; t.after(() => (Date.now = real)); Date.now = () => real() + 5 * 3600e3; // it wakes up five hours later
  await sleep(400); Date.now = real;
  assert.deepEqual(s.texts(), []); assert.equal(s.store.state.plan, null);
});

test("the daily limit stops it, with one line of explanation", async (t) => {
  const s = await setup(t, { answers: [{ say: ["一"], cost: 0.6 }], budget: 0.5 });
  s.wechat.write("a"); await until(() => s.texts().length === 1);
  s.wechat.write("b"); await until(() => s.texts().length === 3);
  s.wechat.write("c"); await sleep(300);
  assert.equal(s.asked.length, 1); assert.deepEqual(s.texts().slice(1), ["今天的额度聊完了", "明天再说"]);
});

test("trouble with Claude is explained once in WeChat", async (t) => {
  const s = await setup(t, { answers: [new ClaudeTrouble("no credit"), new Error("offline"), { stopped: "refusal" }] });
  s.wechat.write("a"); await until(() => s.texts().length === 1); s.wechat.write("b"); await until(() => s.lines.some((l) => /offline/.test(l)));
  assert.equal(s.texts().length, 1); assert.match(s.texts()[0], /连不上 Claude/); assert.ok(s.lines.includes("no credit"));
  s.wechat.write("c"); await until(() => s.texts().length === 2); assert.equal(s.texts()[1], "这个我接不上 换个话题");
});

test("persona files from old and new Notepad are both readable", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fish-")), "persona.txt");
  fs.writeFileSync(file, "【性格】"); assert.equal(readText(file), "【性格】");
  fs.writeFileSync(file, Buffer.from([0xa1, 0xbe, 0xd0, 0xd4, 0xb8, 0xf1, 0xa1, 0xbf])); assert.equal(readText(file), "【性格】");
});
