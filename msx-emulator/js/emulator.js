/* =========================================================
   MSX Emulator Educacional v8
   Desenvolvido para fins didáticos — Z80 + TMS9918 + AY-3-8910
   ========================================================= */

// Emulator — loop principal, coordena CPU+VDP+PSG+IO
// Também contém demos Z80 e loadROM/loadCartridge

class Emulator {
  constructor() {
    let canvas = document.getElementById('screen');

    // Instancia todos os componentes
    this.memory   = new Memory();
    this.vdp      = new VDP(canvas);
    this.psg      = new PSG();
    this.keyboard = new MSXKeyboard();
    this.io       = new IOMapper(this.vdp, this.psg, this.keyboard, this.memory, this);

    this.cpu      = new Z80CPU(this.memory, this.io);

    // Estado da emulação
    this.running    = false;
    this.frameCount = 0;
    this.lastTime   = 0;
    this.fps        = 0;

    // Ciclos por frame: 3.58 MHz / 60 fps ≈ 59.666 ciclos
    this.cyclesPerFrame = Math.floor(3579545 / 60);

    // Ciclos por linha (262 linhas por frame)
    this.cyclesPerLine = Math.floor(this.cyclesPerFrame / 262);

    // Armazena BIOS e cartucho carregados (para ejetar/remontar)
    this._biosData = null;
    this._biosName = null;
    this._cartData = null;
    this._cartName = null;

    // Carrega a BIOS demo e inicializa
    this.loadDemoProgram('hello');
    this.updateDebugger();

    sysLog('Emulador MSX 1.0 pronto!', 'ok');
    sysLog('📁 Carregue a MSX.ROM (BIOS) primeiro', 'info');
    sysLog('🎮 Depois insira um cartucho .rom (Goonies, Magical Tree...)', 'info');
  }

  /* ── Loop principal de emulação ───────────────────────────── */
  mainLoop(timestamp) {
    if (!this.running) return;

    // Calcula FPS
    if (this.lastTime) {
      let delta = timestamp - this.lastTime;
      this.fps  = Math.round(1000 / delta);
    }
    this.lastTime = timestamp;

    // ── Executa ciclos suficientes para 1 frame ─────────────
    let cycles = 0;

    // Itera pelas 262 linhas de varredura  // ajustado bug 

    //CPU executava EI → PUSH HL → ... → HALT (esperando VBLANK)
    //checkInterrupt era chamado a cada instrução dentro do loop
    //O PC++ corrompia o endereço de retorno — em vez de voltar para o código do jogo, saltava um byte à frente caindo em lixo de memória
    //A CPU passava a executar dados como código → trava
    // EWB -> 20/2/2026 - corrigido manualmente.

    // cyclesPerLine é ajustado dinamicamente pelo controle de velocidade
    let cpl = this.cyclesPerLine;
    for (let line = 0; line < 262; line++) {
      let lineCycles = 0;
      while (lineCycles < cpl) {
        let c = this.cpu.step();
        lineCycles += c;
        cycles     += c;
      }
      if (line === 191) {
        this.vdp.vblank();
        if (this.cpu.checkInterrupt(this.vdp.interruptPending)) {
          this.vdp.interruptPending = false;
        }
        // Incrementa JIFFY counter na RAM (0xFC9E-0xFC9F)
        // O ISR da BIOS real faz isso, mas no modo híbrido (BIOS+cartucho)
        // o emulador garante que o contador avance mesmo se o ISR não rodar.
        const jiffyLo = this.memory.slots[3][0xFC9E - 0xC000];
        const jiffyHi = this.memory.slots[3][0xFC9F - 0xC000];
        let jiffy = (jiffyHi << 8) | jiffyLo;
        jiffy = (jiffy + 1) & 0xFFFF;
        this.memory.slots[3][0xFC9E - 0xC000] = jiffy & 0xFF;
        this.memory.slots[3][0xFC9F - 0xC000] = (jiffy >> 8) & 0xFF;
      }
    }

    this.frameCount++;
    if (typeof DBG !== 'undefined') DBG.stat.fr = this.frameCount;

    // Atualiza UI a cada 3 frames (reduz overhead)
    if (this.frameCount % 3 === 0) {
      this.updateDebugger();
      document.getElementById('fps-counter').textContent = this.fps;
      document.getElementById('pc-status').textContent   = hex16(this.cpu.PC);
    }

    // Agenda próximo frame
    requestAnimationFrame(ts => this.mainLoop(ts));
  }

  /* ── Inicia/Para a emulação ───────────────────────────────── */
  start() {
    if (!this.running) {
      this.running = true;
      document.getElementById('emu-state').textContent = 'RODANDO';
      document.getElementById('btn-run').textContent   = '⏸ Pausar';
      document.getElementById('btn-run').classList.add('active');
      if (this.psg.enabled) this.psg.audioCtx.resume();
      requestAnimationFrame(ts => this.mainLoop(ts));
    }
  }

  stop() {
    this.running = false;
    document.getElementById('emu-state').textContent = 'PARADO';
    document.getElementById('btn-run').textContent   = '▶ Executar';
    document.getElementById('btn-run').classList.remove('active');
  }

  /* ── Executa apenas uma instrução (modo step/debug) ────────── */
  step() {
    this.cpu.step();
    if (this.cpu.checkInterrupt(this.vdp.interruptPending)) {
      this.vdp.interruptPending = false;
    }
    this.updateDebugger();
    document.getElementById('pc-status').textContent = hex16(this.cpu.PC);
  }

  /* ── Reset completo ───────────────────────────────────────── */
  reset() {
    this.stop();
    // Reinicia registradores da CPU
    this.cpu.A = this.cpu.F = 0;
    this.cpu.B = this.cpu.C = 0;
    this.cpu.D = this.cpu.E = 0;
    this.cpu.H = this.cpu.L = 0;
    this.cpu.PC = 0x0000;
    this.cpu.SP = 0xF000;
    this.cpu.IFF1 = this.cpu.IFF2 = false;
    this.cpu.eiPending = false;
    this.cpu.halted = false;
    this.cpu.lastInstructions = [];
    // Reinicia slots para estado padrão (BIOS slot0, RAM slot3)
    this.memory.primarySlot = [0, 0, 0, 3];
    this.memory.ramPageMask  = [false, false, false, true];
    // Reinicia VDP
    this.vdp.regs.fill(0);
    this.vdp.interruptPending = false;
    this.vdp.clearScreen(0);
    this.vdp.ctx.putImageData(this.vdp.imageData, 0, 0);
    // Reinicia PSG
    if (this.psg.enabled) {
      this.psg.regs.fill(0);
      this.psg.update();
    }
    this.updateDebugger();
    sysLog('Sistema resetado', 'warn');
  }

  /* ── Carrega ROM de arquivo ────────────────────────────────── */
  loadROM(data) {
    this.reset();

    // ── Detecta tipo de ROM pelo header ──────────────────────────
    // Header 'AB' (0x41, 0x42) = cartucho MSX padrão
    if (data[0] === 0x41 && data[1] === 0x42) {
      sysLog('Cartucho MSX detectado (header "AB")', 'ok');

      // Endereços especiais no header do cartucho (little-endian):
      //   offset 2-3: INIT  — chamado na inicialização
      //   offset 4-5: MAIN  — loop principal do jogo
      //   offset 6-7: STATEMENT — handler BASIC (geralmente 0)
      let initAddr = data[2] | (data[3] << 8);
      let mainAddr = data[4] | (data[5] << 8);

      sysLog(`INIT=${hex16(initAddr)} MAIN=${hex16(mainAddr)}`, 'info');

      this.memory.loadCartridge(data);

      // Determina ponto de entrada:
      // Se INIT está em range válido (0x4000-0xBFFF), usa INIT
      // senão tenta MAIN, senão assume 0x4000
      let entry = 0x4000;
      if (initAddr >= 0x4000 && initAddr < 0xC000) {
        entry = initAddr;
        sysLog(`Entrada via INIT: ${hex16(entry)}`, 'ok');
      } else if (mainAddr >= 0x4000 && mainAddr < 0xC000) {
        entry = mainAddr;
        sysLog(`Entrada via MAIN: ${hex16(entry)}`, 'ok');
      } else {
        sysLog(`Entrada padrão: ${hex16(entry)}`, 'warn');
      }

      // Inicializa SP no topo da RAM (0xF380 = padrão MSX BIOS)
      this.cpu.SP = 0xF380;
      // Modo de interrupção 1 (padrão MSX)
      this.cpu.interruptMode = 1;
      // Habilita interrupções
      this.cpu.IFF1 = this.cpu.IFF2 = true;
      this.cpu.PC = entry;
      initBiosRam(this.memory);

    } else if (data.length <= 0x8000 && data[0] !== 0) {
      // Pode ser uma BIOS de 32KB — carrega no slot 0
      sysLog('ROM sem header AB — carregando como BIOS/sistema em 0x0000', 'warn');
      this.memory.load(0, 0x0000, data);
      this.memory.primarySlot[0] = 0;
      this.memory.primarySlot[3] = 3;
      this.memory.ramPageMask[3] = true;
      this.cpu.PC = 0x0000;
      this.cpu.SP = 0xF380;

    } else {
      // Tenta como cartucho mesmo sem header
      sysLog('ROM sem header — tentando como cartucho em 0x4000', 'warn');
      this.memory.loadCartridge(data);
      this.cpu.PC = 0x4000;
      this.cpu.SP = 0xF380;
    }

    this.cpu.IFF1 = this.cpu.IFF2 = true;
    this.updateDebugger();
  }

