/* =========================================================
   MSX Emulator Educacional v8
   Desenvolvido para fins didáticos — Z80 + TMS9918 + AY-3-8910
   ========================================================= */

// TMS9918 VDP — Video Display Processor
// Modos: Graphics1, Graphics2, Text, Multicolor
// Renderização via Canvas 2D

class VDP {
  constructor(canvas) {
    this.lastMode = 'write'; // padrão

    this.canvas = canvas;
    this.ctx    = canvas.getContext('2d');

    // VRAM: 16KB de memória dedicada ao vídeo
    this.vram = new Uint8Array(0x4000);

    // 8 registradores do VDP (R0 a R7)
    this.regs = new Uint8Array(8);

    // Estado da comunicação com a CPU
    this.addrLatch  = false; // flag: esperando 2º byte do endereço?
    this.addrBuffer = 0;     // 1º byte do endereço (guardado)
    this.vramAddr   = 0;     // endereço atual na VRAM
    this.readBuffer = 0;     // buffer de leitura (VDP tem 1 ciclo de delay)
   // this.writeStartAddr = null;
   // this.bytesWrittenInBlock = 0;

    // Status: bit 7 = VBLANK, bit 6 = Sprite overflow, bit 5 = Sprite collision
    this.status = 0;

    // Sinaliza ao Z80 que houve VBLANK (interrupção)
    this.interruptPending = false;

    // ImageData para desenho eficiente no Canvas
    this.imageData = this.ctx.createImageData(256, 192);
    this.pixels    = this.imageData.data; // array RGBA (4 bytes por pixel)

    // Inicializa tela com cor de fundo
    this.clearScreen();

    sysLog('VDP TMS9918 inicializado (VRAM 16KB)', 'ok');
  }
/* Log detalhado do estado do VDP */
logVDPState() {
    if (typeof DBG === 'undefined' || !DBG.on) return;
    
    DBG.add('vdp', `=== VDP STATE DUMP ===`);
    DBG.add('vdp', `R0=0x${hex8(this.regs[0])} R1=0x${hex8(this.regs[1])} R2=0x${hex8(this.regs[2])}`);
    DBG.add('vdp', `R3=0x${hex8(this.regs[3])} R4=0x${hex8(this.regs[4])} R5=0x${hex8(this.regs[5])}`);
    DBG.add('vdp', `R6=0x${hex8(this.regs[6])} R7=0x${hex8(this.regs[7])}`);
    DBG.add('vdp', `NameTable=0x${hex16(this.getNameTableAddr())}`);
    // Mostrar endereços conforme o modo de vídeo atual
    const _mode = this.getVideoMode();
    const _pb = _mode === 2 ? (this.regs[4] & 0x04) << 11 : (this.regs[4] & 0x07) << 11;
    const _cb = _mode === 2 ? (this.regs[3] << 6) & 0x2000 : (this.regs[3]) << 6;
    DBG.add('vdp', `PatternTable=0x${hex16(_pb)} (R4=0x${hex8(this.regs[4])})`);
    DBG.add('vdp', `ColorTable=0x${hex16(_cb)} (R3=0x${hex8(this.regs[3])})`);
    DBG.add('vdp', `VRAMaddr=0x${hex16(this.vramAddr)}`);
    DBG.add('vdp', `Status=0x${hex8(this.status)}`);
    DBG.add('vdp', `====================`);
}
/* ── Escrita de dado na VRAM (via porta 0x98) ─────────────── */
/* ── Escrita de dado na VRAM (via porta 0x98) ─────────────── */
/* ── Escrita de dado na VRAM (via porta 0x98) ─────────────── */
/* ── Escrita de dado na VRAM (via porta 0x98) ─────────────── */
writeData(value) {
    let addr = this.vramAddr & 0x3FFF;
    this.vram[addr] = value;
    this.vramAddr = (this.vramAddr + 1) & 0x3FFF;
    this.addrLatch = false;
}
readData() {
    // No modo leitura, o VDP retorna o valor no readBuffer
    // e então incrementa o endereço e pré-carrega o próximo
    let result = this.readBuffer;
    
    // Atualiza o buffer com o próximo valor
    this.vramAddr = (this.vramAddr + 1) & 0x3FFF;
    this.readBuffer = this.vram[this.vramAddr & 0x3FFF];
    
    this.addrLatch = false;
    
    if (typeof DBG !== 'undefined') {
        DBG.add('vdp', `VRAM read 0x${hex8(result)} de 0x${hex16((this.vramAddr-1) & 0x3FFF)}`);
    }
    
    return result;
}

