/* =========================================================
   MSX Emulator Educacional v8
   Desenvolvido para fins didáticos — Z80 + TMS9918 + AY-3-8910
   ========================================================= */

// AY-3-8910 PSG — Programmable Sound Generator
// 3 canais de tom + ruído + envelope, via Web Audio API

class PSG {
  constructor() {
    try {
      // Cria o contexto de áudio
      this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();

      // Ganho master (volume geral)
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = 0.12;  // volume baixo para não assustar :)
      this.masterGain.connect(this.audioCtx.destination);

      // 3 canais (A, B, C), cada um com oscilador + ganho
      this.channels = [0, 1, 2].map(() => {
        let osc  = this.audioCtx.createOscillator();
        let gain = this.audioCtx.createGain();
        osc.type = 'square';  // onda quadrada = som retrô clássico!
        osc.frequency.value = 440;
        gain.gain.value = 0;  // silencioso inicialmente
        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start();
        return { osc, gain };
      });

      // Registradores do AY-3-8910 (R0 a R15)
      this.regs = new Uint8Array(16);

      // Índice do registrador selecionado
      this.selectedReg = 0;

      this.enabled = true;
      sysLog('PSG AY-3-8910 inicializado (3 canais, Web Audio API)', 'ok');
    } catch (e) {
      this.enabled = false;
      sysLog('PSG: Web Audio API não disponível', 'warn');
    }
  }

  /* Seleciona qual registrador acessar (porta 0xA0) */
  selectRegister(reg) {
    this.selectedReg = reg & 0x0F;
  }

  /* Escreve no registrador selecionado (porta 0xA1) */
  writeRegister(value) {
    this.regs[this.selectedReg] = value;
    this.update();
  }

  /* Lê o registrador selecionado (porta 0xA2) */
  readRegister() {
    return this.regs[this.selectedReg];
  }

  /* Atualiza o áudio com base nos registradores */
  update() {
    if (!this.enabled) return;

    // ── Frequências dos 3 canais ──────────────────────────────
    // Canal A: R0 (baixo, 8 bits) + R1 (alto, 4 bits) = período de 12 bits
    // Canal B: R2 (baixo) + R3 (alto)
    // Canal C: R4 (baixo) + R5 (alto)
    const periods = [
      ((this.regs[1] & 0x0F) << 8) | this.regs[0],
      ((this.regs[3] & 0x0F) << 8) | this.regs[2],
      ((this.regs[5] & 0x0F) << 8) | this.regs[4],
    ];

    // R7 (mixer): bits 0-2 = tom ativo/mudo, bits 3-5 = ruído ativo/mudo
    let mixer = this.regs[7];

    // R8, R9, R10 = volume dos canais (4 bits = 0..15)
    const volumes = [this.regs[8] & 0x0F, this.regs[9] & 0x0F, this.regs[10] & 0x0F];

    for (let i = 0; i < 3; i++) {
      // Frequência: f = 1.7897725 MHz / (16 × período)
      let freq = periods[i] > 0 ? 1789772.5 / (16 * periods[i]) : 0;

      // Verifica se canal está mudo pelo mixer (bit i = 0 → tom ativo)
      let toneMuted = (mixer >> i) & 1;

      // Volume: normaliza 0..15 para 0..1 (escala logarítmica)
      let vol = toneMuted ? 0 : (volumes[i] / 15);

      if (freq > 0 && freq < 20000) {
        this.channels[i].osc.frequency.setTargetAtTime(
          freq, this.audioCtx.currentTime, 0.01
        );
      }

      this.channels[i].gain.gain.setTargetAtTime(
        vol * 0.3, this.audioCtx.currentTime, 0.02
      );
    }
  }
}