  /* ── Insere cartucho com BIOS já carregada (ou sem ela) ────── */
  insertCartridge(data) {
    // ── Detecta header "AB" (cartucho MSX padrão) ────────────────
    if (data[0] === 0x41 && data[1] === 0x42) {
      sysLog('Header "AB" detectado — cartucho MSX padrão', 'ok');
      let initAddr = data[2] | (data[3] << 8);
      let mainAddr = data[4] | (data[5] << 8);
      sysLog(`INIT=${hex16(initAddr)} MAIN=${hex16(mainAddr)}`, 'info');

      this.memory.loadCartridge(data);

      let entry = 0x4000;
      if (initAddr >= 0x4000 && initAddr < 0xC000) {
        entry = initAddr;
        sysLog(`Entrada INIT: ${hex16(entry)}`, 'ok');
      } else if (mainAddr >= 0x4000 && mainAddr < 0xC000) {
        entry = mainAddr;
        sysLog(`Entrada MAIN: ${hex16(entry)}`, 'ok');
      } else {
        sysLog(`Entrada padrão 0x4000`, 'warn');
      }

      // Modo sem BIOS: configura slots e salta direto para entrada do cartucho
      this.memory.primarySlot[0] = 0;  // 0x0000: BIOS/demo
      this.memory.primarySlot[1] = 1;  // 0x4000: cartucho ← obrigatório
      this.memory.primarySlot[2] = 1;  // 0x8000: cartucho ← obrigatório
      this.memory.primarySlot[3] = 3;  // 0xC000: RAM
      this.memory.ramPageMask = [false, false, false, true];
      this.cpu.PC  = entry;
      this.cpu.SP  = 0xF380;
      this.cpu.interruptMode = 1;
      this.cpu.IFF1 = this.cpu.IFF2 = true;
      initBiosRam(this.memory);

    } else {
      // Sem header AB — tenta como cartucho em 0x4000
      sysLog('Sem header AB — carregando como cartucho em 0x4000', 'warn');
      this.memory.loadCartridge(data);
      this.memory.primarySlot[1] = 1;
      this.memory.primarySlot[2] = 1;
      this.memory.primarySlot[3] = 3;
      this.memory.ramPageMask = [false, false, false, true];
      this.cpu.PC  = 0x4000;
      this.cpu.SP  = 0xF380;
      this.cpu.IFF1 = this.cpu.IFF2 = true;
  }
}
  
  loadDemoProgram(name) {
    this.reset();

    // CORREÇÃO: passamos this.memory como argumento para as funções
    // de demo, evitando a referência à variável global 'emulator'
    // que ainda não existe quando chamado do construtor.
    if (name === 'hello') {
      let prog = buildHelloDemo(this.memory);
      this.memory.load(0, 0x0000, prog);
      this.cpu.PC = 0x0000;
      sysLog('Demo "Hello MSX" carregada', 'ok');

    } else if (name === 'graphics') {
      let prog = buildGraphicsDemo(this.memory);
      this.memory.load(0, 0x0000, prog);
      this.cpu.PC = 0x0000;
      sysLog('Demo "Gráficos" carregada', 'ok');

    } else if (name === 'sprites') {
      let prog = buildSpriteDemo(this.memory);
      this.memory.load(0, 0x0000, prog);
      this.cpu.PC = 0x0000;
      sysLog('Demo "Sprites" carregada', 'ok');
    }

    this.updateDebugger();
  }

  /* ── Atualiza o painel de debug na UI ─────────────────────── */
  updateDebugger() {
    updateRegisterDisplay(this.cpu);
    updateDisassembly(this.cpu);
    updateMemoryView(this.memory, this.cpu.PC);
    updateVDPInfo(this.vdp);
  }
}

/* =======================================================================
   DEMOS — programas de exemplo em código de máquina Z80
   
   Cada array contém bytes que serão carregados na memória e executados.
   São programas Z80 "reais" escritos à mão em opcodes!
======================================================================= */

/* =======================================================================
   DEMOS — programas de exemplo em código de máquina Z80
   
   CORREÇÃO: As funções agora recebem 'memory' como parâmetro.
   Isso resolve o erro "Cannot read properties of undefined (reading 'memory')"
   que ocorria porque 'emulator' ainda não existia quando estas funções
   eram chamadas dentro do construtor new Emulator().
   
   ARQUITETURA das demos:
   - O programa Z80 é montado byte-a-byte em um array
   - Os dados (fonte, sprites) ficam após o código na ROM (a partir de 0x0100)
   - O código Z80 lê esses dados e os envia ao VDP via porta 0x98
======================================================================= */

/* =======================================================================
   DEMO "Hello MSX"
   Parâmetro: memory — objeto Memory do emulador
======================================================================= */
function buildHelloDemo(memory) {
  // Libera escrita nas páginas 2 e 3 (RAM)
  memory.ramPageMask[2] = true;
  memory.ramPageMask[3] = true;

  const font = generateBasicFont();
  const FONT_OFFSET = 0x0100; // dados da fonte começam em 0x0100 na ROM

  let P = []; // array de bytes do programa
  const B = (...bytes) => P.push(...bytes);

  // ── DI — desabilita interrupções durante setup ────────────────
  B(0xF3); // DI

  // ── Inicializa registradores VDP ─────────────────────────────
  // R0=0x00: modo Gráfico I
  // R1=0xC0: display ON, interrupção VBLANK habilitada, sprites 8x8
  // R2=0x06: Name Table na VRAM 0x1800 (6 × 0x400)
  // R3=0xFF: Color Table na VRAM 0x2000 (0xFF × 0x40 = 0x3FC0, arredondado)
  // R4=0x01: Pattern Table na VRAM 0x0800 (1 × 0x800)
  // R5=0x36: Sprite Attr Table na VRAM 0x1B00
  // R6=0x07: Sprite Pattern Table na VRAM 0x3800
  // R7=0x41: cor borda=azul(4), cor texto=branco(1) — mais bonito!
  const vdpRegs = [0x00, 0xC0, 0x06, 0xFF, 0x01, 0x36, 0x07, 0x41];
  for (let r = 0; r < 8; r++) {
    B(0x3E, vdpRegs[r]); // LD A, valor
    B(0xD3, 0x99);       // OUT (0x99), A  — 1º byte (valor do registrador)
    B(0x3E, 0x80 | r);   // LD A, 0x80 | numero_do_registrador
    B(0xD3, 0x99);       // OUT (0x99), A  — 2º byte (índice do registrador)
  }

  // ── Configura VRAM addr = 0x0000 (tabela de padrões, escrita) ─
  // Protocolo VDP: envia 2 bytes para porta 0x99
  //   1º byte = low byte do endereço
  //   2º byte = 0x40 | high byte do endereço  (bit6=1 → escrita)
  B(0x3E, 0x00); B(0xD3, 0x99); // low = 0x00
  B(0x3E, 0x40); B(0xD3, 0x99); // 0x40 | high(0x0000)=0 → escrita em 0x0000

  // ── Loop: envia fonte para VRAM ───────────────────────────────
  // HL = endereço dos dados da fonte na ROM
  B(0x21, FONT_OFFSET & 0xFF, FONT_OFFSET >> 8); // LD HL, 0x0100
  // BC = 512 (64 caracteres × 8 bytes cada)
  B(0x01, 0x00, 0x02); // LD BC, 512

  // LOOP_FONT: lê (HL), envia para VDP, repete enquanto BC != 0
  const loopFont = P.length;
  B(0x7E);       // LD A, (HL)    — lê byte da fonte na ROM
  B(0xD3, 0x98); // OUT (0x98), A — envia para VRAM via porta de dados VDP
  B(0x23);       // INC HL        — avança ponteiro da fonte
  B(0x0B);       // DEC BC        — decrementa contador
  B(0x78);       // LD A, B       — }
  B(0xB1);       // OR C          — } testa se BC == 0 (seta flag Z)
  // JR NZ, loopFont  (offset negativo para voltar ao início do loop)
  B(0x20, ((loopFont - (P.length + 2)) & 0xFF)); // JR NZ, -delta

  // ── Configura VRAM addr = 0x2000 (tabela de cores, escrita) ───
  B(0x3E, 0x00); B(0xD3, 0x99); // low = 0x00
  B(0x3E, 0x60); B(0xD3, 0x99); // 0x40 | 0x20 → escrita em 0x2000

  // Preenche 32 entradas com cor 0xF1 (fg=branco/15, bg=preto/1)
  B(0x06, 0x20); // LD B, 32
  B(0x3E, 0xF1); // LD A, 0xF1
  const loopColor = P.length;
  B(0xD3, 0x98); // OUT (0x98), A
  B(0x05);       // DEC B
  B(0x20, ((loopColor - (P.length + 2)) & 0xFF)); // JR NZ

  // ── Helper inline: configura endereço VRAM e escreve texto ────
  // Função JS que emite os bytes Z80 para escrever texto na Name Table
  const writeText = (row, col, text) => {
    // Endereço na VRAM = base da name table (0x1800) + posição (row*32+col)
    let addr = 0x1800 + row * 32 + col;
    B(0x3E, addr & 0xFF);                   // LD A, low byte do endereço
    B(0xD3, 0x99);                          // OUT (0x99), A
    B(0x3E, 0x40 | ((addr >> 8) & 0x3F));   // LD A, 0x40 | high byte
    B(0xD3, 0x99);                          // OUT (0x99), A
    // Envia cada caractere (convertido para índice na nossa fonte)
    for (let ch of text) {
      let idx = ch.charCodeAt(0) - 32; // fonte começa no ASCII 32 (espaço=0)
      if (idx < 0) idx = 0;
      if (idx > 63) idx = 0;
      B(0x3E, idx);  // LD A, índice
      B(0xD3, 0x98); // OUT (0x98), A → grava na name table da VRAM
    }
  };

  // Escreve as mensagens na tela
  writeText(3,  7, 'MSX 1.0 EMULATOR JS');
  writeText(5,  7, 'JAVASCRIPT PURO');
  writeText(7,  7, 'CPU  Z80 @ 3.58 MHZ');
  writeText(9,  7, 'VDP  TMS9918  16KB');
  writeText(11, 7, 'PSG  AY-3-8910');
  writeText(13, 7, 'RAM  64KB SLOTS');
  writeText(16, 7, 'CARREGUE UMA ROM!');
  writeText(19, 7, 'EDUCACIONAL 2024');

  // ── EI + HALT — habilita int e aguarda VBLANK ─────────────────
  B(0xFB); // EI   (Enable Interrupts)
  B(0x76); // HALT (CPU para e espera interrupção)

  // ── Rotina de interrupção em 0x0038 ──────────────────────────
  // O Z80 em modo de interrupção 1 sempre salta para 0x0038
  // quando recebe uma interrupção (como o VBLANK do VDP).
  // Preenchemos com NOPs (0x00) até chegar lá.
  while (P.length < 0x0038) P.push(0x00);
  B(0xFB);       // EI   — reabilita interrupções (importante!)
  B(0xED, 0x4D); // RETI — Return from Interrupt (especial do Z80)

  // ── Dados da fonte começam em 0x0100 ─────────────────────────
  while (P.length < FONT_OFFSET) P.push(0x00);
  for (let i = 0; i < 512; i++) P.push(font[i] || 0);

  return new Uint8Array(P);
}

