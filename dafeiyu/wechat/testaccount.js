// The other way into WeChat, for accounts that have no ClawBot: a test account
// (接口测试号). Tencent gives one, free, to anyone with WeChat, meant for trying out
// an official account. Messages come in through a small mailbox on the internet
// (mailbox.py) and go out through WeChat's customer service interface.

import { WeChatError } from "./trouble.js";

export const API = "https://api.weixin.qq.com";
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const TIMEOUT = 15_000;

async function getJson(url, { body, key, signal } = {}) {
  signal?.throwIfAborted();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error(`${new URL(url).hostname} did not answer in time`)), TIMEOUT);
  const stop = () => ctl.abort(signal.reason);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { ...(body && { "Content-Type": "application/json" }), ...(key && { Authorization: `Bearer ${key}` }) },
      body: body && JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json };
  } catch (e) {
    if (e?.cause?.code) throw new Error(`no connection to ${new URL(url).hostname} (${e.cause.code})`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** An access token for an appID and appsecret, or a WeChatError. */
export async function newToken({ appId, secret }, api = API) {
  const q = new URLSearchParams({ grant_type: "client_credential", appid: appId, secret });
  const { status, json } = await getJson(`${api}/cgi-bin/token?${q}`);
  if (json?.access_token) return { token: json.access_token, until: Date.now() + (json.expires_in - 300) * 1000 };
  if (!json?.errcode || json.errcode === -1) throw new Error(`WeChat is not answering properly (HTTP ${status})`);
  throw new WeChatError("token", json.errcode, json.errmsg, { loggedOut: true });
}

/**
 * What is in the mailbox after message `after`: {mail, checked}. Reading deletes
 * everything up to `after`. `checked` is when WeChat last tried the address, or 0.
 */
export async function openMailbox({ mailbox, key }, after = 0, signal) {
  const { status, json } = await getJson(`${mailbox}/pull?after=${after}`, { key, signal });
  if (status === 200 && Array.isArray(json?.mail)) return json;
  const e = new Error(status === 403 ? "the mailbox has a different key" : `the mailbox at ${mailbox} is not working (HTTP ${status})`);
  throw Object.assign(e, { status });
}

const unescape = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[n]);
const field = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</${name}>`));
  return m ? (m[1] ?? unescape(m[2])) : "";
};

/** One message from the mailbox as {id, from, at, text}. Events have no text. */
export function readMail(xml) {
  const from = field(xml, "FromUserName");
  const at = Number(field(xml, "CreateTime")) * 1000;
  const type = field(xml, "MsgType");
  const id = field(xml, "MsgId") || `${at}-${field(xml, "Event")}`;
  const text = {
    text: () => field(xml, "Content").trim(),
    image: () => "[图片]",
    voice: () => `[语音] ${field(xml, "Recognition")}`.trim(),
    video: () => "[视频]",
    shortvideo: () => "[视频]",
    file: () => `[文件] ${field(xml, "Title")}`.trim(),
    location: () => `[位置] ${field(xml, "Label")}`.trim(),
    link: () => `[链接] ${field(xml, "Title")}`.trim(),
  }[type]?.();
  // What WeChat puts in place of a sticker.
  return { id, from, at, text: /^[[【]收到不支持的消息类型/.test(text ?? "") ? "[表情包]" : (text ?? "") };
}

/** Same interface as ILink. */
export class TestAccount {
  // WeChat allows five messages for each of yours: four bubbles and one for later.
  most = 4;

  /** @param account  {appId, secret, mailbox, key, remindedAt}; `save` keeps changes to it */
  constructor(account, { api = API, save = () => {}, pace = 1 } = {}) {
    Object.assign(this, { account, api, save, pace });
    this.access = null;
    this.lastMail = Date.now(); // whoever starts it is about to write
    this.nextLook = 0;
  }

  async hello() {}
  async goodbye() {}

  /** Look in the mailbox: every 2 seconds during a chat, less and less often after it. */
  async getUpdates(cursor, { signal } = {}) {
    const wait = this.nextLook - Date.now();
    if (wait > 0) {
      await new Promise((done, stop) => {
        const t = setTimeout(() => (signal?.removeEventListener("abort", cut), done()), wait);
        const cut = () => (clearTimeout(t), stop(signal.reason));
        signal?.addEventListener("abort", cut, { once: true });
      });
    }
    const quiet = Date.now() - this.lastMail;
    this.nextLook = Date.now() + (quiet < 5 * MIN ? 2_000 : quiet < 60 * MIN ? 5_000 : 10_000) * this.pace;
    const { mail } = await openMailbox(this.account, cursor || 0, signal);
    if (mail.length) this.lastMail = Date.now();
    return { messages: mail.map((m) => readMail(m.xml)), cursor: mail.at(-1)?.n ?? cursor };
  }

  async sendText(to, text) {
    await this.#call("message/custom/send", { touser: to, msgtype: "text", text: { content: text } });
  }

  /** Show or hide 对方正在输入. Only decoration, so it never fails. */
  async typing(to, on) {
    await this.#call("message/custom/typing", { touser: to, command: on ? "Typing" : "CancelTyping" }).catch(() => {});
  }

  async #call(path, body) {
    for (let again = false; ; again = true) {
      if (again || !this.access || Date.now() > this.access.until) this.access = await newToken(this.account, this.api);
      const { status, json } = await getJson(`${this.api}/cgi-bin/${path}?access_token=${this.access.token}`, { body });
      if (json?.errcode === 0) return;
      if (!json || json.errcode === -1) throw new Error(`WeChat is busy (HTTP ${status})`); // worth another try
      const expired = [40001, 40014, 42001].includes(json.errcode);
      if (!expired || again) throw new WeChatError(path, json.errcode, json.errmsg);
    }
  }

  /** PythonAnywhere switches a free mailbox off unless someone clicks once a month. */
  reminder() {
    if (Date.now() - this.account.remindedAt < 24 * DAY) return "";
    return "（提醒：这周去 pythonanywhere.com 的 Web 页，点一下 Run until 1 month from today，不然大肥鱼就听不见你了）";
  }
  reminded() {
    this.account.remindedAt = Date.now();
    this.save(this.account);
  }
}
