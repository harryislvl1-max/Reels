// The conversation: collects what the person sends, waits until they are done,
// asks its brain, and sends the answer back bubble by bubble, the way a person would.

import { randomUUID } from "node:crypto";
import { followUpAt, typingMs, updateNotes } from "../brain.js";
import { WeChatError, readMessage } from "./ilink.js";
import { Trouble } from "./trouble.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const SEEN = 300; // message ids kept, to ignore anything WeChat delivers twice

/** Thrown out of run() when WeChat wants a new QR scan. */
export class LoggedOut extends Error {}

const sleep = (ms, signal) =>
  new Promise((done, stop) => {
    if (signal?.aborted) return stop(signal.reason);
    const t = setTimeout(finish, ms);
    function finish() {
      signal?.removeEventListener("abort", cut);
      done();
    }
    function cut() {
      clearTimeout(t);
      stop(signal.reason);
    }
    signal?.addEventListener("abort", cut, { once: true });
  });

/** 0.0135 as "1.4 US cents", 2.5 as "$2.50", nothing for nothing. */
const money = (dollars) => (dollars >= 1 ? `$${dollars.toFixed(2)}` : `${(dollars * 100).toFixed(1)} US cents`);

const today = () => new Date().toLocaleDateString("sv"); // 2026-12-27, local time

export class Bot {
  /**
   * @param link      an ILink
   * @param think     from makeThinker or makeLocalThinker
   * @param store     from openStore: {state, log, save(), append(entry)}
   * @param settings  () => the current persona settings
   * @param owner     WeChat id of the person who scanned; nobody else gets answers
   * @param say       prints a line for the owner
   * @param pace      1 is human speed; tests use less
   */
  constructor({ link, think, store, settings, owner, budget = 3, say = console.log, pace = 1 }) {
    Object.assign(this, { link, think, store, settings, owner, budget, say, pace });
    this.round = null; // the AbortController of the answer being worked on
    this.sending = null; // settles once the latest bubble is sent and in the log
    this.sendingAt = 0;
    this.quietUntil = 0; // while WeChat says "too fast", send one block, not many bubbles
    this.warnedAt = 0;
  }

  // -------------------------------------------------------------- receiving

  /** Runs until `signal` aborts. Throws LoggedOut when a new scan is needed. */
  async run(signal) {
    this.signal = signal;
    this.fatal = null;
    await this.link.hello().catch(() => {});
    if (this.store.log.at(-1)?.who === "me") this.wake(); // left unanswered last time
    else this.armFollowUp();

    const { state } = this.store;
    let failures = 0;
    let expired = 0;
    let timeout = 35_000;
    try {
      while (!signal.aborted) {
        if (this.fatal) throw this.fatal;
        try {
          const r = await this.link.getUpdates(state.cursor, { signal, timeout });
          if (failures >= 3) this.say("WeChat is back.");
          failures = expired = 0;
          timeout = r.timeout || timeout;
          const fresh = r.messages.filter((m) => this.receive(m));
          if (r.cursor !== state.cursor || r.messages.length) {
            state.cursor = r.cursor;
            this.store.save();
          }
          if (fresh.length) this.wake();
        } catch (e) {
          if (signal.aborted) break;
          if (e instanceof WeChatError && e.loggedOut) {
            // It can recover by itself, so do not ask for a scan straight away.
            if (++expired >= 3) throw new LoggedOut();
            await sleep(MIN * this.pace, signal).catch(() => {});
            continue;
          }
          failures++;
          if (failures === 3) this.say(`Cannot reach WeChat, trying again until it works. (${e.message})`);
          await sleep(failures < 3 ? 2_000 * this.pace : 30_000 * this.pace, signal).catch(() => {});
        }
      }
    } finally {
      this.round?.abort();
      clearTimeout(this.timer);
      clearTimeout(this.followUp);
      await this.link.goodbye().catch(() => {});
    }
  }