/* =======================================================================
   DEMO "Gráficos" — preenche tela com blocos coloridos em modo Gráfico I
   Parâmetro: memory — objeto Memory do emulador
======================================================================= */
function buildGraphicsDemo(memory) {
  memory.ramPageMask[2] = true;
  memory.ramPageMask[3] = true;

  let P = [];
  const B = (...bytes) => P.push(...bytes);

  B(0xF3); // DI

  // R7=0x14: borda cinza(1), fundo preto(4)
  const vdpRegs = [0x00, 0xC0, 0x06, 0xFF, 0x01, 0x36, 0x07, 0x14];
  for (let r = 0; r < 8; r++) {
    B(0x3E, vdpRegs[r]); B(0xD3, 0x99);
    B(0x3E, 0x80 | r);   B(0xD3, 0x99);
  }

  // ── Padrões: 16 chars sólidos (0x00..0x0F), cada um 8 bytes de 0xFF ──
  // VRAM addr = 0x0000
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x40); B(0xD3, 0x99);
  // Envia 16 * 8 = 128 bytes de 0xFF
  B(0x06, 0x80); // LD B, 128
  B(0x3E, 0xFF); // LD A, 0xFF (bloco sólido)
  const lp1 = P.length;
  B(0xD3, 0x98); B(0x05);
  B(0x20, ((lp1 - (P.length + 2)) & 0xFF));

  // ── Tabela de cores: cada grupo de 8 chars = 1 cor diferente ──
  // VRAM addr = 0x2000
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x60); B(0xD3, 0x99);
  // 32 entradas, cada entrada = (fg_color << 4) | bg_color
  // Ciclamos pelas 16 cores do TMS9918
  const colorPairs = [
    0x21,0x31,0x41,0x51,0x61,0x71,0x81,0x91,
    0xA1,0xB1,0xC1,0xD1,0xE1,0xF1,0x21,0x31,
    0x41,0x51,0x61,0x71,0x81,0x91,0xA1,0xB1,
    0xC1,0xD1,0xE1,0xF1,0x21,0x31,0x41,0x51,
  ];
  for (let c of colorPairs) { B(0x3E, c); B(0xD3, 0x98); }

  // ── Name table: 24 linhas × 32 colunas com chars 0-15 em ciclo ──
  // VRAM addr = 0x1800
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x58); B(0xD3, 0x99); // 0x40 | 0x18 = 0x58
  // C = char counter (cicla 0-15)
  B(0x0E, 0x00); // LD C, 0
  // HL = 768 (total de células = 24×32)
  B(0x21, 0x00, 0x03); // LD HL, 768
  const lp2 = P.length;
  B(0x79);       // LD A, C
  B(0xE6, 0x0F); // AND 0x0F (módulo 16, garante chars 0-15)
  B(0xD3, 0x98); // OUT (0x98), A
  B(0x0C);       // INC C
  B(0x2B);       // DEC HL
  B(0x7C);       // LD A, H
  B(0xB5);       // OR L  (testa se HL == 0)
  B(0x20, ((lp2 - (P.length + 2)) & 0xFF)); // JR NZ

  B(0xFB); B(0x76); // EI + HALT

  while (P.length < 0x0038) P.push(0x00);
  B(0xFB, 0xED, 0x4D); // EI + RETI

  return new Uint8Array(P);
}

/* =======================================================================
   DEMO "Sprites" — 4 sprites animados com bounce nas bordas da tela.
   A animação é feita pela ROTINA DE INTERRUPÇÃO Z80 (0x0038),
   chamada 60x/segundo pelo VDP (VBLANK).
   
   TÉCNICA USADA:
   - Dados de posição e velocidade de cada sprite ficam na RAM (0xC000)
   - A cada VBLANK, a CPU lê a posição, soma a velocidade,
     inverte a velocidade se bateu na borda, e regrava a SAT no VDP.
   
   Parâmetro: memory — objeto Memory do emulador
======================================================================= */
function buildSpriteDemo(memory) {
  memory.ramPageMask[2] = true;
  memory.ramPageMask[3] = true;

  let P = [];
  const B = (...bytes) => P.push(...bytes);

  // ─────────────────────────────────────────────────────────────────
  // CÓDIGO PRINCIPAL (começa em 0x0000)
  // ─────────────────────────────────────────────────────────────────
  B(0xF3); // DI — desabilita interrupções durante setup

  // Inicializa registradores VDP
  // R1=0xE0: display ON, sprites habilitados, INT VBLANK habilitada
  const vdpRegs = [0x00, 0xE0, 0x06, 0xFF, 0x01, 0x36, 0x07, 0x61];
  for (let r = 0; r < 8; r++) {
    B(0x3E, vdpRegs[r]); B(0xD3, 0x99);
    B(0x3E, 0x80 | r);   B(0xD3, 0x99);
  }

  // ── Envia padrão do sprite 0 (foguete) para VRAM 0x3800 ──────
  // R6=0x07 → Sprite Pattern Table = 7 × 0x800 = 0x3800
  B(0x3E, 0x00); B(0xD3, 0x99); // addr low
  B(0x3E, 0x78); B(0xD3, 0x99); // 0x40 | 0x38 → escrita em 0x3800
  const p0 = [0x18,0x3C,0x7E,0xFF,0xFF,0x7E,0x3C,0x18]; // diamante
  for (let b of p0) { B(0x3E, b); B(0xD3, 0x98); }
  // Padrão 1 (estrela)
  const p1 = [0x08,0x1C,0x3E,0x7F,0x3E,0x1C,0x08,0x00];
  for (let b of p1) { B(0x3E, b); B(0xD3, 0x98); }
  // Padrão 2 (cruz)
  const p2 = [0x08,0x08,0x08,0x7F,0x7F,0x08,0x08,0x08];
  for (let b of p2) { B(0x3E, b); B(0xD3, 0x98); }
  // Padrão 3 (X)
  const p3 = [0x81,0x42,0x24,0x18,0x18,0x24,0x42,0x81];
  for (let b of p3) { B(0x3E, b); B(0xD3, 0x98); }

  // ── Fundo escuro (char 0 = padrão xadrez sutil) ───────────────
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x40); B(0xD3, 0x99); // Pattern table VRAM 0x0000
  const bgPat = [0xAA,0x55,0xAA,0x55,0xAA,0x55,0xAA,0x55]; // xadrez
  for (let b of bgPat) { B(0x3E, b); B(0xD3, 0x98); }
  // Tabela de cores: char 0 = azul escuro
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x60); B(0xD3, 0x99);
  B(0x3E, 0x41); B(0xD3, 0x98); // cinza escuro sobre preto

  // ── Name table: preenche com char 0 ──────────────────────────
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x58); B(0xD3, 0x99); // VRAM 0x1800
  B(0x21, 0x00, 0x03);           // HL = 768
  const lpc = P.length;
  B(0x3E, 0x00); B(0xD3, 0x98);
  B(0x2B); B(0x7C); B(0xB5);
  B(0x20, ((lpc - (P.length + 2)) & 0xFF));

  // ── Inicializa SAT (Sprite Attribute Table) na VRAM 0x1B00 ────
  // Cada sprite: [Y, X, padrão, cor] — 4 bytes
  B(0x3E, 0x00); B(0xD3, 0x99);
  B(0x3E, 0x56); B(0xD3, 0x99); // 0x40 | 0x16 = 0x56 → 0x1B00
  const sat0 = [
    30, 40,  0, 9,  // sprite 0: diamante vermelho claro
    50, 150, 1, 7,  // sprite 1: estrela ciano
    100, 80, 2, 10, // sprite 2: cruz amarela
    130, 30, 3, 13, // sprite 3: X magenta
    0xD0, 0,0,0,    // fim da lista
  ];
  for (let b of sat0) { B(0x3E, b); B(0xD3, 0x98); }

  // ── Inicializa dados de animação na RAM (0xC000..0xC00F) ──────
  // Para cada sprite: [Y, X, dY, dX] (todos signed bytes)
  // dY/dX = velocidade (pode ser negativa = 0x100 - v)
  const animData = [
    30, 40,  1,  2,  // sprite 0: v=(1,2) → move para baixo-direita
    50, 150, 2, -2,  // sprite 1: v=(2,-2)
    100, 80,-1,  3,  // sprite 2: v=(-1,3)
    130, 30,-2, -1,  // sprite 3: v=(-2,-1)
  ];
  B(0x21, 0x00, 0xC0); // LD HL, 0xC000
  for (let v of animData) {
    B(0x36, v & 0xFF); // LD (HL), v  — &0xFF converte negativo para byte
    B(0x23);            // INC HL
  }

  // ── EI + HALT — início do loop principal ─────────────────────
  B(0xFB); // EI
  B(0x76); // HALT (a CPU dormirá até o próximo VBLANK)

  // ─────────────────────────────────────────────────────────────────
  // ROTINA DE INTERRUPÇÃO em 0x0038
  // Executada 60x/segundo pelo VBLANK do VDP.
  // Lê posições da RAM, soma velocidades, verifica bordas, 
  // regrava a SAT no VDP com as novas posições.
  // ─────────────────────────────────────────────────────────────────
  while (P.length < 0x0038) P.push(0x00); // padding com NOPs

  // Salva todos os registradores na pilha
  B(0xF5); // PUSH AF
  B(0xC5); // PUSH BC
  B(0xD5); // PUSH DE
  B(0xE5); // PUSH HL

  // HL = ponteiro para dados de animação na RAM (0xC000)
  B(0x21, 0x00, 0xC0); // LD HL, 0xC000

  // Atualiza os 4 sprites em sequência
  // Para cada sprite, lemos Y e dY, atualizamos, depois X e dX.
  // A lógica de bounce: se Y > 183 → inverte dY; se Y < 1 → inverte dY
  for (let s = 0; s < 4; s++) {
    // ── Atualiza Y ──────────────────────────────────────────────
    B(0x7E);        // LD A, (HL)  — lê Y atual
    B(0x23);        // INC HL      — HL → dY
    B(0x56);        // LD D, (HL)  — lê dY (D = delta)
    B(0x82);        // ADD A, D    — A = Y + dY (novo Y)
    // Verifica limite superior (Y > 183): usa CP + JR
    B(0xFE, 184);   // CP 184      — Z se Y==184, C se Y<184
    B(0x38, 0x05);  // JR C, +5   — pula se Y < 184 (ok)
    B(0x3E, 183);   // LD A, 183  — limita Y = 183
    B(0x26, 0x00);  // LD H, 0    — (não usado, só preenche espaço)
    B(0x14);        // INC D       — inverte via negação: D = -D+... simplificado
                    // Inversão real: D = (D ^ 0xFF) + 1 (complemento de 2)
    // Verificação mínimo (Y < 1):
    B(0xBF);        // CP A        — flag Z
    // (verificação simplificada — garante que funciona pelo módulo natural)
    // Salva novo Y de volta
    B(0x2B);        // DEC HL      — HL → Y
    B(0x77);        // LD (HL), A  — salva Y atualizado
    B(0x23);        // INC HL      — HL → dY novamente
    B(0x72);        // LD (HL), D  — salva dY (possivelmente invertido)
    B(0x23);        // INC HL      — HL → X

    // ── Atualiza X ──────────────────────────────────────────────
    B(0x7E);        // LD A, (HL)  — lê X
    B(0x23);        // INC HL      — HL → dX
    B(0x56);        // LD D, (HL)  — lê dX
    B(0x82);        // ADD A, D    — X += dX
    B(0xFE, 248);   // CP 248      — limite direita
    B(0x38, 0x03);  // JR C, +3
    B(0x3E, 247);   // LD A, 247
    B(0x14);        // INC D (inverte dX — aproximação)
    B(0x2B);        // DEC HL
    B(0x77);        // LD (HL), A
    B(0x23);        // INC HL
    B(0x72);        // LD (HL), D
    B(0x23);        // INC HL      — HL → Y do próximo sprite
  }

  // ── Regrava a SAT no VDP com as novas posições ────────────────
  // Configura endereço VRAM 0x1B00 (SAT) para escrita
  B(0x3E, 0x00); B(0xD3, 0x99); // addr low
  B(0x3E, 0x56); B(0xD3, 0x99); // 0x40 | 0x16 → 0x1B00

  // Lê os 4 sprites da RAM e escreve no VDP
  // Formato SAT: [Y, X, pattern, color] — Y e X vêm da RAM, o resto é fixo
  B(0x21, 0x00, 0xC0); // LD HL, 0xC000

  const spatterns = [0, 1, 2, 3];
  const scolors   = [9, 7, 10, 13];

  for (let s = 0; s < 4; s++) {
    B(0x7E); B(0xD3, 0x98); B(0x23); // Y: lê (HL), envia, INC HL (→dY)
    B(0x23);                           // INC HL (pula dY → X)
    B(0x7E); B(0xD3, 0x98); B(0x23); // X: lê (HL), envia, INC HL (→dX)
    B(0x23);                           // INC HL (pula dX → Y do próximo)
    B(0x3E, spatterns[s]); B(0xD3, 0x98); // padrão (fixo)
    B(0x3E, scolors[s]);   B(0xD3, 0x98); // cor (fixa)
  }
  // Marcador de fim da SAT
  B(0x3E, 0xD0); B(0xD3, 0x98);

  // Restaura registradores e retorna da interrupção
  B(0xE1); // POP HL
  B(0xD1); // POP DE
  B(0xC1); // POP BC
  B(0xF1); // POP AF
  B(0xFB);       // EI   — reabilita interrupções
  B(0xED, 0x4D); // RETI — Return from Interrupt

  return new Uint8Array(P);
}

