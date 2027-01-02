/** McMaster University's main campus world, built from OpenStreetMap by `scripts/campus-worlds/build-campus-world.mjs --school mcmaster`. */
export const worldUrl = new URL("../../assets/campus-worlds/mcmaster.json", import.meta.url).href;
/** The same campus as a small picture, drawn from it by `scripts/campus-worlds/build-campus-pictures.mjs`. */
export const pictureUrl = new URL("../../assets/campus-pictures/mcmaster.json", import.meta.url).href;
