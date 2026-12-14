/** Writes pending notes, then quits; quits anyway after `ms` so a hanging or failed write cannot keep the app open. */
export async function flushThenQuit(flush: () => Promise<void>, quit: () => unknown, ms = 2000): Promise<void> {
  let t: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([flush().catch(() => undefined), new Promise<void>((r) => (t = setTimeout(r, ms)))]);
  clearTimeout(t);
  await quit();
}
