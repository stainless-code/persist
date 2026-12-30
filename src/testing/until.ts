/**
 * Waits until something is so, for as long as a busy machine may need. A test that waits for
 * a fixed time instead fails there. After the limit it goes on, and the next `expect` says
 * what is missing. Test-only; not shipped in `dist/`.
 */
export async function until(isSo: () => unknown): Promise<void> {
  const end = Date.now() + 4000;
  while (!isSo() && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 1));
}
