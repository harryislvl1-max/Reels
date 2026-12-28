// Connects to WeChat by scanning a QR code, following Tencent's plugin.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import QRCode from "qrcode";
import { LOGIN_BASE, newQrCode, qrStatus } from "./ilink.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Open a file in whatever the PC uses for it. Fine if it does not work. */
export function openFile(file) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", file]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [file]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/** Put text on the clipboard. Resolves to false where that does not work. */
export function copyText(text) {
  const [cmd, args] =
    process.platform === "win32" ? ["clip", []] : process.platform === "darwin" ? ["pbcopy", []] : ["xclip", ["-selection", "clipboard"]];
  return new Promise((done) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "ignore", "ignore"] });
    p.on("error", () => done(false));
    p.on("exit", (code) => done(code === 0));
    p.stdin.on("error", () => {});
    p.stdin.end(text);
  });
}

/** Show the code in this window and, larger, in the browser. */
async function showCode(link, dir, open) {
  const svg = await QRCode.toString(link, { type: "svg", margin: 2 });
  const file = path.join(dir, "scan-me.html");
  fs.writeFileSync(
    file,
    `<!DOCTYPE html><meta charset="utf-8"><title>Scan with WeChat</title>
<style>body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;font:20px system-ui;background:#fff;color:#111}svg{width:min(70vmin,420px)}</style>
${svg}<p>用微信扫一扫 / Scan with WeChat</p>`,
  );
  console.log(await QRCode.toString(link, { type: "terminal", small: true }));
  console.log("Scan this with WeChat on your phone. It also opened in your browser.");
  open(file);
}

/**
 * Returns {token, baseUrl, botId, userId}, or null if it could not connect.
 * `ask` reads a line from the owner.
 */
export async function login({ dir, ask, open = openFile, base = LOGIN_BASE, pause = 1000 }) {
  let code = await newQrCode(base);
  let host = base;
  let pin = "";
  let codes = 1;
  let scanned = false;
  await showCode(code.link, dir, open);

  const fresh = async (why) => {
    if (++codes > 5) return false;
    console.log(`${why} Here is a new code.`);
    code = await newQrCode(base);
    pin = "";
    host = base;
    scanned = false;
    await showCode(code.link, dir, open);
    return true;
  };

  for (;;) {
    const s = await qrStatus(code.id, pin, host);
    switch (s.status) {
      case "scaned":
        if (!scanned) console.log("Scanned. Confirm it on your phone.");
        scanned = true;
        break;
      case "need_verifycode":
        pin = (await ask(pin ? "That number did not match. Number on your phone: " : "Number shown on your phone: ")).trim();
        continue;
      case "scaned_but_redirect":
        if (s.redirect_host) host = `https://${s.redirect_host}`;
        break;
      case "expired":
        if (!(await fresh("The code expired."))) return null;
        break;
      case "verify_code_blocked":
        if (!(await fresh("Too many wrong numbers."))) return null;
        break;
      case "binded_redirect":
        console.log("WeChat says this bot is already connected. Close any other copy of 大肥鱼 first.");
        return null;
      case "confirmed":
        if (!s.bot_token) return null;
        return { token: s.bot_token, baseUrl: s.baseurl || base, botId: s.ilink_bot_id, userId: s.ilink_user_id };
    }
    await sleep(pause);
  }
}