   /* ── Escrita de controle (porta 0x99) ─────────────────────── */
/* ── Escrita de controle (porta 0x99) ─────────────────────── */
writeControl(value) {
    if (!this.addrLatch) {
        this.addrBuffer = value;
        this.addrLatch = true;
    } else {
        this.addrLatch = false;
        if (value & 0x80) {
            let regNum = value & 0x07;
            this.regs[regNum] = this.addrBuffer;
            if (typeof DBG !== 'undefined') DBG.onVDPReg(regNum, this.addrBuffer);
            this.onRegisterWrite(regNum, this.addrBuffer);
        } else {
            this.vramAddr = ((value & 0x3F) << 8) | this.addrBuffer;
            if (!(value & 0x40)) {
                this.readBuffer = this.vram[this.vramAddr & 0x3FFF];
                this.vramAddr = (this.vramAddr + 1) & 0x3FFF;
            }
        }
    }
}

  /* ── Leitura de status (porta 0x99) ──────────────────────── */
  readStatus() {
    let s = this.status;
    this.status &= 0x1F;         // limpa bits de VBLANK e overflow
    this.interruptPending = false;
    this.addrLatch = false;
    return s;
  }

  /* Chamado quando um registrador é escrito */
 /*onRegisterWrite(reg, val) {
    if (reg === 4) {
        // Garantir que Pattern Table não conflite com Name Table
        let patternAddr = (val & 0x07) * 0x800;
        let nameAddr = (this.regs[2] & 0x0F) * 0x400;
        
        if (patternAddr === nameAddr) {
            // Conflito detectado - ajustar ou logar
            if (typeof DBG !== 'undefined') {
                DBG.add('vdp', `CONFLITO: Pattern Table (0x${patternAddr.toString(16)}) = Name Table (0x${nameAddr.toString(16)})`);
            }
        }
    }
}*/
onRegisterWrite(reg, val) {
    if (typeof DBG !== 'undefined') DBG.add('vdp', `R${reg}=0x${hex8(val)}`);
    
    // Verifica conflito entre Name Table e Pattern Table
    if (reg === 2 || reg === 4) {
        let nameAddr = this.getNameTableAddr();
        let patAddr = this.getPatternTableAddr();
        
        // Se houver conflito e estivermos no modo Graphics II
        if (nameAddr === patAddr && this.getVideoMode() === 2) {
            // No modo Graphics II, o Pattern Table precisa de 3× o espaço
            // Vamos ajustar o Pattern Table para evitar conflito
            if (typeof DBG !== 'undefined') {
                DBG.add('vdp', `⚠ CONFLITO DETECTADO: NameTable=${hex16(nameAddr)} PatternTable=${hex16(patAddr)}`);
            }
            
            // O jogo provavelmente espera que o Pattern Table esteja em outro lugar
            // Vamos tentar mover o Pattern Table para 0x2000
            if (patAddr === 0x3800 && nameAddr === 0x3800) {
                // Salva o valor original de R4
                let originalR4 = this.regs[4];
                
                // Ajusta R4 para 0x04 (0x04 * 0x800 = 0x2000)
                this.regs[4] = 0x04;
                
                if (typeof DBG !== 'undefined') {
                    DBG.add('vdp', `⚠ AJUSTANDO R4 de 0x${hex8(originalR4)} para 0x04 (0x2000)`);
                }
            }
        }
    }
}
  /* ── Sinaliza fim de frame (VBLANK) ───────────────────────── */
  vblank() {
    this.status |= 0x80;  // seta bit 7 (VBLANK)
    if (this.regs[1] & 0x20) {
      this.interruptPending = true;  // gera interrupção se habilitada
    }
    this.render();  // renderiza o frame
  }

  /* ── Renderiza o frame completo no Canvas ─────────────────── */
  render() {
    this.logVDPState();  // <--- ADICIONE AQUI
    let mode = this.getVideoMode();

    if (mode === 0) this.renderText();
    else if (mode === 1) this.renderGraphics1();
    else if (mode === 2) this.renderGraphics2();
    else if (mode === 3) this.renderMulticolor();

    // Desenha sprites por cima
    this.renderSprites();

    // Envia pixels para o Canvas
    this.ctx.putImageData(this.imageData, 0, 0);
  }

