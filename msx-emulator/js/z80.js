/* =========================================================
   MSX Emulator Educacional v8
   Desenvolvido para fins didáticos — Z80 + TMS9918 + AY-3-8910
   ========================================================= */

'use strict';

/* =======================================================================
   PALETA DE CORES DO TMS9918
   O TMS9918 suporta exatamente 16 cores. São estas:
======================================================================= */
const TMS9918_PALETTE = [
  [0,   0,   0  ],  // 0: Transparente (preto)
  [0,   0,   0  ],  // 1: Preto
  [62,  184, 73 ],  // 2: Verde médio
  [116, 208, 125],  // 3: Verde claro
  [89,  85,  224],  // 4: Azul escuro
  [128, 118, 241],  // 5: Azul claro
  [185, 94,  81 ],  // 6: Vermelho escuro
  [101, 219, 239],  // 7: Ciano
  [219, 101, 89 ],  // 8: Vermelho médio
  [255, 137, 125],  // 9: Vermelho claro
  [204, 195, 94 ],  // 10: Amarelo escuro
  [222, 208, 135],  // 11: Amarelo claro
  [58,  162, 65 ],  // 12: Verde escuro
  [183, 102, 181],  // 13: Magenta
  [204, 204, 204],  // 14: Cinza
  [255, 255, 255],  // 15: Branco
];

/* =======================================================================
   CLASSE: Memory (Sistema de Memória do MSX)
   
   O Z80 tem um barramento de endereços de 16 bits → pode endereçar 64KB.
   O MSX divide esse espaço em 4 páginas de 16KB, cada uma mapeada para
   um "slot". Isso permite trocar ROMs e expansões em tempo real.
======================================================================= */

// ── CPU Z80 — fetch / decode / execute ──────────────────────────

class Z80CPU {
  constructor(memory, io) {
    this.mem = memory;
    this.io  = io;

    // ── Registradores de 8 bits ──────────────────────────────────
    this.A = 0; this.F = 0;   // Acumulador e Flags
    this.B = 0; this.C = 0;   // Par BC
    this.D = 0; this.E = 0;   // Par DE
    this.H = 0; this.L = 0;   // Par HL (ponteiro de uso geral)

    // Registradores alternativos (o Z80 tem dois bancos!)
    this.A2=0; this.F2=0;
    this.B2=0; this.C2=0;
    this.D2=0; this.E2=0;
    this.H2=0; this.L2=0;

    // ── Registradores de 16 bits ─────────────────────────────────
    this.IX = 0;   // Índice X
    this.IY = 0;   // Índice Y
    this.SP = 0xF000; // Stack Pointer (pilha começa no topo da RAM)
    this.PC = 0x0000; // Program Counter (começa na BIOS)
    this.I  = 0;   // Registrador de interrupção
    this.R  = 0;   // Registrador de refresh

    // ── Controle de interrupções ─────────────────────────────────
    this.IFF1 = false;  // Interrupção habilitada 1
    this.IFF2 = false;  // Interrupção habilitada 2
    this.eiPending = false;  // delay do EI (Z80: próxima instr após EI não interrompível) (salva durante NMI)
    this.interruptMode = 1; // Modo 1 = salta para 0x0038

    this.halted = false;    // CPU em estado HALT?
    this.cycles = 0;        // Contador de ciclos executados

    // Log de últimas instruções (para o debugger)
    this.lastInstructions = [];
  }

  /* ── Getters/Setters para pares de registradores ────────────── */
  get AF() { return (this.A << 8) | this.F; }
  get BC() { return (this.B << 8) | this.C; }
  get DE() { return (this.D << 8) | this.E; }
  get HL() { return (this.H << 8) | this.L; }

  set AF(v) { this.A = (v >> 8) & 0xFF; this.F = v & 0xFF; }
  set BC(v) { this.B = (v >> 8) & 0xFF; this.C = v & 0xFF; }
  set DE(v) { this.D = (v >> 8) & 0xFF; this.E = v & 0xFF; }
  set HL(v) { this.H = (v >> 8) & 0xFF; this.L = v & 0xFF; }

  /* ── Bits de flags ──────────────────────────────────────────── */
  get flagC() { return (this.F >> 0) & 1; } // Carry
  get flagN() { return (this.F >> 1) & 1; } // Subtract
  get flagP() { return (this.F >> 2) & 1; } // Parity/Overflow
  get flagH() { return (this.F >> 4) & 1; } // Half Carry
  get flagZ() { return (this.F >> 6) & 1; } // Zero
  get flagS() { return (this.F >> 7) & 1; } // Sign

  /* Calcula as flags para operações de 8 bits (ADD/SUB) */
  setFlags8(result, operand1, operand2, isSub) {
    let r = result & 0xFF;
    let s = (result >> 7) & 1;    // bit de sinal
    let z = (r === 0) ? 1 : 0;    // zero?
    let c = (result > 0xFF || result < 0) ? 1 : 0;  // carry?
    let h = isSub
      ? (((operand1 & 0x0F) - (operand2 & 0x0F)) < 0) ? 1 : 0
      : (((operand1 & 0x0F) + (operand2 & 0x0F)) > 0x0F) ? 1 : 0;
    // Overflow: quando o sinal do resultado não bate
    let v = ((operand1 ^ result) & (operand2 ^ result) & 0x80) ? 1 : 0;
    if (isSub) v = ((operand1 ^ operand2) & (operand1 ^ result) & 0x80) ? 1 : 0;

    this.F = (s<<7)|(z<<6)|(h<<4)|(v<<2)|((isSub?1:0)<<1)|c;
  }

  /* Calcula paridade de um byte (1 se número par de bits 1) */
  parity(v) {
    v ^= v >> 4; v ^= v >> 2; v ^= v >> 1;
    return (~v) & 1;
  }

  /* Lê o próximo byte do PC (incrementa PC) */
  fetchByte() {
    return this.mem.read(this.PC++) & 0xFF;
  }

  /* Lê a próxima word (2 bytes) do PC */
  fetchWord() {
    let lo = this.fetchByte();
    let hi = this.fetchByte();
    return (hi << 8) | lo;
  }

  /* Empurra word na pilha */
  push16(val) {
    this.mem.write(--this.SP, (val >> 8) & 0xFF);  // high byte
    this.mem.write(--this.SP, val & 0xFF);           // low byte
  }

  /* Retira word da pilha */
  pop16() {
    let lo = this.mem.read(this.SP++);
    let hi = this.mem.read(this.SP++);
    return (hi << 8) | lo;
  }

  /* Verifica e processa interrupção (chamada após cada instrução) */
  checkInterrupt(vdpINT) {
    if (this.halted && vdpINT) {
      this.halted = false;
      //this.PC++; removi, pois estava dando bug seríssimo
    }
    if (this.IFF1 && vdpINT) {
      this.IFF2 = this.IFF1;
      this.IFF1 = false;
      if (typeof DBG !== 'undefined') DBG.onINT(this.PC);
      this.push16(this.PC);
      // Modo 1: salta sempre para 0x0038
      this.PC = 0x0038;
      this.cycles += 13;
      return true;
    }
    return false;
  }

