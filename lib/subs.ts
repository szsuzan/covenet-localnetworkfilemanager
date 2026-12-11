import fs from "node:fs";
import path from "node:path";

export type SubFile = {
  name: string;
  label: string;
  lang: string;
  default: boolean;
};

const MAX_SUB_BYTES = 2 * 1024 * 1024;

const LANG_NAMES: Record<string, string> = {
  en: "English",
  ne: "Nepali",
  hi: "Hindi",
  es: "Spanish",
  fr: "French",
  de: "German",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
  ar: "Arabic",
  ru: "Russian",
  pt: "Portuguese",
  it: "Italian",
};

const ISO3: Record<string, string> = {
  eng: "en",
  nep: "ne",
  hin: "hi",
  spa: "es",
  fra: "fr",
  fre: "fr",
  deu: "de",
  ger: "de",
  jpn: "ja",
  kor: "ko",
  zho: "zh",
  chi: "zh",
  ara: "ar",
  rus: "ru",
  por: "pt",
  ita: "it",
};

function trackInfo(name: string, base: string): { lang: string; label: string } {
  const token = name
    .slice(base.length + 1)
    .replace(/\.(srt|vtt)$/i, "")
    .split(".")[0]
    .toLowerCase();
  const lang = ISO3[token] || (token.length === 2 ? token : "und");
  if (!token) return { lang: "und", label: "Subtitles" };
  return { lang, label: LANG_NAMES[lang] || token.toUpperCase() };
}

/** `.srt` / `.vtt` files sitting next to a video, e.g. movie.en.srt. */
export async function sidecarSubs(videoAbs: string): Promise<SubFile[]> {
  const dir = path.dirname(videoAbs);
  const base = path.basename(videoAbs).replace(/\.[^.]+$/, "");
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return [];
  }

  const tracks: SubFile[] = [];
  for (const name of names) {
    if (!/\.(srt|vtt)$/i.test(name)) continue;
    if (name !== `${base}.srt` && name !== `${base}.vtt` && !name.startsWith(`${base}.`)) {
      continue;
    }
    const { lang, label } = trackInfo(name, base);
    tracks.push({ name, label, lang, default: false });
  }
  tracks.sort((a, b) => a.name.localeCompare(b.name));
  if (tracks.length > 0) {
    const plain = tracks.find((track) => track.name === `${base}.srt` || track.name === `${base}.vtt`);
    const english = tracks.find((track) => track.lang === "en");
    (plain || english || tracks[0]).default = true;
  }
  return tracks;
}

/** Read a sidecar and return WebVTT (converting SubRip on the fly). */
export async function readSubtitle(abs: string): Promise<string | null> {
  const stat = await fs.promises.stat(abs).catch(() => null);
  if (!stat?.isFile() || stat.size > MAX_SUB_BYTES) return null;

  let text = await fs.promises.readFile(abs, "utf8").catch(() => null);
  if (text === null) return null;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  if (/\.vtt$/i.test(abs)) {
    return /^WEBVTT/.test(text) ? text : `WEBVTT\n\n${text}`;
  }
  return `WEBVTT\n\n${text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")}`;
}
