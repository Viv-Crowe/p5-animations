// One Euro filter (Casiez, Roussel & Vogel, CHI 2012).
// A low-pass filter whose cutoff rises with speed: heavy smoothing when the
// signal is still (kills jitter), light smoothing when it moves fast (kills lag).
//
//   minCutoff (Hz)  smoothing when still: lower = steadier, laggier
//   beta            how quickly smoothing eases off with speed: higher = less lag when moving
//   dCutoff (Hz)    smoothing of the speed estimate itself; 1 is usually fine

function smoothingFactor(cutoff, dt) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

export class OneEuroFilter {
  constructor({ minCutoff = 1, beta = 0, dCutoff = 1 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }

  reset() {
    this.value = null;
    this.speed = 0;
  }

  // value: new raw sample; dt: seconds since the previous sample.
  filter(value, dt) {
    if (this.value === null) {
      this.value = value;
      return value;
    }
    if (dt <= 0) return this.value;

    const rawSpeed = (value - this.value) / dt;
    this.speed += (rawSpeed - this.speed) * smoothingFactor(this.dCutoff, dt);

    const cutoff = this.minCutoff + this.beta * Math.abs(this.speed);
    this.value += (value - this.value) * smoothingFactor(cutoff, dt);
    return this.value;
  }
}
