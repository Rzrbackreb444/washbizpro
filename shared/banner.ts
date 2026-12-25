/** Ad Studio document model and the text layout shared by preview and export. */

export const BANNER_SIZES = {
  horizontal: { width: 1200, height: 300, name: "Web banner (1200x300)" },
  vertical: { width: 300, height: 600, name: "Skyscraper (300x600)" },
  square: { width: 500, height: 500, name: "Square (500x500)" },
  post: { width: 1080, height: 1080, name: "Social post (1080x1080)" },
  story: { width: 1080, height: 1920, name: "Story or reel cover (1080x1920)" },
  flyer: { width: 1275, height: 1650, name: "Letter flyer (8.5x11 at 150 dpi)" },
} as const;

export type BannerSize = keyof typeof BANNER_SIZES;

export interface BannerElement {
  id: string;
  type: "text" | "logo" | "shape" | "qr";
  x: number;
  y: number;
  width: number;
  height: number;
  /** Text, image data URL, or the QR code's link. */
  content: string;
  fontSize?: number;
  color?: string;
  fontFamily?: string;
  bold?: boolean;
  align?: "left" | "center" | "right";
  zIndex: number;
  isLocked: boolean;
}

export interface BannerDesign {
  id: string;
  width: number;
  height: number;
  bgColor: string;
  elements: BannerElement[];
  template: BannerSize;
}

export const nextZ = (elements: Array<{ zIndex: number }>) => elements.reduce((top, e) => Math.max(top, e.zIndex), -1) + 1;

/** Wrap to `width`, keeping the writer's own line breaks. A word too long for a line stays whole. */
export function layoutText(text: string, width: number, measure: (s: string) => number): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && measure(next) > width) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
    return lines;
  });
}
