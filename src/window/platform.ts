// What differs between a Mac and Linux in the window.

/** A getter, because the tests change it. */
export const onMac = (): boolean => navigator.userAgent.includes('Mac');

/** The key for shortcuts: Command on a Mac, Control elsewhere. */
export const isShortcut = (e: KeyboardEvent): boolean => (onMac() ? e.metaKey : e.ctrlKey);

/** Names of keys are written for a Mac and changed here for other keyboards. */
export const keyNames = (s: string): string => (onMac() ? s : s.replaceAll('Option Command', 'Alt Shift').replaceAll('Command', 'Control'));
