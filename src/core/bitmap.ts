/** Minimal RGB raster with a 3×5 pixel font, used for preview images. */
import { PNG } from "pngjs";

export type RGB = readonly [number, number, number];

// 3×5 glyphs, rows top to bottom.
const GLYPH_ROWS: Record<string, string[]> = {
  "0": ["###","#.#","#.#","#.#","###"],
  "1": [".#.","##.",".#.",".#.","###"],
  "2": ["###","..#","###","#..","###"],
  "3": ["###","..#","###","..#","###"],
  "4": ["#.#","#.#","###","..#","..#"],
  "5": ["###","#..","###","..#","###"],
  "6": ["###","#..","###","#.#","###"],
  "7": ["###","..#","..#","..#","..#"],
  "8": ["###","#.#","###","#.#","###"],
  "9": ["###","#.#","###","..#","###"],
  "A": [".#.","#.#","###","#.#","#.#"],
  "B": ["##.","#.#","##.","#.#","##."],
  "C": [".##","#..","#..","#..",".##"],
  "D": ["##.","#.#","#.#","#.#","##."],
  "E": ["###","#..","##.","#..","###"],
  "F": ["###","#..","##.","#..","#.."],
  "G": [".##","#..","#.#","#.#",".##"],
  "H": ["#.#","#.#","###","#.#","#.#"],
  "I": ["###",".#.",".#.",".#.","###"],
  "J": ["..#","..#","..#","#.#",".#."],
  "K": ["#.#","#.#","##.","#.#","#.#"],
  "L": ["#..","#..","#..","#..","###"],
  "M": ["#.#","###","###","#.#","#.#"],
  "N": ["##.","#.#","#.#","#.#","#.#"],
  "O": [".#.","#.#","#.#","#.#",".#."],
  "P": ["##.","#.#","##.","#..","#.."],
  "Q": [".#.","#.#","#.#","##.",".##"],
  "R": ["##.","#.#","##.","#.#","#.#"],
  "S": [".##","#..",".#.","..#","##."],
  "T": ["###",".#.",".#.",".#.",".#."],
  "U": ["#.#","#.#","#.#","#.#","###"],
  "V": ["#.#","#.#","#.#","#.#",".#."],
  "W": ["#.#","#.#","###","###","#.#"],
  "X": ["#.#","#.#",".#.","#.#","#.#"],
  "Y": ["#.#","#.#",".#.",".#.",".#."],
  "Z": ["###","..#",".#.","#..","###"],
  ".": ["...","...","...","...",".#."],
  ",": ["...","...","...",".#.","#.."],
  ":": ["...",".#.","...",".#.","..."],
  "-": ["...","...","###","...","..."],
  "+": ["...",".#.","###",".#.","..."],
  "/": ["..#","..#",".#.","#..","#.."],
  "%": ["#.#","..#",".#.","#..","#.#"],
  "(": [".#.","#..","#..","#..",".#."],
  ")": [".#.","..#","..#","..#",".#."],
  ">": ["#..",".#.","..#",".#.","#.."],
  "<": ["..#",".#.","#..",".#.","..#"],
  "#": ["#.#","###","#.#","###","#.#"],
  "=": ["...","###","...","###","..."],
  "_": ["...","...","...","...","###"],
  "·": ["...","...",".#.","...","..."],
  "?": ["##.","..#",".#.","...",".#."],
  "!": [".#.",".#.",".#.","...",".#."],
  "[": ["##.","#..","#..","#..","##."],
  "]": [".##","..#","..#","..#",".##"],
  "×": ["...","#.#",".#.","#.#","..."],
  "'": [".#.",".#.","...","...","..."],
  "–": ["...","...","###","...","..."],
  "→": ["...","..#","###","..#","..."],
};
const GLYPHS: Record<string, string> = Object.fromEntries(Object.entries(GLYPH_ROWS).map(([k, v]) => [k, v.join("")]));

export class Bitmap {
  readonly width: number;
  readonly height: number;
  readonly data: Buffer;

  constructor(width: number, height: number, bg: RGB) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4);
    this.fillRect(0, 0, width, height, bg);
  }

  set(x: number, y: number, c: RGB, alpha = 1): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    const d = this.data;
    if (alpha >= 1) {
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
    } else {
      d[i] = Math.round(d[i] * (1 - alpha) + c[0] * alpha);
      d[i + 1] = Math.round(d[i + 1] * (1 - alpha) + c[1] * alpha);
      d[i + 2] = Math.round(d[i + 2] * (1 - alpha) + c[2] * alpha);
    }
    d[i + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, c: RGB, alpha = 1): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.set(xx, yy, c, alpha);
  }

  vline(x: number, y0: number, y1: number, c: RGB, alpha = 1): void {
    const a = Math.round(Math.min(y0, y1));
    const b = Math.round(Math.max(y0, y1));
    for (let y = a; y <= b; y++) this.set(x, y, c, alpha);
  }

  hline(x0: number, x1: number, y: number, c: RGB, alpha = 1): void {
    for (let x = Math.round(x0); x <= Math.round(x1); x++) this.set(x, y, c, alpha);
  }

  /** Line from (x0,y0) to (x1,y1). */
  line(x0: number, y0: number, x1: number, y1: number, c: RGB, alpha = 1): void {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= steps; i++) this.set(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, c, alpha);
  }

  text(s: string, x: number, y: number, scale: number, c: RGB): void {
    let cx = Math.round(x);
    for (const ch of s.toUpperCase()) {
      const g = GLYPHS[ch];
      if (g) {
        for (let r = 0; r < 5; r++) {
          for (let k = 0; k < 3; k++) if (g[r * 3 + k] === "#") this.fillRect(cx + k * scale, y + r * scale, scale, scale, c);
        }
      }
      cx += 4 * scale;
    }
  }

  /** Text on a dark backing box (labels over plots). */
  label(s: string, x: number, y: number, scale: number, c: RGB, bg: RGB): void {
    this.fillRect(x - scale, y - scale, Bitmap.textWidth(s, scale) + 2 * scale, 7 * scale, bg, 0.85);
    this.text(s, x, y, scale, c);
  }

  static textWidth(s: string, scale: number): number {
    return Math.max(0, [...s].length * 4 * scale - scale);
  }

  toPNG(): Buffer {
    const png = new PNG({ width: this.width, height: this.height });
    this.data.copy(png.data);
    return PNG.sync.write(png);
  }
}
