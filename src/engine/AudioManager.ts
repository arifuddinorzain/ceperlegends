import { AcousticSurface } from '../types/game';
import { isMobileDevice } from '../utils/device';

export const BGM_TRACK_URL = './audio/war-anthem.mp3';
export const GARIP_VOICE_URL = './audio/garip.mp3';
export const MAGHRIB_VOICE_URL = './audio/maghrib.wav';
export const KELAS_VOICE_URL = './audio/kelas.wav';

export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private bgmAudio: HTMLAudioElement | null = null;
  private bgmSource: MediaElementAudioSourceNode | null = null;
  private scrapeGain: GainNode | null = null;
  private scrapeFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private garipBuffer: AudioBuffer | null = null;
  private garipLoading = false;
  private maghribBuffer: AudioBuffer | null = null;
  private maghribLoading = false;
  private kelasBuffer: AudioBuffer | null = null;
  private kelasLoading = false;

  private masterVolume = 0.8;
  private sfxVolume = 0.85;
  private musicVolume = 0.52;
  public musicEnabled = true;
  private battleIntensity = 0.2;
  private aimTensionActive = false;
  private aimTensionPower = 0;

  private lastClinkTime = 0;
  private lastGroundHitTime = 0;
  private lastGaripTime = 0;

  public getBgmTrackUrl(): string {
    return BGM_TRACK_URL;
  }

  public getGaripVoiceUrl(): string {
    return GARIP_VOICE_URL;
  }

  public getMaghribVoiceUrl(): string {
    return MAGHRIB_VOICE_URL;
  }

  public getKelasVoiceUrl(): string {
    return KELAS_VOICE_URL;
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;
      this.masterGain.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxVolume;
      this.sfxGain.connect(this.masterGain);

      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicEnabled ? this.getTargetMusicGain() : 0;
      this.musicGain.connect(this.masterGain);

      this.noiseBuffer = this.createNoiseBuffer(1.5);
      this.setupScrapeLoop();
      this.setupBgmPlayer();
      void this.preloadGaripVoice();
      void this.preloadMaghribVoice();
      void this.preloadKelasVoice();
    } else {
      if (!this.garipBuffer && !this.garipLoading) {
        void this.preloadGaripVoice();
      }
      if (!this.maghribBuffer && !this.maghribLoading) {
        void this.preloadMaghribVoice();
      }
      if (!this.kelasBuffer && !this.kelasLoading) {
        void this.preloadKelasVoice();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (this.bgmAudio && this.musicEnabled && this.bgmAudio.paused) {
      void this.bgmAudio.play().catch(() => {});
    }
  }

  private setupBgmPlayer(): void {
    if (this.bgmAudio || typeof Audio === 'undefined' || !this.ctx || !this.musicGain) return;
    const el = new Audio(BGM_TRACK_URL);
    el.loop = true;
    el.preload = isMobileDevice() ? 'metadata' : 'auto';
    this.bgmAudio = el;

    try {
      this.bgmSource = this.ctx.createMediaElementSource(el);
      this.bgmSource.connect(this.musicGain);
    } catch {
      el.volume = this.musicEnabled ? this.musicVolume * this.masterVolume : 0;
    }

    if (this.musicEnabled) {
      void el.play().catch(() => {});
    }
  }

  private getTargetMusicGain(): number {
    const boost = 1 + this.battleIntensity * 0.16 + (this.aimTensionActive ? this.aimTensionPower * 0.1 : 0);
    return Math.min(1, this.musicVolume * boost);
  }

  private syncMusicGain(): void {
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(
        this.musicEnabled ? this.getTargetMusicGain() : 0,
        this.ctx.currentTime,
        0.08
      );
    }
    if (this.bgmAudio && !this.bgmSource) {
      this.bgmAudio.volume = this.musicEnabled ? this.musicVolume * this.masterVolume : 0;
    }
  }

  public toggleMusic(): boolean {
    this.unlock();
    this.musicEnabled = !this.musicEnabled;
    if (this.bgmAudio) {
      if (this.musicEnabled && this.bgmAudio.paused) {
        void this.bgmAudio.play().catch(() => {});
      }
      this.bgmAudio.muted = !this.musicEnabled;
    }
    this.syncMusicGain();
    return this.musicEnabled;
  }

  public setMusicVolume(vol: number): void {
    this.musicVolume = Math.max(0, Math.min(1, vol));
    this.syncMusicGain();
  }

  public setBattleIntensity(intensity: number): void {
    this.battleIntensity = Math.max(0, Math.min(1, intensity));
    this.syncMusicGain();
  }

  public getBattleIntensity(): number {
    return this.battleIntensity;
  }

  public setAimTension(active: boolean, power = 0): void {
    this.aimTensionActive = active;
    this.aimTensionPower = Math.max(0, Math.min(1, power));
    this.syncMusicGain();
  }

  public setVolumes(master: number, sfx: number): void {
    this.masterVolume = master;
    this.sfxVolume = sfx;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(master, this.ctx.currentTime, 0.02);
    }
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(sfx, this.ctx.currentTime, 0.02);
    }
  }

  private createNoiseBuffer(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private setupScrapeLoop(): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1400;
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.value = 0;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    src.start();

    this.scrapeFilter = filter;
    this.scrapeGain = gain;
  }

  public playFlickSnap(power: number): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Crisp finger-on-metal snap
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(620 + power * 420, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.06);
    gain.gain.setValueAtTime(0.18 + power * 0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.07);

    // Metallic ring tail
    const ring = this.ctx.createOscillator();
    const ringGain = this.ctx.createGain();
    ring.type = 'sine';
    ring.frequency.setValueAtTime(2950 + power * 380, now);
    ringGain.gain.setValueAtTime(0.06 + power * 0.07, now);
    ringGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.14);
    ring.connect(ringGain);
    ringGain.connect(this.sfxGain);
    ring.start(now);
    ring.stop(now + 0.15);
  }

  public playMetalClink(intensity: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    if (now - this.lastClinkTime < 0.025) return;
    this.lastClinkTime = now;

    const amp = Math.min(1, Math.max(0.04, intensity));
    const jitter = 0.94 + Math.random() * 0.13;
    const partials = [
      { freq: 2180 * jitter, gain: 0.24 * amp, decay: 0.14 },
      { freq: 3510 * jitter, gain: 0.18 * amp, decay: 0.11 },
      { freq: 5240 * jitter, gain: 0.12 * amp, decay: 0.08 },
      { freq: 7180 * jitter, gain: 0.08 * amp, decay: 0.05 },
    ];

    for (const p of partials) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.freq, now);
      gain.gain.setValueAtTime(p.gain, now);
      gain.gain.exponentialRampToValueAtTime(0.0004, now + p.decay);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + p.decay + 0.01);
    }

    // Transient impulse click
    if (this.noiseBuffer) {
      const nSrc = this.ctx.createBufferSource();
      nSrc.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'highpass';
      bp.frequency.value = 2400;
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.22 * amp, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
      nSrc.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.sfxGain);
      nSrc.start(now);
      nSrc.stop(now + 0.03);
    }
  }

  public playGroundImpact(surface: AcousticSurface, intensity: number): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (now - this.lastGroundHitTime < 0.03) return;
    this.lastGroundHitTime = now;

    const amp = Math.min(1, Math.max(0.03, intensity));

    if (surface === 'sand' || surface === 'dirt') {
      const nSrc = this.ctx.createBufferSource();
      nSrc.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(surface === 'sand' ? 920 : 1200, now);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.22 * amp, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      nSrc.connect(lp);
      lp.connect(gain);
      gain.connect(this.sfxGain);
      nSrc.start(now);
      nSrc.stop(now + 0.1);
    } else if (surface === 'concrete') {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(820 + Math.random() * 140, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.045);
      gain.gain.setValueAtTime(0.16 * amp, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.055);

      const ring = this.ctx.createOscillator();
      const rGain = this.ctx.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(2480, now);
      rGain.gain.setValueAtTime(0.05 * amp, now);
      rGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.08);
      ring.connect(rGain);
      rGain.connect(this.sfxGain);
      ring.start(now);
      ring.stop(now + 0.09);
    } else {
      // Smooth cement floor: bright crisp tap + short metallic ping
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1450 + Math.random() * 160, now);
      gain.gain.setValueAtTime(0.16 * amp, now);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.075);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now);
      osc.stop(now + 0.08);

      const ring = this.ctx.createOscillator();
      const rGain = this.ctx.createGain();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(3220, now);
      rGain.gain.setValueAtTime(0.06 * amp, now);
      rGain.gain.exponentialRampToValueAtTime(0.0004, now + 0.09);
      ring.connect(rGain);
      rGain.connect(this.sfxGain);
      ring.start(now);
      ring.stop(now + 0.1);
    }
  }

  public updateScrape(speed: number, surface: AcousticSurface): void {
    if (!this.ctx || !this.scrapeGain || !this.scrapeFilter) return;
    const now = this.ctx.currentTime;
    const normalized = Math.min(1, Math.max(0, (speed - 0.35) / 14));

    let targetGain = normalized * 0.055;
    let freq = 1400;

    if (surface === 'sand' || surface === 'dirt') {
      freq = 950 + normalized * 850;
      targetGain *= 1.3;
    } else if (surface === 'concrete') {
      freq = 1650 + normalized * 1400;
      targetGain *= 1.15;
    } else {
      freq = 2200 + normalized * 1400;
      targetGain *= 0.75;
    }

    this.scrapeFilter.frequency.setTargetAtTime(freq, now, 0.04);
    this.scrapeGain.gain.setTargetAtTime(targetGain, now, 0.04);
  }

  public playMenimpangSuccess(): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.07;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.32);
      osc.connect(gain);
      gain.connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.34);
    });
  }

  public playKnockout(positive: boolean): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const notes = positive ? [523.25, 659.25, 783.99] : [330, 247];

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.065;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = positive ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.11, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.24);
      osc.connect(gain);
      gain.connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  }

  public playUiClick(): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(440, now + 0.03);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.04);
  }

  public playCoinTick(step = 0): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const baseFreq = 1180 + Math.min(step, 12) * 55;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.32, now + 0.055);
    gain.gain.setValueAtTime(0.065, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.08);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  private async preloadVoiceClip(url: string): Promise<AudioBuffer | null> {
    if (!this.ctx || typeof fetch === 'undefined') return null;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      return await this.ctx.decodeAudioData(arr);
    } catch {
      return null;
    }
  }

  private async preloadGaripVoice(): Promise<void> {
    if (!this.ctx || this.garipBuffer || this.garipLoading) return;
    this.garipLoading = true;
    try {
      const decoded = await this.preloadVoiceClip(GARIP_VOICE_URL);
      if (decoded) this.garipBuffer = decoded;
    } finally {
      this.garipLoading = false;
    }
  }

  private async preloadMaghribVoice(): Promise<void> {
    if (!this.ctx || this.maghribBuffer || this.maghribLoading) return;
    this.maghribLoading = true;
    try {
      const decoded = await this.preloadVoiceClip(MAGHRIB_VOICE_URL);
      if (decoded) this.maghribBuffer = decoded;
    } finally {
      this.maghribLoading = false;
    }
  }

  private async preloadKelasVoice(): Promise<void> {
    if (!this.ctx || this.kelasBuffer || this.kelasLoading) return;
    this.kelasLoading = true;
    try {
      const decoded = await this.preloadVoiceClip(KELAS_VOICE_URL);
      if (decoded) this.kelasBuffer = decoded;
    } finally {
      this.kelasLoading = false;
    }
  }

  public playGarip(): void {
    const nowMs = Date.now();
    if (nowMs - this.lastGaripTime < 700) return;
    this.lastGaripTime = nowMs;

    this.unlock();

    if (this.ctx && this.sfxGain) {
      const t = this.ctx.currentTime;
      // Short dramatic foul chime before/under voice
      const osc = this.ctx.createOscillator();
      const stingGain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(620, t);
      osc.frequency.exponentialRampToValueAtTime(340, t + 0.16);
      stingGain.gain.setValueAtTime(0.08, t);
      stingGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.18);
      osc.connect(stingGain);
      stingGain.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.19);

      if (this.garipBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.garipBuffer;
        const voiceGain = this.ctx.createGain();
        voiceGain.gain.value = 1.45;
        src.connect(voiceGain);
        voiceGain.connect(this.sfxGain);
        src.start(t);
        return;
      }
    }

    if (typeof Audio !== 'undefined') {
      const el = new Audio(GARIP_VOICE_URL);
      el.volume = Math.min(1, Math.max(0, this.masterVolume * this.sfxVolume));
      void el.play().catch(() => this.speakFallback('Garip!', 1.08, 1.05));
      return;
    }

    this.speakFallback('Garip!', 1.08, 1.05);
  }

  private playVoiceClip(
    buffer: AudioBuffer | null,
    url: string,
    fallbackText: string
  ): void {
    this.unlock();

    if (this.ctx && this.sfxGain && buffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = 1.0;

      const voiceGain = this.ctx.createGain();
      voiceGain.gain.value = 1.45;

      src.connect(voiceGain);
      voiceGain.connect(this.sfxGain);
      src.start(this.ctx.currentTime);
      return;
    }

    if (typeof Audio !== 'undefined') {
      const el = new Audio(url);
      el.volume = Math.min(1, Math.max(0, this.masterVolume * this.sfxVolume));
      void el.play().catch(() => this.speakFallback(fallbackText, 0.96, 1.0));
      return;
    }

    this.speakFallback(fallbackText, 0.96, 1.0);
  }

  /**
   * Plays the kampung call ("Dah, dahlah tu, dah nak maghrib ni.")
   * when playing round 2 on Halaman Rumah Kampung.
   */
  public playMaghribVoice(): void {
    this.playVoiceClip(
      this.maghribBuffer,
      MAGHRIB_VOICE_URL,
      'Dah, dahlah tu, dah nak maghrib ni.'
    );
  }

  /**
   * Plays the classroom teacher's call ("Ingat ya semua, kerja sekolah jangan lupa siapkan.")
   * when playing round 2 in the Dalam Kelas arena.
   */
  public playKelasVoice(): void {
    this.playVoiceClip(
      this.kelasBuffer,
      KELAS_VOICE_URL,
      'Ingat ya semua, kerja sekolah jangan lupa siapkan.'
    );
  }

  private speakFallback(text: string, rate: number, pitch: number): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ms-MY';
      utter.rate = rate;
      utter.pitch = pitch;
      utter.volume = Math.min(1, Math.max(0, this.masterVolume * this.sfxVolume));
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech synthesis errors in restricted contexts
    }
  }

  public playGiftOpen(): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const notes = [587.33, 739.99, 880, 1174.66, 1479.98];
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.055;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.11, t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.28);
      osc.connect(gain);
      gain.connect(this.sfxGain!);
      osc.start(t);
      osc.stop(t + 0.3);
    });
  }
}