  /* Determina o modo de vídeo pelos registradores */
  getVideoMode() {
    let m1 = (this.regs[1] >> 4) & 1;  // R1 bit 4
    let m2 = (this.regs[0] >> 1) & 1;  // R0 bit 1
    let m3 = (this.regs[1] >> 3) & 1;  // R1 bit 3
    if (m1 && !m2 && !m3) return 0;    // Texto
    if (!m1 && !m2 && !m3) return 1;   // Gráfico I
    if (!m1 && m2 && !m3) return 2;    // Gráfico II
    if (!m1 && !m2 && m3) return 3;    // Multicolor
    return 1;  // padrão
  }

 
/* Obtém endereço de uma tabela na VRAM - VERSÃO CORRIGIDA DEFINITIVA */
getNameTableAddr() { 
    // R2 (bits 0-3) * 0x400 (1024)
    // Name Table sempre começa em um múltiplo de 0x400
    return (this.regs[2] & 0x0F) * 0x400;
}

getColorTableAddr() { 
    // R3 (bits 0-7) * 0x40 (64)
    // Color Table sempre começa em um múltiplo de 0x40
    return (this.regs[3] & 0xFF) * 0x40;
}

getPatternTableAddr() { 
    // R4 (bits 0-2) * 0x800 (2048)
    // Pattern Table sempre começa em um múltiplo de 0x800
    // MAS: no modo Graphics II, o Pattern Table pode ser maior!
    return (this.regs[4] & 0x07) * 0x800;
}

getSpriteAttrTableAddr() { 
    // R5 (bits 0-6) * 0x80 (128)
    return (this.regs[5] & 0x7F) * 0x80;
}

getSpritePatTableAddr() { 
    // R6 (bits 0-2) * 0x800 (2048)
    return (this.regs[6] & 0x07) * 0x800;
}
 // getNameTableAddr()       { return (this.regs[2] & 0x0F) << 10; }     // R2 × 1024
 // getColorTableAddr()      { return (this.regs[3]) << 6; }              // R3 × 64
 // getPatternTableAddr()    { return (this.regs[4] & 0x07) << 11; }      // R4 × 2048
 // getSpriteAttrTableAddr() { return (this.regs[5] & 0x7F) << 7; }       // R5 × 128
 // getSpritePatTableAddr()  { return (this.regs[6] & 0x07) << 11; }      // R6 × 2048

  /* Cor de fundo (R7 nibble baixo) */
  getBgColor() { return this.regs[7] & 0x0F; }

  /* ── Modo Gráfico I (mais comum nos jogos MSX) ────────────── */
  renderGraphics1() {
    let nameTable    = this.getNameTableAddr();
    let patternTable = this.getPatternTableAddr();
    let colorTable   = this.getColorTableAddr();
    let bgColor      = this.getBgColor();

    // Limpa com cor de fundo
    this.clearScreen(bgColor);

    // 32 colunas × 24 linhas = 768 células de caracteres
    for (let row = 0; row < 24; row++) {
      for (let col = 0; col < 32; col++) {
        // Pega o número do caractere da Name Table
        let charNum  = this.vram[nameTable + row * 32 + col];

        // Cor do caractere: Color Table é indexada por charNum ÷ 8
        let colorByte = this.vram[colorTable + (charNum >> 3)];
        let fgColor   = (colorByte >> 4) & 0x0F;  // nibble alto = foreground
        let bgClr     = colorByte & 0x0F;          // nibble baixo = background

        // Padrão do caractere (8 bytes = 8 linhas de 8 pixels)
        let patAddr = patternTable + charNum * 8;

        for (let line = 0; line < 8; line++) {
          let patByte = this.vram[patAddr + line];
          let py = row * 8 + line;

          for (let bit = 7; bit >= 0; bit--) {
            let px    = col * 8 + (7 - bit);
            let isSet = (patByte >> bit) & 1;
            this.setPixel(px, py, isSet ? fgColor : bgClr);
          }
        }
      }
    }
  }

