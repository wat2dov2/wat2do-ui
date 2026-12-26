/*
 * The Wat2Do mark on a school's link preview, drawn by satori. The recoloured cover logo draws the Wat2Do wordmark centred in a 1080 square
 * filled with the school's primary colour, which is also what it is drawn on,
 * so only the wordmark reads. Its ink spans x 195-885 and y 297-783 of that
 * square; the box is the ink's own, so the mark lines up with what is beside it.
 */
const LOGO_SQUARE = 1080;
const INK = { left: 195, top: 297, width: 690, height: 486 };

export function ShareWordmark({ src, width }: { src: string; width: number }) {
  const scale = width / INK.width;
  const square = Math.round(LOGO_SQUARE * scale);
  return (
    <div style={{ display: "flex", position: "relative", flexShrink: 0, width, height: Math.round(INK.height * scale), overflow: "hidden" }}>
      <img
        src={src}
        alt=""
        width={square}
        height={square}
        style={{ position: "absolute", left: -Math.round(INK.left * scale), top: -Math.round(INK.top * scale), width: square, height: square }}
      />
    </div>
  );
}