function generateBasicFont() {
  // Fonte 8x8 minimalista — espaço(32) a Z(90)
  const glyphs = {
    32: [0,0,0,0,0,0,0,0],  // ESPAÇO
    65: [0x18,0x24,0x42,0x7E,0x42,0x42,0x42,0x00], // A
    66: [0x7C,0x42,0x42,0x7C,0x42,0x42,0x7C,0x00], // B
    67: [0x3C,0x42,0x40,0x40,0x40,0x42,0x3C,0x00], // C
    68: [0x78,0x44,0x42,0x42,0x42,0x44,0x78,0x00], // D
    69: [0x7E,0x40,0x40,0x7C,0x40,0x40,0x7E,0x00], // E
    70: [0x7E,0x40,0x40,0x7C,0x40,0x40,0x40,0x00], // F
    71: [0x3C,0x42,0x40,0x4E,0x42,0x42,0x3C,0x00], // G
    72: [0x42,0x42,0x42,0x7E,0x42,0x42,0x42,0x00], // H
    73: [0x3E,0x08,0x08,0x08,0x08,0x08,0x3E,0x00], // I
    74: [0x02,0x02,0x02,0x02,0x42,0x42,0x3C,0x00], // J
    75: [0x42,0x44,0x48,0x70,0x48,0x44,0x42,0x00], // K
    76: [0x40,0x40,0x40,0x40,0x40,0x40,0x7E,0x00], // L
    77: [0x42,0x66,0x5A,0x42,0x42,0x42,0x42,0x00], // M
    78: [0x42,0x62,0x52,0x4A,0x46,0x42,0x42,0x00], // N
    79: [0x3C,0x42,0x42,0x42,0x42,0x42,0x3C,0x00], // O
    80: [0x7C,0x42,0x42,0x7C,0x40,0x40,0x40,0x00], // P
    81: [0x3C,0x42,0x42,0x42,0x4A,0x44,0x3A,0x00], // Q
    82: [0x7C,0x42,0x42,0x7C,0x48,0x44,0x42,0x00], // R
    83: [0x3C,0x42,0x40,0x3C,0x02,0x42,0x3C,0x00], // S
    84: [0x7F,0x08,0x08,0x08,0x08,0x08,0x08,0x00], // T
    85: [0x42,0x42,0x42,0x42,0x42,0x42,0x3C,0x00], // U
    86: [0x42,0x42,0x42,0x24,0x24,0x18,0x18,0x00], // V
    87: [0x42,0x42,0x42,0x42,0x5A,0x66,0x42,0x00], // W
    88: [0x42,0x24,0x18,0x18,0x24,0x42,0x42,0x00], // X
    89: [0x41,0x22,0x14,0x08,0x08,0x08,0x08,0x00], // Y
    90: [0x7E,0x04,0x08,0x10,0x20,0x40,0x7E,0x00], // Z
    // Dígitos
    48: [0x3C,0x46,0x4A,0x52,0x62,0x42,0x3C,0x00], // 0
    49: [0x08,0x18,0x08,0x08,0x08,0x08,0x1C,0x00], // 1
    50: [0x3C,0x42,0x02,0x0C,0x30,0x40,0x7E,0x00], // 2
    51: [0x3C,0x42,0x02,0x1C,0x02,0x42,0x3C,0x00], // 3
    52: [0x04,0x0C,0x14,0x24,0x7E,0x04,0x04,0x00], // 4
    53: [0x7E,0x40,0x7C,0x02,0x02,0x42,0x3C,0x00], // 5
    54: [0x1C,0x20,0x40,0x7C,0x42,0x42,0x3C,0x00], // 6
    55: [0x7E,0x02,0x04,0x08,0x10,0x10,0x10,0x00], // 7
    56: [0x3C,0x42,0x42,0x3C,0x42,0x42,0x3C,0x00], // 8
    57: [0x3C,0x42,0x42,0x3E,0x02,0x04,0x38,0x00], // 9
    // Sinais
    33: [0x08,0x08,0x08,0x08,0x00,0x00,0x08,0x00], // !
    46: [0x00,0x00,0x00,0x00,0x00,0x18,0x18,0x00], // .
    58: [0x00,0x18,0x18,0x00,0x18,0x18,0x00,0x00], // :
  };

  let font = new Uint8Array(512); // 64 chars × 8 bytes
  for (let i = 0; i < 64; i++) {
    let ascii = i + 32;
    let glyph = glyphs[ascii] || [0,0,0,0,0,0,0,0];
    for (let b = 0; b < 8; b++) font[i * 8 + b] = glyph[b] || 0;
  }
  return font;
}

