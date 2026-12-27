// Asks Claude what 大肥鱼 says next.

import Anthropic from "@anthropic-ai/sdk";
import { REPLY_SCHEMA, parseReply, systemPrompt, toTurns } from "../brain.js";
import { Trouble } from "./trouble.js";

// The personality and the older messages stay the same from call to call, so Claude
// can reuse them at a twentieth of the price. For an hour rather than the usual five
// minutes: in WeChat people answer whenever they get to it.
const CACHE = { type: "ephemeral", ttl: "1h" };

// US dollars per million tokens: input, output, cache read, one-hour cache write.
const PRICES = {
  "claude-opus-5-6": [4, 20, 0.2, 8],
  "claude-sonnet-5-6": [2, 10, 0.1, 4],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.2],
};

/** What a call cost in dollars, or 0 for a model that is not in the list. */
export function costOf(model, u = {}) {
  const [input, output, read, write] = PRICES[model] ?? [0, 0, 0, 0];
  return (
    ((u.input_tokens ?? 0) * input +
      (u.output_tokens ?? 0) * output +
      (u.cache_read_input_tokens ?? 0) * read +
      (u.cache_creation_input_tokens ?? 0) * write) /
    1e6
  );
}

const makeClient = (apiKey) => new Anthropic({ ...(apiKey && { apiKey }), maxRetries: 4, timeout: 90_000 });

/** A client that works, asking for a key if there is none yet. `keys` is {get, save}. */
export async function connectClaude(model, { ask, keys, print = console.log }) {
  // A saved key, or one from ANTHROPIC_API_KEY or `ant auth login`.
  let client = makeClient(keys.get());
  let wrong = await checkAccess(client, model);
  while (wrong) {
    print(`\n${wrong}`);
    print("Create a key at https://platform.claude.com/keys/api-keys and paste it here. It stays on this PC.");
    const key = (await ask("Claude API key: ")).trim();
    if (!key) continue;
    client = makeClient(key);
    wrong = await checkAccess(client, model);
    if (!wrong) keys.save(key);
  }
  return client;
}

/** Is this key accepted? Free. Returns "" or what is wrong. */
export async function checkAccess(client, model) {
  try {
    await client.models.retrieve(model);
    return "";
  } catch (e) {
    return explain(e, model);
  }
}

function explain(e, model) {
  if (e instanceof Anthropic.AuthenticationError) return "Claude did not accept the API key.";
  if (/resolve authentication|apiKey|credential/i.test(e?.message ?? "") && !e?.status) return "大肥鱼 needs a Claude API key to think with.";
  if (e instanceof Anthropic.PermissionDeniedError) {
    return "Claude refused this account. The key may lack access, or Claude's API may not be offered where this PC is.";
  }
  if (e instanceof Anthropic.NotFoundError) return `This account cannot use the model ${model}. Change "model" in settings.json.`;
  if (e instanceof Anthropic.BadRequestError) {
    return /credit balance/i.test(e.message)
      ? "The Claude account is out of credit. Add some at platform.claude.com under Billing."
      : `Claude could not read the request: ${e.message}`;
  }
  return "";
}

export function makeThinker({ client, model, effort }) {
  /** @returns {{reply, cost, stopped}} `reply` is null if Claude `stopped` early. */
  return async function think({ settings, notes, log, signal }) {
    const first = await once({ settings, notes, log, signal });
    if (first.stopped !== "schema_enforcement_failed") return first;
    const second = await once({ settings, notes, log, signal }); // a rare slip; asking again can work
    return { ...second, cost: first.cost + second.cost };
  };

  async function once({ settings, notes, log, signal }) {
    let response;
    try {
      response = await client.beta.messages.create(
        {
          model,
          max_tokens: 16_000,
          cache_control: CACHE,
          system: [{ type: "text", text: systemPrompt(settings), cache_control: CACHE }],
          messages: toTurns(log, { notes }),
          output_config: { effort, format: { type: "json_schema", schema: REPLY_SCHEMA } },
          // If a safety check stops this model, a second one tries before giving up.
          // Haiku has no such second.
          ...(!model.includes("haiku") && { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }),
        },
        { signal },
      );
    } catch (e) {
      const why = explain(e, model);
      if (why) throw new Trouble(why);
      throw e;
    }
    const cost = costOf(model, response.usage);
    // Anything but a normal end can hold cut-off JSON.
    if (response.stop_reason !== "end_turn") return { reply: null, cost, stopped: response.stop_reason };
    const text = response.content.filter((b) => b.type === "text").at(-1)?.text ?? "";
    return { reply: parseReply(text), cost };
  }
}
