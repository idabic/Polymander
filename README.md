<img src="assets/logo.png" alt="Polymander logo" width="120">

# Polymander

A two-panel commander for macOS and Linux that chats with models from several AI vendors. You choose the model for each chat, and you can change it in the middle of a chat.

> I wanted my own AI terminal for my agents, and the best way to get it was to employ said agents to build it the way we would all enjoy using it, with some retro looks in there XD

**This is an early version (0.1).** Expect rough edges and changes.

![Polymander in the Blue 1994 theme, with a list of chats and three chats beside each other](docs/images/blue-1994.png)

| Grey 2002 | Modern | A Claude Code panel |
| --- | --- | --- |
| ![The same chats in the Grey 2002 theme](docs/images/grey-2002.png) | ![The same chats in the Modern theme](docs/images/modern.png) | ![A chat with Claude Code beside it](docs/images/claude-code.png) |

The chats in these pictures are made up.

## What is in it

- Chats with Claude, OpenAI, OpenRouter, Ollama and a ChatGPT plan (Plus or Pro)
- Panels that run your own Claude Code in a terminal, so you can use a Claude plan. If it is missing, the panel can install it. Projects go in `~/Polymander`, unless you choose another folder. [How this works](docs/claude-code.md)
- Open models on your own computer: the app gets Ollama, shows which models fit, and downloads them. [How this works](docs/ollama.md)
- A list of chats with model, state and cost, and up to eight chat panels beside each other
- Every divider can be moved, and the list and extra panels can be hidden. A hidden chat goes on writing
- Three themes: Blue 1994, Grey 2002 and Modern
- Everything works with the keyboard alone, and with the mouse alone

Projects, agents and tools are planned for later steps.

## Start it

There are no ready-made downloads at the moment, so you start it from the source. You need Git and Node.js 24 or newer.

```bash
git clone https://github.com/idabic/Polymander.git
cd Polymander
npm install
npm start
```

On Linux, `npm install` may have to compile the terminal part, which needs Python, `make` and a C++ compiler. You also need `secret-tool` (package `libsecret-tools`) and a password keyring such as GNOME Keyring. Use a normal user and not root.

Then press F9 and add an API key, sign in with ChatGPT, or press "Models on this computer".

On a Mac, `npm run app` makes an app in the `release` folder that you can open with a double click. `npm run installers` makes DMG files for both kinds of Mac and a .deb in `release/installers`. Apple has not checked these apps, so another Mac stops them the first time. To allow one, go to System Settings, Privacy & Security, and press Open Anyway.

## Keys

The arrow keys move through panels while the command line is empty. With text in it, they move in the text.

On Linux, use Control where the table says Command, and Alt Shift instead of Option Command. In a Claude Code panel the Control keys go to Claude Code, so use the function keys there, and Control Shift C and V to copy and paste.

| Key | What it does |
| --- | --- |
| F1, Command 1 | Help |
| F2, Command 2 | Change the model of this chat |
| F3, Command 3 | Open a chat beside this one |
| F4, Command 4 | Open Claude Code in a folder |
| F7, Command N | New chat |
| F9, Command , | Settings |
| F10, Command 0 | Hide or show the list |
| Up, Down, Enter | Move in the list and open a chat, or scroll a chat. At the end, go on to the buttons |
| Left, Right | Panel on that side |
| Arrows on a button | Next button in that direction. Enter presses it, Escape goes back |
| Command C, Command A | Copy the selected text, or select the whole chat. There is a right-click menu too |
| Tab | Next panel |
| Control Tab | Next panel, also from Claude Code, which uses Tab itself |
| Escape, Command . | Stop the reply |
| Option Command Left, Right | Move the divider of this panel |
| Command W | Hide this panel |

## How it is built

The **hub** (`src/hub`) is a program of its own. It holds the chats, the settings and one module for each vendor. The **window** (`src/window`) shows what the hub sends and never talks to a vendor. They exchange JSON lines over a local socket that only your own user can open. The app starts the hub, but `npm run hub` also runs it alone.

To add a vendor, write a module with the interface in `src/hub/vendors/types.ts` and list it in `src/hub/vendors/index.ts`. The window does not change. To add a theme, add an entry to `src/window/themes.ts`.

## Where your data is

- Chats and settings: `~/Library/Application Support/Polymander Hub/commander.sqlite`, or `~/.local/share/polymander/commander.sqlite` on Linux
- Keys, sign-ins and the key for your chats: the macOS Keychain, or the password keyring of the Linux desktop (GNOME Keyring, KWallet or another one), under "Polymander". They are never in the SQLite file or in a log. Without a keyring the app does not start on Linux, and says why

Your messages, chat titles and settings are encrypted in the SQLite file (AES-256-GCM). The key for them is made on your computer and is only in the Keychain or keyring. Times, model names, token counts and costs are not encrypted. **A copy of the file cannot be opened without that key**, so a backup of your chats needs the Keychain or keyring too. Claude Code keeps its own conversations in its own folder, and Polymander does not encrypt those.

The hub reads the Keychain through Apple's `security` program, and the Linux keyring through `secret-tool`. Any program that runs as your user can do the same, so this protects keys and chats when somebody gets a copy of the files or a backup, but not from harmful software that already runs under your name.

Your messages go to the vendor of the chosen model. When you change the model, the new vendor receives the earlier messages of that chat too.

## Costs

Claude and OpenAI prices come from a table in `src/hub/pricing.ts`, which has to be updated when prices change. OpenRouter reports the real cost. Where no price is known, the app shows tokens. A plus sign after a cost means that at least one reply ended before the vendor reported its use, so the real cost is higher.

## Tests

```bash
npm run check
```

This checks the types, tests the hub and every vendor module against local fake servers, and drives the real app. No test needs a key or reaches a vendor, and none starts or installs the real Claude Code or Ollama.

More: [Claude Code panels](docs/claude-code.md), [open models with Ollama](docs/ollama.md), [ChatGPT sign-in](docs/chatgpt-sign-in.md)

## Licence

[Apache License 2.0](LICENSE). Copyright 2026 Ivan Dabic.

The app contains other people's libraries and fonts under their own licences. `npm run build` collects them in `dist/THIRD-PARTY-NOTICES.txt`, and every packaged app carries that file.

Polymander is not made or endorsed by Anthropic, OpenAI, OpenRouter or Ollama.
