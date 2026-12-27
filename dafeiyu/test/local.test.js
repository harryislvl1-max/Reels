import test from "node:test";
import assert from "node:assert/strict";
import { fakeOllama, sleep } from "./fakes.js";
import { Trouble } from "../wechat/trouble.js";

const ollama = await fakeOllama();
process.env.DAFEIYU_OLLAMA = ollama.url;
const { connectLocal, freeModel, makeLocalThinker } = await import("../wechat/local.js");
test.after(() => ollama.close());

const chat = { settings: { persona: "凶", samples: "样".repeat(9000) }, notes: ["养猫"], log: [{ who: "me", text: "在吗", at: Date.now() }] };

test("the model fits the PC", () => {
  assert.equal(freeModel(16.9 * 1e9), "qwen3.5:9b"); // what a 16 GB PC reports
  assert.equal(freeModel(8 * 2 ** 30), "qwen3.5:4b");
});

test("downloads what is missing, once, and carries on after a break", async () => {
  const asked = [], printed = [], shown = [];
  const io = { ask: async (q) => asked.push(q), open: () => assert.fail("nothing to install"), print: (l) => printed.push(l), write: (s) => shown.push(s) };
  ollama.broken = 1;
  await connectLocal("qwen3.5:4b", io);
  assert.equal(ollama.pulls, 2);
  assert.ok(printed.some((l) => /connection reset/.test(l)) && /where it stopped/.test(asked[0]));
  assert.ok(shown.includes("\r100% "), shown.join());
  await connectLocal("qwen3.5:4b", io);
  assert.equal(ollama.pulls, 2);
});

test("asks for a short answer without thinking aloud, and reads it", async () => {
  const think = makeLocalThinker({ model: "qwen3.5:4b" });
  ollama.answers.push({ say: ["一", "二", "三", "四", "五"], remember: ["养猫"], later: null });
  const { reply, cost } = await think(chat);
  assert.deepEqual(reply.say, ["一", "二", "三 四 五"]);
  assert.equal(cost, 0);
  const q = ollama.asked.at(-1);
  assert.equal(q.think, false); assert.equal(q.stream, false); assert.equal(q.format.type, "object");
  assert.equal(q.messages[0].role, "system"); assert.equal(q.messages.at(-1).role, "user");
  assert.ok(q.messages[0].content.includes("凶") && q.messages.at(-1).content.includes("1. 养猫") && !q.messages[0].content.includes("班味"));
  assert.ok(q.messages[0].content.length < 5500, "long samples are shortened");
  ollama.answers.push("哈哈\n笑死"); assert.deepEqual((await think(chat)).reply.say, ["哈哈", "笑死"]);
});

test("trouble is explained, an interruption is not trouble", async () => {
  const think = makeLocalThinker({ model: "qwen3.5:4b" });
  ollama.answers.push({ error: "model requires more system memory" });
  await assert.rejects(think(chat), (e) => e instanceof Trouble && /more system memory/.test(e.message));
  ollama.answers.push({ ms: 1500 });
  const stop = new AbortController(); const asking = think({ ...chat, signal: stop.signal }); await sleep(80); stop.abort();
  await assert.rejects(asking, (e) => !(e instanceof Trouble));
});
