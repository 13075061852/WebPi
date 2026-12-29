import { recentCommands } from '../../../shared/terminal-retention.mjs';

// CMD marks each prompt with OSC 9;9 (cwd). Read the command that CMD actually
// echoed, so editing/completion and pasted input are recorded without guessing
// keystrokes or collecting input sent to a running child program.
export function createTerminalCommandHistory(term, { commands = [], remember, write, replaying = false, migrate = false, recording = true }) {
  let history = recording ? recentCommands(commands) : [];
  const directories = new Set();
  // ConPTY keeps physical wrapped rows during resize. Newly exposed cells are
  // empty padding, not typed spaces; translateToString(false) invents spaces
  // there and can corrupt a recalled draft or prevent an echo acknowledgement.
  const rowText = (row, start = 0) => {
    let text = '';
    for (let cell = start; row && cell < row.length; cell++) text += row.getCell(cell)?.getChars() || '';
    return text;
  };
  let marker, column = 0, ready = false, submitted = false, pendingPrompt = false, index = history.length, draft = '', replacing = null, queuedInput = '';
  let awaitingInitialPrompt = true;
  let submittedCommand = '';
  const add = command => {
    if (!recording) return;
    command = command.trim();
    if (command && command !== history.at(-1)) { history = recentCommands([...history, command]); remember(command); }
  };
  function line() {
    const buffer = term.buffer.normal;
    // A ConPTY resize repaint may move the prompt after xterm's resize event.
    // Re-find it while editing/recalling instead of trusting the old marker.
    if (ready || replacing) {
      const end = buffer.baseY + buffer.cursorY, rows = [];
      let text = '';
      for (let y = Math.max(0, end - 512); y <= end; y++) {
        const row = buffer.getLine(y), value = rowText(row);
        rows.push({ y, row, start: text.length, length: value.length }); text += value;
      }
      let found = -1;
      for (const cwd of directories) { const at = text.lastIndexOf(cwd + '>'); if (at >= 0) found = Math.max(found, at + cwd.length + 1); }
      const row = rows.findLast(row => row.start < found);
      if (row) {
        let chars = 0, cell = 0;
        while (cell < term.cols && chars < found - row.start) { chars += row.row.getCell(cell)?.getChars().length || 0; cell++; }
        marker?.dispose(); marker = term.registerMarker(row.y - end); column = cell;
      }
    }
    if (!marker || marker.isDisposed || marker.line < 0) return { text: '', end: -1 };
    let end = marker.line;
    let text = rowText(buffer.getLine(end), column);
    while (buffer.getLine(end + 1)?.isWrapped) text += rowText(buffer.getLine(++end));
    return { text: text.trimEnd(), end };
  }
  function commit() {
    if (!marker || (replaying && !migrate)) return;
    const command = submittedCommand || line().text.trim();
    add(command);
    submitted = false; submittedCommand = '';
  }
  function clear() { marker?.dispose(); marker = null; ready = false; submitted = false; submittedCommand = ''; index = history.length; }
  function input(data) {
    if (replacing) { queuedInput += data; return false; }
    // Preserve fast typing/Enter until the initial ConPTY prompt has painted;
    // otherwise a combined first repaint can bypass submission tracking.
    if (awaitingInitialPrompt || (!ready && pendingPrompt)) { queuedInput += data; return false; }
    if (ready && !replaying) {
      line();
      if (/[\r\n]/.test(data)) { submittedCommand = recording ? line().text.trim() : ''; submitted = recording; ready = false; }
      else if (data.includes('\x03')) { ready = false; submitted = false; }
    }
    return true;
  }
  function replace(target) {
    if (replacing) { replacing.target = target; return; }
    if (line().text === target) return;
    replacing = { target, phase: line().text ? 'clear' : 'write', sent: target };
    // CMD discards other input queued with Escape. Wait for its cleared-line
    // repaint before sending the recalled text, instead of using a time delay.
    write(replacing.phase === 'clear' ? '\x1b' : target);
  }
  const prompt = term.parser.registerOscHandler(9, data => {
    if (!data.startsWith('9;') || term.buffer.active.type !== 'normal') return false;
    directories.add(data.slice(2)); pendingPrompt = true;
    return false; // Preserve other consumers of the directory notification.
  });
  const parsed = term.onWriteParsed(() => {
    if (replaying || term.buffer.active.type !== 'normal') return;
    const buffer = term.buffer.normal, command = line();
    if (replacing) {
      if (replacing.phase === 'clear' && !command.text) {
        replacing.phase = 'write'; replacing.sent = replacing.target;
        if (replacing.sent) { write(replacing.sent); return; }
      } else if (replacing.phase !== 'write' || command.text !== replacing.sent) return;
      const target = replacing.target; replacing = null;
      if (command.text !== target) { replace(target); return; }
      if (queuedInput) { const data = queuedInput; queuedInput = ''; input(data); write(data); }
    }
    // A resize can cause ConPTY to send the next prompt's OSC while the old
    // command still occupies the cursor row. Preserve the submitted echo, but
    // do not mistake that stale row for the new prompt and drop the command.
    if (submitted && marker) {
      if (buffer.baseY + buffer.cursorY > command.end) commit();
      else if (pendingPrompt && submittedCommand) {
        const stale = command.text.trim() === submittedCommand;
        commit();
        if (stale) return;
      }
    }
    // ConPTY can forward OSC before flushing its screen diff. Anchor only after
    // the printable prompt is painted, rather than at the OSC's stream offset.
    if (pendingPrompt) {
      const end = buffer.baseY + buffer.cursorY, rows = [];
      let start = end;
      while (start > buffer.baseY && buffer.getLine(start)?.isWrapped) start--;
      for (let y = start; y <= end; y++) rows.push({ y, row: buffer.getLine(y), text: rowText(buffer.getLine(y)) });
      const text = rows.map(row => row.text).join('');
      const cwd = [...directories].find(cwd => text.startsWith(cwd + '>'));
      // Input may already be echoed by the first prompt repaint. Locate the
      // prompt prefix, rather than waiting for the cursor to end in '>'.
      if (cwd) {
        let remaining = cwd.length + 1;
        for (const row of rows) {
          if (remaining >= row.text.length && row.y < end) { remaining -= row.text.length; continue; }
          let chars = 0, cell = 0;
          while (cell < term.cols && chars < remaining) { chars += row.row.getCell(cell)?.getChars().length || 0; cell++; }
          clear(); marker = term.registerMarker(row.y - end); column = cell;
          ready = true; awaitingInitialPrompt = false; pendingPrompt = false; index = history.length;
          if (queuedInput) { const data = queuedInput; queuedInput = ''; input(data); write(data); }
          break;
        }
      }
    }
  });
  return {
    input,
    setRecording(enabled, forget = false) {
      recording = enabled;
      if (!enabled || forget) {
        history = []; index = 0; draft = ''; submitted = false; submittedCommand = ''; migrate = false;
      }
    },
    key(event) {
      if (event.type !== 'keydown' || !ready || replaying || term.buffer.active.type !== 'normal'
          || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || !history.length) return true;
      event.preventDefault();
      if (index === history.length) draft = line().text;
      index = Math.max(0, Math.min(history.length, index + (event.key === 'ArrowUp' ? -1 : 1)));
      replace(index === history.length ? draft : history[index]);
      return false;
    },
    resume() {
      if (replaying && migrate) {
        const prompts = [], buffer = term.buffer.normal;
        for (let y = 0; y < buffer.length; y++) {
          let text = rowText(buffer.getLine(y));
          while (buffer.getLine(y + 1)?.isWrapped) text += rowText(buffer.getLine(++y));
          for (const cwd of directories) if (text.startsWith(cwd + '>')) { prompts.push(text.slice(cwd.length + 1).trim()); break; }
        }
        // The last prompt may contain an unsubmitted draft.
        recentCommands(prompts.slice(0, -1)).forEach(add);
      }
      replaying = false; pendingPrompt = false; clear();
    },
    dispose() { clear(); prompt.dispose(); parsed.dispose(); },
  };
}
