import test from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { checkAccess, costOf, makeThinker } from "../wechat/claude.js";
import { Trouble } from "../wechat/trouble.js";
import { fakeClaude, sleep } from "./fakes.js";

const MODEL = "claude-opus-5-6";
const chat = { settings: { persona: "凶" }, notes: ["养猫"], log: [{ who: "me", text: "在吗", at: Date.now() }] };

async function setup(t, key) {
  const claude = await fakeClaude();
  t.after(() => claude.close());
  const client = new Anthropic({ apiKey: key ?? claude.key, baseURL: claude.url, maxRetries: 2 });
  return { claude, client, think: makeThinker({ client, model: MODEL, effort: "low" }) };
}

test("asks with the persona, the notes and the chat, and reads the answer", async (t) => {
  const { claude, think } = await setup(t);
  claude.answers.push({ say: ["咋了", "说"], later: { minutes: 30, say: "人呢" } });
  const { reply, cost } = await think(chat);
  assert.deepEqual(reply, { say: ["咋了", "说"], remember: [], forget: [], later: { minutes: 30, say: "人呢" } });
  assert.ok(Math.abs(cost - (1000 * 4 + 100 * 20 + 5000 * 0.2 + 200 * 8) / 1e6) < 1e-12);
  const { body, headers } = claude.requests[0];
  assert.equal(body.model, MODEL);
  assert.equal(body.fallbacks, "default");
  assert.match(headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
  assert.equal(body.output_config.effort, "low");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.ok(body.system[0].text.includes("凶") && body.messages.at(-1).content.includes("1. 养猫"));
  assert.equal(body.messages.at(-1).role, "user");
  for (const gone of ["temperature", "top_p", "thinking", "tool_choice", "betas"]) assert.ok(!(gone in body), gone);
});

test("an answer cut short is not used", async (t) => {
  const { claude, think } = await setup(t);
  claude.answers.push({ stop_reason: "refusal" }, { stop_reason: "schema_enforcement_failed" }, { say: ["好"] });
  assert.deepEqual((({ reply, stopped }) => ({ reply, stopped }))(await think(chat)), { reply: null, stopped: "refusal" });
  assert.deepEqual((await think(chat)).reply.say, ["好"], "asked once more");
  assert.equal(claude.requests.length, 3);
});

test("says what is wrong when the owner has to do something", async (t) => {
  const { claude, client, think } = await setup(t);
  claude.answers.push({ status: 400, type: "invalid_request_error", error: "Your credit balance is too low to access the Anthropic API" });
  await assert.rejects(think(chat), (e) => e instanceof Trouble && /out of credit/.test(e.message));
  assert.equal(await checkAccess(client, MODEL), "");
  const bad = await setup(t, "sk-bad");
  assert.match(await checkAccess(bad.client, MODEL), /did not accept/);
  assert.match(await checkAccess(new Anthropic({ apiKey: null, authToken: null, baseURL: claude.url }), MODEL), /needs a Claude API key/);
});

test("passing trouble is retried, an interruption is not", async (t) => {
  const { claude, think } = await setup(t);
  claude.answers.push({ status: 529, type: "overloaded_error" }, { say: ["好"] });
  assert.deepEqual((await think(chat)).reply.say, ["好"]);
  claude.answers.push({ ms: 2000 });
  const stop = new AbortController();
  const asking = think({ ...chat, signal: stop.signal });
  await sleep(100); stop.abort();
  await assert.rejects(asking, (e) => !(e instanceof Trouble));
  assert.equal(claude.requests.length, 3);
});

test("Haiku is asked without a second model, which it does not have", async (t) => {
  const { claude, client } = await setup(t);
  const { cost } = await makeThinker({ client, model: "claude-haiku-5-5", effort: "low" })(chat);
  assert.ok(!("fallbacks" in claude.requests[0].body) && !claude.requests[0].headers["anthropic-beta"]);
  assert.ok(cost > 0 && cost < 0.001, `${cost}`);
});

test("unknown models cost nothing rather than a wrong number", () => assert.equal(costOf("other", { input_tokens: 5 }), 0));
