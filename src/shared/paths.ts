import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** Where the hub keeps its SQLite file and socket. POLYMANDER_HOME is for tests and second copies. */
export function dataDir(): string {
  if (process.env.POLYMANDER_HOME) return process.env.POLYMANDER_HOME;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Polymander Hub');
  const { XDG_DATA_HOME = '' } = process.env;
  return join(isAbsolute(XDG_DATA_HOME) ? XDG_DATA_HOME : join(homedir(), '.local', 'share'), 'polymander');
}
/** Where the user's projects go, until they choose another folder. It is not in Documents, because macOS asks for permission there and iCloud may copy it. */
export const projectsFolder = (): string => (process.env.POLYMANDER_HOME ? join(process.env.POLYMANDER_HOME, 'projects') : join(homedir(), 'Polymander'));
export const socketPath = (dir = dataDir()): string => join(dir, 'hub.sock');
