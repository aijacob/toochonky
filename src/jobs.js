// Picture work goes through here. With no pool it runs in place; Node and the browser add workers.
import { encodeInk, encodePicture, estimatePicture, studyPicture } from './raster/picture.js';

export const table = { study: studyPicture, picture: encodePicture, guess: estimatePicture, ink: async (src, p) => encodeInk(src, p) };
export const jobs = { run: (name, src, p) => table[name](src, p), size: 1 };
