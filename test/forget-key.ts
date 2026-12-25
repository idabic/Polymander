// A hub that runs as a program puts the key for its chats in the real password store. This takes it out again after a test.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { systemSecrets } from '../src/hub/secrets.ts';

export async function forgetKey(dir: string): Promise<void> {
  const db = new DatabaseSync(join(dir, 'commander.sqlite'));
  const row = db.prepare("SELECT value FROM settings WHERE key = 'chatKey'").get() as { value: string } | undefined;
  db.close();
  if (!row) throw new Error('The hub did not make a key for its chats.');
  const secrets = systemSecrets(dir);
  if (!(await secrets.get(`chats.${row.value}`))) throw new Error('The key is not in the password store.');
  await secrets.delete(`chats.${row.value}`);
}
