import { createLiveProcessor, maxPlaybackBytes } from './live-processor.mjs';

const overflowError = '语音播放队列已满，请重新连接';

// The main process owns the authenticated connections. Audio stays PCM16LE.
/**
 * @param {{onLevel?:(input:number,output:number)=>void, onAudio:(bytes:Uint8Array)=>void,
 *          onSpeechStart?:()=>void, localRecognition?:boolean, onPlayback?:(playedBytes:number)=>void,
 *          onState:(state:'connecting'|'connected')=>void, onError:(message:string)=>void}} options
 */
export function createLiveMedia({ onLevel, onAudio, onState, onError, onSpeechStart, onPlayback, localRecognition = false }) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let stream, microphone, context, source, node, fallback, watchdog;
  let preparing = false, started = false, muted = false, heardFrame = false;
  let partialSample;
  let playbackEpoch = 0, lastPlayed = 0;

  function close() {
    if (signal.aborted) return;
    lifetime.abort(new DOMException('语音通话已结束', 'AbortError'));
    clearInterval(watchdog);
    stream?.getTracks().forEach(track => track.stop());
    source?.disconnect();
    partialSample = undefined;
    fallback = undefined;
    if (node) {
      if (node.port) { node.port.onmessage = null; node.port.close(); }
      else node.onaudioprocess = null;
      node.disconnect();
    }
    context?.close().catch(() => {});
  }
  function fail(message) {
    if (signal.aborted) return;
    close();
    onError(message);
  }

  function clear() {
    if (!started || signal.aborted) return;
    partialSample = undefined;
    playbackEpoch++;
    lastPlayed = 0;
    if (fallback) fallback.clear();
    else node.port.postMessage({ type: 'clear' });
  }

  function frame({ bytes, input, output, speechStart, playbackEpoch: epoch, playedBytes }) {
    if (!started || signal.aborted) return;
    heardFrame = true;
    // A worklet message can still be in flight when the UI mute button is pressed.
    if (muted) bytes.fill(0);
    try {
      if (speechStart && !muted) onSpeechStart?.();
      if (!signal.aborted) onAudio(bytes);
    } catch { return fail('语音发送失败，请重新连接'); }
    // Microphone frames posted before an interruption can arrive after clear().
    if (!signal.aborted && epoch === playbackEpoch && playedBytes > lastPlayed) {
      lastPlayed = playedBytes;
      onPlayback?.(playedBytes);
    }
    if (!signal.aborted) onLevel?.(muted ? 0 : input, output);
  }

  async function setupProcessor() {
    if (context.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        await context.audioWorklet.addModule(new URL('./live-processor.mjs', import.meta.url));
        signal.throwIfAborted();
        node = new AudioWorkletNode(context, 'halo-live-pcm', {
          channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
          processorOptions: { localRecognition },
        });
        node.port.onmessage = event => event.data.overflow ? fail(overflowError) : frame(event.data);
        node.addEventListener('processorerror', () => fail('语音处理已中断，请重新连接'), { signal });
        return;
      } catch {
        // Some file:// runtimes reject worklet module loading. Do not loosen CSP.
        signal.throwIfAborted();
      }
    }
    fallback = createLiveProcessor(frame, localRecognition);
    node = context.createScriptProcessor(512, 1, 1);
    node.onaudioprocess = event => {
      if (!signal.aborted && started) {
        fallback.process(event.inputBuffer.getChannelData(0), event.outputBuffer.getChannelData(0));
      }
    };
  }

  async function prepare() {
    signal.throwIfAborted();
    if (preparing) throw Error('语音通话已启动');
    preparing = true;
    onState('connecting');
    try {
      const permission = navigator.mediaDevices.getUserMedia({
        video: false, audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }).then(acquired => {
        // A pending OS permission dialog can outlive a cancelled call.
        if (signal.aborted) return acquired.getTracks().forEach(track => track.stop());
        stream = acquired;
        microphone = stream.getAudioTracks()[0];
        if (!microphone || microphone.readyState === 'ended') throw Error('未找到可用的麦克风');
        microphone.enabled = false;
        microphone.addEventListener('ended', () => fail('麦克风已断开，请连接后重试'), { signal });
      });
      const cancelled = new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      await Promise.race([permission, cancelled]);
      signal.throwIfAborted();
      context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      if (context.sampleRate !== 48000) throw Error('音频设备不支持 48 kHz 采样率');
      source = context.createMediaStreamSource(stream);
      // A blocked audio device can leave resume() pending indefinitely.
      let timeout;
      const deadline = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('无法启动语音播放，请检查音频设备')), 8000);
      });
      try { await Promise.race([Promise.all([context.resume(), setupProcessor()]), cancelled, deadline]); }
      finally { clearTimeout(timeout); }
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      close();
      const message = {
        NotAllowedError: '麦克风访问被拒绝，请检查系统隐私设置',
        NotFoundError: '未找到麦克风，请连接后重试',
        NotReadableError: '麦克风被占用，请关闭其他录音软件后重试',
      }[error.name];
      throw Error(message || (error.name === 'Error' ? error.message : '无法启动语音通话'));
    }
  }

  function mute(value) {
    if (signal.aborted) return;
    muted = Boolean(value);
    if (microphone) microphone.enabled = started && !muted;
    if (fallback) fallback.mute(muted);
    else node?.port.postMessage({ type: 'mute', value: muted });
  }
  function start() {
    signal.throwIfAborted();
    if (started) return;
    if (!node) throw Error('语音设备尚未就绪');
    started = true;
    mute(muted);
    node.port?.postMessage({ type: 'start' });
    source.connect(node);
    node.connect(context.destination);
    watchdog = setInterval(() => {
      if (!heardFrame) return fail('音频设备未响应，请重新连接');
      heardFrame = false;
    }, 4000);
    onState('connected');
  }
  /** @param {Uint8Array} bytes */
  function play(bytes) {
    if (!started || signal.aborted || !bytes?.byteLength) return;
    if (bytes.byteLength > maxPlaybackBytes) {
      if (bytes.some(b => b !== 0)) return fail(overflowError);
      // Preserve the source offset without cloning a huge zero-filled packet.
      if (partialSample !== undefined) {
        play(bytes.subarray(0, 1));
        if (signal.aborted) return;
        bytes = bytes.subarray(1);
      }
      if (bytes.length % 2) partialSample = 0;
      const size = bytes.length - bytes.length % 2;
      if (fallback) fallback.skipSilence(size);
      else node.port.postMessage({ type: 'skip', size });
      return;
    }
    // Transport chunks can end between the two bytes of a PCM16 sample.
    if (partialSample !== undefined) {
      const joined = new Uint8Array(bytes.length + 1);
      joined[0] = partialSample;
      joined.set(bytes, 1);
      bytes = joined;
      partialSample = undefined;
    }
    if (bytes.length % 2) {
      partialSample = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, -1);
      if (!bytes.length) return;
    }
    if (fallback) {
      if (!fallback.play(bytes)) fail(overflowError);
    } else node.port.postMessage({ type: 'play', bytes });
  }

  return { prepare, start, play, mute, clear, close };
}