  /* ── Modo Gráfico II (TMS9918 — cor por linha de pixel) ──────
   *
   * O Modo 2 divide a VRAM em 3 bancos de 256 tiles (terços verticais).
   * O endereço de Pattern e Color NÃO é simplesmente R4*2048 ou R3*64.
   * O TMS9918 usa um sistema de MÁSCARA com R3 e R4 juntos:
   *
   *   patBase  = (R4 & 0x04) << 11          ← bit 13 do endereço
   *   mask     = (R3 << 6) & 0x3FFF         ← máscara de 14 bits
   *   offset   = bank * 0x800 + charNum * 8 ← índice dentro do banco
   *
   *   patAddr  = (patBase & mask) | (offset & ~mask & 0x3FFF)
   *   colorAddr = mesma fórmula (Color Table compartilha o bit 13 via R4)
   *
   * Exemplo Goonies: R3=0x7F, R4=0x04
   *   patBase=0x2000, mask=0x1FC0
   *   tile 0 bank 0: (0x2000 & 0x1FC0) | (0 & ~0x1FC0) = 0x0000 ✓
   *   (Pattern Table real começa em 0x0000, confirmado pelo VRAM dump)
   */
  renderGraphics2() {
    // ── TMS9918 Graphics Mode II — fórmulas DEFINITIVAS ───────────────
    //
    // PATTERN TABLE:
    //   base     = (R4 & 0x04) << 11         → bit 13 do endereço
    //   endereço = patBase | (offset & 0x1FFF) → 13 bits completos de offset
    //
    // COLOR TABLE (SEPARADA do pattern!):
    //   base     = (R3 << 6) & 0x2000        → bit 13 só do bit 7 de R3
    //   máscara  = ((R3 & 0x7F) << 6) | 0x3F → R3 define quais bits variam
    //   endereço = colorBase | (offset & colorMask)
    //
    // Para Goonies R3=0x7F, R4=0x04:
    //   patBase   = 0x2000  → padrões em VRAM[0x2000..]
    //   colorBase = 0x0000  → cores em VRAM[0x0000..]
    //   (confirmado pelo VRAM dump: 0x0000 tem tabela de cores, não padrões!)
    //
    // Erro anterior: assumia colorBase = patBase (endereço idêntico).
    // Isso causava leitura da Color Table como padrão de pixel.
    const nameTable  = this.getNameTableAddr();
    const patBase    = (this.regs[4] & 0x04) << 11;
    const colorBase  = (this.regs[3] << 6) & 0x2000;
    const colorMask  = ((this.regs[3] & 0x7F) << 6) | 0x3F;
    const bgColor    = this.getBgColor();

    this.clearScreen(bgColor);

    for (let row = 0; row < 24; row++) {
      const bank = row >> 3;

      for (let col = 0; col < 32; col++) {
        const charNum = this.vram[(nameTable + row * 32 + col) & 0x3FFF];
        const offset  = bank * 0x800 + charNum * 8;

        const patAddrBase   = (patBase   | (offset & 0x1FFF)) & 0x3FFF;
        const colorAddrBase = (colorBase | (offset & colorMask)) & 0x3FFF;

        for (let line = 0; line < 8; line++) {
          const patByte   = this.vram[(patAddrBase   + line) & 0x3FFF];
          const colorByte = this.vram[(colorAddrBase + line) & 0x3FFF];

          const fgColor = (colorByte >> 4) & 0x0F;
          const bgClr   = colorByte & 0x0F;
          const py      = row * 8 + line;

          for (let bit = 7; bit >= 0; bit--) {
            const px    = col * 8 + (7 - bit);
            const isSet = (patByte >> bit) & 1;
            this.setPixel(px, py, isSet ? fgColor : bgClr);
          }
        }
      }
    }
  }

  /* ── Modo Texto (40×24, 2 cores) ──────────────────────────── */
  renderText() {
    let nameTable    = this.getNameTableAddr();
    let patternTable = this.getPatternTableAddr();
    let fgColor      = (this.regs[7] >> 4) & 0x0F;
    let bgColor      = this.regs[7] & 0x0F;

    this.clearScreen(bgColor);

    // Modo texto: 40 colunas, cada char tem 6 pixels de largura
    for (let row = 0; row < 24; row++) {
      for (let col = 0; col < 40; col++) {
        let charNum = this.vram[nameTable + row * 40 + col];
        let patAddr = patternTable + charNum * 8;

        for (let line = 0; line < 8; line++) {
          let patByte = this.vram[patAddr + line];
          let py = row * 8 + line;

          for (let bit = 7; bit >= 2; bit--) {
            let px    = col * 6 + (7 - bit);
            let isSet = (patByte >> bit) & 1;
            if (px < 240) this.setPixel(px + 8, py, isSet ? fgColor : bgColor);
          }
        }
      }
    }
  }

  /* ── Modo Multicolor (blocos 4×4 de cor) ──────────────────── */
  renderMulticolor() {
    let nameTable    = this.getNameTableAddr();
    let patternTable = this.getPatternTableAddr();
    this.clearScreen(this.getBgColor());

    for (let row = 0; row < 24; row++) {
      for (let col = 0; col < 32; col++) {
        let charNum = this.vram[nameTable + row * 32 + col];
        let patAddr = patternTable + charNum * 8 + ((row & 3) << 1);

        for (let half = 0; half < 2; half++) {
          let colorByte = this.vram[(patAddr + half) & 0x3FFF];
          let c1 = (colorByte >> 4) & 0x0F;
          let c2 = colorByte & 0x0F;
          let px = col * 8;
          let py = row * 8 + half * 4;

          for (let y2 = 0; y2 < 4; y2++) {
            for (let x2 = 0; x2 < 4; x2++) this.setPixel(px + x2,     py + y2, c1);
            for (let x2 = 0; x2 < 4; x2++) this.setPixel(px + x2 + 4, py + y2, c2);
          }
        }
      }
    }
  }