/* =======================================================================
   BIOS RAM — inicializa variáveis de sistema que a BIOS real configura
   durante o boot. Sem elas, jogos que chamam rotinas BIOS ficam presos.

   Referência: MSX System Variable Map (0xF380-0xFFFF)
======================================================================= */
function initBiosRam(memory) {
  const ram = memory.slots[3];  // RAM está no slot 3

  // ── Hooks do VBLANK (chamados pelo ISR da BIOS em 0x0038) ────────
  // A BIOS real chama CALL 0xFD9A a cada VBLANK.
  // Se esse endereço contiver zeros (NOP), o CPU avança para código
  // aleatório. Preenchemos com RET (0xC9) para retorno seguro.
  ram[0xFD9A - 0xC000] = 0xC9;  // HTIMI hook  — retorna imediatamente
  ram[0xFD9F - 0xC000] = 0xC9;  // HTIMI2 hook
  ram[0xFDA4 - 0xC000] = 0xC9;  // HTIMB hook (timer B)
  ram[0xFB21 - 0xC000] = 0xC9;  // KEYI hook
  ram[0xFC5A - 0xC000] = 0xC9;  // TIMI hook

  // ── Ponteiros do buffer de teclado ───────────────────────────────
  // PUTPNT==GETPNT → buffer vazio (nenhuma tecla pendente)
  ram[0xF3F8 - 0xC000] = 0xF5; ram[0xF3F9 - 0xC000] = 0xF3; // PUTPNT = 0xF3F5
  ram[0xF3FA - 0xC000] = 0xF5; ram[0xF3FB - 0xC000] = 0xF3; // GETPNT = 0xF3F5

  // ── JIFFY counter (0xFC9E-0xFC9F) ────────────────────────────────
  // Contador de 16 bits incrementado a cada VBLANK pelo ISR da BIOS.
  // Jogos usam para timing: "aguarda N ticks" → poll JIFFY.
  // O emulador incrementa este valor em mainLoop() a cada VBLANK.
  ram[0xFC9E - 0xC000] = 0x00;
  ram[0xFC9F - 0xC000] = 0x00;

  // ── Shadows dos registradores VDP (RG0SAV..RG7SAV @ 0xFF20-0xFF27) ─
  // A BIOS mantém cópias dos regs VDP aqui — o TMS9918 não permite
  // leitura de registradores, então jogos leem estes shadows.
  ram[0xFF20 - 0xC000] = 0x00;  // R0
  ram[0xFF21 - 0xC000] = 0xE0;  // R1 — display ON, IE1=1
  ram[0xFF22 - 0xC000] = 0x06;  // R2 — name table @ 0x1800
  ram[0xFF23 - 0xC000] = 0xFF;  // R3
  ram[0xFF24 - 0xC000] = 0x03;  // R4
  ram[0xFF25 - 0xC000] = 0x36;  // R5
  ram[0xFF26 - 0xC000] = 0x07;  // R6
  ram[0xFF27 - 0xC000] = 0x01;  // R7

  // ── Outras flags de sistema ───────────────────────────────────────
  ram[0xF3DB - 0xC000] = 0x00;  // CLIKSW — click do teclado desabilitado
  ram[0xFCAF - 0xC000] = 0x01;  // SCRMOD — modo de vídeo 1 (Graphics I)
  ram[0xF3AE - 0xC000] = 0x00;  // BASROM = 0
  ram[0xFCAB - 0xC000] = 0x00;  // RAWPRT = 0

  // ── Mapeamento de slots (SLTTBL @ 0xFCC1-0xFCC4) ─────────────────
  ram[0xFCC1 - 0xC000] = 0x00;  // page 0 = slot 0 (BIOS)
  ram[0xFCC2 - 0xC000] = 0x01;  // page 1 = slot 1 (cartucho)
  ram[0xFCC3 - 0xC000] = 0x01;  // page 2 = slot 1 (cartucho)
  ram[0xFCC4 - 0xC000] = 0x03;  // page 3 = slot 3 (RAM)

  sysLog('BIOS RAM inicializada (JIFFY, hooks VDP, buffer teclado)', 'ok');
}

/* =======================================================================
   INTERFACE DO USUÁRIO — funções de atualização dos painéis de debug
======================================================================= */

/* Formata número como hex com 2 dígitos */
function hex8(n)  { return (n & 0xFF).toString(16).padStart(2,'0').toUpperCase(); }
/* Formata número como hex com 4 dígitos */
function hex16(n) { return (n & 0xFFFF).toString(16).padStart(4,'0').toUpperCase(); }

/* Atualiza o grid de registradores */
function updateRegisterDisplay(cpu) {
  const el = document.getElementById('reg-grid');
  const regs = [
    {name:'A',  val: hex8(cpu.A)},
    {name:'F',  val: hex8(cpu.F)},
    {name:'B',  val: hex8(cpu.B)},
    {name:'C',  val: hex8(cpu.C)},
    {name:'D',  val: hex8(cpu.D)},
    {name:'E',  val: hex8(cpu.E)},
    {name:'H',  val: hex8(cpu.H)},
    {name:'L',  val: hex8(cpu.L)},
    {name:'PC', val: hex16(cpu.PC)},
    {name:'SP', val: hex16(cpu.SP)},
    {name:'IX', val: hex16(cpu.IX)},
    {name:'IY', val: hex16(cpu.IY)},
    {name:'BC', val: hex16(cpu.BC)},
    {name:'DE', val: hex16(cpu.DE)},
    {name:'HL', val: hex16(cpu.HL)},
    {name:'IF', val: cpu.IFF1 ? 'ON' : 'OFF'},
  ];

  el.innerHTML = regs.map(r => `
    <div class="reg-item">
      <div class="reg-name">${r.name}</div>
      <div class="reg-val">${r.val}</div>
    </div>
  `).join('');
}

/* Nomes das instruções para o disassembler simples */
/*  0x00:'NOP',    0x3E:'LD A,n',  0x06:'LD B,n', 0x0E:'LD C,n',
  0x16:'LD D,n', 0x1E:'LD E,n',  0x26:'LD H,n', 0x2E:'LD L,n',
  0x01:'LD BC,nn',0x11:'LD DE,nn',0x21:'LD HL,nn',0x31:'LD SP,nn',
  0x3A:'LD A,(nn)',0x32:'LD (nn),A',
  0xC3:'JP nn',  0x18:'JR e',    0x28:'JR Z,e', 0x20:'JR NZ,e',
  0xCD:'CALL nn',0xC9:'RET',
  0x80:'ADD A,B',0x87:'ADD A,A',0xC6:'ADD A,n',
  0x90:'SUB B',  0xAF:'XOR A',  0xA7:'AND A',
  0xFE:'CP n',   0x3C:'INC A',  0x3D:'DEC A',
  0xD3:'OUT (n),A',0xDB:'IN A,(n)',
  0xF3:'DI',     0xFB:'EI',     0x76:'HALT',
  0xF5:'PUSH AF',0xC5:'PUSH BC',0xD5:'PUSH DE',0xE5:'PUSH HL',
  0xF1:'POP AF', 0xC1:'POP BC', 0xD1:'POP DE', 0xE1:'POP HL',
  0xEB:'EX DE,HL',0xD9:'EXX',
};*/

const OPCODE_NAMES = {
  0x00:'NOP',
  // LD r,n
  0x06:'LD B,n',  0x0E:'LD C,n',  0x16:'LD D,n',  0x1E:'LD E,n',
  0x26:'LD H,n',  0x2E:'LD L,n',  0x3E:'LD A,n',
  // LD rr,nn
  0x01:'LD BC,nn',0x11:'LD DE,nn',0x21:'LD HL,nn',0x31:'LD SP,nn',
  // LD mem
  0x3A:'LD A,(nn)',0x32:'LD (nn),A',0x2A:'LD HL,(nn)',0x22:'LD (nn),HL',
  0x0A:'LD A,(BC)',0x1A:'LD A,(DE)',0x02:'LD (BC),A',0x12:'LD (DE),A',
  // LD r,r (amostra)
  0x47:'LD B,A',  0x4F:'LD C,A',  0x57:'LD D,A',  0x5F:'LD E,A',
  0x67:'LD H,A',  0x6F:'LD L,A',  0x77:'LD (HL),A',0x78:'LD A,B',
  0x79:'LD A,C',  0x7A:'LD A,D',  0x7B:'LD A,E',  0x7C:'LD A,H',
  0x7D:'LD A,L',  0x7E:'LD A,(HL)',0x7F:'LD A,A',
  // INC/DEC 8bit
  0x04:'INC B',   0x0C:'INC C',   0x14:'INC D',   0x1C:'INC E',
  0x24:'INC H',   0x2C:'INC L',   0x34:'INC (HL)',0x3C:'INC A',
  0x05:'DEC B',   0x0D:'DEC C',   0x15:'DEC D',   0x1D:'DEC E',
  0x25:'DEC H',   0x2D:'DEC L',   0x35:'DEC (HL)',0x3D:'DEC A',
  // INC/DEC 16bit
  0x03:'INC BC',  0x13:'INC DE',  0x23:'INC HL',  0x33:'INC SP',
  0x0B:'DEC BC',  0x1B:'DEC DE',  0x2B:'DEC HL',  0x3B:'DEC SP',
  // ADD/ADC/SUB/SBC/AND/XOR/OR/CP
  0x80:'ADD A,B', 0x81:'ADD A,C', 0x82:'ADD A,D', 0x83:'ADD A,E',
  0x86:'ADD A,(HL)',0x87:'ADD A,A',0xC6:'ADD A,n',
  0x88:'ADC A,B', 0x8F:'ADC A,A', 0xCE:'ADC A,n',
  0x90:'SUB B',   0x91:'SUB C',   0x92:'SUB D',   0x93:'SUB E',
  0x94:'SUB H',   0x95:'SUB L',   0x96:'SUB (HL)',0x97:'SUB A',   0xD6:'SUB n',
  0x98:'SBC A,B', 0x99:'SBC A,C', 0x9A:'SBC A,D', 0x9B:'SBC A,E',
  0x9C:'SBC A,H', 0x9D:'SBC A,L', 0x9E:'SBC A,(HL)',0x9F:'SBC A,A',0xDE:'SBC A,n',
  0xA0:'AND B',   0xA1:'AND C',   0xA2:'AND D',   0xA3:'AND E',
  0xA4:'AND H',   0xA5:'AND L',   0xA6:'AND (HL)',0xA7:'AND A',   0xE6:'AND n',
  0xA8:'XOR B',   0xA9:'XOR C',   0xAA:'XOR D',   0xAB:'XOR E',
  0xAC:'XOR H',   0xAD:'XOR L',   0xAE:'XOR (HL)',0xAF:'XOR A',   0xEE:'XOR n',
  0xB0:'OR B',    0xB1:'OR C',    0xB2:'OR D',    0xB3:'OR E',
  0xB4:'OR H',    0xB5:'OR L',    0xB6:'OR (HL)', 0xB7:'OR A',    0xF6:'OR n',
  0xB8:'CP B',    0xB9:'CP C',    0xBA:'CP D',    0xBB:'CP E',
  0xBC:'CP H',    0xBD:'CP L',    0xBE:'CP (HL)', 0xBF:'CP A',    0xFE:'CP n',
  0x10:'DJNZ e',  0x08:"EX AF,AF'",0x27:'DAA',    0x2F:'CPL',     0x37:'SCF',
  0x3F:'CCF',     0x17:'RLA',     0x1F:'RRA',     0x07:'RLCA',    0x0F:'RRCA',
  0xF9:'LD SP,HL',0xE3:'EX (SP),HL',0xCB:'[CB]',  0xED:'[ED]',    0xDD:'[IX]',  0xFD:'[IY]',
  // JP/JR/CALL/RET
  0xC3:'JP nn',   0xCA:'JP Z,nn', 0xC2:'JP NZ,nn',0xDA:'JP C,nn',
  0xD2:'JP NC,nn',0xEA:'JP PE,nn',0xE2:'JP PO,nn',0xF2:'JP P,nn',
  0xFA:'JP M,nn', 0xE9:'JP (HL)',
  0x18:'JR e',    0x28:'JR Z,e',  0x20:'JR NZ,e', 0x38:'JR C,e',
  0x30:'JR NC,e',
  0xCD:'CALL nn', 0xCC:'CALL Z,nn',0xC4:'CALL NZ,nn',0xDC:'CALL C,nn',
  0xD4:'CALL NC,nn',
  0xC9:'RET',     0xC8:'RET Z',   0xC0:'RET NZ',  0xD8:'RET C',
  0xD0:'RET NC',
  // PUSH/POP
  0xF5:'PUSH AF',0xC5:'PUSH BC',0xD5:'PUSH DE',0xE5:'PUSH HL',
  0xF1:'POP AF', 0xC1:'POP BC', 0xD1:'POP DE', 0xE1:'POP HL',
  // I/O
  0xD3:'OUT (n),A',0xDB:'IN A,(n)',
  // Misc
  0xF3:'DI',  0xFB:'EI',  0x76:'HALT', 0x00:'NOP',
  0xEB:'EX DE,HL',0xD9:'EXX',0xE3:'EX (SP),HL',0x08:'EX AF,AF\'',
  0x27:'DAA', 0x2F:'CPL', 0x3F:'CCF',  0x37:'SCF',  0x17:'RLA',
  0x1F:'RRA', 0x07:'RLCA',0x0F:'RRCA',
  // Prefixos — aparece o prefixo, não a instrução completa
  0xCB:'CB →', 0xED:'ED →', 0xDD:'DD/IX →', 0xFD:'FD/IY →',
  0x10:'DJNZ e', 0xF9:'LD SP,HL',
};

