let ctx: AudioContext | undefined;

/** Браузер разрешает звук только после нажатия на странице, поэтому вызывается из обработчика кнопки. */
export function unlockSound() {
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
  } catch {
    /* без звука: приглашение всё равно видно */
  }
}

/** Два мягких тона. Синтезируются на месте: файлы и интернет не нужны. */
export function chime() {
  if (ctx?.state !== 'running') return;
  [659, 523].forEach((hz, i) => {
    const from = ctx!.currentTime + i * 0.45;
    const tone = ctx!.createOscillator();
    const volume = ctx!.createGain();
    tone.frequency.value = hz;
    volume.gain.setValueAtTime(0.0001, from);
    volume.gain.exponentialRampToValueAtTime(0.5, from + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.0001, from + 1.3);
    tone.connect(volume).connect(ctx!.destination);
    tone.start(from);
    tone.stop(from + 1.4);
  });
}
