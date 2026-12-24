// Draws the café table in a process of its own (`bun bot/drawTable.ts`): a Job as JSON in, a PNG out.
// So voice keeps being counted and replies don't wait, and its memory goes when it does: in a Worker
// the bot grew with every drawing, to 206 of its 256 MB after six (measured 2026-12-24).

import { readFileSync } from "node:fs";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { png } from "./scarf.ts";
import { type Box, cloudOf, DRINKS, HEIGHT, paint, placeLabels, type Ring, WIDTH } from "./table.ts";

export interface Job {
  week: string;
  title: string;
  guests: { name: string; hours: string; rings: Ring[] }[];
}

const INK = "#4a2d22";
const LABEL = 40;
const TITLE = 62;
/** Handwriting, as a waiter writes on a paper tablecloth; its stacked Vietnamese marks stay apart. */
const FONT = "Playpen Sans";
/** Room for the little cup mark before a name, in the colour of their rings. */
const DOT = 42;
const font = (file: string) => new Uint8Array(readFileSync(new URL(`./fonts/${file}`, import.meta.url)));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function drawTable(job: Job): Promise<Uint8Array> {
  await initWasm(readFileSync(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")))).catch((err: unknown) => {
    if (!/already/i.test(String(err))) throw err;
  });
  const options = { font: { fontBuffers: [font("PlaypenSans-SemiBold.ttf")], defaultFontFamily: FONT } };
  const text = (x: number, y: number, size: number, family: string, s: string, ink = INK) => `<text x="${x}" y="${y}" font-size="${size}" font-family="${family}" fill="${ink}" xml:space="preserve">${esc(s)}</text>`;
  const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">${body}</svg>`;
  const widthOf = (size: number, family: string, s: string) => {
    const box = new Resvg(svg(text(0, 200, size, family, s)), options).getBBox();
    return box ? Math.ceil(box.x + box.width) : 0;
  };

  const rgb = paint(job.week, job.guests.flatMap((g) => g.rings));
  const inkOf = (n: number) => (DRINKS[job.guests[n]?.rings[0]?.drink ?? 0] ?? DRINKS[0]).ink;
  const said = job.guests.map((g) => `${g.name}  ${g.hours}`);
  const sizes = said.map((s) => ({ w: widthOf(LABEL, FONT, s) + 28 + DOT, h: LABEL + 18 }));
  const title: Box = { x: 40, y: 30, w: widthOf(TITLE, FONT, job.title) + 44, h: TITLE + 34 };
  const boxes = placeLabels(job.guests.map((g) => cloudOf(g.rings)), sizes, [title]);
  const over = new Resvg(
    svg(
      text(62, 30 + TITLE + 4, TITLE, FONT, job.title) +
        boxes.map((b, n) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" fill="#f7efdf" fill-opacity="0.94"/><circle cx="${b.x + 32}" cy="${b.y + b.h / 2}" r="13" fill="none" stroke="${inkOf(n)}" stroke-width="7"/>${text(b.x + 14 + DOT, b.y + LABEL + 1, LABEL, FONT, said[n] as string, inkOf(n))}`).join(""),
    ),
    options,
  ).render();
  const ink = over.pixels; // RGBA, colours already multiplied by their alpha
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const a = ink[i * 4 + 3] as number;
    if (a === 0) continue;
    for (let n = 0; n < 3; n++) rgb[i * 3 + n] = Math.min(255, (ink[i * 4 + n] as number) + ((rgb[i * 3 + n] as number) * (255 - a)) / 255);
  }
  over.free();
  return png(WIDTH, HEIGHT, rgb);
}

if (import.meta.main) {
  const job = (await Bun.stdin.json()) as Job;
  await Bun.write(Bun.stdout, await drawTable(job));
}
