/** A failure that trying again will not fix. Its message tells the owner what to do. */
export class Trouble extends Error {}

/** WeChat answered, but said no. `code` is its ret/errcode. */
export class WeChatError extends Error {
  /**
   * @param loggedOut  the connection has to be set up again
   * @param tooFast    too many messages in a short time: wait, then go on
   */
  constructor(what, code, reason = "", { loggedOut = false, tooFast = false } = {}) {
    super(`${what}: ${code} ${reason}`.trim());
    Object.assign(this, { code, reason, loggedOut, tooFast });
  }
}
