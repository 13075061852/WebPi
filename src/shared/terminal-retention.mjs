export const transcriptBytes = 16 * 1024 * 1024;
export const restoreBytes = 4 * 1024 * 1024;
export const commandLimit = 500;
export const commandBytes = 256 * 1024;

const encoder = new TextEncoder();

// Bound the actual UTF-8 JSON stored in the index, including quotes and escapes.
// Keep the most recent consecutive commands in their original order.
/** @param {readonly unknown[]} commands */
export function recentCommands(commands) {
  let remaining = commandBytes - 2;
  const tail = [];
  for (let i = commands.length - 1; i >= 0 && tail.length < commandLimit; i--) {
    const command = commands[i];
    if (typeof command !== 'string' || !command.trim() || command.length > 32768 || /[\x00-\x1f]/.test(command)) continue;
    remaining -= encoder.encode(JSON.stringify(command)).length + (tail.length ? 1 : 0);
    if (remaining < 0) break;
    tail.push(command);
  }
  return tail.reverse();
}
