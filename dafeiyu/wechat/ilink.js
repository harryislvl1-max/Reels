// A small client for WeChat's official bot connection (iLink, "ClawBot").
//
// It makes the same calls as Tencent's own open-source plugin,
// @tencent-weixin/openclaw-weixin 2.4.10 (MIT), without needing OpenClaw.
// Tencent can change this service at any time; if something stops working,
// compare this file with the current release of that package.

import { randomBytes, randomUUID } from "node:crypto";
import { WeChatError } from "./trouble.js";

export const LOGIN_BASE = "https://ilinkai.weixin.qq.com";
const PROTOCOL = "2.4.10"; // the plugin release whose calls these are
const BOT_AGENT = "DaFeiYu/0.1.0"; // who we are, in the format Tencent documents
const BOT_TYPE = "3";

const [major, minor, patch] = PROTOCOL.split(".").map(Number);
const COMMON = {
  "iLink-App-Id": "bot",
  "iLink-App-ClientVersion": String((major << 16) | (minor << 8) | patch),
};
const BASE_INFO = { channel_version: PROTOCOL, bot_agent: BOT_AGENT };

// Message ids are 64-bit numbers, which JSON.parse would round to a wrong value.
const parse = (raw) => JSON.parse(raw.replace(/"(message_id|msg_id|svr_id)"\s*:\s*(-?\d+)/g, '"$1":"$2"'));

async function call(base, path, { body, token, timeout, signal } = {}) {
  signal?.throwIfAborted();
  const url = new URL(path, base.endsWith("/") ? base : `${base}/`);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException("no answer in time", "TimeoutError")), timeout);
  const stop = () => ctl.abort(signal.reason);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: body
        ? {
            ...COMMON,
            "Content-Type": "application/json",
            AuthorizationType: "ilink_bot_token",
            "X-WECHAT-UIN": Buffer.from(String(randomBytes(4).readUInt32BE(0))).toString("base64"),
            ...(token && { Authorization: `Bearer ${token}` }),
          }
        : COMMON,
      body: body && JSON.stringify(body),
      signal: ctl.signal,
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`WeChat answered HTTP ${res.status}`);
    return raw.trim() ? parse(raw) : {};
  } catch (e) {
    if (e?.cause?.code) throw new Error(`no connection to ${url.hostname} (${e.cause.code})`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

const timedOut = (e) => e?.name === "TimeoutError";
const check = (what, r) => {
  const code = r.ret || r.errcode;
  if (!code) return r;
  // -2 can mean "too many messages", but also "this conversation has expired".
  const tooFast = code === -2 && /limit|frequen|too (many|fast)|频繁|频率/i.test(r.errmsg ?? "");
  throw new WeChatError(what, code, r.errmsg, { loggedOut: code === -14, tooFast });
};

// --------------------------------------------------------------------- login

/** A new QR code: {id, link}. `link` is what the code contains. */
export async function newQrCode(base = LOGIN_BASE) {
  const r = await call(base, `ilink/bot/get_bot_qrcode?bot_type=${BOT_TYPE}`, {
    body: { local_token_list: [] },
    timeout: 15_000,
  });
  check("get_bot_qrcode", r);
  if (!r.qrcode || !r.qrcode_img_content) throw new Error("WeChat sent no QR code");
  return { id: r.qrcode, link: r.qrcode_img_content };
}

/** Where a QR code stands. Waits up to 35 s for a change; "wait" means none. */
export async function qrStatus(id, pin, base = LOGIN_BASE) {
  const q = new URLSearchParams({ qrcode: id, ...(pin && { verify_code: pin }) });
  try {
    return await call(base, `ilink/bot/get_qrcode_status?${q}`, { timeout: 35_000 });
  } catch {
    return { status: "wait" }; // timeouts and brief network trouble: ask again
  }
}

// ------------------------------------------------------------------ messages

export class ILink {
  constructor({ baseUrl, token }) {
    this.baseUrl = baseUrl || LOGIN_BASE;
    this.token = token;
  }

  #post(path, body, timeout, signal) {
    return call(this.baseUrl, `ilink/bot/${path}`, {
      body: { ...body, base_info: BASE_INFO },
      token: this.token,
      timeout,
      signal,
    });
  }

  /**
   * Wait for new messages: {id, from, at, text, reply}. `cursor` is what the last
   * call returned, "" at first. `reply` has to come back with every answer.
   */
  async getUpdates(cursor, { signal, timeout = 35_000 } = {}) {
    try {
      const r = check("getupdates", await this.#post("getupdates", { get_updates_buf: cursor }, timeout, signal));
      const messages = (r.msgs ?? [])
        .filter((m) => m.message_type !== 2) // its own
        .map((m) => ({ id: m.message_id, from: m.from_user_id, at: m.create_time_ms, text: readMessage(m), reply: m.context_token }));
      return { messages, cursor: r.get_updates_buf || cursor, timeout: r.longpolling_timeout_ms };
    } catch (e) {
      if (timedOut(e)) return { messages: [], cursor }; // nobody wrote anything
      throw e;
    }
  }

  /** Send one text message. Reuse `id` when trying the same message again. */
  async sendText(to, text, contextToken, id = `dafeiyu-${randomUUID()}`) {
    const msg = {
      from_user_id: "",
      to_user_id: to,
      client_id: id,
      message_type: 2, // from the bot
      message_state: 2, // finished
      item_list: [{ type: 1, text_item: { text } }],
      context_token: contextToken || undefined,
    };
    check("sendmessage", await this.#post("sendmessage", { msg }, 15_000));
  }

  /** Show or hide 对方正在输入. Only decoration, so it never fails. */
  async typing(to, on, contextToken) {
    this.wanted = on;
    if (!on && !this.ticket) return;
    try {
      this.ticket ||= check(
        "getconfig",
        await this.#post("getconfig", { ilink_user_id: to, context_token: contextToken }, 10_000),
      ).typing_ticket;
      if (!this.ticket || this.wanted !== on) return;
      const body = { ilink_user_id: to, typing_ticket: this.ticket, status: on ? 1 : 2 };
      check("sendtyping", await this.#post("sendtyping", body, 10_000));
    } catch {
      this.ticket = "";
    }
  }

  async hello() {
    await this.#post("msg/notifystart", {}, 10_000);
  }
  async goodbye() {
    await this.#post("msg/notifystop", {}, 5_000);
  }
}

/** What a WeChat message says, as one line of chat, or "" if there is nothing in it. */
function readMessage(m) {
  const parts = [];
  for (const item of m.item_list ?? []) {
    const quoted = item.ref_msg;
    if (quoted) {
      const what = quoted.message_item?.text_item?.text || quoted.title;
      if (what) parts.push(`（回复“${what.slice(0, 80)}”）`);
    }
    if (item.type === 1) parts.push(item.text_item?.text ?? "");
    else if (item.type === 2) parts.push("[图片]");
    else if (item.type === 3) parts.push(item.voice_item?.text ? `[语音] ${item.voice_item.text}` : "[语音]");
    else if (item.type === 4) parts.push(`[文件] ${item.file_item?.file_name ?? ""}`);
    else if (item.type === 5) parts.push("[视频]");
  }
  return parts.join("").trim();
}
