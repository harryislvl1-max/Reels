// Runs 大肥鱼 in WeChat: node wechat/main.js

import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { OPENING, settingsFromText } from "../brain.js";
import { Bot, LoggedOut } from "./bot.js";
import { connectClaude, makeThinker } from "./claude.js";
import { ILink, LOGIN_BASE } from "./ilink.js";
import { connectLocal, freeModel, makeLocalThinker } from "./local.js";
import { copyText, login, openFile } from "./login.js";
import { setUpTestAccount } from "./setup.js";
import { openStore, readText } from "./store.js";
import { API, TestAccount } from "./testaccount.js";

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = process.env.DAFEIYU_DATA || path.join(HOME, "data");
// Tests point these somewhere else.
const WECHAT = process.env.DAFEIYU_WECHAT || LOGIN_BASE;
const WECHAT_API = process.env.DAFEIYU_WECHAT_API || API;
const MAILBOX = process.env.DAFEIYU_MAILBOX;
const time = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const say = (text) => console.log(`${time()}  ${text}`);

async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => process.exit(0));
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** Read again for every answer, so that edits count at once. */
function persona() {
  try {
    return settingsFromText(readText(path.join(HOME, "persona.txt")));
  } catch {
    return settingsFromText("");
  }
}

const SETTINGS = process.env.DAFEIYU_SETTINGS || path.join(HOME, "settings.json");

function readSettings() {
  const defaults = { model: "", effort: "low", dailyBudget: 3 };
  try {
    return { ...defaults, ...JSON.parse(readText(SETTINGS)) };
  } catch (e) {
    if (e.code !== "ENOENT") say(`settings.json could not be read, so the normal settings are used. (${e.message})`);
    return defaults;
  }
}

/** Which brain? Asked once, then kept in settings.json. */
async function chooseBrain(settings) {
  const free = freeModel();
  const choices = {
    1: [free, `Free, on this PC. No account. Downloads ${free.endsWith("9b") ? "6.6" : "3.4"} GB once and needs a fairly good PC.`],
    2: ["claude-haiku-5-5", "Claude Haiku, online. Should talk better. About $1 a month if you chat every day."],
    3: ["claude-opus-5-6", "Claude Opus, online. Should talk best. About 1 to 3 US cents ($0.01 to $0.03) per answer."],
  };
  console.log("\nWhat should 大肥鱼 think with?\n");
  for (const [n, [, text]] of Object.entries(choices)) console.log(`  ${n}  ${text}`);
  console.log("\n2 and 3 need a Claude API account, which is paid separately from a Claude plan.");
  for (;;) {
    const model = choices[(await ask("Type 1, 2 or 3 and press Enter: ")).trim()]?.[0];
    if (!model) continue;
    fs.writeFileSync(SETTINGS, JSON.stringify({ ...settings, model }, null, 2) + "\n");
    console.log(`To change this later, edit "model" in settings.json.`);
    return model;
  }
}

/** Get the chosen brain ready. Any name that is not Claude's is a model in Ollama. */
async function connectBrain(store) {
  const settings = readSettings();
  const model = settings.model || (await chooseBrain(settings));
  if (model.startsWith("claude-")) {
    const client = await connectClaude(model, { ask, keys: { get: store.key, save: store.saveKey } });
    return makeThinker({ client, model, effort: settings.effort });
  }
  await connectLocal(model, { ask, open: openFile });
  return makeLocalThinker({ model });
}

/** Which way into WeChat? Then get it ready. `known` is the way it was before. */
async function connectWeChat(store, known) {
  let way = known;
  if (!way) {
    console.log("\nHow should 大肥鱼 get into your WeChat?\n");
    console.log("  1  ClawBot. The quickest way, if WeChat lists it under 我 > 设置 > 插件.");
    console.log("  2  A free test account from WeChat. Works without ClawBot. Some copying and pasting, once.\n");
    while (!way) way = { 1: "clawbot", 2: "test" }[(await ask("Type 1 or 2 and press Enter: ")).trim()];
  }
  if (way === "clawbot") {
    store.saveAccount(await scanClawBot());
    return say("Connected. Write something to ClawBot in WeChat to begin.");
  }
  const { account, greeted } = await setUpTestAccount({
    dir: DATA,
    ask,
    open: openFile,
    copy: copyText,
    api: WECHAT_API,
    ...(MAILBOX && { mailboxFor: () => MAILBOX }),
  });
  store.saveAccount(account);
  if (greeted && !store.log.length) OPENING.forEach((text, i) => store.append({ who: "fish", text, at: Date.now() + i }));
}

/** Keep offering codes until one is scanned. */
async function scanClawBot() {
  for (;;) {
    try {
      const account = await login({ dir: DATA, ask, base: WECHAT });
      if (account) return account;
      console.log("\nNot connected. If your phone said this account does not support the feature, ClawBot is not available for it.");
    } catch (e) {
      console.log(`\nCould not reach WeChat: ${e.message}`);
    }
    await ask("Press Enter to try again. ");
  }
}

async function main() {
  if (Number(process.versions.node.split(".")[0]) < 20) {
    console.log("This needs Node.js 20 or newer: https://nodejs.org");
    process.exit(1);
  }
  const store = openStore(DATA);
  // WeChat first: no need to download gigabytes if that does not work out.
  if (!store.account()) await connectWeChat(store);
  const think = await connectBrain(store);
  const { dailyBudget } = readSettings();

  const stop = new AbortController();
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => stop.abort());

  while (!stop.signal.aborted) {
    const account = store.account();
    const isTest = account.type === "test";
    const bot = new Bot({
      link: isTest ? new TestAccount(account, { api: WECHAT_API, save: store.updateAccount }) : new ILink(account),
      think,
      store,
      settings: persona,
      owner: account.userId,
      budget: dailyBudget,
      say,
    });
    say("大肥鱼 is awake. Keep this window open. Ctrl+C puts it to sleep.");
    try {
      await bot.run(stop.signal);
    } catch (e) {
      if (!(e instanceof LoggedOut)) throw e;
      say("WeChat ended the connection. It has to be set up again.");
      await connectWeChat(store, isTest ? "test" : "clawbot");
    }
  }
  say("大肥鱼 is asleep.");
  process.exit(0);
}

main().catch((e) => {
  console.error(`\nSomething went wrong: ${e.stack ?? e}`);
  process.exit(1);
});