  /* ── Renderiza sprites ─────────────────────────────────────── */
  renderSprites() {
    if (!(this.regs[1] & 0x40)) return;  // R1 bit 6: sprites habilitados?

    let attrTable = this.getSpriteAttrTableAddr();
    let patTable  = this.getSpritePatTableAddr();
    let size16    = (this.regs[1] & 0x02) ? 1 : 0;  // 16×16 ou 8×8?
    let magnify   = (this.regs[1] & 0x01) ? 2 : 1;  // ampliado (×2)?
    let spSize    = size16 ? 16 : 8;

    for (let sp = 0; sp < 32; sp++) {
      let base = attrTable + sp * 4;
      let y        = this.vram[base];
      let x        = this.vram[base + 1];
      let pat      = this.vram[base + 2];
      let colorRaw = this.vram[base + 3];
      let clr      = colorRaw & 0x0F;
      let ecm      = (colorRaw & 0x80) ? 1 : 0;  // ECM: Early Clock Mask (desloca X -32)

      if (y === 0xD0) break;  // marcador de fim de sprites (TMS9918 spec)
      if (y > 208) continue;  // sprite fora da tela vertical

      if (ecm) x = (x - 32) & 0xFF;  // ECM ativo: sprite começa 32px à esquerda

      y = (y + 1) & 0xFF;  // Y é deslocado por 1

      // Endereço do padrão — sprites 16x16 usam pat & 0xFC, grupos de 32 bytes
      let patAddr = patTable + (size16 ? (pat & 0xFC) : pat) * 8;

      for (let row = 0; row < spSize; row++) {
        // TMS9918 sprite 16x16: 4 planos de 8 bytes cada
        // plano 0: linhas 0-7  lado esquerdo  (patAddr + 0..7)
        // plano 1: linhas 0-7  lado direito   (patAddr + 16..23)
        // plano 2: linhas 8-15 lado esquerdo  (patAddr + 8..15)  — NÃO EXISTE no TMS9918
        // Na verdade: plano superior = patAddr[0..7], plano inferior = patAddr[8..15]
        // Lado direito: patAddr[16..23] e patAddr[24..31]
        let lineIdx = row & 7;
        let isBottom = row >= 8 ? 1 : 0;
        let patByte = this.vram[(patAddr + lineIdx + isBottom * 8) & 0x3FFF];
        let patByteR = size16 ? this.vram[(patAddr + lineIdx + isBottom * 8 + 16) & 0x3FFF] : 0;

        let py = y + row * magnify;
        if (py >= 192) continue;

        // Lado esquerdo (8 pixels)
        for (let col = 0; col < 8; col++) {
          if ((patByte >> (7 - col)) & 1) {
            let px = x + col * magnify;
            if (px < 256 && clr !== 0)
              for (let my = 0; my < magnify; my++)
                for (let mx = 0; mx < magnify; mx++)
                  this.setPixel(px + mx, py + my, clr);
          }
        }
        // Lado direito (apenas 16x16)
        if (size16) {
          for (let col = 0; col < 8; col++) {
            if ((patByteR >> (7 - col)) & 1) {
              let px = x + (8 + col) * magnify;
              if (px < 256 && clr !== 0)
                for (let my = 0; my < magnify; my++)
                  for (let mx = 0; mx < magnify; mx++)
                    this.setPixel(px + mx, py + my, clr);
            }
          }
        }
      }
    }
  }

  /* ── Helpers de pixels ─────────────────────────────────────── */
  setPixel(x, y, colorIdx) {
    if (x < 0 || x >= 256 || y < 0 || y >= 192) return;
    let rgb = TMS9918_PALETTE[colorIdx & 0x0F];
    let off = (y * 256 + x) * 4;
    this.pixels[off]     = rgb[0];  // R
    this.pixels[off + 1] = rgb[1];  // G
    this.pixels[off + 2] = rgb[2];  // B
    this.pixels[off + 3] = 255;     // A (opaco)
  }

  clearScreen(colorIdx = 0) {
    let rgb = TMS9918_PALETTE[colorIdx & 0x0F];
    for (let i = 0; i < 256 * 192; i++) {
      this.pixels[i * 4]     = rgb[0];
      this.pixels[i * 4 + 1] = rgb[1];
      this.pixels[i * 4 + 2] = rgb[2];
      this.pixels[i * 4 + 3] = 255;
    }
  }
}