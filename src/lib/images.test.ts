import { afterEach, expect, test, vi } from 'vitest';
import { fitWithin, resizeImage } from './images';

afterEach(() => vi.restoreAllMocks());

test('resizeImage : une image 4000×3000 devient 512×384', () => {
  expect(fitWithin(4000, 3000, 512)).toEqual({ width: 512, height: 384 });
  expect(fitWithin(3000, 4000, 512)).toEqual({ width: 384, height: 512 });
});

test('fitWithin : jamais d’agrandissement', () => {
  expect(fitWithin(200, 100, 512)).toEqual({ width: 200, height: 100 });
});

test('resizeImage : dessine à la taille réduite et encode en WebP 0.8', async () => {
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close })));
  const drawImage = vi.fn();
  const out = new Blob(['x'], { type: 'image/webp' });
  const toBlob = vi.fn((cb: (b: Blob) => void) => cb(out));
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }), toBlob };
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
    tag === 'canvas' ? (canvas as unknown as HTMLCanvasElement) : create(tag),
  );

  const blob = await resizeImage(new File(['a'], 'a.jpg', { type: 'image/jpeg' }));
  expect(blob).toBe(out);
  expect([canvas.width, canvas.height]).toEqual([512, 384]);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 512, 384);
  expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/webp', 0.8);
  expect(close).toHaveBeenCalled();
  vi.unstubAllGlobals();
});
