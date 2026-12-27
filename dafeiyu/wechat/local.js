// The free brain: a model that runs on this PC in Ollama (https://ollama.com).
// Nothing 大肥鱼 is told leaves the PC, apart from passing through WeChat.

import os from "node:os";
import { REPLY_SCHEMA, parseReply, systemPrompt, toTurns } from "../brain.js";
import { Trouble } from "./trouble.js";

const OLLAMA = process.env.DAFEIYU_OLLAMA || "http://127.0.0.1:11434";
const DOWNLOAD = "https://ollama.com/download";

/** The larger model talks better, but needs a PC with 16 GB of memory. */
export const freeModel = (memory = os.totalmem()) => (memory > 14 * 2 ** 30 ? "qwen3.5:9b" : "qwen3.5:4b");

const post = (path, body, signal) =>
  fetch(OLLAMA + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });

// These models fill whatever space they are given, so they are given less: three
// bubbles, and a note only now and then, or they would write one down every time.
const NOTE_EVERY = 6;
function schemaFor(log) {
  const { say, remember, forget, later } = REPLY_SCHEMA.properties;
  const notes = log.filter((m) => m.who === "me").length % NOTE_EVERY === 0 ? 1 : 0;
  return {
    ...REPLY_SCHEMA,
    properties: { say: { ...say, maxItems: 3 }, remember: { ...remember, maxItems: notes }, forget: { ...forget, maxItems: notes }, later },
  };
}

/** Names of the models that are here, or null if Ollama is not running. */
async function installed() {
  try {
    const r = await (await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(5_000) })).json();
    return (r.models ?? []).map((m) => m.name);
  } catch {
    return null;
  }
}
const same = (a, b) => a === b || a === `${b}:latest`;

/** Download a model, calling progress(percent) on the way. */
async function download(model, progress) {
  const res = await post("/api/pull", { model });
  const sizes = new Map(); // it comes in several pieces
  let rest = "";
  const read = (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line);
    if (m.error) throw new Error(m.error);
    if (!m.total) return;
    sizes.set(m.digest, [m.completed ?? 0, m.total]);
    const [done, total] = [...sizes.values()].reduce((s, v) => [s[0] + v[0], s[1] + v[1]], [0, 0]);
    progress(Math.floor((100 * done) / total));
  };
  const text = new TextDecoder();
  for await (const chunk of res.body) {
    const lines = (rest + text.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop();
    lines.forEach(read);
  }
  read(rest);
}

/** Make sure Ollama and the model are here, helping the owner to get them. */
export async function connectLocal(model, { ask, open, print = console.log, write = (s) => process.stdout.write(s) }) {
  let models = await installed();
  if (!models) {
    print(`\nThis needs Ollama, a free program that runs AI models on your own PC.\nIf you don't have it, download it here and install it: ${DOWNLOAD}\nIf you do, start it from the Start menu.`);
    open(DOWNLOAD);
    while (!models) {
      await ask("Press Enter when Ollama is running. ");
      models = await installed();
      if (!models) print("Ollama is not answering yet.");
    }
  }
  while (!models.some((m) => same(m, model))) {
    print(`\nDownloading the free model ${model}. It is several gigabytes, but only this once.`);
    try {
      let shown = -1;
      await download(model, (percent) => percent !== shown && write(`\r${(shown = percent)}% `));
      print("\nDownloaded.");
    } catch (e) {
      print(`\nThe download stopped: ${e.message}`);
      await ask("Press Enter to go on where it stopped. ");
    }
    models = (await installed()) ?? models;
  }
}

export function makeLocalThinker({ model }) {
  /** @returns {{reply, cost}} */
  return async function think({ settings, notes, log, signal }) {
    let res;
    try {
      res = await post(
        "/api/chat",
        {
          model,
          stream: false,
          think: false,
          format: schemaFor(log),
          keep_alive: "30m", // then it gives the memory back until the next message
          options: { num_ctx: 8192, num_predict: 400 },
          messages: [{ role: "system", content: systemPrompt(settings, { small: true }) }, ...toTurns(log, { notes })],
        },
        signal,
      );
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new Trouble("Ollama is not running. Start it from the Start menu.");
    }
    const r = await res.json();
    if (r.error) throw new Trouble(`Ollama says: ${r.error}`);
    return { reply: parseReply(r.message?.content ?? "", { most: 3 }), cost: 0 };
  };
}