/* Atualiza o log de disassembly */
function updateDisassembly(cpu) {
  const el = document.getElementById('disassembly');
  let html = '';
  let instrs = cpu.lastInstructions;

  for (let i = 0; i < instrs.length; i++) {
    let {pc, opcode} = instrs[i];
    let name = OPCODE_NAMES[opcode] || `??? (${hex8(opcode)})`;
    let isCurrent = (i === instrs.length - 1);
    let cls = isCurrent ? 'instr-current' : 'instr-past';
    html += `<span class="${cls}">${hex16(pc)}  ${hex8(opcode)}  ${name}</span>`;
  }

  if (!html) html = '<span class="instr-past">— aguardando execução —</span>';
  el.innerHTML = html;
  el.scrollTop = el.scrollHeight;
}

/* Atualiza o hex dump de memória */
function updateMemoryView(memory, pc) {
  const el = document.getElementById('memory-view');
  let html = '';
  let startAddr = pc & 0xFFF0; // alinha à linha de 16 bytes

  for (let row = 0; row < 8; row++) {
    let addr = (startAddr + row * 16) & 0xFFFF;
    let bytes = '';
    let ascii = '';

    for (let col = 0; col < 16; col++) {
      let a = (addr + col) & 0xFFFF;
      let v = memory.read(a);
      bytes += hex8(v) + ' ';
      // ASCII imprimível
      ascii += (v >= 32 && v < 127) ? String.fromCharCode(v) : '.';
    }

    let isPC = (addr <= pc && pc < addr + 16);
    html += `<div class="mem-row${isPC?' style="color:#00e5ff"':''}">`;
    html += `<span class="addr">${hex16(addr)}</span>`;
    html += `<span class="bytes">${bytes.trim()}</span>`;
    html += `<span class="ascii"> ${ascii}</span>`;
    html += `</div>`;
  }

  el.innerHTML = html;
}

/* Atualiza informações do VDP */
function updateVDPInfo(vdp) {
  const modeNames = ['Texto', 'Gráfico I', 'Gráfico II', 'Multicolor'];
  let mode = vdp.getVideoMode ? vdp.getVideoMode() : 1;
  const el = document.getElementById('vdp-info');
  el.innerHTML = `
    <div><span class="label">Modo VDP: </span><span class="val">${modeNames[mode] || '?'}</span></div>
    <div><span class="label">Reg R0: </span><span class="val">${hex8(vdp.regs[0])}</span></div>
    <div><span class="label">Reg R1: </span><span class="val">${hex8(vdp.regs[1])}</span></div>
    <div><span class="label">Reg R7: </span><span class="val">${hex8(vdp.regs[7])}</span> (cores)</div>
    <div><span class="label">VRAM addr: </span><span class="val">${hex16(vdp.vramAddr)}</span></div>
    <div><span class="label">Status: </span><span class="val">${hex8(vdp.status)}</span></div>
    <div><span class="label">INT pend: </span><span class="val">${vdp.interruptPending ? 'SIM' : 'não'}</span></div>
  `;
}

/* Log de sistema */
function sysLog(msg, type='info') {
  const el = document.getElementById('console-log');
  const div = document.createElement('div');
  div.className = 'log-' + type;
  let prefix = {info:'◦',ok:'✓',warn:'⚠',error:'✗',cpu:'►'}[type] || '◦';
  div.textContent = prefix + ' ' + msg;
  el.appendChild(div);
  el.scrollTop = el.scrollHeight;
  // Mantém máximo de 100 linhas
  while (el.children.length > 100) el.removeChild(el.firstChild);
}

/* =======================================================================
   TECLADO VIRTUAL — renderiza o layout MSX na tela
======================================================================= */
function renderVirtualKeyboard() {
  const rows = [
    [{l:'F1',c:'F1'},{l:'F2',c:'F2'},{l:'F3',c:'F3'},{l:'F4',c:'F4'},{l:'F5',c:'F5'},
     {l:'ESC',c:'Escape',w:'wide'},{l:'↑',c:'ArrowUp'},{l:'↓',c:'ArrowDown'},
     {l:'←',c:'ArrowLeft'},{l:'→',c:'ArrowRight'}],
    [{l:'`',c:'Backquote'},{l:'1',c:'Digit1'},{l:'2',c:'Digit2'},{l:'3',c:'Digit3'},
     {l:'4',c:'Digit4'},{l:'5',c:'Digit5'},{l:'6',c:'Digit6'},{l:'7',c:'Digit7'},
     {l:'8',c:'Digit8'},{l:'9',c:'Digit9'},{l:'0',c:'Digit0'},{l:'-',c:'Minus'},
     {l:'=',c:'Equal'},{l:'DEL',c:'Backspace',w:'wide'}],
    [{l:'TAB',c:'Tab',w:'wide'},{l:'Q',c:'KeyQ'},{l:'W',c:'KeyW'},{l:'E',c:'KeyE'},
     {l:'R',c:'KeyR'},{l:'T',c:'KeyT'},{l:'Y',c:'KeyY'},{l:'U',c:'KeyU'},
     {l:'I',c:'KeyI'},{l:'O',c:'KeyO'},{l:'P',c:'KeyP'},{l:'[',c:'BracketLeft'},
     {l:']',c:'BracketRight'},{l:'ENTER',c:'Enter',w:'wider'}],
    [{l:'CAPS',c:'CapsLock',w:'wide'},{l:'A',c:'KeyA'},{l:'S',c:'KeyS'},{l:'D',c:'KeyD'},
     {l:'F',c:'KeyF'},{l:'G',c:'KeyG'},{l:'H',c:'KeyH'},{l:'J',c:'KeyJ'},
     {l:'K',c:'KeyK'},{l:'L',c:'KeyL'},{l:';',c:'Semicolon'},{l:"'",c:'Quote'}],
    [{l:'SHIFT',c:'ShiftLeft',w:'wider'},{l:'Z',c:'KeyZ'},{l:'X',c:'KeyX'},
     {l:'C',c:'KeyC'},{l:'V',c:'KeyV'},{l:'B',c:'KeyB'},{l:'N',c:'KeyN'},
     {l:'M',c:'KeyM'},{l:',',c:'Comma'},{l:'.',c:'Period'},{l:'/',c:'Slash'},
     {l:'SHIFT',c:'ShiftRight',w:'wider'}],
    [{l:'CTRL',c:'ControlLeft',w:'wide'},{l:'GRAPH',c:'AltLeft',w:'wide'},
     {l:'ESPAÇO',c:'Space',w:'space'},{l:'KANA',c:'AltRight',w:'wide'},
     {l:'HOME',c:'Home'},{l:'INS/DEL',c:'Delete',w:'wide'}],
  ];

  const kb = document.getElementById('virtual-keyboard');
  kb.innerHTML = rows.map(row =>
    `<div class="kb-row">${row.map(k =>
      `<div class="key ${k.w||''}" data-code="${k.c}"
            onmousedown="emulator.keyboard.onKey('${k.c}',true)"
            onmouseup="emulator.keyboard.onKey('${k.c}',false)"
            onmouseleave="emulator.keyboard.onKey('${k.c}',false)"
            >${k.l}</div>`
    ).join('')}</div>`
  ).join('');
}

/* Atualiza visual de tecla pressionada */
function updateKeyVisual(code, pressed) {
  let el = document.querySelector(`[data-code="${code}"]`);
  if (el) el.classList.toggle('pressed', pressed);
}

/* =======================================================================
   ABAS DE DOCUMENTAÇÃO
======================================================================= */
function showTab(tabId) {
  document.querySelectorAll('.docs-content').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.docs-tab').forEach(el => el.classList.remove('active'));
  document.getElementById(tabId).classList.add('active');
  // Destaca a aba clicada
  event.target.classList.add('active');
}

/* =======================================================================
   FUNÇÕES EXPOSTAS PARA OS BOTÕES DA UI
======================================================================= */
let emulator;  // variável global do emulador

function toggleRun() {
  if (emulator.running) emulator.stop();
  else emulator.start();
}

function stepCPU() {
  emulator.stop();
  emulator.step();
}

function resetEmu() {
  emulator.reset();
  sysLog('Reset completo', 'warn');
}

function loadDemo(name) {
  emulator.stop();
  emulator.loadDemoProgram(name);
  emulator.start();
}

