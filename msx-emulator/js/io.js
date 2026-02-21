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
    this.keyMap = {
      'Digit7': [0,0],   'Digit6': [0,1],    'Digit5': [0,2],    'Digit4': [0,3],
      'Digit3': [0,4],   'Digit2': [0,5],     'Digit1': [0,6],    'Digit0': [0,7],
      'Slash' : [1,0],   'Period': [1,1],    'Comma': [1,2],      'KeyM': [1,3],
      'KeyN'  : [1,4],   'KeyB':  [1,5],     'KeyV': [1,6],       'KeyC': [1,7],
      'Semicolon':[2,0], 'KeyL': [2,1],       'KeyK': [2,2],       'KeyJ': [2,3],
      'KeyH'  : [2,4],   'KeyG':  [2,5],     'KeyF': [2,6],       'KeyD': [2,7],
      'KeyP'  : [3,0],   'KeyO':  [3,1],     'KeyI': [3,2],       'KeyU': [3,3],
      'KeyY'  : [3,4],   'KeyT':  [3,5],     'KeyR': [3,6],       'KeyE': [3,7],
      'Quote' : [4,0],   'BracketRight':[4,1],'BracketLeft':[4,2],'KeyA': [4,6],
      'Minus' : [5,0],   'Digit9':[5,1],     'Digit8':[5,2],      'Equal':[5,3],
      'Backquote':[5,4], 'KeyQ':  [5,5],     'Tab':  [5,6],       'KeyZ': [5,7],
      'KeyS'  : [6,0],   'KeyX':  [6,1],     'KeyW': [6,2],
      'F5'    : [6,4],   'F4':    [6,5],     'F3':   [6,6],       'F2':   [6,7],
      'F1'    : [7,0],   'Escape':[7,4],     'Backspace':[7,5],   'Enter':[7,7],
      'ShiftLeft' :[8,1],'ShiftRight':[8,1], 'ControlLeft':[8,2],'ControlRight':[8,2],
      'CapsLock'  :[8,3],'AltLeft':[8,5],    'AltRight':[8,5],    'Space':[8,0],
      'ArrowDown' :[9,4],'ArrowUp':[9,5],    'ArrowRight':[9,6],  'ArrowLeft':[9,7],
      'Delete'    :[9,3],'Home':   [9,2],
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
