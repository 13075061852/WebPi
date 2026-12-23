// Some Windows hosts advertise AVC without a usable encoder. Exercise real
// recording and decoding in Electron with VP8 when AVC produces no frames.
export const recordVideoClip = `(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 320; canvas.height = 180;
  const ctx = canvas.getContext('2d');
  const failures = [];
  for (const type of ['video/mp4;codecs=avc1.42001E', 'video/webm;codecs=vp8']) {
    if (!MediaRecorder.isTypeSupported(type)) continue;
    const stream = canvas.captureStream(15);
    try {
      const recorder = new MediaRecorder(stream, { mimeType: type }), chunks = [];
      let error;
      recorder.onerror = event => { error = event.error; };
      recorder.ondataavailable = event => chunks.push(event.data);
      const done = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.start();
      for (let n = 0; n < 15 && !error; n++) {
        ctx.fillStyle = '#213b65'; ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#fff'; ctx.font = '20px sans-serif'; ctx.fillText('HALO VIDEO ' + n, 40, 95);
        await new Promise(resolve => setTimeout(resolve, 70));
      }
      if (recorder.state !== 'inactive') recorder.stop();
      await done;
      if (error) throw error;
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      if (bytes.length <= 100) throw Error('No encoded frames');
      const mime = type.split(';')[0];
      return { data: btoa(String.fromCharCode(...bytes)), mime, ext: mime.split('/')[1] };
    } catch (error) {
      failures.push(type + ' ' + error.message);
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  }
  throw Error('Could not record video: ' + failures.join(', '));
})()`;