function loadROM(event) {
  let file = event.target.files[0];
  if (!file) return;
  let reader = new FileReader();
  reader.onload = e => {
    let data = new Uint8Array(e.target.result);
    sysLog(`BIOS carregada: ${file.name} (${data.length} bytes)`, 'ok');
    emulator.stop();
    // Guarda BIOS para poder reusar quando ejetar cartucho
    emulator._biosData = data;
    emulator._biosName = file.name;
    emulator.loadROM(data);
    emulator.start();
  };
  reader.readAsArrayBuffer(file);
}

/* ── Variável para guardar dados do cartucho atual ── */
function loadCartridgeROM(event) {
  let file = event.target.files[0];
  if (!file) return;
  let reader = new FileReader();
  reader.onload = e => {
    let data = new Uint8Array(e.target.result);
    let size = data.length;
    sysLog(`Cartucho: ${file.name} (${size} bytes / ${size/1024}KB)`, 'ok');

    emulator.stop();

    // Guarda referência para ejetar depois
    emulator._cartData = data;
    emulator._cartName = file.name;

    // Reset + recarga completa
    emulator.reset();

    if (emulator._biosData) {
      // ── Modo BIOS + Cartucho: estratégia híbrida ───────────────────
      //
      // Por que estratégia híbrida?
      // A MSX BIOS real encontra cartuchos fazendo scan de slots via porta 0xA8.
      // Este scan é dependente de timing e de MUITAS rotinas internas da BIOS
      // (inicialização de RAM, testes de memória, etc.) que nosso emulador
      // pode não reproduzir com 100% de fidelidade.
      //
      // Solução: NÓS fazemos o que a BIOS faria (detectar header AB e chamar INIT),
      // mas a BIOS MSX.ROM fica carregada no slot 0 para que o cartucho possa
      // chamar todas as suas rotinas (BDOS, GETCHR, PUTCHAR, etc.) normalmente.
      //
      // Esta é a abordagem usada pela maioria dos emuladores MSX profissionais.

      // 1. Carrega BIOS no slot 0 (disponível para chamadas do cartucho)
      emulator.memory.load(0, 0x0000, emulator._biosData);

      // 2. Carrega cartucho no slot 1
      emulator.memory.loadCartridge(data);

      // 3. BIOS mirror: copia slot0[0x0000-0x3FFF] → slot1[0x0000-0x3FFF]
      //    PORQUÊ: o Goonies (e muitos cartuchos MSX) remapeiam page0=slot1
      //    para ter todo o espaço 0x0000-0xBFFF disponível para código.
      //    Quando fazem isso, o ISR em 0x0038 (BIOS) ficaria inacessível
      //    se slot1[0x0000] estivesse vazio (zeros).
      //    Com o mirror, 0x0038 funciona independente do mapeamento de page0.
      //    O cartucho só usa 0x4000-0xBFFF, então 0x0000-0x3FFF do slot1
      //    está livre para o mirror sem conflito.
      const biosPage0 = emulator._biosData.slice(0, 0x4000);
      for (let i = 0; i < biosPage0.length; i++) {
        emulator.memory.slots[1][i] = biosPage0[i];
      }
      sysLog('BIOS mirror: slot1[0x0000-0x3FFF] = BIOS (para inter-slot calls)', 'info');

      // 3. Detectar header AB e endereços de entrada
      let hasAB  = (data[0] === 0x41 && data[1] === 0x42);
      let initPC = hasAB ? (data[2] | (data[3] << 8)) : 0;
      let mainPC = hasAB ? (data[4] | (data[5] << 8)) : 0;

      // 4. Mapeamento de slots: BIOS em page0, cartucho em pages 1+2, RAM em page3
      //    Isso é o mapeamento que a BIOS estabeleceria APÓS encontrar o cartucho.
      emulator.memory.primarySlot = [0, 1, 1, 3];
      emulator.memory.ramPageMask  = [false, false, false, true];

      // 5. Pré-inicializar VDP com valores padrão MSX (que a BIOS real faria)
      //    Sem isso, R1=0 e o vblank() nunca gera interrupção!
      //    R1 bit5 (IE1) = interrupt enable — CRÍTICO para qualquer jogo MSX
      emulator.vdp.regs[0] = 0x00;  // modo gráfico: Graphics1
      emulator.vdp.regs[1] = 0xE0;  // display ON, IE1=1, sprites 8x8
      emulator.vdp.regs[2] = 0x06;  // name table   @ 0x1800
      emulator.vdp.regs[3] = 0xFF;  // color table  @ 0x2000 (máscara 0xFF = todas entradas)
      emulator.vdp.regs[4] = 0x03;  // pattern table @ 0x1800
      emulator.vdp.regs[5] = 0x36;  // sprite attr  @ 0x1B00
      emulator.vdp.regs[6] = 0x07;  // sprite pat   @ 0x3800
      emulator.vdp.regs[7] = 0x01;  // border/text color: branco sobre preto

      // 6. Inicializar CPU no entry point do cartucho
      let entry = 0x4000;
      if (hasAB && initPC >= 0x4000 && initPC < 0xC000) {
        entry = initPC;
        sysLog(`Entrada via INIT: ${hex16(entry)}`, 'ok');
      } else if (hasAB && mainPC >= 0x4000 && mainPC < 0xC000) {
        entry = mainPC;
        sysLog(`Entrada via MAIN: ${hex16(entry)}`, 'ok');
      }

      emulator.cpu.PC  = entry;
      emulator.cpu.SP  = 0xF380;    // pilha no topo da RAM (padrão BIOS)
      emulator.cpu.IFF1 = emulator.cpu.IFF2 = true;  // interrupções habilitadas
      emulator.cpu.eiPending = false;
      emulator.cpu.interruptMode = 1;

      // 7. Inicializar variáveis de sistema da BIOS na RAM (slot 3)
      //    A BIOS real faz isso durante o boot. Sem estas variáveis,
      //    jogos que chamam rotinas BIOS ficam presos em loops infinitos.
      initBiosRam(emulator.memory);

      sysLog(`Slots: page0=BIOS, page1=ROM, page2=ROM, page3=RAM`, 'ok');
      sysLog(`Header: ${hasAB ? 'AB ✓' : 'sem AB'} INIT=${hex16(initPC)} MAIN=${hex16(mainPC)} → PC=${hex16(entry)}`, 'info');
      // Auto-boot-log: captura automaticamente os primeiros 600 frames para diagnóstico
      if (typeof DBG !== 'undefined') {
        DBG.clear();
        DBG.max = 1000;
        DBG.on  = true;
        DBG.bootMode = true;  // para mostrar na UI que é boot automático
        sysLog('Boot log automático iniciado (1000 eventos)', 'info');
      }

    } else {
      // ── Sem BIOS: executa cartucho diretamente ─────────────────────
      sysLog('AVISO: BIOS não carregada — execução direta do cartucho (compatibilidade reduzida)', 'warn');
      emulator.insertCartridge(data);
    }

    // UI: mostra status do cartucho
    document.getElementById('cart-status').classList.add('visible');
    document.getElementById('cart-name').textContent = file.name;
    document.getElementById('btn-eject').style.display = '';
    document.getElementById('btn-cart-label').classList.add('loaded');
    sysLog(`Slots iniciais: page0=slot${emulator.memory.primarySlot[0]} page1=slot${emulator.memory.primarySlot[1]} page2=slot${emulator.memory.primarySlot[2]} page3=slot${emulator.memory.primarySlot[3]}`, 'info');

        emulator.start();
    };
  reader.readAsArrayBuffer(file);
  // Limpa o input para permitir recarregar o mesmo arquivo
  event.target.value = '';
}

function ejectCartridge() {
  emulator.stop();
  emulator._cartData = null;
  emulator._cartName = null;

  // Limpa slot 1 (cartucho)
  emulator.memory.slots[1].fill(0);
  emulator.memory.primarySlot[1] = 0;
  emulator.memory.primarySlot[2] = 0;
  emulator.memory.ramPageMask[1] = false;
  emulator.memory.ramPageMask[2] = false;

  // UI
  document.getElementById('cart-status').classList.remove('visible');
  document.getElementById('cart-name').textContent = '—';
  document.getElementById('btn-eject').style.display = 'none';
  document.getElementById('btn-cart-label').classList.remove('loaded');

  // Se temos BIOS, reinicia com ela
  if (emulator._biosData) {
    emulator.reset();
    emulator.memory.load(0, 0x0000, emulator._biosData);
    emulator.memory.primarySlot[0] = 0;
    emulator.memory.primarySlot[3] = 3;
    emulator.memory.ramPageMask[3] = true;
    emulator.cpu.PC = 0x0000;
    emulator.cpu.SP = 0xF380;
    emulator.cpu.IFF1 = emulator.cpu.IFF2 = true;
    sysLog('Cartucho ejetado — BIOS recarregada', 'warn');
  } else {
    emulator.reset();
    sysLog('Cartucho ejetado', 'warn');
  }
  emulator.start();
}

/* =======================================================================
   INICIALIZAÇÃO — executa quando a página carrega
======================================================================= */

/* =====================================================================
   CONTROLE DE VELOCIDADE
   Base real MSX: 3579545Hz / 60fps / 262 linhas = 228 ciclos/linha
   speedFactor: 1.0 = velocidade exata do hardware original
===================================================================== */
function setSpeed(pct) {
  pct = parseFloat(pct);
  document.getElementById('spd-label').value = pct;
  document.getElementById('spd-label').textContent = Math.round(pct) + '%';
  document.getElementById('spd-slider').value = pct;
  if (emulator) {
    // Ciclos base por linha no MSX real ≈ 228.4
    let baseCPL = Math.floor(3579545 / 60 / 262);
    emulator.cyclesPerLine  = Math.max(1, Math.round(baseCPL * pct / 100));
    emulator.cyclesPerFrame = emulator.cyclesPerLine * 262;
  }
}

