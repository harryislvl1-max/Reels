// Runs 大肥鱼 in WeChat: node wechat/main.js

import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { settingsFromText } from "../brain.js";
import { Bot, LoggedOut } from "./bot.js";
import { checkAccess, makeClient, makeThinker } from "./claude.js";
import { ILink, LOGIN_BASE } from "./ilink.js";
import { login } from "./login.js";
import { openStore, readText } from "./store.js";

const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = process.env.DAFEIYU_DATA || path.join(HOME, "data");
const WECHAT = process.env.DAFEIYU_WECHAT || LOGIN_BASE; // tests point these somewhere else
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

function readSettings() {
  const defaults = { model: "claude-opus-5-6", effort: "low", dailyBudget: 3 };
  try {
    return { ...defaults, ...JSON.parse(readText(path.join(HOME, "settings.json"))) };
  } catch (e) {
    if (e.code !== "ENOENT") say(`settings.json could not be read, so the normal settings are used. (${e.message})`);
    return defaults;
  }
}

/** A Claude client that works, asking for a key if there is none yet. */
async function connectClaude(store, model) {
  // A saved key, or one from ANTHROPIC_API_KEY or `ant auth login`.
  let client = makeClient(store.key());
  let wrong = await checkAccess(client, model);
  while (wrong) {
    console.log(`\n${wrong}`);
    console.log("Create a key at https://platform.claude.com/keys/api-keys and paste it here. It stays on this PC.");
    const key = (await ask("Claude API key: ")).trim();
    if (!key) continue;
    client = makeClient(key);
    wrong = await checkAccess(client, model);
    if (!wrong) store.saveKey(key);
  }
  return client;
}

/** Keep offering codes until one is scanned. */
async function connectWeChat() {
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
  const { model, effort, dailyBudget } = readSettings();
  const store = openStore(DATA);
  const client = await connectClaude(store, model);
  const think = makeThinker({ client, model, effort });

  const stop = new AbortController();
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => stop.abort());

  let account = store.account();
  while (!stop.signal.aborted) {
    if (!account) {
      account = await connectWeChat();
      store.saveAccount(account);
      say("Connected. Write something to ClawBot in WeChat to begin.");
    }
    const bot = new Bot({
      link: new ILink(account),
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
      say("WeChat ended the login. Please scan again.");
      account = null;
    }
  }
  say("大肥鱼 is asleep.");
  process.exit(0);
}

main().catch((e) => {
  console.error(`\nSomething went wrong: ${e.stack ?? e}`);
  process.exit(1);
});
