# Open models with Ollama

[Ollama](https://ollama.com) is a free program that runs open models on your own computer. Polymander can set it up, so you do not need the Terminal.
Open Settings (F9) and press "Models on this computer". It is also in the app menu and in the model list (F2).

## What happens when you press the buttons

- **Get Ollama** downloads the file that Ollama's own install script uses, `https://ollama.com/download/Ollama-darwin.zip`. The app is installed only when it is signed by Ollama (Apple team 3MU9H2V9Y9) and passes Gatekeeper, the check of macOS. Otherwise it is deleted. It goes to Applications, or to the Applications folder in your home folder when the first one is locked. An Ollama that is there already is never replaced.
- **Start Ollama** opens it in the menu bar. Ollama or macOS may ask you something the first time.
- **Download** asks Ollama to get the model. A download that was cancelled goes on from there the next time.
- **Remove** deletes the model from this computer after a second question.

Nothing is downloaded, started or removed before you press a button. To remove Ollama itself, see [its page for macOS](https://docs.ollama.com/macos).

## Which model fits

The app compares the size of the model, plus some working memory, with the memory of this computer. Up to half of the memory "fits", up to two thirds is "tight", and more is "too big". This is a rough guide: a long chat needs more. A download must also leave about 3 GB of the disk free.

The short list and its sizes are in `src/hub/local-models.ts` and were checked on 22 December 2026. The exact size is read from Ollama's library before each download. Any other model from [the library](https://ollama.com/library) can be found by name.

Models with "cloud" in their name run on Ollama's servers and not on this computer, so they are not offered here.

Sources: [install script](https://ollama.com/install.sh), [API](https://github.com/ollama/ollama/blob/main/docs/api.md), team id in the recipes of [AutoPkg](https://github.com/autopkg/dataJAR-recipes/blob/master/Ollama/Ollama.download.recipe) and [Installomator](https://github.com/Installomator/Installomator/blob/main/fragments/labels/ollama.sh)

## On Linux

Ollama for Linux has no signature like the one on a Mac. Polymander takes the archive from [Ollama's release page](https://github.com/ollama/ollama/releases), which is also where Ollama's own install script gets it, and compares it with the SHA-256 checksum that GitHub shows there. It is about 1.8 GB and needs about 8 GB of free space while it is unpacked.

It goes to `~/.local/share/polymander/ollama`, so it needs no administrator password and no system service. After a restart of the computer, press "Start Ollama". An Ollama in `/usr/local/bin`, `/usr/bin` or `~/.local/bin` is used instead when there is one.
