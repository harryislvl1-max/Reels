// Everything the bot keeps, as plain files in the data folder on this PC.

import fs from "node:fs";
import path from "node:path";

const read = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Write a whole file so that a power cut leaves the old one or the new one. */
function write(file, value) {
  const temp = `${file}.new`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 1), { mode: 0o600 });
  for (let tries = 1; ; tries++) {
    try {
      return fs.renameSync(temp, file);
    } catch (e) {
      // On Windows a virus scanner can hold on to a file for a moment.
      if (tries > 30 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

/** Text from a file a person edited: UTF-8, or what older Chinese Windows saves. */
export function readText(file) {
  const bytes = fs.readFileSync(file);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

export function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const at = (name) => path.join(dir, name);
  const files = { state: at("state.json"), account: at("wechat-login.json"), log: at("chat.jsonl"), key: at("claude-key.json") };

  const state = {
    cursor: "", // how far we have read in WeChat
    seen: [],
    person: "",
    contextToken: "",
    heardAt: 0,
    notes: [], // what 大肥鱼 remembers
    plan: null,
    spent: null,
    ...read(files.state),
  };

  // One line per message, only ever added to. A half-written last line is skipped.
  // Kept in order of time: a bubble that was on its way when the person wrote
  // again belongs before their message.
  const log = [];
  if (fs.existsSync(files.log)) {
    for (const line of fs.readFileSync(files.log, "utf8").split("\n")) {
      try {
        if (line) log.push(JSON.parse(line));
      } catch {}
    }
    log.sort((a, b) => a.at - b.at);
  }

  return {
    state,
    log,
    save: () => write(files.state, state),
    append(entry) {
      let i = log.length;
      while (i > 0 && log[i - 1].at > entry.at) i--;
      log.splice(i, 0, entry);
      fs.appendFileSync(files.log, JSON.stringify(entry) + "\n", { mode: 0o600 });
    },
    account: () => read(files.account),
    updateAccount: (account) => write(files.account, account),
    saveAccount(account) {
      write(files.account, account);
      // A new login starts a new message queue.
      Object.assign(state, { cursor: "", contextToken: "", seen: [] });
      write(files.state, state);
    },
    key: () => read(files.key)?.key ?? "",
    saveKey: (key) => write(files.key, { key }),
  };
}
