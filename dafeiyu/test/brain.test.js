import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, followUpAt, parseReply, recent, settingsFromText, settingsToText, systemPrompt, toTurns, typingMs, updateNotes } from "../brain.js";

const at = (h, m = 0, d = 27) => new Date(2026, 11, d, h, m).getTime();
const me = (text, when) => ({ who: "me", text, at: when });
const fish = (text, when, more) => ({ who: "fish", text, at: when, ...more });

test("a chat becomes alternating turns that end on the person", () => {
  const log = [fish("来了", at(9)), me("老板", at(9, 1)), me("又改需求", at(9, 1)), fish("咋了", at(9, 2)), fish("又来", at(9, 2)), me("嗯", at(9, 3))];
  const turns = toTurns(log, { now: at(9, 3) });
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user", "assistant", "user"]);
  assert.equal(turns[2].content, "[12月27日 周日 09:01]\n老板\n又改需求");
  assert.equal(turns[3].content, '{"say":["咋了","又来"]}');
});

test("gaps and late reading are visible", () => {
  const [turn] = toTurns([me("睡了吗", at(23, 50)), me("算了", at(0, 30, 28))], { now: at(8, 12, 28) });
  assert.equal(turn.content, "[12月27日 周日 23:50]\n睡了吗\n[12月28日 周一 00:30]\n算了\n（你到 12月28日 周一 08:12 才看到）");
});

test("a follow-up it wrote unprompted is explained", () => {
  const log = [me("去考试了", at(9)), fish("加油", at(9), { plan: { minutes: 90, say: "考得咋样" } }), fish("考得咋样", at(10, 30), { later: true }), me("挂了", at(11))];
  const turns = toTurns(log, { now: at(11) });
  assert.equal(turns[1].content, '{"say":["加油"],"later":{"minutes":90,"say":"考得咋样"}}');
  assert.match(turns[2].content, /对方一直没回，你主动补了一句/);
  assert.equal(turns[3].content, '{"say":["考得咋样"]}');
});

test("long chats are cut in steps, so that most calls start the same", () => {
  const log = (n) => Array.from({ length: n }, (_, i) => me(String(i), i));
  assert.equal(recent(log(100)).length, 100);
  for (let n = 101; n < 400; n++) assert.ok(recent(log(n)).length >= 60 && recent(log(n)).length <= 100, `${n}`);
  assert.equal(recent(log(141))[0].text, recent(log(179))[0].text);
  const cut = toTurns([...log(80), ...Array.from({ length: 60 }, (_, i) => (i % 2 ? me("a", 100 + i) : fish("b", 100 + i)))], { now: 200 });
  assert.equal(cut[0].role, "user");
});

test("replies are read whatever shape they come in", () => {
  assert.deepEqual(parseReply({ say: ["咋了", "又加班？"] }).say, ["咋了", "又加班？"]);
  assert.deepEqual(parseReply('好的：\n{"say":["**行**"]}').say, ["行"]);
  assert.deepEqual(parseReply("哈哈\n笑死我了。").say, ["哈哈", "笑死我了"]);
  assert.deepEqual(parseReply({ say: ["咋骂的 / 又被催了？", "看https://a.b/c"] }).say, ["咋骂的", "又被催了？", "看https://a.b/c"]);
  assert.deepEqual(parseReply('{"say":["断了').say, []);
  for (const junk of [null, undefined, 3, [], {}, { say: 3 }, { say: [null, {}] }, ""]) assert.deepEqual(parseReply(junk).say, []);
  assert.equal(parseReply({ say: Array(9).fill("a") }).say.length, 5);
});

test("what gives a bot away is removed, what people write is kept", () => {
  const one = (t) => parseReply({ say: [t] }).say[0];
  assert.equal(one("今天吃火锅。"), "今天吃火锅");
  assert.equal(one("行。"), "行。");
  assert.equal(one("我真的服了。。。"), "我真的服了。。。");
  assert.equal(one("- 先炒蛋"), "先炒蛋");
  assert.equal(one("1. 先炒蛋"), "先炒蛋");
  assert.equal(one("3.5折"), "3.5折");
  assert.equal(one("2、3个吧"), "2、3个吧");
  assert.equal(one("大肥鱼：来了"), "来了");
  assert.equal(one("“行”"), "行");
  assert.equal(one("“A”和“B”"), "“A”和“B”");
});

test("memory adds, replaces and stays small", () => {
  assert.deepEqual(updateNotes(["养猫", "在考驾照"], { remember: ["拿到驾照了", "养猫"], forget: [2] }), ["养猫", "拿到驾照了"]);
  assert.equal(updateNotes(Array.from({ length: 60 }, (_, i) => `${i}`), { remember: ["新"], forget: [] }).length, 60);
});

test("follow-ups keep to human hours and to WeChat's 24 hours", () => {
  assert.equal(followUpAt({ minutes: 90, say: "x" }, at(14)), at(15, 30));
  assert.equal(followUpAt({ minutes: 20, say: "x" }, at(1)), null);
  assert.equal(followUpAt({ minutes: 180, say: "x" }, at(23), 0), at(8, 30, 28));
  assert.equal(followUpAt({ minutes: 24 * 60, say: "x" }, at(14)), null);
  assert.equal(followUpAt(null), null);
});

test("typing takes about as long as it should", () => {
  assert.ok(typingMs("咋了", 0.5) >= 900 && typingMs("咋了", 0.5) < 1100);
  assert.ok(typingMs("哈".repeat(300), 1) <= 7200);
  assert.equal(typingMs("[捂脸]", 0.5), typingMs("囧", 0.5));
});

test("the persona file survives a round trip, Notepad included", () => {
  const s = { persona: "凶", callMe: "老王", samples: "A：在吗\nB：不在" };
  assert.deepEqual(settingsFromText(settingsToText(s)), s);
  assert.equal(settingsFromText("\uFEFF" + settingsToText(s).replace(/\n/g, "\r\n")).callMe, "老王");
  assert.equal(settingsFromText("").persona, DEFAULTS.persona);
  assert.equal(settingsFromText("随便写的").persona, DEFAULTS.persona);
});

test("the prompt carries the settings and the notes", () => {
  const p = systemPrompt({ persona: "凶", callMe: "老王", samples: "A：在吗" });
  for (const s of ["凶", "“老王”", "A：在吗"]) assert.ok(p.includes(s), s);
  assert.ok(!systemPrompt().includes("样本"));
  const log = [me("嗨", at(9)), fish("在", at(9)), me("在吗", at(9, 1))];
  const [plain, noted] = [toTurns(log, { now: at(9, 1) }), toTurns(log, { now: at(9, 1), notes: ["养猫", "怕狗"] })];
  assert.equal(noted.at(-1).content, `（你记得的事：\n1. 养猫\n2. 怕狗）\n${plain.at(-1).content}`);
  assert.deepEqual(noted.slice(0, -1), plain.slice(0, -1), "everything before stays the same");
});
