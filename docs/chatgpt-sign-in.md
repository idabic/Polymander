# ChatGPT sign-in

`src/hub/vendors/chatgpt.ts` lets people with ChatGPT Plus or Pro use their plan in this app, through OpenAI's public "Sign in with ChatGPT" flow for open-source and personal local projects.

## Why it does not use OpenAI's kit

OpenAI offers a kit for this. Its licence, "Sign-in with ChatGPT DevKit Noncommercial License v1.0", allows noncommercial use only, and changed copies must keep that licence. That does not fit together with a normal open-source licence such as Apache 2.0 or MIT. The module here is written from the public protocol pages and contains no code from the kit.

## How it works

1. The hub opens a port on 127.0.0.1 and the app opens OpenAI's page in the browser.
2. The browser comes back to that port with a code. The hub checks the state, exchanges the code (PKCE), and verifies the ID token.
3. Tokens are kept in the macOS Keychain, or in the password keyring on Linux. They are renewed by one request at a time, because each renewal token works once.
4. Signing out ends the session at OpenAI and deletes the tokens. The registration stays for the next sign-in.

## Which accounts work

The sign-in is made for ChatGPT Plus and Pro. OpenAI can refuse Business workspaces.

## Sources

- https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt
- https://developers.openai.com/siwc/token-sharing-open-source/sign-in
- https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference
- https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery
- https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
- https://developers.openai.com/siwc/token-sharing-open-source/token-reference
- https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions
- https://developers.openai.com/siwc/ui-ux-guidelines
- https://auth.openai.com/.well-known/openid-configuration
- https://github.com/openai/sign-in-with-chatgpt-devkit (licence)
