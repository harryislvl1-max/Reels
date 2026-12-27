// Stand-ins for WeChat's bot service, the Claude API and Ollama.

import http from "node:http";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const body = async (req) => {
  let s = "";
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : null;
};
const listen = async (handler, port = 0) => {
  const server = http.createServer(handler).listen(port, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) };
};

export const OWNER = "owner@im.wechat";

export async function fakeWeChat() {
  const w = {
    requests: [], // everything that was called: {path, headers, body}
    inbox: [], // what the person wrote, in order
    sent: [], // what the bot sent: {text, id, token, at}
    typing: [], // 1 and 2, as sent
    replies: [], // for sendmessage: an object to answer with, "cut" to hang up, or a number of ms to be slow
    updates: [], // for getupdates: objects to answer with before the inbox is looked at
    qr: [], // for get_qrcode_status
    pins: [],
    codes: 0,
    nextId: 9007199254740993n, // above 2^53, where JSON.parse starts to round
  };
  w.write = (text, more = {}) =>
    w.inbox.push({
      message_id: `#${w.nextId++}#`,
      from_user_id: OWNER,
      to_user_id: "bot",
      create_time_ms: Date.now(),
      message_type: 1,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text } }],
      context_token: `ctx-${w.inbox.length + 1}`,
      ...more,
    });
  const server = await listen(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace("/ilink/bot/", "");
    const data = await body(req);
    w.requests.push({ path, method: req.method, query: Object.fromEntries(url.searchParams), headers: req.headers, body: data });
    const answer = (v) => {
      if (res.destroyed) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(v).replace(/"#(\d+)#"/g, "$1")); // ids go out as bare numbers
    };
    switch (path) {
      case "get_bot_qrcode":
        w.codes++;
        return answer({ ret: 0, qrcode: `qr${w.codes}`, qrcode_img_content: `https://example.com/scan/${w.codes}` });
      case "get_qrcode_status":
        if (url.searchParams.has("verify_code")) w.pins.push(url.searchParams.get("verify_code"));
        await sleep(20);
        return answer(w.qr.shift() ?? { status: "wait" });
      case "getupdates": {
        if (w.updates.length) return answer(w.updates.shift());
        const from = Number(data.get_updates_buf || 0);
        for (let i = 0; i < 30 && w.inbox.length <= from && !res.destroyed; i++) await sleep(10);
        return answer({ ret: 0, msgs: w.inbox.slice(from), get_updates_buf: String(w.inbox.length) });
      }
      case "sendmessage": {
        const how = w.replies.shift();
        if (how === "cut") return req.socket.destroy();
        if (typeof how === "number") await sleep(how);
        else if (how) return answer(how);
        const m = data.msg;
        w.sent.push({ to: m.to_user_id, text: m.item_list[0].text_item.text, id: m.client_id, token: m.context_token, at: Date.now() });
        return answer({ ret: 0, message_id: `#${w.nextId++}#` });
      }
      case "getconfig":
        return answer({ ret: 0, typing_ticket: "ticket" });
      case "sendtyping":
        w.typing.push(data.status);
        return answer({ ret: 0 });
      default:
        return answer({ ret: 0 });
    }
  });
  return Object.assign(w, server);
}

export async function fakeClaude() {
  const c = {
    requests: [],
    answers: [], // {say…} for a normal reply, or {status, error} or {stop_reason} or {ms}
    key: "sk-good",
  };
  const server = await listen(async (req, res) => {
    const data = await body(req);
    const send = (status, v) => {
      res.writeHead(status, { "content-type": "application/json", "retry-after-ms": "5" });
      res.end(JSON.stringify(v));
    };
    const error = (status, type, message) => send(status, { type: "error", error: { type, message } });
    if (req.headers.authorization !== `Bearer ${c.key}`) return error(401, "authentication_error", "invalid key");
    if (req.method === "GET") return send(200, { id: decodeURIComponent(req.url.split("/").pop().split("?")[0]), type: "model" });
    c.requests.push({ headers: req.headers, body: data });
    const a = c.answers.shift() ?? { say: ["嗯"] };
    if (a.ms) await sleep(a.ms);
    if (a.status) return error(a.status, a.type ?? "api_error", a.error ?? "x");
    send(200, {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: data.model,
      stop_reason: a.stop_reason ?? "end_turn",
      content: a.stop_reason
        ? [{ type: "text", text: '{"say":["半' }]
        : [
            { type: "thinking", thinking: "", signature: "s" },
            { type: "text", text: JSON.stringify({ remember: [], forget: [], later: null, ...a }) },
          ],
      usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 5000, cache_creation_input_tokens: 200 },
    });
  });
  return Object.assign(c, server);
}

export async function fakeOllama({ models = [], port = 0 } = {}) {
  const o = { models, asked: [], pulls: 0, broken: 0, answers: [] };
  const server = await listen(async (req, res) => {
    const data = await body(req);
    const send = (v) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(v)));
    if (req.url === "/api/tags") return send({ models: o.models.map((name) => ({ name })) });
    if (req.url === "/api/pull") {
      o.pulls++;
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      const part = (digest, completed, total) => res.write(JSON.stringify({ status: `pulling ${digest}`, digest, total, completed }) + "\n");
      res.write('{"status":"pulling manifest"}\n{"status":"pulling a","dig'); await sleep(10); res.write('est":"a","total":900}\n');
      part("a", 450, 900); part("b", 50, 100);
      if (o.broken-- > 0) return res.end('{"error":"connection reset"}\n');
      part("a", 900, 900); part("b", 100, 100);
      o.models.push(data.model);
      return res.end('{"status":"success"}');
    }
    o.asked.push(data);
    const a = o.answers.shift() ?? { say: ["嗯"] };
    if (a.ms) await sleep(a.ms);
    send(a.error ? { error: a.error } : { message: { role: "assistant", content: typeof a === "string" ? a : JSON.stringify(a) }, done: true });
  }, port);
  return Object.assign(o, server);
}

export async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited too long for: ${check}`);
    await sleep(5);
  }
}
export { sleep };
