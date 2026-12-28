// Sets up the free test account together with its owner, one step at a time. What
// was done so far is kept, so it can be closed half way and started again.

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { OPENING } from "../brain.js";
import { API, TestAccount, newToken, openMailbox, readMail } from "./testaccount.js";
import { WeChatError } from "./trouble.js";

const WECHAT_PAGE = "https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login";
const PA = "https://www.pythonanywhere.com";
const CODE = path.join(path.dirname(fileURLToPath(import.meta.url)), "mailbox.py");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What to do about a mailbox that does not answer the way it should. */
function advice(e, address) {
  if (e.status === 403) return "That is the text of an earlier try. Repeat c and d: paste the new text, Save, then Reload.";
  if (e.status === 404) return `The mailbox is not at ${address} yet. Repeat c and d. If that address says "Coming Soon", do b first.`;
  if (e.status >= 500) return "Part of the text seems to be missing. Repeat c and d: Ctrl+A, Ctrl+V, Save, then Reload.";
  return `${address} does not answer. Is that your username? (${e.message})`;
}

/**
 * @param ask     reads a line from the owner
 * @param open    opens a web page
 * @param copy    puts text on the clipboard, resolves to false if it can't
 * @returns {{account, greeted}} `greeted` tells whether it said its first words
 */
export async function setUpTestAccount({
  dir,
  ask,
  open,
  copy,
  print = console.log,
  api = API,
  mailboxFor = (user) => `https://${user}.pythonanywhere.com`,
  pause = 2_000,
}) {
  const file = path.join(dir, "setup.json");
  let kept = {};
  try {
    kept = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const keep = (more) => fs.writeFileSync(file, JSON.stringify(Object.assign(kept, more), null, 1), { mode: 0o600 });
  if (!kept.word) keep({ word: randomBytes(8).toString("hex"), key: randomBytes(16).toString("hex") });

  print("\nFour steps, once. You can close this window and go on later.");

  // ------------------------------------------------------------------ step 1
  print("\nStep 1 of 4: your WeChat test account");
  const accepted = async (pair) => {
    try {
      await newToken(pair, api);
      return true;
    } catch (e) {
      print(e instanceof WeChatError ? "  WeChat does not know that pair. Copy both again." : `  Could not ask WeChat: ${e.message}`);
      return false;
    }
  };
  if (!kept.appId || !(await accepted(kept))) {
    print(`  This WeChat page opens now. Press 登录 and scan the code with your phone:\n  ${WECHAT_PAGE}`);
    print("  It then shows an appID and an appsecret. Copy them here.\n");
    open(WECHAT_PAGE);
    for (;;) {
      const pair = { appId: (await ask("  appID: ")).trim(), secret: (await ask("  appsecret: ")).trim() };
      if (pair.appId && pair.secret && (await accepted(pair))) {
        keep(pair);
        break;
      }
    }
  }
  print("  Done. Keep that WeChat page open.");

  // ------------------------------------------------------------------ step 2
  print("\nStep 2 of 4: a free mailbox on the internet");
  const box = () => ({ mailbox: mailboxFor(kept.user), key: kept.key });
  const problem = () => openMailbox(box()).then(() => null, (e) => e);
  if (!kept.user || (await problem())) {
    print("  WeChat can't reach a PC at home. So it leaves your messages in a small mailbox, and your PC picks them up.\n");
    if (!kept.user) {
      print(`  a. Make a free Beginner account on the page that opens now. It needs no card.\n     ${PA}/registration/register/beginner/`);
      open(`${PA}/registration/register/beginner/`);
      let user = "";
      while (!/^[a-z0-9]+$/i.test(user)) user = (await ask("     Your username there: ")).trim();
      keep({ user: user.toLowerCase() });
    }
    const code = fs.readFileSync(CODE, "utf8").replace("__TOKEN__", kept.word).replace("__KEY__", kept.key);
    const codeFile = path.join(dir, "flask_app.py");
    fs.writeFileSync(codeFile, code, { mode: 0o600 });
    const copied = async () => ((await copy(code)) ? "The text to paste is already copied." : `Copy the text to paste from this file: ${codeFile}`);

    const webPage = `${PA}/user/${kept.user}/webapps/`;
    print(`\n  b. Open the Web tab. Press "Add a new web app", then Next, Flask, the newest Python, Next.\n     ${webPage}`);
    open(webPage);
    await ask("     Press Enter when the web app is there. ");

    const editPage = `${PA}/user/${kept.user}/files/home/${kept.user}/mysite/flask_app.py?edit`;
    print(`\n  c. Open the Files tab, then mysite, then flask_app.py. Press Ctrl+A and Ctrl+V in the big box, then Save.\n     ${await copied()}\n     ${editPage}`);
    open(editPage);
    await ask("     Press Enter after saving. ");

    print("\n  d. Go back to the Web tab and press the big green Reload button.");
    await ask("     Press Enter after reloading. ");
    for (let e; (e = await problem()); ) {
      print(`\n  ${advice(e, mailboxFor(kept.user))}\n  ${await copied()}`);
      await ask("     Press Enter to check again. ");
    }
  }
  print("  Done. The mailbox works.");

  // ------------------------------------------------------------------ step 3
  print("\nStep 3 of 4: tell WeChat about the mailbox");
  const found = async () => (await openMailbox(box()).catch(() => null))?.checked > 0;
  if (!(await found())) {
    const url = `${mailboxFor(kept.user)}/wx`;
    print(`  On the WeChat page, find 接口配置信息. It has two fields:\n     URL    ${url}\n     Token  ${kept.word}`);
    if (await copy(url)) {
      await ask("  The URL is copied. Paste it there, then press Enter here to copy the Token. ");
      await copy(kept.word);
    }
    await ask("  Paste the Token too and press 提交. Then press Enter here. ");
    while (!(await found())) {
      print("  WeChat has not reached the mailbox yet. Check both fields and press 提交 again. It can take a few tries.");
      await ask("  Press Enter after trying again. ");
    }
  }
  print("  Done. WeChat found the mailbox.");

  // ------------------------------------------------------------------ step 4
  print("\nStep 4 of 4: add it on your phone");
  print("  On the WeChat page, scan the code under 测试号二维码 with WeChat and press 关注.");
  print("  If you already follow it, send it a message. Waiting for you...");
  let person = "";
  while (!person) {
    const { mail } = await openMailbox(box()).catch(() => ({ mail: [] }));
    person = mail.map((m) => readMail(m.xml)).findLast((m) => m.from && !m.id.endsWith("unsubscribe"))?.from ?? "";
    if (!person) await sleep(pause);
  }
  const account = { type: "test", appId: kept.appId, secret: kept.secret, ...box(), userId: person, remindedAt: Date.now() };
  let greeted = false;
  try {
    const link = new TestAccount(account, { api });
    for (const line of OPENING) {
      await link.sendText(person, line);
      await sleep(pause / 2);
    }
    greeted = true;
    print("  Done. It just said hello: look at your phone.\n");
  } catch (e) {
    print(
      e.code === 48001
        ? "  You are connected, but WeChat does not let this test account send messages (48001). Then this way does not work."
        : `  You are connected, but its hello did not arrive (${e.message}). Send it a message; that usually helps.\n`,
    );
  }
  fs.rmSync(file, { force: true });
  return { account, greeted };
}
