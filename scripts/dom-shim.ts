/**
 * Minimal DOM shim so the renderer modules can be exercised in node.
 *
 * The car model builder creates canvas based textures, which is the only part
 * of the renderer that needs a browser API.  Everything else (geometry,
 * materials, transforms) works headless.
 */
export function installDomShim() {
  const g = globalThis as unknown as Record<string, unknown>;
  if (g.document) return;

  // three reads `self.URL` when it loads a texture, and the models that come
  // with a colour map need it
  if (!g.self) g.self = g;

  // There is no image decoder in node, so an image reports an error as soon
  // as it is loaded.  The geometry of a model is still complete, so the
  // tests can look at it.
  const makeImage = () => {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const img = {
      width: 4,
      height: 4,
      complete: false,
      addEventListener(type: string, fn: (e: unknown) => void) {
        (listeners[type] ??= []).push(fn);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        const list = listeners[type];
        if (!list) return;
        const at = list.indexOf(fn);
        if (at >= 0) list.splice(at, 1);
      },
      set src(value: string) {
        void value;
        queueMicrotask(() => {
          img.complete = true;
          for (const fn of listeners.error ?? []) fn({ type: 'error' });
        });
      },
      get src() {
        return '';
      },
    };
    return img;
  };

  const makeContext = () => ({
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    shadowBlur: 0,
    shadowColor: '',
    filter: 'none',
    fillRect: () => {},
    clearRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    arc: () => {},
    arcTo: () => {},
    ellipse: () => {},
    rect: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    clip: () => {},
    measureText: () => ({ width: 0 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData: () => {},
    drawImage: () => {},
    createImageData: () => ({ data: new Uint8ClampedArray(4) }),
  });

  g.document = {
    createElement: () => ({
      width: 4,
      height: 4,
      style: {},
      getContext: () => makeContext(),
      toDataURL: () => 'data:image/png;base64,',
    }),
    createElementNS: (ns: string) =>
      ns === 'img'
        ? makeImage()
        : {
            width: 4,
            height: 4,
            style: {},
            getContext: () => makeContext(),
          },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { appendChild: () => {} },
  };
  g.window = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 720,
  };
  if (!g.navigator) {
    Object.defineProperty(g, 'navigator', {
      value: { userAgent: 'node', maxTouchPoints: 0 },
      configurable: true,
    });
  }
}
