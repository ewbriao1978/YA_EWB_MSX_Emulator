/* =========================================================
   MSX Emulator Educacional v8
   Desenvolvido para fins didáticos — Z80 + TMS9918 + AY-3-8910
   ========================================================= */

// IOMapper — roteia portas Z80 IN/OUT
// 0x98/0x99: VDP  0xA0/0xA1: PSG  0xA8: slots  0xAA: teclado

class IOMapper {
   constructor(vdp, psg, keyboard, memory, emulatorRef) {
    this.vdp = vdp;
    this.psg = psg;
    this.keyboard = keyboard;
    this.memory = memory;
    this.emulator = emulatorRef;  // ← GUARDA REFERÊNCIA
    this.primarySlotReg = 0;
  }

  /* Leitura de porta I/O (instrução IN A, (n)) */
  read(port) {
    port &= 0xFF;

    if (port === 0x98) return this.vdp.readData();    // VDP: dados VRAM
    if (port === 0x99) return this.vdp.readStatus();  // VDP: status

    if (port === 0xA2) return this.psg.readRegister();// PSG: leitura

    if (port === 0xA8) return this.primarySlotReg;    // PPI: slot primário
    if (port === 0xA9) return this.keyboard.readRow();// PPI: linha do teclado
    if (port === 0xAB) return 0xFF;                   // PPI: subslot (simplificado)

    return 0xFF;  // portas não mapeadas retornam 0xFF
  }

  /* Escrita de porta I/O (instrução OUT (n), A) */
  write(port, value) {
    port  &= 0xFF;
    value &= 0xFF;

    if (typeof DBG !== 'undefined') {
      const _names = {0x98:'VDP-data',0x99:'VDP-ctrl',0xA0:'PSG-sel',0xA1:'PSG-wr',
                      0xA8:'SLOT-sel',0xAA:'KBD-row',0x7C:'VDP-pal'};
      DBG.onIO('OUT', port, value, _names[port] || '');
    }
    if (port === 0x98) { this.vdp.writeData(value);    return; } // VDP: dados
    if (port === 0x99) { this.vdp.writeControl(value); return; } // VDP: controle

    if (port === 0xA0) { this.psg.selectRegister(value); return; } // PSG: seleciona reg
    if (port === 0xA1) { this.psg.writeRegister(value);  return; } // PSG: escreve reg
    if (port === 0xA8) {
        // PPI porta A — Primary Slot Register
        // O cartucho pode escrever aqui para reconfigurar o mapeamento de slots.
        // Aplicamos com proteções inteligentes:
        this.primarySlotReg = value;
        this.memory.primarySlot[0] = (value >> 0) & 3;
        this.memory.primarySlot[1] = (value >> 2) & 3;
        this.memory.primarySlot[2] = (value >> 4) & 3;
        this.memory.primarySlot[3] = (value >> 6) & 3;

        // PROTEÇÃO 1: page3 sempre aponta para RAM
        if (this.memory.primarySlot[3] !== 3 && this.memory.ramPageMask[3]) {
          this.memory.primarySlot[3] = 3;
        }
        // PROTEÇÃO 2: se page2 seria mapeada para slot0 (BIOS) mas
        // o cartucho em slot1 tem dados em 0x8000-0xBFFF, manter page2=slot1.
        // Isso garante que cartuchos de 32KB (como o Goonies) acessem
        // a segunda metade do ROM mesmo quando page2 teria ido para BIOS.
        if (this.memory.primarySlot[2] === 0) {
          const cartHas8000 = this.memory.slots[1].slice(0x8000, 0x8010).some(b => b !== 0);
          if (cartHas8000) {
            this.memory.primarySlot[2] = 1;  // mantém cartucho em page2
          }
        }
        // Log detalhado do scan de slots (ajuda debug do boot)
        if (typeof DBG !== 'undefined' && DBG.on && typeof document !== 'undefined') {
          const el = document.getElementById('dbg-chk-io');
          if (el && el.checked) {
            const ps = this.memory.primarySlot;
            DBG.add('io', `0xA8←${hex8(value)} slots:[${ps[0]},${ps[1]},${ps[2]},${ps[3]}]`);
          }
        }
        return;
    }


   

    if (port === 0xAA) { this.keyboard.selectRow(value); return; } // Seleção de linha
    // Outras portas: ignoradas silenciosamente
  }
}

