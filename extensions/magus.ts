import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Rgb = readonly [number, number, number];

const LETTERS: Record<string, string[]> = {
  M: [
    "███╗   ███╗",
    "████╗ ████║",
    "██╔████╔██║",
    "██║╚██╔╝██║",
    "██║ ╚═╝ ██║",
    "╚═╝     ╚═╝",
  ],
  A: [
    " █████╗ ",
    "██╔══██╗",
    "███████║",
    "██╔══██║",
    "██║  ██║",
    "╚═╝  ╚═╝",
  ],
  G: [
    " ██████╗ ",
    "██╔════╝ ",
    "██║  ███╗",
    "██║   ██║",
    "╚██████╔╝",
    " ╚═════╝ ",
  ],
  U: [
    "██╗   ██╗",
    "██║   ██║",
    "██║   ██║",
    "██║   ██║",
    "╚██████╔╝",
    " ╚═════╝ ",
  ],
  S: [
    "███████╗",
    "██╔════╝",
    "███████╗",
    "╚════██║",
    "███████║",
    "╚══════╝",
  ],
};

const GRAD: Rgb[] = [
  [34, 211, 238],
  [99, 102, 241],
  [168, 85, 247],
  [232, 121, 249],
  [244, 114, 182],
  [251, 191, 36],
];

const ARK: Rgb[] = [
  [103, 232, 249],
  [251, 191, 36],
  [244, 114, 182],
  [196, 181, 253],
  [168, 85, 247],
];

const STARS: [number, number, string][] = [
  [6, 0, "✦"], [24, 0, "·"], [40, 0, "✧"],
  [0, 2, "✧"], [0, 4, "·"],
  [48, 2, "✦"], [50, 4, "⋆"], [49, 6, "·"],
  [10, 7, "⋆"], [27, 7, "✦"], [43, 7, "✧"],
];

const PAD_L = 2;
const PAD_R = 4;

function lerp(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function gradAt(t: number): Rgb {
  const clamped = Math.min(Math.max(t, 0), 1) * (GRAD.length - 1);
  const i = Math.min(Math.floor(clamped), GRAD.length - 2);
  return lerp(GRAD[i], GRAD[i + 1], clamped - i);
}

function rgbTo256([r, g, b]: Rgb): number {
  if (r === g && g === b) return 232 + Math.round((r / 255) * 23);
  const q = (v: number) => Math.round((v / 255) * 5);
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

export type ColorMode = "truecolor" | "256" | "plain";

function paint(text: string, rgb: Rgb, mode: ColorMode): string {
  if (mode === "plain") return text;
  if (mode === "256") return `\x1b[38;5;${rgbTo256(rgb)}m${text}\x1b[0m`;
  return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m${text}\x1b[0m`;
}

export function renderBanner(mode: ColorMode = "truecolor"): string[] {
  const art: string[] = Array(6).fill("");
  for (const ch of "MAGUS") {
    const glyph = LETTERS[ch];
    for (let y = 0; y < 6; y++) art[y] += glyph[y];
  }
  const w = Math.max(...art.map((r) => r.length));
  const width = w + PAD_L + PAD_R;
  const grid: string[][] = Array.from({ length: 8 }, () => Array(width).fill(" "));

  for (let y = 0; y < 6; y++) {
    for (let x = 0; x < art[y].length; x++) {
      grid[y + 1][x + PAD_L] = art[y][x];
    }
  }

  const starColors = new Map<string, Rgb>();
  STARS.forEach(([sx, sy, sch], i) => {
    if (sx < width && sy < 8) {
      grid[sy][sx] = sch;
      starColors.set(`${sx},${sy}`, ARK[i % ARK.length]);
    }
  });

  return grid.map((row, y) => {
    let line = "";
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === " ") {
        line += " ";
      } else if (starColors.has(`${x},${y}`)) {
        line += paint(ch, starColors.get(`${x},${y}`)!, mode);
      } else {
        const t = 0.68 * ((x - PAD_L) / (w - 1)) + 0.32 * ((y - 1) / 5);
        line += paint(ch, gradAt(t), mode);
      }
    }
    return line.trimEnd();
  });
}

function detectMode(): ColorMode {
  if (process.env.NO_COLOR) return "plain";
  return /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? "") ? "truecolor" : "256";
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const mode = detectMode();
    ctx.ui.setHeader(() => {
      const lines = renderBanner(mode);
      return {
        render: () => lines,
        invalidate() {},
      };
    });
  });
}
