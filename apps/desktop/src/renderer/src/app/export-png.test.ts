import { afterEach, expect, it, vi } from 'vitest';
import { rasterizeMapSvg } from './export-png';

afterEach(() => vi.unstubAllGlobals());
function setup(context: object | null = { drawImage: vi.fn() }, data = 'data:image/png;base64,fixture') {
  const image = { src: '', decode: vi.fn(async () => undefined) };
  vi.stubGlobal('Image', class { constructor() { return image; } });
  const canvas = { width: 0, height: 0, getContext: vi.fn(() => context), toDataURL: vi.fn(() => data) };
  const createElement = vi.fn(() => canvas);
  vi.stubGlobal('document', { createElement });
  return { image, canvas, createElement };
}
it('rasterizes only an encoded generated SVG data URL within the existing CSP and exact bounded dimensions', async () => {
  const { canvas, image, createElement } = setup();
  expect(await rasterizeMapSvg({ content: '<svg>safe & "encoded"</svg>', width: 200, height: 300 })).toBe('data:image/png;base64,fixture');
  expect(image.src).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%3Esafe%20%26%20%22encoded%22%3C%2Fsvg%3E');
  expect(createElement).toHaveBeenCalledWith('canvas');
  expect(canvas).toMatchObject({ width: 200, height: 300 });
  expect(canvas.toDataURL).toHaveBeenCalledWith('image/png');
});
it('fails absent 2D context and unavailable PNG encoder explicitly', async () => {
  setup(null);
  await expect(rasterizeMapSvg({ content: '<svg/>', width: 1, height: 1 })).rejects.toThrow('unavailable');
  setup(undefined, 'data:,');
  await expect(rasterizeMapSvg({ content: '<svg/>', width: 1, height: 1 })).rejects.toThrow('failed');
});
it('rejects dimensions before image decoding and propagates decoder failure rather than saving an empty image', async () => {
  const { image } = setup();
  await expect(rasterizeMapSvg({ content: '<svg/>', width: 8193, height: 1 })).rejects.toThrow();
  expect(image.decode).not.toHaveBeenCalled();
  image.decode.mockRejectedValueOnce(new Error('Decoder fixture error'));
  await expect(rasterizeMapSvg({ content: '<svg/>', width: 1, height: 1 })).rejects.toThrow('Decoder fixture error');
});
