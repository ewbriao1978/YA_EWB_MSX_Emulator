# MSX 1.0 Emulator — Educacional em JavaScript

Emulador do computador MSX desenvolvido para fins didáticos.  
Escrito em JavaScript puro, sem frameworks ou dependências externas.

## Estrutura do Projeto

```
msx-emulator/
├── index.html          — Interface HTML + carrega os módulos
├── css/
│   └── style.css       — Todo o CSS da interface
├── js/
│   ├── memory.js       — Gerenciamento de memória e slots
│   ├── z80.js          — CPU Zilog Z80 completa
│   ├── vdp.js          — VDP TMS9918 (gráficos)
│   ├── psg.js          — PSG AY-3-8910 (áudio)
│   ├── io.js           — Mapeamento de portas I/O
│   └── emulator.js     — Loop principal + demos
└── README.md
```

## Como Usar

Abrir `index.html` num servidor local (ou browser moderno com CORS desabilitado).

```bash
# Python
python3 -m http.server 8080

# Node
npx serve .
```

## Arquitetura

```
┌─────────────────────────────────────────┐
│              Emulator                   │  Loop principal
│  ┌───────┐  ┌───────┐  ┌───────────┐  │
│  │  Z80  │  │  VDP  │  │    PSG    │  │  CPU + Vídeo + Áudio
│  └───┬───┘  └───┬───┘  └─────┬─────┘  │
│      │          │             │        │
│  ┌───┴──────────┴─────────────┴─────┐  │
│  │            IOMapper               │  │  Portas I/O
│  └────────────────┬──────────────────┘  │
│  ┌────────────────┴──────────────────┐  │
│  │              Memory               │  │  4 slots × 64KB
│  └───────────────────────────────────┘  │
└─────────────────────────────────────────┘
```

## Módulos

### `memory.js` — Gerenciamento de Memória
- 4 slots de 64KB: BIOS (slot 0), Cartucho (slot 1), RAM (slot 3)
- Mapeamento via porta `0xA8` (PPI Port A)
- Leitura/escrita com proteção de RAM

### `z80.js` — CPU Zilog Z80
- Conjunto completo de instruções Z80
- Modos de interrupção 0, 1 e 2
- Prefixos `CB`, `DD`, `ED`, `FD`
- Delay de `EI` (1 instrução)

### `vdp.js` — TMS9918 Video Display Processor
- Modo Gráfico I (Graphics1) — 32×24 tiles, 16 cores
- Modo Gráfico II (Graphics2) — cor por linha de pixel
- Modo Texto — 40×24 caracteres
- Sprites 8×8 e 16×16 com ECM
- Renderização via Canvas 2D

### `psg.js` — AY-3-8910 Sound Generator
- 3 canais de tom + ruído + envelope
- Via Web Audio API (AudioWorklet ou ScriptProcessor)

### `io.js` — IOMapper
- `0x98/0x99` → VDP dados/controle
- `0xA0/0xA1` → PSG seleção/escrita
- `0xA8` → Primary Slot Register
- `0xAA` → Teclado (PPI Port C)

### `emulator.js` — Loop Principal
- `Emulator.start()` / `stop()` / `reset()`
- Carregamento de BIOS e cartuchos ROM
- Demos em código de máquina Z80
- Painel de debug com trace log

## Referências

- [MSX Technical Handbook](https://konamiman.github.io/MSX2-Technical-Handbook/)
- [Z80 CPU User Manual](http://www.zilog.com/docs/z80/um0080.pdf)
- [TMS9918 Datasheet](https://www.cs.columbia.edu/~sedwards/papers/TMS9918.pdf)
- [openMSX Emulator](https://openmsx.org/) — referência de comportamento