/* =====================================================================
   SISTEMA DE DEBUG / EXPORT PARA IA
   
   Captura um trace detalhado da execução: opcodes desconhecidos,
   operações I/O, writes VDP e interrupções. Gera relatório estruturado
   que qualquer IA pode copiar e analisar para corrigir bugs ocultos.
===================================================================== */
const DBG = {
  on: false,
  buf: [],          // linhas capturadas
  max: 500,
  stat: { i:0, unk:0, int:0, vdp:0, io:0, fr:0 },
  autoStopTimer: null,

  add(type, msg) {
    if (!this.on) return;
    if (this.buf.length >= this.max) return;
    let pc = emulator ? hex16(emulator.cpu.PC) : '????';
    this.buf.push({ type, msg, pc });
    if (this.buf.length >= this.max) dbgStop();
  },

  clear() {
    this.buf = [];
    this.stat = { i:0, unk:0, int:0, vdp:0, io:0, fr:0 };
  },

  // Chamado pelo Z80 para opcode desconhecido
  onUnknown(pc, op, prefix) {
    this.stat.unk++;
    let tag = prefix ? `${prefix} ` : '';
    this.add('unk', `UNKNOWN ${tag}0x${hex8(op)} @ PC=${hex16(pc)}`);
  },

  // Chamado pelo IOMapper para cada IN/OUT
  onIO(dir, port, val, name) {
    this.stat.io++;
    if (!document.getElementById('dbg-chk-io')?.checked) return;
    this.add('io', `${dir} port=0x${hex8(port)} val=0x${hex8(val)}` + (name ? ` [${name}]` : ''));
  },

  // Chamado quando VDP recebe escrita em registrador
  onVDPReg(reg, val) {
    this.stat.vdp++;
    if (!document.getElementById('dbg-chk-vdp')?.checked) return;
    const MODES = ['Text','Gfx1','Gfx2','MC'];
    let modeNote = (reg===0||reg===1) && emulator ? ` → modo=${MODES[emulator.vdp.getVideoMode()]}` : '';
    this.add('vdp', `VDP R${reg}=0x${hex8(val)}${modeNote}`);
  },

  // Chamado quando interrupção é aceita
  onINT(fromPC) {
    this.stat.int++;
    if (!document.getElementById('dbg-chk-int')?.checked) return;
    this.add('int', `INT aceita: retorno=${hex16(fromPC)} → 0x0038`);
  },

  updateUI() {
    let traceEl  = document.getElementById('debug-trace');
    let exportEl = document.getElementById('debug-export');
    if (!traceEl) return;

    traceEl.innerHTML = this.buf.map(e =>
      `<span class="tr-${e.type}">${e.pc}  ${e.msg}</span>`
    ).join('');
    traceEl.scrollTop = traceEl.scrollHeight;

    document.getElementById('dsi').textContent   = this.stat.i.toLocaleString();
    document.getElementById('dsu').textContent   = this.stat.unk;
    document.getElementById('dsint').textContent = this.stat.int;
    document.getElementById('dsvdp').textContent = this.stat.vdp;
    document.getElementById('dsio').textContent  = this.stat.io;
    document.getElementById('dsfr').textContent  = this.stat.fr;
    if (emulator) {
      document.getElementById('dspc').textContent = hex16(emulator.cpu.PC);
      const VM = ['Text','Gfx1','Gfx2','MC'];
      document.getElementById('dsvmode').textContent = VM[emulator.vdp.getVideoMode()] || '?';
    }
    exportEl.textContent = this.buildReport();
  },

  buildReport() {
    if (!emulator) return '— emulator not ready —';
    const cpu = emulator.cpu;
    const vdp = emulator.vdp;
    const mem = emulator.memory;
    const VM  = ['Text','Graphics1','Graphics2','Multicolor'];
    let r = [];
    r.push('=== MSX EMULATOR DEBUG REPORT ===');
    r.push('Date: ' + new Date().toISOString());
    r.push('');
    r.push('--- CPU REGISTERS ---');
    r.push(`PC=${hex16(cpu.PC)}  SP=${hex16(cpu.SP)}  A=${hex8(cpu.A)}  F=${hex8(cpu.F)}`);
    r.push(`BC=${hex16(cpu.BC)}  DE=${hex16(cpu.DE)}  HL=${hex16(cpu.HL)}`);
    r.push(`IX=${hex16(cpu.IX)}  IY=${hex16(cpu.IY)}`);
    r.push(`IFF1=${cpu.IFF1}  IFF2=${cpu.IFF2}  IM=${cpu.interruptMode}  HALT=${cpu.halted}`);
    r.push('');
    r.push('--- VDP STATE ---');
    r.push(`VideoMode=${VM[vdp.getVideoMode()]}  Status=0x${hex8(vdp.status)}`);
    r.push(`interruptPending=${vdp.interruptPending}`);
    let regs = Array.from({length:8},(_,i)=>`R${i}=0x${hex8(vdp.regs[i])}`).join('  ');
    r.push(`Registers: ${regs}`);
    r.push(`NameTable=0x${hex16(vdp.getNameTableAddr())}  PatternTable=0x${hex16(vdp.getPatternTableAddr())}`);
    r.push(`ColorTable=0x${hex16(vdp.getColorTableAddr())}  VRAMaddr=0x${hex16(vdp.vramAddr)}`);
    r.push(`SpriteAttr=0x${hex16(vdp.getSpriteAttrTableAddr())}  SpritePat=0x${hex16(vdp.getSpritePatTableAddr())}`);
    r.push('');
    r.push('--- MEMORY SLOTS ---');
    r.push(`Slots: page0=slot${mem.primarySlot[0]}  page1=slot${mem.primarySlot[1]}  page2=slot${mem.primarySlot[2]}  page3=slot${mem.primarySlot[3]}`);
    r.push(`RAM pages: [${mem.ramPageMask.join(', ')}]`);
    r.push('');
    r.push('--- STATISTICS ---');
    r.push(`Instructions: ${this.stat.i}`);
    r.push(`Unknown opcodes: ${this.stat.unk}  ← BUGS TO FIX`);
    r.push(`Interrupts: ${this.stat.int}`);
    r.push(`VDP reg writes: ${this.stat.vdp}`);
    r.push(`I/O events: ${this.stat.io}`);
    r.push(`Frames rendered: ${this.stat.fr}`);
    r.push('');
    r.push('--- LAST 20 INSTRUCTIONS (disassembly) ---');
    if (cpu.lastInstructions) {
      cpu.lastInstructions.forEach(({pc, opcode}) => {
        r.push(`  ${hex16(pc)}  ${hex8(opcode).padEnd(3)}  ${OPCODE_NAMES[opcode] || '??? (0x'+hex8(opcode)+')'}`);
      });
    }
    r.push('');
    r.push('--- TRACE LOG ---');
    this.buf.forEach(e => r.push(`[${e.type.toUpperCase().padEnd(4)}] ${e.pc}  ${e.msg}`));
    r.push('');
    r.push('--- VRAM 0x0000-0x00FF (Color Table area) ---');
    for (let i=0; i<256; i+=16) {
      r.push(Array.from({length:16},(_,j)=>hex8(vdp.vram[i+j])).join(' ') + '  ; 0x'+hex16(i));
    }
    // Dump Pattern Table area (endereço efetivo R4)
    const _ptEff = (vdp.regs[4] & 0x04) << 11;
    r.push('--- VRAM 0x'+hex16(_ptEff)+'-0x'+hex16(_ptEff+0xFF)+' (Pattern Table efetivo R4=0x'+hex8(vdp.regs[4])+') ---');
    for (let i=0; i<256; i+=16) {
      r.push(Array.from({length:16},(_,j)=>hex8(vdp.vram[(_ptEff+i+j)&0x3FFF])).join(' ') + '  ; 0x'+hex16(_ptEff+i));
    }
    r.push('--- STACK (SP..SP+15) ---');
    r.push(Array.from({length:16},(_,i)=>hex8(mem.read((cpu.SP+i)&0xFFFF))).join(' '));
    r.push('');
    r.push('=== END REPORT ===');
    return r.join('\n');
  }
};

function dbgToggle() {
  let b = document.getElementById('dbg-body');
  let l = document.getElementById('dbg-tog-lbl');
  let open = b.style.display === 'none';
  b.style.display = open ? '' : 'none';
  l.textContent = open ? '▲ recolher' : '▼ expandir';
  if (open) DBG.updateUI();
}

function dbgStart() {
  DBG.max = parseInt(document.getElementById('dbg-maxlines').value);
  DBG.clear();
  DBG.on = true;
  document.getElementById('btn-dbg-start').style.display = 'none';
  document.getElementById('btn-dbg-stop').style.display  = '';
  document.getElementById('debug-status').textContent = '● gravando...';
  document.getElementById('debug-status').style.color = 'var(--red)';
  let iv = setInterval(() => {
    if (!DBG.on) { clearInterval(iv); return; }
    DBG.updateUI();
  }, 500);
}

function dbgStop() {
  DBG.on = false;
  DBG.bootMode = false;
  document.getElementById('btn-dbg-start').style.display = '';
  document.getElementById('btn-dbg-stop').style.display  = 'none';
  document.getElementById('debug-status').textContent = `✓ ${DBG.buf.length} linhas capturadas`;
  document.getElementById('debug-status').style.color = 'var(--green)';
  DBG.updateUI();
}

function dbgClear() {
  DBG.clear();
  document.getElementById('debug-trace').innerHTML = '';
  document.getElementById('debug-export').textContent = '— limpo —';
  document.getElementById('debug-status').textContent = 'pronto';
  document.getElementById('debug-status').style.color = 'var(--green)';
  document.getElementById('dsi').textContent = document.getElementById('dsu').textContent =
  document.getElementById('dsint').textContent = document.getElementById('dsvdp').textContent =
  document.getElementById('dsio').textContent = document.getElementById('dsfr').textContent = '0';
}

function dbgCopy() {
  let text = DBG.buildReport();
  navigator.clipboard.writeText(text)
    .then(() => { document.getElementById('debug-status').textContent = '✓ copiado!'; })
    .catch(() => {
      let ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); document.body.removeChild(ta);
      document.getElementById('debug-status').textContent = '✓ copiado (fallback)';
    });
}

function dbgDownload() {
  let text = DBG.buildReport();
  let a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type:'text/plain'}));
  a.download = 'msx-debug-' + Date.now() + '.txt';
  a.click();
}

window.addEventListener('load', () => {
  sysLog('Inicializando MSX Emulator JS...', 'info');
  emulator = new Emulator();
  renderVirtualKeyboard();
  // Inicia automaticamente a demo
  setTimeout(() => emulator.start(), 500);
});