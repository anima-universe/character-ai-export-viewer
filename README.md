# Character.AI export viewer

Open your Character.AI data export and read your characters and chats — in your own browser. The file is read on
your device; nothing is uploaded anywhere.

**Use it online, free and without an account: [amavie.ai/character-ai-export](https://amavie.ai/character-ai-export).**
This repository is the same reader as open source, so you can check what it does with your file or run it yourself.

## The password of the ZIP

The archive Character.AI emails you is locked, and its help page does not say with what. The password is usually the
email address of your Character.AI account in lowercase letters — not the password you sign in with. Many built-in
unzip tools refuse such a file; this viewer reads both kinds of ZIP encryption (the classic one and AES) in the
browser, and the password never leaves your device.

## What it opens

- **Character.AI data export** — the ZIP, locked or not, or the JSON files inside it: the characters you created and
  the messages of every chat, with dates.
- **Perchance AI chats** — the whole export of AI Character Chat (`.json.gz` or `.json`), one chat (`.json` or `.txt`),
  the emergency copy of a chat that no longer loads (`.cbor.gz`) and the saved chat of the simpler chat pages. Which
  button saves what, and the same viewer online: [amavie.ai/perchance-export](https://amavie.ai/perchance-export).
- **Janitor AI chats** — the files that browser extensions save (`.json`, `.jsonl`, `.txt`, `.md`, `.epub`) and the reply
  of the site itself copied from the developer tools. Janitor AI has no export button of its own; both ways to get a file
  are explained at [amavie.ai/janitor-ai-export](https://amavie.ai/janitor-ai-export).
- **Character cards** — PNG cards with the card inside (SillyTavern, Chub, JanitorAI, RisuAI, Agnai, Backyard AI) and
  card JSON.
- **Chat exports** — SillyTavern `.jsonl` chats, WhatsApp and Telegram exports, plain text.
- **Assistant exports** — the data archives of ChatGPT, Claude, DeepSeek and Grok: every conversation, both sides.

## Run it yourself

```bash
npm install
npm run dev     # opens the viewer at http://localhost:5173
npm test        # format tests
npm run build   # static files in dist/ — host them anywhere
```

Requires Node.js 20 or newer. No server, no analytics, no network requests: the page reads the file with the File API
and unzips it with [fflate](https://github.com/101arrowz/fflate).

## Use the reader in your own code

```ts
import { readImportFile } from './src/lib/parse';

// file: a File from <input type="file">; password: only for a locked ZIP. Without it a locked file throws an
// ImportError with the code 'locked', with a wrong one — 'wrong_password'.
const reading = await readImportFile(file, password);
if (reading.kind === 'pick') {
  // Character.AI export: reading.pick.characters, reading.pick.chats (messages with role, name, text, time)
} else if (reading.kind === 'request') {
  // one card or one chat: reading.request.card_json, reading.request.chat;
  // reading.whole — the same chat as a pick, every message of it
}
```

## Where it comes from

The reader is the one [Amavie](https://amavie.ai) uses to bring a character and a conversation over from another app;
`src/lib` is mirrored from Amavie's codebase, so fixes land there first. Issues and pull requests are welcome.

Amavie is a universe of AI characters who remember you and live their own lives — chat with them and play roleplay
scenes on the [web](https://amavie.ai) and in the Android app.

## License

MIT — see [LICENSE](LICENSE).