  /** Put one WeChat message in the log. Returns false for anything not worth answering. */
  receive(m) {
    const { state } = this.store;
    if (m.message_type === 2 || (this.owner && m.from_user_id !== this.owner)) return false;
    if (m.message_id) {
      if (state.seen.includes(m.message_id)) return false;
      state.seen = [...state.seen, m.message_id].slice(-SEEN);
    }
    state.person = m.from_user_id;
    if (m.context_token) state.contextToken = m.context_token;
    const text = readMessage(m);
    if (!text) return false;

    // WeChat's clock and this PC's can differ, but the order must stay right.
    const now = Date.now();
    const at = Math.max(Math.min(m.create_time_ms || now, now), this.store.log.at(-1)?.at ?? 0, this.sendingAt + 1);
    state.heardAt = at;
    state.plan = null;
    this.store.append({ who: "me", text, at });
    return true;
  }

  // -------------------------------------------------------------- answering

  /** Something new came in: drop what we were doing and answer after a pause. */
  wake(pause = 3_000) {
    clearTimeout(this.followUp);
    clearTimeout(this.timer);
    this.round?.abort();
    const round = (this.round = new AbortController());
    // People send one thought in several messages, so wait for the rest.
    this.timer = setTimeout(() => {
      this.answer(round.signal).catch((e) => {
        if (!round.signal.aborted) this.trouble(e);
      });
    }, pause * this.pace);
  }

  async answer(signal) {
    const { state, log } = this.store;
    await this.sending; // it has to know what it just said
    signal.throwIfAborted();
    if (state.spent?.day !== today()) state.spent = { day: today(), dollars: 0, replies: 0 };
    if (state.spent.dollars >= this.budget) {
      this.say(`Today's limit of $${this.budget} is used up. 大肥鱼 answers again tomorrow, or raise dailyBudget in settings.json.`);
      if (state.spent.told) return;
      state.spent.told = true;
      return this.deliver(["今天的额度聊完了", "明天再说"], signal);
    }

    const stopTyping = this.showTyping(signal);
    try {
      const began = Date.now();
      const notes = state.notes;
      const { reply, cost, stopped } = await this.think({ settings: this.settings(), notes, log, signal });
      state.spent.dollars += cost;
      state.spent.replies++;
      this.store.save();
      signal.throwIfAborted();
      if (!reply?.say.length) {
        this.say(`No answer came back (${stopped ?? "empty"}).`);
        return await this.deliver(["这个我接不上 换个话题"], signal);
      }

      state.notes = updateNotes(notes, reply);
      this.store.save();
      const sent = await this.deliver(reply.say, signal, { began, plan: reply.later });
      signal.throwIfAborted(); // they wrote during the last bubble: no follow-up
      const at = sent && followUpAt(reply.later);
      state.plan = at ? { at, say: reply.later.say } : null;
      this.store.save();
      this.armFollowUp();
      const { replies, dollars } = state.spent;
      this.say(`${sent} sent. Today: ${replies} answers${dollars ? `, about ${money(dollars)}` : ""}.`);
    } finally {
      stopTyping();
    }
  }

  /** Send bubbles one at a time, typing in between. Returns how many went out. */
  async deliver(bubbles, signal, { began = 0, plan, later } = {}) {
    let queue = Date.now() < this.quietUntil ? [bubbles.join("\n")] : [...bubbles];
    let spare = began && Date.now() - began; // waiting for the answer already looked like typing
    let sent = 0;
    let held = 0;
    while (queue.length) {
      const text = queue.shift();
      await sleep(Math.max(0, typingMs(text) * this.pace - spare), signal);
      spare = 0;
      const at = (this.sendingAt = Date.now());
      const more = { ...(later && { later }), ...(!queue.length && plan && { plan }) };
      const going = this.send(text, signal).then((outcome) => {
        if (outcome === "sent") this.store.append({ who: "fish", text, at, ...more });
        return outcome;
      });
      this.sending = going.catch(() => {});
      const outcome = await going;
      if (outcome === "too fast") {
        if (++held > 5) {
          this.say("WeChat keeps saying 大肥鱼 writes too fast. Gave up on this answer.");
          break;
        }
        // Hold back, then send whatever is left as a single message.
        this.quietUntil = Date.now() + 10 * MIN * this.pace;
        queue = [[text, ...queue].join("\n")];
        await sleep(MIN * this.pace, signal);
        continue;
      }
      if (outcome === "lost") break;
      sent++;
      if (queue.length) this.typeAgain?.();
    }
    return sent;
  }

