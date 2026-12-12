/** Copies the board's invite link. Resolves true on success. */
export async function copyBoardLink(roomId: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}/b/${roomId}`);
    return true;
  } catch {
    return false;
  }
}
