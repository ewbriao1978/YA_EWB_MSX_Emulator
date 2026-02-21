/* =========================================================
   MSX Emulator Educacional v8
   Desenvolvido para fins didáticos — Z80 + TMS9918 + AY-3-8910
   ========================================================= */

// Gerencia os 4 slots de 64KB (BIOS/ROM/Expansão/RAM)
// e o mapeamento de páginas via porta 0xA8

class Memory {
  constructor() {
    // 4 slots de 64KB cada (0=BIOS, 1=Cartucho, 2=Expansão, 3=RAM)
    // Uint8Array é mais eficiente que arrays normais para emulação
    this.slots = Array.from({length: 4}, () => new Uint8Array(0x10000));

    // Qual slot está mapeado em cada página (4 páginas de 16KB)
    // Padrão MSX: BIOS no slot 0 (páginas 0-2), RAM no slot 3 (página 3)
    this.primarySlot = [0, 0, 0, 3];

    // Máscara que indica quais páginas são RAM (escrita permitida)
    this.ramPageMask = [false, false, false, true];
  }

  /* Lê 1 byte do endereço especificado */
  read(addr) {
    addr &= 0xFFFF;
    let page = addr >> 14;
    let slot = this.primarySlot[page];
    let val  = this.slots[slot][addr];
    // Boot-trace: loga leituras de header de cartucho (0x4000/0x4001) durante debug
    if (typeof DBG !== 'undefined' && DBG.on && (addr === 0x4000 || addr === 0x4001)) {
      DBG.add('io', `MEM READ 0x${addr.toString(16).toUpperCase()} = 0x${val.toString(16).padStart(2,'0').toUpperCase()} (slot${slot}) | slots=[${this.primarySlot}]`);
    }
    return val;
  }

  /* Escreve 1 byte (somente em páginas de RAM) */
  write(addr, value) {
    addr &= 0xFFFF;
    value &= 0xFF;                      // garante 8 bits
    let page = addr >> 14;
    // Se a página for ROM (não-RAM), ignora a escrita
    if (!this.ramPageMask[page]) return;
    let slot = this.primarySlot[page];
    this.slots[slot][addr] = value;
  }

  /* Carrega dados em um slot específico (usado para BIOS e ROM) */
  load(slotNum, startAddr, data) {
    for (let i = 0; i < data.length; i++) {
      this.slots[slotNum][(startAddr + i) & 0xFFFF] = data[i];
    }
  }

  /* Carrega uma ROM de cartucho no slot 1
     Suporta ROMs de 8KB até 48KB (cobre Goonies 32KB, Metal Gear 32KB etc.)
     
     Layout padrão de cartucho MSX:
       8KB : carregado em 0x4000-0x5FFF (espelhado)
      16KB : carregado em 0x4000-0x7FFF
      32KB : carregado em 0x4000-0xBFFF (cobre páginas 1 e 2)
      48KB : carregado em 0x4000-0xFFFF (ocupa também página 3 — raro)
  */
  loadCartridge(romData) {
    const size = romData.length;
    sysLog(`ROM: ${size} bytes (${size/1024}KB)`, 'info');

    if (size <= 0x2000) {
      // 8KB: espelha em 0x4000 e 0x6000
      for (let i = 0; i < size; i++) {
        this.slots[1][0x4000 + i] = romData[i];
        this.slots[1][0x6000 + i] = romData[i]; // espelho
      }
    } else if (size <= 0x4000) {
      // 16KB: 0x4000-0x7FFF
      for (let i = 0; i < size; i++) this.slots[1][0x4000 + i] = romData[i];
    } else if (size <= 0x8000) {
      // 32KB: 0x4000-0xBFFF (páginas 1 e 2)
      for (let i = 0; i < size; i++) this.slots[1][0x4000 + i] = romData[i];
    } else if (size <= 0xC000) {
      // 48KB: 0x4000-0xFFFF
      for (let i = 0; i < size && (0x4000+i) < 0x10000; i++)
        this.slots[1][0x4000 + i] = romData[i];
    } else {
      // ROMs maiores: apenas os primeiros 48KB
      sysLog('ROM > 48KB: apenas 48KB carregados (mapper necessário)', 'warn');
      for (let i = 0; i < 0xC000; i++) this.slots[1][0x4000 + i] = romData[i];
    }

    // Mapeia slot 1 nas páginas 1 e 2 (0x4000-0xBFFF)
    // ROM = somente leitura
    // Página 3 (0xC000-0xFFFF) mantém RAM no slot 3
    sysLog(`Cartucho carregado em slot 1 @ 0x4000 (${size/1024}KB)`, 'ok');
  }
}