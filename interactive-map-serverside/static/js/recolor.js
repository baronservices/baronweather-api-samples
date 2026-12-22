// Turn a grayscale image from the API into a colored one.
//
// With grayscale=1, the API returns an image in which each pixel is an index,
// 0 to 255, into the color table of the product. To change the colors, look up
// each index in a different table. No new request is necessary.
//
// Do this at the original image size. A scaled index image contains averages
// of neighbor indexes, and those are wrong data.

/** Read the index of every pixel in a grayscale PNG. */
export async function decodeIndexes(blob) {
  // These options stop the browser from changing the pixel values.
  const image = await createImageBitmap(blob, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const { width, height } = image;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  image.close();

  // Red, green, and blue are equal in a gray pixel, so red is the index.
  const rgba = context.getImageData(0, 0, width, height).data;
  const indexes = new Uint8Array(width * height);
  for (let i = 0; i < indexes.length; i++) indexes[i] = rgba[i * 4];
  return { indexes, width, height };
}

/**
 * Write the color of each index to `out`, which holds 4 bytes for each pixel.
 * `table` also holds 4 bytes (red, green, blue, alpha) for each index.
 */
export function recolor(indexes, table, out) {
  // Copy 4 bytes in one step. This is much faster than one byte at a time.
  const colors = new Uint32Array(table.buffer, table.byteOffset, 256);
  const pixels = new Uint32Array(out.buffer, out.byteOffset, indexes.length);
  for (let i = 0; i < indexes.length; i++) pixels[i] = colors[indexes[i]];
}
