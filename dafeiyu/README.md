# 大肥鱼

A chat companion for WeChat that texts like a friend: short messages, a few at a time, with typing pauses, a memory, and now and then a message of its own.

There are two ways to talk to it, and both use the same personality (`brain.js`):

- **Test page** (`index.html`): a WeChat-style chat on claude.ai. Nothing to install.
- **WeChat** (`wechat/`): a program that runs on your PC and answers inside WeChat.

## Put it in WeChat

1. **Check that your WeChat has ClawBot.** On your phone: 我 (Me) > 设置 (Settings) > 插件 (Plugins). WeChat has to be 8.0.70 or newer. ClawBot is WeChat's own plugin for connecting an AI. It is reported to work only for accounts registered in mainland China (+86) or Hong Kong. If it isn't there, the steps below can't work.
2. **Install Node.js** (the LTS version) from https://nodejs.org.
3. **Double-click `start-windows.bat`.** On a Mac, open Terminal in this folder and run `npm ci && npm start`.
4. **Give it a Claude API key** when it asks. Create one at https://platform.claude.com/keys/api-keys. This is a separate account from a Claude subscription, with its own billing. The key stays on your PC. If you use Anthropic's command line tool, you can sign in with that instead:
   `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`
5. **Scan the QR code** with WeChat and confirm. If your phone shows a number, type it into the window.
6. **Write to ClawBot in WeChat.** You can give that contact the name 大肥鱼.

Leave the window open. Closing it, or Ctrl+C, puts 大肥鱼 to sleep.

## Change how it talks

Open `persona.txt` in Notepad. It has three parts: 性格 (personality), 怎么叫我 (what it calls you) and 说话样本 (chats and comments whose tone it should copy). Save, and the next answer uses it.

Or try things out on the test page first, then press 复制设定给微信版 there and paste over everything in `persona.txt`.

## Keep it running

- **Sleep.** A sleeping PC can't answer. In Windows, go to Settings > System > Power and set sleep to "Never" while plugged in.
- **Start with Windows.** Press Win+R, type `shell:startup`, and put a shortcut to `start-windows.bat` in the folder that opens.
- **At night.** With the PC off, nobody answers. What you wrote is picked up when it starts again.

## Limits

- It can't write first once you've been silent for 24 hours. That is reported to be a WeChat rule for bots.
- It chats one to one, not in groups.
- It can't see photos, videos or files. It reads voice messages when WeChat turns them into text.
- Tencent can change or stop this connection at any time.

## Cost

By my estimate an answer costs 1 to 3 US cents with Claude Opus 5.6. The window shows the running total for the day. In `settings.json`:

- `dailyBudget`: the most it may spend in a day, in dollars. Then it says so and stops until tomorrow.
- `model`: `claude-sonnet-5-6` costs half as much.

## Your chats

Everything is kept in the `data` folder on your PC as plain text, including the WeChat login and the API key. Never share that folder. Messages pass through WeChat and Anthropic; with Claude Opus 5.6, Anthropic keeps them for 30 days.

## For developers

`npm test` runs it all against a fake WeChat and a fake Claude. The calls in `wechat/ilink.js` follow Tencent's MIT-licensed plugin, `@tencent-weixin/openclaw-weixin` 2.4.10.
