// Draws the café table away from the bot's own thread, so voice keeps being counted and replies don't
// wait. One message in (Job), one out: { image } or { error }.

import { readFileSync } from "node:fs";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { png } from "./scarf.ts";
import { type Box, cloudOf, HEIGHT, paint, placeLabels, type Ring, WIDTH } from "./table.ts";

export interface Job {
  week: string;
  title: string;
  guests: { name: string; hours: string; rings: Ring[] }[];
}

const INK = "#4a2d22";
const LABEL = 40;
const TITLE = 62;
const font = (file: string) => new Uint8Array(readFileSync(new URL(`./fonts/${file}`, import.meta.url)));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function drawTable(job: Job): Promise<Uint8Array> {
  await initWasm(readFileSync(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")))).catch((err: unknown) => {
    if (!/already/i.test(String(err))) throw err;
  });
  const options = { font: { fontBuffers: [font("Geist-Medium.ttf"), font("BricolageGrotesque-ExtraBold.ttf")], defaultFontFamily: "Geist" } };
  const text = (x: number, y: number, size: number, family: string, s: string) => `<text x="${x}" y="${y}" font-size="${size}" font-family="${family}" fill="${INK}" xml:space="preserve">${esc(s)}</text>`;
  const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">${body}</svg>`;
  const widthOf = (size: number, family: string, s: string) => {
    const box = new Resvg(svg(text(0, 200, size, family, s)), options).getBBox();
    return box ? Math.ceil(box.x + box.width) : 0;
  };

  const rgb = paint(job.week, job.guests.flatMap((g) => g.rings));
  const said = job.guests.map((g) => `${g.name}  ${g.hours}`);
  const sizes = said.map((s) => ({ w: widthOf(LABEL, "Geist", s) + 28, h: LABEL + 18 }));
  const title: Box = { x: 40, y: 30, w: widthOf(TITLE, "Bricolage Grotesque", job.title) + 44, h: TITLE + 34 };
  const boxes = placeLabels(job.guests.map((g) => cloudOf(g.rings)), sizes, [title]);
  const over = new Resvg(
    svg(
      text(62, 30 + TITLE + 4, TITLE, "Bricolage Grotesque", job.title) +
        boxes.map((b, n) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" fill="#f3e9d6" fill-opacity="0.88"/>${text(b.x + 14, b.y + LABEL + 1, LABEL, "Geist", said[n] as string)}`).join(""),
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

declare const self: { onmessage: ((e: { data: Job }) => void) | null; postMessage(m: unknown): void };
if (!Bun.isMainThread)
  self.onmessage = async (e) => {
    try {
      self.postMessage({ image: await drawTable(e.data) });
    } catch (err) {
      self.postMessage({ error: (err as Error).message });
    }
  };