class MSXKeyboard {
  constructor() {
    // Matriz do teclado: 11 linhas, 8 bits por linha
    // 0 = tecla pressionada, 1 = tecla solta (lógica invertida!)
    this.matrix = new Uint8Array(11).fill(0xFF);

    // Linha selecionada pelo PPI (porta 0xAA)
    this.selectedRow = 0;

    // Mapeamento: código de tecla JS → [linha, coluna] na matriz MSX
    //
    // Matriz MSX1 Internacional CORRETA (MSX Technical Handbook):
    //
    // Linha | bit7  bit6  bit5  bit4  bit3  bit2  bit1  bit0
    // ------+------------------------------------------------
    //   0   |  7     6     5     4     3     2     1     0
    //   1   |  ;     ]     [     \     =     -     9     8
    //   2   |  B     A     `     /     .     ,     '    ---
    //   3   |  J     I     H     G     F     E     D     C
    //   4   |  R     Q     P     O     N     M     L     K
    //   5   |  Z     Y     X     W     V     U     T     S
    //   6   | F5    F4    F3    F2    F1   ESC  (SEL)(STOP)
    //   7   | RET   BS   TAB  CAPS  GRPH  CTRL  SHFT  SPC
    //   8   | →     ↓     ↑     ←    DEL   INS  HOME  ---
    //
    // bit0 = coluna mais à direita (menos significativo)
    // Tecla pressionada → bit = 0 (lógica negativa)
    this.keyMap = {
      // ── Linha 0: dígitos 0–7 ─────────────────────────────────────
      'Digit0': [0,0],  'Digit1': [0,1],  'Digit2': [0,2],  'Digit3': [0,3],
      'Digit4': [0,4],  'Digit5': [0,5],  'Digit6': [0,6],  'Digit7': [0,7],

      // ── Linha 1: dígitos 8–9 e sinais ────────────────────────────
      'Digit8':       [1,0],  'Digit9':       [1,1],
      'Minus':        [1,2],  'Equal':        [1,3],
      'Backslash':    [1,4],
      'BracketLeft':  [1,5],  'BracketRight': [1,6],
      'Semicolon':    [1,7],

      // ── Linha 2: sinais restantes + A, B ─────────────────────────
      'Quote':     [2,1],  'Comma':  [2,2],
      'Period':    [2,3],  'Slash':  [2,4],
      'Backquote': [2,5],
      'KeyA':      [2,6],  'KeyB':   [2,7],

      // ── Linha 3: C–J ─────────────────────────────────────────────
      'KeyC': [3,0],  'KeyD': [3,1],  'KeyE': [3,2],  'KeyF': [3,3],
      'KeyG': [3,4],  'KeyH': [3,5],  'KeyI': [3,6],  'KeyJ': [3,7],

      // ── Linha 4: K–R ─────────────────────────────────────────────
      'KeyK': [4,0],  'KeyL': [4,1],  'KeyM': [4,2],  'KeyN': [4,3],
      'KeyO': [4,4],  'KeyP': [4,5],  'KeyQ': [4,6],  'KeyR': [4,7],

      // ── Linha 5: S–Z ─────────────────────────────────────────────
      'KeyS': [5,0],  'KeyT': [5,1],  'KeyU': [5,2],  'KeyV': [5,3],
      'KeyW': [5,4],  'KeyX': [5,5],  'KeyY': [5,6],  'KeyZ': [5,7],

      // ── Linha 6: teclas de função e Escape ───────────────────────
      'Escape': [6,2],
      'F1':     [6,3],  'F2': [6,4],  'F3': [6,5],
      'F4':     [6,6],  'F5': [6,7],

      // ── Linha 7: teclas de controle ───────────────────────────────
      'Space':        [7,0],
      'ShiftLeft':    [7,1],  'ShiftRight':   [7,1],
      'ControlLeft':  [7,2],  'ControlRight': [7,2],
      'AltLeft':      [7,3],  'AltRight':     [7,3],  // GRAPH
      'CapsLock':     [7,4],
      'Tab':          [7,5],
      'Backspace':    [7,6],
      'Enter':        [7,7],

      // ── Linha 8: navegação e setas ────────────────────────────────
      'Home':       [8,1],  'Insert':     [8,2],
      'Delete':     [8,3],
      'ArrowLeft':  [8,4],  'ArrowUp':    [8,5],
      'ArrowDown':  [8,6],  'ArrowRight': [8,7],
    };

    // Registra eventos de teclado no documento
    document.addEventListener('keydown', e => this.onKey(e.code, true));
    document.addEventListener('keyup',   e => this.onKey(e.code, false));
  }

  onKey(code, pressed) {
    let pos = this.keyMap[code];
    if (!pos) return;
    let [row, col] = pos;
    if (pressed) {
      this.matrix[row] &= ~(1 << col);  // limpa bit → tecla pressionada
    } else {
      this.matrix[row] |= (1 << col);   // seta bit → tecla solta
    }
    // Atualiza visual das teclas
    updateKeyVisual(code, pressed);
  }

  /* Seleciona a linha a ser lida (porta 0xAA, bits 3-0) */
  selectRow(row) { this.selectedRow = row & 0x0F; }

  /* Lê os 8 bits da linha selecionada (porta 0xA9) */
  readRow() { return this.matrix[this.selectedRow] ?? 0xFF; }
}