  /* Executa uma instrução completa.
     Retorna o número de ciclos gastos. */
  step() {
    // Delay do EI: IFF1 é ativado no INÍCIO da instrução seguinte ao EI
    if (this.eiPending) {
      this.IFF1 = true;
      this.eiPending = false;
    }

    if (this.halted) {
      this.cycles += 4;
      return 4;
    }

    let pc = this.PC;
    let opcode = this.fetchByte();
    let startCycles = this.cycles;

    // Adiciona ao log de instruções para o debugger
    this.lastInstructions.push({ pc, opcode });
    if (this.lastInstructions.length > 20) this.lastInstructions.shift();
    if (typeof DBG !== 'undefined') DBG.stat.i++;

    // ================================================================
    // DECODE + EXECUTE — o grande switch dos opcodes do Z80
    // Referência de ciclos: http://www.z80.info/z80time.htm
    // ================================================================
    switch (opcode) {

      // ── NOP ─────────────────────────────────────────────────────
      case 0x00: this.cycles += 4; break;  // NOP

      // ── LD r, n (carrega imediato em registrador) ────────────────
      case 0x06: this.B = this.fetchByte(); this.cycles += 7; break;  // LD B, n
      case 0x0E: this.C = this.fetchByte(); this.cycles += 7; break;  // LD C, n
      case 0x16: this.D = this.fetchByte(); this.cycles += 7; break;  // LD D, n
      case 0x1E: this.E = this.fetchByte(); this.cycles += 7; break;  // LD E, n
      case 0x26: this.H = this.fetchByte(); this.cycles += 7; break;  // LD H, n
      case 0x2E: this.L = this.fetchByte(); this.cycles += 7; break;  // LD L, n
      case 0x3E: this.A = this.fetchByte(); this.cycles += 7; break;  // LD A, n

      // ── LD r, r' (copia entre registradores) ────────────────────
      case 0x40: this.B = this.B; this.cycles += 4; break;  // LD B,B
      case 0x41: this.B = this.C; this.cycles += 4; break;  // LD B,C
      case 0x42: this.B = this.D; this.cycles += 4; break;  // LD B,D
      case 0x43: this.B = this.E; this.cycles += 4; break;  // LD B,E
      case 0x44: this.B = this.H; this.cycles += 4; break;  // LD B,H
      case 0x45: this.B = this.L; this.cycles += 4; break;  // LD B,L
      case 0x46: this.B = this.mem.read(this.HL); this.cycles += 7; break; // LD B,(HL)
      case 0x47: this.B = this.A; this.cycles += 4; break;  // LD B,A
      case 0x48: this.C = this.B; this.cycles += 4; break;  // LD C,B
      case 0x49: this.C = this.C; this.cycles += 4; break;  // LD C,C
      case 0x4A: this.C = this.D; this.cycles += 4; break;  // LD C,D
      case 0x4B: this.C = this.E; this.cycles += 4; break;  // LD C,E
      case 0x4C: this.C = this.H; this.cycles += 4; break;  // LD C,H
      case 0x4D: this.C = this.L; this.cycles += 4; break;  // LD C,L
      case 0x4E: this.C = this.mem.read(this.HL); this.cycles += 7; break; // LD C,(HL)
      case 0x4F: this.C = this.A; this.cycles += 4; break;  // LD C,A
      // ── LD D, r — COMPLETO ──────────────────────────────────────
      case 0x50: this.D = this.B; this.cycles += 4; break;  // LD D,B
      case 0x51: this.D = this.C; this.cycles += 4; break;  // LD D,C
      case 0x52: this.D = this.D; this.cycles += 4; break;  // LD D,D
      case 0x53: this.D = this.E; this.cycles += 4; break;  // LD D,E
      case 0x54: this.D = this.H; this.cycles += 4; break;  // LD D,H
      case 0x55: this.D = this.L; this.cycles += 4; break;  // LD D,L
      case 0x56: this.D = this.mem.read(this.HL); this.cycles += 7; break; // LD D,(HL)
      case 0x57: this.D = this.A; this.cycles += 4; break;  // LD D,A
      // ── LD E, r — COMPLETO ──────────────────────────────────────
      case 0x58: this.E = this.B; this.cycles += 4; break;  // LD E,B
      case 0x59: this.E = this.C; this.cycles += 4; break;  // LD E,C
      case 0x5A: this.E = this.D; this.cycles += 4; break;  // LD E,D
      case 0x5B: this.E = this.E; this.cycles += 4; break;  // LD E,E
      case 0x5C: this.E = this.H; this.cycles += 4; break;  // LD E,H
      case 0x5D: this.E = this.L; this.cycles += 4; break;  // LD E,L
      case 0x5E: this.E = this.mem.read(this.HL); this.cycles += 7; break; // LD E,(HL)
      case 0x5F: this.E = this.A; this.cycles += 4; break;  // LD E,A
      // ── LD H, r — COMPLETO ──────────────────────────────────────
      case 0x60: this.H = this.B; this.cycles += 4; break;  // LD H,B
      case 0x61: this.H = this.C; this.cycles += 4; break;  // LD H,C
      case 0x62: this.H = this.D; this.cycles += 4; break;  // LD H,D
      case 0x63: this.H = this.E; this.cycles += 4; break;  // LD H,E
      case 0x64: this.H = this.H; this.cycles += 4; break;  // LD H,H
      case 0x65: this.H = this.L; this.cycles += 4; break;  // LD H,L
      case 0x66: this.H = this.mem.read(this.HL); this.cycles += 7; break; // LD H,(HL)
      case 0x67: this.H = this.A; this.cycles += 4; break;  // LD H,A
      // ── LD L, r — COMPLETO ──────────────────────────────────────
      case 0x68: this.L = this.B; this.cycles += 4; break;  // LD L,B
      case 0x69: this.L = this.C; this.cycles += 4; break;  // LD L,C
      case 0x6A: this.L = this.D; this.cycles += 4; break;  // LD L,D
      case 0x6B: this.L = this.E; this.cycles += 4; break;  // LD L,E
      case 0x6C: this.L = this.H; this.cycles += 4; break;  // LD L,H
      case 0x6D: this.L = this.L; this.cycles += 4; break;  // LD L,L
      case 0x6E: this.L = this.mem.read(this.HL); this.cycles += 7; break; // LD L,(HL)
      case 0x6F: this.L = this.A; this.cycles += 4; break;  // LD L,A
      case 0x78: this.A = this.B; this.cycles += 4; break;  // LD A,B
      case 0x79: this.A = this.C; this.cycles += 4; break;  // LD A,C
      case 0x7A: this.A = this.D; this.cycles += 4; break;  // LD A,D
      case 0x7B: this.A = this.E; this.cycles += 4; break;  // LD A,E
      case 0x7C: this.A = this.H; this.cycles += 4; break;  // LD A,H
      case 0x7D: this.A = this.L; this.cycles += 4; break;  // LD A,L
      case 0x7E: this.A = this.mem.read(this.HL); this.cycles += 7; break; // LD A,(HL)
      case 0x7F: /* LD A,A */  this.cycles += 4; break;

      // ── LD rr, nn (carrega 16 bits imediato) ────────────────────
      case 0x01: this.BC = this.fetchWord(); this.cycles += 10; break; // LD BC, nn
      case 0x11: this.DE = this.fetchWord(); this.cycles += 10; break; // LD DE, nn
      case 0x21: this.HL = this.fetchWord(); this.cycles += 10; break; // LD HL, nn
      case 0x31: this.SP = this.fetchWord(); this.cycles += 10; break; // LD SP, nn

      // ── LD (nn), A / LD A, (nn) ─────────────────────────────────
      case 0x32: { let a = this.fetchWord(); this.mem.write(a, this.A); this.cycles += 13; break; } // LD (nn), A
      case 0x3A: { let a = this.fetchWord(); this.A = this.mem.read(a); this.cycles += 13; break; } // LD A, (nn)

      // ── LD (rr), A / LD A, (rr) ─────────────────────────────────
      case 0x02: this.mem.write(this.BC, this.A); this.cycles += 7; break; // LD (BC), A
      case 0x12: this.mem.write(this.DE, this.A); this.cycles += 7; break; // LD (DE), A
      case 0x0A: this.A = this.mem.read(this.BC); this.cycles += 7; break; // LD A, (BC)
      case 0x1A: this.A = this.mem.read(this.DE); this.cycles += 7; break; // LD A, (DE)

      // ── LD (HL), r ───────────────────────────────────────────────
      case 0x70: this.mem.write(this.HL, this.B); this.cycles += 7; break; // LD (HL), B
      case 0x71: this.mem.write(this.HL, this.C); this.cycles += 7; break; // LD (HL), C
      case 0x72: this.mem.write(this.HL, this.D); this.cycles += 7; break; // LD (HL), D
      case 0x73: this.mem.write(this.HL, this.E); this.cycles += 7; break; // LD (HL), E
      case 0x74: this.mem.write(this.HL, this.H); this.cycles += 7; break; // LD (HL), H
      case 0x75: this.mem.write(this.HL, this.L); this.cycles += 7; break; // LD (HL), L
      case 0x77: this.mem.write(this.HL, this.A); this.cycles += 7; break; // LD (HL), A

      // ── LD (HL), n ──────────────────────────────────────────────
      case 0x36: { let n = this.fetchByte(); this.mem.write(this.HL, n); this.cycles += 10; break; }

      // ── LD (nn), HL / LD HL, (nn) ───────────────────────────────
      case 0x22: { let a=this.fetchWord(); this.mem.write(a,this.L); this.mem.write(a+1,this.H); this.cycles+=16; break; }
      case 0x2A: { let a=this.fetchWord(); this.L=this.mem.read(a); this.H=this.mem.read(a+1); this.cycles+=16; break; }

      // ── LD SP, HL ───────────────────────────────────────────────
      case 0xF9: this.SP = this.HL; this.cycles += 6; break;

      // ── INC r / DEC r (incremento/decremento de 8 bits) ─────────
      case 0x04: { let r=this.B; this.B=(r+1)&0xFF; this.setFlagsInc(r,this.B); this.cycles+=4; break; } // INC B
      case 0x05: { let r=this.B; this.B=(r-1)&0xFF; this.setFlagsDec(r,this.B); this.cycles+=4; break; } // DEC B
      case 0x0C: { let r=this.C; this.C=(r+1)&0xFF; this.setFlagsInc(r,this.C); this.cycles+=4; break; } // INC C
      case 0x0D: { let r=this.C; this.C=(r-1)&0xFF; this.setFlagsDec(r,this.C); this.cycles+=4; break; } // DEC C
      case 0x14: { let r=this.D; this.D=(r+1)&0xFF; this.setFlagsInc(r,this.D); this.cycles+=4; break; } // INC D
      case 0x15: { let r=this.D; this.D=(r-1)&0xFF; this.setFlagsDec(r,this.D); this.cycles+=4; break; } // DEC D
      case 0x1C: { let r=this.E; this.E=(r+1)&0xFF; this.setFlagsInc(r,this.E); this.cycles+=4; break; } // INC E
      case 0x1D: { let r=this.E; this.E=(r-1)&0xFF; this.setFlagsDec(r,this.E); this.cycles+=4; break; } // DEC E
      case 0x24: { let r=this.H; this.H=(r+1)&0xFF; this.setFlagsInc(r,this.H); this.cycles+=4; break; } // INC H
      case 0x25: { let r=this.H; this.H=(r-1)&0xFF; this.setFlagsDec(r,this.H); this.cycles+=4; break; } // DEC H
      case 0x2C: { let r=this.L; this.L=(r+1)&0xFF; this.setFlagsInc(r,this.L); this.cycles+=4; break; } // INC L
      case 0x2D: { let r=this.L; this.L=(r-1)&0xFF; this.setFlagsDec(r,this.L); this.cycles+=4; break; } // DEC L
      case 0x3C: { let r=this.A; this.A=(r+1)&0xFF; this.setFlagsInc(r,this.A); this.cycles+=4; break; } // INC A
      case 0x3D: { let r=this.A; this.A=(r-1)&0xFF; this.setFlagsDec(r,this.A); this.cycles+=4; break; } // DEC A

      // ── INC rr / DEC rr (16 bits — sem afetar flags) ────────────
      case 0x03: this.BC = (this.BC + 1) & 0xFFFF; this.cycles += 6; break; // INC BC
      case 0x0B: this.BC = (this.BC - 1) & 0xFFFF; this.cycles += 6; break; // DEC BC
      case 0x13: this.DE = (this.DE + 1) & 0xFFFF; this.cycles += 6; break; // INC DE
      case 0x1B: this.DE = (this.DE - 1) & 0xFFFF; this.cycles += 6; break; // DEC DE
      case 0x23: this.HL = (this.HL + 1) & 0xFFFF; this.cycles += 6; break; // INC HL
      case 0x2B: this.HL = (this.HL - 1) & 0xFFFF; this.cycles += 6; break; // DEC HL
      case 0x33: this.SP = (this.SP + 1) & 0xFFFF; this.cycles += 6; break; // INC SP
      case 0x3B: this.SP = (this.SP - 1) & 0xFFFF; this.cycles += 6; break; // DEC SP

      // ── INC/DEC (HL) ─────────────────────────────────────────────
      case 0x34: { let r=this.mem.read(this.HL); let n=(r+1)&0xFF; this.setFlagsInc(r,n); this.mem.write(this.HL,n); this.cycles+=11; break; }
      case 0x35: { let r=this.mem.read(this.HL); let n=(r-1)&0xFF; this.setFlagsDec(r,n); this.mem.write(this.HL,n); this.cycles+=11; break; }

      // ── ADD A, r ────────────────────────────────────────────────
      case 0x80: this.addA(this.B); this.cycles += 4; break;  // ADD A, B
      case 0x81: this.addA(this.C); this.cycles += 4; break;  // ADD A, C
      case 0x82: this.addA(this.D); this.cycles += 4; break;  // ADD A, D
      case 0x83: this.addA(this.E); this.cycles += 4; break;  // ADD A, E
      case 0x84: this.addA(this.H); this.cycles += 4; break;  // ADD A, H
      case 0x85: this.addA(this.L); this.cycles += 4; break;  // ADD A, L
      case 0x86: this.addA(this.mem.read(this.HL)); this.cycles += 7; break; // ADD A,(HL)
      case 0x87: this.addA(this.A); this.cycles += 4; break;  // ADD A, A
      case 0xC6: this.addA(this.fetchByte()); this.cycles += 7; break; // ADD A, n

      // ── ADC A, r (ADD com Carry) — 0x88..0x8F ─────────────────
      case 0x88: this.adcA(this.B); this.cycles += 4; break;  // ADC A, B
      case 0x89: this.adcA(this.C); this.cycles += 4; break;  // ADC A, C
      case 0x8A: this.adcA(this.D); this.cycles += 4; break;  // ADC A, D
      case 0x8B: this.adcA(this.E); this.cycles += 4; break;  // ADC A, E
      case 0x8C: this.adcA(this.H); this.cycles += 4; break;  // ADC A, H
      case 0x8D: this.adcA(this.L); this.cycles += 4; break;  // ADC A, L
      case 0x8E: this.adcA(this.mem.read(this.HL)); this.cycles += 7; break; // ADC A,(HL)
      case 0x8F: this.adcA(this.A); this.cycles += 4; break;  // ADC A, A
      case 0xCE: this.adcA(this.fetchByte()); this.cycles += 7; break; // ADC A, n

      // ── SUB r — COMPLETO ─────────────────────────────────────────
      case 0x90: this.subA(this.B); this.cycles += 4; break;  // SUB B
      case 0x91: this.subA(this.C); this.cycles += 4; break;  // SUB C
      case 0x92: this.subA(this.D); this.cycles += 4; break;  // SUB D
      case 0x93: this.subA(this.E); this.cycles += 4; break;  // SUB E
      case 0x94: this.subA(this.H); this.cycles += 4; break;  // SUB H
      case 0x95: this.subA(this.L); this.cycles += 4; break;  // SUB L
      case 0x96: this.subA(this.mem.read(this.HL)); this.cycles += 7; break; // SUB (HL)
      case 0x97: this.subA(this.A); this.cycles += 4; break;  // SUB A → A=0
      case 0xD6: this.subA(this.fetchByte()); this.cycles += 7; break; // SUB n

      // ── SBC A, r (SUB com Carry) — 0x98..0x9F ───────────────────
      case 0x98: this.sbcA(this.B); this.cycles += 4; break;  // SBC A, B
      case 0x99: this.sbcA(this.C); this.cycles += 4; break;  // SBC A, C
      case 0x9A: this.sbcA(this.D); this.cycles += 4; break;  // SBC A, D
      case 0x9B: this.sbcA(this.E); this.cycles += 4; break;  // SBC A, E
      case 0x9C: this.sbcA(this.H); this.cycles += 4; break;  // SBC A, H
      case 0x9D: this.sbcA(this.L); this.cycles += 4; break;  // SBC A, L
      case 0x9E: this.sbcA(this.mem.read(this.HL)); this.cycles += 7; break; // SBC A,(HL)
      case 0x9F: this.sbcA(this.A); this.cycles += 4; break;  // SBC A, A
      case 0xDE: this.sbcA(this.fetchByte()); this.cycles += 7; break; // SBC A, n

      // ── AND r — COMPLETO ─────────────────────────────────────────
      case 0xA0: this.andA(this.B); this.cycles += 4; break;  // AND B
      case 0xA1: this.andA(this.C); this.cycles += 4; break;  // AND C
      case 0xA2: this.andA(this.D); this.cycles += 4; break;  // AND D
      case 0xA3: this.andA(this.E); this.cycles += 4; break;  // AND E
      case 0xA4: this.andA(this.H); this.cycles += 4; break;  // AND H
      case 0xA5: this.andA(this.L); this.cycles += 4; break;  // AND L
      case 0xA6: this.andA(this.mem.read(this.HL)); this.cycles += 7; break; // AND (HL)
      case 0xA7: this.andA(this.A); this.cycles += 4; break;  // AND A
      case 0xE6: this.andA(this.fetchByte()); this.cycles += 7; break; // AND n

      // ── XOR r — COMPLETO ─────────────────────────────────────────
      case 0xA8: this.xorA(this.B); this.cycles += 4; break;  // XOR B
      case 0xA9: this.xorA(this.C); this.cycles += 4; break;  // XOR C
      case 0xAA: this.xorA(this.D); this.cycles += 4; break;  // XOR D
      case 0xAB: this.xorA(this.E); this.cycles += 4; break;  // XOR E
      case 0xAC: this.xorA(this.H); this.cycles += 4; break;  // XOR H
      case 0xAD: this.xorA(this.L); this.cycles += 4; break;  // XOR L
      case 0xAE: this.xorA(this.mem.read(this.HL)); this.cycles += 7; break; // XOR (HL)
      case 0xAF: this.xorA(this.A); this.cycles += 4; break;  // XOR A → zera A!
      case 0xEE: this.xorA(this.fetchByte()); this.cycles += 7; break; // XOR n

      // ── OR r — COMPLETO ──────────────────────────────────────────
      case 0xB0: this.orA(this.B); this.cycles += 4; break;   // OR B
      case 0xB1: this.orA(this.C); this.cycles += 4; break;   // OR C
      case 0xB2: this.orA(this.D); this.cycles += 4; break;   // OR D
      case 0xB3: this.orA(this.E); this.cycles += 4; break;   // OR E
      case 0xB4: this.orA(this.H); this.cycles += 4; break;   // OR H
      case 0xB5: this.orA(this.L); this.cycles += 4; break;   // OR L  ← ERA O BUG REPORTADO!
      case 0xB6: this.orA(this.mem.read(this.HL)); this.cycles += 7; break; // OR (HL)
      case 0xB7: this.orA(this.A); this.cycles += 4; break;   // OR A
      case 0xF6: this.orA(this.fetchByte()); this.cycles += 7; break;  // OR n

      // ── CP r — COMPLETO (compara sem armazenar resultado) ────────
      case 0xB8: this.cpA(this.B); this.cycles += 4; break;   // CP B
      case 0xB9: this.cpA(this.C); this.cycles += 4; break;   // CP C
      case 0xBA: this.cpA(this.D); this.cycles += 4; break;   // CP D
      case 0xBB: this.cpA(this.E); this.cycles += 4; break;   // CP E
      case 0xBC: this.cpA(this.H); this.cycles += 4; break;   // CP H
      case 0xBD: this.cpA(this.L); this.cycles += 4; break;   // CP L
      case 0xBE: this.cpA(this.mem.read(this.HL)); this.cycles += 7; break; // CP (HL)
      case 0xBF: this.cpA(this.A); this.cycles += 4; break;   // CP A → sempre Z=1
      case 0xFE: this.cpA(this.fetchByte()); this.cycles += 7; break;  // CP n

      // ── ADD HL, rr ───────────────────────────────────────────────
      case 0x09: this.addHL(this.BC); this.cycles += 11; break;  // ADD HL, BC
      case 0x19: this.addHL(this.DE); this.cycles += 11; break;  // ADD HL, DE
      case 0x29: this.addHL(this.HL); this.cycles += 11; break;  // ADD HL, HL
      case 0x39: this.addHL(this.SP); this.cycles += 11; break;  // ADD HL, SP

      // ── JUMP (saltos incondicionais e condicionais) ──────────────
      case 0xC3: { let a = this.fetchWord(); this.PC = a; this.cycles += 10; break; }       // JP nn
      case 0xE9: this.PC = this.HL; this.cycles += 4; break;                                 // JP (HL)
      case 0xCA: { let a=this.fetchWord(); if(this.flagZ)  this.PC=a; this.cycles+=10; break;} // JP Z, nn
      case 0xC2: { let a=this.fetchWord(); if(!this.flagZ) this.PC=a; this.cycles+=10; break;} // JP NZ, nn
      case 0xDA: { let a=this.fetchWord(); if(this.flagC)  this.PC=a; this.cycles+=10; break;} // JP C, nn
      case 0xD2: { let a=this.fetchWord(); if(!this.flagC) this.PC=a; this.cycles+=10; break;} // JP NC, nn
      case 0xEA: { let a=this.fetchWord(); if(this.flagP)  this.PC=a; this.cycles+=10; break;} // JP PE, nn
      case 0xE2: { let a=this.fetchWord(); if(!this.flagP) this.PC=a; this.cycles+=10; break;} // JP PO, nn
      case 0xF2: { let a=this.fetchWord(); if(!this.flagS) this.PC=a; this.cycles+=10; break;} // JP P, nn
      case 0xFA: { let a=this.fetchWord(); if(this.flagS)  this.PC=a; this.cycles+=10; break;} // JP M, nn

      // ── JR (salto relativo — range -128..+127 bytes) ────────────
      case 0x18: { let d=this.fetchByte(); this.PC=(this.PC+this.signed8(d))&0xFFFF; this.cycles+=12; break; } // JR e
      case 0x28: { let d=this.fetchByte(); if(this.flagZ)  { this.PC=(this.PC+this.signed8(d))&0xFFFF; this.cycles+=12; } else this.cycles+=7; break; } // JR Z
      case 0x20: { let d=this.fetchByte(); if(!this.flagZ) { this.PC=(this.PC+this.signed8(d))&0xFFFF; this.cycles+=12; } else this.cycles+=7; break; } // JR NZ
      case 0x38: { let d=this.fetchByte(); if(this.flagC)  { this.PC=(this.PC+this.signed8(d))&0xFFFF; this.cycles+=12; } else this.cycles+=7; break; } // JR C
      case 0x30: { let d=this.fetchByte(); if(!this.flagC) { this.PC=(this.PC+this.signed8(d))&0xFFFF; this.cycles+=12; } else this.cycles+=7; break; } // JR NC

      // ── DJNZ (decrementa B, salta se B != 0) ────────────────────
      case 0x10: {
        let d = this.fetchByte();
        this.B = (this.B - 1) & 0xFF;
        if (this.B !== 0) { this.PC = (this.PC + this.signed8(d)) & 0xFFFF; this.cycles += 13; }
        else this.cycles += 8;
        break;
      }

      // ── CALL / RET (chamada e retorno de sub-rotinas) ────────────
      case 0xCD: { let a=this.fetchWord(); this.push16(this.PC); this.PC=a; this.cycles+=17; break; } // CALL nn
      case 0xC9: this.PC = this.pop16(); this.cycles += 10; break;  // RET
      case 0xC8: { if(this.flagZ)  { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET Z
      case 0xC0: { if(!this.flagZ) { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET NZ
      case 0xD8: { if(this.flagC)  { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET C
      case 0xD0: { if(!this.flagC) { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET NC

      // ── CALL condicionais — COMPLETO ────────────────────────────
      case 0xCC: { let a=this.fetchWord(); if( this.flagZ) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL Z
      case 0xC4: { let a=this.fetchWord(); if(!this.flagZ) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL NZ
      case 0xDC: { let a=this.fetchWord(); if( this.flagC) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL C
      case 0xD4: { let a=this.fetchWord(); if(!this.flagC) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL NC
      case 0xEC: { let a=this.fetchWord(); if( this.flagP) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL PE
      case 0xE4: { let a=this.fetchWord(); if(!this.flagP) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL PO
      case 0xFC: { let a=this.fetchWord(); if( this.flagS) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL M
      case 0xF4: { let a=this.fetchWord(); if(!this.flagS) { this.push16(this.PC); this.PC=a; this.cycles+=17; } else this.cycles+=10; break; }  // CALL P

      // ── RET condicionais — COMPLETO ──────────────────────────────
      case 0xE8: { if( this.flagP) { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET PE
      case 0xE0: { if(!this.flagP) { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET PO
      case 0xF8: { if( this.flagS) { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET M
      case 0xF0: { if(!this.flagS) { this.PC=this.pop16(); this.cycles+=11; } else this.cycles+=5; break; } // RET P

      // ── EX (SP), HL ──────────────────────────────────────────────
      // Troca os 2 bytes no topo da pilha com HL
      case 0xE3: {
        let lo = this.mem.read(this.SP);
        let hi = this.mem.read(this.SP + 1);
        this.mem.write(this.SP,     this.L);
        this.mem.write(this.SP + 1, this.H);
        this.L = lo; this.H = hi;
        this.cycles += 19; break;
      }

      // ── RST n (chamadas rápidas para endereços fixos) ────────────
      case 0xC7: this.push16(this.PC); this.PC=0x00; this.cycles+=11; break; // RST 00H
      case 0xCF: this.push16(this.PC); this.PC=0x08; this.cycles+=11; break; // RST 08H
      case 0xD7: this.push16(this.PC); this.PC=0x10; this.cycles+=11; break; // RST 10H
      case 0xDF: this.push16(this.PC); this.PC=0x18; this.cycles+=11; break; // RST 18H
      case 0xE7: this.push16(this.PC); this.PC=0x20; this.cycles+=11; break; // RST 20H
      case 0xEF: this.push16(this.PC); this.PC=0x28; this.cycles+=11; break; // RST 28H
      case 0xF7: this.push16(this.PC); this.PC=0x30; this.cycles+=11; break; // RST 30H
      case 0xFF: this.push16(this.PC); this.PC=0x38; this.cycles+=11; break; // RST 38H

      // ── PUSH / POP ───────────────────────────────────────────────
      case 0xC5: this.push16(this.BC); this.cycles += 11; break; // PUSH BC
      case 0xD5: this.push16(this.DE); this.cycles += 11; break; // PUSH DE
      case 0xE5: this.push16(this.HL); this.cycles += 11; break; // PUSH HL
      case 0xF5: this.push16(this.AF); this.cycles += 11; break; // PUSH AF
      case 0xC1: this.BC = this.pop16(); this.cycles += 10; break; // POP BC
      case 0xD1: this.DE = this.pop16(); this.cycles += 10; break; // POP DE
      case 0xE1: this.HL = this.pop16(); this.cycles += 10; break; // POP HL
      case 0xF1: this.AF = this.pop16(); this.cycles += 10; break; // POP AF

      // ── EX (troca de registradores) ──────────────────────────────
      case 0xEB: { // EX DE, HL
        let tmp = this.DE; this.DE = this.HL; this.HL = tmp;
        this.cycles += 4; break;
      }
      case 0x08: { // EX AF, AF'
        let tA=this.A, tF=this.F;
        this.A=this.A2; this.F=this.F2; this.A2=tA; this.F2=tF;
        this.cycles += 4; break;
      }
      case 0xD9: { // EXX (troca BC,DE,HL com alternativos)
        let tB=this.B,tC=this.C,tD=this.D,tE=this.E,tH=this.H,tL=this.L;
        this.B=this.B2;this.C=this.C2;this.D=this.D2;
        this.E=this.E2;this.H=this.H2;this.L=this.L2;
        this.B2=tB;this.C2=tC;this.D2=tD;
        this.E2=tE;this.H2=tH;this.L2=tL;
        this.cycles += 4; break;
      }

      // ── I/O (entrada e saída de portas) ─────────────────────────
      case 0xD3: { let port=this.fetchByte(); this.io.write(port, this.A); this.cycles+=11; break; } // OUT (n), A
      case 0xDB: { let port=this.fetchByte(); this.A=this.io.read(port);   this.cycles+=11; break; } // IN A, (n)

      // ── Controle de interrupções ─────────────────────────────────
      case 0xF3: this.IFF1 = this.IFF2 = false; this.cycles += 4; break; // DI (disable interrupts)
      case 0xFB: // EI — habilita interrupções com delay de 1 instrução (Z80 real)
        // IFF2 vira true imediatamente; IFF1 só vira true APÓS a próxima instrução
        // Implementamos: marcar pendente, processar no início do próximo step()
        this.IFF2 = true;
        this.eiPending = true;   // IFF1 será setado no início do próximo step()
        this.cycles += 4; break;

      // ── RLCA, RRCA, RLA, RRA (rotações do acumulador) ───────────
      case 0x07: { // RLCA
        let c = this.A >> 7;
        this.A = ((this.A << 1) | c) & 0xFF;
        this.F = (this.F & 0xC4) | c;
        this.cycles += 4; break;
      }
      case 0x0F: { // RRCA
        let c = this.A & 1;
        this.A = ((this.A >> 1) | (c << 7)) & 0xFF;
        this.F = (this.F & 0xC4) | c;
        this.cycles += 4; break;
      }
      case 0x17: { // RLA
        let oldC = this.flagC;
        let newC = this.A >> 7;
        this.A = ((this.A << 1) | oldC) & 0xFF;
        this.F = (this.F & 0xC4) | newC;
        this.cycles += 4; break;
      }
      case 0x1F: { // RRA
        let oldC = this.flagC;
        let newC = this.A & 1;
        this.A = ((this.A >> 1) | (oldC << 7)) & 0xFF;
        this.F = (this.F & 0xC4) | newC;
        this.cycles += 4; break;
      }

      // ── HALT ─────────────────────────────────────────────────────
      case 0x76: this.halted = true; this.cycles += 4; break;

      // ── DAA (Decimal Adjust Accumulator) ─────────────────────────
      // Após ADD/SUB em BCD, ajusta o acumulador para resultado BCD correto
      case 0x27: {
        let a = this.A;
        let c = this.flagC, h = this.flagH, n = this.flagN;
        if (!n) {
          if (h || (a & 0x0F) > 9)  a += 0x06;
          if (c || a > 0x99)        { a += 0x60; c = 1; }
        } else {
          if (h || (a & 0x0F) > 9)  a -= 0x06;
          if (c || (this.A > 0x99)) { a -= 0x60; c = 1; }
        }
        this.A = a & 0xFF;
        this.F = (this.F & 0x02) |
                 ((this.A & 0x80) ? 0x80 : 0) |
                 (this.A === 0 ? 0x40 : 0) |
                 (this.parity(this.A) << 2) | c;
        this.cycles += 4; break;
      }

      // ── CPL (complemento do acumulador) ─────────────────────────
      case 0x2F: this.A = (~this.A) & 0xFF; this.F |= 0x12; this.cycles += 4; break;

      // ── SCF / CCF ────────────────────────────────────────────────
      case 0x37: this.F = (this.F & 0xC4) | 1; this.cycles += 4; break;  // SCF: seta Carry
      case 0x3F: this.F ^= 1; this.cycles += 4; break;                    // CCF: inverte Carry

      // ── Prefixo CB (operações de bit) ────────────────────────────
      case 0xCB: this.executeCB(); break;

      // ── Prefixo ED (instruções estendidas) ───────────────────────
      case 0xED: this.executeED(); break;

      // ── Prefixos DD e FD (instruções com IX / IY) ────────────────
      case 0xDD: this.executeXY(this.IX, v => this.IX = v); break;
      case 0xFD: this.executeXY(this.IY, v => this.IY = v); break;

      default:
        // Opcode não implementado — registra e continua
        if (typeof DBG !== 'undefined') DBG.onUnknown(pc-1, opcode, null);
        sysLog(`Opcode ${hex8(opcode)} em PC=${hex16(pc-1)} não implementado`, 'warn');
        this.cycles += 4;
        break;
    }

    return this.cycles - startCycles;
  }

  /* ── Helpers aritméticos ──────────────────────────────────────── */
  addA(v) {
    let r = this.A + v;
    let c = (r > 0xFF) ? 1 : 0;
    let h = (((this.A & 0xF) + (v & 0xF)) > 0xF) ? 1 : 0;
    let ov = (~(this.A ^ v) & (this.A ^ r) & 0x80) ? 1 : 0;
    this.A = r & 0xFF;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | (h<<4) | (ov<<2) | c;
  }
  subA(v) {
    let r = this.A - v;
    let c = (r < 0) ? 1 : 0;
    let h = ((this.A & 0xF) < (v & 0xF)) ? 1 : 0;
    let ov = ((this.A ^ v) & (this.A ^ r) & 0x80) ? 1 : 0;
    this.A = r & 0xFF;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | (h<<4) | (ov<<2) | 0x02 | c;
  }
  // ADC A, v — soma v + Carry ao acumulador
  adcA(v) {
    let c0 = this.flagC;
    let r  = this.A + v + c0;
    let c  = (r > 0xFF) ? 1 : 0;
    let h  = (((this.A & 0xF) + (v & 0xF) + c0) > 0xF) ? 1 : 0;
    let ov = (~(this.A ^ v) & (this.A ^ r) & 0x80) ? 1 : 0;
    this.A = r & 0xFF;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | (h<<4) | (ov<<2) | c;
  }
  // SBC A, v — subtrai v + Carry do acumulador
  sbcA(v) {
    let c0 = this.flagC;
    let r  = this.A - v - c0;
    let c  = (r < 0) ? 1 : 0;
    let h  = ((this.A & 0xF) < ((v & 0xF) + c0)) ? 1 : 0;
    let ov = ((this.A ^ v) & (this.A ^ r) & 0x80) ? 1 : 0;
    this.A = r & 0xFF;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | (h<<4) | (ov<<2) | 0x02 | c;
  }
  andA(v) {
    this.A &= v;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | 0x10 | (this.parity(this.A)<<2);
  }
  orA(v) {
    this.A |= v;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | (this.parity(this.A)<<2);
  }
  xorA(v) {
    this.A ^= v;
    this.F = ((this.A&0x80)?0x80:0) | (this.A===0?0x40:0) | (this.parity(this.A)<<2);
  }
  cpA(v) {
    let r = this.A - v;
    let c = (r < 0) ? 1 : 0;
    let h = ((this.A & 0xF) < (v & 0xF)) ? 1 : 0;
    let ov = ((this.A ^ v) & (this.A ^ r) & 0x80) ? 1 : 0;
    let r8 = r & 0xFF;
    this.F = ((r8&0x80)?0x80:0) | (r8===0?0x40:0) | (h<<4) | (ov<<2) | 0x02 | c;
  }
  addHL(v) {
    let r = this.HL + v;
    let c = (r > 0xFFFF) ? 1 : 0;
    let h = (((this.HL & 0xFFF) + (v & 0xFFF)) > 0xFFF) ? 1 : 0;
    this.HL = r & 0xFFFF;
    this.F = (this.F & 0xC4) | (h << 4) | c;
  }
  adcHL(v) {
    let c0 = this.flagC;
    let r  = this.HL + v + c0;
    let c  = (r > 0xFFFF) ? 1 : 0;
    let h  = (((this.HL & 0xFFF) + (v & 0xFFF) + c0) > 0xFFF) ? 1 : 0;
    let ov = (~(this.HL ^ v) & (this.HL ^ r) & 0x8000) ? 1 : 0;
    this.HL = r & 0xFFFF;
    let s  = (this.HL >> 15) & 1;
    this.F = (s<<7) | (this.HL===0?0x40:0) | (h<<4) | (ov<<2) | c;
  }
  sbcHL(v) {
    let c0 = this.flagC;
    let r  = this.HL - v - c0;
    let c  = (r < 0) ? 1 : 0;
    let h  = (((this.HL & 0xFFF) < ((v & 0xFFF) + c0))) ? 1 : 0;
    let ov = ((this.HL ^ v) & (this.HL ^ r) & 0x8000) ? 1 : 0;
    this.HL = r & 0xFFFF;
    let s  = (this.HL >> 15) & 1;
    this.F = (s<<7) | (this.HL===0?0x40:0) | (h<<4) | (ov<<2) | 0x02 | c;
  }
  setFlagsInc(before, after) {
    let ov = (before === 0x7F) ? 1 : 0;
    let h  = ((before & 0xF) === 0xF) ? 1 : 0;
    this.F = (this.F & 0x01) | ((after&0x80)?0x80:0) | (after===0?0x40:0) | (h<<4) | (ov<<2);
  }
  setFlagsDec(before, after) {
    let ov = (before === 0x80) ? 1 : 0;
    let h  = ((before & 0xF) === 0x00) ? 1 : 0;
    this.F = (this.F & 0x01) | ((after&0x80)?0x80:0) | (after===0?0x40:0) | (h<<4) | (ov<<2) | 0x02;
  }

  /* Converte byte sem sinal para com sinal (-128..127) */
  signed8(v) { return (v < 128) ? v : v - 256; }

  /* ── Prefixo CB: operações de bit (RLC, RRC, RL, RR, SLA, SRA, SRL, BIT, SET, RES) */
  executeCB() {
    let op = this.fetchByte();
    let reg = op & 0x07;
    let bit = (op >> 3) & 0x07;
    let grp = op >> 6;

    const getR = r => [this.B,this.C,this.D,this.E,this.H,this.L,this.mem.read(this.HL),this.A][r];
    const setR = (r, v) => {
      v &= 0xFF;
      const setters = [
        v => this.B=v, v => this.C=v, v => this.D=v, v => this.E=v,
        v => this.H=v, v => this.L=v, v => this.mem.write(this.HL, v), v => this.A=v
      ];
      setters[r](v);
    };

    let val = getR(reg);

    if (grp === 0) { // Rotações e shifts
      let c, r;
      if (bit === 0) { c=val>>7;     r=((val<<1)|c)&0xFF; }           // RLC
      else if(bit===1){ c=val&1;     r=((val>>1)|(c<<7))&0xFF; }      // RRC
      else if(bit===2){ c=val>>7;    r=((val<<1)|this.flagC)&0xFF; }  // RL
      else if(bit===3){ c=val&1;     r=((val>>1)|(this.flagC<<7))&0xFF; } // RR
      else if(bit===4){ c=val>>7;    r=(val<<1)&0xFF; }                // SLA
      else if(bit===5){ c=val&1;     r=((val>>1)|(val&0x80))&0xFF; }  // SRA
      else if(bit===6){ c=val>>7;    r=(val<<1)&0xFF; }                // SLL (undoc)
      else             { c=val&1;    r=(val>>1)&0xFF; }                // SRL
      setR(reg, r);
      this.F = ((r&0x80)?0x80:0)|(r===0?0x40:0)|(this.parity(r)<<2)|c;
    } else if (grp === 1) { // BIT — testa bit
      let z = (val & (1<<bit)) ? 0 : 1;
      this.F = (this.F & 0x01) | (z ? 0x40 : 0) | 0x10;
    } else if (grp === 2) { // RES — limpa bit
      setR(reg, val & ~(1 << bit));
    } else {                 // SET — seta bit
      setR(reg, val | (1 << bit));
    }
    this.cycles += (reg === 6) ? 15 : 8;
  }

  /* ── Prefixo ED: instruções estendidas (LDIR, LDDR, IN, OUT, etc.) */
  executeED() {
    let op = this.fetchByte();
    switch (op) {
      case 0x43: { let a=this.fetchWord(); this.mem.write(a,this.C); this.mem.write(a+1,this.B); this.cycles+=20; break; } // LD (nn),BC
      case 0x53: { let a=this.fetchWord(); this.mem.write(a,this.E); this.mem.write(a+1,this.D); this.cycles+=20; break; } // LD (nn),DE
      case 0x63: { let a=this.fetchWord(); this.mem.write(a,this.L); this.mem.write(a+1,this.H); this.cycles+=20; break; } // LD (nn),HL
      case 0x73: { let a=this.fetchWord(); this.mem.write(a,this.SP&0xFF); this.mem.write(a+1,this.SP>>8); this.cycles+=20; break; } // LD (nn),SP
      case 0x4B: { let a=this.fetchWord(); this.C=this.mem.read(a); this.B=this.mem.read(a+1); this.cycles+=20; break; } // LD BC,(nn)
      case 0x5B: { let a=this.fetchWord(); this.E=this.mem.read(a); this.D=this.mem.read(a+1); this.cycles+=20; break; } // LD DE,(nn)
      case 0x6B: { let a=this.fetchWord(); this.L=this.mem.read(a); this.H=this.mem.read(a+1); this.cycles+=20; break; } // LD HL,(nn)
      case 0x7B: { let a=this.fetchWord(); this.SP=(this.mem.read(a+1)<<8)|this.mem.read(a); this.cycles+=20; break; } // LD SP,(nn)

      case 0x56: this.interruptMode = 1; this.cycles += 8; break; // IM 1
      case 0x5E: this.interruptMode = 2; this.cycles += 8; break; // IM 2
      case 0x46: this.interruptMode = 0; this.cycles += 8; break; // IM 0

      case 0x47: this.I = this.A; this.cycles += 9; break;  // LD I, A
      case 0x4F: this.R = this.A; this.cycles += 9; break;  // LD R, A
      case 0x57: this.A = this.I; this.cycles += 9; break;  // LD A, I
      case 0x5F: this.A = this.R; this.cycles += 9; break;  // LD A, R

      case 0x45: // RETN (retorna de NMI)
      case 0x4D: { this.IFF1 = this.IFF2; this.PC = this.pop16(); this.cycles += 14; break; } // RETI

      // LDIR: copia (HL) → (DE), decrementa BC, repete enquanto BC!=0
      case 0xB0: {
        do {
          this.mem.write(this.DE, this.mem.read(this.HL));
          this.HL = (this.HL + 1) & 0xFFFF;
          this.DE = (this.DE + 1) & 0xFFFF;
          this.BC = (this.BC - 1) & 0xFFFF;
          this.cycles += 21;
        } while (this.BC !== 0);
        this.cycles += -5; // ajuste final
        this.F &= ~0x16;
        break;
      }
      // LDDR: igual ao LDIR mas decrementando
      case 0xB8: {
        do {
          this.mem.write(this.DE, this.mem.read(this.HL));
          this.HL = (this.HL - 1) & 0xFFFF;
          this.DE = (this.DE - 1) & 0xFFFF;
          this.BC = (this.BC - 1) & 0xFFFF;
          this.cycles += 21;
        } while (this.BC !== 0);
        this.cycles += -5;
        this.F &= ~0x16;
        break;
      }
      // CPIR: compara (HL) com A, incrementa, repete enquanto BC!=0 e não achou
      case 0xB1: {
        let found = false;
        do {
          let v = this.mem.read(this.HL);
          this.HL = (this.HL + 1) & 0xFFFF;
          this.BC = (this.BC - 1) & 0xFFFF;
          this.cycles += 21;
          if (v === this.A) { found = true; break; }
        } while (this.BC !== 0);
        this.F = (this.F & 0x01) | 0x42 | (found ? 0 : 0x04);
        break;
      }

      // IN r, (C)
      case 0x40: this.B=this.io.read(this.C); this.cycles+=12; break;
      case 0x48: this.C=this.io.read(this.C); this.cycles+=12; break;
      case 0x50: this.D=this.io.read(this.C); this.cycles+=12; break;
      case 0x58: this.E=this.io.read(this.C); this.cycles+=12; break;
      case 0x60: this.H=this.io.read(this.C); this.cycles+=12; break;
      case 0x68: this.L=this.io.read(this.C); this.cycles+=12; break;
      case 0x78: this.A=this.io.read(this.C); this.cycles+=12; break;

      // OUT (C), r
      case 0x41: this.io.write(this.C, this.B); this.cycles+=12; break;
      case 0x49: this.io.write(this.C, this.C); this.cycles+=12; break;
      case 0x51: this.io.write(this.C, this.D); this.cycles+=12; break;
      case 0x59: this.io.write(this.C, this.E); this.cycles+=12; break;
      case 0x61: this.io.write(this.C, this.H); this.cycles+=12; break;
      case 0x69: this.io.write(this.C, this.L); this.cycles+=12; break;
      case 0x79: this.io.write(this.C, this.A); this.cycles+=12; break;

      // NEG (nega o acumulador: A = 0 - A)
      case 0x44: { let tmp=this.A; this.A=0; this.subA(tmp); this.cycles+=8; break; }

      // ADC HL, rr — soma rr + Carry em HL (afeta flags S,Z,H,V,C)
      case 0x4A: this.adcHL(this.BC); this.cycles+=15; break; // ADC HL, BC
      case 0x5A: this.adcHL(this.DE); this.cycles+=15; break; // ADC HL, DE
      case 0x6A: this.adcHL(this.HL); this.cycles+=15; break; // ADC HL, HL
      case 0x7A: this.adcHL(this.SP); this.cycles+=15; break; // ADC HL, SP

      // SBC HL, rr — subtrai rr + Carry de HL (afeta flags S,Z,H,V,N,C)
      case 0x42: this.sbcHL(this.BC); this.cycles+=15; break; // SBC HL, BC
      case 0x52: this.sbcHL(this.DE); this.cycles+=15; break; // SBC HL, DE
      case 0x62: this.sbcHL(this.HL); this.cycles+=15; break; // SBC HL, HL
      case 0x72: this.sbcHL(this.SP); this.cycles+=15; break; // SBC HL, SP

        // OUTI: OUT (C), (HL) → HL++, B--  [linha ~1985]
      case 0xA3: {
        let val = this.mem.read(this.HL);
        this.io.write(this.C, val);
        this.HL = (this.HL + 1) & 0xFFFF;
        this.B = (this.B - 1) & 0xFF;
        this.F = (this.B === 0 ? 0x40 : 0) | (this.B & 0x80) | 0x02;
        this.cycles += 16;
        break;
      }
       // ── INI: IN (HL),(C) → HL++, B-- ────────────────────────────
      case 0xA2: {
        let val = this.io.read(this.C);
        this.mem.write(this.HL, val);
        this.HL = (this.HL + 1) & 0xFFFF;
        this.B  = (this.B - 1) & 0xFF;
        this.F  = (this.B === 0 ? 0x40 : 0) | (this.B & 0x80) | 0x02;
        this.cycles += 16;
        break;
      }

      // ── INIR: repete INI até B==0 ────────────────────────────────
      case 0xB2: {
        do {
          let val = this.io.read(this.C);
          this.mem.write(this.HL, val);
          this.HL = (this.HL + 1) & 0xFFFF;
          this.B  = (this.B - 1) & 0xFF;
          this.cycles += 21;
        } while (this.B !== 0);
        this.F = 0x40 | 0x02; // Z=1, N=1
        this.cycles -= 5;
        break;
      }

      // ── IND: IN (HL),(C) → HL--, B-- ────────────────────────────
      case 0xAA: {
        let val = this.io.read(this.C);
        this.mem.write(this.HL, val);
        this.HL = (this.HL - 1) & 0xFFFF;
        this.B  = (this.B - 1) & 0xFF;
        this.F  = (this.B === 0 ? 0x40 : 0) | (this.B & 0x80) | 0x02;
        this.cycles += 16;
        break;
      }

      // ── INDR: repete IND até B==0 ────────────────────────────────
      case 0xBA: {
        do {
          let val = this.io.read(this.C);
          this.mem.write(this.HL, val);
          this.HL = (this.HL - 1) & 0xFFFF;
          this.B  = (this.B - 1) & 0xFF;
          this.cycles += 21;
        } while (this.B !== 0);
        this.F = 0x40 | 0x02;
        this.cycles -= 5;
        break;
      }

      // ── OTIR: repete OUTI até B==0 ───────────────────────────────
      case 0xB3: {
        do {
          let val = this.mem.read(this.HL);
          this.io.write(this.C, val);
          this.HL = (this.HL + 1) & 0xFFFF;
          this.B  = (this.B - 1) & 0xFF;
          this.cycles += 21;
        } while (this.B !== 0);
        this.F = 0x40 | 0x02;
        this.cycles -= 5;
        break;
      }

      // ── OUTD: OUT (C),(HL) → HL--, B-- ──────────────────────────
      case 0xAB: {
        let val = this.mem.read(this.HL);
        this.io.write(this.C, val);
        this.HL = (this.HL - 1) & 0xFFFF;
        this.B  = (this.B - 1) & 0xFF;
        this.F  = (this.B === 0 ? 0x40 : 0) | (this.B & 0x80) | 0x02;
        this.cycles += 16;
        break;
      }

      // ── OTDR: repete OUTD até B==0 ───────────────────────────────
      case 0xBB: {
        do {
          let val = this.mem.read(this.HL);
          this.io.write(this.C, val);
          this.HL = (this.HL - 1) & 0xFFFF;
          this.B  = (this.B - 1) & 0xFF;
          this.cycles += 21;
        } while (this.B !== 0);
        this.F = 0x40 | 0x02;
        this.cycles -= 5;
        break;
      }
      // ── LDI: (DE)←(HL), HL++, DE++, BC-- ───────────────────────
      case 0xA0: {
        this.mem.write(this.DE, this.mem.read(this.HL));
        this.HL = (this.HL + 1) & 0xFFFF;
        this.DE = (this.DE + 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        this.F  = (this.F & 0xC1) | (this.BC !== 0 ? 0x04 : 0) | 0x00;
        this.cycles += 16;
        break;
      }

      // ── LDD: (DE)←(HL), HL--, DE--, BC-- ───────────────────────
      case 0xA8: {
        this.mem.write(this.DE, this.mem.read(this.HL));
        this.HL = (this.HL - 1) & 0xFFFF;
        this.DE = (this.DE - 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        this.F  = (this.F & 0xC1) | (this.BC !== 0 ? 0x04 : 0) | 0x00;
        this.cycles += 16;
        break;
      }

      // ── CPI: compara A com (HL), HL++, BC-- ─────────────────────
      case 0xA1: {
        let v  = this.mem.read(this.HL);
        let r  = (this.A - v) & 0xFF;
        this.HL = (this.HL + 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        let h  = ((this.A & 0xF) < (v & 0xF)) ? 1 : 0;
        this.F  = (this.F & 0x01) | ((r&0x80)?0x80:0) | (r===0?0x40:0) | (h<<4) | (this.BC!==0?0x04:0) | 0x02;
        this.cycles += 16;
        break;
      }

      // ── CPD: compara A com (HL), HL--, BC-- ─────────────────────
      case 0xA9: {
        let v  = this.mem.read(this.HL);
        let r  = (this.A - v) & 0xFF;
        this.HL = (this.HL - 1) & 0xFFFF;
        this.BC = (this.BC - 1) & 0xFFFF;
        let h  = ((this.A & 0xF) < (v & 0xF)) ? 1 : 0;
        this.F  = (this.F & 0x01) | ((r&0x80)?0x80:0) | (r===0?0x40:0) | (h<<4) | (this.BC!==0?0x04:0) | 0x02;
        this.cycles += 16;
        break;
      }

      // ── CPIR: repete CPI até BC==0 ou A==(HL) ───────────────────
      case 0xB1: {
        let found = false;
        do {
          let v = this.mem.read(this.HL);
          this.HL = (this.HL + 1) & 0xFFFF;
          this.BC = (this.BC - 1) & 0xFFFF;
          this.cycles += 21;
          if (v === this.A) { found = true; break; }
        } while (this.BC !== 0);
        let h = ((this.A & 0xF) < (this.mem.read((this.HL-1)&0xFFFF) & 0xF)) ? 1 : 0;
        this.F = (this.F & 0x01) | (found?0x40:0) | (h<<4) | (this.BC!==0?0x04:0) | 0x02;
        break;
      }

      // ── CPDR: repete CPD até BC==0 ou A==(HL) ───────────────────
      case 0xB9: {
        let found = false;
        do {
          let v = this.mem.read(this.HL);
          this.HL = (this.HL - 1) & 0xFFFF;
          this.BC = (this.BC - 1) & 0xFFFF;
          this.cycles += 21;
          if (v === this.A) { found = true; break; }
        } while (this.BC !== 0);
        this.F = (this.F & 0x01) | (found?0x40:0) | (this.BC!==0?0x04:0) | 0x02;
        break;
      }

      default:
        if (typeof DBG !== 'undefined') DBG.onUnknown(this.PC-1, op, 'ED');
        sysLog(`ED ${hex8(op)} não implementado`, 'warn');
        this.cycles += 8;
    }
  }

  /* ── Prefixo DD/FD: instruções com IX ou IY ────────────────── */
   /* ── Prefixo DD/FD: instruções com IX ou IY ────────────────── */
  executeXY(XY, setXY) {
    let op = this.fetchByte();
    let d, addr;
    const disp = () => { let b = this.fetchByte(); return this.signed8(b); };

    switch (op) {
      // ============================================================
      // LD IX/IY, nn / LD (nn), IX / LD IX, (nn) / LD SP, IX
      // ============================================================
      case 0x21: setXY(this.fetchWord()); this.cycles += 14; break;          // LD IX, nn
      case 0x22: { let a = this.fetchWord(); this.mem.write(a, XY & 0xFF); this.mem.write(a + 1, XY >> 8); this.cycles += 20; break; } // LD (nn), IX
      case 0x2A: { let a = this.fetchWord(); setXY((this.mem.read(a + 1) << 8) | this.mem.read(a)); this.cycles += 20; break; } // LD IX, (nn)
      case 0xF9: this.SP = XY; this.cycles += 10; break;                     // LD SP, IX
      case 0xE5: this.push16(XY); this.cycles += 15; break;                  // PUSH IX
      case 0xE1: setXY(this.pop16()); this.cycles += 14; break;              // POP IX
      case 0x23: setXY((XY + 1) & 0xFFFF); this.cycles += 10; break;         // INC IX
      case 0x2B: setXY((XY - 1) & 0xFFFF); this.cycles += 10; break;         // DEC IX

      // ============================================================
      // ADD IX, rr
      // ============================================================
      case 0x09: this.addHL(XY); this.cycles += 15; break;  // ADD IX, BC
      case 0x19: this.addHL(XY); this.cycles += 15; break;  // ADD IX, DE
      case 0x29: this.addHL(XY); this.cycles += 15; break;  // ADD IX, IX
      case 0x39: this.addHL(XY); this.cycles += 15; break;  // ADD IX, SP

      // ============================================================
      // LD r, (IX+d) - TODOS OS REGISTRADORES (incluindo 0x46 e 0x4E!)
      // ============================================================
      case 0x46: d = disp(); this.B = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD B, (IX+d)
      case 0x4E: d = disp(); this.C = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD C, (IX+d)
      case 0x56: d = disp(); this.D = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD D, (IX+d)
      case 0x5E: d = disp(); this.E = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD E, (IX+d)
      case 0x66: d = disp(); this.H = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD H, (IX+d)
      case 0x6E: d = disp(); this.L = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD L, (IX+d)
      case 0x7E: d = disp(); this.A = this.mem.read((XY + d) & 0xFFFF); this.cycles += 19; break; // LD A, (IX+d)

      // ============================================================
      // LD (IX+d), r - TODOS OS REGISTRADORES
      // ============================================================
      case 0x70: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.B); this.cycles += 19; break;
      case 0x71: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.C); this.cycles += 19; break;
      case 0x72: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.D); this.cycles += 19; break;
      case 0x73: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.E); this.cycles += 19; break;
      case 0x74: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.H); this.cycles += 19; break;
      case 0x75: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.L); this.cycles += 19; break;
      case 0x77: d = disp(); this.mem.write((XY + d) & 0xFFFF, this.A); this.cycles += 19; break;

      // ============================================================
      // LD (IX+d), n
      // ============================================================
      case 0x36: { d = disp(); let n = this.fetchByte(); this.mem.write((XY + d) & 0xFFFF, n); this.cycles += 19; break; }

      // ============================================================
      // Operações Aritméticas com (IX+d)
      // ============================================================
      case 0x86: d = disp(); this.addA(this.mem.read((XY + d) & 0xFFFF)); this.cycles += 19; break; // ADD A, (IX+d)
      case 0x8E: d = disp(); this.adcA(this.mem.read((XY + d) & 0xFFFF)); this.cycles += 19; break; // ADC A, (IX+d)
      case 0x96: d = disp(); this.subA(this.mem.read((XY + d) & 0xFFFF)); this.cycles += 19; break; // SUB (IX+d)
      case 0x9E: d = disp(); this.sbcA(this.mem.read((XY + d) & 0xFFFF)); this.cycles += 19; break; // SBC A, (IX+d)
      case 0xA6: d = disp(); this.andA(this.mem.read((XY + d) & 0xFFFF)); this.cycles += 19; break; // AND (IX+d)
      case 0xAE: d = disp(); this.xorA(this.mem.read((XY + d) & 0xFFFF)); this.cycles += 19; break; // XOR (IX+d)
      case 0xB6: d = disp(); this.orA(this.mem.read((XY + d) & 0xFFFF));  this.cycles += 19; break; // OR (IX+d)
      case 0xBE: d = disp(); this.cpA(this.mem.read((XY + d) & 0xFFFF));  this.cycles += 19; break; // CP (IX+d)

      // ============================================================
      // INC/DEC (IX+d)
      // ============================================================
      case 0x34: {
        d = disp();
        addr = (XY + d) & 0xFFFF;
        let r = this.mem.read(addr);
        let n = (r + 1) & 0xFF;
        this.setFlagsInc(r, n);
        this.mem.write(addr, n);
        this.cycles += 23;
        break;
      }
      case 0x35: {
        d = disp();
        addr = (XY + d) & 0xFFFF;
        let r = this.mem.read(addr);
        let n = (r - 1) & 0xFF;
        this.setFlagsDec(r, n);
        this.mem.write(addr, n);
        this.cycles += 23;
        break;
      }

      // ============================================================
      // JP (IX)
      // ============================================================
      case 0xE9: this.PC = XY; this.cycles += 8; break;

      // ============================================================
      // Instruções não implementadas
      // ============================================================

        // ============================================================
// Prefixo DDCB / FDCB: instruções de bits com (IX+d) / (IY+d)
// Formato: DD CB dd op  (4 bytes)
//          disp vem ANTES do opcode final — ordem incomum!
// ============================================================
case 0xCB: {
  d = disp();                          // lê o deslocamento
  addr = (XY + d) & 0xFFFF;
  let cbOp = this.fetchByte();         // lê o opcode CB real

  let val = this.mem.read(addr);

  // ── RLC / RRC / RL / RR / SLA / SRA / SLL / SRL ──────────
  if (cbOp >= 0x00 && cbOp <= 0x07) { // RLC (IX+d)
    val = ((val << 1) | (val >> 7)) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | (val & 1);
    this.mem.write(addr, val);
  } else if (cbOp >= 0x08 && cbOp <= 0x0F) { // RRC (IX+d)
    let c = val & 1;
    val = ((val >> 1) | (c << 7)) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | c;
    this.mem.write(addr, val);
  } else if (cbOp >= 0x10 && cbOp <= 0x17) { // RL (IX+d)
    let oldC = this.flagC;
    let newC = (val >> 7) & 1;
    val = ((val << 1) | oldC) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | newC;
    this.mem.write(addr, val);
  } else if (cbOp >= 0x18 && cbOp <= 0x1F) { // RR (IX+d)
    let oldC = this.flagC;
    let newC = val & 1;
    val = ((val >> 1) | (oldC << 7)) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | newC;
    this.mem.write(addr, val);
  } else if (cbOp >= 0x20 && cbOp <= 0x27) { // SLA (IX+d)
    let c = (val >> 7) & 1;
    val = (val << 1) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | c;
    this.mem.write(addr, val);
  } else if (cbOp >= 0x28 && cbOp <= 0x2F) { // SRA (IX+d)
    let c = val & 1;
    val = ((val >> 1) | (val & 0x80)) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | c;
    this.mem.write(addr, val);
  } else if (cbOp >= 0x38 && cbOp <= 0x3F) { // SRL (IX+d)
    let c = val & 1;
    val = (val >> 1) & 0xFF;
    this.F = (val === 0 ? 0x40 : 0) | (val & 0x80 ? 0x80 : 0) | c;
    this.mem.write(addr, val);

  // ── BIT b, (IX+d) — testa bit ─────────────────────────────
  } else if (cbOp >= 0x40 && cbOp <= 0x7F) {
    let bit = (cbOp >> 3) & 7;
    let z = (val >> bit) & 1;
    this.F = (this.F & 0x01) | (z === 0 ? 0x44 : 0x00) | (bit === 7 && z ? 0x80 : 0);

  // ── RES b, (IX+d) — limpa bit ─────────────────────────────
  } else if (cbOp >= 0x80 && cbOp <= 0xBF) {
    let bit = (cbOp >> 3) & 7;
    val &= ~(1 << bit) & 0xFF;
    this.mem.write(addr, val);

  // ── SET b, (IX+d) — seta bit ──────────────────────────────
  } else if (cbOp >= 0xC0 && cbOp <= 0xFF) {
    let bit = (cbOp >> 3) & 7;
    val |= (1 << bit);
    this.mem.write(addr, val);
  }

  this.cycles += 23;
  break;
}
      default:
        if (typeof DBG !== 'undefined') DBG.onUnknown(this.PC-1, op, 'DD/FD');
        sysLog(`DD/FD ${hex8(op)} não implementado`, 'warn');
        this.cycles += 8;
        break;
    }
  }
}