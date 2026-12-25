# Claude Code panels

A Claude Code panel runs the Claude Code that is installed on your computer, unmodified, in a terminal beside your chats.
This is the way to use a Claude plan (Pro, Max and so on) in Polymander. The chat panels need an API key for Claude.

## Why it works this way

Some apps take the sign-in token of a Claude plan from the browser or from Claude Code, and send their own requests with it.
Anthropic does not allow that. Its [legal page](https://code.claude.com/docs/en/legal-and-compliance), read on 22 December 2026, says that developers may not
offer a Claude.ai login in their own apps, route requests through plan credentials for their users, or collect, store or
pass on Claude.ai credentials or session tokens. The same page says that this does not prevent you from signing in to the
unmodified Claude Code with your own subscription.

## What Polymander does and does not do

- It finds the `claude` program and starts it through your own shell, in the folder that you choose.
- It carries your keys to the program and the program's output to the window.
- It never looks for, reads, stores or logs Claude's sign-in. You sign in inside Claude Code, on Anthropic's own page.
- It keeps recent output in memory only. On disk it keeps the panel's folder and place, and nothing that was typed or shown.
- It does not change or restrict Claude Code.
- If Claude Code is missing, the panel offers to install it. Only when you press "Install Claude Code" or Enter, it runs [Anthropic's own install command](https://code.claude.com/docs/en/setup) in the panel, where you can see it: `curl -fsSL https://claude.ai/install.sh | bash`. That downloads about 340 MB, installs into your home folder and needs no password. Control C stops it.

## Plan or API key

If `ANTHROPIC_API_KEY` is set in your shell, Claude Code can use that key instead of your plan. Type `/status` in the panel to see which one it uses.

## The projects folder

Polymander makes a folder named `Polymander` in your home folder when it starts for the first time. F4 has it selected already, so Enter starts Claude Code there. Choose "Another folder" to work somewhere else.
It is not in Documents, because macOS asks for permission there and iCloud may copy it. If you delete it, it comes back only when you open it from F4.

## Keys

Every key goes to Claude Code, except the function keys, the Command shortcuts and Control Tab, which goes to the next panel. On Linux the Control shortcuts go to Claude Code too, and Control Shift C and V copy and paste.
Hiding a panel does not stop Claude Code. Closing it does, and so does quitting Polymander.
Afterwards, "Continue" runs `claude --continue`, which picks up the last conversation in that folder.

Polymander is not made or endorsed by Anthropic.
