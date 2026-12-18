/*
  MODE DJ : la reserve qui remet en continu le son envoye par Rust.

  Rust (`src-tauri/src/dj_capture.rs`) envoie des paquets de 20 ms — 48 kHz,
  stereo, entiers 16 bits entrelaces — mais ils arrivent par a-coups : chacun
  traverse le pont entre Rust et la page. Le moteur audio, lui, reclame 128
  echantillons tous les 2,7 ms, sans jamais attendre. Cette reserve fait le
  tampon entre les deux.

  - Elle ne commence a jouer qu'avec 60 ms d'avance (START), et s'y remet si
    elle se vide (un « trou », compte dans `underruns`).
  - Au-dela de 300 ms d'avance (MAX), elle jette le plus vieux pour revenir a
    100 ms (TARGET) : l'horloge de la capture et celle du moteur audio ne
    battent jamais exactement au meme rythme, l'ecart s'accumulerait.

  Fichier JavaScript dans `public/` et non module TypeScript : le moteur audio
  charge ce code a part, par son adresse, et Vite ne le transformerait pas.
*/

const SIZE = 48000; // 1 s de reserve circulaire
const START = 2880; // 60 ms
const TARGET = 4800; // 100 ms
const MAX = 14400; // 300 ms
const REPORT_EVERY = 375; // ~1 s de blocs de 128

class OppiDj extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(SIZE);
    this.right = new Float32Array(SIZE);
    this.readAt = 0;
    this.writeAt = 0;
    this.count = 0;
    this.playing = false;
    this.underruns = 0;
    this.dropped = 0;
    this.received = 0;
    this.peak = 0;
    this.blocks = 0;
    this.port.onmessage = (event) => this.push(event.data);
  }

  push(buffer) {
    const samples = new Int16Array(buffer);
    const frames = samples.length >> 1;

    for (let i = 0; i < frames; i++) {
      this.left[this.writeAt] = samples[2 * i] / 32768;
      this.right[this.writeAt] = samples[2 * i + 1] / 32768;
      this.writeAt = (this.writeAt + 1) % SIZE;

      if (this.count === SIZE) {
        this.readAt = (this.readAt + 1) % SIZE;
        this.dropped++;
      } else {
        this.count++;
      }
    }

    this.received += frames;

    if (this.count > MAX) {
      const extra = this.count - TARGET;
      this.readAt = (this.readAt + extra) % SIZE;
      this.count -= extra;
      this.dropped += extra;
    }
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    const needed = left.length;

    if (!this.playing && this.count >= START) {
      this.playing = true;
    }

    if (this.playing && this.count < needed) {
      this.playing = false;
      this.underruns++;
    }

    if (this.playing) {
      for (let i = 0; i < needed; i++) {
        const l = this.left[this.readAt];
        const r = this.right[this.readAt];
        left[i] = l;
        right[i] = r;
        this.readAt = (this.readAt + 1) % SIZE;

        const level = Math.max(Math.abs(l), Math.abs(r));
        if (level > this.peak) {
          this.peak = level;
        }
      }

      this.count -= needed;
    } else {
      left.fill(0);
      right.fill(0);
    }

    if (++this.blocks >= REPORT_EVERY) {
      this.blocks = 0;
      this.port.postMessage({
        bufferedMs: Math.round((this.count / 48000) * 1000),
        receivedMs: Math.round((this.received / 48000) * 1000),
        underruns: this.underruns,
        droppedMs: Math.round((this.dropped / 48000) * 1000),
        peakDb: this.peak > 0 ? Math.round(20 * Math.log10(this.peak) * 10) / 10 : null,
      });
      this.peak = 0;
    }

    return true;
  }
}

registerProcessor("oppi-dj", OppiDj);
