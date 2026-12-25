// Starts the hub as its own program. With --with-app it ends when the app that started it is gone.
import { redact } from './errors.ts';
import { AlreadyRunning, startHub } from './server.ts';

try {
  const hub = await startHub();
  let ending = false;
  const end = (): void => {
    if (ending) return;
    ending = true;
    setTimeout(() => process.exit(1), 5000).unref();
    void hub.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGINT', end);
  process.on('SIGTERM', end);
  if (process.argv.includes('--with-app')) process.stdin.on('end', end).on('error', end).resume();
  else console.log('The hub is running. Press Control-C to end it.');
} catch (e) {
  console.error(redact(e instanceof Error ? e.message : String(e)));
  process.exit(e instanceof AlreadyRunning ? 2 : 1);
}