  /** One message, tried again on network trouble. "sent", "too fast" or "lost". */
  async send(text, signal) {
    const { state } = this.store;
    const id = `dafeiyu-${randomUUID()}`; // the same for every try, so it cannot arrive twice
    for (let tries = 1; ; tries++) {
      signal.throwIfAborted();
      try {
        // Not cancelled half way: once it is on its way it counts as sent.
        await this.link.sendText(state.person, text, state.contextToken, id);
        return "sent";
      } catch (e) {
        if (e instanceof WeChatError) {
          if (e.loggedOut) {
            this.fatal = new LoggedOut();
            return "lost";
          }
          if (e.tooFast) return "too fast";
          this.say(`WeChat did not take the message (${e.message}). It should work again after you write to 大肥鱼.`);
          return "lost";
        }
        if (tries >= 4) {
          this.say(`Could not send: ${e.message}`);
          return "lost";
        }
        await sleep(2_000 * tries * this.pace, signal);
      }
    }
  }

  /** Shows 对方正在输入 until the returned function is called. */
  showTyping(signal) {
    const { state } = this.store;
    let on = true;
    // Only decoration: whatever goes wrong here must never stop an answer.
    const show = async (yes) => {
      try {
        this.ticket ||= await this.link.typingTicket(state.person, state.contextToken);
        if (this.ticket && on === yes) await this.link.sendTyping(state.person, this.ticket, yes);
      } catch {
        this.ticket = "";
      }
    };
    show(true);
    const again = setInterval(() => show(true), 5_000 * this.pace); // it fades by itself
    this.typeAgain = () => show(true); // and a new message clears it
    const stop = () => {
      if (!on) return;
      on = false;
      clearInterval(again);
      show(false);
    };
    signal.addEventListener("abort", stop, { once: true });
    return stop;
  }

  // ------------------------------------------------------------- follow-ups

  /** Set the clock for the line it planned to send if nobody answers. */
  armFollowUp() {
    clearTimeout(this.followUp);
    const { state } = this.store;
    const plan = state.plan;
    if (!plan) return;
    // Too late to make sense, or past WeChat's 24 hours: let it go.
    const missed = () => Date.now() - plan.at > 3 * HOUR || Math.max(Date.now(), plan.at) - state.heardAt > 23.5 * HOUR;
    const drop = () => {
      state.plan = null;
      this.store.save();
    };
    if (missed()) return drop();
    this.followUp = setTimeout(async () => {
      if (state.plan !== plan) return;
      const late = missed(); // the PC may have been asleep in between
      drop();
      if (late) return;
      const round = (this.round = new AbortController());
      await this.deliver([plan.say], round.signal, { later: true }).catch(() => {});
    }, Math.max(8_000 * this.pace, plan.at - Date.now())); // at start, first see whether they wrote meanwhile
  }

  // ---------------------------------------------------------------- trouble

  /** An answer failed. Tell the owner here, and once in WeChat, so silence is explained. */
  async trouble(e) {
    this.say(e instanceof Trouble ? e.message : `Could not get an answer: ${e.message}`);
    if (Date.now() - this.warnedAt < 30 * MIN * this.pace) return;
    this.warnedAt = Date.now();
    const { state } = this.store;
    await this.link
      .sendText(state.person, "（大肥鱼掉线了，去电脑的窗口里看看原因）", state.contextToken)
      .catch(() => {});
  }
}
