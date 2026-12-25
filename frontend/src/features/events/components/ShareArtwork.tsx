/** What every shared picture has in common, drawn by satori: the Wat2Do mark and the brand's doodles. */

/*
 * The recoloured cover logo draws the Wat2Do wordmark centred in a 1080 square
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

const DOODLE_COLUMNS = 7;

/**
 * A tilted field of the category doodles, as the carousel covers and the app's
 * drawers have, filling a space of this size. It is one image: satori masks
 * every element by itself, and dozens of them take longer than all the rest.
 */
export function ShareDoodles({ icons, opacity, width, height }: { icons: string[]; opacity: number; width: number; height: number }) {
  // Wide enough that no corner is bare once the field is tilted.
  const cell = Math.round((width * 1.45) / DOODLE_COLUMNS);
  const size = Math.round(cell / 2);
  const field = icons.map((icon, index) => {
    const x = (index % DOODLE_COLUMNS) * cell + (cell - size) / 2 - width * 0.22;
    const y = Math.floor(index / DOODLE_COLUMNS) * cell + (cell - size) / 2 - width * 0.06;
    return atob(icon.split(",")[1]).replace(/ width="\d+" height="\d+"/, ` x="${x}" y="${y}" width="${size}" height="${size}" overflow="visible"`);
  }).join("");
  const src = `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g transform="rotate(-9 ${width / 2} ${height / 2})">${field}</g></svg>`)}`;
  return <img src={src} alt="" width={width} height={height} style={{ position: "absolute", left: 0, top: 0, width, height, opacity }} />;
}
